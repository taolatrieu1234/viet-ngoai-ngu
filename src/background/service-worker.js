import {
  CONTEXT_MENU_IDS,
  DISPLAY_MODES,
  MESSAGE_TYPES,
  SUPPORTED_LANGUAGES,
  getLanguageById,
} from '../shared/constants.js';
import {
  appendHistory,
  getCooldownMap,
  getSettings,
  markModelCooldown,
  saveLastModelStatus,
} from '../shared/storage.js';
import { testGeminiApiKey, translateWithFallback } from './gemini-client.js';

let menuRebuildPromise = null;
const activeTabControllers = new Map();

/**
 * Keep MV3 Service Worker awake while multi-model fallback HTTP calls run.
 */
async function withKeepAlive(task) {
  const ping = () => {
    try {
      chrome.runtime.getPlatformInfo?.(() => {});
    } catch {
      // Ignore in test environments
    }
  };
  ping();
  const intervalId = setInterval(ping, 15000);
  try {
    return await task();
  } finally {
    clearInterval(intervalId);
  }
}

/**
 * Rebuild right-click context menus safely without duplicate ID race conditions.
 */
async function ensureContextMenus() {
  if (menuRebuildPromise) {
    return menuRebuildPromise;
  }

  menuRebuildPromise = (async () => {
    await new Promise((resolve) => {
      chrome.contextMenus.removeAll(() => resolve());
    });

    chrome.contextMenus.create({
      id: CONTEXT_MENU_IDS.PARENT,
      title: '✨ Chuyển ngữ Giao tiếp (Gemini)',
      contexts: ['selection'],
    });

    for (const lang of SUPPORTED_LANGUAGES) {
      if (!lang.enabled) continue;
      chrome.contextMenus.create({
        id: `${CONTEXT_MENU_IDS.LANG_PREFIX}${lang.id}`,
        parentId: CONTEXT_MENU_IDS.PARENT,
        title: lang.menuTitle,
        contexts: ['selection'],
      });
    }

    chrome.contextMenus.create({
      id: CONTEXT_MENU_IDS.SEPARATOR,
      parentId: CONTEXT_MENU_IDS.PARENT,
      type: 'separator',
      contexts: ['selection'],
    });

    chrome.contextMenus.create({
      id: CONTEXT_MENU_IDS.OPEN_SETTINGS,
      parentId: CONTEXT_MENU_IDS.PARENT,
      title: '⚙️ Cài đặt API Key & Model',
      contexts: ['selection'],
    });
  })().finally(() => {
    menuRebuildPromise = null;
  });

  return menuRebuildPromise;
}

chrome.runtime.onInstalled.addListener(() => {
  ensureContextMenus().catch((err) => console.error('Menu setup error:', err));
});

chrome.runtime.onStartup.addListener(() => {
  ensureContextMenus().catch((err) => console.error('Menu startup error:', err));
});

/**
 * Send message to a specific frame in a tab, injecting content script if missing.
 */
async function sendToFrame(tabId, frameId, message) {
  const targetFrameId = typeof frameId === 'number' ? frameId : 0;

  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId: targetFrameId });
  } catch (firstErr) {
    const errText = String(firstErr?.message || '');
    const needsInject =
      errText.includes('Receiving end does not exist') ||
      errText.includes('Could not establish connection');

    if (!needsInject) {
      throw firstErr;
    }

    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [targetFrameId] },
      files: ['src/content/content-script.js'],
    });

    return chrome.tabs.sendMessage(tabId, message, { frameId: targetFrameId });
  }
}

/**
 * Find the frame inside the active tab that currently holds a text selection (for shortcuts).
 */
async function findSelectionFrameId(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const active = document.activeElement;
        const hasInputSelection =
          active &&
          (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT') &&
          typeof active.selectionStart === 'number' &&
          active.selectionStart !== active.selectionEnd;

        const domSelection = window.getSelection()?.toString()?.trim() || '';
        return {
          hasSelection: Boolean(hasInputSelection || domSelection),
          hasFocus: document.hasFocus(),
        };
      },
    });

    const withSelection = results.find((entry) => entry?.result?.hasSelection);
    if (withSelection) return withSelection.frameId;

    const focused = results.find((entry) => entry?.result?.hasFocus);
    return focused ? focused.frameId : 0;
  } catch {
    return 0;
  }
}

async function sendResultToTab(tabId, frameId, message) {
  try {
    return await sendToFrame(tabId, frameId, message);
  } catch (err) {
    if (frameId !== 0) {
      return sendToFrame(tabId, 0, message).catch(() => null);
    }
    throw err;
  }
}

/**
 * Run end-to-end translation flow for a tab frame.
 */
