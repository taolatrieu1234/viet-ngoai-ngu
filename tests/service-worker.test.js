import { assert } from './test-harness.js';

export function registerServiceWorkerTests(test) {
  test('service-worker registers context menus and handles runtime messages cleanly', async () => {
    const createdMenus = [];
    const onInstalledListeners = [];
    const onMenuClickedListeners = [];
    const onCommandListeners = [];
    const onMessageListeners = [];
    const storageData = {
      lvgt_settings: {
        apiKey: '',
      },
    };

    window.chrome = {
      contextMenus: {
        removeAll(cb) {
          createdMenus.length = 0;
          cb();
        },
        create(item) {
          createdMenus.push(item);
        },
        onClicked: {
          addListener(fn) {
            onMenuClickedListeners.push(fn);
          },
        },
      },
      runtime: {
        onInstalled: {
          addListener(fn) {
            onInstalledListeners.push(fn);
          },
        },
        onStartup: {
          addListener() {},
        },
        onMessage: {
          addListener(fn) {
            onMessageListeners.push(fn);
          },
        },
        openOptionsPage() {},
      },
      commands: {
        onCommand: {
          addListener(fn) {
            onCommandListeners.push(fn);
          },
        },
      },
      tabs: {
        async query() {
          return [];
        },
        async sendMessage() {
          return null;
        },
      },
      scripting: {
        async executeScript() {
          return [];
        },
      },
      storage: {
        local: {
          async get(key) {
            return { [key]: storageData[key] };
          },
          async set(obj) {
            Object.assign(storageData, obj);
          },
        },
        session: {
          async get() {
            return {};
          },
          async set() {},
        },
      },
    };

    await import('../src/background/service-worker.js');

    assert.equal(onInstalledListeners.length, 1);
    assert.equal(onMenuClickedListeners.length, 1);
    assert.equal(onCommandListeners.length, 1);
    assert.equal(onMessageListeners.length, 1);

    // Trigger onInstalled to build context menus
    onInstalledListeners[0]();
    await new Promise((r) => setTimeout(r, 20));

    const menuIds = createdMenus.map((m) => m.id);
    assert.deepEqual(menuIds, [
      'lvgt_root_menu',
      'lvgt_lang_en',
      'lvgt_lang_ja',
      'lvgt_sep_1',
      'lvgt_open_settings',
    ]);

    // Test REBUILD_MENUS message
    const rebuildRes = await new Promise((resolve) => {
      const keepOpen = onMessageListeners[0]({ type: 'LVGT_REBUILD_MENUS' }, {}, resolve);
      assert.equal(keepOpen, true);
    });
    assert.equal(rebuildRes.ok, true);

    // Test TRANSLATE_DIRECT returns FATAL_AUTH cleanly when API key is missing
    const directRes = await new Promise((resolve) => {
      const keepOpen = onMessageListeners[0](
        { type: 'LVGT_TRANSLATE_DIRECT', text: 'Xin chào', targetLangId: 'en' },
        {},
        resolve,
      );
      assert.equal(keepOpen, true);
    });
    assert.equal(directRes.ok, false);
    assert.equal(directRes.errorType, 'FATAL_AUTH');

    // Test LVGT_TRANSLATE_SELECTION triggers translation using defaultLanguage from settings
    let sentErrorToTab = null;
    window.chrome.tabs.sendMessage = async (_tabId, msg) => {
      if (msg.type === 'LVGT_SHOW_ERROR') {
        sentErrorToTab = msg;
      }
      return { ok: true };
    };
    storageData.lvgt_settings.defaultLanguage = 'ja';

    const hotkeyRes = await new Promise((resolve) => {
      const keepOpen = onMessageListeners[0](
        {
          type: 'LVGT_TRANSLATE_SELECTION',
          snapshotId: 'snap_1',
          kind: 'input',
          text: 'Xin chào',
        },
        { tab: { id: 7 }, frameId: 0 },
        resolve,
      );
      assert.equal(keepOpen, true);
    });
    assert.equal(hotkeyRes.ok, true);
    assert.equal(sentErrorToTab.errorType, 'FATAL_AUTH');
  });
}
