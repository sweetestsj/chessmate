// Side panel (M3) + always-reachable compact control bar (issue #35). All text goes through textContent, never innerHTML.
import { moveFacts } from './san.js';
import { prefersReducedMotion } from './overlay.js';
import { explainMove, explainOpponentMove } from './explainer.js';
import { normalizeLang, DEFAULT_LANG, t } from './i18n.js';
import { DEFAULT_COACHING_MODE, normalizeCoachingMode, coachingModeList } from './feedback.js';

const PANEL_ATTR = 'data-chessmate-panel';
export const PANEL_POS_KEY = 'chessmate.panelPos';
export const PANEL_WIDTH = 260;
const GAP = 16;
const EST_HEIGHT = 190; // rough full panel height, used only for corner fallback
const BAR_BASE_HEIGHT = 96;  // compact bar height without coaching/mode-label/opening/hint rows (backwards compatible)
export const COACHING_ROW_HEIGHT = 32;
export const POINT_HINT_ROW_HEIGHT = 32;
export const MODE_LABEL_HEIGHT = 18;
export const OPENING_ROW_HEIGHT = 32;
export const HINT_ROW_HEIGHT = 30;
export const BAR_HEIGHT = BAR_BASE_HEIGHT + COACHING_ROW_HEIGHT + MODE_LABEL_HEIGHT + OPENING_ROW_HEIGHT + HINT_ROW_HEIGHT; // compact control bar height (header + coaching row + mode label + 6-vibe 3x2 pills + opening row + hint row)
let nextModeLabelId = 0;
const WARN_EST_HEIGHT = 56;
const BANNER_EST_HEIGHT = 48;
export const OPP_INTENT_EST_HEIGHT = 28;
const THREAT_EST_HEIGHT = 44;
const MATE_EST_HEIGHT = 40;
const TACTIC_EST_HEIGHT = 40;
const PLANNED_EST_HEIGHT = 40;
export const VISION_EST_HEIGHT = 58;
export const RECAP_BASE_HEIGHT = 48;
export const RECAP_ROW_HEIGHT = 32;
export const RECAP_ACTION_HEIGHT = 22;

const defaultStorage = () => globalThis.chrome?.storage?.local;

export function normalizePanelPos(v) {
  if (!v || typeof v !== 'object') return null;
  const left = Number(v.left);
  const top = Number(v.top);
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  return { left: Math.round(left), top: Math.round(top) };
}

export function clampPanelPos(pos, { vw = 1280, vh = 800, width = PANEL_WIDTH, height = 42 } = {}) {
  const norm = normalizePanelPos(pos);
  if (!norm) return null;
  const safeVw = Number.isFinite(vw) && vw > 0 ? vw : 1280;
  const safeVh = Number.isFinite(vh) && vh > 0 ? vh : 800;
  const w = Math.min(Math.max(120, Number.isFinite(width) ? width : PANEL_WIDTH), Math.max(120, safeVw - 16));
  const h = Math.min(Math.max(36, Number.isFinite(height) ? height : 42), Math.max(36, safeVh - 16));
  const maxLeft = Math.max(8, safeVw - w - 8);
  const maxTop = Math.max(8, safeVh - h - 8);
  return {
    left: Math.max(8, Math.min(norm.left, Math.round(maxLeft))),
    top: Math.max(8, Math.min(norm.top, Math.round(maxTop))),
    width: Math.round(w),
  };
}

export async function loadPanelPos(storage = defaultStorage()) {
  if (!storage || typeof storage.get !== 'function') return null;
  try {
    return normalizePanelPos((await storage.get(PANEL_POS_KEY))?.[PANEL_POS_KEY]);
  } catch {
    return null;
  }
}

export async function savePanelPos(pos, storage = defaultStorage()) {
  const norm = normalizePanelPos(pos);
  if (!norm) {
    await clearPanelPos(storage);
    return null;
  }
  if (!storage || typeof storage.set !== 'function') return norm;
  try { await storage.set({ [PANEL_POS_KEY]: norm }); } catch { /* ignore */ }
  return norm;
}

export async function clearPanelPos(storage = defaultStorage()) {
  if (!storage) return;
  try {
    if (typeof storage.remove === 'function') await storage.remove(PANEL_POS_KEY);
    else if (typeof storage.set === 'function') await storage.set({ [PANEL_POS_KEY]: null });
  } catch { /* ignore */ }
}

export function chessComAnalysisUrl(fen) {
  const clean = typeof fen === 'string' ? fen.replace(/[\r\n\t]+/g, ' ').trim() : '';
  if (!clean) return null;
  return `https://www.chess.com/analysis?fen=${encodeURIComponent(clean)}`;
}

/**
 * Pure placement. chess.com's right column is: bot chat bubble + header (top), move list, then the
 * control buttons (bottom). The free band is roughly the middle/lower-middle of the column, so we sit
 * beside the board at ~47% of its height (never over the chat/header). `anchorTop` (optional, the bottom
 * of the move list) can push us lower. If there is no room beside the board, use the bottom-right
 * viewport corner (never top-right, which covers site UI).
 */
export function panelPosition(rect, vw, vh, width = PANEL_WIDTH, anchorTop = null, estHeight = EST_HEIGHT) {
  const room = rect && rect.width > 0 && rect.height > 0 ? vw - (rect.right + GAP) - 12 : -1;
  if (room >= 200) {
    const w = Math.min(width, room);
    let top = rect.top + rect.height * 0.47;
    if (anchorTop != null && anchorTop > top && anchorTop < rect.top + rect.height * 0.62) top = anchorTop + 8;
    top = Math.max(8, Math.min(Math.round(top), Math.max(8, vh - estHeight - 8)));
    return { left: Math.round(rect.right + GAP), top, width: w };
  }
  const w = Math.min(width, Math.max(120, vw - 16));
  return { left: Math.max(8, vw - w - 16), top: Math.max(8, vh - estHeight - 16), width: w };
}

function normalizeRect(r) {
  if (!r || typeof r !== 'object') return null;
  const left = Number(r.left);
  const top = Number(r.top);
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  const width = Number.isFinite(r.width) ? r.width : (Number.isFinite(r.right) ? r.right - left : 0);
  const height = Number.isFinite(r.height) ? r.height : (Number.isFinite(r.bottom) ? r.bottom - top : 0);
  if (!(width > 0 && height > 0)) return null;
  const right = Number.isFinite(r.right) ? r.right : left + width;
  const bottom = Number.isFinite(r.bottom) ? r.bottom : top + height;
  return { left, top, width, height, right, bottom };
}

function rectsOverlap(a, b) {
  const na = normalizeRect(a), nb = normalizeRect(b);
  if (!na || !nb) return false;
  return na.left < nb.right && na.right > nb.left && na.top < nb.bottom && na.bottom > nb.top;
}

/**
 * Placement with optional obstacle avoidance (e.g. lobby setup sidebar, bot picker, Start Game button, game-over modal).
 * Keeps the control bar off the board and off interactive site controls whenever space permits.
 */
export function choosePanelPosition({ boardRect, vw = 1280, vh = 800, width = PANEL_WIDTH, estHeight = EST_HEIGHT, anchorTop = null, avoidRects = [] } = {}) {
  const normBoard = normalizeRect(boardRect);
  const base = panelPosition(normBoard, vw, vh, width, anchorTop, estHeight);
  const clampTop = (t) => Math.max(8, Math.min(Math.round(t), Math.max(8, vh - estHeight - 8)));
  const cleanAvoid = (Array.isArray(avoidRects) ? avoidRects : []).map(normalizeRect).filter((r) => {
    if (!r) return false;
    if (normBoard && r.left === normBoard.left && r.top === normBoard.top && r.width === normBoard.width && r.height === normBoard.height) return false;
    return true;
  });
  const candidate = { left: base.left, top: clampTop(base.top), width: base.width, height: estHeight };
  const hitsBoard = !!(normBoard && rectsOverlap(candidate, normBoard));
  const hitsAvoid = cleanAvoid.some((r) => rectsOverlap(candidate, r));
  if (!hitsBoard && !hitsAvoid) return { left: candidate.left, top: candidate.top, width: candidate.width };

  const fits = (c) => {
    if (!c || !(c.width > 0)) return false;
    if (c.left < 8 || c.top < 8 || c.left + c.width > vw - 8 || c.top + estHeight > vh - 8) return false;
    const box = { left: c.left, top: c.top, width: c.width, height: estHeight, right: c.left + c.width, bottom: c.top + estHeight };
    if (normBoard && rectsOverlap(box, normBoard)) return false;
    return !cleanAvoid.some((r) => rectsOverlap(box, r));
  };

  const options = [];
  // 1. Shift right past ALL overlapping obstacles iteratively (wide viewports)
  {
    let x = base.left;
    const y = clampTop(base.top);
    const blockers = normBoard ? [normBoard, ...cleanAvoid] : cleanAvoid;
    for (let step = 0; step <= blockers.length; step++) {
      const rightRoom = vw - x - 12;
      if (rightRoom < 200) break;
      const w = Math.min(width, rightRoom);
      const box = { left: x, top: y, width: w, height: estHeight };
      const hits = blockers.filter((r) => rectsOverlap(box, r));
      if (!hits.length) {
        options.push({ left: Math.round(x), top: y, width: w });
        break;
      }
      const nextX = Math.round(Math.max(...hits.map((h) => h.right)) + GAP);
      if (nextX <= x) break;
      x = nextX;
    }
  }

  // 2. Shift down / up past all overlapping obstacles or board
  const blockers = normBoard ? [normBoard, ...cleanAvoid] : cleanAvoid;
  const cw = Math.min(width, Math.max(180, vw - 16));
  const xAnchors = [base.left, Math.max(8, vw - cw - 12), 12];
  for (const ax of xAnchors) {
    const aw = ax === base.left ? base.width : cw;
    let yDown = candidate.top;
    for (let step = 0; step <= blockers.length; step++) {
      if (yDown + estHeight > vh - 8) break;
      const box = { left: ax, top: yDown, width: aw, height: estHeight };
      const hits = blockers.filter((r) => rectsOverlap(box, r));
      if (!hits.length) { options.push({ left: ax, top: Math.round(yDown), width: aw }); break; }
      const nextY = Math.round(Math.max(...hits.map((h) => h.bottom)) + 8);
      if (nextY <= yDown) break;
      yDown = nextY;
    }
    let yUp = candidate.top;
    for (let step = 0; step <= blockers.length; step++) {
      if (yUp < 8) break;
      const box = { left: ax, top: yUp, width: aw, height: estHeight };
      const hits = blockers.filter((r) => rectsOverlap(box, r));
      if (!hits.length) { options.push({ left: ax, top: Math.round(yUp), width: aw }); break; }
      const nextY = Math.round(Math.min(...hits.map((h) => h.top)) - estHeight - 8);
      if (nextY >= yUp) break;
      yUp = nextY;
    }
  }

  // 3. Explicit viewport bottom corners (prefer bottom-right then bottom-left)
  options.push({ left: Math.max(8, vw - cw - 12), top: Math.max(8, vh - estHeight - 12), width: cw });
  options.push({ left: 12, top: Math.max(8, vh - estHeight - 12), width: cw });

  for (const opt of options) if (fits(opt)) return opt;
  return { left: candidate.left, top: candidate.top, width: candidate.width };
}

/** "e2e4" / {from,to,promotion} -> "e2 → e4" (promotion appended, e.g. "e7 → e8=Q"). */
export function moveLabel(best) {
  const s = !best ? '' : typeof best === 'string' ? best : `${best.from || ''}${best.to || ''}${best.promotion || ''}`;
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(s);
  if (!m) return s || '';
  return `${m[1]} → ${m[2]}${m[3] ? '=' + m[3].toUpperCase() : ''}`;
}

export function findPanel(doc) { return doc.querySelector(`[${PANEL_ATTR}]`); }

const MOVELIST_SELECTORS = ['wc-simple-move-list', 'wc-move-list', '.move-list-wrapper-component', '[class*="move-list"]'];
const AVOID_SELECTORS = '.new-game-index-component, .bot-selection-component, .create-game-component, .lobby-setup, .game-over-modal-component, .board-modal-container, button.cc-button-primary';

function findMoveListBottom(doc) {
  for (const sel of MOVELIST_SELECTORS) {
    try {
      const el = doc.querySelector?.(sel);
      const r = el?.getBoundingClientRect?.();
      if (r && r.height > 0) return r.bottom;
    } catch { /* ignore */ }
  }
  return null;
}

function findAvoidRects(doc) {
  const out = [];
  try {
    const nodes = doc.querySelectorAll?.(AVOID_SELECTORS);
    if (nodes) {
      for (const n of nodes) {
        if (n?.style?.display === 'none' || n?.style?.visibility === 'hidden') continue;
        const r = normalizeRect(n?.getBoundingClientRect?.());
        if (r) out.push(r);
      }
    }
  } catch { /* ignore */ }
  return out;
}

export function reasonLine(source, reason, lang = DEFAULT_LANG) {
  const l = normalizeLang(lang);
  if (source === 'book') return { text: t('source.book', {}, l), link: null };
  if (source === 'llm') return { text: t('source.llm', {}, l), link: null };
  if (source === 'engine' && !reason) return { text: t('source.engine', {}, l), link: null };
  if (!reason || reason === 'no key') return { text: t('source.noKeyPrefix', {}, l), link: t('source.noKeyLink', {}, l) };
  return { text: t('source.aiErrorPrefix', { reason: String(reason).slice(0, 80) }, l), link: t('source.checkOptionsLink', {}, l) };
}

// Idempotent DOM writes (issue #20): setAttribute()/textContent= always queue a MutationRecord, even with an identical
// value. Re-writing the same value on every observer tick made the page observer re-trigger itself forever.
const getAttr = (el, k) => (el.getAttribute ? el.getAttribute(k) : el.attrs ? el.attrs[k] : undefined);
const hasAttr = (el, k) => (el.hasAttribute ? el.hasAttribute(k) : !!(el.attrs && k in el.attrs));
const removeAttrIfSet = (el, k) => {
  if (!hasAttr(el, k)) return;
  if (el.removeAttribute) el.removeAttribute(k);
  else if (el.attrs) delete el.attrs[k];
};
export const setAttrIfChanged = (el, k, v) => { v = String(v); if (getAttr(el, k) !== v) el.setAttribute(k, v); };
export const setTextIfChanged = (el, t) => { if (el.textContent !== t) el.textContent = t; };
const setStyleIfChanged = (el, k, v) => { v = String(v); if (el.style[k] !== v) el.style[k] = v; };

