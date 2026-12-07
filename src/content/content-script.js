(() => {
  if (window.__LVGT_CONTENT_LOADED__) return;
  window.__LVGT_CONTENT_LOADED__ = true;

  // Classic script in MV3 cannot use static ES imports; keep aligned with src/shared/constants.js.
  const MSG = {
    GET_SELECTION_SNAPSHOT: 'LVGT_GET_SELECTION_SNAPSHOT',
    TRANSLATE_SELECTION: 'LVGT_TRANSLATE_SELECTION',
    SHOW_LOADING: 'LVGT_SHOW_LOADING',
    UPDATE_LOADING: 'LVGT_UPDATE_LOADING',
    CANCEL_TRANSLATION: 'LVGT_CANCEL_TRANSLATION',
    APPLY_TRANSLATION: 'LVGT_APPLY_TRANSLATION',
    SHOW_ERROR: 'LVGT_SHOW_ERROR',
    OPEN_OPTIONS: 'LVGT_OPEN_OPTIONS',
  };

  const SETTINGS_STORAGE_KEY = 'lvgt_settings';
  const DEFAULT_HOTKEY = {
    code: 'PrintScreen',
    key: 'PrintScreen',
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  };

  const EDITABLE_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel', 'email']);
  const SNAPSHOT_TTL_MS = 10000;
  const snapshots = new Map();
  let lastContextSnapshot = null;
  let uiHost = null;
  let shadowRoot = null;
  let autoHideTimer = null;
  let loadingWatchdogTimer = null;
  let activeCleanup = null;
  let quickHotkeyEnabled = true;
  let quickHotkey = { ...DEFAULT_HOTKEY };
  let lastHotkeyTriggerAt = 0;

  /**
   * Capture current highlighted text and target element (input, textarea, contenteditable, or static text).
   */
  function captureCurrentSelection() {
    const activeEl = getDeepActiveElement(document);
    if (isTextFormControl(activeEl)) {
      const start = activeEl.selectionStart;
      const end = activeEl.selectionEnd;
      if (typeof start === 'number' && typeof end === 'number' && start !== end) {
        const text = activeEl.value.slice(start, end);
        if (text.trim()) {
          return createSnapshot({
            kind: 'input',
            element: activeEl,
            start,
            end,
            text,
            rect: safeRect(activeEl.getBoundingClientRect()),
          });
        }
      }
    }

    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const text = selection.toString();
      if (text && text.trim()) {
        const range = selection.getRangeAt(0).cloneRange();
        const containerEl =
          range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement;

        const editableRoot = findEditableRoot(containerEl);
        const rawRect = range.getBoundingClientRect();
        const fallbackRect = containerEl ? containerEl.getBoundingClientRect() : null;
        const rect =
          rawRect && (rawRect.width > 0 || rawRect.height > 0)
            ? safeRect(rawRect)
            : safeRect(fallbackRect);

        return createSnapshot({
          kind: editableRoot ? 'contenteditable' : 'readonly',
          element: editableRoot || containerEl || null,
          range,
          text,
          rect,
        });
      }
    }

    return null;
  }

  function createSnapshot(data) {
    const snapshotId = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const record = {
      snapshotId,
      createdAt: Date.now(),
      ...data,
    };

    snapshots.set(snapshotId, record);
    if (snapshots.size > 6) {
      const oldestKey = snapshots.keys().next().value;
      snapshots.delete(oldestKey);
    }
    return record;
  }

  function getDeepActiveElement(root) {
    let current = root.activeElement;
    while (current && current.shadowRoot && current.shadowRoot.activeElement) {
      current = current.shadowRoot.activeElement;
    }
    return current;
  }

  function isTextFormControl(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toUpperCase();
    if (tag === 'TEXTAREA') {
      return !el.readOnly && !el.disabled;
    }
    if (tag === 'INPUT') {
      const type = String(el.type || '').toLowerCase();
      return EDITABLE_INPUT_TYPES.has(type) && !el.readOnly && !el.disabled;
    }
    return false;
  }

  function findEditableRoot(node) {
    let cur = node;
    while (cur && cur.nodeType === Node.ELEMENT_NODE) {
      if (cur.isContentEditable) {
        // Walk up to the outermost contentEditable container.
        let root = cur;
        while (root.parentElement && root.parentElement.isContentEditable) {
          root = root.parentElement;
        }
        return root;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function safeRect(rect) {
    if (!rect) {
      return { top: 80, left: window.innerWidth / 2 - 160, bottom: 110, right: window.innerWidth / 2 + 160, width: 320, height: 30 };
    }
    return {
      top: rect.top,
      left: rect.left,
      bottom: rect.bottom,
      right: rect.right,
      width: rect.width,
      height: rect.height,
    };
  }

  // Snapshot selection immediately when user opens context menu so focus drift never loses range.
  document.addEventListener(
    'contextmenu',
    () => {
      const snap = captureCurrentSelection();
      if (snap) {
        lastContextSnapshot = snap;
      }
    },
    true,
  );

  // ==================== 1-Tap Quick Hotkey (Default: PrtSc) ====================

  function applyHotkeySettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (typeof settings.quickHotkeyEnabled === 'boolean') {
      quickHotkeyEnabled = settings.quickHotkeyEnabled;
    }
    if (settings.quickHotkey && typeof settings.quickHotkey === 'object' && settings.quickHotkey.code) {
      quickHotkey = { ...DEFAULT_HOTKEY, ...settings.quickHotkey };
    }
  }

  function loadInitialHotkeySettings() {
    try {
      if (chrome?.storage?.local?.get) {
        chrome.storage.local.get(SETTINGS_STORAGE_KEY, (res) => {
          applyHotkeySettings(res?.[SETTINGS_STORAGE_KEY]);
        });
      }
      if (chrome?.storage?.onChanged?.addListener) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName === 'local' && changes?.[SETTINGS_STORAGE_KEY]?.newValue) {
            applyHotkeySettings(changes[SETTINGS_STORAGE_KEY].newValue);
          }
        });
      }
    } catch {
      // Ignore in test environments without chrome.storage
    }
  }

  function isPrintScreenConfig(cfg) {
    return cfg?.code === 'PrintScreen' || cfg?.key === 'PrintScreen';
  }

  function matchesQuickHotkey(event, cfg) {
    if (!cfg || !quickHotkeyEnabled) return false;
    if (Boolean(event.ctrlKey) !== Boolean(cfg.ctrl)) return false;
    if (Boolean(event.altKey) !== Boolean(cfg.alt)) return false;
    if (Boolean(event.shiftKey) !== Boolean(cfg.shift)) return false;
    if (Boolean(event.metaKey) !== Boolean(cfg.meta)) return false;

    if (isPrintScreenConfig(cfg)) {
      return (
        event.key === 'PrintScreen' ||
        event.code === 'PrintScreen' ||
        event.keyCode === 44
      );
    }

    if (cfg.code && event.code === cfg.code) return true;
    if (cfg.key && typeof event.key === 'string') {
      return event.key.toLowerCase() === String(cfg.key).toLowerCase();
    }
    return false;
  }

  function triggerQuickHotkeyTranslation(event) {
    const now = Date.now();
    if (now - lastHotkeyTriggerAt < 400) return;

    const snap = captureCurrentSelection();
    if (!snap || !snap.text || !snap.text.trim()) {
      return;
    }

    lastHotkeyTriggerAt = now;
    lastContextSnapshot = snap;
    event.preventDefault();
    event.stopPropagation();

    try {
      chrome.runtime.sendMessage({
        type: MSG.TRANSLATE_SELECTION,
        snapshotId: snap.snapshotId,
        kind: snap.kind,
        text: snap.text,
      });
    } catch {
      // Ignore disconnected extension context
    }
  }

  // On Windows, PrintScreen often fires only keyup (not keydown); use keyup for PrintScreen and keydown for other keys.
  window.addEventListener(
    'keyup',
    (event) => {
      if (isPrintScreenConfig(quickHotkey) && matchesQuickHotkey(event, quickHotkey)) {
        triggerQuickHotkeyTranslation(event);
      }
    },
    true,
  );

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.repeat) return;
      if (!isPrintScreenConfig(quickHotkey) && matchesQuickHotkey(event, quickHotkey)) {
        triggerQuickHotkeyTranslation(event);
      }
    },
    true,
  );

  loadInitialHotkeySettings();

  /**
   * Set value on <input>/<textarea> using native descriptor so React/Vue state stays in sync.
   */
  function setNativeControlValue(el, nextValue) {
    const proto =
      el.tagName.toUpperCase() === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, nextValue);
    } else {
      el.value = nextValue;
    }
  }

  /**
   * Replace text inside an <input> or <textarea> and return an undo callback.
   */
  function replaceInInputControl(snapshot, newText) {
    const el = snapshot.element;
    if (!el || !el.isConnected || el.readOnly || el.disabled) {
      return { ok: false };
    }

    const prevValue = el.value;
    const { start, end } = snapshot;
    const expectedValue = prevValue.slice(0, start) + newText + prevValue.slice(end);

    try {
      el.focus({ preventScroll: true });
      el.setSelectionRange(start, end);

      let replacedByCommand = false;
      try {
        replacedByCommand = document.execCommand('insertText', false, newText);
      } catch {
        replacedByCommand = false;
      }

      if (!replacedByCommand || el.value !== expectedValue) {
        setNativeControlValue(el, expectedValue);
        const caretPos = start + newText.length;
        el.setSelectionRange(caretPos, caretPos);
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertText',
            data: newText,
          }),
        );
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }

      if (el.value !== expectedValue) {
        return { ok: false };
      }

      return {
        ok: true,
        undo: () => {
          if (!el.isConnected) return;
          el.focus({ preventScroll: true });
          setNativeControlValue(el, prevValue);
          el.setSelectionRange(start, end);
          el.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              cancelable: true,
              inputType: 'historyUndo',
            }),
          );
          el.dispatchEvent(new Event('change', { bubbles: true }));
        },
      };
    } catch {
      return { ok: false };
    }
  }

  /**
   * Replace text inside a contentEditable editor (Messenger, Gmail, Discord, Notion, X...).
   */
  function replaceInContentEditable(snapshot, newText) {
    const root = snapshot.element;
    const range = snapshot.range;
    if (!root || !root.isConnected || !range) {
      return { ok: false };
    }

    const originalText = snapshot.text;
    const beforeSnapshotText = root.innerText;

    try {
      root.focus({ preventScroll: true });
      const sel = window.getSelection();
      if (!sel) return { ok: false };

      sel.removeAllRanges();
      sel.addRange(range);

      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, newText);
      } catch {
        inserted = false;
      }

      if (!inserted && root.innerText === beforeSnapshotText) {
        try {
          const dt = new DataTransfer();
          dt.setData('text/plain', newText);
          const pasteEvt = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
          root.dispatchEvent(pasteEvt);
        } catch {
          // Ignore clipboard synthesis error
        }
      }

      if (root.innerText === beforeSnapshotText && originalText !== newText) {
        return { ok: false };
      }

      return {
        ok: true,
        undo: () => {
          if (!root.isConnected) return;
          root.focus({ preventScroll: true });
          try {
            const didUndo = document.execCommand('undo');
            if (!didUndo) {
              throw new Error('undo failed');
            }
          } catch {
            // Fallback: replace the newly inserted text if selection still sits at its end
            const curSel = window.getSelection();
            if (curSel && curSel.rangeCount > 0) {
              const r = curSel.getRangeAt(0);
              if (r.startContainer.nodeType === Node.TEXT_NODE) {
                const nodeText = r.startContainer.textContent || '';
                const idx = nodeText.lastIndexOf(newText);
                if (idx !== -1) {
                  const restoreRange = document.createRange();
                  restoreRange.setStart(r.startContainer, idx);
                  restoreRange.setEnd(r.startContainer, idx + newText.length);
                  curSel.removeAllRanges();
                  curSel.addRange(restoreRange);
                  document.execCommand('insertText', false, originalText);
                }
              }
            }
          }
        },
      };
    } catch {
      return { ok: false };
    }
  }

  function attemptReplace(snapshot, newText) {
    if (!snapshot) return { ok: false };
    if (snapshot.kind === 'input') {
      return replaceInInputControl(snapshot, newText);
    }
    if (snapshot.kind === 'contenteditable') {
      return replaceInContentEditable(snapshot, newText);
    }
    return { ok: false };
  }

  // ==================== Shadow DOM UI ====================

  function ensureShadowUI() {
    if (uiHost && uiHost.isConnected && shadowRoot) {
      return shadowRoot;
    }

    uiHost = document.createElement('div');
    uiHost.id = 'lvgt-gemini-extension-host';
    uiHost.style.all = 'initial';
    uiHost.style.position = 'fixed';
    uiHost.style.zIndex = '2147483647';
    uiHost.style.top = '0';
    uiHost.style.left = '0';
    uiHost.style.width = '0';
    uiHost.style.height = '0';
    uiHost.style.pointerEvents = 'none';

    shadowRoot = uiHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      }
      * {
        box-sizing: border-box;
      }
      .lvgt-toast {
        position: fixed;
        right: 20px;
        bottom: 20px;
        max-width: 390px;
        min-width: 260px;
        background: rgba(15, 23, 42, 0.96);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 12px;
        padding: 12px 14px;
        box-shadow: 0 14px 36px rgba(2, 6, 23, 0.35);
        backdrop-filter: blur(10px);
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
        font-size: 13px;
        line-height: 1.45;
        animation: lvgtSlideUp 0.18s ease-out;
      }
      .lvgt-toast.error {
        border-color: rgba(248, 113, 113, 0.5);
        background: rgba(30, 15, 20, 0.96);
      }
      .lvgt-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .lvgt-title {
        font-weight: 600;
        display: flex;
        align-items: center;
        gap: 7px;
      }
      .lvgt-spinner {
        width: 14px;
        height: 14px;
        border: 2px solid rgba(96, 165, 250, 0.35);
        border-top-color: #60a5fa;
        border-radius: 50%;
        animation: lvgtSpin 0.75s linear infinite;
        flex-shrink: 0;
      }
      .lvgt-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(59, 130, 246, 0.2);
        color: #93c5fd;
        border: 1px solid rgba(96, 165, 250, 0.3);
      }
      .lvgt-badge.fallback {
        background: rgba(245, 158, 11, 0.2);
        color: #fcd34d;
        border-color: rgba(251, 191, 36, 0.35);
      }
      .lvgt-muted {
        color: #cbd5e1;
        font-size: 12px;
      }
      .lvgt-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .lvgt-btn {
        appearance: none;
        border: 1px solid rgba(148, 163, 184, 0.35);
        background: rgba(255, 255, 255, 0.08);
        color: #f8fafc;
        border-radius: 7px;
        padding: 5px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease;
      }
      .lvgt-btn:hover {
        background: rgba(255, 255, 255, 0.16);
      }
      .lvgt-btn.primary {
        background: linear-gradient(135deg, #2563eb, #7c3aed);
        border-color: transparent;
      }
      .lvgt-btn.primary:hover {
        filter: brightness(1.08);
      }
      .lvgt-close {
        appearance: none;
        background: transparent;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        font-size: 16px;
        line-height: 1;
        padding: 2px 4px;
      }
      .lvgt-close:hover {
        color: #f8fafc;
      }
      .lvgt-card {
        position: fixed;
        width: 370px;
        max-width: calc(100vw - 24px);
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 14px;
        padding: 14px;
        box-shadow: 0 20px 44px rgba(2, 6, 23, 0.45);
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        gap: 10px;
        font-size: 13px;
        animation: lvgtSlideUp 0.16s ease-out;
      }
      .lvgt-source-preview {
        font-size: 11.5px;
        color: #94a3b8;
        background: rgba(30, 41, 59, 0.7);
        border-radius: 8px;
        padding: 6px 9px;
        max-height: 56px;
        overflow-y: auto;
        white-space: pre-wrap;
      }
      .lvgt-result-box {
        width: 100%;
        min-height: 76px;
        max-height: 180px;
        resize: vertical;
        border-radius: 9px;
        border: 1px solid rgba(96, 165, 250, 0.35);
        background: rgba(15, 23, 42, 0.9);
        color: #f8fafc;
        padding: 9px 10px;
        font-family: inherit;
        font-size: 13.5px;
        line-height: 1.5;
        outline: none;
      }
      .lvgt-tip {
        font-size: 12px;
        color: #bae6fd;
        background: rgba(14, 116, 144, 0.22);
        border: 1px solid rgba(56, 189, 248, 0.25);
        border-radius: 8px;
        padding: 7px 9px;
        line-height: 1.4;
      }
      .lvgt-attempts {
        font-size: 11px;
        color: #fca5a5;
        background: rgba(127, 29, 29, 0.28);
        border-radius: 8px;
        padding: 6px 8px;
        max-height: 90px;
        overflow-y: auto;
      }
      @keyframes lvgtSpin {
        to { transform: rotate(360deg); }
      }
      @keyframes lvgtSlideUp {
        from { opacity: 0; transform: translateY(8px); }
        to { opacity: 1; transform: translateY(0); }
      }
    `;

    const container = document.createElement('div');
    container.id = 'lvgt-container';
    shadowRoot.appendChild(style);
    shadowRoot.appendChild(container);
    (document.body || document.documentElement).appendChild(uiHost);
    return shadowRoot;
  }

  function createEl(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.id) node.id = options.id;
    if (options.title) node.title = options.title;
    if (options.type) node.type = options.type;
    if (options.text !== undefined) node.textContent = String(options.text);
    if (options.attrs) {
      for (const [k, v] of Object.entries(options.attrs)) {
        node.setAttribute(k, v);
      }
    }
    for (const child of children) {
      if (child) node.appendChild(child);
    }
    return node;
  }

  function clearUI() {
    if (autoHideTimer) {
      clearTimeout(autoHideTimer);
      autoHideTimer = null;
    }
    if (loadingWatchdogTimer) {
      clearTimeout(loadingWatchdogTimer);
      loadingWatchdogTimer = null;
    }
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
    if (!shadowRoot) return;
    const container = shadowRoot.getElementById('lvgt-container');
    if (container) container.replaceChildren();
  }

  function scheduleAutoHide(ms) {
    if (autoHideTimer) clearTimeout(autoHideTimer);
    autoHideTimer = setTimeout(() => {
      clearUI();
    }, ms);
  }

  function armLoadingWatchdog(maxWaitMs = 60000) {
    if (loadingWatchdogTimer) clearTimeout(loadingWatchdogTimer);
    const budget = Math.max(15000, Math.min(180000, Number(maxWaitMs) || 60000));
    loadingWatchdogTimer = setTimeout(() => {
      loadingWatchdogTimer = null;
      renderErrorToast({
        errorType: 'TIMEOUT_WATCHDOG',
        errorMessage:
          'Quá thời gian chờ phản hồi từ Gemini. Hãy kiểm tra kết nối mạng, API Key hoặc giảm Timeout trong Cài đặt rồi thử lại.',
        attempts: [],
      });
    }, budget);
  }

  function cancelActiveTranslation() {
    clearUI();
    try {
      chrome.runtime.sendMessage({ type: MSG.CANCEL_TRANSLATION });
    } catch {
      // Ignore disconnected context
    }
  }

  function renderLoadingToast(languageLabel, maxWaitMs = 60000) {
    const root = ensureShadowUI();
    clearUI();
    const container = root.getElementById('lvgt-container');

    const closeBtn = createEl('button', {
      className: 'lvgt-close',
      title: 'Hủy',
      type: 'button',
      text: '×',
    });
    closeBtn.addEventListener('click', cancelActiveTranslation);

    const cancelBtn = createEl('button', {
      className: 'lvgt-btn',
      type: 'button',
      text: 'Hủy',
      attrs: { 'data-action': 'cancel' },
    });
    cancelBtn.addEventListener('click', cancelActiveTranslation);

    const toast = createEl('div', { className: 'lvgt-toast' }, [
      createEl('div', { className: 'lvgt-row' }, [
        createEl('div', { className: 'lvgt-title' }, [
          createEl('span', { className: 'lvgt-spinner' }),
          createEl('span', { text: `Đang chuyển sang ${languageLabel}...` }),
        ]),
        closeBtn,
      ]),
      createEl('div', { className: 'lvgt-row' }, [
        createEl('div', {
          id: 'lvgt-loading-detail',
          className: 'lvgt-muted',
          text: 'Đang kết nối Gemini theo chuỗi ưu tiên model...',
        }),
        cancelBtn,
      ]),
    ]);

    container.appendChild(toast);
    armLoadingWatchdog(maxWaitMs);
  }

  function updateLoadingToast(detail, maxWaitMs) {
    if (!shadowRoot) return;
    const detailEl = shadowRoot.getElementById('lvgt-loading-detail');
    if (detailEl && detail) {
      detailEl.textContent = detail;
    }
    if (maxWaitMs) {
      armLoadingWatchdog(maxWaitMs);
    }
  }

  function renderSuccessToast({ langLabel, modelUsed, usedFallback, undo }) {
    const root = ensureShadowUI();
    clearUI();
    const container = root.getElementById('lvgt-container');

    const badgeClass = usedFallback ? 'lvgt-badge fallback' : 'lvgt-badge';
    const badgePrefix = usedFallback ? '⚡ Fallback:' : '✓ Model:';

    const closeBtn = createEl('button', {
      className: 'lvgt-close',
      title: 'Đóng',
      type: 'button',
      text: '×',
    });
    closeBtn.addEventListener('click', clearUI);

    const actions = createEl('div', { className: 'lvgt-actions' });
    if (undo) {
      const undoBtn = createEl('button', {
        className: 'lvgt-btn',
        type: 'button',
        text: 'Hoàn tác',
        attrs: { 'data-action': 'undo' },
      });
      undoBtn.addEventListener('click', () => {
        undo();
        clearUI();
      });
      actions.appendChild(undoBtn);
    }

    const toast = createEl('div', { className: 'lvgt-toast' }, [
      createEl('div', { className: 'lvgt-row' }, [
        createEl('div', { className: 'lvgt-title', text: `✓ Đã chuyển sang ${langLabel}` }),
        closeBtn,
      ]),
      createEl('div', { className: 'lvgt-row' }, [
        createEl('span', { className: badgeClass, text: `${badgePrefix} ${modelUsed}` }),
        actions,
      ]),
    ]);

    toast.addEventListener('mouseenter', () => {
      if (autoHideTimer) clearTimeout(autoHideTimer);
    });
    toast.addEventListener('mouseleave', () => scheduleAutoHide(4500));

    container.appendChild(toast);
    scheduleAutoHide(5500);
  }

  function renderErrorToast({ errorType, errorMessage, attempts }) {
    const root = ensureShadowUI();
    clearUI();
    const container = root.getElementById('lvgt-container');

    const closeBtn = createEl('button', {
      className: 'lvgt-close',
      title: 'Đóng',
      type: 'button',
      text: '×',
    });
    closeBtn.addEventListener('click', clearUI);

    const children = [
      createEl('div', { className: 'lvgt-row' }, [
        createEl('div', { className: 'lvgt-title', text: '⚠️ Không thể chuyển ngữ' }),
        closeBtn,
      ]),
      createEl('div', { className: 'lvgt-muted', text: errorMessage || 'Đã xảy ra lỗi.' }),
    ];

    if (Array.isArray(attempts) && attempts.length > 0) {
      const attemptsBox = createEl('div', { className: 'lvgt-attempts' });
      attempts.forEach((a, idx) => {
        if (idx > 0) attemptsBox.appendChild(document.createElement('br'));
        attemptsBox.appendChild(
          document.createTextNode(`• ${a.modelId}: ${a.reason || a.message || 'Lỗi'}`),
        );
      });
      children.push(attemptsBox);
    }

    if (errorType === 'FATAL_AUTH') {
      const optBtn = createEl('button', {
        className: 'lvgt-btn primary',
        type: 'button',
        text: 'Mở Cài đặt API Key',
        attrs: { 'data-action': 'options' },
      });
      optBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: MSG.OPEN_OPTIONS });
        clearUI();
      });
      children.push(createEl('div', { className: 'lvgt-actions' }, [optBtn]));
    }

    const toast = createEl('div', { className: 'lvgt-toast error' }, children);
    container.appendChild(toast);
    scheduleAutoHide(9000);
  }

  function renderPreviewCard({
    snapshot,
    sourceText,
    translation,
    tip,
    langLabel,
    modelUsed,
    usedFallback,
  }) {
    const root = ensureShadowUI();
    clearUI();
    const container = root.getElementById('lvgt-container');

    const rect = snapshot?.rect || safeRect(null);
    const cardWidth = 370;
    const margin = 12;
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - cardWidth - margin));
    const preferBelow = rect.bottom + 260 < window.innerHeight;
    const top = preferBelow
      ? Math.min(rect.bottom + 8, window.innerHeight - 240)
      : Math.max(margin, rect.top - 250);

    const canApply = Boolean(snapshot && (snapshot.kind === 'input' || snapshot.kind === 'contenteditable'));
    const badgeClass = usedFallback ? 'lvgt-badge fallback' : 'lvgt-badge';
    const badgeLabel = usedFallback ? `⚡ Fallback: ${modelUsed}` : `Model: ${modelUsed}`;

    const closeBtn = createEl('button', {
      className: 'lvgt-close',
      title: 'Đóng',
      type: 'button',
      text: '×',
    });
    closeBtn.addEventListener('click', clearUI);

    const textarea = createEl('textarea', {
      className: 'lvgt-result-box',
      attrs: { spellcheck: 'false' },
    });
    textarea.value = translation;

    const copyBtn = createEl('button', {
      className: `lvgt-btn ${canApply ? '' : 'primary'}`,
      type: 'button',
      text: 'Sao chép',
      attrs: { 'data-action': 'copy' },
    });
    copyBtn.addEventListener('click', async () => {
      await copyTextToClipboard(textarea.value);
      copyBtn.textContent = '✓ Đã sao chép';
      setTimeout(() => {
        if (copyBtn.isConnected) copyBtn.textContent = 'Sao chép';
      }, 1500);
    });

    const actionButtons = [];
    if (canApply) {
      const applyBtn = createEl('button', {
        className: 'lvgt-btn primary',
        type: 'button',
        text: 'Áp dụng (Thay thế)',
        attrs: { 'data-action': 'apply' },
      });
      applyBtn.addEventListener('click', () => {
        const res = attemptReplace(snapshot, textarea.value);
        if (res.ok) {
          renderSuccessToast({
            langLabel,
            modelUsed,
            usedFallback,
            undo: res.undo,
          });
        } else {
          copyBtn.click();
        }
      });
      actionButtons.push(applyBtn);
    }
    actionButtons.push(copyBtn);

    const cardChildren = [
      createEl('div', { className: 'lvgt-row' }, [
        createEl('div', { className: 'lvgt-title', text: langLabel }),
        createEl('div', { className: 'lvgt-actions' }, [
          createEl('span', { className: badgeClass, text: badgeLabel }),
          closeBtn,
        ]),
      ]),
      createEl('div', {
        className: 'lvgt-source-preview',
        title: 'Văn bản gốc',
        text: sourceText,
      }),
      textarea,
    ];

    if (tip) {
      cardChildren.push(createEl('div', { className: 'lvgt-tip', text: `💡 ${tip}` }));
    }
    cardChildren.push(createEl('div', { className: 'lvgt-actions' }, actionButtons));

    const card = createEl('div', { className: 'lvgt-card' }, cardChildren);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;

    const onEsc = (e) => {
      if (e.key === 'Escape') {
        clearUI();
      }
    };
    document.addEventListener('keydown', onEsc, true);
    activeCleanup = () => {
      document.removeEventListener('keydown', onEsc, true);
    };

    container.appendChild(card);
  }

  async function copyTextToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      helper.remove();
    }
  }

  // ==================== Message Listener ====================

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === MSG.GET_SELECTION_SNAPSHOT) {
      let snap = captureCurrentSelection();
      if (!snap && lastContextSnapshot && Date.now() - lastContextSnapshot.createdAt < SNAPSHOT_TTL_MS) {
        snap = lastContextSnapshot;
      }

      sendResponse(
        snap
          ? {
              snapshotId: snap.snapshotId,
              kind: snap.kind,
              text: snap.text,
            }
          : null,
      );
      return false;
    }

    if (message.type === MSG.SHOW_LOADING) {
      renderLoadingToast(message.languageLabel || 'ngôn ngữ đích', message.maxWaitMs);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.UPDATE_LOADING) {
      updateLoadingToast(message.detail, message.maxWaitMs);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.SHOW_ERROR) {
      renderErrorToast(message);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MSG.APPLY_TRANSLATION) {
      const snap =
        (message.snapshotId && snapshots.get(message.snapshotId)) ||
        lastContextSnapshot ||
        captureCurrentSelection();

      const wantsAutoReplace =
        message.displayMode !== 'preview' &&
        snap &&
        (snap.kind === 'input' || snap.kind === 'contenteditable');

      if (wantsAutoReplace) {
        const replaced = attemptReplace(snap, message.translation);
        if (replaced.ok) {
          renderSuccessToast({
            langLabel: message.langLabel,
            modelUsed: message.modelUsed,
            usedFallback: message.usedFallback,
            undo: replaced.undo,
          });
          sendResponse({ ok: true, mode: 'replaced' });
          return false;
        }
      }

      renderPreviewCard({
        snapshot: snap,
        sourceText: message.sourceText,
        translation: message.translation,
        tip: message.tip,
        langLabel: message.langLabel,
        modelUsed: message.modelUsed,
        usedFallback: message.usedFallback,
      });
      sendResponse({ ok: true, mode: 'preview' });
      return false;
    }

    return false;
  });
})();
