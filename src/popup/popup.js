import { MESSAGE_TYPES } from '../shared/constants.js';
import { getLastModelStatus, getSettings, saveSettings } from '../shared/storage.js';
import { copyToClipboard, escapeHtml } from '../shared/ui-helpers.js';

const apiKeyInput = document.getElementById('apiKeyInput');
const toggleKeyBtn = document.getElementById('toggleKeyBtn');
const saveKeyBtn = document.getElementById('saveKeyBtn');
const testKeyBtn = document.getElementById('testKeyBtn');
const keyStatusPill = document.getElementById('keyStatusPill');
const keyFeedback = document.getElementById('keyFeedback');

const displayModeSelect = document.getElementById('displayModeSelect');
const toneSelect = document.getElementById('toneSelect');
const includeTipCheckbox = document.getElementById('includeTipCheckbox');

const quickInput = document.getElementById('quickInput');
const quickTranslateBtn = document.getElementById('quickTranslateBtn');
const quickResultBox = document.getElementById('quickResultBox');
const quickModelBadge = document.getElementById('quickModelBadge');
const quickCopyBtn = document.getElementById('quickCopyBtn');
const quickResultText = document.getElementById('quickResultText');
const quickTipText = document.getElementById('quickTipText');
const quickError = document.getElementById('quickError');

const modelStatusList = document.getElementById('modelStatusList');
const lastUsedSummary = document.getElementById('lastUsedSummary');
const openOptionsBtn = document.getElementById('openOptionsBtn');

let selectedQuickLang = 'en';

async function init() {
  const [settings, lastStatus] = await Promise.all([getSettings(), getLastModelStatus()]);

  apiKeyInput.value = settings.apiKey || '';
  updateKeyPill(Boolean(settings.apiKey), settings.apiKey ? 'Đã lưu key' : 'Chưa có key');

  displayModeSelect.value = settings.displayMode;
  toneSelect.value = settings.tone;
  includeTipCheckbox.checked = Boolean(settings.includeTipInPreview);
  selectedQuickLang = settings.defaultLanguage || 'en';
  updateLangChips();

  renderModelList(settings.modelChain, lastStatus);
}

function updateKeyPill(isOk, text, variant = null) {
  keyStatusPill.textContent = text;
  keyStatusPill.className = `pill ${variant || (isOk ? 'success' : 'warn')}`;
}

function showKeyFeedback(msg, isOk) {
  keyFeedback.hidden = false;
  keyFeedback.textContent = msg;
  keyFeedback.className = `feedback ${isOk ? 'ok' : 'error'}`;
}

function updateLangChips() {
  document.querySelectorAll('.lang-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.lang === selectedQuickLang);
  });
}

function renderModelList(modelChain, lastStatus) {
  const attemptsById = new Map(
    (lastStatus?.attempts || []).map((a) => [a.modelId, a]),
  );

  if (lastStatus?.updatedAt) {
    lastUsedSummary.textContent = lastStatus.ok
      ? `${lastStatus.usedFallback ? '⚡ Fallback' : '✓ Ưu tiên'} • ${lastStatus.totalLatencyMs}ms`
      : 'Lần gọi cuối lỗi';
  } else {
    lastUsedSummary.textContent = 'Thứ tự ưu tiên';
  }

  modelStatusList.innerHTML = modelChain
    .map((model, index) => {
      const attempt = attemptsById.get(model.id);
      let badgeHtml = `<span class="muted-small">${escapeHtml(model.role)}</span>`;

      if (model.enabled === false) {
        badgeHtml = '<span class="pill muted">Đã tắt</span>';
      } else if (attempt?.ok) {
        badgeHtml = `<span class="pill success">✓ Đã dùng (${attempt.durationMs}ms)</span>`;
      } else if (attempt && !attempt.ok) {
        badgeHtml = `<span class="pill error">${escapeHtml(attempt.reason || 'Lỗi')}</span>`;
      }

      return `
        <li class="model-item ${model.enabled === false ? 'disabled' : ''}">
          <div>
            <span class="model-rank">#${index + 1}</span>
            <span class="model-name">${escapeHtml(model.id)}</span>
          </div>
          ${badgeHtml}
        </li>
      `;
    })
    .join('');
}

openOptionsBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