async function handleTabTranslation({
  tabId,
  frameId = 0,
  targetLangId,
  fallbackSelectionText = '',
  preCapturedSnapshot = null,
}) {
  const lang = getLanguageById(targetLangId);
  if (!lang || typeof tabId !== 'number') return;

  const previousController = activeTabControllers.get(tabId);
  if (previousController) {
    previousController.abort();
  }
  const requestController = new AbortController();
  activeTabControllers.set(tabId, requestController);

  let snapshot = preCapturedSnapshot;
  let canMessageFrame = true;

  if (!snapshot) {
    try {
      snapshot = await sendToFrame(tabId, frameId, {
        type: MESSAGE_TYPES.GET_SELECTION_SNAPSHOT,
      });
    } catch {
      canMessageFrame = false;
    }
  }

  const sourceText = String(snapshot?.text || fallbackSelectionText || '').trim();
  if (!sourceText) {
    if (activeTabControllers.get(tabId) === requestController) {
      activeTabControllers.delete(tabId);
    }
    if (canMessageFrame) {
      await sendResultToTab(tabId, frameId, {
        type: MESSAGE_TYPES.SHOW_ERROR,
        errorType: 'EMPTY_INPUT',
        errorMessage: 'Không tìm thấy văn bản được bôi đen. Hãy bôi đen câu tiếng Việt rồi thử lại.',
        attempts: [],
      }).catch(() => {});
    }
    return;
  }

  try {
    const settings = await getSettings();
    const enabledCount = Math.max(
      1,
      (settings.modelChain || []).filter((m) => m?.enabled !== false).length,
    );
    const maxWaitMs = enabledCount * (Number(settings.timeoutMs) || 10000) + 10000;

    if (canMessageFrame) {
      await sendResultToTab(tabId, frameId, {
        type: MESSAGE_TYPES.SHOW_LOADING,
        languageLabel: `${lang.flag} ${lang.label}`,
        maxWaitMs,
      }).catch(() => {});
    }

    const shouldUsePreview =
      settings.displayMode === DISPLAY_MODES.PREVIEW ||
      snapshot?.kind === 'readonly' ||
      !snapshot;

    const withTip = shouldUsePreview && Boolean(settings.includeTipInPreview);

    const pushProgress = (detail) => {
      if (!canMessageFrame || requestController.signal.aborted) return;
      sendToFrame(tabId, frameId, {
        type: MESSAGE_TYPES.UPDATE_LOADING,
        detail,
        maxWaitMs,
      }).catch(() => {});
    };

    const result = await withKeepAlive(() =>
      translateWithFallback({
        text: sourceText,
        targetLangId,
        toneId: settings.tone,
        withTip,
        settings,
        cooldownApi: { getCooldownMap, markModelCooldown },
        signal: requestController.signal,
        onAttempt: (evt) => {
          if (evt.phase === 'trying') {
            pushProgress(`Đang thử (${evt.index + 1}/${evt.total}): ${evt.modelId}...`);
          } else if (evt.phase === 'failed' && evt.index + 1 < evt.total) {
            const errTag = evt.status ? `HTTP ${evt.status}` : evt.reason || 'Lỗi';
            pushProgress(`${evt.modelId} (${errTag}) → chuyển model tiếp...`);
          }
        },
      }),
    );

    if (result.errorType === 'CANCELLED' || requestController.signal.aborted) {
      return;
    }

    await saveLastModelStatus({
      ok: result.ok,
      targetLangId,
      modelUsed: result.modelUsed || null,
      usedFallback: Boolean(result.usedFallback),
      attempts: result.attempts || [],
      totalLatencyMs: result.totalLatencyMs || 0,
      errorMessage: result.ok ? '' : result.errorMessage,
    });

    if (!result.ok) {
      await sendResultToTab(tabId, frameId, {
        type: MESSAGE_TYPES.SHOW_ERROR,
        errorType: result.errorType,
        errorMessage: result.errorMessage,
        attempts: result.attempts || [],
      }).catch(() => {});
      return;
    }

    await appendHistory({
      sourceText,
      translatedText: result.translation,
      tip: result.tip || '',
      targetLangId,
      tone: settings.tone,
      modelUsed: result.modelUsed,
      usedFallback: result.usedFallback,
      latencyMs: result.totalLatencyMs,
    });

    await sendResultToTab(tabId, frameId, {
      type: MESSAGE_TYPES.APPLY_TRANSLATION,
      snapshotId: snapshot?.snapshotId || null,
      sourceText,
      translation: result.translation,
      tip: result.tip || '',
      targetLangId,
      langLabel: `${lang.flag} ${lang.label}`,
      modelUsed: result.modelUsed,
      usedFallback: result.usedFallback,
      attempts: result.attempts,
      displayMode: settings.displayMode,
    }).catch(() => {});
  } catch (err) {
    if (!requestController.signal.aborted) {
      await sendResultToTab(tabId, frameId, {
        type: MESSAGE_TYPES.SHOW_ERROR,
        errorType: 'INTERNAL_ERROR',
        errorMessage: err?.message || 'Lỗi nội bộ khi xử lý chuyển ngữ.',
        attempts: [],
      }).catch(() => {});
    }
  } finally {
    if (activeTabControllers.get(tabId) === requestController) {
      activeTabControllers.delete(tabId);
    }
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === CONTEXT_MENU_IDS.OPEN_SETTINGS) {
    chrome.runtime.openOptionsPage();
    return;
  }

  const menuId = String(info.menuItemId || '');
  if (!menuId.startsWith(CONTEXT_MENU_IDS.LANG_PREFIX)) {
    return;
  }

  const targetLangId = menuId.slice(CONTEXT_MENU_IDS.LANG_PREFIX.length);
  if (!tab?.id) return;

  handleTabTranslation({
    tabId: tab.id,
    frameId: typeof info.frameId === 'number' ? info.frameId : 0,
    targetLangId,
    fallbackSelectionText: info.selectionText || '',
  }).catch((err) => console.error('Context menu translation failed:', err));
});

