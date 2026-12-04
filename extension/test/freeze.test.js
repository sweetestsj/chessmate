// Issue #20: chess.com tab freeze ("Page Unresponsive") regression + freeze-protection tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDom, createClock, tick } from './fakedom.js';
import {
  isOwnNode, isClockNode, relevantRecords, createCoalescer, createWatchdog, createBackoff, isLiveGameVsPerson, LIVE_WARNING_TEXT,
} from '../src/guard.js';
import { watchBoard, createTurnController, readState } from '../src/turn.js';
import { createPanel } from '../src/panel.js';
import { findMovePath } from '../src/san.js';
import { createBlunderTracker } from '../src/blunder.js';
import { LIVE_WARNING_KEY } from '../src/fairplay.js';

// ---- harness: fake Stockfish worker + chess.com-shaped page + fake timers -----------------------------------------
let workersCreated = 0;
let workerMode = 'ok'; // 'ok' | 'throw'
globalThis.chrome = { runtime: { getURL: (p) => p, sendMessage: async () => ({ text: 'Develop a piece.', source: 'llm' }) } };
globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
globalThis.Worker = class {
  constructor() { workersCreated++; if (workerMode === 'throw') throw new Error('Worker blocked by CSP'); }
  postMessage(s) {
    const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
    if (s === 'uci') say('uciok'); else if (s === 'isready') say('readyok');
    else if (s.startsWith('go')) { say('info depth 10 multipv 1 score cp 30 pv e2e4 e7e5'); say('bestmove e2e4'); }
  }
  terminate() {}
};
const content = await import('../src/content.js');

async function settle(clock, ms = 1000, step = 40) { for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); } }

async function boot({ moves = [], loc = { pathname: '/game/188498952154' }, storage, watchdog, onQuery, chromeApi } = {}) {
  content.__resetEngine();
  workerMode = 'ok'; workersCreated = 0;
  const dom = createDom({ onQuery });
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const page = dom.makeLivePage({ moveListEmpty: !moves.length, moves });
  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, storage, watchdog, chromeApi });
  await settle(clock, 1500);
  return { dom, clock, page, watcher, loc };
}
const panelOf = (dom) => dom.doc.querySelector('[data-chessmate-panel]');

// ---- ROOT CAUSE regression -----------------------------------------------------------------------------------------
test('c2-c4 on a live game page: observer does not feed back on its own panel writes (was an infinite microtask loop)', async () => {
  const { dom, clock, page } = await boot();
  assert.ok(panelOf(dom), 'suggestion panel exists (user\'s turn)');
  dom.deliveries = 0;
  dom.movePiece('c2', 'c4'); page.addMove('c4'); // white has moved, move list updated => opponent's turn => panel.clear() path
  await settle(clock, 1000);
  assert.equal(dom.runaway, false, 'no runaway MutationObserver loop');
  assert.ok(dom.deliveries < 20, `few observer deliveries, got ${dom.deliveries}`);
  const before = dom.recordsSeen;
  await settle(clock, 3000); // idle: nothing we do may generate further mutations
  assert.equal(dom.recordsSeen, before);
});

test('same with an EMPTY move list (as in the owner screenshot) and a flipped board', async () => {
  for (const flipped of [false, true]) {
    const { dom, clock, page } = await boot();
    if (flipped) page.board.className = 'board flipped';
    dom.movePiece('c2', 'c4');
    await settle(clock, 1500);
    assert.equal(dom.runaway, false);
    assert.ok(dom.deliveries < 30, `deliveries ${dom.deliveries}`);
  }
});

test('panel.clear()/setBanner() with unchanged content queue no DOM mutations (idempotent writes)', () => {
  const dom = createDom();
  const panel = createPanel({ doc: dom.doc, getBoard: () => null });
  panel.thinking('e2e4'); panel.clear(); panel.setBanner({ kind: 'user', text: 'Blunder' });
  const n = dom.recordsSeen;
  dom.observers.add({ queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } });
  const spy = [...dom.observers][0];
  for (let i = 0; i < 100; i++) { panel.clear(); panel.setBanner({ kind: 'user', text: 'Blunder' }); }
  assert.equal(spy.queue.length, 0, `repeated clear/setBanner wrote to the DOM ${spy.queue.length}x (baseline ${n})`);
});

