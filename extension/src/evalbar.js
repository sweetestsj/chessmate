// Thin vertical White/Black evaluation bar beside the board (M7.4, issue #77).
// Purely driven by Stockfish's already-cached evaluations (0 extra engine calls).
// Pure math + DOM controller with injectable document/getBoard so it is unit-testable without a browser.
import { orientation } from './board.js';
import { winProb, scoreOf, negate } from './blunder.js';
import { prefersReducedMotion } from './overlay.js';
import { parseFen } from './san.js';
import { DEFAULT_LANG, normalizeLang, t } from './i18n.js';

export const EVAL_BAR_KEY = 'chessmate.evalBar';
export const DEFAULT_EVAL_BAR = true;

export const EVAL_BAR_ATTR = 'data-chessmate-evalbar';
export const EVAL_BAR_WIDTH = 9; // 8-10 px sleek vertical track
export const EVAL_BAR_GAP = 4;

const defaultStorage = () => globalThis.chrome?.storage?.local;

export function normalizeEvalBar(v) {
  return typeof v === 'boolean' ? v : DEFAULT_EVAL_BAR;
}

export async function loadEvalBar(storage = defaultStorage()) {
  try {
    const v = storage ? (await storage.get(EVAL_BAR_KEY))?.[EVAL_BAR_KEY] : undefined;
    return normalizeEvalBar(v);
  } catch {
    return DEFAULT_EVAL_BAR;
  }
}

export async function saveEvalBar(on, storage = defaultStorage()) {
  const v = !!on;
  if (!storage) return v;
  try {
    await storage.set({ [EVAL_BAR_KEY]: v });
  } catch { /* ignore: setting still applies for this session */ }
  return v;
}

/** Extract side-to-move score `{ cp, mate }` from an engine result or raw score object. */
export function extractStmScore(resOrScore) {
  const direct = scoreOf(resOrScore);
  if (direct) return direct;
  const topLine = Array.isArray(resOrScore?.lines) ? scoreOf(resOrScore.lines[0]) : null;
  return topLine || null;
}

function sideToMoveOf(fenOrStm) {
  if (fenOrStm === 'w' || fenOrStm === 'b') return fenOrStm;
  if (typeof fenOrStm !== 'string' || !fenOrStm.trim()) return 'w';
  const parsed = parseFen(fenOrStm);
  if (parsed?.turn === 'w' || parsed?.turn === 'b') return parsed.turn;
  const m = /\s([wb])(?:\s|$)/.exec(fenOrStm);
  return m ? m[1] : 'w';
}

/**
 * Convert a side-to-move Stockfish result/score into White's POV `{ cp, mate, matedWinner? }`.
 * Returns null when no score is available.
 */
export function toWhitePovScore(resOrScore, fenOrStm = 'w') {
  const stmScore = extractStmScore(resOrScore);
  if (!stmScore) return null;
  const stm = sideToMoveOf(fenOrStm);
  if (stmScore.mate === 0) {
    return { cp: null, mate: 0, matedWinner: stm === 'w' ? 'b' : 'w' };
  }
  if (stm === 'b') {
    const flipped = negate(stmScore);
    return flipped ? { cp: flipped.cp, mate: flipped.mate } : null;
  }
  return { cp: stmScore.cp, mate: stmScore.mate };
}

/**
 * Compute White's POV win probability (`0..1` via Lichess logistic curve in blunder.js)
 * from a White-POV score `{ cp, mate, matedWinner? }`.
 */
export function whiteWinProbFromScore(whiteScore) {
  if (!whiteScore) return 0.5;
  if (whiteScore.mate != null) {
    if (whiteScore.mate === 0) return whiteScore.matedWinner === 'w' ? 1 : 0;
    return whiteScore.mate > 0 ? 1 : 0;
  }
  if (whiteScore.cp != null) return winProb(whiteScore.cp);
  return 0.5;
}

/**
 * Convert a side-to-move Stockfish result `{ evalCp, mate, lines }` and `fen` directly
 * to White's POV win probability (`0..1`), or null if unscored.
 */
export function evalToWhiteWinProb(resOrScore, fenOrStm = 'w') {
  const whiteScore = toWhitePovScore(resOrScore, fenOrStm);
  return whiteScore ? whiteWinProbFromScore(whiteScore) : null;
}

