// Freeze protection (issue #20). Pure helpers, injectable timers/clock so everything is testable in node.
//  - own-node / clock-node / relevance filters for MutationObserver records (never react to our own DOM writes or ticking clocks)
//  - createCoalescer: throttle + re-entrancy guard for observer callbacks
//  - createWatchdog: trips (once) if processing is repeatedly over budget, so ChessMate can switch itself off for the tab
//  - createBackoff: capped exponential retry delays
//  - isLiveGameVsPerson: URL classification for the fair-play warning

export const OWN_ATTRS = ['data-chessmate-overlay', 'data-chessmate-panel', 'data-chessmate-fairplay', 'data-chessmate-notice'];
const WALK_LIMIT = 40; // never walk more ancestors than this (deep/hostile DOM)

const attrOf = (n, a) => { try { return n.getAttribute ? n.getAttribute(a) : n.attrs?.[a]; } catch { return null; } };
const hasAttr = (n, a) => { try { return n.hasAttribute ? n.hasAttribute(a) : !!n.attrs && a in n.attrs; } catch { return false; } };
const classOf = (n) => { const c = attrOf(n, 'class'); return typeof c === 'string' ? c : typeof n.className === 'string' ? n.className : ''; };
const elementOf = (n) => (n && n.nodeType === 3 ? n.parentNode : n);

/** True if the node is (inside) one of ChessMate's own elements (overlay svg, panel, banner, notice). */
export function isOwnNode(node) {
  let n = elementOf(node);
  for (let i = 0; n && i < WALK_LIMIT; i++, n = n.parentNode) if (OWN_ATTRS.some((a) => hasAttr(n, a))) return true;
  return false;
}

const CLOCK_RE = /(^|[\s_-])clock([\s_-]|$)|clock-/i;
/** True if the node is (inside) a chess.com clock element: these change every 100ms-1s and are irrelevant to us. */
export function isClockNode(node) {
  let n = elementOf(node);
  for (let i = 0; n && i < 12; i++, n = n.parentNode) {
    if (CLOCK_RE.test(classOf(n)) || /clock/i.test(String(n.tagName || n.tag || '').toLowerCase())) return true;
  }
  return false;
}

const MOVELIST_RE = /move-list|movelist|(^|\s)(move|node)(\s|$)|node-highlight/i;
/** True if the node is (inside) the move list. */
export function inMoveList(node) {
  let n = elementOf(node);
  for (let i = 0; n && i < WALK_LIMIT; i++, n = n.parentNode) {
    if (MOVELIST_RE.test(classOf(n)) || /move-list/i.test(String(n.tagName || n.tag || ''))) return true;
  }
  return false;
}

const within = (outer, n) => { if (!outer || !n) return false; try { return outer === n || (outer.contains ? outer.contains(n) : false); } catch { return false; } };
const mayContainBoard = (n, selector) => {
  const e = elementOf(n);
  if (!e || e.nodeType === 3 || e.nodeType === 8) return false;
  try { return !!((e.matches && e.matches(selector)) || (e.querySelector && e.querySelector(selector))); } catch { return false; }
};

/**
 * Does this batch of MutationRecords need a board re-read? Ignores our own nodes and clocks; attributes only matter
 * on/in the board, text only in the move list/board; childList in board/move list or when a board may have been (re)added.
 * Pure/cheap: at most ~O(records) cheap ancestor walks. Non-array input => true (fail open).
 */
export function relevantRecords(records, { board = null, boardSelector = 'wc-chess-board, chess-board' } = {}) {
  if (!Array.isArray(records)) return true;
  for (let i = 0; i < records.length && i < 500; i++) {
    const r = records[i];
    const t = r && r.target;
    if (!t || isOwnNode(t) || isClockNode(t)) continue;
    if (r.type === 'attributes') { if (board && within(board, t)) return true; continue; }
    if (r.type === 'characterData') { if ((board && within(board, t)) || inMoveList(t)) return true; continue; }
    // childList
    if ((board && within(board, t)) || inMoveList(t)) {
      const nodes = [...(r.addedNodes || []), ...(r.removedNodes || [])];
      if (!nodes.length || nodes.some((n) => !isOwnNode(n) && !isClockNode(n))) return true;
      continue;
    }
    const nodes = [...(r.addedNodes || []), ...(r.removedNodes || [])].slice(0, 20);
    if (nodes.some((n) => !isOwnNode(n) && mayContainBoard(n, boardSelector))) return true;
  }
  return false;
}