// ---- clocks / ads / own nodes are ignored; storms are coalesced ----------------------------------------------------
test('ticking clocks (100ms) and ad churn cause no re-reads of the board', async () => {
  const { dom, clock } = await boot();
  const q0 = dom.queries;
  for (let i = 0; i < 300; i++) { // 30s of 100ms clock ticks + ad churn
    dom.ticks.topT.textContent = `4:${59 - (i % 60)}`; dom.ticks.botT.textContent = `4:${58 - (i % 60)}`;
    dom.ticks.adT.textContent = `ad ${i}`; dom.ticks.ad.className = `ad-slot a${i}`;
    clock.advance(100); await tick();
  }
  assert.equal(dom.queries, q0, 'no querySelector work caused by clocks/ads');
  assert.equal(dom.runaway, false);
});

test('mutation storm on the board is coalesced to one tick per window', async () => {
  const dom = createDom(); const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  dom.body.appendChild(dom.makeBoard());
  let notifies = 0;
  watchBoard({ doc: dom.doc, delay: 120, setTimer: clock.setTimer, clearTimer: clock.clearTimer, attach() {}, notify: () => { notifies++; } });
  notifies = 0;
  const board = dom.doc.querySelector('wc-chess-board');
  for (let i = 0; i < 5000; i++) { board.children[i % 32].className = `piece wp square-1${(i % 8) + 1}`; }
  await tick();
  assert.equal(notifies, 0, 'nothing ran synchronously');
  clock.advance(120); await tick();
  assert.equal(notifies, 1, 'one coalesced tick for 5000 mutations');
  for (let i = 0; i < 50; i++) { board.children[0].className = `piece wp s${i}`; await tick(); clock.advance(30); }
  assert.ok(notifies <= 14, `throttled to <= 1 per 120ms, got ${notifies}`);
});

test('own overlay/panel/notice nodes are ignored by the filter; board/move-list changes are not', () => {
  const dom = createDom();
  const board = dom.makeBoard(); dom.body.appendChild(board);
  const own = dom.createElement('div'); own.setAttribute('data-chessmate-panel', ''); dom.body.appendChild(own);
  const svg = dom.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('data-chessmate-overlay', '1'); board.appendChild(svg);
  const g = dom.createElementNS('http://www.w3.org/2000/svg', 'g'); svg.appendChild(g);
  const anim = dom.createElementNS('http://www.w3.org/2000/svg', 'animate'); g.appendChild(anim);
  assert.ok(isOwnNode(anim) && isOwnNode(own) && !isOwnNode(board));
  const rec = (type, target, extra = {}) => ({ type, target, addedNodes: [], removedNodes: [], ...extra });
  assert.equal(relevantRecords([rec('childList', svg, { addedNodes: [g] }), rec('attributes', anim), rec('attributes', own)], { board }), false);
  assert.equal(relevantRecords([rec('attributes', board.children[0])], { board }), true);
  const ml = dom.createElement('wc-simple-move-list'); dom.body.appendChild(ml);
  const t = dom.createTextNode('e4'); const node = dom.createElement('div'); node.className = 'node'; ml.appendChild(node); node.appendChild(t);
  assert.equal(relevantRecords([rec('characterData', t)], { board }), true);
  assert.equal(relevantRecords([rec('characterData', t)], { board: null }), true);
  const clk = dom.createElement('div'); clk.className = 'clock-component clock-top'; dom.body.appendChild(clk);
  const ct = dom.createTextNode('1:00'); clk.appendChild(ct);
  assert.equal(isClockNode(ct), true);
  assert.equal(relevantRecords([rec('characterData', ct)], { board }), false);
  const ad = dom.createElement('div'); dom.body.appendChild(ad);
  assert.equal(relevantRecords([rec('attributes', ad), rec('childList', ad, { addedNodes: [dom.createElement('span')] })], { board }), false);
  const newBoard = dom.makeBoard(); // board replaced (SPA navigation): a childList record elsewhere that adds a board is relevant
  assert.equal(relevantRecords([rec('childList', dom.body, { addedNodes: [newBoard] })], { board }), true);
  assert.equal(relevantRecords('not-an-array'), true); // fail open
});

