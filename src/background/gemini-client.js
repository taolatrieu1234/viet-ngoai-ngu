import { DEFAULT_MODEL_CHAIN, GEMINI_API_BASE } from '../shared/constants.js';
import { buildTranslationPrompt, parseModelOutput } from './prompts.js';

export const FAILURE_KINDS = Object.freeze({
  FATAL_AUTH: 'FATAL_AUTH',
  FATAL_CONFIG: 'FATAL_CONFIG',
  FATAL_OFFLINE: 'FATAL_OFFLINE',
  FALLBACK: 'FALLBACK',
});

const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'OTHER',
]);

/**
 * Determine whether an HTTP error from Gemini should stop immediately or trigger fallback.
 *
 * @param {number} status
 * @param {object|null} payload
 * @returns {{ kind: string, reason: string, message: string }}
 */
export function classifyHttpFailure(status, payload) {
  const apiError = payload?.error || {};
  const errorStatus = String(apiError.status || '').toUpperCase();
  const rawMessage = String(apiError.message || `HTTP ${status}`);
  const lowerMsg = rawMessage.toLowerCase();
  const detailsText = JSON.stringify(apiError.details || []).toLowerCase();

  const isInvalidKey =
    status === 401 ||
    errorStatus === 'UNAUTHENTICATED' ||
    detailsText.includes('api_key_invalid') ||
    detailsText.includes('api_key_service_blocked') ||
    lowerMsg.includes('api key not valid') ||
    lowerMsg.includes('api_key_invalid') ||
    lowerMsg.includes('api key expired') ||
    (status === 403 && lowerMsg.includes('api key'));

  if (isInvalidKey) {
    return {
      kind: FAILURE_KINDS.FATAL_AUTH,
      reason: 'INVALID_API_KEY',
      message: 'API Key Gemini không hợp lệ hoặc đã hết hạn.',
    };
  }

  if (status === 429 || errorStatus === 'RESOURCE_EXHAUSTED') {
    return {
      kind: FAILURE_KINDS.FALLBACK,
      reason: 'QUOTA_OR_OVERLOAD',
      message: rawMessage,
    };
  }

  if ([500, 502, 503, 504].includes(status) || errorStatus === 'UNAVAILABLE' || errorStatus === 'INTERNAL') {
    return {
      kind: FAILURE_KINDS.FALLBACK,
      reason: 'SERVER_OVERLOAD',
      message: rawMessage,
    };
  }

  if (status === 404 || errorStatus === 'NOT_FOUND') {
    return {
      kind: FAILURE_KINDS.FALLBACK,
      reason: 'MODEL_UNAVAILABLE',
      message: rawMessage,
    };
  }

  if (status === 400 || status === 403) {
    return {
      kind: FAILURE_KINDS.FALLBACK,
      reason: 'MODEL_REJECTED',
      message: rawMessage,
    };
  }

  return {
    kind: FAILURE_KINDS.FALLBACK,
    reason: `HTTP_${status}`,
    message: rawMessage,
  };
}

/**
 * Extract readable non-thought text from Gemini generateContent JSON response.
 *
 * @param {object} data
 * @returns {{ text: string, blockedReason: string|null }}
 */
export function extractCandidateText(data) {
  const promptBlocked = data?.promptFeedback?.blockReason;
  if (promptBlocked) {
    return { text: '', blockedReason: `PROMPT_${promptBlocked}` };
  }

  const candidate = data?.candidates?.[0];
  if (!candidate) {
    return { text: '', blockedReason: 'EMPTY_CANDIDATES' };
  }

  const parts = candidate?.content?.parts;
  const text = Array.isArray(parts)
    ? parts
        .filter((part) => typeof part?.text === 'string' && !part.thought)
        .map((part) => part.text)
        .join('')
        .trim()
    : '';

  if (!text) {
    const finishReason = String(candidate.finishReason || 'EMPTY_TEXT');
    return {
      text: '',
      blockedReason: BLOCKED_FINISH_REASONS.has(finishReason) ? finishReason : 'EMPTY_TEXT',
    };
  }

  return { text, blockedReason: null };
}

/**
 * Order enabled models according to priority chain, optionally deferring models in cooldown.
 * Cooled-down models are moved to the back instead of skipped entirely so they still serve as last resort.
 *
 * @param {Array<object>} modelChain
 * @param {boolean} smartCooldown
 * @param {Record<string, number>} cooldownMap
 * @returns {Array<object>}
 */
export function resolveOrderedModels(modelChain, smartCooldown, cooldownMap = {}) {
  const base = Array.isArray(modelChain) && modelChain.length > 0 ? modelChain : DEFAULT_MODEL_CHAIN;
  const enabled = base.filter((m) => m && m.enabled !== false && m.id);
  if (!smartCooldown) return enabled;

  const now = Date.now();
  const healthy = [];
  const cooling = [];
  for (const model of enabled) {
    const expiresAt = cooldownMap[model.id];
    if (typeof expiresAt === 'number' && expiresAt > now) {
      cooling.push({ ...model, wasCooling: true });
    } else {
      healthy.push({ ...model, wasCooling: false });
    }
  }
  return [...healthy, ...cooling];
}

