// When to (re)analyze: debounce, dedupe by FEN, only on the user's turn. Pure logic with
// injectable timers/observer/document so it is testable without a browser.
import { toFen, isUserTurn, cleanMoves } from './board.js';

export const BOARD_SELECTOR = 'wc-chess-board, chess-board';
export const MOVE_SELECTOR = '.move .node-highlight-content, wc-simple-move-list .node';

/** Text of one move node; chess.com figurine notation keeps the piece letter in data-figurine. */
export function moveText(node) {
  const fig = node.querySelector && node.querySelector('[data-figurine]');
  const letter = fig ? fig.getAttribute('data-figurine') || '' : '';
  return (letter + (node.textContent || '')).replace(/\s+/g, '').trim();
}

/** Read {className, classLists, moves, fen, userTurn} from the DOM. */
export function readState(boardEl, doc = boardEl.ownerDocument) {
  const classLists = [...boardEl.querySelectorAll('.piece')].map((e) => e.className);
  const nodes = [...doc.querySelectorAll(MOVE_SELECTOR)];
  // `.move .node-highlight-content` and `.node` may both match the same move; de-dupe nested.
  const leaf = nodes.filter((n) => !nodes.some((o) => o !== n && n.contains && n.contains(o)));
  const moves = cleanMoves(leaf.map(moveText).filter(Boolean));
  const className = boardEl.className || '';
  return {
    className, classLists, moves,
    fen: toFen(classLists, moves),
    userTurn: isUserTurn(className, moves),
  };
}

/**
 * Controller. `notify()` is called on every DOM mutation.
 *  - not user's turn: cancel pending work, clear arrow
 *  - FEN changed: clear arrow, debounce, analyze (stale results discarded)
 *  - same FEN as last scheduled/analyzed: do nothing
 */
export function createTurnController({
  getState, analyze, onArrow, onClear,
  delay = 300, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {},
}) {
  let lastFen = null, timer = null, token = 0;
  const cancel = () => { if (timer !== null) { clearTimer(timer); timer = null; } token++; };
  function reset() { cancel(); lastFen = null; onClear(); }
  function notify() {
    let s;
    try { s = getState(); } catch (e) { onError(e); return; }
    if (!s || !s.userTurn) { if (lastFen !== null || timer !== null) reset(); else onClear(); return; }
    if (s.fen === lastFen) return;
    cancel();
    lastFen = s.fen;
    onClear();
    const my = token;
    const fen = s.fen;
    timer = setTimer(async () => {
      timer = null;
      try {
        const res = await analyze(fen);
        if (my !== token) return; // position changed meanwhile
        if (res && res.best) onArrow(res.best, res, fen); else onClear();
      } catch (e) { if (my === token) { lastFen = null; onError(e); } }
    }, delay);
  }
  return { notify, reset, get lastFen() { return lastFen; } };
}

/**
 * Observe the document for the board (which may be replaced on new game / SPA navigation).
 * `attach(board)` is called whenever a new board element is found; `detach(oldBoard)` when the
 * old one disappears. `notify` runs on every mutation while a board exists.
 */
export function watchBoard({
  doc = document, ObserverCtor = globalThis.MutationObserver, attach, detach = () => {}, notify,
}) {
  let current = null;
  const check = () => {
    const found = doc.querySelector(BOARD_SELECTOR);
    if (found !== current) {
      if (current) detach(current);
      current = found;
      if (current) attach(current);
    }
    if (current) notify(current);
  };
  const obs = new ObserverCtor(check);
  obs.observe(doc.documentElement || doc, { childList: true, subtree: true, attributes: true, characterData: true });
  check();
  return { check, stop() { obs.disconnect(); if (current) detach(current); current = null; } };
}