export function createPanel({
  doc = document,
  getBoard = () => null,
  openOptions = () => {},
  coachingModes = [],
  getCoachingMode = undefined,
  onCoachingModeChange = undefined,
  getCoachingModes = undefined,
  coachingControl = undefined,
  modes = [],
  getMode = () => null,
  onModeChange = () => {},
  getModes = undefined,
  openings = [],
  getOpening = () => 'any',
  onOpeningChange = () => {},
  getOpenings = undefined,
  hintLevels = [],
  getHintLevel = () => 'full',
  onHintLevelChange = () => {},
  getHintLevels = undefined,
  getFeedbackMode = undefined,
  onFeedbackModeChange = undefined,
  feedbackToggle = undefined,
  onControlsFoldChange = undefined,
  onPointHintRequest = () => {},
  onVisionBranchHover = () => {},
  lang = DEFAULT_LANG,
  getLang = undefined,
  onLangChange = undefined,
  onRecapDismiss = () => {},
  customPosition = undefined,
  getCustomPosition = undefined,
  onPositionChange = undefined,
  writeClipboard = undefined,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const win = doc.defaultView;
  let root = null, els = null, collapsed = false, activeMode = null, activeOpening = null, activeHintLevel = null, hasSuggestion = false, bodyHidden = false, isThinking = false, lastSource = null, lastReason = null, bannerSpec = null, oppIntentSpec = null, warningText = null, threatList = [], plannedList = [], mateSeq = null, tacticSeq = null, visionBranches = [], visionPhase = 'vision', hoveredVisionBranch = null, recapSpec = null, animKey = null;
  let barVisible = false, barStatus = '', openingVisible = true, controlsFolded = false;
  let pointHintVisible = false, pointHintLoading = false;
  let openingGroups = [], openingOpts = [], coachingOpts = [];
  let customPos = normalizePanelPos(typeof getCustomPosition === 'function' ? getCustomPosition() : customPosition);
  let dragging = false, dragCleanup = null, resizeTarget = null, resizeHandler = null;
  let activeLang = normalizeLang(typeof getLang === 'function' ? getLang() : lang);
  let coachingControlShown = typeof coachingControl === 'boolean'
    ? coachingControl
    : Boolean(
        coachingModes.length
        || typeof onCoachingModeChange === 'function'
        || typeof getCoachingMode === 'function'
        || typeof onFeedbackModeChange === 'function'
        || typeof getFeedbackMode === 'function'
        || (typeof feedbackToggle === 'boolean' && feedbackToggle)
      );
  let activeCoachingMode = typeof getCoachingMode === 'function'
    ? normalizeCoachingMode(getCoachingMode())
    : (typeof getFeedbackMode === 'function' ? (getFeedbackMode() ? 'post_game' : 'full') : DEFAULT_COACHING_MODE);
  const isMastermindCoaching = () => activeCoachingMode === 'mastermind';
  const isFullCoaching = () => activeCoachingMode === 'full' || activeCoachingMode === 'mastermind';
  const isHintAllowed = () => activeCoachingMode === 'full' || activeCoachingMode === 'mastermind' || activeCoachingMode === 'point';
  const isDisabledCoaching = () => activeCoachingMode === 'disabled';
  const isPostGameCoaching = () => activeCoachingMode === 'post_game';
  const isPointHintShown = () => activeCoachingMode === 'point' && pointHintVisible && !collapsed;
  const isFullHintSelected = () => !isFullCoaching() || ((activeHintLevel ?? getHintLevel() ?? 'full') === 'full');
  const isTacticShown = () => isHintAllowed() && !mateSeq && !!tacticSeq && isFullHintSelected();
  const isVisionShown = () => (
    isMastermindCoaching()
    && !collapsed
    && visionBranches.length > 0
    && (visionPhase !== 'plan' || (isFullHintSelected() && !mateSeq && !tacticSeq))
  );
  const syncTitle = (el, text, shown = true) => {
    if (!el) return;
    const v = shown && text != null ? String(text).trim() : '';
    if (v) setAttrIfChanged(el, 'title', v);
    else removeAttrIfSet(el, 'title');
  };
  const selectedCoachingTitle = () => {
    const item = coachingOpts.find((x) => x.orig.id === activeCoachingMode);
    const lbl = item?.opt?.textContent || '';
    const ttl = item ? getAttr(item.opt, 'title') : '';
    return lbl && ttl ? `${lbl} — ${ttl}` : (lbl || ttl || '');
  };
  const selectedOpeningTitle = () => {
    const item = openingOpts.find((x) => x.orig.id === activeOpening);
    const lbl = item?.opt?.textContent || '';
    const ttl = item ? getAttr(item.opt, 'title') : '';
    return lbl && ttl ? `${lbl} — ${ttl}` : (lbl || ttl || '');
  };
  async function copyTextSafe(text) {
    const value = String(text ?? '');
    if (!value) return false;
    if (typeof writeClipboard === 'function') {
      try {
        const res = await writeClipboard(value);
        return res !== false;
      } catch { return false; }
    }
    const nav = win?.navigator || globalThis.navigator;
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(value);
        return true;
      } catch { /* fall through to execCommand fallback */ }
    }
    try {
      if (typeof doc?.execCommand === 'function' && (doc.body || doc.documentElement)) {
        const ta = doc.createElement('textarea');
        ta.value = value;
        if (ta.setAttribute) ta.setAttribute('readonly', '');
        Object.assign(ta.style, { position: 'fixed', left: '-9999px', top: '0', opacity: '0' });
        (doc.body || doc.documentElement).appendChild(ta);
        if (typeof ta.select === 'function') ta.select();
        const ok = !!doc.execCommand('copy');
        ta.remove();
        return ok;
      }
    } catch { /* ignore */ }
    return false;
  }
  const stopDragListeners = () => {
    if (dragCleanup) { try { dragCleanup(); } catch { /* ignore */ } dragCleanup = null; }
  };
  // Blunder & point-coaching banner.
  //  user      (hard): red/orange solid + warning icon (shakes)
  //  opp       (hard): green/gold dashed + target icon (gold glow)
  //  user_soft (soft): amber dashed + warning icon (gentle fade-in, no shake)
  //  opp_soft  (soft): teal dashed + lightning icon (subtle teal pulse)
  //  ok        (point): calm emerald/slate solid + checkmark icon (no intrusive animation)
  const BANNERS = {
    user: { icon: '⚠', bg: '#8a1111', border: '#ff4d00', borderStyle: 'solid', color: '#ffffff', role: 'alert', labelKey: 'banner.userLabel' },
    opp: { icon: '🎯', bg: '#12562a', border: '#ffd43b', borderStyle: 'dashed', color: '#ffffff', role: 'status', labelKey: 'banner.oppLabel' },
    user_soft: { icon: '⚠', bg: '#6e4708', border: '#f59f00', borderStyle: 'dashed', color: '#ffffff', role: 'status', labelKey: 'banner.userSoftLabel' },
    opp_soft: { icon: '⚡', bg: '#0c4a42', border: '#20c997', borderStyle: 'dashed', color: '#ffffff', role: 'status', labelKey: 'banner.oppSoftLabel' },
    ok: { icon: '✓', bg: '#1e2f26', border: '#40916c', borderStyle: 'solid', color: '#e6f4ea', role: 'status', labelKey: 'banner.okLabel' },
    alt_good: { icon: '✓', bg: '#193529', border: '#52b788', borderStyle: 'solid', color: '#e6f4ea', role: 'status', labelKey: 'banner.altGoodLabel' },
    alt_inaccuracy: { icon: '💡', bg: '#2c303a', border: '#60a5fa', borderStyle: 'dashed', color: '#e2e8f0', role: 'status', labelKey: 'banner.altInaccuracyLabel' },
  };
  const isBannerVariantAllowed = (variant) => {
    if (!variant || !Object.hasOwn(BANNERS, variant)) return false;
    if (variant === 'ok') return activeCoachingMode === 'point';
    if (variant === 'alt_good' || variant === 'alt_inaccuracy') return activeCoachingMode === 'full' || activeCoachingMode === 'mastermind';
    return activeCoachingMode === 'full' || activeCoachingMode === 'mastermind' || activeCoachingMode === 'point';
  };
  const isBannerShown = () => !isDisabledCoaching() && !!bannerSpec && isBannerVariantAllowed(bannerSpec.variant);
  const isOppIntentAllowed = () => activeCoachingMode === 'full' || activeCoachingMode === 'mastermind' || activeCoachingMode === 'point';
  const resolveOppIntentSpec = () => {
    if (!oppIntentSpec) return null;
    if (oppIntentSpec.fenBefore && oppIntentSpec.uci) {
      const res = explainOpponentMove(oppIntentSpec.fenBefore, oppIntentSpec.uci, { lang: activeLang });
      if (res?.text) return { ...oppIntentSpec, san: res.san, text: res.text };
    }
    return oppIntentSpec.text ? oppIntentSpec : null;
  };
  const isOppIntentShown = () => !isDisabledCoaching() && isOppIntentAllowed() && !collapsed && !!resolveOppIntentSpec();
  const sticky = () => !isDisabledCoaching() && !!(isBannerShown() || warningText || (isHintAllowed() && threatList.length) || recapSpec);
  const useFlex = () => !isDisabledCoaching() && !!(sticky() || (isHintAllowed() && (plannedList.length || mateSeq)) || isTacticShown() || isVisionShown());
  const idleDisplay = () => (useFlex() ? 'flex' : ((barVisible || isPointHintShown() || isVisionShown() || isOppIntentShown()) ? 'block' : 'none'));
  const modeLabelById = (id) => {
    const dyn = typeof getModes === 'function' ? getModes(activeLang) : null;
    const hit = dyn?.find((m) => m.id === id) || modes.find((m) => m.id === id);
    if (!hit) return '';
    if (dyn) return hit.label;
    if (activeLang === 'en') return hit.label;
    const tr = t(`mode.${id}.label`, {}, activeLang);
    return tr !== `mode.${id}.label` ? tr : hit.label;
  };
  const openingLabelById = (id) => {
    const dyn = typeof getOpenings === 'function' ? getOpenings(activeLang) : null;
    const hit = dyn?.find((o) => o.id === id) || openings.find((o) => o.id === id);
    if (!hit) return '';
    if (dyn) return hit.label;
    if (activeLang === 'en') return hit.label;
    const tr = t(`opening.${id}.label`, {}, activeLang);
    return tr !== `opening.${id}.label` ? tr : hit.label;
  };
  const hintLabelById = (id) => {
    const dyn = typeof getHintLevels === 'function' ? getHintLevels(activeLang) : null;
    const hit = dyn?.find((h) => h.id === id) || hintLevels.find((h) => h.id === id);
    if (!hit) return '';
    if (dyn) return hit.label;
    if (activeLang === 'en') return hit.label;
    const tr = t(`hint.${id}.label`, {}, activeLang);
    return tr !== `hint.${id}.label` ? tr : hit.label;
  };

  function build() {
    root = doc.createElement('div');
    root.setAttribute(PANEL_ATTR, '');
    Object.assign(root.style, {
      position: 'fixed', zIndex: '2147483000', pointerEvents: 'none', display: 'none',
      boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px', maxHeight: '75vh', overflow: 'hidden',
      background: 'rgba(30,29,27,0.96)', color: '#f4f4f4', font: '14px/1.45 system-ui, sans-serif',
      border: '1px solid rgba(255,255,255,0.12)', boxShadow: '0 2px 10px rgba(0,0,0,0.45)',
    });
    const add = (parent, tag, css) => { const e = doc.createElement(tag); Object.assign(e.style, css || {}); parent.appendChild(e); return e; };
    const head = add(root, 'div', {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px',
      pointerEvents: 'auto', cursor: 'grab', userSelect: 'none', touchAction: 'none',
    });
    head.setAttribute('data-chessmate-header', '');
    els = { head };
    const titleWrap = add(head, 'div', { display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0', flex: '1', order: '0' });
    els.titleWrap = titleWrap;
    els.title = add(titleWrap, 'div', { fontWeight: '700', fontSize: '12px', letterSpacing: '0.04em', textTransform: 'uppercase', color: '#81b64c', whiteSpace: 'nowrap' });
    els.status = add(titleWrap, 'span', { fontSize: '11px', fontWeight: '500', color: 'rgba(244,244,244,0.65)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'none', pointerEvents: 'auto' });
    els.status.setAttribute('data-chessmate-status', '');
    els.toggle = add(head, 'div', { pointerEvents: 'auto', cursor: 'pointer', width: '22px', height: '22px', flexShrink: '0', lineHeight: '20px', textAlign: 'center',
      borderRadius: '4px', background: 'rgba(255,255,255,0.1)', userSelect: 'none', fontSize: '16px', order: '2' });
    els.title.textContent = 'ChessMate';
    els.toggle.setAttribute('role', 'button');
    els.toggle.addEventListener('click', (e) => { e.preventDefault?.(); e.stopPropagation?.(); setCollapsed(!collapsed); });

    const isHeaderButton = (target) => {
      if (!target) return false;
      if (target === els.toggle || target === els.langBtn) return true;
      if (typeof target.closest === 'function') {
        const hit = target.closest('button, [role="button"], select, input, a');
        if (hit && hit !== head) return true;
      }
      for (let p = target; p && p !== head; p = p.parentNode) {
        if (p === els.toggle || p === els.langBtn) return true;
        const tag = String(p.tagName || p.tag || '').toLowerCase();
        const role = p.getAttribute ? p.getAttribute('role') : p.attrs?.role;
        if (tag === 'button' || tag === 'select' || tag === 'input' || tag === 'a' || role === 'button') return true;
      }
      return false;
    };
    const startDrag = (mode, e) => {
      if (dragging) return;
      if (typeof e?.button === 'number' && e.button !== 0) return;
      if (isHeaderButton(e?.target)) return;
      const cx = Number(e?.clientX);
      const cy = Number(e?.clientY);
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const pointerId = mode === 'pointer' && e?.pointerId != null ? e.pointerId : null;
      const startLeft = Number.isFinite(parseFloat(root.style.left)) ? parseFloat(root.style.left) : 0;
      const startTop = Number.isFinite(parseFloat(root.style.top)) ? parseFloat(root.style.top) : 0;
      let moved = false;
      dragging = true;
      setStyleIfChanged(head, 'cursor', 'grabbing');

      const onMove = (ev) => {
        if (!dragging) return;
        if (pointerId != null && ev?.pointerId != null && ev.pointerId !== pointerId) return;
        const mx = Number(ev?.clientX);
        const my = Number(ev?.clientY);
        if (!Number.isFinite(mx) || !Number.isFinite(my)) return;
        const dx = mx - cx;
        const dy = my - cy;
        if (!moved && dx === 0 && dy === 0) return;
        moved = true;
        const clamped = clampPosition({ left: startLeft + dx, top: startTop + dy });
        if (!clamped) return;
        customPos = { left: clamped.left, top: clamped.top };
        setStyleIfChanged(root, 'left', `${clamped.left}px`);
        setStyleIfChanged(root, 'top', `${clamped.top}px`);
        setStyleIfChanged(root, 'width', `${clamped.width}px`);
        setAttrIfChanged(root, 'data-chessmate-dragged', 'true');
      };

      const onEnd = (ev) => {
        if (!dragging) return;
        if (pointerId != null && ev?.pointerId != null && ev.pointerId !== pointerId) return;
        dragging = false;
        stopDragListeners();
        setStyleIfChanged(head, 'cursor', 'grab');
        if (moved) {
          const finalPos = clampPosition(customPos) || customPos;
          if (finalPos) {
            customPos = { left: finalPos.left, top: finalPos.top };
            setStyleIfChanged(root, 'left', `${finalPos.left}px`);
            setStyleIfChanged(root, 'top', `${finalPos.top}px`);
            setAttrIfChanged(root, 'data-chessmate-dragged', 'true');
            try { onPositionChange?.({ left: finalPos.left, top: finalPos.top }); } catch { /* ignore */ }
          }
        }
      };

      const globalTarget = (typeof win?.addEventListener === 'function' && win)
        || (typeof doc?.addEventListener === 'function' && doc)
        || (typeof doc?.body?.addEventListener === 'function' && doc.body)
        || head;
      const moveEv = mode === 'pointer' ? 'pointermove' : 'mousemove';
      const upEv = mode === 'pointer' ? 'pointerup' : 'mouseup';
      const cancelEv = mode === 'pointer' ? 'pointercancel' : null;
      globalTarget.addEventListener(moveEv, onMove);
      globalTarget.addEventListener(upEv, onEnd);
      if (cancelEv) globalTarget.addEventListener(cancelEv, onEnd);
      dragCleanup = () => {
        if (typeof globalTarget.removeEventListener === 'function') {
          globalTarget.removeEventListener(moveEv, onMove);
          globalTarget.removeEventListener(upEv, onEnd);
          if (cancelEv) globalTarget.removeEventListener(cancelEv, onEnd);
        }
      };
    };
    head.addEventListener('pointerdown', (e) => startDrag('pointer', e));
    head.addEventListener('mousedown', (e) => startDrag('mouse', e));
    head.addEventListener('dblclick', (e) => {
      if (isHeaderButton(e?.target)) return;
      e?.preventDefault?.();
      e?.stopPropagation?.();
      dragging = false;
      stopDragListeners();
      setStyleIfChanged(head, 'cursor', 'grab');
      customPos = null;
      if (root && root.style.display !== 'none') place();
      else if (root) removeAttrIfSet(root, 'data-chessmate-dragged');
      try { onPositionChange?.(null); } catch { /* ignore */ }
    });
    if (typeof win?.addEventListener === 'function') {
      resizeTarget = win;
      resizeHandler = () => {
        if (root && root.style.display !== 'none') place();
      };
      resizeTarget.addEventListener('resize', resizeHandler);
    }

    // Compact EN | 한국어 pill toggle placed next to collapse button via CSS order (head.children[2], 0px vertical overhead)
    els.langBtn = add(head, 'button', {
      order: '1', pointerEvents: 'auto', cursor: 'pointer', flexShrink: '0', height: '22px',
      display: 'inline-flex', alignItems: 'center', gap: '2px', padding: '0 6px',
      borderRadius: '4px', background: 'rgba(255,255,255,0.08)', color: '#f4f4f4',
      border: '1px solid rgba(255,255,255,0.16)', fontSize: '10px', fontWeight: '700',
      lineHeight: '20px', whiteSpace: 'nowrap', userSelect: 'none', boxSizing: 'border-box',
    });
    els.langBtn.setAttribute('type', 'button');
    els.langBtn.setAttribute('data-chessmate-lang-toggle', '');
    els.langEnSpan = add(els.langBtn, 'span', {});
    els.langEnSpan.textContent = 'EN';
    els.langSepSpan = add(els.langBtn, 'span', { opacity: '0.45' });
    els.langSepSpan.textContent = ' | ';
    els.langKoSpan = add(els.langBtn, 'span', {});
    els.langKoSpan.textContent = '한국어';
    const toggleLang = (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const next = activeLang === 'ko' ? 'en' : 'ko';
      setLang(next);
      try { onLangChange?.(next); } catch { /* ignore */ }
    };
    els.langBtn.addEventListener('click', toggleLang);

    // Top-level Coaching Mode selector row: right under header, outside collapsible body (index 1)
    els.coachingRow = add(root, 'div', {
      display: coachingControlShown ? 'flex' : 'none', alignItems: 'center', gap: '6px',
      margin: '6px 0 0', pointerEvents: 'auto',
    });
    els.coachingRow.setAttribute('data-chessmate-coaching-row', '');
    els.coachingLabel = add(els.coachingRow, 'span', {
      fontSize: '11px', fontWeight: '600', color: 'rgba(244,244,244,0.75)', whiteSpace: 'nowrap', flexShrink: '0',
      pointerEvents: 'auto', cursor: 'default',
    });
    els.coachingLabel.setAttribute('data-chessmate-coaching-label', '');
    els.coachingLabel.textContent = t('panel.coachingLabel', {}, activeLang);
    els.coachingSelect = add(els.coachingRow, 'select', {
      flex: '1', minWidth: '0', pointerEvents: 'auto', cursor: 'pointer',
      background: '#2a2926', color: '#f4f4f4', border: '1px solid rgba(255,255,255,0.18)',
      borderRadius: '4px', padding: '3px 6px', fontSize: '11px', fontWeight: '600',
    });
    els.coachingSelect.setAttribute('data-chessmate-coaching', '');
    els.coachingSelect.setAttribute('aria-label', t('controls.coachingAria', {}, activeLang));
    const resolvedCoaching = coachingModes.length ? coachingModes : coachingModeList(activeLang);
    coachingOpts = [];
    for (const cm of resolvedCoaching) {
      const opt = doc.createElement('option');
      opt.value = cm.id;
      opt.setAttribute('value', cm.id);
      opt.textContent = cm.label;
      if (cm.title) opt.setAttribute('title', cm.title);
      coachingOpts.push({ opt, orig: cm });
      els.coachingSelect.appendChild(opt);
    }
    els.coachingSelect.addEventListener('change', (e) => {
      e?.stopPropagation?.();
      const next = normalizeCoachingMode(els.coachingSelect.value);
      if (typeof onCoachingModeChange === 'function') onCoachingModeChange(next);
      else if (typeof onFeedbackModeChange === 'function') onFeedbackModeChange(next === 'post_game');
    });

    els.move = add(root, 'div', { display: 'none', alignItems: 'center', justifyContent: 'space-between', gap: '8px', margin: '4px 0 2px' });
    els.move.setAttribute('data-chessmate-move', '');
    els.moveText = add(els.move, 'span', {
      fontSize: '22px', fontWeight: '700', lineHeight: '1.2', minWidth: '0',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
    });
    els.bookBadge = add(els.move, 'span', {
      display: 'none', fontSize: '10px', fontWeight: '700', letterSpacing: '0.02em',
      padding: '2px 6px', borderRadius: '999px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      maxWidth: '165px', background: 'rgba(129,182,76,0.18)', color: '#a9df75', border: '1px solid rgba(129,182,76,0.45)',
      pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
    });
    els.bookBadge.setAttribute('data-chessmate-book-badge', '');

    els.body = add(root, 'div', {});
    els.body.setAttribute('data-chessmate-body', '');
    els.whyLabel = add(els.body, 'div', {
      fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.04em', opacity: '0.7',
      pointerEvents: 'auto', cursor: 'default',
    });
    els.whyLabel.textContent = t('panel.why', {}, activeLang);
    els.text = add(els.body, 'div', { color: '#ffffff', pointerEvents: 'auto', cursor: 'default', userSelect: 'text' });
    els.note = add(els.body, 'div', { marginTop: '4px', fontSize: '11px', fontStyle: 'italic', color: '#ffd479', pointerEvents: 'auto', cursor: 'default', userSelect: 'text' });
    els.hint = add(els.body, 'div', { marginTop: '6px', fontSize: '11px', opacity: '0.75', pointerEvents: 'auto', cursor: 'default', userSelect: 'text' });
    els.link = doc.createElement('a');
    Object.assign(els.link.style, { pointerEvents: 'auto', color: '#9ccc65', cursor: 'pointer', textDecoration: 'underline' });
    els.link.setAttribute('role', 'button');
    els.link.addEventListener('click', (e) => { e.preventDefault(); openOptions(); });

    // compact segmented Vibe selector: outside the collapsible body (index 4)
    els.modeRow = add(root, 'div', {
      display: modes.length ? 'flex' : 'none', flexDirection: 'column', gap: '4px',
      margin: '6px 0 0', pointerEvents: 'auto', position: 'relative',
    });
    els.modeRow.setAttribute('data-chessmate-mode-row', '');
    els.modeLabel = add(els.modeRow, 'span', {
      display: modes.length ? 'block' : 'none',
      fontSize: '11px', fontWeight: '600', lineHeight: '18px', color: 'rgba(244,244,244,0.75)',
      paddingRight: '24px', boxSizing: 'border-box',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      pointerEvents: 'auto', cursor: 'default',
    });
    els.modeLabel.setAttribute('data-chessmate-mode-label', '');
    const modeLabelId = `chessmate-mode-label-${++nextModeLabelId}`;
    els.modeLabel.setAttribute('id', modeLabelId);
    els.modeLabel.textContent = t('panel.modeLabel', {}, activeLang);
    els.modes = add(els.modeRow, 'div', { display: modes.length ? 'flex' : 'none', flexWrap: 'wrap', gap: '4px', pointerEvents: 'auto' });
    els.modes.setAttribute('role', 'radiogroup');
    els.modes.setAttribute('aria-labelledby', modeLabelId);
    els.modeBtns = {};
    for (const m of modes) {
      const b = add(els.modes, 'div', {
        flex: '1 0 30%', boxSizing: 'border-box', textAlign: 'center', cursor: 'pointer', userSelect: 'none',
        padding: '4px 4px', fontSize: '11px', fontWeight: '600', lineHeight: '1.2', borderRadius: '4px',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        border: '1px solid rgba(255,255,255,0.16)',
      });
      b.textContent = m.label;
      b.setAttribute('role', 'radio');
      b.setAttribute('tabindex', '0');
      b.setAttribute('data-chessmate-vibe', m.id);
      b.setAttribute('title', m.title || m.label);
      const pick = (e) => { e.preventDefault?.(); e.stopPropagation?.(); onModeChange(m.id); };
      b.addEventListener('click', pick);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') pick(e); });
      els.modeBtns[m.id] = b;
    }
    els.controlsToggle = add(els.modeRow, 'button', {
      display: modes.length ? 'block' : 'none',
      position: 'absolute', top: '0', right: '0',
      pointerEvents: 'auto', cursor: 'pointer', width: '18px', height: '18px', padding: '0',
      lineHeight: '16px', textAlign: 'center', borderRadius: '4px', flexShrink: '0',
      background: 'rgba(255,255,255,0.1)', color: '#f4f4f4', border: '1px solid rgba(255,255,255,0.16)',
      userSelect: 'none', fontSize: '14px', fontWeight: '700', boxSizing: 'border-box',
    });
    els.controlsToggle.setAttribute('type', 'button');
    els.controlsToggle.setAttribute('data-chessmate-controls-toggle', '');
    els.controlsToggle.addEventListener('click', (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const next = !controlsFolded;
      setControlsFolded(next);
      try { onControlsFoldChange?.(next); } catch { /* ignore */ }
    });

    // compact Opening selector row: outside the collapsible body (index 5)
    els.openingRow = add(root, 'div', {
      display: openings.length && openingVisible ? 'flex' : 'none', alignItems: 'center', gap: '6px',
      margin: '6px 0 0', pointerEvents: 'auto',
    });
    els.openingRow.setAttribute('data-chessmate-opening-row', '');
    els.openingLabel = add(els.openingRow, 'span', {
      fontSize: '11px', fontWeight: '600', color: 'rgba(244,244,244,0.75)', whiteSpace: 'nowrap', flexShrink: '0',
      pointerEvents: 'auto', cursor: 'default',
    });
    els.openingLabel.textContent = t('controls.openingLabel', {}, activeLang);
    els.openingSelect = add(els.openingRow, 'select', {
      flex: '1', minWidth: '0', pointerEvents: 'auto', cursor: 'pointer',
      background: '#2a2926', color: '#f4f4f4', border: '1px solid rgba(255,255,255,0.18)',
      borderRadius: '4px', padding: '3px 6px', fontSize: '11px', fontWeight: '600',
    });
    els.openingSelect.setAttribute('data-chessmate-opening', '');
    els.openingSelect.setAttribute('aria-label', t('controls.openingAria', {}, activeLang));
    const groups = new Map();
    openingGroups = [];
    openingOpts = [];
    for (const o of openings) {
      const opt = doc.createElement('option');
      opt.value = o.id;
      opt.setAttribute('value', o.id);
      opt.textContent = o.label;
      if (o.title) opt.setAttribute('title', o.title);
      openingOpts.push({ opt, orig: o });
      if (o.group) {
        let grp = groups.get(o.group);
        if (!grp) {
          grp = doc.createElement('optgroup');
          grp.setAttribute('label', o.group);
          groups.set(o.group, grp);
          openingGroups.push({ grp, side: o.side, origGroup: o.group });
          els.openingSelect.appendChild(grp);
        }
        grp.appendChild(opt);
      } else {
        els.openingSelect.appendChild(opt);
      }
    }
    els.openingSelect.addEventListener('change', (e) => {
      e?.stopPropagation?.();
      onOpeningChange(els.openingSelect.value);
    });

    // compact 3-pill Hint Ladder row: outside the collapsible body (index 6)
    els.hintRow = add(root, 'div', {
      display: hintLevels.length ? 'flex' : 'none', alignItems: 'center', gap: '6px',
      margin: '6px 0 0', pointerEvents: 'auto',
    });
    els.hintRow.setAttribute('data-chessmate-hint-row', '');
    els.hintRowLabel = add(els.hintRow, 'span', {
      fontSize: '11px', fontWeight: '600', color: 'rgba(244,244,244,0.75)', whiteSpace: 'nowrap', flexShrink: '0',
      pointerEvents: 'auto', cursor: 'default',
    });
    els.hintRowLabel.textContent = t('controls.hintLabel', {}, activeLang);
    els.hintGroup = add(els.hintRow, 'div', {
      flex: '1', minWidth: '0', display: 'flex', gap: '4px', pointerEvents: 'auto',
    });
    if (hintLevels.length) {
      els.hintGroup.setAttribute('role', 'radiogroup');
      els.hintGroup.setAttribute('aria-label', t('controls.hintAria', {}, activeLang));
    }
    els.hintGroup.setAttribute('data-chessmate-hint-levels', '');
    els.hintBtns = {};
    for (const h of hintLevels) {
      const b = add(els.hintGroup, 'div', {
        flex: '1', boxSizing: 'border-box', textAlign: 'center', cursor: 'pointer', userSelect: 'none',
        padding: '3px 4px', fontSize: '11px', fontWeight: '600', lineHeight: '1.2', borderRadius: '4px',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        border: '1px solid rgba(255,255,255,0.16)', pointerEvents: 'auto',
      });
      b.textContent = h.label;
      b.setAttribute('role', 'radio');
      b.setAttribute('tabindex', '0');
      b.setAttribute('data-chessmate-hint-level', h.id);
      b.setAttribute('title', h.title || h.label);
      const pick = (e) => { e.preventDefault?.(); e.stopPropagation?.(); onHintLevelChange(h.id); };
      b.addEventListener('click', pick);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') pick(e); });
      els.hintBtns[h.id] = b;
    }

    // fair-play warning (live games vs a person): always visible, not part of the collapsible body, no dismiss control
    els.warn = add(root, 'div', { display: 'none', margin: '6px 0 2px', padding: '6px 8px', borderRadius: '6px', fontWeight: '700', fontSize: '13px', lineHeight: '1.35',
      color: '#ffffff', background: '#b3261e', border: '2px solid #ffb4ab', pointerEvents: 'none', order: '0' });
    els.warn.setAttribute('role', 'alert');
    els.warn.setAttribute('data-chessmate-warning', 'live-game');

    // One-shot 'Hint next move' action button for Point coaching mode (issue #66)
    els.pointHintBtn = add(root, 'button', {
      display: 'none',
      width: '100%',
      boxSizing: 'border-box',
      margin: '6px 0 0',
      padding: '5px 8px',
      borderRadius: '4px',
      border: '1px solid rgba(129,182,76,0.55)',
      background: 'rgba(129,182,76,0.16)',
      color: '#dcfce7',
      fontSize: '11px',
      fontWeight: '700',
      lineHeight: '1.3',
      textAlign: 'center',
      cursor: 'pointer',
      pointerEvents: 'auto',
      userSelect: 'none',
      order: '8',
    });
    els.pointHintBtn.setAttribute('type', 'button');
    els.pointHintBtn.setAttribute('data-chessmate-point-hint', '');
    els.pointHintBtn.addEventListener('click', (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      if (pointHintLoading || !isPointHintShown()) return;
      try { onPointHintRequest?.(); } catch { /* ignore */ }
    });

    applyCoachingMode(activeCoachingMode);
    applyWarning();
    applyMode(activeMode ?? getMode());
    applyOpening(activeOpening ?? getOpening() ?? 'any');
    applyHintLevel(activeHintLevel ?? getHintLevel() ?? 'full');
    applyBanner();
    applyOppIntent();
    applyThreat();
    applyMate();
    applyTactic();
    applyPlanned();
    applyVision();
    applyRecap();
    applyPointHint();
    applyLang();
    (doc.body || doc.documentElement).appendChild(root);
  }

  function applyWarning() {
    if (!els || !els.warn) return;
    if (warningText && !isDisabledCoaching()) {
      const msg = `⛔ ${warningText}`;
      setTextIfChanged(els.warn, msg);
      setStyleIfChanged(els.warn, 'display', 'block');
      syncTitle(els.warn, msg, true);
    } else {
      setStyleIfChanged(els.warn, 'display', 'none');
      setTextIfChanged(els.warn, '');
      syncTitle(els.warn, '', false);
    }
  }

  function applyPointHint() {
    if (!els || !els.pointHintBtn) return;
    const shown = isPointHintShown();
    const loading = shown && pointHintLoading;
    const label = shown ? t(loading ? 'panel.pointHintLoading' : 'panel.pointHintBtn', {}, activeLang) : '';
    setStyleIfChanged(els.pointHintBtn, 'display', shown ? 'block' : 'none');
    setTextIfChanged(els.pointHintBtn, label);
    syncTitle(els.pointHintBtn, label, shown);
    if (els.pointHintBtn.disabled !== loading) els.pointHintBtn.disabled = loading;
    if (loading) setAttrIfChanged(els.pointHintBtn, 'disabled', '');
    else removeAttrIfSet(els.pointHintBtn, 'disabled');
    setAttrIfChanged(els.pointHintBtn, 'aria-disabled', String(loading));
    setAttrIfChanged(els.pointHintBtn, 'aria-busy', String(loading));
    setStyleIfChanged(els.pointHintBtn, 'cursor', loading ? 'default' : 'pointer');
    setStyleIfChanged(els.pointHintBtn, 'opacity', loading ? '0.72' : '1');
  }

  function applyMode(id) {
    const resolved = (id === 'solid' && !els?.modeBtns?.solid && els?.modeBtns?.defensive) ? 'defensive' : id;
    activeMode = resolved;
    if (!els || !els.modeBtns) return;
    for (const [mid, b] of Object.entries(els.modeBtns)) {
      const on = mid === resolved;
      setAttrIfChanged(b, 'aria-checked', String(on));
      setStyleIfChanged(b, 'background', on ? '#81b64c' : 'rgba(255,255,255,0.06)');
      setStyleIfChanged(b, 'color', on ? '#1b1b1b' : '#f4f4f4');
      setStyleIfChanged(b, 'borderColor', on ? '#81b64c' : 'rgba(255,255,255,0.16)');
    }
    if (!hasSuggestion && collapsed) applyCollapsed();
  }

  function applyOpening(id) {
    activeOpening = id || 'any';
    if (!els || !els.openingSelect) return;
    if (els.openingSelect.value !== activeOpening) els.openingSelect.value = activeOpening;
    const showSecondary = isFullCoaching() && (hasSuggestion || !collapsed) && !controlsFolded;
    syncTitle(els.openingSelect, selectedOpeningTitle(), openings.length && openingVisible && showSecondary);
    if (!hasSuggestion && collapsed) applyCollapsed();
  }

  function applyHintLevel(id) {
    activeHintLevel = id || 'full';
    if (!els || !els.hintBtns) return;
    for (const [hid, b] of Object.entries(els.hintBtns)) {
      const on = hid === activeHintLevel;
      setAttrIfChanged(b, 'aria-checked', String(on));
      setStyleIfChanged(b, 'background', on ? '#81b64c' : 'rgba(255,255,255,0.06)');
      setStyleIfChanged(b, 'color', on ? '#1b1b1b' : '#f4f4f4');
      setStyleIfChanged(b, 'borderColor', on ? '#81b64c' : 'rgba(255,255,255,0.16)');
    }
    if (els.tactic || isTacticShown()) applyTactic();
    if (els.vision || isVisionShown()) applyVision();
    if (!hasSuggestion && collapsed) applyCollapsed();
  }

  function applyCoachingMode(mode) {
    activeCoachingMode = normalizeCoachingMode(mode);
    if (root) setAttrIfChanged(root, 'data-chessmate-coaching-mode', activeCoachingMode);
    if (!els || !els.coachingSelect) return;
    if (els.coachingSelect.value !== activeCoachingMode) els.coachingSelect.value = activeCoachingMode;
    const showSug = isHintAllowed() && hasSuggestion;
    syncTitle(els.coachingSelect, selectedCoachingTitle(), coachingControlShown && (showSug || !collapsed));
  }

  function applyCollapsed() {
    if (!els) return;
    const isFull = isFullCoaching();
    const isHintMode = isHintAllowed();
    const isDisabled = isDisabledCoaching();
    const isPostGame = activeCoachingMode === 'post_game';
    const isPoint = activeCoachingMode === 'point';
    const showSug = isHintMode && hasSuggestion;
    const showControls = isFull && (hasSuggestion || !collapsed);
    const showSecondary = showControls && !controlsFolded;
    const showCoaching = coachingControlShown && (showSug || !collapsed);
    if (els.coachingRow) {
      setStyleIfChanged(els.coachingRow, 'display', showCoaching ? 'flex' : 'none');
    }
    syncTitle(els.coachingLabel, els.coachingLabel?.textContent, showCoaching);
    syncTitle(els.coachingSelect, selectedCoachingTitle(), showCoaching);
    const bodyShown = !collapsed && showSug && !bodyHidden;
    setStyleIfChanged(els.body, 'display', bodyShown ? 'block' : 'none');
    setStyleIfChanged(els.move, 'display', showSug ? 'flex' : 'none');
    syncTitle(els.moveText, els.moveText?.textContent, showSug);
    syncTitle(els.bookBadge, els.bookBadge?.textContent, showSug && els.bookBadge?.style?.display !== 'none');
    syncTitle(els.whyLabel, els.whyLabel?.textContent, bodyShown);
    syncTitle(els.text, els.text?.textContent, bodyShown);
    syncTitle(els.note, els.note?.textContent, bodyShown);
    syncTitle(els.hint, els.hint?.textContent, bodyShown);
    syncTitle(els.link, els.link?.textContent, bodyShown && !!els.hint?.textContent && !!els.link?.textContent);
    setStyleIfChanged(els.modeRow, 'display', modes.length && showControls ? 'flex' : 'none');
    setStyleIfChanged(els.modeLabel, 'display', modes.length && showControls ? 'block' : 'none');
    syncTitle(els.modeLabel, els.modeLabel?.textContent, modes.length && showControls);
    setStyleIfChanged(els.modes, 'display', modes.length && showControls ? 'flex' : 'none');
    if (els.controlsToggle) {
      setStyleIfChanged(els.controlsToggle, 'display', modes.length && showControls ? 'block' : 'none');
      setTextIfChanged(els.controlsToggle, controlsFolded ? '+' : '–');
      setAttrIfChanged(els.controlsToggle, 'aria-expanded', !controlsFolded);
      const foldTitle = t(controlsFolded ? 'panel.unfoldControls' : 'panel.foldControls', {}, activeLang);
      setAttrIfChanged(els.controlsToggle, 'aria-label', foldTitle);
      setAttrIfChanged(els.controlsToggle, 'title', foldTitle);
    }
    const openingShown = openings.length && openingVisible && showSecondary;
    setStyleIfChanged(els.openingRow, 'display', openingShown ? 'flex' : 'none');
    syncTitle(els.openingLabel, els.openingLabel?.textContent, openingShown);
    syncTitle(els.openingSelect, selectedOpeningTitle(), openingShown);
    const hintShown = hintLevels.length && showSecondary;
    setStyleIfChanged(els.hintRow, 'display', hintShown ? 'flex' : 'none');
    syncTitle(els.hintRowLabel, els.hintRowLabel?.textContent, hintShown);
    if (els.mate) setStyleIfChanged(els.mate, 'display', !collapsed && isHintMode && mateSeq ? 'flex' : 'none');
    if (els.oppIntent) {
      const oppShown = isOppIntentShown();
      const oppResolved = oppShown ? resolveOppIntentSpec() : null;
      setStyleIfChanged(els.oppIntent, 'display', oppShown && oppResolved ? 'block' : 'none');
      syncTitle(els.oppIntent, oppResolved?.text || '', !!(oppShown && oppResolved));
    }
    if (els.tactic) setStyleIfChanged(els.tactic, 'display', !collapsed && isTacticShown() ? 'flex' : 'none');
    if (els.planned) setStyleIfChanged(els.planned, 'display', !collapsed && isHintMode && plannedList.length > 0 ? 'flex' : 'none');
    if (els.vision) setStyleIfChanged(els.vision, 'display', isVisionShown() ? 'flex' : 'none');
    if (els.recap) setStyleIfChanged(els.recap, 'display', !collapsed && !isDisabled && recapSpec ? 'flex' : 'none');
    applyPointHint();
    if (showSug) {
      setStyleIfChanged(els.status, 'display', 'none');
      setTextIfChanged(els.status, '');
      syncTitle(els.status, '', false);
      setStyleIfChanged(root, 'padding', '10px 12px');
      setAttrIfChanged(root, 'data-chessmate-state', collapsed ? 'collapsed' : 'suggestion');
    } else {
      let statusTxt = barStatus;
      if (isDisabled) {
        statusTxt = t('panel.disabled', {}, activeLang);
      } else if (isPostGame) {
        if (barStatus === 'Post-game · Recording' || barStatus === '경기 후 피드백 · 기록 중') {
          statusTxt = t('panel.postGameRecording', {}, activeLang);
        } else if (barStatus === 'Post-game · Ready' || barStatus === '경기 후 피드백 · 준비됨') {
          statusTxt = t('panel.postGameReady', {}, activeLang);
        } else if (collapsed) {
          const pgTag = t('panel.postGameTag', {}, activeLang);
          statusTxt = barStatus && /post-game|경기 후|self-play|혼자 두기/i.test(barStatus)
            ? barStatus
            : [barStatus, pgTag].filter(Boolean).join(' · ');
        } else if (!barStatus || barStatus === 'Ready' || barStatus === '준비됨') {
          statusTxt = t('panel.postGameReady', {}, activeLang);
        }
      } else if (isPoint) {
        if (!barStatus || barStatus === 'Ready' || barStatus === '준비됨' || barStatus === 'Point coaching' || barStatus === '포인트 코칭') {
          statusTxt = t('panel.pointCoaching', {}, activeLang);
        }
      } else if (collapsed) {
        const modeLbl = modes.length ? modeLabelById(activeMode ?? getMode()) : '';
        const curOp = activeOpening ?? getOpening();
        const opLbl = openings.length && curOp && curOp !== 'any' ? openingLabelById(curOp) : '';
        const curHint = activeHintLevel ?? getHintLevel();
        const hintLbl = hintLevels.length && curHint && curHint !== 'full' ? hintLabelById(curHint) : '';
        statusTxt = [barStatus, modeLbl, opLbl, hintLbl].filter(Boolean).join(' · ');
      }
      if (statusTxt) {
        setTextIfChanged(els.status, statusTxt);
        setStyleIfChanged(els.status, 'display', 'inline');
        syncTitle(els.status, statusTxt, true);
      } else {
        setTextIfChanged(els.status, '');
        setStyleIfChanged(els.status, 'display', 'none');
        syncTitle(els.status, '', false);
      }
      setStyleIfChanged(root, 'padding', '7px 10px');
      setAttrIfChanged(root, 'data-chessmate-state', collapsed ? 'collapsed' : 'bar');
    }
    syncTitle(els.head, t('panel.dragTitle', {}, activeLang), true);
    setTextIfChanged(els.toggle, collapsed ? '+' : '–');
    setAttrIfChanged(els.toggle, 'aria-expanded', !collapsed);
    const toggleAria = collapsed ? t('panel.expandAria', {}, activeLang) : t('panel.collapseAria', {}, activeLang);
    setAttrIfChanged(els.toggle, 'aria-label', toggleAria);
    syncTitle(els.toggle, toggleAria, true);
  }
  const resolveBannerVariant = (spec) => {
    if (!spec || typeof spec !== 'object') return null;
    const raw = spec.variant || (spec.severity === 'ok'
      ? 'ok'
      : spec.severity === 'good'
        ? 'alt_good'
        : spec.severity === 'inaccuracy'
          ? 'alt_inaccuracy'
          : spec.severity === 'soft_blunder'
            ? (spec.kind === 'opp' ? 'opp_soft' : spec.kind === 'user' ? 'user_soft' : null)
            : spec.kind);
    return typeof raw === 'string' && Object.hasOwn(BANNERS, raw) ? raw : null;
  };
  // The banner element is created lazily and appended last (so the panel's child layout is unchanged when unused);
  // while the banner, warning, threat, mate, tactic, planned, or recap callout is shown the panel is a flex column and CSS `order` orders them cleanly.
  function applyLayout() {
    if (!els) return;
    const flex = useFlex();
    setStyleIfChanged(root, 'flexDirection', flex ? 'column' : '');
    if (root.style.display !== 'none') setStyleIfChanged(root, 'display', flex ? 'flex' : 'block');
    setStyleIfChanged(els.head, 'order', flex ? '-2' : '');
    if (els.coachingRow) setStyleIfChanged(els.coachingRow, 'order', flex ? '-1' : '');
    if (els.warn) setStyleIfChanged(els.warn, 'order', flex ? '0' : '');
    if (els.oppIntent) setStyleIfChanged(els.oppIntent, 'order', flex ? '0' : '');
    if (els.recap) setStyleIfChanged(els.recap, 'order', flex ? '1' : '');
    setStyleIfChanged(els.move, 'order', flex ? '1' : '');
    if (els.mate) setStyleIfChanged(els.mate, 'order', flex ? '2' : '');
    if (els.tactic) setStyleIfChanged(els.tactic, 'order', flex ? '2' : '');
    if (els.vision) setStyleIfChanged(els.vision, 'order', flex ? '2' : '');
    setStyleIfChanged(els.body, 'order', flex ? '3' : '');
    if (els.planned) setStyleIfChanged(els.planned, 'order', flex ? '4' : '');
    setStyleIfChanged(els.modeRow, 'order', flex ? '5' : '');
    setStyleIfChanged(els.openingRow, 'order', flex ? '6' : '');
    setStyleIfChanged(els.hintRow, 'order', flex ? '7' : '');
    if (els.pointHintBtn) setStyleIfChanged(els.pointHintBtn, 'order', flex ? '8' : '');
  }
  function applyBanner() {
    if (!els) return;
    const variant = bannerSpec?.variant;
    const b = isBannerShown() ? BANNERS[variant] : null;
    if (!els.banner) {
      if (!b) { applyLayout(); return; }
      els.banner = doc.createElement('div');
      Object.assign(els.banner.style, {
        margin: '6px 0 2px', padding: '6px 8px', borderRadius: '6px', fontWeight: '700', fontSize: '13px', lineHeight: '1.35',
        color: '#ffffff', order: '0', pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });
      root.appendChild(els.banner);
    }
    applyLayout();
    if (!b) {
      setStyleIfChanged(els.banner, 'display', 'none');
      setTextIfChanged(els.banner, '');
      syncTitle(els.banner, '', false);
      animKey = null;
      return;
    }
    const bannerFullText = `${b.icon} ${bannerSpec.text}`;
    setTextIfChanged(els.banner, bannerFullText);
    syncTitle(els.banner, bannerFullText, true);
    setStyleIfChanged(els.banner, 'display', 'block');
    setStyleIfChanged(els.banner, 'background', b.bg);
    setStyleIfChanged(els.banner, 'color', b.color || '#ffffff');
    setStyleIfChanged(els.banner, 'border', `2px ${b.borderStyle} ${b.border}`);
    setAttrIfChanged(els.banner, 'role', b.role);
    setAttrIfChanged(els.banner, 'aria-label', t(b.labelKey, {}, activeLang));
    setAttrIfChanged(els.banner, 'data-chessmate-banner', variant);
    setAttrIfChanged(els.banner, 'data-chessmate-banner-severity', bannerSpec.severity);
    const key = `${variant}|${bannerSpec.text}`;
    if (key === animKey) return; // same banner re-applied: do not restart the animation
    animKey = key;
    if (typeof els.banner.animate === 'function' && !prefersReducedMotion(doc)) {
      try {
        if (variant === 'user') {
          els.banner.animate(
            [{ transform: 'translateX(0)' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(5px)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(0)' }],
            { duration: 500, iterations: 3 },
          );
        } else if (variant === 'opp') {
          els.banner.animate(
            [{ boxShadow: '0 0 0 rgba(255,212,59,0)' }, { boxShadow: '0 0 14px rgba(255,212,59,0.95)' }, { boxShadow: '0 0 0 rgba(255,212,59,0)' }],
            { duration: 1100, iterations: 4 },
          );
        } else if (variant === 'user_soft') {
          els.banner.animate(
            [{ opacity: 0.4 }, { opacity: 1 }],
            { duration: 350, iterations: 1 },
          );
        } else if (variant === 'opp_soft') {
          els.banner.animate(
            [{ boxShadow: '0 0 0 rgba(32,201,151,0)' }, { boxShadow: '0 0 10px rgba(32,201,151,0.65)' }, { boxShadow: '0 0 0 rgba(32,201,151,0)' }],
            { duration: 1300, iterations: 2 },
          );
        } else if (variant === 'alt_good' || variant === 'alt_inaccuracy') {
          els.banner.animate(
            [{ opacity: 0.6 }, { opacity: 1 }],
            { duration: 280, iterations: 1 },
          );
        }
      } catch { /* animation is decoration only */ }
    }
  }
  function setBanner(spec) {
    const variant = resolveBannerVariant(spec);
    bannerSpec = spec && spec.text && variant
      ? {
          kind: spec.kind === 'user' || spec.kind === 'opp'
            ? spec.kind
            : (variant === 'user_soft' || variant === 'user' || variant === 'alt_good' || variant === 'alt_inaccuracy' ? 'user' : (variant === 'opp_soft' || variant === 'opp' ? 'opp' : 'ok')),
          variant,
          severity: variant === 'ok'
            ? 'ok'
            : variant === 'alt_good'
              ? 'good'
              : variant === 'alt_inaccuracy'
                ? 'inaccuracy'
                : (variant.endsWith('_soft') ? 'soft_blunder' : 'blunder'),
          text: String(spec.text),
        }
      : null;
    const showB = isBannerShown();
    if (showB && !root) build();
    if (!root) return;
    if (showB) show(); // the banner may need the panel while there is no suggestion (opponent's turn or point coaching)
    applyBanner();
    applyCollapsed();
    if (!showB && !(isHintAllowed() && hasSuggestion)) setStyleIfChanged(root, 'display', idleDisplay());
    else if (!showB) setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  function normalizeOppIntentSpec(spec) {
    if (!spec) return null;
    if (typeof spec === 'string') {
      const text = spec.replace(/\s+/g, ' ').trim();
      return text ? { san: '', text, fenBefore: null, uci: null } : null;
    }
    if (typeof spec !== 'object') return null;
    const fenBefore = typeof spec.fenBefore === 'string' && spec.fenBefore.trim() ? spec.fenBefore.trim() : null;
    const uci = typeof spec.uci === 'string' && spec.uci.trim() ? spec.uci.trim().toLowerCase() : null;
    let san = typeof spec.san === 'string' ? spec.san.trim() : '';
    let text = typeof spec.text === 'string' ? spec.text.replace(/\s+/g, ' ').trim() : '';
    if (fenBefore && uci) {
      const res = explainOpponentMove(fenBefore, uci, { lang: activeLang });
      if (!res) {
        if (!text) return null;
      } else {
        san = res.san;
        text = res.text;
      }
    }
    if (!text) return null;
    return { san, text, fenBefore, uci };
  }

  function applyOppIntent() {
    if (!els) return;
    const resolved = isOppIntentShown() ? resolveOppIntentSpec() : null;
    if (!els.oppIntent) {
      if (!resolved) { applyLayout(); return; }
      els.oppIntent = doc.createElement('div');
      Object.assign(els.oppIntent.style, {
        display: 'none', margin: '4px 0 2px', padding: '4px 7px', borderRadius: '5px',
        background: 'rgba(148,163,184,0.12)', border: '1px solid rgba(148,163,184,0.32)',
        borderLeft: '3px solid #64748b', color: '#e2e8f0',
        fontSize: '11px', lineHeight: '1.3', fontWeight: '600',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        order: '0', pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });
      if (els.move && els.move.parentNode === root) root.insertBefore(els.oppIntent, els.move);
      else root.appendChild(els.oppIntent);
    }
    applyLayout();
    if (!resolved) {
      setStyleIfChanged(els.oppIntent, 'display', 'none');
      setTextIfChanged(els.oppIntent, '');
      syncTitle(els.oppIntent, '', false);
      setAttrIfChanged(els.oppIntent, 'data-chessmate-opp-intent', '');
      return;
    }
    setTextIfChanged(els.oppIntent, resolved.text);
    syncTitle(els.oppIntent, resolved.text, true);
    setStyleIfChanged(els.oppIntent, 'display', 'block');
    setAttrIfChanged(els.oppIntent, 'role', 'status');
    setAttrIfChanged(els.oppIntent, 'aria-label', t('panel.oppIntentAria', {}, activeLang));
    setAttrIfChanged(els.oppIntent, 'data-chessmate-opp-intent', resolved.san || 'true');
  }

  function setOppIntent(spec) {
    const modeAllowed = isOppIntentAllowed() && !isDisabledCoaching() && !isPostGameCoaching();
    const next = modeAllowed ? normalizeOppIntentSpec(spec) : null;
    const sig = (s) => (s ? `${s.fenBefore || ''}|${s.uci || ''}|${s.san || ''}|${s.text || ''}` : '');
    const allow = modeAllowed && !collapsed;
    const showSug = isHintAllowed() && hasSuggestion;
    const nextShown = !!next && allow;
    const expectedDisp = showSug ? (useFlex() ? 'flex' : 'block') : idleDisplay();
    if (
      sig(next) === sig(oppIntentSpec)
      && (!nextShown
        ? (!root || (root.style.display === expectedDisp && (!els?.oppIntent || els.oppIntent.style.display === 'none')))
        : (root && root.style.display !== 'none' && els?.oppIntent?.style.display === 'block'))
    ) {
      return;
    }
    oppIntentSpec = next;
    if (nextShown && !root) build();
    if (!root) return;
    if (nextShown) show();
    applyOppIntent();
    applyCollapsed();
    if (!nextShown && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else if (!nextShown) setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  /** Persistent, prominent warning (not collapsible/dismissable). Pass null to remove. */
  function setWarning(text) {
    const t = text ? String(text) : null;
    if (t === warningText) return;
    warningText = t;
    if (warningText && !isDisabledCoaching() && !root) build();
    if (!root) return;
    applyWarning();
    if (warningText && !isDisabledCoaching()) { place(); setStyleIfChanged(root, 'display', 'flex'); }
    else if (!useFlex() && !(isHintAllowed() && hasSuggestion)) setStyleIfChanged(root, 'display', idleDisplay());
    applyLayout();
    if (root.style.display !== 'none') place();
  }

  const normalizeThreatsInput = (list) => (
    Array.isArray(list)
      ? list
          .filter((t) => t && typeof t.text === 'string' && t.text.trim())
          .map((t) => ({
            kind: t.kind ? String(t.kind) : 'threat',
            from: t.from || '',
            to: t.to || '',
            text: String(t.text).trim(),
            ...(t.san ? { san: String(t.san) } : {}),
            ...(Array.isArray(t.targets) ? { targets: t.targets.map(String) } : {}),
          }))
      : []
  );

  function applyThreat() {
    if (!els) return;
    const has = isHintAllowed() && threatList.length > 0;
    if (!els.threat) {
      if (!has) { applyLayout(); return; }
      els.threat = doc.createElement('div');
      Object.assign(els.threat.style, {
        display: 'none', alignItems: 'baseline', gap: '6px',
        margin: '4px 0 2px', padding: '4px 7px', borderRadius: '5px',
        background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(245,158,11,0.55)',
        borderLeft: '3px solid #ef4444', color: '#fde68a', fontSize: '11px', lineHeight: '1.3',
        order: '0',
      });
      els.threatBadge = doc.createElement('span');
      Object.assign(els.threatBadge.style, {
        fontSize: '10px', fontWeight: '800', letterSpacing: '0.04em', textTransform: 'uppercase',
        padding: '1px 4px', borderRadius: '3px', flexShrink: '0',
        background: 'rgba(239,68,68,0.22)', color: '#fca5a5', border: '1px solid rgba(239,68,68,0.45)',
        pointerEvents: 'auto', cursor: 'default',
      });
      els.threatText = doc.createElement('span');
      Object.assign(els.threatText.style, {
        minWidth: '0', fontWeight: '600',
        pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });
      els.threat.append(els.threatBadge, els.threatText);
      root.appendChild(els.threat);
    }
    applyLayout();
    if (!has) {
      setStyleIfChanged(els.threat, 'display', 'none');
      setTextIfChanged(els.threatBadge, '');
      setTextIfChanged(els.threatText, '');
      syncTitle(els.threatBadge, '', false);
      syncTitle(els.threatText, '', false);
      setAttrIfChanged(els.threat, 'data-chessmate-threat', '');
      return;
    }
    const primary = threatList[0];
    const extra = threatList.length > 1 ? t('threat.more', { n: threatList.length - 1 }, activeLang) : '';
    const fullThreatText = threatList.map((item) => item.text).join(' • ');
    setTextIfChanged(els.threatBadge, t('threat.badge', {}, activeLang));
    setTextIfChanged(els.threatText, ` ${primary.text}${extra}`);
    syncTitle(els.threatBadge, t('threat.aria', {}, activeLang), true);
    syncTitle(els.threatText, fullThreatText, true);
    setStyleIfChanged(els.threat, 'display', 'flex');
    setAttrIfChanged(els.threat, 'role', 'status');
    setAttrIfChanged(els.threat, 'aria-label', t('threat.aria', {}, activeLang));
    setAttrIfChanged(els.threat, 'data-chessmate-threat', primary.kind || 'threat');
  }

  function setThreats(threats) {
    const next = normalizeThreatsInput(threats);
    const nextSig = next.map((item) => `${item.kind}|${item.from}|${item.to}|${item.text}`).join(';');
    const curSig = threatList.map((item) => `${item.kind}|${item.from}|${item.to}|${item.text}`).join(';');
    const allow = isHintAllowed();
    const showSug = allow && hasSuggestion;
    const expectedDisp = showSug ? (useFlex() ? 'flex' : 'block') : idleDisplay();
    if (nextSig === curSig && ((!next.length || !allow) ? (!root || root.style.display === expectedDisp) : (root && root.style.display !== 'none'))) return;
    threatList = next;
    if (threatList.length && allow && !root) build();
    if (!root) return;
    if (threatList.length && allow) show();
    applyThreat();
    applyCollapsed();
    if ((!threatList.length || !allow) && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else if (!threatList.length || !allow) setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  function applyPlanned() {
    if (!els) return;
    const has = isHintAllowed() && plannedList.length > 0;
    if (!els.planned) {
      if (!has) { applyLayout(); return; }
      els.planned = doc.createElement('div');
      Object.assign(els.planned.style, {
        display: 'none', alignItems: 'baseline', gap: '6px',
        margin: '4px 0 2px', padding: '4px 7px', borderRadius: '5px',
        background: 'rgba(168,85,247,0.14)', border: '1px solid rgba(168,85,247,0.50)',
        borderLeft: '3px solid #a855f7', color: '#e9d5ff', fontSize: '11px', lineHeight: '1.3',
        order: '3',
      });
      els.plannedBadge = doc.createElement('span');
      Object.assign(els.plannedBadge.style, {
        fontSize: '10px', fontWeight: '800', letterSpacing: '0.04em', textTransform: 'uppercase',
        padding: '1px 4px', borderRadius: '3px', flexShrink: '0',
        background: 'rgba(168,85,247,0.24)', color: '#d8b4fe', border: '1px solid rgba(168,85,247,0.50)',
        pointerEvents: 'auto', cursor: 'default',
      });
      els.plannedText = doc.createElement('span');
      Object.assign(els.plannedText.style, {
        minWidth: '0', fontWeight: '600',
        pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });
      els.planned.append(els.plannedBadge, els.plannedText);
      root.appendChild(els.planned);
    }
    applyLayout();
    if (!has) {
      setStyleIfChanged(els.planned, 'display', 'none');
      setTextIfChanged(els.plannedBadge, '');
      setTextIfChanged(els.plannedText, '');
      syncTitle(els.plannedBadge, '', false);
      syncTitle(els.plannedText, '', false);
      setAttrIfChanged(els.planned, 'data-chessmate-planned', '');
      return;
    }
    const primary = plannedList[0];
    const extra = plannedList.length > 1 ? t('threat.more', { n: plannedList.length - 1 }, activeLang) : '';
    const fullPlannedText = plannedList.map((item) => item.text).join(' • ');
    const visible = !collapsed;
    setTextIfChanged(els.plannedBadge, t('planted.badge', {}, activeLang));
    setTextIfChanged(els.plannedText, ` ${primary.text}${extra}`);
    syncTitle(els.plannedBadge, t('planted.aria', {}, activeLang), visible);
    syncTitle(els.plannedText, fullPlannedText, visible);
    setStyleIfChanged(els.planned, 'display', visible ? 'flex' : 'none');
    setAttrIfChanged(els.planned, 'role', 'status');
    setAttrIfChanged(els.planned, 'aria-label', t('planted.aria', {}, activeLang));
    setAttrIfChanged(els.planned, 'data-chessmate-planned', primary.kind || 'threat');
  }

  function setPlannedThreats(threats) {
    const next = normalizeThreatsInput(threats);
    const nextSig = next.map((t) => `${t.kind}|${t.from}|${t.to}|${t.text}`).join(';');
    const curSig = plannedList.map((t) => `${t.kind}|${t.from}|${t.to}|${t.text}`).join(';');
    const allow = isHintAllowed();
    const showSug = allow && hasSuggestion;
    const expectedDisp = showSug ? (useFlex() ? 'flex' : 'block') : idleDisplay();
    if (nextSig === curSig && ((!next.length || !allow) ? (!root || root.style.display === expectedDisp) : (root && root.style.display !== 'none'))) return;
    plannedList = next;
    if (plannedList.length && allow && !root) build();
    if (!root) return;
    if (plannedList.length && allow) show();
    applyPlanned();
    applyCollapsed();
    if ((!plannedList.length || !allow) && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  const normalizeMateSequence = (seq, opts = {}) => {
    if (!seq || typeof seq !== 'object') return null;
    if (!Number.isFinite(seq.mateIn) || seq.mateIn <= 0) return null;
    const mateIn = Math.floor(seq.mateIn);
    if (mateIn < 1) return null;
    const hideLine = typeof opts?.hideLine === 'boolean'
      ? opts.hideLine
      : (typeof seq.hideLine === 'boolean' ? seq.hideLine : (isFullCoaching() && activeHintLevel === 'principle'));
    const steps = Array.isArray(seq.steps)
      ? seq.steps
          .filter((s) => s && typeof s === 'object' && typeof s.from === 'string' && typeof s.to === 'string')
          .map((s, idx) => ({
            ply: Number.isFinite(s.ply) ? Math.floor(s.ply) : idx + 1,
            side: s.side === 'opp' ? 'opp' : 'user',
            from: s.from,
            to: s.to,
            promotion: s.promotion || null,
            san: typeof s.san === 'string' ? s.san : '',
            uci: typeof s.uci === 'string' ? s.uci : `${s.from}${s.to}${s.promotion || ''}`,
            ...(Number.isFinite(s.opacity) ? { opacity: s.opacity } : {}),
          }))
      : [];
    const summary = typeof seq.summary === 'string' && seq.summary.trim()
      ? seq.summary.trim()
      : t('mate.summary', { n: mateIn }, activeLang);
    const lineText = typeof seq.lineText === 'string' && seq.lineText.trim()
      ? seq.lineText.trim()
      : steps.map((s) => s.san).filter(Boolean).join(' ');
    if (!hideLine && !steps.length && !lineText) return null;
    return { mateIn, steps, summary, lineText, showLine: !hideLine };
  };
  const mateSeqSig = (seq) => (
    seq
      ? `${seq.mateIn}|${seq.showLine ? 1 : 0}|${seq.summary}|${seq.lineText}|${seq.steps.map((s) => `${s.ply}:${s.uci}:${s.san}`).join(',')}`
      : ''
  );

  function applyMate() {
    if (!els) return;
    const has = isHintAllowed() && !!mateSeq;
    if (!els.mate) {
      if (!has) {
        applyLayout();
        if (els.tactic || isTacticShown()) applyTactic();
        if (els.vision || isVisionShown()) applyVision();
        return;
      }
      els.mate = doc.createElement('div');
      Object.assign(els.mate.style, {
        display: 'none', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap',
        margin: '4px 0 2px', padding: '4px 7px', borderRadius: '5px',
        background: 'rgba(34,197,94,0.14)', border: '1px solid rgba(34,197,94,0.50)',
        borderLeft: '3px solid #22c55e', color: '#dcfce7', fontSize: '11px', lineHeight: '1.3',
        order: '2',
      });
      els.mateBadge = doc.createElement('span');
      Object.assign(els.mateBadge.style, {
        fontSize: '10px', fontWeight: '800', letterSpacing: '0.04em', textTransform: 'uppercase',
        padding: '1px 4px', borderRadius: '3px', flexShrink: '0',
        background: 'rgba(34,197,94,0.24)', color: '#86efac', border: '1px solid rgba(34,197,94,0.55)',
        pointerEvents: 'auto', cursor: 'default',
      });
      els.mateBadge.setAttribute('data-chessmate-mate-badge', '');
      els.mateText = doc.createElement('span');
      Object.assign(els.mateText.style, {
        minWidth: '0', fontWeight: '600', wordBreak: 'break-word',
        pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });
      els.mateText.setAttribute('data-chessmate-mate-line', '');
      els.mate.append(els.mateBadge, els.mateText);
      root.appendChild(els.mate);
    }
    applyLayout();
    if (!has) {
      setStyleIfChanged(els.mate, 'display', 'none');
      setTextIfChanged(els.mateBadge, '');
      setTextIfChanged(els.mateText, '');
      syncTitle(els.mateBadge, '', false);
      syncTitle(els.mateText, '', false);
      setStyleIfChanged(els.mateText, 'display', 'none');
      setAttrIfChanged(els.mate, 'data-chessmate-mate', '');
      if (els.tactic || isTacticShown()) applyTactic();
      if (els.vision || isVisionShown()) applyVision();
      return;
    }
    const visible = !collapsed;
    const isDefaultSummary = mateSeq.summary === `Mate in ${mateSeq.mateIn}` || mateSeq.summary === `${mateSeq.mateIn}수 메이트`;
    const mateAria = isDefaultSummary ? t('mate.summary', { n: mateSeq.mateIn }, activeLang) : mateSeq.summary;
    setTextIfChanged(els.mateBadge, t('mate.badge', { n: mateSeq.mateIn }, activeLang));
    const showLine = mateSeq.showLine && !!mateSeq.lineText;
    setTextIfChanged(els.mateText, showLine ? ` ${mateSeq.lineText}` : '');
    setStyleIfChanged(els.mateText, 'display', showLine ? 'inline' : 'none');
    syncTitle(els.mateBadge, mateAria, visible);
    syncTitle(els.mateText, mateSeq.lineText, visible && showLine);
    setStyleIfChanged(els.mate, 'display', visible ? 'flex' : 'none');
    setAttrIfChanged(els.mate, 'role', 'status');
    setAttrIfChanged(els.mate, 'aria-label', mateAria);
    setAttrIfChanged(els.mate, 'data-chessmate-mate', String(mateSeq.mateIn));
    if (els.tactic) applyTactic();
    if (els.vision || isVisionShown()) applyVision();
  }

  function setMateSequence(seq, opts = {}) {
    const next = normalizeMateSequence(seq, opts);
    const nextSig = mateSeqSig(next);
    const curSig = mateSeqSig(mateSeq);
    const allow = isHintAllowed();
    const showSug = allow && hasSuggestion;
    const expectedDisp = showSug ? (useFlex() ? 'flex' : 'block') : idleDisplay();
    if (nextSig === curSig && ((!next || !allow) ? (!root || root.style.display === expectedDisp) : (root && root.style.display !== 'none'))) return;
    mateSeq = next;
    if (mateSeq && allow && !root) build();
    if (!root) return;
    if (mateSeq && allow) show();
    applyMate();
    applyCollapsed();
    if ((!mateSeq || !allow) && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  const normalizeTacticSequence = (seq) => {
    if (!seq || typeof seq !== 'object') return null;
    const rawGain = Number(seq.gain);
    if (!Number.isFinite(rawGain) || rawGain < 1) return null;
    const gain = Math.round(rawGain);
    const steps = Array.isArray(seq.steps)
      ? seq.steps
          .filter((s) => s && typeof s === 'object' && typeof s.from === 'string' && typeof s.to === 'string')
          .map((s, idx) => ({
            ply: Number.isFinite(s.ply) ? Math.floor(s.ply) : idx + 1,
            side: s.side === 'opp' ? 'opp' : 'user',
            from: s.from,
            to: s.to,
            promotion: s.promotion || null,
            san: typeof s.san === 'string' ? s.san : '',
            uci: typeof s.uci === 'string' ? s.uci : `${s.from}${s.to}${s.promotion || ''}`,
            ...(Number.isFinite(s.opacity) ? { opacity: s.opacity } : {}),
          }))
      : [];
    if (steps.length < 3) return null;
    const summary = typeof seq.summary === 'string' && seq.summary.trim()
      ? seq.summary.trim()
      : t('tactic.summary', { n: gain }, activeLang);
    const lineText = typeof seq.lineText === 'string' && seq.lineText.trim()
      ? seq.lineText.trim()
      : steps.map((s) => s.san).filter(Boolean).join(' ');
    if (!lineText) return null;
    const isSacrifice = Boolean(seq.isSacrifice);
    return { gain, isSacrifice, steps, summary, lineText };
  };
  const tacticSeqSig = (seq) => (
    seq
      ? `${seq.gain}|${seq.isSacrifice ? 1 : 0}|${seq.summary}|${seq.lineText}|${seq.steps.map((s) => `${s.ply}:${s.uci}:${s.san}`).join(',')}`
      : ''
  );

  function applyTactic() {
    if (!els) return;
    const has = isTacticShown();
    if (!els.tactic) {
      if (!has) {
        applyLayout();
        if (els.vision || isVisionShown()) applyVision();
        return;
      }
      els.tactic = doc.createElement('div');
      Object.assign(els.tactic.style, {
        display: 'none', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap',
        margin: '4px 0 2px', padding: '4px 7px', borderRadius: '5px',
        background: 'rgba(245,158,11,0.13)', border: '1px solid rgba(245,158,11,0.48)',
        borderLeft: '3px solid #f59e0b', color: '#fef3c7', fontSize: '11px', lineHeight: '1.3',
        order: '2',
      });
      els.tacticBadge = doc.createElement('span');
      Object.assign(els.tacticBadge.style, {
        fontSize: '10px', fontWeight: '800', letterSpacing: '0.04em', textTransform: 'uppercase',
        padding: '1px 4px', borderRadius: '3px', flexShrink: '0',
        background: 'rgba(245,158,11,0.22)', color: '#fcd34d', border: '1px solid rgba(245,158,11,0.55)',
        pointerEvents: 'auto', cursor: 'default',
      });
      els.tacticBadge.setAttribute('data-chessmate-tactic-badge', '');
      els.tacticText = doc.createElement('span');
      Object.assign(els.tacticText.style, {
        minWidth: '0', fontWeight: '600', wordBreak: 'break-word',
        pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });
      els.tacticText.setAttribute('data-chessmate-tactic-line', '');
      els.tactic.append(els.tacticBadge, els.tacticText);
      root.appendChild(els.tactic);
    }
    applyLayout();
    if (!has) {
      setStyleIfChanged(els.tactic, 'display', 'none');
      setTextIfChanged(els.tacticBadge, '');
      setTextIfChanged(els.tacticText, '');
      syncTitle(els.tacticBadge, '', false);
      syncTitle(els.tacticText, '', false);
      setStyleIfChanged(els.tacticText, 'display', 'none');
      setAttrIfChanged(els.tactic, 'data-chessmate-tactic', '');
      if (els.vision || isVisionShown()) applyVision();
      return;
    }
    const visible = !collapsed;
    const isDefaultSummary = tacticSeq.summary === `Tactic +${tacticSeq.gain}` || tacticSeq.summary === `전술 +${tacticSeq.gain}`;
    const tacticAria = isDefaultSummary ? t('tactic.summary', { n: tacticSeq.gain }, activeLang) : tacticSeq.summary;
    setTextIfChanged(els.tacticBadge, t('tactic.badge', { n: tacticSeq.gain }, activeLang));
    const showLine = !!tacticSeq.lineText;
    setTextIfChanged(els.tacticText, showLine ? ` ${tacticSeq.lineText}` : '');
    setStyleIfChanged(els.tacticText, 'display', showLine ? 'inline' : 'none');
    syncTitle(els.tacticBadge, tacticAria, visible);
    syncTitle(els.tacticText, tacticSeq.lineText, visible && showLine);
    setStyleIfChanged(els.tactic, 'display', visible ? 'flex' : 'none');
    setAttrIfChanged(els.tactic, 'role', 'status');
    setAttrIfChanged(els.tactic, 'aria-label', tacticAria);
    setAttrIfChanged(els.tactic, 'data-chessmate-tactic', `+${tacticSeq.gain}`);
    if (els.vision || isVisionShown()) applyVision();
  }

  function setTacticSequence(seq) {
    const next = normalizeTacticSequence(seq);
    const nextSig = tacticSeqSig(next);
    const curSig = tacticSeqSig(tacticSeq);
    const prevShow = isTacticShown();
    const allow = isHintAllowed() && !mateSeq && isFullHintSelected();
    const showSug = isHintAllowed() && hasSuggestion;
    const expectedDisp = showSug ? (useFlex() ? 'flex' : 'block') : idleDisplay();
    const expectedTacticDisp = prevShow ? (collapsed ? 'none' : 'flex') : 'none';
    const curTacticOk = prevShow ? (!!els?.tactic && els.tactic.style.display === expectedTacticDisp) : (!els?.tactic || els.tactic.style.display === 'none');
    if (nextSig === curSig && curTacticOk && ((!next || !allow) ? (!root || root.style.display === expectedDisp) : (root && root.style.display !== 'none'))) return;
    tacticSeq = next;
    const willShow = isTacticShown();
    if (willShow && !root) build();
    if (!root) return;
    if (willShow) show();
    applyTactic();
    applyCollapsed();
    if (!willShow && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  const normalizeVisionBranches = (list) => {
    const raw = Array.isArray(list) ? list : list?.branches;
    if (!Array.isArray(raw) || !raw.length) return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < 3; i++) {
      const b = raw[i];
      if (!b || typeof b !== 'object') continue;
      const branch = Number.isFinite(b.branch) && b.branch >= 1 ? Math.floor(b.branch) : out.length + 1;
      const tier = Number.isFinite(b.tier) ? Math.min(3, Math.max(1, Math.floor(b.tier))) : Math.min(3, branch);
      const outcomeTier = b.outcomeTier === 'winning' || b.outcomeTier === 'steady' ? b.outcomeTier : 'counterplay';
      const oppSan = typeof b.oppSan === 'string' && b.oppSan.trim()
        ? b.oppSan.trim()
        : (typeof b.steps?.[0]?.san === 'string' ? b.steps[0].san.trim() : '');
      const evalLabel = typeof b.evalLabel === 'string' ? b.evalLabel.trim() : '';
      const steps = Array.isArray(b.steps)
        ? b.steps
            .filter((s) => s && typeof s === 'object' && typeof s.from === 'string' && typeof s.to === 'string')
            .map((s, idx) => ({
              ply: Number.isFinite(s.ply) ? Math.floor(s.ply) : idx + 1,
              side: s.side === 'user' ? 'user' : 'opp',
              from: s.from,
              to: s.to,
              promotion: s.promotion || null,
              san: typeof s.san === 'string' ? s.san : '',
              uci: typeof s.uci === 'string' ? s.uci : `${s.from}${s.to}${s.promotion || ''}`,
              ...(Number.isFinite(s.opacity) ? { opacity: s.opacity } : {}),
              ...(Number.isFinite(s.strokeWidth) ? { strokeWidth: s.strokeWidth } : {}),
            }))
        : [];
      const rawReply = steps[1] || (b.userReply && typeof b.userReply === 'object' ? b.userReply : null);
      const userReply = rawReply ? { ...rawReply } : null;
      const userReplySan = typeof b.userReplySan === 'string' && b.userReplySan.trim()
        ? b.userReplySan.trim()
        : (typeof userReply?.san === 'string' && userReply.san.trim() ? userReply.san.trim() : null);
      const oppPrefix = b.oppColor === 'b' ? '…' : '';
      const replyPart = userReplySan ? ` → ${userReplySan}` : '';
      const fallbackChip = oppSan ? `${branch}. ${oppPrefix}${oppSan}${replyPart}${evalLabel ? ` (${evalLabel})` : ''}` : '';
      const chipLabel = typeof b.chipLabel === 'string' && b.chipLabel.trim() ? b.chipLabel.trim() : fallbackChip;
      if (!chipLabel) continue;
      const lineText = typeof b.lineText === 'string' ? b.lineText.trim() : '';
      out.push({
        branch,
        tier,
        oppColor: b.oppColor === 'w' ? 'w' : 'b',
        oppSan,
        userReply,
        userReplySan,
        evalCp: Number.isFinite(b.evalCp) ? b.evalCp : null,
        mate: Number.isFinite(b.mate) ? b.mate : null,
        evalLabel,
        outcomeTier,
        chipBg: typeof b.chipBg === 'string' && b.chipBg ? b.chipBg : '',
        chipBorder: typeof b.chipBorder === 'string' && b.chipBorder ? b.chipBorder : '',
        chipText: typeof b.chipText === 'string' && b.chipText ? b.chipText : '',
        chipLabel,
        lineText,
        steps,
      });
    }
    return out;
  };
  const normalizeVisionPhase = (phase) => (phase === 'plan' ? 'plan' : 'vision');
  const resolveVisionPhase = (list, explicit) => {
    if (explicit === 'plan' || explicit === 'vision') return explicit;
    const fromBranch = Array.isArray(list) ? list.find((b) => b?.phase === 'plan' || b?.phase === 'vision')?.phase : null;
    return fromBranch === 'plan' ? 'plan' : 'vision';
  };
  const visionBranchesSig = (list, phase = visionPhase) => (
    list.length
      ? `${normalizeVisionPhase(phase)}|${list.map((b) => `${b.branch}|${b.tier}|${b.outcomeTier}|${b.chipLabel}|${b.lineText}|${b.steps.map((s) => `${s.ply}:${s.uci}`).join(',')}`).join(';')}`
      : ''
  );

  function applyVisionHoverVisuals() {
    if (!els?.visionChipBtns) return;
    const shown = isVisionShown();
    for (let i = 0; i < els.visionChipBtns.length; i++) {
      const btn = els.visionChipBtns[i];
      const br = shown ? visionBranches[i] : null;
      if (!br) {
        removeAttrIfSet(btn, 'data-chessmate-vision-active');
        continue;
      }
      const baseBorder = br.chipBorder || 'rgba(56,189,248,0.45)';
      if (hoveredVisionBranch == null) {
        removeAttrIfSet(btn, 'data-chessmate-vision-active');
        setStyleIfChanged(btn, 'opacity', '1');
        setStyleIfChanged(btn, 'borderColor', baseBorder);
      } else if (hoveredVisionBranch === br.branch) {
        setAttrIfChanged(btn, 'data-chessmate-vision-active', 'true');
        setStyleIfChanged(btn, 'opacity', '1');
        setStyleIfChanged(btn, 'borderColor', '#ffffff');
      } else {
        removeAttrIfSet(btn, 'data-chessmate-vision-active');
        setStyleIfChanged(btn, 'opacity', '0.52');
        setStyleIfChanged(btn, 'borderColor', baseBorder);
      }
    }
  }

  function applyVision() {
    if (!els) return;
    const has = isVisionShown();
    if (!els.vision) {
      if (!has) { applyLayout(); return; }
      els.vision = doc.createElement('div');
      els.vision.setAttribute('data-chessmate-vision-panel', '');
      els.vision.setAttribute('role', 'region');
      els.vision.setAttribute('aria-label', t('vision.aria', {}, activeLang));
      Object.assign(els.vision.style, {
        display: 'none', flexDirection: 'column', gap: '4px',
        margin: '6px 0 2px', padding: '5px 7px', borderRadius: '5px',
        background: 'rgba(15,23,42,0.72)', border: '1px solid rgba(56,189,248,0.40)',
        borderLeft: '3px solid #38bdf8', color: '#e0f2fe', fontSize: '11px', lineHeight: '1.3',
        order: '2',
      });
      els.visionBadge = doc.createElement('span');
      els.visionBadge.setAttribute('data-chessmate-vision-badge', '');
      Object.assign(els.visionBadge.style, {
        fontSize: '10px', fontWeight: '800', letterSpacing: '0.04em', textTransform: 'uppercase',
        color: '#7dd3fc', alignSelf: 'flex-start', pointerEvents: 'auto', cursor: 'default',
      });
      els.visionChips = doc.createElement('div');
      els.visionChips.setAttribute('data-chessmate-vision-chips', '');
      Object.assign(els.visionChips.style, {
        display: 'flex', flexWrap: 'wrap', gap: '4px', pointerEvents: 'auto',
      });
      els.visionChipBtns = [];
      for (let i = 0; i < 3; i++) {
        const btn = doc.createElement('button');
        btn.setAttribute('type', 'button');
        Object.assign(btn.style, {
          display: 'none', pointerEvents: 'auto', cursor: 'pointer',
          padding: '2px 6px', borderRadius: '4px', fontSize: '11px', fontWeight: '700',
          lineHeight: '1.3', whiteSpace: 'nowrap', userSelect: 'none',
          maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis',
          background: 'rgba(6,182,212,0.16)', color: '#bae6fd', border: '1px solid rgba(56,189,248,0.45)',
        });
        const onEnter = () => {
          const br = visionBranches[i];
          if (!br || !isVisionShown() || hoveredVisionBranch === br.branch) return;
          hoveredVisionBranch = br.branch;
          applyVisionHoverVisuals();
          try { onVisionBranchHover(br.branch); } catch { /* ignore */ }
        };
        const onLeave = () => {
          const br = visionBranches[i];
          if (hoveredVisionBranch == null) return;
          if (br && hoveredVisionBranch !== br.branch) return;
          hoveredVisionBranch = null;
          applyVisionHoverVisuals();
          try { onVisionBranchHover(null); } catch { /* ignore */ }
        };
        btn.addEventListener('mouseenter', onEnter);
        btn.addEventListener('focus', onEnter);
        btn.addEventListener('mouseleave', onLeave);
        btn.addEventListener('blur', onLeave);
        els.visionChips.appendChild(btn);
        els.visionChipBtns.push(btn);
      }
      els.vision.append(els.visionBadge, els.visionChips);
      root.appendChild(els.vision);
    }
    applyLayout();
    if (!has) {
      setStyleIfChanged(els.vision, 'display', 'none');
      if (els.vision.getAttribute('data-chessmate-vision-phase') !== null) {
        els.vision.removeAttribute('data-chessmate-vision-phase');
      }
      setTextIfChanged(els.visionBadge, '');
      syncTitle(els.visionBadge, '', false);
      for (const btn of els.visionChipBtns) {
        setStyleIfChanged(btn, 'display', 'none');
        setTextIfChanged(btn, '');
        syncTitle(btn, '', false);
        removeAttrIfSet(btn, 'aria-label');
        removeAttrIfSet(btn, 'data-chessmate-vision-chip');
        removeAttrIfSet(btn, 'data-chessmate-vision-outcome');
        removeAttrIfSet(btn, 'data-chessmate-vision-active');
      }
      return;
    }
    const phase = normalizeVisionPhase(visionPhase);
    const badgeTxt = t(phase === 'plan' ? 'vision.planBadge' : 'vision.badge', {}, activeLang);
    const ariaTxt = t(phase === 'plan' ? 'vision.planAria' : 'vision.aria', {}, activeLang);
    setAttrIfChanged(els.vision, 'data-chessmate-vision-phase', phase);
    setAttrIfChanged(els.vision, 'aria-label', ariaTxt);
    setTextIfChanged(els.visionBadge, badgeTxt);
    syncTitle(els.visionBadge, ariaTxt, true);
    for (let i = 0; i < els.visionChipBtns.length; i++) {
      const btn = els.visionChipBtns[i];
      const br = visionBranches[i];
      if (!br) {
        setStyleIfChanged(btn, 'display', 'none');
        setTextIfChanged(btn, '');
        syncTitle(btn, '', false);
        removeAttrIfSet(btn, 'aria-label');
        removeAttrIfSet(btn, 'data-chessmate-vision-chip');
        removeAttrIfSet(btn, 'data-chessmate-vision-outcome');
        removeAttrIfSet(btn, 'data-chessmate-vision-active');
        continue;
      }
      const tierLabel = t(`vision.tier.${br.outcomeTier}`, {}, activeLang);
      const tip = br.lineText ? `${br.chipLabel} · ${tierLabel} — ${br.lineText}` : `${br.chipLabel} · ${tierLabel}`;
      setStyleIfChanged(btn, 'display', 'inline-block');
      setTextIfChanged(btn, br.chipLabel);
      setAttrIfChanged(btn, 'data-chessmate-vision-chip', String(br.branch));
      setAttrIfChanged(btn, 'data-chessmate-vision-outcome', br.outcomeTier);
      setAttrIfChanged(btn, 'aria-label', tip);
      syncTitle(btn, tip, true);
      setStyleIfChanged(btn, 'background', br.chipBg || 'rgba(6,182,212,0.16)');
      setStyleIfChanged(btn, 'color', br.chipText || '#bae6fd');
    }
    applyVisionHoverVisuals();
    setStyleIfChanged(els.vision, 'display', 'flex');
  }

  function setVisionBranches(branches, opts = {}) {
    const allow = isMastermindCoaching();
    const next = allow ? normalizeVisionBranches(branches) : [];
    const nextPhase = next.length ? resolveVisionPhase(branches, opts?.phase) : 'vision';
    const nextSig = visionBranchesSig(next, nextPhase);
    const curSig = visionBranchesSig(visionBranches, visionPhase);
    const prevShow = isVisionShown();
    const showSug = isHintAllowed() && hasSuggestion;
    const expectedDisp = showSug ? (useFlex() ? 'flex' : 'block') : idleDisplay();
    const expectedVisionDisp = prevShow ? 'flex' : 'none';
    const curVisionOk = prevShow
      ? (!!els?.vision && els.vision.style.display === expectedVisionDisp)
      : (!els?.vision || els.vision.style.display === 'none');
    const curPhaseAttr = els?.vision?.getAttribute?.('data-chessmate-vision-phase') ?? '';
    const phaseDomOk = !prevShow || curPhaseAttr === nextPhase;
    if (nextSig === curSig && curVisionOk && phaseDomOk && ((!next.length || !allow) ? (!root || root.style.display === expectedDisp) : (root && root.style.display !== 'none'))) {
      return;
    }
    hoveredVisionBranch = null;
    visionBranches = next;
    visionPhase = nextPhase;
    const willShow = isVisionShown();
    if (willShow && !root) build();
    if (!root) return;
    if (willShow) show();
    applyVision();
    applyCollapsed();
    if (!willShow && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  const RECAP_BADGES = {
    blunder: { label: 'BLUNDER', bg: 'rgba(239,68,68,0.22)', color: '#fca5a5', border: 'rgba(239,68,68,0.45)' },
    missed: { label: 'MISSED', bg: 'rgba(245,158,11,0.22)', color: '#fde68a', border: 'rgba(245,158,11,0.45)' },
    best: { label: 'BEST', bg: 'rgba(34,197,94,0.22)', color: '#86efac', border: 'rgba(34,197,94,0.45)' },
  };
  const normalizeRecap = (recap) => {
    if (!recap || typeof recap !== 'object') return null;
    if (recap.loading) {
      const progressText = typeof recap.progressText === 'string' && recap.progressText.trim()
        ? recap.progressText.trim()
        : 'Analyzing game…';
      const title = typeof recap.title === 'string' && recap.title.trim() ? recap.title.trim() : 'POST-GAME FEEDBACK';
      return {
        loading: true,
        title,
        progressText,
        accuracy: null,
        estimatedRating: null,
        moveCount: 0,
        blunders: 0,
        mistakes: 0,
        moments: [],
      };
    }
    const accuracy = Number.isFinite(recap.accuracy) ? Math.max(0, Math.min(100, Math.round(recap.accuracy * 10) / 10)) : null;
    const estimatedRating = Number.isFinite(recap.estimatedRating) ? Math.round(recap.estimatedRating) : null;
    const moveCount = Number.isFinite(recap.moveCount) ? Math.max(0, Math.floor(recap.moveCount)) : 0;
    const blunders = Number.isFinite(recap.blunders) ? Math.max(0, Math.floor(recap.blunders)) : 0;
    const mistakes = Number.isFinite(recap.mistakes) ? Math.max(0, Math.floor(recap.mistakes)) : 0;
    const moments = Array.isArray(recap.moments)
      ? recap.moments
          .filter((m) => m && typeof m === 'object' && typeof m.summary === 'string' && m.summary.trim())
          .slice(0, 3)
          .map((m) => {
            const fenBefore = typeof m.fenBefore === 'string' && m.fenBefore.trim() ? m.fenBefore.trim() : null;
            return {
              kind: m.kind === 'blunder' || m.kind === 'missed' || m.kind === 'best' ? m.kind : 'best',
              title: typeof m.title === 'string' ? m.title.trim() : '',
              moveLabel: typeof m.moveLabel === 'string' ? m.moveLabel.trim() : '',
              summary: String(m.summary).trim(),
              ...(fenBefore ? { fenBefore } : {}),
            };
          })
      : [];
    const title = typeof recap.title === 'string' && recap.title.trim() ? recap.title.trim() : undefined;
    const takeaway = typeof recap.takeaway === 'string' && recap.takeaway.trim() ? recap.takeaway.trim() : undefined;
    const takeawaySource = typeof recap.takeawaySource === 'string' && recap.takeawaySource.trim() ? recap.takeawaySource.trim() : undefined;
    if (accuracy == null && !moments.length && !takeaway) return null;
    return {
      ...(title ? { title } : {}),
      accuracy,
      estimatedRating,
      moveCount,
      blunders,
      mistakes,
      ...(takeaway ? { takeaway } : {}),
      ...(takeawaySource ? { takeawaySource } : {}),
      moments,
    };
  };
  const recapSig = (r) => (
    r
      ? `${r.loading ? 1 : 0}|${r.progressText || ''}|${r.title || ''}|${r.takeaway || ''}|${r.takeawaySource || ''}|${r.accuracy ?? ''}|${r.estimatedRating ?? ''}|${r.moveCount}|${r.blunders}|${r.mistakes}|${r.moments.map((m) => `${m.kind}:${m.title}:${m.moveLabel}:${m.summary}:${m.fenBefore || ''}`).join(';')}`
      : ''
  );

  function clearRecapCopyTimers() {
    if (!els?.recapRows) return;
    for (const r of els.recapRows) {
      if (r.copyTimer != null) { try { clearTimer(r.copyTimer); } catch { /* ignore */ } r.copyTimer = null; }
      r.copied = false;
    }
  }

  function applyRecap() {
    if (!els) return;
    const has = !isDisabledCoaching() && !!recapSpec;
    if (!els.recap) {
      if (!has) { applyLayout(); return; }
      els.recap = doc.createElement('div');
      els.recap.setAttribute('data-chessmate-recap', '');
      els.recap.setAttribute('role', 'region');
      els.recap.setAttribute('aria-label', 'Post-game recap');
      Object.assign(els.recap.style, {
        display: 'none', flexDirection: 'column', gap: '5px',
        margin: '6px 0 2px', padding: '7px 8px', borderRadius: '6px',
        background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(129,182,76,0.45)',
        borderLeft: '3px solid #81b64c', color: '#f4f4f4', fontSize: '11px', lineHeight: '1.35',
        order: '1',
      });
      els.recapHead = doc.createElement('div');
      Object.assign(els.recapHead.style, {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px',
      });
      els.recapTitle = doc.createElement('span');
      Object.assign(els.recapTitle.style, {
        fontSize: '10px', fontWeight: '800', letterSpacing: '0.04em', textTransform: 'uppercase',
        color: '#a9df75', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        pointerEvents: 'auto', cursor: 'default',
      });
      els.recapTitle.textContent = 'POST-GAME RECAP';
      els.recapMeta = doc.createElement('div');
      Object.assign(els.recapMeta.style, { display: 'flex', alignItems: 'center', gap: '5px', minWidth: '0' });
      els.recapStats = doc.createElement('span');
      els.recapStats.setAttribute('data-chessmate-recap-stats', '');
      Object.assign(els.recapStats.style, {
        display: 'none', fontSize: '10px', fontWeight: '700', padding: '1px 5px', borderRadius: '999px',
        background: 'rgba(129,182,76,0.20)', color: '#dcfce7', border: '1px solid rgba(129,182,76,0.45)',
        whiteSpace: 'nowrap', pointerEvents: 'auto', cursor: 'default',
      });
      els.recapDismiss = doc.createElement('button');
      els.recapDismiss.setAttribute('type', 'button');
      els.recapDismiss.setAttribute('data-chessmate-recap-dismiss', '');
      els.recapDismiss.setAttribute('aria-label', 'Dismiss post-game recap');
      els.recapDismiss.setAttribute('title', 'Dismiss');
      Object.assign(els.recapDismiss.style, {
        pointerEvents: 'auto', cursor: 'pointer', width: '18px', height: '18px', padding: '0',
        lineHeight: '16px', textAlign: 'center', borderRadius: '4px', flexShrink: '0',
        background: 'rgba(255,255,255,0.10)', color: '#f4f4f4', border: '1px solid rgba(255,255,255,0.18)',
        fontSize: '13px', fontWeight: '700', userSelect: 'none',
      });
      els.recapDismiss.textContent = '×';
      const dismissHandler = (e) => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        setRecap(null);
        try { onRecapDismiss(); } catch { /* ignore */ }
      };
      els.recapDismiss.addEventListener('click', dismissHandler);
      els.recapMeta.append(els.recapStats, els.recapDismiss);
      els.recapHead.append(els.recapTitle, els.recapMeta);

      els.recapTakeaway = doc.createElement('div');
      els.recapTakeaway.setAttribute('data-chessmate-recap-takeaway', '');
      Object.assign(els.recapTakeaway.style, {
        display: 'none', fontSize: '11px', lineHeight: '1.35', color: '#e5e7eb',
        padding: '4px 6px', borderRadius: '4px', background: 'rgba(129,182,76,0.12)',
        wordBreak: 'break-word', pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });

      els.recapList = doc.createElement('div');
      Object.assign(els.recapList.style, { display: 'flex', flexDirection: 'column', gap: '4px' });
      els.recapRows = [];
      for (let i = 0; i < 3; i++) {
        const wrap = doc.createElement('div');
        wrap.setAttribute('data-chessmate-recap-row', String(i));
        Object.assign(wrap.style, { display: 'none', flexDirection: 'column', gap: '3px', fontSize: '11px', lineHeight: '1.3' });
        const topLine = doc.createElement('div');
        Object.assign(topLine.style, { display: 'flex', alignItems: 'baseline', gap: '5px' });
        const badge = doc.createElement('span');
        Object.assign(badge.style, {
          fontSize: '9px', fontWeight: '800', letterSpacing: '0.03em', textTransform: 'uppercase',
          padding: '1px 4px', borderRadius: '3px', flexShrink: '0',
          pointerEvents: 'auto', cursor: 'default',
        });
        const text = doc.createElement('span');
        Object.assign(text.style, {
          minWidth: '0', color: '#f4f4f4', wordBreak: 'break-word',
          pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
        });
        topLine.append(badge, text);

        const actions = doc.createElement('div');
        actions.setAttribute('data-chessmate-recap-actions', '');
        Object.assign(actions.style, {
          display: 'none', alignItems: 'center', gap: '6px', flexWrap: 'wrap',
        });
        const reviewLink = doc.createElement('a');
        reviewLink.setAttribute('data-chessmate-recap-review', '');
        reviewLink.setAttribute('target', '_blank');
        reviewLink.setAttribute('rel', 'noopener noreferrer');
        Object.assign(reviewLink.style, {
          pointerEvents: 'auto', cursor: 'pointer', fontSize: '10px', fontWeight: '600',
          color: '#a9df75', textDecoration: 'none', padding: '1px 6px', borderRadius: '4px',
          border: '1px solid rgba(129,182,76,0.45)', background: 'rgba(129,182,76,0.12)',
          lineHeight: '1.3', userSelect: 'none', whiteSpace: 'nowrap',
        });
        reviewLink.addEventListener('click', (e) => { e?.stopPropagation?.(); });

        const copyBtn = doc.createElement('button');
        copyBtn.setAttribute('type', 'button');
        copyBtn.setAttribute('data-chessmate-recap-copy', '');
        Object.assign(copyBtn.style, {
          pointerEvents: 'auto', cursor: 'pointer', fontSize: '10px', fontWeight: '600',
          color: '#e5e7eb', padding: '1px 6px', borderRadius: '4px',
          border: '1px solid rgba(255,255,255,0.20)', background: 'rgba(255,255,255,0.08)',
          lineHeight: '1.3', userSelect: 'none', whiteSpace: 'nowrap',
        });
        const rowState = { wrap, topLine, badge, text, actions, reviewLink, copyBtn, copied: false, copyTimer: null };
        copyBtn.addEventListener('click', (e) => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          const curMoment = recapSpec?.moments?.[i];
          const fen = curMoment?.fenBefore;
          if (!fen) return;
          Promise.resolve(copyTextSafe(fen)).then((ok) => {
            if (!ok || !root || !els) return;
            if (recapSpec?.moments?.[i]?.fenBefore !== fen) return;
            rowState.copied = true;
            if (rowState.copyTimer != null) { try { clearTimer(rowState.copyTimer); } catch { /* ignore */ } }
            const copiedLabel = t('recap.copied', {}, activeLang);
            setTextIfChanged(rowState.copyBtn, copiedLabel);
            syncTitle(rowState.copyBtn, copiedLabel, true);
            setAttrIfChanged(rowState.copyBtn, 'data-chessmate-copied', 'true');
            setStyleIfChanged(rowState.copyBtn, 'color', '#a9df75');
            setStyleIfChanged(rowState.copyBtn, 'borderColor', 'rgba(129,182,76,0.55)');
            rowState.copyTimer = setTimer(() => {
              rowState.copyTimer = null;
              rowState.copied = false;
              if (!root || !els) return;
              const visible = !isDisabledCoaching() && !collapsed && !!recapSpec && !recapSpec.loading && !!chessComAnalysisUrl(recapSpec.moments?.[i]?.fenBefore);
              if (visible) {
                setTextIfChanged(rowState.copyBtn, t('recap.copyFen', {}, activeLang));
                syncTitle(rowState.copyBtn, t('recap.copyFenTitle', {}, activeLang), true);
              } else {
                setTextIfChanged(rowState.copyBtn, '');
                syncTitle(rowState.copyBtn, '', false);
              }
              removeAttrIfSet(rowState.copyBtn, 'data-chessmate-copied');
              setStyleIfChanged(rowState.copyBtn, 'color', '#e5e7eb');
              setStyleIfChanged(rowState.copyBtn, 'borderColor', 'rgba(255,255,255,0.20)');
            }, 1500);
          }).catch(() => {});
        });

        actions.append(copyBtn, reviewLink);
        wrap.append(topLine, actions);
        els.recapList.appendChild(wrap);
        els.recapRows.push(rowState);
      }
      els.recapEmpty = doc.createElement('div');
      Object.assign(els.recapEmpty.style, {
        display: 'none', fontSize: '11px', color: 'rgba(244,244,244,0.75)',
        pointerEvents: 'auto', cursor: 'default', userSelect: 'text',
      });
      els.recapList.appendChild(els.recapEmpty);
      els.recap.append(els.recapHead, els.recapTakeaway, els.recapList);
      root.appendChild(els.recap);
    }
    applyLayout();
    const clearRowActions = (r) => {
      setStyleIfChanged(r.actions, 'display', 'none');
      setTextIfChanged(r.reviewLink, '');
      removeAttrIfSet(r.reviewLink, 'href');
      removeAttrIfSet(r.reviewLink, 'aria-label');
      syncTitle(r.reviewLink, '', false);
      setTextIfChanged(r.copyBtn, '');
      removeAttrIfSet(r.copyBtn, 'aria-label');
      removeAttrIfSet(r.copyBtn, 'data-chessmate-copied');
      syncTitle(r.copyBtn, '', false);
      setStyleIfChanged(r.copyBtn, 'color', '#e5e7eb');
      setStyleIfChanged(r.copyBtn, 'borderColor', 'rgba(255,255,255,0.20)');
    };
    if (!has) {
      clearRecapCopyTimers();
      setStyleIfChanged(els.recap, 'display', 'none');
      setAttrIfChanged(els.recap, 'data-chessmate-recap-loading', '');
      setTextIfChanged(els.recapTitle, t('recap.title', {}, activeLang));
      syncTitle(els.recapTitle, '', false);
      syncTitle(els.recapDismiss, '', false);
      setTextIfChanged(els.recapStats, '');
      setStyleIfChanged(els.recapStats, 'display', 'none');
      syncTitle(els.recapStats, '', false);
      setTextIfChanged(els.recapTakeaway, '');
      setStyleIfChanged(els.recapTakeaway, 'display', 'none');
      syncTitle(els.recapTakeaway, '', false);
      setStyleIfChanged(els.recapEmpty, 'display', 'none');
      setTextIfChanged(els.recapEmpty, '');
      syncTitle(els.recapEmpty, '', false);
      for (const r of els.recapRows) {
        setStyleIfChanged(r.wrap, 'display', 'none');
        setTextIfChanged(r.badge, '');
        setTextIfChanged(r.text, '');
        syncTitle(r.badge, '', false);
        syncTitle(r.text, '', false);
        clearRowActions(r);
        setAttrIfChanged(r.wrap, 'data-chessmate-recap-kind', '');
      }
      return;
    }
    const visible = !collapsed;
    setAttrIfChanged(els.recap, 'aria-label', t('recap.aria', {}, activeLang));
    if (els.recapDismiss) {
      setAttrIfChanged(els.recapDismiss, 'aria-label', t('recap.dismissAria', {}, activeLang));
      syncTitle(els.recapDismiss, t('recap.dismissTitle', {}, activeLang), visible);
    }
    const defaultRecapTitle = recapSpec.loading ? t('recap.feedbackTitle', {}, activeLang) : t('recap.title', {}, activeLang);
    const resolvedTitle = (recapSpec.loading && (recapSpec.title === 'POST-GAME FEEDBACK' || recapSpec.title === '경기 피드백'))
      ? t('recap.feedbackTitle', {}, activeLang)
      : (recapSpec.title || defaultRecapTitle);
    setTextIfChanged(els.recapTitle, resolvedTitle);
    syncTitle(els.recapTitle, resolvedTitle, visible);
    if (recapSpec.loading) {
      clearRecapCopyTimers();
      setAttrIfChanged(els.recap, 'data-chessmate-recap-loading', 'true');
      setTextIfChanged(els.recapStats, '');
      setStyleIfChanged(els.recapStats, 'display', 'none');
      syncTitle(els.recapStats, '', false);
      setTextIfChanged(els.recapTakeaway, '');
      setStyleIfChanged(els.recapTakeaway, 'display', 'none');
      syncTitle(els.recapTakeaway, '', false);
      for (const r of els.recapRows) {
        setStyleIfChanged(r.wrap, 'display', 'none');
        setTextIfChanged(r.badge, '');
        setTextIfChanged(r.text, '');
        syncTitle(r.badge, '', false);
        syncTitle(r.text, '', false);
        clearRowActions(r);
        setAttrIfChanged(r.wrap, 'data-chessmate-recap-kind', '');
      }
      const progTxt = (!recapSpec.progressText || recapSpec.progressText === 'Analyzing game…')
        ? t('recap.analyzing', {}, activeLang)
        : recapSpec.progressText;
      setTextIfChanged(els.recapEmpty, progTxt);
      setStyleIfChanged(els.recapEmpty, 'display', 'block');
      syncTitle(els.recapEmpty, progTxt, visible);
      setStyleIfChanged(els.recap, 'display', visible ? 'flex' : 'none');
      return;
    }
    setAttrIfChanged(els.recap, 'data-chessmate-recap-loading', '');
    const accTxt = recapSpec.accuracy != null ? `${Math.round(recapSpec.accuracy)}%` : '';
    const ratTxt = recapSpec.estimatedRating != null ? `~${recapSpec.estimatedRating}` : '';
    const statsTxt = [accTxt, ratTxt].filter(Boolean).join(' · ');
    setTextIfChanged(els.recapStats, statsTxt);
    setStyleIfChanged(els.recapStats, 'display', statsTxt ? 'inline-block' : 'none');
    syncTitle(els.recapStats, statsTxt, visible && !!statsTxt);
    if (recapSpec.takeaway) {
      setTextIfChanged(els.recapTakeaway, recapSpec.takeaway);
      setStyleIfChanged(els.recapTakeaway, 'display', 'block');
      syncTitle(els.recapTakeaway, recapSpec.takeaway, visible);
    } else {
      setTextIfChanged(els.recapTakeaway, '');
      setStyleIfChanged(els.recapTakeaway, 'display', 'none');
      syncTitle(els.recapTakeaway, '', false);
    }
    for (let i = 0; i < els.recapRows.length; i++) {
      const r = els.recapRows[i];
      const m = recapSpec.moments[i];
      if (!m) {
        setStyleIfChanged(r.wrap, 'display', 'none');
        setTextIfChanged(r.badge, '');
        setTextIfChanged(r.text, '');
        syncTitle(r.badge, '', false);
        syncTitle(r.text, '', false);
        clearRowActions(r);
        setAttrIfChanged(r.wrap, 'data-chessmate-recap-kind', '');
        continue;
      }
      const st = RECAP_BADGES[m.kind] || RECAP_BADGES.best;
      const badgeLabel = t(`recap.badge.${m.kind === 'blunder' || m.kind === 'missed' ? m.kind : 'best'}`, {}, activeLang);
      setTextIfChanged(r.badge, badgeLabel);
      setStyleIfChanged(r.badge, 'background', st.bg);
      setStyleIfChanged(r.badge, 'color', st.color);
      setStyleIfChanged(r.badge, 'border', `1px solid ${st.border}`);
      syncTitle(r.badge, m.title || badgeLabel, visible);
      setTextIfChanged(r.text, m.summary);
      syncTitle(r.text, m.summary, visible);
      const reviewUrl = chessComAnalysisUrl(m.fenBefore);
      if (reviewUrl) {
        const revLabel = t('recap.review', {}, activeLang);
        const revTitle = t('recap.reviewTitle', {}, activeLang);
        const copyLabel = t(r.copied ? 'recap.copied' : 'recap.copyFen', {}, activeLang);
        const copyTitle = t(r.copied ? 'recap.copied' : 'recap.copyFenTitle', {}, activeLang);
        setStyleIfChanged(r.actions, 'display', 'flex');
        setTextIfChanged(r.reviewLink, revLabel);
        setAttrIfChanged(r.reviewLink, 'href', reviewUrl);
        setAttrIfChanged(r.reviewLink, 'aria-label', `${revLabel}: ${m.moveLabel || m.summary}`);
        syncTitle(r.reviewLink, revTitle, visible);
        setTextIfChanged(r.copyBtn, copyLabel);
        setAttrIfChanged(r.copyBtn, 'aria-label', t('recap.copyFenTitle', {}, activeLang));
        syncTitle(r.copyBtn, copyTitle, visible);
        if (r.copied) {
          setAttrIfChanged(r.copyBtn, 'data-chessmate-copied', 'true');
          setStyleIfChanged(r.copyBtn, 'color', '#a9df75');
          setStyleIfChanged(r.copyBtn, 'borderColor', 'rgba(129,182,76,0.55)');
        } else {
          removeAttrIfSet(r.copyBtn, 'data-chessmate-copied');
          setStyleIfChanged(r.copyBtn, 'color', '#e5e7eb');
          setStyleIfChanged(r.copyBtn, 'borderColor', 'rgba(255,255,255,0.20)');
        }
      } else {
        clearRowActions(r);
      }
      setStyleIfChanged(r.wrap, 'display', 'flex');
      setAttrIfChanged(r.wrap, 'data-chessmate-recap-kind', m.kind);
    }
    if (recapSpec.moments.length === 0 && !recapSpec.takeaway) {
      const cleanTxt = t('recap.cleanEmpty', {}, activeLang);
      setTextIfChanged(els.recapEmpty, cleanTxt);
      setStyleIfChanged(els.recapEmpty, 'display', 'block');
      syncTitle(els.recapEmpty, cleanTxt, visible);
    } else {
      setStyleIfChanged(els.recapEmpty, 'display', 'none');
      setTextIfChanged(els.recapEmpty, '');
      syncTitle(els.recapEmpty, '', false);
    }
    setStyleIfChanged(els.recap, 'display', visible ? 'flex' : 'none');
  }

  function setRecap(recap) {
    const next = normalizeRecap(recap);
    const nextSig = recapSig(next);
    const curSig = recapSig(recapSpec);
    const showSug = isHintAllowed() && hasSuggestion;
    const expectedDisp = showSug ? (useFlex() ? 'flex' : 'block') : idleDisplay();
    if (nextSig === curSig && ((!next || isDisabledCoaching()) ? (!root || root.style.display === expectedDisp) : (root && root.style.display !== 'none'))) return;
    clearRecapCopyTimers();
    recapSpec = next;
    if (recapSpec && !isDisabledCoaching() && !root) build();
    if (!root) return;
    if (recapSpec && !isDisabledCoaching()) show();
    applyRecap();
    applyCollapsed();
    if ((!recapSpec || isDisabledCoaching()) && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  function setCollapsed(v) {
    collapsed = !!v;
    if (els) {
      applyCollapsed();
      applyOppIntent();
      applyMate();
      applyTactic();
      applyPlanned();
      applyVision();
      applyRecap();
      if (root.style.display !== 'none') place();
    }
  }

  function setOpeningVisible(visible) {
    const next = !!visible;
    if (next === openingVisible) return;
    openingVisible = next;
    if (!root || !els) return;
    applyCollapsed();
    if (root.style.display !== 'none') place();
  }

  function setControlsFolded(folded) {
    const next = !!folded;
    if (next === controlsFolded) return;
    controlsFolded = next;
    if (!root || !els) return;
    applyCollapsed();
    if (root.style.display !== 'none') place();
  }

  function setPointHintButton(visibleOrOpts, maybeLoading) {
    const opts = (visibleOrOpts && typeof visibleOrOpts === 'object')
      ? visibleOrOpts
      : { visible: visibleOrOpts, loading: maybeLoading };
    const nextVisible = opts.visible === undefined ? pointHintVisible : !!opts.visible;
    const nextLoading = nextVisible
      ? (opts.loading === undefined ? pointHintLoading : !!opts.loading)
      : false;
    const targetShown = activeCoachingMode === 'point' && nextVisible && !collapsed;
    const showSug = isHintAllowed() && hasSuggestion;
    const expectedDisp = showSug
      ? (useFlex() ? 'flex' : 'block')
      : (targetShown ? (useFlex() ? 'flex' : 'block') : (useFlex() ? 'flex' : (barVisible ? 'block' : 'none')));
    if (
      nextVisible === pointHintVisible
      && nextLoading === pointHintLoading
      && (!targetShown ? (!root || root.style.display === expectedDisp) : (root && root.style.display !== 'none'))
    ) {
      return;
    }
    pointHintVisible = nextVisible;
    pointHintLoading = nextLoading;
    if (targetShown && !root) build();
    if (!root) return;
    if (targetShown) show();
    applyPointHint();
    applyLayout();
    applyCollapsed();
    if (!targetShown && !showSug) setStyleIfChanged(root, 'display', idleDisplay());
    else setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    if (root.style.display !== 'none') place();
  }

  function setCoachingMode(mode) {
    const next = normalizeCoachingMode(mode);
    const prevShown = coachingControlShown;
    if (next !== DEFAULT_COACHING_MODE) coachingControlShown = true;
    if (next === activeCoachingMode && prevShown === coachingControlShown && root) return next;
    if (next !== activeCoachingMode) {
      hasSuggestion = false;
      bodyHidden = false;
      isThinking = false;
      lastSource = null;
      lastReason = null;
      threatList = [];
      plannedList = [];
      mateSeq = null;
      tacticSeq = null;
      visionBranches = [];
      visionPhase = 'vision';
      hoveredVisionBranch = null;
      pointHintVisible = false;
      pointHintLoading = false;
    }
    if (next === 'disabled' || next === 'post_game') {
      oppIntentSpec = null;
    }
    if (next !== 'mastermind') {
      visionBranches = [];
      visionPhase = 'vision';
      hoveredVisionBranch = null;
    }
    if (next !== 'point' && bannerSpec?.variant === 'ok') bannerSpec = null;
    if (next !== 'full' && next !== 'mastermind' && (bannerSpec?.variant === 'alt_good' || bannerSpec?.variant === 'alt_inaccuracy')) bannerSpec = null;
    applyCoachingMode(next);
    if (!root) return next;
    applyWarning();
    applyBanner();
    applyOppIntent();
    applyThreat();
    applyMate();
    applyTactic();
    applyPlanned();
    applyVision();
    applyRecap();
    applyPointHint();
    applyLayout();
    applyCollapsed();
    const showSug = isHintAllowed() && hasSuggestion;
    setStyleIfChanged(root, 'display', showSug || useFlex() || isPointHintShown() || isVisionShown() || isOppIntentShown() ? (useFlex() ? 'flex' : 'block') : idleDisplay());
    if (root.style.display !== 'none') place();
    return next;
  }

  function setFeedbackMode(enabled) {
    return setCoachingMode(enabled ? 'post_game' : 'full');
  }

  function applyLang() {
    if (!els) return;
    const l = activeLang;
    const ko = l === 'ko';
    setTextIfChanged(els.title, t('panel.title', {}, l));
    if (els.langBtn) {
      setAttrIfChanged(els.langBtn, 'aria-label', t('panel.langAria', {}, l));
      setAttrIfChanged(els.langBtn, 'title', t('panel.langTitle', {}, l));
      setAttrIfChanged(els.langBtn, 'data-chessmate-lang', l);
      if (els.langEnSpan) {
        setStyleIfChanged(els.langEnSpan, 'color', ko ? '#f4f4f4' : '#a9df75');
        setStyleIfChanged(els.langEnSpan, 'opacity', ko ? '0.55' : '1');
      }
      if (els.langKoSpan) {
        setStyleIfChanged(els.langKoSpan, 'color', ko ? '#a9df75' : '#f4f4f4');
        setStyleIfChanged(els.langKoSpan, 'opacity', ko ? '1' : '0.55');
      }
    }
    setTextIfChanged(els.whyLabel, t('panel.why', {}, l));

    if (els.coachingRow && els.coachingSelect) {
      if (els.coachingLabel) setTextIfChanged(els.coachingLabel, t('panel.coachingLabel', {}, l));
      setAttrIfChanged(els.coachingSelect, 'aria-label', t('controls.coachingAria', {}, l));
      const dynCoaching = typeof getCoachingModes === 'function' ? getCoachingModes(l) : null;
      for (const item of coachingOpts) {
        const cm = item.orig;
        const d = dynCoaching?.find((x) => x.id === cm.id);
        const lbl = d?.label ?? t(`coaching.${cm.id}.label`, {}, l);
        const ttl = d?.title ?? t(`coaching.${cm.id}.title`, {}, l);
        setTextIfChanged(item.opt, lbl && lbl !== `coaching.${cm.id}.label` ? lbl : cm.label);
        if (ttl && ttl !== `coaching.${cm.id}.title`) setAttrIfChanged(item.opt, 'title', ttl);
      }
    }

    if (els.modeLabel) setTextIfChanged(els.modeLabel, t('panel.modeLabel', {}, l));
    if (els.modes && els.modeBtns) {
      const dynModes = typeof getModes === 'function' ? getModes(l) : null;
      for (const m of modes) {
        const b = els.modeBtns[m.id];
        if (!b) continue;
        const d = dynModes?.find((x) => x.id === m.id);
        const lbl = d?.label ?? (ko ? t(`mode.${m.id}.label`, {}, l) : m.label);
        const ttl = d?.title ?? (ko ? t(`mode.${m.id}.title`, {}, l) : m.title);
        const resolvedLbl = lbl && lbl !== `mode.${m.id}.label` ? lbl : m.label;
        const resolvedTtl = ttl && ttl !== `mode.${m.id}.title` ? ttl : (m.title || resolvedLbl);
        setTextIfChanged(b, resolvedLbl);
        if (resolvedTtl) setAttrIfChanged(b, 'title', resolvedTtl);
      }
    }

    if (els.openingRow && els.openingSelect) {
      setTextIfChanged(els.openingLabel, t('controls.openingLabel', {}, l));
      setAttrIfChanged(els.openingSelect, 'aria-label', t('controls.openingAria', {}, l));
      const dynOpenings = typeof getOpenings === 'function' ? getOpenings(l) : null;
      for (const item of openingGroups) {
        const grpLbl = item.side === 'w'
          ? t('controls.openingGroupWhite', {}, l)
          : (item.side === 'b' ? t('controls.openingGroupBlack', {}, l) : item.origGroup);
        setAttrIfChanged(item.grp, 'label', grpLbl);
      }
      for (const item of openingOpts) {
        const o = item.orig;
        const d = dynOpenings?.find((x) => x.id === o.id);
        const lbl = d?.label ?? (ko ? t(`opening.${o.id}.label`, {}, l) : o.label);
        const ttl = d?.title ?? (ko ? t(`opening.${o.id}.title`, {}, l) : o.title);
        setTextIfChanged(item.opt, lbl && lbl !== `opening.${o.id}.label` ? lbl : o.label);
        if (ttl && ttl !== `opening.${o.id}.title`) setAttrIfChanged(item.opt, 'title', ttl);
      }
    }

    if (els.hintRow && els.hintGroup && els.hintBtns) {
      setTextIfChanged(els.hintRowLabel, t('controls.hintLabel', {}, l));
      if (hintLevels.length) setAttrIfChanged(els.hintGroup, 'aria-label', t('controls.hintAria', {}, l));
      const dynHints = typeof getHintLevels === 'function' ? getHintLevels(l) : null;
      for (const h of hintLevels) {
        const b = els.hintBtns[h.id];
        if (!b) continue;
        const d = dynHints?.find((x) => x.id === h.id);
        const lbl = d?.label ?? (ko ? t(`hint.${h.id}.label`, {}, l) : h.label);
        const ttl = d?.title ?? (ko ? t(`hint.${h.id}.title`, {}, l) : h.title);
        const resolvedLbl = lbl && lbl !== `hint.${h.id}.label` ? lbl : h.label;
        const resolvedTtl = ttl && ttl !== `hint.${h.id}.title` ? ttl : (h.title || resolvedLbl);
        setTextIfChanged(b, resolvedLbl);
        if (resolvedTtl) setAttrIfChanged(b, 'title', resolvedTtl);
      }
    }

    if (hasSuggestion && isHintAllowed() && !bodyHidden) {
      if (isThinking) setTextIfChanged(els.text, t('panel.thinking', {}, l));
      else if (lastSource !== null) setHint(lastSource, lastReason);
    }

    applyBanner();
    applyOppIntent();
    applyThreat();
    applyMate();
    applyTactic();
    applyPlanned();
    applyVision();
    applyRecap();
    applyPointHint();
    applyCollapsed();
  }

  function setLang(l) {
    const next = normalizeLang(l);
    const changed = next !== activeLang;
    activeLang = next;
    if (!changed || !root || !els) return next;
    applyLang();
    if (root.style.display !== 'none') place();
    return next;
  }

  function setBarVisible(visible, status = '') {
    const v = !!visible;
    const s = status ? String(status) : '';
    if (v === barVisible && s === barStatus && (!v || root)) {
      if (v && root && root.style.display === 'none') { place(); setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block'); }
      return;
    }
    barVisible = v;
    barStatus = s;
    if (barVisible && !root) build();
    if (!root) return;
    if (barVisible || (isHintAllowed() && hasSuggestion) || sticky() || (isHintAllowed() && (plannedList.length || mateSeq)) || isTacticShown() || isPointHintShown() || isVisionShown() || isOppIntentShown()) {
      place();
      setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block');
    } else {
      setStyleIfChanged(root, 'display', 'none');
    }
    applyLayout();
    applyCollapsed();
  }

  function computeEstimatedHeight() {
    const isFull = isFullCoaching();
    const isHintMode = isHintAllowed();
    const isDisabled = isDisabledCoaching();
    const coachingH = coachingControlShown ? COACHING_ROW_HEIGHT : 0;
    const pointHintH = isPointHintShown() ? POINT_HINT_ROW_HEIGHT : 0;
    const showSecondary = isFull && !controlsFolded;
    const baseBarHeight = collapsed
      ? 42
      : !isFull
        ? (42 + coachingH + pointHintH)
        : (BAR_BASE_HEIGHT
            + coachingH
            + (modes.length ? MODE_LABEL_HEIGHT : 0)
            + (showSecondary && openings.length && openingVisible ? OPENING_ROW_HEIGHT : 0)
            + (showSecondary && hintLevels.length ? HINT_ROW_HEIGHT : 0));
    const sugHeight = isFull
      ? (EST_HEIGHT
          + coachingH
          + (modes.length ? MODE_LABEL_HEIGHT : 0)
          + (showSecondary && hintLevels.length ? HINT_ROW_HEIGHT : 0)
          - (openings.length && (!openingVisible || controlsFolded) ? OPENING_ROW_HEIGHT : 0))
      : (EST_HEIGHT - BAR_BASE_HEIGHT + 42 + coachingH + pointHintH);
    const actionRows = !isDisabled && recapSpec && !collapsed && !recapSpec.loading
      ? recapSpec.moments.filter((m) => !!chessComAnalysisUrl(m.fenBefore)).length
      : 0;
    const recapHeight = !isDisabled && recapSpec && !collapsed
      ? (recapSpec.loading
          ? RECAP_BASE_HEIGHT + RECAP_ROW_HEIGHT
          : RECAP_BASE_HEIGHT + Math.max(1, recapSpec.moments.length) * RECAP_ROW_HEIGHT + actionRows * RECAP_ACTION_HEIGHT + (recapSpec.takeaway ? 34 : 0))
      : 0;
    const bannerH = isBannerShown()
      ? ((bannerSpec?.text?.length || 0) > 85 ? 80 : ((bannerSpec?.text?.length || 0) > 52 ? 68 : BANNER_EST_HEIGHT))
      : 0;
    const oppIntentH = isOppIntentShown() ? OPP_INTENT_EST_HEIGHT : 0;
    const stickyExtra = isDisabled
      ? 0
      : ((warningText ? WARN_EST_HEIGHT : 0)
        + bannerH
        + oppIntentH
        + (isHintMode && threatList.length ? THREAT_EST_HEIGHT : 0)
        + (isHintMode && mateSeq && !collapsed ? MATE_EST_HEIGHT : 0)
        + (isTacticShown() && !collapsed ? TACTIC_EST_HEIGHT : 0)
        + (isHintMode && plannedList.length && !collapsed ? PLANNED_EST_HEIGHT : 0)
        + (isVisionShown() ? VISION_EST_HEIGHT : 0)
        + recapHeight);
    const showSuggestion = isHintMode && hasSuggestion;
    return (showSuggestion ? sugHeight : baseBarHeight) + stickyExtra;
  }

  function clampPosition(pos) {
    const norm = normalizePanelPos(pos);
    if (!norm) return null;
    const vw = win?.innerWidth || 1280, vh = win?.innerHeight || 800;
    const estHeight = computeEstimatedHeight();
    const actualH = Number.isFinite(root?.offsetHeight) && root.offsetHeight > 0 ? root.offsetHeight : estHeight;
    return clampPanelPos(norm, { vw, vh, width: PANEL_WIDTH, height: actualH });
  }

  function place() {
    if (customPos) {
      const p = clampPosition(customPos);
      if (p) {
        setStyleIfChanged(root, 'left', `${p.left}px`);
        setStyleIfChanged(root, 'top', `${p.top}px`);
        setStyleIfChanged(root, 'width', `${p.width}px`);
        setAttrIfChanged(root, 'data-chessmate-dragged', 'true');
        return;
      }
    }
    removeAttrIfSet(root, 'data-chessmate-dragged');
    const b = getBoard();
    const rect = b?.getBoundingClientRect ? b.getBoundingClientRect() : null;
    const vw = win?.innerWidth || 1280, vh = win?.innerHeight || 800;
    const estHeight = computeEstimatedHeight();
    const showSuggestion = isHintAllowed() && hasSuggestion;
    const avoidRects = !showSuggestion ? findAvoidRects(doc) : [];
    const p = avoidRects.length || !showSuggestion
      ? choosePanelPosition({ boardRect: rect, vw, vh, width: PANEL_WIDTH, estHeight, anchorTop: findMoveListBottom(doc), avoidRects })
      : panelPosition(rect, vw, vh, PANEL_WIDTH, findMoveListBottom(doc), estHeight);
    setStyleIfChanged(root, 'left', `${p.left}px`);
    setStyleIfChanged(root, 'top', `${p.top}px`);
    setStyleIfChanged(root, 'width', `${p.width}px`);
  }

  function show() { if (!root) build(); place(); setStyleIfChanged(root, 'display', useFlex() ? 'flex' : 'block'); }

  function setHint(source, reason) {
    lastSource = source;
    lastReason = reason;
    const { text, link } = reasonLine(source, reason, activeLang);
    const nextKey = `${text}|${link || ''}`;
    const bodyShown = !collapsed && isHintAllowed() && hasSuggestion && !bodyHidden;
    if (els._hintKey !== nextKey) {
      els._hintKey = nextKey;
      els.hint.textContent = '';
      els.hint.append(doc.createTextNode(text));
      if (link) { els.link.textContent = link; els.hint.append(els.link); }
    }
    syncTitle(els.hint, `${text}${link || ''}`, bodyShown);
    syncTitle(els.link, link || '', bodyShown && !!link);
  }
  const heading = (best, san, customHeading) => customHeading || san || moveLabel(best);

  const syncSuggestionTitles = () => {
    if (!els) return;
    const showSug = isHintAllowed() && hasSuggestion;
    const bodyShown = !collapsed && showSug && !bodyHidden;
    syncTitle(els.moveText, els.moveText?.textContent, showSug);
    syncTitle(els.bookBadge, els.bookBadge?.textContent, showSug && els.bookBadge?.style?.display !== 'none');
    syncTitle(els.whyLabel, els.whyLabel?.textContent, bodyShown);
    syncTitle(els.text, els.text?.textContent, bodyShown);
    syncTitle(els.note, els.note?.textContent, bodyShown);
    syncTitle(els.hint, els.hint?.textContent, bodyShown);
    syncTitle(els.link, els.link?.textContent, bodyShown && !!els.hint?.textContent && !!els.link?.textContent);
  };

  return {
    thinking(best, san, note) {
      hasSuggestion = true;
      bodyHidden = false;
      isThinking = true;
      lastSource = null;
      lastReason = null;
      mateSeq = null;
      tacticSeq = null;
      if (isHintAllowed()) show();
      else if (!root && barVisible) build();
      if (!root) return;
      applyMate();
      applyTactic();
      applyCollapsed();
      setTextIfChanged(els.moveText, heading(best, san));
      setStyleIfChanged(els.moveText, 'fontSize', '22px');
      setTextIfChanged(els.bookBadge, '');
      setStyleIfChanged(els.bookBadge, 'display', 'none');
      setTextIfChanged(els.text, t('panel.thinking', {}, activeLang));
      setTextIfChanged(els.note, note || '');
      els._hintKey = '';
      setTextIfChanged(els.hint, '');
      syncSuggestionTitles();
    },
    result(best, { text, source, reason, san, note, badge, heading: customHeading, hideBody = false, hideBadge = false } = {}) {
      hasSuggestion = true;
      bodyHidden = !!hideBody;
      isThinking = false;
      if (isHintAllowed()) show();
      else if (!root && barVisible) build();
      if (!root) return;
      applyCollapsed();
      setTextIfChanged(els.moveText, heading(best, san, customHeading));
      setStyleIfChanged(els.moveText, 'fontSize', customHeading ? '17px' : '22px');
      const badgeText = !hideBadge && badge ? String(badge) : '';
      setTextIfChanged(els.bookBadge, badgeText);
      setStyleIfChanged(els.bookBadge, 'display', badgeText ? 'inline-block' : 'none');
      setTextIfChanged(els.note, bodyHidden ? '' : (note || ''));
      setTextIfChanged(els.text, bodyHidden ? '' : (text || ''));
      if (bodyHidden) {
        lastSource = null;
        lastReason = null;
        els._hintKey = '';
        setTextIfChanged(els.hint, '');
      } else {
        setHint(source, reason);
      }
      syncSuggestionTitles();
    },
    setCoachingMode,
    getCoachingMode: () => activeCoachingMode,
    setMode(id) { applyMode(id); },
    setOpening(id) { applyOpening(id); },
    setOpeningVisible,
    isOpeningVisible: () => openingVisible,
    setControlsFolded,
    isControlsFolded: () => controlsFolded,
    setPointHintButton,
    setPointHintVisible: (visible, loading) => setPointHintButton({ visible, loading }),
    getPointHintState: () => ({ visible: pointHintVisible, loading: pointHintLoading, shown: isPointHintShown() }),
    setHintLevel(id) {
      const prev = activeHintLevel ?? getHintLevel();
      applyHintLevel(id);
      if (root && root.style.display !== 'none' && (tacticSeq || (visionBranches.length && visionPhase === 'plan')) && (activeHintLevel ?? getHintLevel()) !== prev) {
        applyCollapsed();
        place();
      }
    },
    getHintLevel: () => activeHintLevel ?? getHintLevel(),
    setFeedbackMode,
    getFeedbackMode: () => activeCoachingMode === 'post_game',
    setLang,
    getLang: () => activeLang,
    setBarVisible,
    setBanner,
    setOppIntent,
    setWarning,
    setThreats,
    setPlannedThreats,
    setMateSequence,
    setTacticSequence,
    setVisionBranches,
    setRecap,
    getWarning: () => warningText,
    getBanner: () => bannerSpec,
    getOppIntent: () => {
      const resolved = resolveOppIntentSpec();
      return resolved ? { ...resolved } : null;
    },
    getThreats: () => threatList.map((item) => ({ ...item })),
    getPlannedThreats: () => plannedList.map((item) => ({ ...item })),
    getMateSequence: () => (mateSeq ? { ...mateSeq, steps: mateSeq.steps.map((s) => ({ ...s })) } : null),
    getTacticSequence: () => (tacticSeq ? { ...tacticSeq, steps: tacticSeq.steps.map((s) => ({ ...s })) } : null),
    getVisionBranches: () => visionBranches.map((b) => ({
      ...b,
      userReply: b.userReply ? { ...b.userReply } : null,
      steps: b.steps.map((s) => ({ ...s })),
    })),
    getVisionPhase: () => visionPhase,
    getRecap: () => (recapSpec ? { ...recapSpec, moments: recapSpec.moments.map((m) => ({ ...m })) } : null),
    setCollapsed,
    isCollapsed: () => collapsed,
    setCustomPosition(pos) {
      const next = normalizePanelPos(pos);
      if (next?.left === customPos?.left && next?.top === customPos?.top) return customPos ? { ...customPos } : null;
      customPos = next;
      if (root) {
        if (root.style.display !== 'none') place();
        else if (!customPos) removeAttrIfSet(root, 'data-chessmate-dragged');
      }
      return customPos ? { ...customPos } : null;
    },
    getCustomPosition: () => (customPos ? { ...customPos } : null),
    resetPosition() {
      customPos = null;
      if (root) {
        if (root.style.display !== 'none') place();
        else removeAttrIfSet(root, 'data-chessmate-dragged');
      }
    },
    reposition() { if (root && root.style.display !== 'none') place(); },
    clear() {
      hasSuggestion = false;
      bodyHidden = false;
      isThinking = false;
      lastSource = null;
      lastReason = null;
      plannedList = [];
      mateSeq = null;
      tacticSeq = null;
      if (root) {
        applyPlanned();
        applyMate();
        applyTactic();
        if (els?.vision || isVisionShown()) applyVision();
        applyPointHint();
        applyLayout();
        setStyleIfChanged(root, 'display', idleDisplay());
        applyCollapsed();
        setTextIfChanged(els.moveText, '');
        setStyleIfChanged(els.moveText, 'fontSize', '22px');
        setTextIfChanged(els.bookBadge, '');
        setStyleIfChanged(els.bookBadge, 'display', 'none');
        els._hintKey = '';
        for (const k of ['text', 'note', 'hint']) setTextIfChanged(els[k], '');
        syncSuggestionTitles();
        if (root.style.display !== 'none') place();
      }
    },
    destroy() {
      dragging = false;
      stopDragListeners();
      clearRecapCopyTimers();
      oppIntentSpec = null;
      visionBranches = [];
      visionPhase = 'vision';
      hoveredVisionBranch = null;
      if (resizeTarget && resizeHandler && typeof resizeTarget.removeEventListener === 'function') {
        try { resizeTarget.removeEventListener('resize', resizeHandler); } catch { /* ignore */ }
      }
      resizeTarget = null;
      resizeHandler = null;
      if (root) { root.remove(); root = null; els = null; }
    },
  };
}

/**
 * Ask the background service worker for a rationale; local fallback if messaging fails.
 * `fallback` is rationale.js fallbackText / explainer.js explainMove. Never rejects.
 */
export async function requestRationale(input, { sendMessage, fallback = explainMove }) {
  const hasLang = input?.lang != null;
  const lang = normalizeLang(input?.lang);
  const msg = { type: 'chessmate:explain', input: {
    fen: input.fen, best: input.best, pv: input.pv, eval: input.eval, evalCp: input.evalCp, mate: input.mate,
    lines: input.lines, mode: input.mode, idea: input.idea,
    ...(input.suppressMate ? { suppressMate: true } : {}),
    ...(hasLang ? { lang } : {}) } };
  try {
    const r = await sendMessage(msg);
    if (r && typeof r.text === 'string' && r.text) {
      if (r.source === 'llm') return { text: r.text, source: 'llm' };
      const reason = typeof r.reason === 'string' ? r.reason.slice(0, 80) : undefined;
      if (r.source === 'engine') return { text: r.text, source: 'engine', ...(reason ? { reason } : {}) };
      return { text: r.text, source: 'fallback', reason };
    }
  } catch { /* fall through */ }
  return { text: fallback(input), source: 'fallback', reason: 'extension messaging failed' };
}

/**
 * Ask the background service worker for an optional hybrid post-game coaching takeaway.
 * Sends ONLY the compact Stockfish summary (never raw PGNs). Falls back cleanly, never rejects.
 */
export async function requestPostGameCoaching(recap, { sendMessage, fallback, lang } = {}) {
  const r = recap && typeof recap === 'object' ? recap : {};
  const hasLang = lang != null || r.lang != null;
  const resolvedLang = hasLang ? normalizeLang(lang ?? r.lang) : null;
  const compact = {
    accuracy: Number.isFinite(r.accuracy) ? r.accuracy : null,
    estimatedRating: Number.isFinite(r.estimatedRating) ? r.estimatedRating : null,
    moveCount: Number.isFinite(r.moveCount) ? r.moveCount : 0,
    blunders: Number.isFinite(r.blunders) ? r.blunders : 0,
    mistakes: Number.isFinite(r.mistakes) ? r.mistakes : 0,
    moments: Array.isArray(r.moments)
      ? r.moments.slice(0, 3).map((m) => ({
          kind: m?.kind,
          title: m?.title,
          moveLabel: m?.moveLabel,
          summary: m?.summary,
        }))
      : [],
    ...(resolvedLang ? { lang: resolvedLang } : {}),
  };
  const msg = { type: 'chessmate:explainPostGame', recap: compact, ...(resolvedLang ? { lang: resolvedLang } : {}) };
  try {
    const res = await sendMessage(msg);
    if (res && typeof res.text === 'string' && res.text) {
      if (res.source === 'llm') return { text: res.text, source: 'llm' };
      const reason = typeof res.reason === 'string' ? res.reason.slice(0, 80) : undefined;
      if (res.source === 'engine') return { text: res.text, source: 'engine', ...(reason ? { reason } : {}) };
      return { text: res.text, source: 'fallback', reason };
    }
  } catch { /* fall through */ }
  const fbText = typeof fallback === 'function' ? fallback(recap, resolvedLang ? { lang: resolvedLang } : undefined) : (r.takeaway || '');
  return { text: fbText, source: 'fallback', reason: 'extension messaging failed' };
}

/** Panel state driver with instant engine explanation and stale-result protection. */
export function createPanelFlow({ panel, explain, instantExplain = explainMove, shouldUseAi = () => Boolean(explain), getLang = () => panel?.getLang?.() ?? DEFAULT_LANG }) {
  let gen = 0;
  return {
    show(best, res, fen, {
      mode, idea, note, badge, source, text, san: givenSan,
      heading, hideBody = false, hideBadge = false, skipAi = false,
      formatText, cachedResult, explainOverride, onExplainStart, onResult,
      lang: explicitLang,
    } = {}) {
      const my = ++gen;
      const lang = normalizeLang(explicitLang ?? getLang?.());
      let san = givenSan || null;
      if (!san) {
        try { san = moveFacts(fen, best)?.san || null; } catch { /* heading falls back to coordinates */ }
      }
      const fmt = typeof formatText === 'function' ? formatText : (txt) => String(txt ?? '');
      if (hideBody) {
        panel.result(best, { text: '', source: source || 'engine', san, note: '', badge: '', heading, hideBody: true, hideBadge: true });
        return Promise.resolve({ text: '', source: source || 'engine' });
      }
      if (source === 'book') {
        const bookText = fmt(text || '');
        panel.result(best, { text: bookText, source: 'book', san, note, badge, heading, hideBadge });
        return Promise.resolve({ text: bookText, source: 'book' });
      }
      const input = { ...res, best, fen, mode, idea, lang };
      let instantText = '';
      try { instantText = instantExplain(input); } catch { instantText = explainMove(input); }
      if (cachedResult && typeof cachedResult.text === 'string' && cachedResult.text) {
        const shownCached = fmt(cachedResult.text);
        panel.result(best, {
          text: shownCached,
          source: cachedResult.source || 'engine',
          reason: cachedResult.reason,
          san, note, badge, heading, hideBadge,
        });
        return Promise.resolve({
          text: shownCached,
          source: cachedResult.source || 'engine',
          ...(cachedResult.reason ? { reason: cachedResult.reason } : {}),
        });
      }
      const shownInstant = fmt(instantText);
      panel.result(best, { text: shownInstant, source: 'engine', san, note, badge, heading, hideBadge });
      let wantAi = false;
      try { wantAi = !skipAi && Boolean(shouldUseAi()); } catch { wantAi = false; }
      const explainFn = explainOverride || explain;
      if (!wantAi || !explainFn) return Promise.resolve({ text: shownInstant, source: 'engine' });
      const p = Promise.resolve(explainFn(input));
      try { onExplainStart?.(p); } catch { /* ignore */ }
      return p.then((r) => {
        try {
          if (r && r.source === 'llm' && r.text) onResult?.({ text: r.text, source: 'llm' });
          else if (r && r.source === 'engine' && !r.reason) onResult?.({ text: instantText, source: 'engine' });
          else if (r) onResult?.({ text: instantText, source: 'fallback', reason: r.reason });
        } catch { /* ignore */ }
        if (my !== gen) return;
        if (r && r.source === 'llm' && r.text) {
          panel.result(best, { text: fmt(r.text), source: 'llm', san, note, badge, heading, hideBadge });
        } else if (r && r.source === 'engine' && !r.reason) {
          panel.result(best, { text: shownInstant, source: 'engine', san, note, badge, heading, hideBadge });
        } else {
          panel.result(best, { text: shownInstant, source: 'fallback', reason: r?.reason, san, note, badge, heading, hideBadge });
        }
      });
    },
    clear() { gen++; panel.clear(); },
  };
}
