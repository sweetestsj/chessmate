// When to (re)analyze: debounce, dedupe by FEN, only on the user's turn. Pure logic with
// injectable timers/observer/document so it is testable without a browser.
import { toFen, isUserTurn, cleanMoves } from './board.js';
import { relevantRecords, createCoalescer } from './guard.js';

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
  // O(n) via an ancestor set when nodes expose parentNode (real DOM); O(n^2) contains() fallback for minimal fakes.
  let leaf;
  if (nodes.length && nodes.every((n) => n.parentNode !== undefined)) {
    const anc = new Set();
    for (const n of nodes) for (let p = n.parentNode; p && !anc.has(p); p = p.parentNode) anc.add(p);
    leaf = nodes.filter((n) => !anc.has(n));
  } else leaf = nodes.filter((n) => !nodes.some((o) => o !== n && n.contains && n.contains(o)));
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
  now = () => Date.now(), retryBase = 1000, maxRetries = 3,
}) {
  let lastFen = null, timer = null, token = 0;
  // Failure backoff (issue #20): a failing engine/analysis used to be retried on every DOM mutation. Now the same
  // position is retried at most `maxRetries` times with exponential delay (retryBase * 2^n), then left alone.
  let failedFen = null, fails = 0, nextAllowed = 0;
  let idleCleared = false; // opponent's turn: clear once, not on every mutation (a repeated clear used to re-trigger the observer forever)
  const cancel = () => { if (timer !== null) { clearTimer(timer); timer = null; } token++; };
  function reset() { cancel(); lastFen = null; failedFen = null; fails = 0; idleCleared = true; onClear(); }
  function notify() {
    let s;
    try { s = getState(); } catch (e) { onError(e); return; }
    if (!s || !s.userTurn) { if (lastFen !== null || timer !== null) reset(); else if (!idleCleared) { idleCleared = true; onClear(); } return; }
    idleCleared = false;
    if (s.fen === lastFen) return;
    if (s.fen === failedFen && (fails > maxRetries || now() < nextAllowed)) return;
    if (s.fen !== failedFen) { failedFen = null; fails = 0; }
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
        failedFen = null; fails = 0;
        if (res && res.best) onArrow(res.best, res, fen); else onClear();
      } catch (e) {
        if (my === token) {
          if (failedFen !== fen) { failedFen = fen; fails = 0; }
          fails++;
          nextAllowed = fails <= 1 ? 0 : now() + retryBase * 2 ** (fails - 2); // first retry is immediate (transient glitch), then 1s, 2s, ...
          lastFen = null; onError(e);
        }
      }
    }, delay);
  }
  return { notify, reset, get lastFen() { return lastFen; } };
}

/**
 * Observe the document for the board (which may be replaced on new game / SPA navigation).
 * `attach(board)` is called whenever a new board element is found; `detach(oldBoard)` when the
 * old one disappears. `notify` runs while a board exists.
 *
 * Freeze protection (issue #20): records from our own nodes / clocks / unrelated page areas are ignored (`relevantRecords`),
 * work is throttled to one run per `delay` ms (0 = synchronous, legacy/test behaviour), never re-entered, and the
 * observer queue is drained after our own synchronous DOM writes so they cannot re-trigger us.
 */
export function watchBoard({
  doc = document, ObserverCtor = globalThis.MutationObserver, attach, detach = () => {}, notify,
  delay = 0, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {},
}) {
  let current = null, inCheck = false, obs = null;
  const check = () => {
    if (inCheck) return; // re-entrancy guard
    inCheck = true;
    try {
      const found = doc.querySelector(BOARD_SELECTOR);
      if (found !== current) {
        if (current) detach(current);
        current = found;
        if (current) attach(current);
      }
      if (current) notify(current);
    } finally {
      inCheck = false;
      try { obs && obs.takeRecords && obs.takeRecords(); } catch { /* ignore */ } // drop mutations we just caused ourselves
    }
  };
  const co = delay > 0 ? createCoalescer({ run: check, delay, setTimer, clearTimer, onError }) : null;
  const onMutations = (records) => {
    if (Array.isArray(records) && !relevantRecords(records, { board: current, boardSelector: `${BOARD_SELECTOR}, ${MOVE_SELECTOR}` }) /* also: move rows mounted outside the known move-list containers */) return;
    if (co) co.request(); else check();
  };
  obs = new ObserverCtor(onMutations);
  obs.observe(doc.documentElement || doc, { childList: true, subtree: true, attributes: true, characterData: true });
  check();
  return {
    check: () => (co ? co.flush() : check()),
    stop() { if (co) co.stop(); obs.disconnect(); if (current) detach(current); current = null; },
    get board() { return current; },
  };
}