/**
 * Format compact eval bar label (White's POV), e.g. `+1.4`, `-0.8`, `0.0`, `M3`, `-M2`, `#`.
 */
export function formatCompactEval(whiteScore) {
  if (!whiteScore) return '';
  if (whiteScore.mate != null) {
    if (whiteScore.mate === 0) return '#';
    const n = Math.max(1, Math.floor(Math.abs(whiteScore.mate)));
    return whiteScore.mate > 0 ? `M${n}` : `-M${n}`;
  }
  if (whiteScore.cp == null || !Number.isFinite(whiteScore.cp)) return '';
  const pawns = whiteScore.cp / 100;
  const rounded = Math.round(pawns * 10) / 10;
  if (rounded === 0 || Object.is(rounded, -0)) return '0.0';
  return rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1);
}

/**
 * Pure state derivation for the vertical eval bar:
 * returns `{ whiteProb, whitePct, blackPct, label, winningSide, orient, isMate, whiteScore }` or null.
 */
export function evalStateFromResult(resOrScore, fenOrStm = 'w', orient = 'w') {
  const whiteScore = toWhitePovScore(resOrScore, fenOrStm);
  if (!whiteScore) return null;
  const normOrient = orient === 'b' ? 'b' : 'w';
  const whiteProb = whiteWinProbFromScore(whiteScore);
  const isMate = whiteScore.mate != null;
  let winningSide = 'w';
  if (isMate) {
    winningSide = whiteScore.mate === 0
      ? (whiteScore.matedWinner === 'w' ? 'w' : 'b')
      : (whiteScore.mate > 0 ? 'w' : 'b');
  } else if (whiteScore.cp != null) {
    const rounded = Math.round((whiteScore.cp / 100) * 10) / 10;
    if (rounded < 0) winningSide = 'b';
    else if (rounded > 0) winningSide = 'w';
    else winningSide = normOrient; // equal 0.0 sits neatly on player's side
  }
  const whitePct = isMate
    ? (whiteProb >= 0.5 ? 100 : 0)
    : Math.round(Math.max(4, Math.min(96, whiteProb * 100)) * 10) / 10;
  const blackPct = Math.round((100 - whitePct) * 10) / 10;
  const label = formatCompactEval(whiteScore);
  return {
    whiteProb,
    whitePct,
    blackPct,
    label,
    winningSide,
    orient: normOrient,
    isMate,
    whiteScore,
  };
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

/**
 * Pure placement along the left (preferred) or right outer edge of the board.
 * Falls back to inner-left edge only if neither outer edge fits inside the viewport.
 */
export function computeEvalBarPosition(boardRect, vw = 1280, vh = 800, width = EVAL_BAR_WIDTH, gap = EVAL_BAR_GAP) {
  const rect = normalizeRect(boardRect);
  if (!rect) return null;
  let left;
  let side;
  if (rect.left >= width + gap + 2) {
    side = 'left';
    left = Math.round(rect.left - width - gap);
  } else if (rect.right + gap + width <= vw - 2) {
    side = 'right';
    left = Math.round(rect.right + gap);
  } else {
    side = 'inner-left';
    left = Math.max(0, Math.round(rect.left));
  }
  const top = Math.max(0, Math.round(rect.top));
  const maxH = Math.max(1, Math.round(vh - top));
  const height = Math.min(Math.round(rect.height), maxH);
  return { left, top, width, height, side };
}

const getAttr = (el, k) => (el.getAttribute ? el.getAttribute(k) : el.attrs ? el.attrs[k] : undefined);
const setAttrIfChanged = (el, k, v) => { v = String(v); if (getAttr(el, k) !== v) el.setAttribute(k, v); };
const setTextIfChanged = (el, txt) => { if (el.textContent !== txt) el.textContent = txt; };
const setStyleIfChanged = (el, k, v) => { v = String(v); if (el.style[k] !== v) el.style[k] = v; };

export function findEvalBar(doc = document) {
  return doc?.querySelector ? doc.querySelector(`[${EVAL_BAR_ATTR}]`) : null;
}

/**
 * Lightweight MO-idempotent vertical Eval Bar controller.
 * Mounts lazily to `doc.body || doc.documentElement` with `position: fixed; pointer-events: none`.
 */
export function createEvalBar({ doc = document, getBoard = () => null, lang = DEFAULT_LANG } = {}) {
  const win = doc?.defaultView;
  let root = null;
  let els = null;
  let visible = false;
  let currentState = null;
  let currentLang = normalizeLang(lang);
  let lastBoard = null;

  function build() {
    root = doc.createElement('div');
    root.setAttribute(EVAL_BAR_ATTR, '');
    root.setAttribute('role', 'meter');
    root.setAttribute('aria-valuemin', '0');
    root.setAttribute('aria-valuemax', '100');
    root.setAttribute('aria-valuenow', '50');
    root.setAttribute('aria-label', t('evalbar.aria', {}, currentLang));
    Object.assign(root.style, {
      position: 'fixed',
      zIndex: '2147482999',
      pointerEvents: 'none',
      display: 'none',
      boxSizing: 'border-box',
      width: `${EVAL_BAR_WIDTH}px`,
      overflow: 'visible',
      userSelect: 'none',
    });

    const track = doc.createElement('div');
    track.setAttribute('data-chessmate-evalbar-track', '');
    Object.assign(track.style, {
      position: 'relative',
      width: '100%',
      height: '100%',
      borderRadius: '4px',
      overflow: 'hidden',
      background: '#262421',
      border: '1px solid rgba(255,255,255,0.22)',
      boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
      boxSizing: 'border-box',
      pointerEvents: 'none',
    });

    const blackFill = doc.createElement('div');
    blackFill.setAttribute('data-chessmate-evalbar-black', '');
    Object.assign(blackFill.style, {
      position: 'absolute',
      left: '0',
      width: '100%',
      height: '50%',
      top: '0',
      background: '#262421',
      pointerEvents: 'none',
    });

    const whiteFill = doc.createElement('div');
    whiteFill.setAttribute('data-chessmate-evalbar-white', '');
    Object.assign(whiteFill.style, {
      position: 'absolute',
      left: '0',
      width: '100%',
      height: '50%',
      bottom: '0',
      background: '#f4f4f4',
      pointerEvents: 'none',
    });

    const label = doc.createElement('div');
    label.setAttribute('data-chessmate-evalbar-label', '');
    Object.assign(label.style, {
      position: 'absolute',
      left: '50%',
      transform: 'translateX(-50%)',
      pointerEvents: 'none',
      whiteSpace: 'nowrap',
      fontSize: '9px',
      fontWeight: '800',
      lineHeight: '1.1',
      padding: '1px 3px',
      borderRadius: '3px',
      fontFamily: 'system-ui, sans-serif',
      letterSpacing: '-0.02em',
      boxShadow: '0 1px 3px rgba(0,0,0,0.45)',
    });

    track.appendChild(blackFill);
    track.appendChild(whiteFill);
    root.appendChild(track);
    root.appendChild(label);
    els = { track, blackFill, whiteFill, label };
    (doc.body || doc.documentElement).appendChild(root);
  }

  function applyPosition(boardEl) {
    if (!root) return false;
    const b = boardEl || lastBoard || getBoard();
    const rect = b?.getBoundingClientRect ? b.getBoundingClientRect() : null;
    const vw = win?.innerWidth || 1280;
    const vh = win?.innerHeight || 800;
    const pos = computeEvalBarPosition(rect, vw, vh, EVAL_BAR_WIDTH, EVAL_BAR_GAP);
    if (!pos) return false;
    setStyleIfChanged(root, 'left', `${pos.left}px`);
    setStyleIfChanged(root, 'top', `${pos.top}px`);
    setStyleIfChanged(root, 'width', `${pos.width}px`);
    setStyleIfChanged(root, 'height', `${pos.height}px`);
    setAttrIfChanged(root, 'data-chessmate-evalbar-side', pos.side);
    return true;
  }

  function applyState(state, { reducedMotion } = {}) {
    if (!root || !els) return;
    const rm = reducedMotion ?? prefersReducedMotion(doc);
    const trans = rm ? 'none' : 'height 220ms ease-out';

    setAttrIfChanged(root, 'aria-valuenow', String(Math.round(state.whiteProb * 100)));
    setAttrIfChanged(root, 'aria-label', t('evalbar.aria', {}, currentLang));
    setAttrIfChanged(root, 'data-chessmate-evalbar-orient', state.orient);
    setAttrIfChanged(root, 'data-chessmate-evalbar-winner', state.winningSide);
    setAttrIfChanged(root, 'data-chessmate-evalbar-white-pct', String(state.whitePct));

    // Player's side is always at the bottom
    if (state.orient === 'b') {
      setStyleIfChanged(els.whiteFill, 'top', '0');
      setStyleIfChanged(els.whiteFill, 'bottom', '');
      setStyleIfChanged(els.blackFill, 'bottom', '0');
      setStyleIfChanged(els.blackFill, 'top', '');
    } else {
      setStyleIfChanged(els.whiteFill, 'bottom', '0');
      setStyleIfChanged(els.whiteFill, 'top', '');
      setStyleIfChanged(els.blackFill, 'top', '0');
      setStyleIfChanged(els.blackFill, 'bottom', '');
    }

    setStyleIfChanged(els.whiteFill, 'transition', trans);
    setStyleIfChanged(els.blackFill, 'transition', trans);
    setStyleIfChanged(els.whiteFill, 'height', `${state.whitePct}%`);
    setStyleIfChanged(els.blackFill, 'height', `${state.blackPct}%`);

    // Compact eval label on the winning side
    const winningAtTop = (state.orient === 'w' && state.winningSide === 'b')
      || (state.orient === 'b' && state.winningSide === 'w');
    if (winningAtTop) {
      setStyleIfChanged(els.label, 'top', '2px');
      setStyleIfChanged(els.label, 'bottom', '');
    } else {
      setStyleIfChanged(els.label, 'bottom', '2px');
      setStyleIfChanged(els.label, 'top', '');
    }

    if (state.winningSide === 'w') {
      setStyleIfChanged(els.label, 'background', 'rgba(248,250,252,0.95)');
      setStyleIfChanged(els.label, 'color', '#1b1b1b');
      setStyleIfChanged(els.label, 'border', '1px solid rgba(0,0,0,0.22)');
    } else {
      setStyleIfChanged(els.label, 'background', 'rgba(30,29,27,0.95)');
      setStyleIfChanged(els.label, 'color', '#f8fafc');
      setStyleIfChanged(els.label, 'border', '1px solid rgba(255,255,255,0.25)');
    }
    setTextIfChanged(els.label, state.label);
    setStyleIfChanged(els.label, 'display', state.label ? 'block' : 'none');
  }

  function hide() {
    visible = false;
    if (root) setStyleIfChanged(root, 'display', 'none');
  }

  function update(resOrScore, fenOrStm = 'w', opts = {}) {
    const b = opts.board || getBoard();
    if (b) lastBoard = b;
    if (opts.lang != null) currentLang = normalizeLang(opts.lang);
    const resolvedOrient = opts.orient === 'b' || opts.orient === 'w'
      ? opts.orient
      : (opts.flipped === true ? 'b' : (opts.flipped === false ? 'w' : orientation(b?.className || '')));
    const state = evalStateFromResult(resOrScore, fenOrStm, resolvedOrient);
    if (!state) {
      currentState = null;
      hide();
      return null;
    }
    if (!root) build();
    if (!applyPosition(b)) {
      currentState = null;
      hide();
      return null;
    }
    currentState = state;
    applyState(state, { reducedMotion: opts.reducedMotion });
    setStyleIfChanged(root, 'display', 'block');
    visible = true;
    return state;
  }

  function reposition(boardEl = null) {
    if (!root || !visible) return false;
    if (!applyPosition(boardEl)) {
      hide();
      return false;
    }
    return true;
  }

  function setLang(l) {
    const next = normalizeLang(l);
    if (next === currentLang) return next;
    currentLang = next;
    if (root) setAttrIfChanged(root, 'aria-label', t('evalbar.aria', {}, currentLang));
    return next;
  }

  function destroy() {
    visible = false;
    currentState = null;
    lastBoard = null;
    if (root) {
      try { root.remove(); } catch { /* ignore */ }
      root = null;
      els = null;
    }
  }

  return {
    update,
    reposition,
    setLang,
    hide,
    destroy,
    isVisible: () => visible && !!root && root.style.display !== 'none',
    getState: () => (currentState ? { ...currentState, whiteScore: { ...currentState.whiteScore } } : null),
  };
}
