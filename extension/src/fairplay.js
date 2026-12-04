// Fair-play warning (M4). Warning only: ChessMate never disables itself.
// Pure helpers + a DOM banner; all text via textContent, never innerHTML.
import { normalizeLang, t } from './i18n.js';

export const FAIRPLAY_KEY = 'chessmate.fairplayDismissed';
export const LIVE_WARNING_KEY = 'chessmate.liveWarning';
export const DEFAULT_LIVE_WARNING = false;
export const BANNER_ATTR = 'data-chessmate-fairplay';
export const FAIRPLAY_TITLE = 'Fair-play reminder';
export const FAIRPLAY_TEXT =
  "Chess.com's fair-play policy prohibits using engine or AI help in rated games, and accounts that do can be closed. " +
  'Use ChessMate to learn: on unrated/practice games, puzzles and game review. Do not use it to cheat.';
export const LEARNING_TEXT =
  'Learning mode: use the engine and AI explanations to understand why a move is good, then try to find the ideas yourself. ' +
  "They're a study aid, not a way to win games you didn't earn.";

export function fairplayCopy(lang = 'en') {
  const l = normalizeLang(lang);
  if (l === 'en') return { title: FAIRPLAY_TITLE, text: FAIRPLAY_TEXT, learning: LEARNING_TEXT, dismiss: 'I understand' };
  return {
    title: t('fairplay.title', {}, l),
    text: t('fairplay.text', {}, l),
    learning: t('fairplay.learning', {}, l),
    dismiss: t('fairplay.dismiss', {}, l),
  };
}

function defaultStorage() { return globalThis.chrome?.storage?.local; }

export const normalizeLiveWarning = (v) => (typeof v === 'boolean' ? v : DEFAULT_LIVE_WARNING);

export async function loadLiveWarning(storage = defaultStorage()) {
  try {
    const v = storage ? (await storage.get(LIVE_WARNING_KEY))?.[LIVE_WARNING_KEY] : undefined;
    return normalizeLiveWarning(v);
  } catch {
    return DEFAULT_LIVE_WARNING;
  }
}

export async function saveLiveWarning(enabled, storage = defaultStorage()) {
  const v = !!enabled;
  if (!storage) return v;
  try {
    await storage.set({ [LIVE_WARNING_KEY]: v });
  } catch { /* ignore: applies for this session */ }
  return v;
}

/** True once the user dismissed the banner. Storage failure => not dismissed (fail visible). */
export async function isDismissed(storage = defaultStorage()) {
  try { return !!(storage && (await storage.get(FAIRPLAY_KEY))?.[FAIRPLAY_KEY]); } catch { return false; }
}
export async function dismiss(storage = defaultStorage()) {
  if (!storage) return false;
  try { await storage.set({ [FAIRPLAY_KEY]: true }); return true; } catch { return false; }
}

export function findBanner(doc) { return doc.querySelector(`[${BANNER_ATTR}]`); }

export function updateBannerLang(doc = document, lang = 'en') {
  const root = findBanner(doc);
  if (!root) return null;
  const copy = fairplayCopy(lang);
  const msg = root.children?.[0] || root.firstChild;
  const btn = root.children?.[1] || root.lastChild;
  if (msg) {
    const strong = msg.children?.[0] || msg.firstChild;
    const textNode = msg.childNodes?.[1] || msg.lastChild;
    if (strong) strong.textContent = `${copy.title}: `;
    if (textNode && textNode !== strong) {
      if (textNode.nodeType === 3) textNode.data = copy.text;
      else textNode.textContent = copy.text;
    }
  }
  if (btn) btn.textContent = copy.dismiss;
  return root;
}

/** Build + attach the banner. Dismiss click removes it and calls onDismiss (persist). Returns the root. */
export function createBanner({ doc = document, lang = 'en', onDismiss = () => {} } = {}) {
  const copy = fairplayCopy(lang);
  const root = doc.createElement('div');
  root.setAttribute(BANNER_ATTR, '');
  root.setAttribute('role', 'alert');
  Object.assign(root.style, {
    position: 'fixed', top: '0', left: '0', right: '0', zIndex: '2147483001', boxSizing: 'border-box',
    padding: '10px 16px', background: '#b3261e', color: '#fff', font: '14px/1.4 system-ui, sans-serif',
    display: 'flex', gap: '12px', alignItems: 'center', boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
  });
  const msg = doc.createElement('div');
  msg.style.flex = '1';
  const strong = doc.createElement('strong');
  strong.textContent = `${copy.title}: `;
  msg.appendChild(strong);
  msg.appendChild(doc.createTextNode(copy.text));
  const btn = doc.createElement('button');
  btn.setAttribute('type', 'button');
  btn.textContent = copy.dismiss;
  Object.assign(btn.style, { cursor: 'pointer', padding: '6px 12px', border: '0', borderRadius: '4px', fontWeight: '700' });
  btn.addEventListener('click', () => { root.remove(); onDismiss(); });
  root.appendChild(msg);
  root.appendChild(btn);
  (doc.body || doc.documentElement).appendChild(root);
  return root;
}

/** Show the banner unless previously dismissed or already present. Returns the banner or null. */
export async function maybeShowBanner({ doc = document, storage = defaultStorage(), lang = 'en' } = {}) {
  if (findBanner(doc) || (await isDismissed(storage))) return null;
  return createBanner({ doc, lang, onDismiss: () => { dismiss(storage); } });
}
