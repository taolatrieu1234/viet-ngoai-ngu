import { DEFAULT_QUICK_HOTKEY, MESSAGE_TYPES } from '../shared/constants.js';
import {
  clearCooldowns,
  clearHistory,
  getHistory,
  getSettings,
  resetModelChain,
  saveSettings,
} from '../shared/storage.js';
import {
  copyToClipboard,
  escapeHtml,
  formatDateTime,
  formatLanguageLabel,
} from '../shared/ui-helpers.js';

const optApiKey = document.getElementById('optApiKey');
const optToggleKeyBtn = document.getElementById('optToggleKeyBtn');
const optSaveKeyBtn = document.getElementById('optSaveKeyBtn');
const optTestKeyBtn = document.getElementById('optTestKeyBtn');
const optKeyFeedback = document.getElementById('optKeyFeedback');

const optDisplayMode = document.getElementById('optDisplayMode');
const optTone = document.getElementById('optTone');
const optTimeoutSec = document.getElementById('optTimeoutSec');
const optIncludeTip = document.getElementById('optIncludeTip');
const optSmartCooldown = document.getElementById('optSmartCooldown');

const optQuickHotkeyEnabled = document.getElementById('optQuickHotkeyEnabled');
const optDefaultLanguage = document.getElementById('optDefaultLanguage');
const hotkeyDisplay = document.getElementById('hotkeyDisplay');
const recordHotkeyBtn = document.getElementById('recordHotkeyBtn');

const modelChainList = document.getElementById('modelChainList');
const resetChainBtn = document.getElementById('resetChainBtn');
const openShortcutsBtn = document.getElementById('openShortcutsBtn');

const historySearchInput = document.getElementById('historySearchInput');
const historyLangFilter = document.getElementById('historyLangFilter');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');
const historyList = document.getElementById('historyList');

let currentSettings = null;
let allHistory = [];
let isRecordingHotkey = false;

const PRESET_HOTKEYS = {
  PrintScreen: { ...DEFAULT_QUICK_HOTKEY },
  Insert: { code: 'Insert', key: 'Insert', ctrl: false, alt: false, shift: false, meta: false, label: 'Insert' },
  F8: { code: 'F8', key: 'F8', ctrl: false, alt: false, shift: false, meta: false, label: 'F8' },
  Pause: { code: 'Pause', key: 'Pause', ctrl: false, alt: false, shift: false, meta: false, label: 'Pause' },
};

async function init() {
  const [settings, history] = await Promise.all([getSettings(), getHistory()]);
  currentSettings = settings;
  allHistory = history;

  optApiKey.value = settings.apiKey || '';
  optDisplayMode.value = settings.displayMode;
  optTone.value = settings.tone;
  optTimeoutSec.value = Math.round((settings.timeoutMs || 10000) / 1000);
  optIncludeTip.checked = Boolean(settings.includeTipInPreview);
  optSmartCooldown.checked = Boolean(settings.smartCooldown);

  optQuickHotkeyEnabled.checked = settings.quickHotkeyEnabled !== false;
  optDefaultLanguage.value = settings.defaultLanguage || 'en';
  renderHotkeyBadge();

  renderModelChain();
  renderHistory();
}

function formatHotkeyLabel(cfg) {
  if (!cfg) return DEFAULT_QUICK_HOTKEY.label;
  if (cfg.label) return cfg.label;
  const parts = [];
  if (cfg.ctrl) parts.push('Ctrl');
  if (cfg.alt) parts.push('Alt');
  if (cfg.shift) parts.push('Shift');
  if (cfg.meta) parts.push('Win');
  parts.push(cfg.key || cfg.code);
  return parts.join(' + ');
}

function renderHotkeyBadge() {
  const cfg = currentSettings?.quickHotkey || DEFAULT_QUICK_HOTKEY;
  hotkeyDisplay.textContent = formatHotkeyLabel(cfg);
}

function showKeyFeedback(message, ok) {
  optKeyFeedback.hidden = false;
  optKeyFeedback.textContent = message;
  optKeyFeedback.className = `feedback ${ok ? 'ok' : 'error'}`;
}

function renderModelChain() {
  const chain = currentSettings.modelChain || [];
  modelChainList.innerHTML = chain
    .map(
      (model, index) => `
      <li class="chain-item ${model.enabled === false ? 'disabled' : ''}" data-index="${index}">
        <div class="chain-left">
          <span class="rank-badge">${index + 1}</span>
          <div>
            <div class="model-id">${escapeHtml(model.id)}</div>
            <div class="model-role">${escapeHtml(model.role || '')}</div>
          </div>
        </div>
        <div class="chain-controls">
          <label class="checkbox-row">
            <input type="checkbox" data-action="toggle" ${model.enabled !== false ? 'checked' : ''} />
            <span>Bật</span>
          </label>
          <button type="button" class="btn secondary small" data-action="up" ${index === 0 ? 'disabled' : ''} title="Ưu tiên cao hơn">▲</button>
          <button type="button" class="btn secondary small" data-action="down" ${index === chain.length - 1 ? 'disabled' : ''} title="Ưu tiên thấp hơn">▼</button>
        </div>
      </li>
    `,
    )
    .join('');
}

