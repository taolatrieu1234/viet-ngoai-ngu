import {
  CURRENT_CHAIN_ORDER_VERSION,
  DEFAULT_MODEL_CHAIN,
  DEFAULT_QUICK_HOTKEY,
  DEFAULT_SETTINGS,
  MAX_HISTORY_ITEMS,
  STORAGE_KEYS,
} from './constants.js';

const LEGACY_V1_ORDER = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
];

const memoryCooldownFallback = new Map();

function hasChromeStorage() {
  return typeof chrome !== 'undefined' && Boolean(chrome?.storage?.local);
}

/**
 * Normalize model chain stored in settings so missing metadata or empty lists safely fall back.
 * @param {Array} storedChain
 * @returns {Array<object>}
 */
export function normalizeModelChain(storedChain) {
  if (!Array.isArray(storedChain) || storedChain.length === 0) {
    return DEFAULT_MODEL_CHAIN.map((m) => ({ ...m }));
  }

  const defaultById = new Map(DEFAULT_MODEL_CHAIN.map((m) => [m.id, m]));
  const seen = new Set();
  const normalized = [];

  for (const item of storedChain) {
    if (!item || typeof item.id !== 'string') continue;
    const id = item.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const base = defaultById.get(id);
    normalized.push({
      id,
      label: base?.label || item.label || id,
      role: base?.role || item.role || 'Tùy chỉnh',
      enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
    });
  }

  // Ensure any default model not yet present is appended so upgrades preserve defaults.
  for (const def of DEFAULT_MODEL_CHAIN) {
    if (!seen.has(def.id)) {
      normalized.push({ ...def });
    }
  }

  return normalized;
}

/**
 * Upgrade legacy v1 settings (flagship-first order) to v2 (speed-first order)
 * unless the user has explicitly customized their model ordering.
 *
 * @param {object} raw
 * @returns {{ settings: object, migrated: boolean }}
 */
export function upgradeSettingsIfNeeded(raw = {}) {
  const version = Number(raw.chainOrderVersion) || 1;
  const normalizedExisting = normalizeModelChain(raw.modelChain);
  let nextChain = normalizedExisting;
  let migrated = version < CURRENT_CHAIN_ORDER_VERSION;

  if (version < CURRENT_CHAIN_ORDER_VERSION && !raw.customModelOrder) {
    const storedIds = Array.isArray(raw.modelChain) ? raw.modelChain.map((m) => m?.id) : [];
    const matchesLegacyDefault =
      storedIds.length === 0 ||
      (storedIds.length === LEGACY_V1_ORDER.length &&
        storedIds.every((id, idx) => id === LEGACY_V1_ORDER[idx]));

    if (matchesLegacyDefault) {
      const enabledById = new Map(normalizedExisting.map((m) => [m.id, m.enabled]));
      nextChain = DEFAULT_MODEL_CHAIN.map((m) => ({
        ...m,
        enabled: enabledById.has(m.id) ? enabledById.get(m.id) : m.enabled,
      }));
    }
  }

  const settings = {
    ...DEFAULT_SETTINGS,
    ...raw,
    quickHotkeyEnabled:
      typeof raw.quickHotkeyEnabled === 'boolean'
        ? raw.quickHotkeyEnabled
        : DEFAULT_SETTINGS.quickHotkeyEnabled,
    quickHotkey:
      raw.quickHotkey && typeof raw.quickHotkey === 'object' && raw.quickHotkey.code
        ? { ...DEFAULT_QUICK_HOTKEY, ...raw.quickHotkey }
        : { ...DEFAULT_QUICK_HOTKEY },
    timeoutMs: clampNumber(raw.timeoutMs, 3000, 60000, DEFAULT_SETTINGS.timeoutMs),
    cooldownSeconds: clampNumber(raw.cooldownSeconds, 10, 600, DEFAULT_SETTINGS.cooldownSeconds),
    chainOrderVersion: CURRENT_CHAIN_ORDER_VERSION,
    modelChain: nextChain,
  };

  return { settings, migrated };
}

/**
 * Load extension settings merged with defaults.
 * @returns {Promise<object>}
 */
