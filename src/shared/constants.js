/**
 * Shared constants for the Luyện Viết Giao Tiếp Chrome Extension (MV3).
 */

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export const DEFAULT_MODEL_CHAIN = Object.freeze([
  Object.freeze({
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    role: 'Nhanh nhất (Ưu tiên 1)',
    enabled: true,
  }),
  Object.freeze({
    id: 'gemini-3-flash-preview',
    label: 'Gemini 3 Flash Preview',
    role: 'Dự phòng nhanh 1',
    enabled: true,
  }),
  Object.freeze({
    id: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash',
    role: 'Dự phòng nhanh 2',
    enabled: true,
  }),
  Object.freeze({
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    role: 'Dự phòng cao cấp 3',
    enabled: true,
  }),
  Object.freeze({
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    role: 'Dự phòng cuối (Mạnh nhất)',
    enabled: true,
  }),
]);

export const CURRENT_CHAIN_ORDER_VERSION = 2;

export const SUPPORTED_LANGUAGES = Object.freeze([
  Object.freeze({
    id: 'en',
    label: 'Tiếng Anh',
    nativeLabel: 'English',
    flag: '🇬🇧',
    menuTitle: '🇬🇧 Sang Tiếng Anh (English)',
    shortcutCommand: 'translate-en',
    enabled: true,
    rules: [
      'Use natural, idiomatic English that fits real-world messaging, email, or daily conversation.',
      'Prefer concise, clear phrasing over stiff literal translation.',
    ],
  }),
  Object.freeze({
    id: 'ja',
    label: 'Tiếng Nhật',
    nativeLabel: '日本語',
    flag: '🇯🇵',
    menuTitle: '🇯🇵 Sang Tiếng Nhật (日本語)',
    shortcutCommand: 'translate-ja',
    enabled: true,
    rules: [
      'Use natural conversational Japanese appropriate to social context rather than literal word-for-word translation.',
      'Use natural kanji and kana balance.',
    ],
  }),
]);

export const TONE_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'natural',
    label: 'Tự nhiên (Giao tiếp)',
    description: 'Mượt mà, đời thường, dùng tốt cho chat & giao tiếp hàng ngày.',
    enGuidance: 'Natural everyday conversational English (friendly, clear, not robotic).',
    jaGuidance: 'Standard polite conversational Japanese (です/ます form - Teineigo), warm and natural.',
  }),
  Object.freeze({
    id: 'polite',
    label: 'Lịch sự (Công việc)',
    description: 'Chuyên nghiệp, tôn trọng, phù hợp email, sếp, khách hàng.',
    enGuidance: 'Polite, professional workplace English suitable for colleagues, managers, or clients.',
    jaGuidance: 'Polite and respectful business Japanese (丁寧語 / appropriate Keigo when addressing seniors or clients).',
  }),
  Object.freeze({
    id: 'casual',
    label: 'Thân mật (Bạn bè)',
    description: 'Thoải mái, gần gũi như nói chuyện với bạn thân.',
    enGuidance: 'Relaxed, casual English as used among close friends.',
    jaGuidance: 'Casual spoken Japanese (タメ口 / plain form) as used among close friends.',
  }),
]);

export const DISPLAY_MODES = Object.freeze({
  REPLACE: 'replace',
  PREVIEW: 'preview',
});

export const DEFAULT_QUICK_HOTKEY = Object.freeze({
  code: 'PrintScreen',
  key: 'PrintScreen',
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  label: 'PrtSc (Print Screen)',
});

export const DEFAULT_SETTINGS = Object.freeze({
  apiKey: '',
  defaultLanguage: 'en',
  tone: 'natural',
  displayMode: DISPLAY_MODES.REPLACE,
  includeTipInPreview: true,
  timeoutMs: 10000,
  smartCooldown: false,
  cooldownSeconds: 60,
  quickHotkeyEnabled: true,
  quickHotkey: { ...DEFAULT_QUICK_HOTKEY },
  chainOrderVersion: CURRENT_CHAIN_ORDER_VERSION,
  customModelOrder: false,
  modelChain: DEFAULT_MODEL_CHAIN.map((m) => ({ ...m })),
});

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'lvgt_settings',
  HISTORY: 'lvgt_history',
  LAST_STATUS: 'lvgt_last_status',
  COOLDOWNS: 'lvgt_model_cooldowns',
});

export const CONTEXT_MENU_IDS = Object.freeze({
  PARENT: 'lvgt_root_menu',
  LANG_PREFIX: 'lvgt_lang_',
  SEPARATOR: 'lvgt_sep_1',
  OPEN_SETTINGS: 'lvgt_open_settings',
});

export const MESSAGE_TYPES = Object.freeze({
  GET_SELECTION_SNAPSHOT: 'LVGT_GET_SELECTION_SNAPSHOT',
  TRANSLATE_SELECTION: 'LVGT_TRANSLATE_SELECTION',
  SHOW_LOADING: 'LVGT_SHOW_LOADING',
  UPDATE_LOADING: 'LVGT_UPDATE_LOADING',
  CANCEL_TRANSLATION: 'LVGT_CANCEL_TRANSLATION',
  APPLY_TRANSLATION: 'LVGT_APPLY_TRANSLATION',
  SHOW_ERROR: 'LVGT_SHOW_ERROR',
  TRANSLATE_DIRECT: 'LVGT_TRANSLATE_DIRECT',
  TEST_API_KEY: 'LVGT_TEST_API_KEY',
  REBUILD_MENUS: 'LVGT_REBUILD_MENUS',
  OPEN_OPTIONS: 'LVGT_OPEN_OPTIONS',
});

export const MAX_HISTORY_ITEMS = 50;

/**
 * Look up a supported language configuration by id.
 * @param {string} langId
 * @returns {object|undefined}
 */
export function getLanguageById(langId) {
  return SUPPORTED_LANGUAGES.find((lang) => lang.id === langId);
}

/**
 * Look up a tone configuration by id, falling back to the default natural tone.
 * @param {string} toneId
 * @returns {object}
 */
export function getToneById(toneId) {
  return TONE_OPTIONS.find((tone) => tone.id === toneId) || TONE_OPTIONS[0];
}