function renderHistory() {
  const keyword = historySearchInput.value.trim().toLowerCase();
  const langFilter = historyLangFilter.value;

  const filtered = allHistory.filter((item) => {
    if (langFilter !== 'all' && item.targetLangId !== langFilter) {
      return false;
    }
    if (!keyword) return true;
    const haystack = `${item.sourceText || ''} ${item.translatedText || ''} ${item.modelUsed || ''}`.toLowerCase();
    return haystack.includes(keyword);
  });

  if (filtered.length === 0) {
    historyList.innerHTML =
      '<div class="history-empty">Chưa có mục lịch sử nào khớp bộ lọc. Hãy bôi đen câu tiếng Việt trên web và chuột phải để bắt đầu!</div>';
    return;
  }

  historyList.innerHTML = filtered
    .map(
      (item) => `
      <article class="history-card" data-id="${escapeHtml(item.id)}">
        <div class="history-meta">
          <div class="badges">
            <span class="pill">${escapeHtml(formatLanguageLabel(item.targetLangId))}</span>
            <span class="pill ${item.usedFallback ? 'fallback' : ''}">
              ${item.usedFallback ? '⚡ Fallback:' : '✓'} ${escapeHtml(item.modelUsed || '')}
            </span>
            <span>${item.latencyMs ? `${item.latencyMs}ms` : ''}</span>
          </div>
          <div class="row">
            <span>${escapeHtml(formatDateTime(item.createdAt))}</span>
            <button type="button" class="btn secondary small" data-action="copy-history">Sao chép</button>
          </div>
        </div>
        <div class="history-src">${escapeHtml(item.sourceText)}</div>
        <div class="history-dst">${escapeHtml(item.translatedText)}</div>
        ${item.tip ? `<div class="history-tip">💡 ${escapeHtml(item.tip)}</div>` : ''}
      </article>
    `,
    )
    .join('');
}

optToggleKeyBtn.addEventListener('click', () => {
  const showing = optApiKey.type === 'text';
  optApiKey.type = showing ? 'password' : 'text';
  optToggleKeyBtn.textContent = showing ? 'Hiện' : 'Ẩn';
});

optSaveKeyBtn.addEventListener('click', async () => {
  const apiKey = optApiKey.value.trim();
  currentSettings = await saveSettings({ apiKey });
  showKeyFeedback(
    apiKey ? 'Đã lưu Gemini API Key.' : 'Đã xóa API Key.',
    Boolean(apiKey),
  );
});

optTestKeyBtn.addEventListener('click', async () => {
  const apiKey = optApiKey.value.trim();
  currentSettings = await saveSettings({ apiKey });
  optTestKeyBtn.disabled = true;
  optTestKeyBtn.textContent = 'Đang kiểm tra...';

  try {
    const res = await chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.TEST_API_KEY,
      apiKey,
    });
    showKeyFeedback(res?.message || 'Không rõ kết quả.', Boolean(res?.ok));
  } catch (err) {
    showKeyFeedback(err?.message || 'Lỗi kiểm tra API Key.', false);
  } finally {
    optTestKeyBtn.disabled = false;
    optTestKeyBtn.textContent = 'Kiểm tra';
  }
});

optDisplayMode.addEventListener('change', async () => {
  currentSettings = await saveSettings({ displayMode: optDisplayMode.value });
});

optTone.addEventListener('change', async () => {
  currentSettings = await saveSettings({ tone: optTone.value });
});

optTimeoutSec.addEventListener('change', async () => {
  const sec = Math.min(60, Math.max(3, Number(optTimeoutSec.value) || 10));
  optTimeoutSec.value = sec;
  currentSettings = await saveSettings({ timeoutMs: sec * 1000 });
});

optIncludeTip.addEventListener('change', async () => {
  currentSettings = await saveSettings({ includeTipInPreview: optIncludeTip.checked });
});

optSmartCooldown.addEventListener('change', async () => {
  currentSettings = await saveSettings({ smartCooldown: optSmartCooldown.checked });
  if (!optSmartCooldown.checked) {
    await clearCooldowns();
  }
});

optQuickHotkeyEnabled.addEventListener('change', async () => {
  currentSettings = await saveSettings({ quickHotkeyEnabled: optQuickHotkeyEnabled.checked });
});

