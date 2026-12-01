// Suggestion modes. Pure logic (no DOM, no engine): given a MultiPV analysis result, pick which move to show.
// Add a mode by adding an entry to MODES: { id, label, title, multipv, select(res, fen) -> selection }.
//
// selection = { mode, effectiveMode, move:{from,to,promotion}, evalCp, mate, pv, fallback, note, idea, tags, lossCp }
//  - effectiveMode is the style of the move actually shown ('orthodox' when a mode fell back to the best move);
//    the rationale prompt/fallback is keyed on it.
import { parseFen, moveFacts } from './san.js';

export const MODE_KEY = 'chessmate.mode';
export const DEFAULT_MODE = 'orthodox';

/** Gimmicky tuning (centipawns, side-to-move view). */
export const GIMMICKY = Object.freeze({
  maxLossCp: 50,     // an alternative may be at most this much worse than Stockfish's best line
  decisiveCp: 300,   // never trade across +-this boundary (winning -> merely better, or equal -> losing)
  minAdvantage: 1,   // an alternative must out-score the best move on the "unorthodoxy" scale by at least this
  minScore: 1,       // ...and reach at least this score, so it is genuinely offbeat
});

const FILES = 'abcdefgh';
const sqToXY = (s) => [FILES.indexOf(s[0]), +s[1] - 1];
const uciOf = (m) => (!m ? '' : typeof m === 'string' ? m : `${m.from || ''}${m.to || ''}${m.promotion || ''}`);
const toMove = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || null });

/**
 * Deterministic "unorthodoxy" score of a move (higher = stranger). Returns { score, tags } or null for an
 * illegal/unparseable move. `tags` are ordered by importance; tags[0] is the main idea
 * (flank-pawn, pawn-lever, knight-rim, fianchetto, rook-lift, queen-manoeuvre, king-walk, retreat, edge).
 */
export function gimmickScore(fen, move) {
  const uci = uciOf(move);
  const pos = parseFen(fen);
  const f = moveFacts(fen, uci);
  if (!pos || !f) return null;
  const [x1, y1] = sqToXY(uci.slice(0, 2)), [x2, y2] = sqToXY(uci.slice(2, 4));
  const white = f.color === 'w';
  const rel = (y) => (white ? y : 7 - y);
  const r1 = rel(y1), r2 = rel(y2);
  const fullmove = parseInt(String(fen).trim().split(/\s+/)[5], 10) || 1;
  const enemyPawn = white ? 'p' : 'P';
  const tags = [];
  let score = 0;
  const add = (pts, tag) => { score += pts; if (tag && pts > 0 && !tags.includes(tag)) tags.push(tag); };

  if (f.type === 'p') {
    if (x2 === 0 || x2 === 7) add(3, 'flank-pawn');
    else if (x2 === 1 || x2 === 6) add(2, 'flank-pawn');
    else if (x2 === 3 || x2 === 4) add(-3);
    else add(1, 'flank-pawn'); // c/f-file pawns: slightly off the d/e main roads
    // quiet lever: a non-capturing pawn move that attacks an enemy pawn
    if (!f.captured) {
      const dy = white ? 1 : -1;
      for (const dx of [-1, 1]) {
        const ax = x2 + dx, ay = y2 + dy;
        if (ax >= 0 && ax < 8 && ay >= 0 && ay < 8 && pos.board[ay][ax] === enemyPawn) { add(3, 'pawn-lever'); break; }
      }
    }
  } else if (f.type === 'n') {
    if (x2 === 0 || x2 === 7) add(4, 'knight-rim');
    else if (r1 === 0) { if (x2 === 2 || x2 === 5) add(-3); else add(1, 'knight-hop'); }
    else if (x2 === 3 || x2 === 4) add(-1);
    else add(2, 'knight-hop');
  } else if (f.type === 'b') {
    if (r2 === 1 && (x2 === 1 || x2 === 6) && r1 !== 1) add(4, 'fianchetto');
    else if (r2 < r1) add(2, 'retreat');
    else if (r1 === 0) add(0);
    else add(1);
  } else if (f.type === 'r') {
    if (x1 === x2 && r2 > r1 && r2 >= 2) add(4, 'rook-lift');
    else if (x1 !== x2 && r1 >= 2) add(3, 'rook-lift');
    else if (r2 < r1) add(1, 'retreat');
    else add(1);
  } else if (f.type === 'q') {
    if (!f.captured) add(3, 'queen-manoeuvre');
    if (fullmove <= 10) add(1, 'queen-manoeuvre');
    if (r2 < r1) add(1, 'retreat');
  } else if (f.type === 'k') {
    if (!f.castle) add(4, 'king-walk');
  }
  if (f.type !== 'p' && f.type !== 'b' && f.type !== 'r' && r2 < r1 && !f.captured) add(2, 'retreat');
  if (f.type !== 'p' && f.type !== 'n' && (x2 === 0 || x2 === 7)) add(1, 'edge');
  if (f.captured) add(-3);
  if (f.check) add(-1);
  if (f.promotion) add(-3);
  if (f.castle) add(-3);
  return { score, tags, idea: tags[0] || null };
}

