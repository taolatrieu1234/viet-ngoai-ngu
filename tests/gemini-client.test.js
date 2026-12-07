import { DEFAULT_MODEL_CHAIN } from '../src/shared/constants.js';
import {
  FAILURE_KINDS,
  classifyHttpFailure,
  extractCandidateText,
  resolveOrderedModels,
  testGeminiApiKey,
  translateWithFallback,
} from '../src/background/gemini-client.js';
import { assert } from './test-harness.js';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function baseSettings(overrides = {}) {
  return {
    apiKey: 'AIzaTestFakeKey123',
    timeoutMs: 2000,
    smartCooldown: false,
    cooldownSeconds: 60,
    modelChain: DEFAULT_MODEL_CHAIN.map((m) => ({ ...m })),
    ...overrides,
  };
}

export function registerGeminiClientTests(test) {
  test('uses gemini-3.5-flash-lite first (fastest) and succeeds without fallback when healthy', async () => {
    const calledModels = [];
    const fetchMock = async (url, init) => {
      const modelMatch = url.match(/models\/([^:]+):generateContent/);
      calledModels.push(modelMatch[1]);
      assert.equal(init.headers['x-goog-api-key'], 'AIzaTestFakeKey123');
      return jsonResponse(200, {
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'internal reasoning should be ignored' },
                { text: 'Let us meet at 3 PM today.' },
              ],
            },
          },
        ],
      });
    };

    const res = await translateWithFallback({
      text: 'Hôm nay 3h họp nhé',
      targetLangId: 'en',
      settings: baseSettings(),
      fetchImpl: fetchMock,
    });

    assert.equal(res.ok, true);
    assert.equal(res.modelUsed, 'gemini-3.5-flash-lite');
    assert.equal(res.usedFallback, false);
    assert.equal(res.translation, 'Let us meet at 3 PM today.');
    assert.deepEqual(calledModels, ['gemini-3.5-flash-lite']);
  });

  test('falls back sequentially from fastest to strongest across all 5 models on 429, 503, 404, and empty output', async () => {
    const calledModels = [];
    const fetchMock = async (url) => {
      const modelId = decodeURIComponent(url.match(/models\/([^:]+):generateContent/)[1]);
      calledModels.push(modelId);

      if (modelId === 'gemini-3.5-flash-lite') {
        return jsonResponse(429, { error: { status: 'RESOURCE_EXHAUSTED', message: 'Rate limited' } });
      }
      if (modelId === 'gemini-3-flash-preview') {
        return jsonResponse(503, { error: { status: 'UNAVAILABLE', message: 'Overloaded' } });
      }
      if (modelId === 'gemini-3.6-flash') {
        return jsonResponse(404, { error: { status: 'NOT_FOUND', message: 'Not enabled' } });
      }
      if (modelId === 'gemini-3.8-flash') {
        return jsonResponse(200, {
          candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }],
        });
      }
      if (modelId === 'gemini-4-hydrogen') {
        return jsonResponse(200, {
          candidates: [{ content: { parts: [{ text: '今日の3時に会議しましょう。' }] } }],
        });
      }
      throw new Error(`Unexpected model: ${modelId}`);
    };

    const res = await translateWithFallback({
      text: 'Hôm nay 3h họp nhé',
      targetLangId: 'ja',
      settings: baseSettings(),
      fetchImpl: fetchMock,
    });

    assert.equal(res.ok, true);
    assert.equal(res.modelUsed, 'gemini-4-hydrogen');
    assert.equal(res.usedFallback, true);
    assert.equal(res.translation, '今日の3時に会議しましょう。');
    assert.deepEqual(calledModels, [
      'gemini-3.5-flash-lite',
      'gemini-3-flash-preview',
      'gemini-3.6-flash',
      'gemini-3.8-flash',
      'gemini-4-hydrogen',
    ]);
    assert.equal(res.attempts.length, 5);
    assert.equal(res.attempts[0].reason, 'QUOTA_OR_OVERLOAD');
    assert.equal(res.attempts[1].reason, 'SERVER_OVERLOAD');
    assert.equal(res.attempts[2].reason, 'MODEL_UNAVAILABLE');
    assert.equal(res.attempts[3].reason, 'SAFETY');
    assert.equal(res.attempts[4].ok, true);
  });

  test('falls back on request timeout (AbortError)', async () => {
    const calledModels = [];
    const fetchMock = (url, init) => {
      const modelId = decodeURIComponent(url.match(/models\/([^:]+):generateContent/)[1]);
      calledModels.push(modelId);

      if (modelId === 'gemini-3.5-flash-lite') {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }

      return Promise.resolve(
        jsonResponse(200, {
          candidates: [{ content: { parts: [{ text: 'Sounds good!' }] } }],
        }),
      );
    };

    const res = await translateWithFallback({
      text: 'Nghe ổn đó',
      targetLangId: 'en',
      settings: baseSettings({ timeoutMs: 40 }),
      fetchImpl: fetchMock,
    });

    assert.equal(res.ok, true);
    assert.equal(res.modelUsed, 'gemini-3-flash-preview');
    assert.equal(res.usedFallback, true);
    assert.equal(res.attempts[0].reason, 'TIMEOUT');
    assert.deepEqual(calledModels, ['gemini-3.5-flash-lite', 'gemini-3-flash-preview']);
  });

  test('stops immediately on invalid API key without calling fallback models', async () => {
    const calledModels = [];
    const fetchMock = async (url) => {
      const modelId = decodeURIComponent(url.match(/models\/([^:]+):generateContent/)[1]);
      calledModels.push(modelId);
      return jsonResponse(400, {
        error: {
          status: 'INVALID_ARGUMENT',
          message: 'API key not valid. Please pass a valid API key.',
          details: [{ reason: 'API_KEY_INVALID' }],
        },
      });
    };

    const res = await translateWithFallback({
      text: 'Xin chào',
      targetLangId: 'en',
      settings: baseSettings(),
      fetchImpl: fetchMock,
    });

    assert.equal(res.ok, false);
    assert.equal(res.errorType, FAILURE_KINDS.FATAL_AUTH);
    assert.deepEqual(calledModels, ['gemini-3.5-flash-lite']);
  });

  test('reports ALL_MODELS_FAILED when every enabled model fails', async () => {
    const fetchMock = async () =>
      jsonResponse(503, { error: { status: 'UNAVAILABLE', message: 'Busy' } });

    const res = await translateWithFallback({
      text: 'Cảm ơn nhiều',
      targetLangId: 'en',
      settings: baseSettings(),
      fetchImpl: fetchMock,
    });

    assert.equal(res.ok, false);
    assert.equal(res.errorType, 'ALL_MODELS_FAILED');
    assert.equal(res.attempts.length, 5);
  });

  test('smartCooldown moves recently overloaded models behind healthy models without dropping them', async () => {
    const now = Date.now();
    const ordered = resolveOrderedModels(DEFAULT_MODEL_CHAIN, true, {
      'gemini-3.5-flash-lite': now + 30000,
      'gemini-3-flash-preview': now - 1000, // expired
    });

    assert.deepEqual(
      ordered.map((m) => m.id),
      [
        'gemini-3-flash-preview',
        'gemini-3.6-flash',
        'gemini-3.8-flash',
        'gemini-4-hydrogen',
        'gemini-3.5-flash-lite',
      ],
    );

    const marked = [];
    const res = await translateWithFallback({
      text: 'Xin lỗi nhé',
      targetLangId: 'en',
      settings: baseSettings({ smartCooldown: true }),
      cooldownApi: {
        getCooldownMap: async () => ({}),
        markModelCooldown: async (id, sec) => marked.push({ id, sec }),
      },
      fetchImpl: async (url) => {
        const modelId = decodeURIComponent(url.match(/models\/([^:]+):generateContent/)[1]);
        if (modelId === 'gemini-3.5-flash-lite') {
          return jsonResponse(429, { error: { status: 'RESOURCE_EXHAUSTED' } });
        }
        return jsonResponse(200, {
          candidates: [{ content: { parts: [{ text: 'Sorry about that.' }] } }],
        });
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.modelUsed, 'gemini-3-flash-preview');
    assert.deepEqual(marked, [{ id: 'gemini-3.5-flash-lite', sec: 60 }]);
  });

  test('classifyHttpFailure treats model-specific 403 as FALLBACK and key-level 401 as FATAL_AUTH', () => {
    const model403 = classifyHttpFailure(403, {
      error: { message: 'Model gemini-3.5-flash-lite is restricted for this tier.' },
    });
    assert.equal(model403.kind, FAILURE_KINDS.FALLBACK);

    const key401 = classifyHttpFailure(401, {
      error: { status: 'UNAUTHENTICATED', message: 'Invalid auth' },
    });
    assert.equal(key401.kind, FAILURE_KINDS.FATAL_AUTH);
  });

  test('extractCandidateText ignores prompt blocks and extracts non-thought text', () => {
    const blocked = extractCandidateText({ promptFeedback: { blockReason: 'SAFETY' } });
    assert.equal(blocked.text, '');
    assert.equal(blocked.blockedReason, 'PROMPT_SAFETY');
  });

  test('testGeminiApiKey validates key and reports matching fallback models', async () => {
    const res = await testGeminiApiKey(
      'AIzaValid',
      DEFAULT_MODEL_CHAIN,
      async () =>
        jsonResponse(200, {
          models: [
            { name: 'models/gemini-4-hydrogen' },
            { name: 'models/gemini-3.8-flash' },
            { name: 'models/gemini-3.5-flash-lite' },
          ],
        }),
    );

    assert.equal(res.ok, true);
    assert.deepEqual(res.availableModels, [
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-4-hydrogen',
    ]);
  });

  test('emits onAttempt progress events and aborts promptly when external signal cancels', async () => {
    const events = [];
    const ac = new AbortController();

    const fetchMock = (url, init) => {
      const modelId = decodeURIComponent(url.match(/models\/([^:]+):generateContent/)[1]);
      if (modelId === 'gemini-3.5-flash-lite') {
        return Promise.resolve(jsonResponse(429, { error: { status: 'RESOURCE_EXHAUSTED' } }));
      }
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
        setTimeout(() => ac.abort(), 15);
      });
    };

    const res = await translateWithFallback({
      text: 'Đang thử hủy',
      targetLangId: 'en',
      settings: baseSettings({ timeoutMs: 5000 }),
      fetchImpl: fetchMock,
      signal: ac.signal,
      onAttempt: (evt) => events.push(evt),
    });

    assert.equal(res.ok, false);
    assert.equal(res.errorType, 'CANCELLED');
    assert.equal(events[0].phase, 'trying');
    assert.equal(events[0].modelId, 'gemini-3.5-flash-lite');
    assert.equal(events[1].phase, 'failed');
    assert.equal(events[2].phase, 'trying');
    assert.equal(events[2].modelId, 'gemini-3-flash-preview');
  });
}