export async function getSettings() {
  if (!hasChromeStorage()) {
    return {
      ...DEFAULT_SETTINGS,
      modelChain: DEFAULT_MODEL_CHAIN.map((m) => ({ ...m })),
    };
  }

  const result = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const raw = result[STORAGE_KEYS.SETTINGS] || {};
  const { settings, migrated } = upgradeSettingsIfNeeded(raw);

  if (migrated && result[STORAGE_KEYS.SETTINGS]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings });
  }

  return settings;
}

/**
 * Persist partial or full settings into local storage.
 * @param {object} partial
 * @returns {Promise<object>}
 */
export async function saveSettings(partial) {
  const current = await getSettings();
  const next = {
    ...current,
    ...partial,
    chainOrderVersion: CURRENT_CHAIN_ORDER_VERSION,
  };
  next.modelChain = normalizeModelChain(next.modelChain);

  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  }
  return next;
}

/**
 * Reset model fallback chain to the default 5-model priority list.
 * @returns {Promise<object>}
 */
export async function resetModelChain() {
  return saveSettings({
    customModelOrder: false,
    chainOrderVersion: CURRENT_CHAIN_ORDER_VERSION,
    modelChain: DEFAULT_MODEL_CHAIN.map((m) => ({ ...m })),
  });
}

/**
 * Read translation history entries (newest first).
 * @returns {Promise<Array<object>>}
 */
export async function getHistory() {
  if (!hasChromeStorage()) return [];
  const res = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  return Array.isArray(res[STORAGE_KEYS.HISTORY]) ? res[STORAGE_KEYS.HISTORY] : [];
}

/**
 * Prepend a translation item to history, capped at MAX_HISTORY_ITEMS.
 * @param {object} entry
 * @returns {Promise<Array<object>>}
 */
export async function appendHistory(entry) {
  const list = await getHistory();
  const nextItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    ...entry,
  };
  const updated = [nextItem, ...list].slice(0, MAX_HISTORY_ITEMS);
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: updated });
  }
  return updated;
}

/**
 * Remove all stored translation history.
 * @returns {Promise<void>}
 */
export async function clearHistory() {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: [] });
  }
}

/**
 * Save last execution status for display in Popup/Options.
 * @param {object} status
 * @returns {Promise<void>}
 */
export async function saveLastModelStatus(status) {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.LAST_STATUS]: {
        updatedAt: Date.now(),
        ...status,
      },
    });
  }
}

/**
 * Read last execution status.
 * @returns {Promise<object|null>}
 */
export async function getLastModelStatus() {
  if (!hasChromeStorage()) return null;
  const res = await chrome.storage.local.get(STORAGE_KEYS.LAST_STATUS);
  return res[STORAGE_KEYS.LAST_STATUS] || null;
}

/**
 * Get active cooldown map { [modelId]: expiresAtMs } from session storage.
 * @returns {Promise<Record<string, number>>}
 */
export async function getCooldownMap() {
  const now = Date.now();
  let raw = {};

  if (typeof chrome !== 'undefined' && chrome?.storage?.session) {
    const res = await chrome.storage.session.get(STORAGE_KEYS.COOLDOWNS);
    raw = res[STORAGE_KEYS.COOLDOWNS] || {};
  } else {
    raw = Object.fromEntries(memoryCooldownFallback.entries());
  }

  const active = {};
  for (const [modelId, expiresAt] of Object.entries(raw)) {
    if (typeof expiresAt === 'number' && expiresAt > now) {
      active[modelId] = expiresAt;
    }
  }
  return active;
}

/**
 * Put a temporarily overloaded model on cooldown so immediate retries move faster.
 * @param {string} modelId
 * @param {number} cooldownSeconds
 * @returns {Promise<void>}
 */
export async function markModelCooldown(modelId, cooldownSeconds) {
  const expiresAt = Date.now() + cooldownSeconds * 1000;
  const current = await getCooldownMap();
  current[modelId] = expiresAt;

  if (typeof chrome !== 'undefined' && chrome?.storage?.session) {
    await chrome.storage.session.set({ [STORAGE_KEYS.COOLDOWNS]: current });
  } else {
    memoryCooldownFallback.set(modelId, expiresAt);
  }
}

/**
 * Clear all temporary model cooldowns.
 * @returns {Promise<void>}
 */
export async function clearCooldowns() {
  memoryCooldownFallback.clear();
  if (typeof chrome !== 'undefined' && chrome?.storage?.session) {
    await chrome.storage.session.set({ [STORAGE_KEYS.COOLDOWNS]: {} });
  }
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
