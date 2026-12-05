// Freeze protection (issue #20). Pure helpers, injectable timers/clock so everything is testable in node.
//  - own-node / clock-node / relevance filters for MutationObserver records (never react to our own DOM writes or ticking clocks)
//  - createCoalescer: throttle + re-entrancy guard for observer callbacks
//  - createWatchdog: trips (once) if processing is repeatedly over budget, so ChessMate can switch itself off for the tab
//  - createBackoff: capped exponential retry delays
//  - isLiveGameVsPerson: URL classification for the fair-play warning

export const OWN_ATTRS = ['data-chessmate-overlay', 'data-chessmate-panel', 'data-chessmate-evalbar', 'data-chessmate-fairplay', 'data-chessmate-notice'];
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

const NAV_RE = /(?:^|[\s_-])(nav-menu|nav-panel|nav-link|sidebar-nav|left-nav|global-nav)(?:$|[\s_-])/i;
/** True if the node is inside chess.com's global navigation bar. */
export function isNavNode(node) {
  let n = elementOf(node);
  for (let i = 0; n && i < WALK_LIMIT; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const tag = String(n.tagName || n.tag || '').toLowerCase();
    if (tag === 'nav' || attrOf(n, 'role') === 'navigation' || hasAttr(n, 'data-nav') || attrOf(n, 'id') === 'sb' || NAV_RE.test(classOf(n))) return true;
  }
  return false;
}

const AD_RE = /(?:^|[\s_-])(ad|ads|ad-slot|ad-banner|advertisement|ad-container|gpt-ad|google_ads)(?:$|[\s_-])/i;
/** True if the node is inside an ad container. */
export function isAdNode(node) {
  let n = elementOf(node);
  for (let i = 0; n && i < 12; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    if (AD_RE.test(classOf(n)) || AD_RE.test(attrOf(n, 'id') || '')) return true;
  }
  return false;
}

const GAME_STATE_NODE_RE = /(?:^|[\s_-])(game-over|gameover|game-result|game-status|game-end|new-game|create-game|lobby-setup|game-setup|bot-selection|select-bot|game-controls|resign|abort|rematch|start-game|time-selector|time-control|board-modal-container|modal|status|result|termination)(?:$|[\s_-])/i;
const GAME_STATE_CONTAINER_RE = /(?:^|[\s_-])(sidebar-play|board-modal|game-over|gameover|game-result|game-status|game-end|new-game|create-game|lobby-setup|game-setup|bot-selection|select-bot|game-controls|time-selector|time-control)(?:$|[\s_-])/i;
export const STATE_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="tab"], wc-new-game, [class*="game-over"], [class*="gameover"], [class*="game-result"], [class*="game-end"], [class*="termination"], [class*="result"], [class*="new-game"], [class*="create-game"], [class*="lobby-setup"], [class*="game-setup"], [class*="time-selector"], [class*="time-control"], [class*="bot-selection"], [class*="select-bot"], [class*="game-controls"], [class*="modal"], [class*="status"], [data-game-active], [data-cy*="game-over"], [data-cy*="new-game"], [data-cy*="resign"], [data-cy*="abort"], [data-cy*="rematch"], button, [role="button"]';

function isGameStateNode(node, limit = 6) {
  let n = elementOf(node);
  for (let i = 0; n && i < limit; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const tag = String(n.tagName || n.tag || '').toLowerCase();
    const role = attrOf(n, 'role') || '';
    if (tag === 'button' || role === 'dialog' || role === 'alertdialog' || role === 'tab' || role === 'button') return true;
    const cls = classOf(n);
    const cy = attrOf(n, 'data-cy') || '';
    if (GAME_STATE_NODE_RE.test(cls) || GAME_STATE_NODE_RE.test(cy)) return true;
  }
  return false;
}

function isGameStateContainer(node) {
  let n = elementOf(node);
  for (let i = 0; n && i < 8; i++, n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const role = attrOf(n, 'role') || '';
    if (role === 'dialog' || role === 'alertdialog') return true;
    const cls = classOf(n);
    const cy = attrOf(n, 'data-cy') || '';
    if (GAME_STATE_CONTAINER_RE.test(cls) || GAME_STATE_CONTAINER_RE.test(cy)) return true;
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
 * Does this batch of MutationRecords need a board / game-state re-read? Ignores our own nodes, clocks, ads, and nav;
 * attributes/characterData matter on/in board, move list, or game-state modals/controls/setup containers; childList
 * matters in board/move list/game-state containers or when a board or game-state element is added/removed.
 * Pure/cheap: at most ~O(records) cheap ancestor walks. Non-array input => true (fail open).
 */
export function relevantRecords(records, { board = null, boardSelector = 'wc-chess-board, chess-board', stateSelector = STATE_SELECTOR } = {}) {
  if (!Array.isArray(records)) return true;
  const combined = stateSelector ? `${boardSelector}, ${stateSelector}` : boardSelector;
  for (let i = 0; i < records.length && i < 500; i++) {
    const r = records[i];
    const t = r && r.target;
    if (!t || isOwnNode(t) || isClockNode(t) || isAdNode(t) || isNavNode(t)) continue;
    if (r.type === 'attributes') { if ((board && within(board, t)) || isGameStateNode(t, 4)) return true; continue; }
    if (r.type === 'characterData') { if ((board && within(board, t)) || inMoveList(t) || isGameStateNode(t, 6)) return true; continue; }
    // childList
    if ((board && within(board, t)) || inMoveList(t) || isGameStateContainer(t)) {
      const nodes = [...(r.addedNodes || []), ...(r.removedNodes || [])];
      if (!nodes.length || nodes.some((n) => !isOwnNode(n) && !isClockNode(n) && !isAdNode(n) && !isNavNode(n))) return true;
      continue;
    }
    const nodes = [...(r.addedNodes || []), ...(r.removedNodes || [])].slice(0, 20);
    if (nodes.some((n) => !isOwnNode(n) && !isClockNode(n) && !isAdNode(n) && !isNavNode(n) && mayContainBoard(n, combined))) return true;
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