optDefaultLanguage.addEventListener('change', async () => {
  currentSettings = await saveSettings({ defaultLanguage: optDefaultLanguage.value });
});

document.querySelectorAll('button[data-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const preset = PRESET_HOTKEYS[btn.dataset.preset];
    if (!preset) return;
    isRecordingHotkey = false;
    recordHotkeyBtn.textContent = 'Ghi phím tùy ý';
    currentSettings = await saveSettings({ quickHotkey: { ...preset } });
    renderHotkeyBadge();
  });
});

function stopHotkeyRecording() {
  isRecordingHotkey = false;
  recordHotkeyBtn.textContent = 'Ghi phím tùy ý';
  renderHotkeyBadge();
}

function handleRecordedKeyEvent(event) {
  if (!isRecordingHotkey) return;
  const modifierOnly = ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key);
  if (modifierOnly) return;

  event.preventDefault();
  event.stopPropagation();

  if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    stopHotkeyRecording();
    return;
  }

  const isPrtSc = event.key === 'PrintScreen' || event.code === 'PrintScreen' || event.keyCode === 44;
  const nextHotkey = isPrtSc
    ? {
        ...DEFAULT_QUICK_HOTKEY,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        shift: event.shiftKey,
        meta: event.metaKey,
        label: event.ctrlKey || event.altKey || event.shiftKey ? '' : DEFAULT_QUICK_HOTKEY.label,
      }
    : {
        code: event.code || event.key,
        key: event.key,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        shift: event.shiftKey,
        meta: event.metaKey,
        label: '',
      };

  nextHotkey.label = formatHotkeyLabel(nextHotkey);
  isRecordingHotkey = false;
  recordHotkeyBtn.textContent = 'Ghi phím tùy ý';
  saveSettings({ quickHotkey: nextHotkey }).then((updated) => {
    currentSettings = updated;
    renderHotkeyBadge();
  });
}

recordHotkeyBtn.addEventListener('click', () => {
  isRecordingHotkey = !isRecordingHotkey;
  if (isRecordingHotkey) {
    recordHotkeyBtn.textContent = 'Đang chờ bấm phím... (Esc hủy)';
    hotkeyDisplay.textContent = 'Hãy bấm phím bất kỳ...';
  } else {
    stopHotkeyRecording();
  }
});

window.addEventListener('keydown', handleRecordedKeyEvent, true);
window.addEventListener(
  'keyup',
  (event) => {
    if (
      isRecordingHotkey &&
      (event.key === 'PrintScreen' || event.code === 'PrintScreen' || event.keyCode === 44)
    ) {
      handleRecordedKeyEvent(event);
    }
  },
  true,
);

modelChainList.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const itemEl = btn.closest('.chain-item');
  if (!itemEl) return;

  const idx = Number(itemEl.dataset.index);
  const chain = [...currentSettings.modelChain];
  const action = btn.dataset.action;

  if (action === 'up' && idx > 0) {
    [chain[idx - 1], chain[idx]] = [chain[idx], chain[idx - 1]];
  } else if (action === 'down' && idx < chain.length - 1) {
    [chain[idx + 1], chain[idx]] = [chain[idx], chain[idx + 1]];
  } else {
    return;
  }

  currentSettings = await saveSettings({ modelChain: chain, customModelOrder: true });
  renderModelChain();
});

modelChainList.addEventListener('change', async (event) => {
  const checkbox = event.target.closest('input[data-action="toggle"]');
  if (!checkbox) return;
  const itemEl = checkbox.closest('.chain-item');
  if (!itemEl) return;

  const idx = Number(itemEl.dataset.index);
  const chain = currentSettings.modelChain.map((m, i) =>
    i === idx ? { ...m, enabled: checkbox.checked } : m,
  );
  currentSettings = await saveSettings({ modelChain: chain });
  renderModelChain();
});

resetChainBtn.addEventListener('click', async () => {
  currentSettings = await resetModelChain();
  await clearCooldowns();
  renderModelChain();
});

openShortcutsBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

historySearchInput.addEventListener('input', renderHistory);
historyLangFilter.addEventListener('change', renderHistory);

clearHistoryBtn.addEventListener('click', async () => {
  await clearHistory();
  allHistory = [];
  renderHistory();
});

historyList.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action="copy-history"]');
  if (!btn) return;
  const card = btn.closest('.history-card');
  if (!card) return;

  const item = allHistory.find((entry) => entry.id === card.dataset.id);
  if (!item) return;

  const ok = await copyToClipboard(item.translatedText);
  if (ok) {
    btn.textContent = '✓ Đã chép';
    setTimeout(() => {
      btn.textContent = 'Sao chép';
    }, 1400);
  }
});

init().catch((err) => console.error('Options init failed:', err));