/**
 * Call a single Gemini model with timeout handling.
 */
async function callSingleModel({
  apiKey,
  modelId,
  systemInstruction,
  userPrompt,
  expectJson,
  timeoutMs,
  fetchImpl,
  externalSignal,
}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return {
        ok: false,
        durationMs: 0,
        status: 0,
        kind: 'CANCELLED',
        reason: 'CANCELLED',
        message: 'Đã hủy yêu cầu.',
      };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const startedAt = Date.now();

  try {
    const url = `${GEMINI_API_BASE}/${encodeURIComponent(modelId)}:generateContent`;
    const body = {
      system_instruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.35,
        ...(expectJson ? { responseMimeType: 'application/json' } : {}),
      },
    };

    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const durationMs = Date.now() - startedAt;
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const classified = classifyHttpFailure(response.status, payload);
      return {
        ok: false,
        durationMs,
        status: response.status,
        ...classified,
      };
    }

    const { text, blockedReason } = extractCandidateText(payload);
    if (!text) {
      return {
        ok: false,
        durationMs,
        status: response.status,
        kind: FAILURE_KINDS.FALLBACK,
        reason: blockedReason || 'EMPTY_OUTPUT',
        message: `Model trả về kết quả rỗng (${blockedReason || 'EMPTY_OUTPUT'}).`,
      };
    }

    return {
      ok: true,
      durationMs,
      rawText: text,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    if (externalSignal?.aborted && !timedOut) {
      return {
        ok: false,
        durationMs,
        status: 0,
        kind: 'CANCELLED',
        reason: 'CANCELLED',
        message: 'Đã hủy yêu cầu.',
      };
    }

    if (err?.name === 'AbortError' || timedOut) {
      return {
        ok: false,
        durationMs,
        status: 0,
        kind: FAILURE_KINDS.FALLBACK,
        reason: 'TIMEOUT',
        message: `Quá thời gian chờ (${timeoutMs}ms).`,
      };
    }

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return {
      ok: false,
      durationMs,
      status: 0,
      kind: isOffline ? FAILURE_KINDS.FATAL_OFFLINE : FAILURE_KINDS.FALLBACK,
      reason: isOffline ? 'OFFLINE' : 'NETWORK_ERROR',
      message: isOffline
        ? 'Không có kết nối Internet.'
        : err?.message || 'Lỗi kết nối mạng tới Gemini API.',
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Translate / rewrite text using Gemini with sequential model fallback.
 *
 * @param {object} options
 * @param {string} options.text
 * @param {string} options.targetLangId
 * @param {string} [options.toneId='natural']
 * @param {boolean} [options.withTip=false]
 * @param {object} options.settings
 * @param {typeof fetch} [options.fetchImpl=globalThis.fetch]
 * @param {object} [options.cooldownApi]
 * @param {Function} [options.onAttempt]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<object>}
 */
export async function translateWithFallback({
  text,
  targetLangId,
  toneId = 'natural',
  withTip = false,
  settings,
  fetchImpl = globalThis.fetch,
  cooldownApi = {},
  onAttempt = null,
  signal = null,
}) {
  const sourceText = String(text || '').trim();
  if (!sourceText) {
    return {
      ok: false,
      errorType: FAILURE_KINDS.FATAL_CONFIG,
      errorMessage: 'Chưa có văn bản được bôi đen để chuyển ngữ.',
      attempts: [],
    };
  }

  const apiKey = String(settings?.apiKey || '').trim();
  if (!apiKey) {
    return {
      ok: false,
      errorType: FAILURE_KINDS.FATAL_AUTH,
      errorMessage: 'Chưa cấu hình Gemini API Key. Hãy mở popup extension để nhập API Key.',
      attempts: [],
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      errorType: FAILURE_KINDS.FATAL_OFFLINE,
      errorMessage: 'Thiết bị đang ngoại tuyến (offline). Hãy kiểm tra kết nối mạng.',
      attempts: [],
    };
  }

  const cooldownMap =
    settings?.smartCooldown && typeof cooldownApi.getCooldownMap === 'function'
      ? await cooldownApi.getCooldownMap()
      : {};

  const models = resolveOrderedModels(
    settings?.modelChain,
    Boolean(settings?.smartCooldown),
    cooldownMap,
  );

  if (models.length === 0) {
    return {
      ok: false,
      errorType: FAILURE_KINDS.FATAL_CONFIG,
      errorMessage: 'Không có model nào đang được bật trong danh sách fallback.',
      attempts: [],
    };
  }

  const { systemInstruction, userPrompt, expectJson } = buildTranslationPrompt({
    text: sourceText,
    targetLangId,
    toneId,
    withTip,
  });

  const timeoutMs = Number(settings?.timeoutMs) || 10000;
  const cooldownSeconds = Number(settings?.cooldownSeconds) || 60;
  const attempts = [];
  const totalStart = Date.now();

  for (let i = 0; i < models.length; i += 1) {
    if (signal?.aborted) {
      return {
        ok: false,
        errorType: 'CANCELLED',
        errorMessage: 'Đã hủy chuyển ngữ.',
        attempts,
        totalLatencyMs: Date.now() - totalStart,
      };
    }

    const model = models[i];
    if (typeof onAttempt === 'function') {
      onAttempt({
        phase: 'trying',
        index: i,
        total: models.length,
        modelId: model.id,
      });
    }

    const res = await callSingleModel({
      apiKey,
      modelId: model.id,
      systemInstruction,
      userPrompt,
      expectJson,
      timeoutMs,
      fetchImpl,
      externalSignal: signal,
    });

    if (res.kind === 'CANCELLED') {
      return {
        ok: false,
        errorType: 'CANCELLED',
        errorMessage: 'Đã hủy chuyển ngữ.',
        attempts,
        totalLatencyMs: Date.now() - totalStart,
      };
    }

    if (res.ok) {
      const parsed = parseModelOutput(res.rawText, sourceText, expectJson);
      if (parsed.translation) {
        attempts.push({
          modelId: model.id,
          ok: true,
          durationMs: res.durationMs,
        });

        return {
          ok: true,
          translation: parsed.translation,
          tip: parsed.tip,
          modelUsed: model.id,
          usedFallback: i > 0 || Boolean(model.wasCooling),
          attempts,
          totalLatencyMs: Date.now() - totalStart,
        };
      }

      attempts.push({
        modelId: model.id,
        ok: false,
        reason: 'EMPTY_PARSED_TRANSLATION',
        message: 'Không trích xuất được nội dung chuyển ngữ.',
        durationMs: res.durationMs,
      });
      if (typeof onAttempt === 'function') {
        onAttempt({
          phase: 'failed',
          index: i,
          total: models.length,
          modelId: model.id,
          reason: 'EMPTY_PARSED_TRANSLATION',
        });
      }
      continue;
    }

    attempts.push({
      modelId: model.id,
      ok: false,
      status: res.status,
      reason: res.reason,
      message: res.message,
      durationMs: res.durationMs,
    });

    if (typeof onAttempt === 'function') {
      onAttempt({
        phase: 'failed',
        index: i,
        total: models.length,
        modelId: model.id,
        status: res.status,
        reason: res.reason,
      });
    }

    if (res.kind === FAILURE_KINDS.FATAL_AUTH || res.kind === FAILURE_KINDS.FATAL_OFFLINE) {
      return {
        ok: false,
        errorType: res.kind,
        errorMessage: res.message,
        attempts,
        totalLatencyMs: Date.now() - totalStart,
      };
    }

    if (
      settings?.smartCooldown &&
      typeof cooldownApi.markModelCooldown === 'function' &&
      ['QUOTA_OR_OVERLOAD', 'SERVER_OVERLOAD', 'TIMEOUT'].includes(res.reason)
    ) {
      await cooldownApi.markModelCooldown(model.id, cooldownSeconds);
    }
  }

  return {
    ok: false,
    errorType: 'ALL_MODELS_FAILED',
    errorMessage: `Tất cả ${models.length} model trong chuỗi fallback đều không thể phản hồi.`,
    attempts,
    totalLatencyMs: Date.now() - totalStart,
  };
}

/**
 * Validate Gemini API key with zero token cost via models.list endpoint.
 * Also checks which configured fallback models appear in the API response.
 *
 * @param {string} apiKey
 * @param {Array<object>} [modelChain=DEFAULT_MODEL_CHAIN]
 * @param {typeof fetch} [fetchImpl=globalThis.fetch]
 * @returns {Promise<object>}
 */
export async function testGeminiApiKey(
  apiKey,
  modelChain = DEFAULT_MODEL_CHAIN,
  fetchImpl = globalThis.fetch,
) {
  const key = String(apiKey || '').trim();
  if (!key) {
    return {
      ok: false,
      message: 'Vui lòng nhập Gemini API Key trước khi kiểm tra.',
      availableModels: [],
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetchImpl(`${GEMINI_API_BASE}?pageSize=100`, {
      method: 'GET',
      headers: {
        'x-goog-api-key': key,
      },
      signal: controller.signal,
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const classified = classifyHttpFailure(response.status, payload);
      return {
        ok: false,
        message: classified.message,
        availableModels: [],
      };
    }

    const listedIds = new Set(
      (payload?.models || [])
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter(Boolean),
    );

    const matched = modelChain
      .map((m) => m.id)
      .filter((id) => listedIds.has(id));

    return {
      ok: true,
      message:
        matched.length > 0
          ? `API Key hợp lệ! Phát hiện ${matched.length}/${modelChain.length} model trong chuỗi fallback.`
          : 'API Key hợp lệ! Sẵn sàng gọi theo chuỗi fallback đã cấu hình.',
      availableModels: matched,
    };
  } catch (err) {
    return {
      ok: false,
      message:
        err?.name === 'AbortError'
          ? 'Hết thời gian kiểm tra API Key.'
          : err?.message || 'Không thể kết nối tới Gemini API.',
      availableModels: [],
    };
  } finally {
    clearTimeout(timer);
  }
}
