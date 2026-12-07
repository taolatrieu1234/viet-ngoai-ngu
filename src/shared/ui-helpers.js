import { getLanguageById } from './constants.js';

/**
 * Escape HTML special characters before injecting text into templates.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Copy text to clipboard with fallback for restricted contexts.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      const ok = document.execCommand('copy');
      helper.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * Format timestamp as readable Vietnamese date-time string.
 * @param {number} ts
 * @returns {string}
 */
export function formatDateTime(ts) {
  if (!ts) return '';
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
}

/**
 * Format language display badge from language id.
 * @param {string} langId
 * @returns {string}
 */
export function formatLanguageLabel(langId) {
  const lang = getLanguageById(langId);
  return lang ? `${lang.flag} ${lang.label}` : langId;
}