chrome.commands.onCommand.addListener(async (command) => {
  const matchedLang = SUPPORTED_LANGUAGES.find((l) => l.shortcutCommand === command);
  if (!matchedLang) return;

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id) return;

  const frameId = await findSelectionFrameId(activeTab.id);
  await handleTabTranslation({
    tabId: activeTab.id,
    frameId,
    targetLangId: matchedLang.id,
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === MESSAGE_TYPES.CANCEL_TRANSLATION) {
    const tabId = sender?.tab?.id;
    if (typeof tabId === 'number') {
      const controller = activeTabControllers.get(tabId);
      if (controller) {
        controller.abort();
        activeTabControllers.delete(tabId);
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === MESSAGE_TYPES.TRANSLATE_SELECTION) {
    const tabId = sender?.tab?.id;
    if (typeof tabId !== 'number') {
      sendResponse({ ok: false });
      return false;
    }

    const frameId = typeof sender.frameId === 'number' ? sender.frameId : 0;
    const preCapturedSnapshot = message.snapshotId
      ? {
          snapshotId: message.snapshotId,
          kind: message.kind || 'readonly',
          text: message.text || '',
        }
      : null;

    (async () => {
      const settings = await getSettings();
      const targetLangId = message.targetLangId || settings.defaultLanguage || 'en';
      await handleTabTranslation({
        tabId,
        frameId,
        targetLangId,
        fallbackSelectionText: message.text || '',
        preCapturedSnapshot,
      });
      sendResponse({ ok: true });
    })().catch((err) => {
      console.error('Quick hotkey translation failed:', err);
      sendResponse({ ok: false, error: err?.message });
    });
    return true;
  }

  if (message.type === MESSAGE_TYPES.OPEN_OPTIONS) {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === MESSAGE_TYPES.REBUILD_MENUS) {
    ensureContextMenus()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message }));
    return true;
  }

  if (message.type === MESSAGE_TYPES.TEST_API_KEY) {
    (async () => {
      const settings = await getSettings();
      const result = await testGeminiApiKey(message.apiKey ?? settings.apiKey, settings.modelChain);
      sendResponse(result);
    })().catch((err) => {
      sendResponse({ ok: false, message: err?.message || 'Lỗi kiểm tra API Key.' });
    });
    return true;
  }

  if (message.type === MESSAGE_TYPES.TRANSLATE_DIRECT) {
    (async () => {
      const settings = await getSettings();
      const targetLangId = message.targetLangId || settings.defaultLanguage || 'en';
      const toneId = message.toneId || settings.tone || 'natural';
      const withTip = Boolean(message.withTip ?? settings.includeTipInPreview);

      const result = await withKeepAlive(() =>
        translateWithFallback({
          text: message.text,
          targetLangId,
          toneId,
          withTip,
          settings,
          cooldownApi: { getCooldownMap, markModelCooldown },
        }),
      );

      await saveLastModelStatus({
        ok: result.ok,
        targetLangId,
        modelUsed: result.modelUsed || null,
        usedFallback: Boolean(result.usedFallback),
        attempts: result.attempts || [],
        totalLatencyMs: result.totalLatencyMs || 0,
        errorMessage: result.ok ? '' : result.errorMessage,
      });

      if (result.ok) {
        await appendHistory({
          sourceText: String(message.text || '').trim(),
          translatedText: result.translation,
          tip: result.tip || '',
          targetLangId,
          tone: toneId,
          modelUsed: result.modelUsed,
          usedFallback: result.usedFallback,
          latencyMs: result.totalLatencyMs,
        });
      }

      sendResponse(result);
    })().catch((err) => {
      sendResponse({
        ok: false,
        errorType: 'INTERNAL_ERROR',
        errorMessage: err?.message || 'Lỗi không xác định khi gọi Gemini.',
        attempts: [],
      });
    });
    return true;
  }

  return false;
});