// ---- guard primitives ----------------------------------------------------------------------------------------------
test('coalescer: throttles, never re-enters, survives errors, flush/stop', () => {
  const clock = createClock(); let runs = 0, depth = 0, maxDepth = 0; const errs = [];
  let co;
  co = createCoalescer({ delay: 100, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onError: (e) => errs.push(e.message), run: () => {
    runs++; depth++; maxDepth = Math.max(maxDepth, depth);
    co.request(); co.request(); // work that re-requests itself (a feedback loop) => deferred, not nested
    if (runs === 2) throw new Error('boom');
    depth--;
  } });
  for (let i = 0; i < 1000; i++) co.request();
  assert.equal(runs, 0);
  clock.advance(100); assert.equal(runs, 1);
  clock.advance(100); assert.equal(runs, 2); assert.deepEqual(errs, ['boom']); depth = 0;
  clock.advance(1000); assert.equal(runs, 12, 'a self-requesting job runs once per window, not in a tight loop');
  assert.equal(maxDepth, 1);
  co.stop(); clock.advance(1000); assert.equal(runs, 12);
});

test('watchdog: trips on consecutive over-budget ticks and on sustained duty, only once, then stops running work', () => {
  let t = 0; const trips = [];
  const wd = createWatchdog({ budgetMs: 50, strikes: 3, now: () => t, onTrip: (r) => trips.push(r) });
  const slow = (ms) => () => { t += ms; };
  wd.measure(slow(60)); wd.measure(slow(10)); wd.measure(slow(60)); wd.measure(slow(60));
  assert.equal(trips.length, 0, 'streak was broken by a fast tick');
  wd.measure(slow(60)); assert.equal(trips.length, 1); assert.equal(wd.tripped, true);
  let ran = false; wd.measure(() => { ran = true; }); assert.equal(ran, false);
  t = 0; const trips2 = [];
  const wd2 = createWatchdog({ budgetMs: 1000, windowMs: 1000, dutyMs: 400, now: () => t, onTrip: (r) => trips2.push(r) });
  for (let i = 0; i < 10; i++) { wd2.measure(() => { t += 50; }); t += 50; }
  assert.equal(trips2.length, 1, 'cheap-but-constant work (50% duty) trips the duty rule');
  const wd3 = createWatchdog({ now: () => t, onTrip() { throw new Error('bad onTrip'); } });
  assert.doesNotThrow(() => wd3.trip('x'));
  assert.equal(wd3.measure(() => 1), undefined, 'tripped => measure is a no-op');
});

test('backoff is capped and exhausts', () => {
  const b = createBackoff({ base: 100, factor: 2, max: 500, attempts: 5 });
  assert.deepEqual([b.next(), b.next(), b.next(), b.next(), b.next(), b.next()], [100, 200, 400, 500, 500, null]);
  b.reset(); assert.equal(b.next(), 100);
});

test('turn controller: opponent turn clears once, not per mutation; failing analysis is retried with backoff then abandoned', async () => {
  let clears = 0, calls = 0, t = 0; const errs = [];
  const timers = []; let state = { userTurn: false, fen: 'A' };
  const c = createTurnController({ getState: () => state, analyze: async () => { calls++; throw new Error('engine down'); }, onArrow() {}, onClear: () => clears++,
    delay: 0, setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer() {}, onError: (e) => errs.push(e), now: () => t });
  for (let i = 0; i < 500; i++) c.notify();
  assert.equal(clears, 1, 'onClear once while it stays the opponent\'s turn');
  state = { userTurn: true, fen: 'B' };
  for (let round = 0; round < 40; round++) {
    c.notify(); while (timers.length) timers.shift()(); await tick();
    t += 500 * 2 ** Math.min(round, 4);
  }
  assert.ok(calls <= 4, `analysis attempts for one position are capped, got ${calls}`);
  state = { userTurn: true, fen: 'C' }; c.notify(); while (timers.length) timers.shift()(); await tick();
  assert.equal(calls, 5, 'a new position gets a fresh attempt');
});