toggleKeyBtn.addEventListener('click', () => {
  const showing = apiKeyInput.type === 'text';
  apiKeyInput.type = showing ? 'password' : 'text';
  toggleKeyBtn.textContent = showing ? 'Hiện' : 'Ẩn';
});

saveKeyBtn.addEventListener('click', async () => {
  const apiKey = apiKeyInput.value.trim();
  await saveSettings({ apiKey });
  updateKeyPill(Boolean(apiKey), apiKey ? 'Đã lưu key' : 'Chưa có key');
  showKeyFeedback(
    apiKey ? 'Đã lưu Gemini API Key vào bộ nhớ cục bộ.' : 'Đã xóa API Key.',
    Boolean(apiKey),
  );
});

testKeyBtn.addEventListener('click', async () => {
  const apiKey = apiKeyInput.value.trim();
  await saveSettings({ apiKey });
  testKeyBtn.disabled = true;
  testKeyBtn.textContent = 'Đang kiểm tra...';
  keyFeedback.hidden = true;

  try {
    const res = await chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.TEST_API_KEY,
      apiKey,
    });
    updateKeyPill(Boolean(res?.ok), res?.ok ? 'Hợp lệ' : 'Không hợp lệ', res?.ok ? 'success' : 'error');
    showKeyFeedback(res?.message || 'Không rõ kết quả.', Boolean(res?.ok));
  } catch (err) {
    showKeyFeedback(err?.message || 'Lỗi khi kiểm tra key.', false);
  } finally {
    testKeyBtn.disabled = false;
    testKeyBtn.textContent = 'Kiểm tra kết nối';
  }
});

displayModeSelect.addEventListener('change', () => {
  saveSettings({ displayMode: displayModeSelect.value });
});

toneSelect.addEventListener('change', () => {
  saveSettings({ tone: toneSelect.value });
});

includeTipCheckbox.addEventListener('change', () => {
  saveSettings({ includeTipInPreview: includeTipCheckbox.checked });
});

document.querySelectorAll('.lang-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    selectedQuickLang = chip.dataset.lang;
    updateLangChips();
    saveSettings({ defaultLanguage: selectedQuickLang });
  });
});

quickTranslateBtn.addEventListener('click', async () => {
  const text = quickInput.value.trim();
  quickError.hidden = true;

  if (!text) {
    quickError.hidden = false;
    quickError.textContent = 'Hãy nhập một câu tiếng Việt để chuyển ngữ.';
    return;
  }

  quickTranslateBtn.disabled = true;
  quickTranslateBtn.textContent = 'Đang gọi Gemini...';

  try {
    const res = await chrome.runtime.sendMessage({
      type: MESSAGE_TYPES.TRANSLATE_DIRECT,
      text,
      targetLangId: selectedQuickLang,
      toneId: toneSelect.value,
      withTip: includeTipCheckbox.checked,
    });

    const [settings, lastStatus] = await Promise.all([getSettings(), getLastModelStatus()]);
    renderModelList(settings.modelChain, lastStatus);

    if (!res?.ok) {
      quickResultBox.hidden = true;
      quickError.hidden = false;
      quickError.textContent = res?.errorMessage || 'Không thể chuyển ngữ.';
      return;
    }

    quickResultBox.hidden = false;
    quickModelBadge.textContent = res.usedFallback
      ? `⚡ Fallback: ${res.modelUsed}`
      : `✓ ${res.modelUsed}`;
    quickModelBadge.className = `pill ${res.usedFallback ? 'warn' : 'info'}`;
    quickResultText.textContent = res.translation;

    if (res.tip) {
      quickTipText.hidden = false;
      quickTipText.textContent = `💡 ${res.tip}`;
    } else {
      quickTipText.hidden = true;
    }
  } catch (err) {
    quickError.hidden = false;
    quickError.textContent = err?.message || 'Lỗi kết nối extension.';
  } finally {
    quickTranslateBtn.disabled = false;
    quickTranslateBtn.textContent = '✨ Chuyển ngữ ngay';
  }
});

quickCopyBtn.addEventListener('click', async () => {
  const ok = await copyToClipboard(quickResultText.textContent);
  if (ok) {
    quickCopyBtn.textContent = '✓ Đã chép';
    setTimeout(() => {
      quickCopyBtn.textContent = 'Sao chép';
    }, 1500);
  }
});

init().catch((err) => console.error('Popup init failed:', err));
