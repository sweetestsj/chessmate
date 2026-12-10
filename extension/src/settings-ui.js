// Pure helpers for the options page (M4): validation and permission decisions.
import { PROVIDERS } from './rationale.js';
import {
  THREAT_ALERTS_KEY, DEFAULT_THREAT_ALERTS, normalizeThreatAlerts,
  THREAT_PLANNER_KEY, DEFAULT_THREAT_PLANNER, normalizeThreatPlanner,
} from './threats.js';
import {
  FEEDBACK_MODE_KEY, DEFAULT_FEEDBACK_MODE, normalizeFeedbackMode,
  COACHING_MODE_KEY, DEFAULT_COACHING_MODE, COACHING_MODES, normalizeCoachingMode, coachingModeList, loadCoachingMode, saveCoachingMode,
} from './feedback.js';
import {
  LIVE_WARNING_KEY, DEFAULT_LIVE_WARNING, normalizeLiveWarning, loadLiveWarning, saveLiveWarning,
} from './fairplay.js';
import {
  EVAL_BAR_KEY, DEFAULT_EVAL_BAR, normalizeEvalBar, loadEvalBar, saveEvalBar,
} from './evalbar.js';
import {
  HEATMAP_KEY, DEFAULT_HEATMAP_ENABLED, normalizeHeatmapEnabled, loadHeatmapEnabled, saveHeatmapEnabled,
} from './heatmap.js';
import {
  LANG_KEY, DEFAULT_LANG, normalizeLang, t,
} from './i18n.js';

export {
  THREAT_ALERTS_KEY, DEFAULT_THREAT_ALERTS, normalizeThreatAlerts,
  THREAT_PLANNER_KEY, DEFAULT_THREAT_PLANNER, normalizeThreatPlanner,
  FEEDBACK_MODE_KEY, DEFAULT_FEEDBACK_MODE, normalizeFeedbackMode,
  COACHING_MODE_KEY, DEFAULT_COACHING_MODE, COACHING_MODES, normalizeCoachingMode, coachingModeList, loadCoachingMode, saveCoachingMode,
  LIVE_WARNING_KEY, DEFAULT_LIVE_WARNING, normalizeLiveWarning, loadLiveWarning, saveLiveWarning,
  EVAL_BAR_KEY, DEFAULT_EVAL_BAR, normalizeEvalBar, loadEvalBar, saveEvalBar,
  HEATMAP_KEY, DEFAULT_HEATMAP_ENABLED, normalizeHeatmapEnabled, loadHeatmapEnabled, saveHeatmapEnabled,
  LANG_KEY, DEFAULT_LANG, normalizeLang,
};

/** Origins already granted via manifest host_permissions (must match manifest.json). */
export const BUILTIN_ORIGINS = [
  'https://api.openai.com', 'https://api.anthropic.com', 'https://generativelanguage.googleapis.com',
];

/** Parse an endpoint; only https, or http on localhost/127.0.0.1, are allowed. Returns URL or null. */
export function parseEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    if (u.protocol === 'https:') return u;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u;
  } catch { /* invalid */ }
  return null;
}

/** Validate form values. Returns { ok, errors: {field: msg}, warnings: [msg] }. */
export function validateSettings(v = {}, opts = {}) {
  const l = normalizeLang(opts?.lang ?? v?.lang);
  const errors = {}, warnings = [];
  if (!Object.hasOwn(PROVIDERS, v.provider)) errors.provider = t('options.errProvider', {}, l);
  if (v.endpoint && !parseEndpoint(v.endpoint)) errors.endpoint = t('options.errEndpoint', {}, l);
  if (v.model && /\s/.test(v.model)) errors.model = t('options.errModel', {}, l);
  if (v.apiKey && /\s/.test(v.apiKey)) errors.apiKey = t('options.errApiKey', {}, l);
  if (v.useAi && !v.apiKey) warnings.push(t('options.warnNoKey', {}, l));
  return { ok: Object.keys(errors).length === 0, errors, warnings };
}

/** Origin pattern to request at runtime, or null if none is needed (empty, invalid, or already built in). */
export function permissionOrigin(endpoint) {
  const u = endpoint ? parseEndpoint(endpoint) : null;
  if (!u || BUILTIN_ORIGINS.includes(u.origin)) return null;
  return `${u.protocol}//${u.hostname}/*`; // match patterns ignore ports
}