// ---- watchdog end-to-end -------------------------------------------------------------------------------------------
test('watchdog switches ChessMate off for the tab with a notice when ticks keep overrunning', async () => {
  let cost = 0;
  const { dom, clock, page } = await boot({ onQuery: () => { cost += 80; }, watchdog: { now: () => cost, budgetMs: 100, strikes: 3 } });
  // each tick does several querySelector* calls (~80ms "cost" each) => over budget
  for (let i = 0; i < 20 && dom.observers.size; i++) { page.board.className = `board c${i}`; await tick(); clock.advance(130); await tick(); }
  assert.equal(dom.observers.size, 0, 'observer disconnected');
  assert.equal(panelOf(dom), null, 'panel removed');
  const notice = dom.doc.querySelector('[data-chessmate-notice]');
  assert.ok(notice && /paused on this tab/.test(notice.textContent));
  const q = dom.queries;
  page.board.className = 'board zzz'; await tick(); await settle(clock, 1000);
  assert.equal(dom.queries, q, 'no further work after trip');
});

// ---- adversarial inputs --------------------------------------------------------------------------------------------
test('huge move list (3000 plies of garbage) is read in bounded time and does not throw', () => {
  const dom = createDom();
  const page = dom.makeLivePage({ moveListEmpty: false, moves: Array.from({ length: 3000 }, (_, i) => (i % 2 ? 'Nf6' : 'Nf3')) });
  const t0 = performance.now();
  const s = readState(page.board, dom.doc);
  assert.ok(performance.now() - t0 < 1500, `readState took ${performance.now() - t0}ms`);
  assert.ok(Array.isArray(s.moves));
});

test('findMovePath on an unattributable position and tracker.observe with empty move list stay cheap', () => {
  const t0 = performance.now();
  const r = findMovePath('r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2PBPN2/PP1N1PPP/R2QK2R w KQ - 0 9', '8/8/8/8/8/8/8/K6k w - - 0 1', 2);
  assert.equal(r, null);
  assert.ok(performance.now() - t0 < 2000);
  const tr = createBlunderTracker({ peek: () => null, request: async () => { throw new Error('x'); }, setTimer: () => 1, clearTimer() {} });
  const fen = 'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR w KQkq - 0 1';
  const t1 = performance.now();
  for (let i = 0; i < 20000; i++) tr.observe({ fen, moves: [], orient: 'w' });
  assert.ok(performance.now() - t1 < 1000);
});

test('engine failure (Worker blocked): bounded retries, no loop, page keeps working', async () => {
  const dom = createDom(); const clock = createClock();
  content.__resetEngine(); workerMode = 'throw'; workersCreated = 0;
  globalThis.MutationObserver = dom.MutationObserver;
  const page = dom.makeLivePage();
  content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc: { pathname: '/game/1' } });
  for (let i = 0; i < 300; i++) { // 60s of irrelevant-FEN but relevant (board child) mutations
    const h = dom.createElement('div'); h.className = 'highlight'; page.board.appendChild(h); await tick(); clock.advance(200); await tick(); h.remove();
  }
  assert.ok(workersCreated <= 4, `Worker creation attempts bounded, got ${workersCreated}`);
  assert.equal(dom.runaway, false);
  assert.ok(dom.observers.size === 1, 'still observing');
  workerMode = 'ok';
});

test('storage failures (throwing, rejecting, missing, onChanged storm) never throw, loop or write', async () => {
  const unhandled = []; const h = (e) => unhandled.push(e); process.on('unhandledRejection', h);
  let sets = 0;
  const variants = [
    { get: async () => { throw new Error('storage unavailable (incognito)'); }, set: async () => { sets++; throw new Error('x'); } },
    { get: () => { throw new Error('sync throw'); }, set() { sets++; throw new Error('x'); } },
    undefined, null, {},
  ];
  for (const storage of variants) {
    const { dom, clock } = await boot({ storage });
    await settle(clock, 500);
    assert.equal(dom.runaway, false);
  }
  // onChanged listeners: storm of events must not write to storage
  let listeners = [];
  const api = { runtime: globalThis.chrome.runtime, storage: { local: { get: async () => ({}), set: async () => { sets++; } }, onChanged: { addListener: (f) => listeners.push(f) } } };
  const dom = createDom(); const clock = createClock(); globalThis.MutationObserver = dom.MutationObserver; dom.makeLivePage();
  content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, chromeApi: api, storage: api.storage.local, loc: { pathname: '/play/computer' } });
  for (let i = 0; i < 2000; i++) for (const l of listeners) l({ 'chessmate.mode': { newValue: ['orthodox', 'aggressive', 'bogus'][i % 3] }, 'chessmate.blunderAlerts': { newValue: i % 2 === 0 } }, 'local');
  await settle(clock, 300);
  assert.equal(sets, 0, 'onChanged never writes storage');
  await tick(); process.off('unhandledRejection', h);
  assert.deepEqual(unhandled, [], 'no unhandled rejections');
});