/**
 * Throttle + re-entrancy guard. request() schedules one run `delay` ms later (further requests while pending are
 * absorbed). Work that triggers more requests while running is deferred, never nested. run() errors are swallowed
 * (reported via onError) so one bad tick cannot kill the observer.
 */
export function createCoalescer({ run, delay = 120, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {}, onRun = () => {} } = {}) {
  let timer = null, running = false, again = false, stopped = false;
  function fire() {
    timer = null;
    if (stopped) return;
    if (running) { again = true; return; }
    running = true;
    try { run(); onRun(); } catch (e) { try { onError(e); } catch { /* ignore */ } } finally { running = false; }
    if (again) { again = false; schedule(); }
  }
  function schedule() { if (timer === null && !stopped) timer = setTimer(fire, delay); }
  return {
    request() { if (running) { again = true; return; } schedule(); },
    flush() { if (timer !== null) { clearTimer(timer); timer = null; } fire(); },
    stop() { stopped = true; if (timer !== null) { clearTimer(timer); timer = null; } },
    get pending() { return timer !== null; },
    get running() { return running; },
  };
}

/**
 * Watchdog over the time ChessMate spends per tick. Trips once when
 *  - `strikes` consecutive ticks exceed `budgetMs`, or
 *  - busy time within the last `windowMs` exceeds `dutyMs` (sustained load even if each tick is cheap).
 * `measure(fn)` runs fn (errors propagate) and records its duration. After a trip, measure() still runs fn? No: it
 * returns undefined without running it, so a tripped tab does no more work.
 */
export function createWatchdog({ budgetMs = 60, strikes = 5, windowMs = 2000, dutyMs = 900, now = () => (globalThis.performance ? performance.now() : Date.now()), onTrip = () => {} } = {}) {
  let bad = 0, tripped = false, reason = null;
  const samples = []; // [t, dur]
  function trip(why) { if (tripped) return; tripped = true; reason = why; try { onTrip(why); } catch { /* ignore */ } }
  function measure(fn) {
    if (tripped) return undefined;
    const t0 = now();
    try { return fn(); } finally {
      const t1 = now(), dur = Math.max(0, t1 - t0);
      bad = dur > budgetMs ? bad + 1 : 0;
      samples.push([t1, dur]);
      while (samples.length && samples[0][0] < t1 - windowMs) samples.shift();
      const busy = samples.reduce((s, x) => s + x[1], 0);
      if (bad >= strikes) trip(`${bad} consecutive ticks over ${budgetMs}ms`);
      else if (busy > dutyMs) trip(`${Math.round(busy)}ms busy in ${windowMs}ms`);
    }
  }
  return { measure, trip, get tripped() { return tripped; }, get reason() { return reason; } };
}

/** Capped exponential backoff: next() -> delay ms or null when attempts are exhausted. */
export function createBackoff({ base = 500, factor = 2, max = 30000, attempts = 5 } = {}) {
  let n = 0;
  return {
    next() { if (n >= attempts) return null; return Math.min(max, base * factor ** n++); },
    reset() { n = 0; },
    get attempts() { return n; },
    get exhausted() { return n >= attempts; },
  };
}

/**
 * Live game against a person? chess.com/game/<id>, /game/live/<id> or /live (and /live/game/<id>). Never: /play/computer
 * (vs bot), analysis, puzzles, game review, archive, learn, etc. A finished /game/<id> page is also treated as live
 * (the warning is cheap; false negatives are worse).
 */
export function isLiveGameVsPerson(loc = globalThis.location) {
  const path = String(loc?.pathname || '').toLowerCase().replace(/\/+$/, '');
  if (!path) return false;
  if (/(^|\/)(analysis|review|puzzles?|learn|lessons?|computer|archive|explorer|practice|drills?)(\/|$)/.test(path)) return false;
  if (/^\/play\//.test(path)) return false;
  return /^\/game\/(live\/|daily\/)?\d+/.test(path) || /^\/live(\/game\/\d+)?$/.test(path) || /^\/live\/\w+/.test(path);
}

export const LIVE_WARNING_TEXT = 'Live game vs a person: engine help violates chess.com fair-play policy';