const hasEval = (l) => l && (typeof l.evalCp === 'number' || typeof l.mate === 'number');
const lossOf = (best, cand) => Math.max(0, best.evalCp - cand.evalCp);

function orthodoxFrom(res, mode = 'orthodox', extra = {}) {
  return { mode, effectiveMode: 'orthodox', move: res.best, evalCp: res.evalCp ?? null, mate: res.mate ?? null, pv: res.pv || [],
    fallback: false, note: '', idea: null, tags: [], lossCp: 0, ...extra };
}

/**
 * Gimmicky: among MultiPV lines within `maxLossCp` of the best (never across a decisive boundary, never mate lines),
 * pick the one with the highest gimmickScore; ties -> smaller loss -> the engine's own best -> lexicographic UCI.
 * Falls back to the best move (fallback:true + note) when nothing sound and stranger exists.
 */
export function selectGimmicky(res, fen, opts = {}) {
  const cfg = { ...GIMMICKY, ...opts };
  if (!res || !res.best) return null;
  const lines = (Array.isArray(res.lines) ? res.lines : []).filter((l) => l && l.best && hasEval(l))
    .sort((a, b) => (a.multipv ?? 99) - (b.multipv ?? 99));
  const fb = (note) => orthodoxFrom(res, 'gimmicky', { fallback: true, note });
  const bestUci = uciOf(res.best);
  // reference = rank-1 line of the (complete) MultiPV iteration; `bestmove` can come from a deeper, partial iteration
  // when the search is cut by time, so every candidate is compared with the same-depth rank-1 eval.
  const top = lines[0];
  if (!top) return fb('No alternatives analysed — showing the best move.');
  if (top.mate != null || res.mate != null) return fb('Forced mate in the position — showing the best move.');
  if (typeof top.evalCp !== 'number') return fb('No alternatives analysed — showing the best move.');
  const bestScore = gimmickScore(fen, bestUci);
  const cands = [];
  for (const l of lines) {
    const uci = uciOf(l.best);
    if (uci === bestUci || l.mate != null || typeof l.evalCp !== 'number') continue;
    const loss = lossOf(top, l);
    if (loss > cfg.maxLossCp) continue;
    if (top.evalCp >= cfg.decisiveCp && l.evalCp < cfg.decisiveCp) continue;
    if (top.evalCp > -cfg.decisiveCp && l.evalCp <= -cfg.decisiveCp) continue;
    const g = gimmickScore(fen, uci);
    if (!g) continue;
    if (g.score < cfg.minScore || g.score < (bestScore ? bestScore.score : 0) + cfg.minAdvantage) continue;
    cands.push({ l, uci, loss, g });
  }
  if (!cands.length) {
    const anyAlt = lines.some((l) => uciOf(l.best) !== bestUci);
    return fb(anyAlt ? 'No sound offbeat alternative here — showing the best move.' : 'Only one reasonable move here — showing the best move.');
  }
  cands.sort((a, b) => b.g.score - a.g.score || a.loss - b.loss || (a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0));
  const c = cands[0];
  return { mode: 'gimmicky', effectiveMode: 'gimmicky', move: toMove(c.uci), evalCp: c.l.evalCp, mate: null, pv: c.l.pv || [],
    fallback: false, note: '', idea: c.g.idea, tags: c.g.tags, lossCp: c.loss };
}

