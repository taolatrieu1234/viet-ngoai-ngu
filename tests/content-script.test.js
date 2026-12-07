import { assert } from './test-harness.js';

export function registerContentScriptTests(test) {
  let listener = null;
  const sentMessages = [];

  async function ensureContentScriptLoaded() {
    if (listener) return;

    window.chrome = {
      runtime: {
        onMessage: {
          addListener(fn) {
            listener = fn;
          },
        },
        sendMessage(msg) {
          sentMessages.push(msg);
          return Promise.resolve({ ok: true });
        },
      },
    };

    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '../src/content/content-script.js';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  function invokeMessage(msg) {
    return new Promise((resolve) => {
      listener(msg, {}, (resp) => resolve(resp));
    });
  }

  test('captures and replaces selected text in <input>, and restores via Undo toast', async () => {
    await ensureContentScriptLoaded();

    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'Ghi chú: Tí nữa họp nha';
    document.body.appendChild(input);

    let inputEventCount = 0;
    input.addEventListener('input', () => {
      inputEventCount += 1;
    });

    input.focus();
    input.setSelectionRange(9, input.value.length);

    const snap = await invokeMessage({ type: 'LVGT_GET_SELECTION_SNAPSHOT' });
    assert.ok(snap, 'Snapshot should be captured');
    assert.equal(snap.kind, 'input');
    assert.equal(snap.text, 'Tí nữa họp nha');

    const applyRes = await invokeMessage({
      type: 'LVGT_APPLY_TRANSLATION',
      snapshotId: snap.snapshotId,
      sourceText: snap.text,
      translation: "Let's meet shortly.",
      langLabel: '🇬🇧 Tiếng Anh',
      modelUsed: 'gemini-4-hydrogen',
      usedFallback: false,
      displayMode: 'replace',
    });

    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.mode, 'replaced');
    assert.equal(input.value, "Ghi chú: Let's meet shortly.");
    assert.ok(inputEventCount >= 1, 'Expected input event for React/Vue compatibility');

    const host = document.getElementById('lvgt-gemini-extension-host');
    assert.ok(host && host.shadowRoot, 'Shadow DOM UI host should exist');
    const undoBtn = host.shadowRoot.querySelector('[data-action="undo"]');
    assert.ok(undoBtn, 'Undo button should appear in success toast');

    undoBtn.click();
    assert.equal(input.value, 'Ghi chú: Tí nữa họp nha');

    input.remove();
  });

  test('captures and replaces selected text in <textarea> preserving surrounding lines', async () => {
    await ensureContentScriptLoaded();

    const textarea = document.createElement('textarea');
    textarea.value = 'Dòng 1\nMai em gửi báo cáo nhé\nDòng 3';
    document.body.appendChild(textarea);

    textarea.focus();
    const target = 'Mai em gửi báo cáo nhé';
    const start = textarea.value.indexOf(target);
    textarea.setSelectionRange(start, start + target.length);

    const snap = await invokeMessage({ type: 'LVGT_GET_SELECTION_SNAPSHOT' });
    assert.equal(snap.kind, 'input');
    assert.equal(snap.text, target);

    const applyRes = await invokeMessage({
      type: 'LVGT_APPLY_TRANSLATION',
      snapshotId: snap.snapshotId,
      sourceText: target,
      translation: '明日レポートをお送りします。',
      langLabel: '🇯🇵 Tiếng Nhật',
      modelUsed: 'gemini-3.8-flash',
      usedFallback: true,
      displayMode: 'replace',
    });

    assert.equal(applyRes.mode, 'replaced');
    assert.equal(textarea.value, 'Dòng 1\n明日レポートをお送りします。\nDòng 3');

    const host = document.getElementById('lvgt-gemini-extension-host');
    assert.includes(host.shadowRoot.textContent, 'Fallback: gemini-3.8-flash');

    textarea.remove();
  });

  test('replaces selected text inside contenteditable editor', async () => {
    await ensureContentScriptLoaded();

    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    editor.textContent = 'Xin chào buổi sáng!';
    document.body.appendChild(editor);

    editor.focus();
    const range = document.createRange();
    range.setStart(editor.firstChild, 0);
    range.setEnd(editor.firstChild, 'Xin chào buổi sáng!'.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    const snap = await invokeMessage({ type: 'LVGT_GET_SELECTION_SNAPSHOT' });
    assert.equal(snap.kind, 'contenteditable');
    assert.equal(snap.text, 'Xin chào buổi sáng!');

    const applyRes = await invokeMessage({
      type: 'LVGT_APPLY_TRANSLATION',
      snapshotId: snap.snapshotId,
      sourceText: snap.text,
      translation: 'Good morning!',
      langLabel: '🇬🇧 Tiếng Anh',
      modelUsed: 'gemini-4-hydrogen',
      usedFallback: false,
      displayMode: 'replace',
    });

    assert.equal(applyRes.mode, 'replaced');
    assert.includes(editor.innerText, 'Good morning!');

    editor.remove();
  });

  test('shows Shadow DOM Floating Preview Card for readonly selection and triggers OPEN_OPTIONS on auth error', async () => {
    await ensureContentScriptLoaded();

    const p = document.createElement('p');
    p.textContent = 'Cảm ơn anh rất nhiều';
    document.body.appendChild(p);

    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    const snap = await invokeMessage({ type: 'LVGT_GET_SELECTION_SNAPSHOT' });
    assert.equal(snap.kind, 'readonly');

    const applyRes = await invokeMessage({
      type: 'LVGT_APPLY_TRANSLATION',
      snapshotId: snap.snapshotId,
      sourceText: snap.text,
      translation: 'Thank you very much.',
      tip: 'Cách cảm ơn trang trọng nhưng tự nhiên.',
      langLabel: '🇬🇧 Tiếng Anh',
      modelUsed: 'gemini-4-hydrogen',
      usedFallback: false,
      displayMode: 'replace',
    });

    assert.equal(applyRes.mode, 'preview');
    const host = document.getElementById('lvgt-gemini-extension-host');
    const box = host.shadowRoot.querySelector('.lvgt-result-box');
    assert.ok(box, 'Floating Preview Card should render for readonly selection');
    assert.equal(box.value, 'Thank you very much.');
    assert.includes(host.shadowRoot.textContent, 'Cách cảm ơn trang trọng');

    await invokeMessage({
      type: 'LVGT_SHOW_ERROR',
      errorType: 'FATAL_AUTH',
      errorMessage: 'API Key chưa hợp lệ.',
      attempts: [{ modelId: 'gemini-4-hydrogen', reason: 'INVALID_API_KEY' }],
    });

    const optBtn = host.shadowRoot.querySelector('[data-action="options"]');
    assert.ok(optBtn, 'Options button should render on FATAL_AUTH error');
    optBtn.click();
    assert.ok(
      sentMessages.some((m) => m.type === 'LVGT_OPEN_OPTIONS'),
      'Clicking options button should message background to open options',
    );

    p.remove();
  });

  test('loading toast updates live progress and cancels translation on click', async () => {
    await ensureContentScriptLoaded();

    await invokeMessage({
      type: 'LVGT_SHOW_LOADING',
      languageLabel: '🇬🇧 Tiếng Anh',
      maxWaitMs: 30000,
    });

    const host = document.getElementById('lvgt-gemini-extension-host');
    await invokeMessage({
      type: 'LVGT_UPDATE_LOADING',
      detail: 'Đang thử (2/5): gemini-3.8-flash...',
      maxWaitMs: 30000,
    });

    const detailEl = host.shadowRoot.getElementById('lvgt-loading-detail');
    assert.equal(detailEl.textContent, 'Đang thử (2/5): gemini-3.8-flash...');

    const cancelBtn = host.shadowRoot.querySelector('[data-action="cancel"]');
    assert.ok(cancelBtn, 'Cancel button should appear in loading toast');
    cancelBtn.click();

    assert.ok(
      sentMessages.some((m) => m.type === 'LVGT_CANCEL_TRANSLATION'),
      'Cancel button should emit LVGT_CANCEL_TRANSLATION',
    );
    assert.equal(host.shadowRoot.getElementById('lvgt-container').children.length, 0);
  });

  test('triggers LVGT_TRANSLATE_SELECTION on PrintScreen keyup when text is highlighted and ignores when empty', async () => {
    await ensureContentScriptLoaded();
    sentMessages.length = 0;

    // 1. No selection -> should NOT trigger
    window.getSelection()?.removeAllRanges();
    window.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: 'PrintScreen',
        code: 'PrintScreen',
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(
      sentMessages.filter((m) => m.type === 'LVGT_TRANSLATE_SELECTION').length,
      0,
    );

    // 2. Highlight text in input -> PrintScreen keyup should trigger immediately
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'Mai họp lúc 9h nhé';
    document.body.appendChild(input);
    input.focus();
    input.setSelectionRange(0, input.value.length);

    window.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: 'PrintScreen',
        code: 'PrintScreen',
        bubbles: true,
        cancelable: true,
      }),
    );

    const triggered = sentMessages.find((m) => m.type === 'LVGT_TRANSLATE_SELECTION');
    assert.ok(triggered, 'Expected LVGT_TRANSLATE_SELECTION message');
    assert.equal(triggered.kind, 'input');
    assert.equal(triggered.text, 'Mai họp lúc 9h nhé');

    input.remove();
  });
}
