// When to (re)analyze: debounce, dedupe by FEN, only on the user's turn. Pure logic with
// injectable timers/observer/document so it is testable without a browser.
import { toFen, isUserTurn, cleanMoves } from './board.js';
import { relevantRecords, createCoalescer } from './guard.js';

export const BOARD_SELECTOR = 'wc-chess-board, chess-board';
export const MOVE_SELECTOR = '.move .node-highlight-content, wc-simple-move-list .node';

const FIG_GLYPHS_RE = /[\u2654-\u265F\uE000-\uF8FF]/g;

function insertFigurine(text, letter) {
  if (!letter) return text;
  if (text.includes('=')) return /=[QRBN]/i.test(text) ? text : text.replace('=', '=' + letter);
  const m = /^(\d*(?:\.|…)+)(.*)$/.exec(text);
  if (m) return m[1] + insertFigurine(m[2], letter);
  if (/^[a-h](?:x[a-h])?[18]=?[QRBN][+#!?]*$/i.test(text)) return text;
  return text.startsWith(letter) ? text : letter + text;
}

/** Text of one move node; chess.com figurine notation keeps the piece letter in [data-figurine] in DOM order. */
export function moveText(node) {
  if (!node || (node.nodeType && node.nodeType !== 1 && node.nodeType !== 3)) return '';
  const childNodes = node.childNodes;
  if (childNodes && typeof childNodes.length === 'number' && childNodes.length > 0) {
    const walk = (el, isRoot) => {
      if (!el) return '';
      if (el.nodeType === 3) return el.data ?? el.textContent ?? '';
      if (el.nodeType && el.nodeType !== 1) return '';
      const fig = (!el.nodeType || el.nodeType === 1) && el.getAttribute ? (el.getAttribute('data-figurine') || '').trim() : '';
      let inner = '';
      const kids = el.childNodes;
      if (kids && kids.length) for (let i = 0; i < kids.length; i++) inner += walk(kids[i], false);
      else inner = el.textContent || '';
      if (!fig) return inner;
      const clean = inner.replace(FIG_GLYPHS_RE, '').replace(/\s+/g, '');
      if (!isRoot && (!clean || clean.toUpperCase() === fig.toUpperCase())) return fig;
      return insertFigurine(clean, fig);
    };
    return walk(node, true).replace(FIG_GLYPHS_RE, '').replace(/\s+/g, '').trim();
  }
  const fig = (node.getAttribute?.('data-figurine') || node.querySelector?.('[data-figurine]')?.getAttribute?.('data-figurine') || '').trim();
  const raw = (node.textContent || '').replace(FIG_GLYPHS_RE, '').replace(/\s+/g, '').trim();
  if (!fig) return raw;
  return raw.startsWith(fig) ? raw : insertFigurine(raw, fig);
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
  getState, analyze, onArrow, onClear, peek = null,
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
    const cached = typeof peek === 'function' ? peek(s.fen) : null;
    if (cached && cached.best) {
      failedFen = null;
      fails = 0;
      onArrow(cached.best, cached, s.fen);
      return;
    }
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
  onIdle = null, getPath = null, win = doc?.defaultView,
  delay = 0, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {},
}) {
  let current = null, inCheck = false, obs = null, stopped = false;
  let lastPath = getPath ? getPath() : null;
  const check = () => {
    if (stopped || inCheck) return; // re-entrancy guard
    inCheck = true;
    try {
      if (getPath) lastPath = getPath();
      const found = doc.querySelector(BOARD_SELECTOR);
      if (found !== current) {
        if (current) detach(current);
        current = found;
        if (current) attach(current);
      }
      if (current) notify(current);
      else if (onIdle) onIdle();
    } finally {
      inCheck = false;
      try { obs && obs.takeRecords && obs.takeRecords(); } catch { /* ignore */ } // drop mutations we just caused ourselves
    }
  };
  const co = delay > 0 ? createCoalescer({ run: check, delay, setTimer, clearTimer, onError }) : null;
  const trigger = () => { if (!stopped) { if (co) co.request(); else check(); } };
  const onMutations = (records) => {
    if (stopped) return;
    const p = getPath ? getPath() : null;
    const urlChanged = p !== null && p !== lastPath;
    if (!urlChanged && Array.isArray(records) && !relevantRecords(records, { board: current, boardSelector: `${BOARD_SELECTOR}, ${MOVE_SELECTOR}` }) /* also: move rows mounted outside the known move-list containers */) return;
    trigger();
  };
  obs = new ObserverCtor(onMutations);
  obs.observe(doc.documentElement || doc, { childList: true, subtree: true, attributes: true, characterData: true });

  const canListen = !!(win && typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function');
  const onNav = () => trigger();
  if (canListen) {
    try { win.addEventListener('popstate', onNav); } catch { /* ignore */ }
    try { win.addEventListener('hashchange', onNav); } catch { /* ignore */ }
  }
  const hist = win?.history;
  let origPush = null, origReplace = null, wrappedPush = null, wrappedReplace = null;
  if (hist && typeof hist.pushState === 'function') {
    origPush = hist.pushState;
    wrappedPush = function (...args) { const r = origPush.apply(this, args); trigger(); return r; };
    try { hist.pushState = wrappedPush; } catch { wrappedPush = null; }
  }
  if (hist && typeof hist.replaceState === 'function') {
    origReplace = hist.replaceState;
    wrappedReplace = function (...args) { const r = origReplace.apply(this, args); trigger(); return r; };
    try { hist.replaceState = wrappedReplace; } catch { wrappedReplace = null; }
  }

  check();
  return {
    check: () => (co ? co.flush() : check()),
    stop() {
      stopped = true;
      if (co) co.stop();
      obs.disconnect();
      if (canListen) {
        try { win.removeEventListener('popstate', onNav); } catch { /* ignore */ }
        try { win.removeEventListener('hashchange', onNav); } catch { /* ignore */ }
      }
      if (hist) {
        try { if (wrappedPush && hist.pushState === wrappedPush) hist.pushState = origPush; } catch { /* ignore */ }
        try { if (wrappedReplace && hist.replaceState === wrappedReplace) hist.replaceState = origReplace; } catch { /* ignore */ }
      }
      if (current) detach(current);
      current = null;
    },
    get board() { return current; },
  };
}