export const MODES = {
  orthodox: {
    id: 'orthodox', label: 'Orthodox', multipv: 1,
    title: 'Classical: the engine’s top move',
    select: (res) => (res && res.best ? orthodoxFrom(res) : null),
  },
  gimmicky: {
    id: 'gimmicky', label: 'Gimmicky', multipv: 5,
    title: 'Unusual but still sound: an offbeat move close to the best',
    select: (res, fen) => selectGimmicky(res, fen),
  },
};

/** MultiPV the engine must run so every mode can be served from one cached analysis. */
export const MAX_MULTIPV = Math.max(...Object.values(MODES).map((m) => m.multipv));
export const modeList = () => Object.values(MODES).map(({ id, label, title }) => ({ id, label, title }));
export const normalizeMode = (id) => (typeof id === 'string' && Object.hasOwn(MODES, id) ? id : DEFAULT_MODE);

/** Selection for `modeId` (unknown ids -> default). Never throws; falls back to the plain best move. */
export function applyMode(modeId, res, fen) {
  const id = normalizeMode(modeId);
  try { const s = MODES[id].select(res, fen); if (s) return s; } catch { /* fall through */ }
  return res && res.best ? orthodoxFrom(res, id, { fallback: id !== DEFAULT_MODE, note: id !== DEFAULT_MODE ? 'Mode unavailable — showing the best move.' : '' }) : null;
}

// ---- persistence (chrome.storage.local, key chessmate.mode) ----
const defaultStorage = () => globalThis.chrome?.storage?.local;

export async function loadMode(storage = defaultStorage()) {
  try { return normalizeMode(storage ? (await storage.get(MODE_KEY))?.[MODE_KEY] : null); } catch { return DEFAULT_MODE; }
}
export async function saveMode(mode, storage = defaultStorage()) {
  const m = normalizeMode(mode);
  if (!storage) return m;
  try { await storage.set({ [MODE_KEY]: m }); } catch { /* ignore: mode still applies for this session */ }
  return m;
}

/**
 * Holds the selected mode and the analysis cached for the current position.
 *  - setResult(res, fen): cache + render for the current mode (stale results are the caller's job: turn.js drops them)
 *  - setMode(id): switch; re-renders immediately from the cache (no new analysis). With no cache it only stores the mode,
 *    so an analysis that is still running is rendered in the new mode when it arrives.
 *  - clear(): drop cache (position changed / not our turn)
 * render(selection, res, fen) / onClear() are injected.
 */
export function createSuggestionController({ mode = DEFAULT_MODE, render, onClear = () => {}, onMode = () => {} } = {}) {
  let current = normalizeMode(mode);
  let cached = null;
  const draw = () => { if (cached) { const s = applyMode(current, cached.res, cached.fen); if (s) render(s, cached.res, cached.fen); else onClear(); } };
  return {
    setResult(res, fen) { cached = { res, fen }; draw(); },
    setMode(id) { const m = normalizeMode(id); if (m === current) return current; current = m; onMode(m); draw(); return m; },
    redraw() { draw(); },
    clear() { cached = null; onClear(); },
    getMode: () => current,
    get hasResult() { return cached !== null; },
  };
}
