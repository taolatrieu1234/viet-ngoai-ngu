import { DEFAULT_MODEL_CHAIN } from '../src/shared/constants.js';
import { normalizeModelChain, upgradeSettingsIfNeeded } from '../src/shared/storage.js';
import { buildTranslationPrompt, parseModelOutput } from '../src/background/prompts.js';
import { assert } from './test-harness.js';

export function registerPromptTests(test) {
  test('DEFAULT_MODEL_CHAIN matches exact 5-model speed-first priority order', () => {
    assert.deepEqual(
      DEFAULT_MODEL_CHAIN.map((m) => m.id),
      [
        'gemini-3.5-flash-lite',
        'gemini-3-flash-preview',
        'gemini-3.6-flash',
        'gemini-3.8-flash',
        'gemini-4-hydrogen',
      ],
    );
  });

  test('upgradeSettingsIfNeeded migrates legacy v1 order to speed-first v2 while preserving custom orders', () => {
    const legacy = upgradeSettingsIfNeeded({
      apiKey: 'AIzaTest',
      modelChain: [
        { id: 'gemini-4-hydrogen', enabled: true },
        { id: 'gemini-3.8-flash', enabled: false },
        { id: 'gemini-3.6-flash', enabled: true },
        { id: 'gemini-3-flash-preview', enabled: true },
        { id: 'gemini-3.5-flash-lite', enabled: true },
      ],
    });
    assert.equal(legacy.migrated, true);
    assert.deepEqual(
      legacy.settings.modelChain.map((m) => m.id),
      [
        'gemini-3.5-flash-lite',
        'gemini-3-flash-preview',
        'gemini-3.6-flash',
        'gemini-3.8-flash',
        'gemini-4-hydrogen',
      ],
    );
    assert.equal(
      legacy.settings.modelChain.find((m) => m.id === 'gemini-3.8-flash').enabled,
      false,
    );

    const custom = upgradeSettingsIfNeeded({
      customModelOrder: true,
      modelChain: [
        { id: 'gemini-3.6-flash', enabled: true },
        { id: 'gemini-3.5-flash-lite', enabled: true },
      ],
    });
    assert.equal(custom.settings.modelChain[0].id, 'gemini-3.6-flash');
  });

  test('normalizeModelChain preserves custom order and appends missing defaults', () => {
    const normalized = normalizeModelChain([
      { id: 'gemini-3.8-flash', enabled: true },
      { id: 'gemini-4-hydrogen', enabled: false },
    ]);
    assert.equal(normalized.length, 5);
    assert.equal(normalized[0].id, 'gemini-3.8-flash');
    assert.equal(normalized[1].id, 'gemini-4-hydrogen');
    assert.equal(normalized[1].enabled, false);
  });

  test('buildTranslationPrompt constructs English and Japanese instructions cleanly', () => {
    const enPrompt = buildTranslationPrompt({
      text: 'Chiều nay 3h họp nha',
      targetLangId: 'en',
      toneId: 'polite',
      withTip: false,
    });
    assert.includes(enPrompt.systemInstruction, 'English');
    assert.includes(enPrompt.systemInstruction, 'Polite, professional workplace English');
    assert.includes(enPrompt.userPrompt, '<source_text>\nChiều nay 3h họp nha\n</source_text>');
    assert.equal(enPrompt.expectJson, false);

    const jaPrompt = buildTranslationPrompt({
      text: 'Mai em gửi file nhé',
      targetLangId: 'ja',
      toneId: 'natural',
      withTip: true,
    });
    assert.includes(jaPrompt.systemInstruction, '日本語');
    assert.includes(jaPrompt.systemInstruction, 'Teineigo');
    assert.equal(jaPrompt.expectJson, true);
  });

  test('parseModelOutput parses fenced JSON and strips accidental outer quotes', () => {
    const jsonRes = parseModelOutput(
      '```json\n{"translation": "I will send the file tomorrow.", "tip": "Câu ngắn gọn, lịch sự."}\n```',
      'Mai mình gửi file nha',
      true,
    );
    assert.equal(jsonRes.translation, 'I will send the file tomorrow.');
    assert.equal(jsonRes.tip, 'Câu ngắn gọn, lịch sự.');

    const quotedRes = parseModelOutput('"Let us meet at 3 PM."', '3h gặp nhé', false);
    assert.equal(quotedRes.translation, 'Let us meet at 3 PM.');

    const keepOriginalQuotes = parseModelOutput(
      '"Hello"',
      '"Xin chào"',
      false,
    );
    assert.equal(keepOriginalQuotes.translation, '"Hello"');
  });
}