test('messaging failure (extension context invalidated): no throw', async () => {
  const save = globalThis.chrome.runtime.sendMessage;
  globalThis.chrome.runtime.sendMessage = () => { throw new Error('Extension context invalidated.'); };
  try { const { dom } = await boot(); assert.equal(dom.runaway, false); } finally { globalThis.chrome.runtime.sendMessage = save; }
});

// ---- fair-play warning for live games -------------------------------------------------------------------------------
test('isLiveGameVsPerson URL classification', () => {
  const live = ['/game/188498952154', '/game/live/188498952154', '/game/daily/123', '/live', '/live/', '/live/game/55'];
  const not = ['/play/computer', '/play/computer/', '/analysis', '/analysis/game/live/123', '/puzzles/rated', '/puzzles', '/game/review/123', '/learn', '/', '/members', '/play/online', '/game/archive/123', '/practice/lessons'];
  for (const p of live) assert.equal(isLiveGameVsPerson({ pathname: p }), true, p);
  for (const p of not) assert.equal(isLiveGameVsPerson({ pathname: p }), false, p);
  assert.equal(isLiveGameVsPerson(undefined), false);
  assert.equal(isLiveGameVsPerson({}), false);
});

test('live game page: widget has no red warning by default; opt-in chessmate.liveWarning shows warning (no dismiss, survives opp turn), never on /play/computer', async () => {
  // Default OFF: widget is clean on a live game page
  const def = await boot();
  const defWarn = panelOf(def.dom).children.find((c) => c.getAttribute('data-chessmate-warning'));
  assert.ok(!defWarn || defWarn.style.display === 'none', 'default: no red live-game warning in widget');
  assert.equal(panelOf(def.dom).style.display, 'block');
  assert.ok(!panelOf(def.dom).textContent.includes(LIVE_WARNING_TEXT));
  def.dom.movePiece('c2', 'c4'); await settle(def.clock, 500);
  assert.ok(!defWarn || defWarn.style.display === 'none', 'default: stays hidden on opponent turn');

  // Opt-in ON: live game vs person shows prominent warning in panel
  const optStorage = { get: async (k) => ({ [k]: k === LIVE_WARNING_KEY ? true : undefined }), set: async () => {} };
  const { dom, clock } = await boot({ storage: optStorage });
  const warn = panelOf(dom).children.find((c) => c.getAttribute('data-chessmate-warning'));
  assert.ok(warn, 'warning element in the panel');
  assert.ok(warn.textContent.includes(LIVE_WARNING_TEXT));
  assert.equal(warn.style.display, 'block');
  assert.equal(warn.getAttribute('role'), 'alert');
  assert.equal(panelOf(dom).style.display, 'flex');
  assert.equal([...panelOf(dom).querySelectorAll('button, [role="button"]')].filter((b) => /dismiss|close|hide/i.test(b.textContent)).length, 0);
  // opponent's turn (panel cleared): the warning stays
  dom.movePiece('c2', 'c4'); await settle(clock, 500);
  assert.notEqual(panelOf(dom).style.display, 'none');
  assert.equal(warn.style.display, 'block');
  // computer game: no warning even when opt-in is enabled
  const c = await boot({ loc: { pathname: '/play/computer' }, storage: optStorage });
  const p = panelOf(c.dom);
  assert.ok(!p || !p.children.find((x) => x.getAttribute('data-chessmate-warning') && x.style.display !== 'none'));
});

