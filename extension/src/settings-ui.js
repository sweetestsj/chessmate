// Pure helpers for the options page (M4): validation and permission decisions.
import { PROVIDERS } from './rationale.js';
import {
  THREAT_ALERTS_KEY, DEFAULT_THREAT_ALERTS, normalizeThreatAlerts,
  THREAT_PLANNER_KEY, DEFAULT_THREAT_PLANNER, normalizeThreatPlanner,
} from './threats.js';
import {
  FEEDBACK_MODE_KEY, DEFAULT_FEEDBACK_MODE, normalizeFeedbackMode,
} from './feedback.js';
import {
  LANG_KEY, DEFAULT_LANG, normalizeLang,
} from './i18n.js';

export {
  THREAT_ALERTS_KEY, DEFAULT_THREAT_ALERTS, normalizeThreatAlerts,
  THREAT_PLANNER_KEY, DEFAULT_THREAT_PLANNER, normalizeThreatPlanner,
  FEEDBACK_MODE_KEY, DEFAULT_FEEDBACK_MODE, normalizeFeedbackMode,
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
export function validateSettings(v = {}) {
  const errors = {}, warnings = [];
  if (!Object.hasOwn(PROVIDERS, v.provider)) errors.provider = 'Choose a provider.';
  if (v.endpoint && !parseEndpoint(v.endpoint)) errors.endpoint = 'Endpoint must be a valid https:// URL (http:// is allowed only for localhost).';
  if (v.model && /\s/.test(v.model)) errors.model = 'Model name must not contain spaces.';
  if (v.apiKey && /\s/.test(v.apiKey)) errors.apiKey = 'API key must not contain spaces or line breaks.';
  if (v.useAi && !v.apiKey) warnings.push('AI explanations enabled without an API key: ChessMate will use instant engine explanations until you add a key.');
  return { ok: Object.keys(errors).length === 0, errors, warnings };
}

/** Origin pattern to request at runtime, or null if none is needed (empty, invalid, or already built in). */
export function permissionOrigin(endpoint) {
  const u = endpoint ? parseEndpoint(endpoint) : null;
  if (!u || BUILTIN_ORIGINS.includes(u.origin)) return null;
  return `${u.protocol}//${u.hostname}/*`; // match patterns ignore ports
}