test('SPA navigation: warning stays off by default; when enabled it follows live URLs only', async () => {
  // Default OFF across SPA transitions
  const locDef = { pathname: '/play/computer' };
  const def = await boot({ loc: locDef });
  const defWarnEl = () => panelOf(def.dom)?.children.find((c) => c.getAttribute('data-chessmate-warning'));
  assert.ok(!defWarnEl() || defWarnEl().style.display === 'none');
  locDef.pathname = '/game/live/777'; def.page.board.className = 'board x'; await tick(); await settle(def.clock, 400);
  assert.ok(!defWarnEl() || defWarnEl().style.display === 'none');

  // Opt-in ON: appears on /game/live/777, disappears on /analysis
  const optStorage = { get: async (k) => ({ [k]: k === LIVE_WARNING_KEY ? true : undefined }), set: async () => {} };
  const loc = { pathname: '/play/computer' };
  const { dom, clock, page } = await boot({ loc, storage: optStorage });
  const warnEl = () => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-warning'));
  assert.ok(!warnEl() || warnEl().style.display === 'none');
  loc.pathname = '/game/live/777'; page.board.className = 'board x'; await tick(); await settle(clock, 400);
  assert.equal(warnEl().style.display, 'block');
  loc.pathname = '/analysis'; page.board.className = 'board y'; await tick(); await settle(clock, 400);
  assert.equal(warnEl().style.display, 'none');
});

test('liveWarning: storage.onChanged toggles immediately (user & opp turn), anti-flash startup guard, and liveWarningTouched race guard', async () => {
  // 1) Anti-flash startup guard: pending storage hides warning until resolved; resolves true -> shows cleanly; resolves false -> zero flash
  let resolveLive;
  const listeners = [];
  const slowStorage = {
    get: (k) => (k === LIVE_WARNING_KEY ? new Promise((r) => { resolveLive = r; }) : Promise.resolve({})),
    set: async () => {},
  };
  const api = {
    runtime: globalThis.chrome.runtime,
    storage: { local: slowStorage, onChanged: { addListener: (fn) => listeners.push(fn) } },
  };
  content.__resetEngine();
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  dom.makeLivePage();
  const w = content.start(dom.doc, {
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
    loc: { pathname: '/game/live/801' }, chromeApi: api, storage: slowStorage,
  });
  await settle(clock, 500);
  const warnEl = () => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-warning'));
  assert.ok(!warnEl() || warnEl().style.display === 'none', 'anti-flash: hidden while loadLiveWarning pending');
  resolveLive({ [LIVE_WARNING_KEY]: true });
  await tick();
  assert.equal(warnEl().style.display, 'block', 'shows once loadLiveWarning resolves true');

  // Toggle OFF via storage.onChanged -> hides immediately on user turn
  for (const fn of listeners) fn({ [LIVE_WARNING_KEY]: { newValue: false } }, 'local');
  await tick();
  assert.equal(warnEl().style.display, 'none', 'onChanged false hides warning immediately');
  assert.equal(panelOf(dom).style.display, 'block');

  // Opponent turn: toggling ON shows warning immediately, toggling OFF hides it
  dom.movePiece('c2', 'c4'); await settle(clock, 500);
  for (const fn of listeners) fn({ [LIVE_WARNING_KEY]: { newValue: true } }, 'local');
  await tick();
  assert.equal(warnEl().style.display, 'block', 'onChanged true shows warning on opponent turn');
  for (const fn of listeners) fn({ [LIVE_WARNING_KEY]: { newValue: false } }, 'local');
  await tick();
  assert.equal(warnEl().style.display, 'none', 'onChanged false hides warning on opponent turn');
  w.stop();

  // 2) liveWarningTouched race guard: stale initial loadLiveWarning resolving false does NOT overwrite onChanged true
  let resolveSlowFalse;
  const raceListeners = [];
  const raceStorage = {
    get: (k) => (k === LIVE_WARNING_KEY ? new Promise((r) => { resolveSlowFalse = r; }) : Promise.resolve({})),
    set: async () => {},
  };
  const raceApi = {
    runtime: globalThis.chrome.runtime,
    storage: { local: raceStorage, onChanged: { addListener: (fn) => raceListeners.push(fn) } },
  };
  const domRace = createDom();
  const clockRace = createClock();
  globalThis.MutationObserver = domRace.MutationObserver;
  domRace.makeLivePage();
  const wRace = content.start(domRace.doc, {
    setTimer: clockRace.setTimer, clearTimer: clockRace.clearTimer, now: clockRace.now,
    loc: { pathname: '/game/live/802' }, chromeApi: raceApi, storage: raceStorage,
  });
  await settle(clockRace, 500);
  for (const fn of raceListeners) fn({ [LIVE_WARNING_KEY]: { newValue: true } }, 'local');
  await tick();
  const raceWarn = () => panelOf(domRace)?.children.find((c) => c.getAttribute('data-chessmate-warning'));
  assert.equal(raceWarn().style.display, 'block');
  resolveSlowFalse({ [LIVE_WARNING_KEY]: false });
  await tick();
  assert.equal(raceWarn().style.display, 'block', 'stale loadLiveWarning must not clobber liveWarningTouched');
  wRace.stop();
});

test('move rows mounted outside the known move-list containers still trigger a re-read', async () => {
  const dom = createDom(); const clock = createClock(); globalThis.MutationObserver = dom.MutationObserver;
  dom.body.appendChild(dom.makeBoard()); let n = 0;
  watchBoard({ doc: dom.doc, delay: 120, setTimer: clock.setTimer, clearTimer: clock.clearTimer, attach() {}, notify: () => { n++; } });
  n = 0;
  const wrap = dom.createElement('div'); wrap.className = 'weird-container';
  const row = dom.createElement('div'); row.className = 'move'; const nd = dom.createElement('div'); nd.className = 'node-highlight-content'; nd.textContent = 'c4'; row.appendChild(nd); wrap.appendChild(row);
  dom.body.appendChild(wrap); await tick(); clock.advance(120);
  assert.equal(n, 1);
});

test('content.js: opponent blunder past move 1 (fullmove > 1) shows opp banner and emphasises best-move arrow', async () => {
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const page = dom.makeLivePage({ moveListEmpty: true });
  const evals = {
    // after 1.d4 e5 2.Nf3 (black to move): ~0
    'rnbqkbnr/pppp1ppp/8/4p3/3P4/5N2/PPP1PPPP/RNBQKB1R b': { evalCp: 0, best: { from: 'b8', to: 'c6', promotion: null }, lines: [] },
    // after 2...Qg5?? (white to move, fullmove 3): +500 for white, best Bxg5 (or Nxg5)
    'rnb1kbnr/pppp1ppp/8/4p1q1/3P4/5N2/PPP1PPPP/RNBQKB1R w': { evalCp: 500, best: { from: 'c1', to: 'g5', promotion: null }, lines: [{ best: { from: 'c1', to: 'g5', promotion: null }, evalCp: 500, pv: ['c1g5'] }] },
  };
  const keyOf = (f) => { const p = f.split(' '); return `${p[0]} ${p[1]}`; };
  content.__resetEngine(Promise.resolve({
    analyze: async (fen) => evals[keyOf(fen)] || { evalCp: 20, best: { from: 'd2', to: 'd4', promotion: null }, lines: [] },
    stop() {}, dispose() {},
  }));
  try {
    content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc: { pathname: '/play/computer' } });
    await settle(clock, 600);
    // 1. d4 e5 2. Nf3 (activates /play/computer once moves appear and establishes baseline)
    dom.movePiece('d2', 'd4'); page.addMove('d4');
    dom.movePiece('e7', 'e5'); page.addMove('e5');
    dom.movePiece('g1', 'f3'); page.addMove('Nf3');
    await tick(); await settle(clock, 800);
    // 2... Qg5?? (opponent blunder on move 2 -> fullmove 3!)
    dom.movePiece('d8', 'g5'); page.addMove('Qg5');
    await tick(); await settle(clock, 1200);
    const banner = dom.doc.querySelector('[data-chessmate-banner]');
    assert.equal(banner?.getAttribute('data-chessmate-banner'), 'opp');
    assert.match(banner?.textContent || '', /Opponent blundered.*Bxg5/);
    const arrow = dom.doc.querySelector('[data-chessmate-arrow]');
    const line = arrow?.children?.[0];
    assert.equal(line?.getAttribute('stroke-width'), '4', 'arrow must be emphasised even when fullmove > 1');
  } finally {
    content.__resetEngine();
  }
});
