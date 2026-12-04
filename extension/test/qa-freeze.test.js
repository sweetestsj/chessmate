// QA (issue #20, PR #21): adversarial tests for the tab-freeze guard + live-game fair-play warning.
// Uses the fake DOM semantics from fakedom.js (setAttribute ALWAYS queues a record). Tests marked `todo` document
// confirmed defects in src/ (they are reported on the PR, not fixed here) and do not fail the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDom, createClock, tick } from './fakedom.js';
import { relevantRecords, isOwnNode, createWatchdog, isLiveGameVsPerson, LIVE_WARNING_TEXT } from '../src/guard.js';
import { watchBoard, readState, moveText } from '../src/turn.js';
import { createPanel } from '../src/panel.js';
import { showBlunderMarks, clearBlunderMarks, updateArrow, removeArrow } from '../src/overlay.js';
import { createEngine } from '../src/engine.js';

// ---- harness -------------------------------------------------------------------------------------------------------
let workersCreated = 0;
let workerMode = 'ok'; // ok | throw | silent | none | garbage | postThrows
globalThis.chrome = { runtime: { getURL: (p) => p, sendMessage: async () => ({ text: 'Develop a piece.', source: 'llm' }) } };
globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
globalThis.Worker = class {
  constructor() { workersCreated++; if (workerMode === 'throw') throw new Error('Worker blocked by CSP'); }
  postMessage(s) {
    if (workerMode === 'silent') return;
    if (workerMode === 'postThrows') throw new Error('worker crashed');
    const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
    if (workerMode === 'garbage') { say('???'); say(42); return; }
    if (s === 'uci') say('uciok'); else if (s === 'isready') say('readyok');
    else if (s.startsWith('go')) {
      if (workerMode === 'none') { say('bestmove (none)'); return; }
      say('info depth 10 multipv 1 score cp 30 pv e2e4 e7e5'); say('bestmove e2e4');
    }
  }
  terminate() {}
};
const content = await import('../src/content.js');
const realSetTimeout = globalThis.setTimeout;

async function settle(clock, ms = 1000, step = 40) { for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); } }
async function boot({ moves = [], loc = { pathname: '/game/188498952154' }, storage, watchdog, onQuery, chromeApi, mode = 'ok', page: mk } = {}) {
  content.__resetEngine();
  workerMode = mode; workersCreated = 0;
  const dom = createDom({ onQuery });
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;
  const page = dom.makeLivePage({ moveListEmpty: !moves.length, moves });
  const watcher = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc, storage, watchdog, chromeApi });
  await settle(clock, 1500);
  return { dom, clock, page, watcher, loc };
}
const panelOf = (dom) => dom.doc.querySelector('[data-chessmate-panel]');
const warnOf = (dom) => panelOf(dom)?.children.find((c) => c.getAttribute('data-chessmate-warning'));
const rec = (type, target, extra = {}) => ({ type, target, addedNodes: [], removedNodes: [], ...extra });
const SHUTTLE = [['g1', 'f3', 'Nf3'], ['g8', 'f6', 'Nf6'], ['f3', 'g1', 'Ng1'], ['f6', 'g8', 'Ng8']];

// ---- mutation storms -----------------------------------------------------------------------------------------------
test('relevantRecords: 100k irrelevant records are cheap; one relevant record among the first 500 is found', () => {
  const dom = createDom(); const board = dom.makeBoard(); dom.body.appendChild(board);
  const ad = dom.createElement('div'); dom.body.appendChild(ad);
  const recs = Array.from({ length: 100000 }, () => rec('attributes', ad));
  const t0 = performance.now();
  assert.equal(relevantRecords(recs, { board }), false);
  assert.ok(performance.now() - t0 < 500, `took ${performance.now() - t0}ms`);
  recs[250] = rec('attributes', board.children[3]);
  assert.equal(relevantRecords(recs, { board }), true);
});

test('BUG probe: a board move after >500 irrelevant records in the SAME delivery is ignored (relevantRecords scans only 500)', { todo: 'defect: guard.js:57 `i < 500` cap drops later relevant records' }, () => {
  const dom = createDom(); const board = dom.makeBoard(); dom.body.appendChild(board);
  const ad = dom.createElement('div'); dom.body.appendChild(ad);
  const recs = Array.from({ length: 2000 }, () => rec('attributes', ad));
  recs.push(rec('attributes', board.children[3]));
  assert.equal(relevantRecords(recs, { board }), true, 'piece move at index 2000 must still trigger a re-read');
});

test('BUG probe: board added as the 21st+ node of a single childList record is ignored (slice(0,20))', { todo: 'defect: guard.js:69 `.slice(0, 20)` can skip the board' }, () => {
  const dom = createDom(); const cur = dom.makeBoard(); dom.body.appendChild(cur);
  const added = Array.from({ length: 30 }, () => dom.createElement('div'));
  const nb = dom.makeBoard(); added[25] = nb;
  assert.equal(relevantRecords([rec('childList', dom.body, { addedNodes: added })], { board: cur }), true);
});

test('watchBoard: huge batches and nested subtree insertions are coalesced and bounded', async () => {
  const dom = createDom(); const clock = createClock(); globalThis.MutationObserver = dom.MutationObserver;
  const board = dom.makeBoard(); dom.body.appendChild(board);
  let notifies = 0;
  watchBoard({ doc: dom.doc, delay: 120, setTimer: clock.setTimer, clearTimer: clock.clearTimer, attach() {}, notify: () => { notifies++; } });
  notifies = 0;
  // 3000 irrelevant nodes each with a deep (60) subtree, appended away from the board (ad area)
  const ad = dom.createElement('div'); dom.body.appendChild(ad);
  await tick(); clock.advance(500); notifies = 0;
  const t0 = performance.now();
  for (let i = 0; i < 3000; i++) { let n = dom.createElement('div'); const top = n; for (let d = 0; d < 60; d++) { const c = dom.createElement('span'); n.appendChild(c); n = c; } ad.appendChild(top); }
  await tick(); clock.advance(1000); await tick();
  assert.ok(performance.now() - t0 < 5000, `storm took ${performance.now() - t0}ms`);
  assert.equal(notifies, 0, 'ad subtree storm never triggers board work');
  // 100k attribute records on pieces => exactly one tick
  for (let i = 0; i < 100000; i++) board.children[i % 32].setAttribute('class', `piece wp square-1${(i % 8) + 1}`);
  await tick(); clock.advance(120); await tick();
  assert.equal(notifies, 1);
  // nested subtree inserted INTO the board (relevant) => still one tick
  let n = dom.createElement('div'); const top = n; for (let d = 0; d < 500; d++) { const c = dom.createElement('div'); n.appendChild(c); n = c; }
  board.appendChild(top); await tick(); clock.advance(120); await tick();
  assert.equal(notifies, 2);
});

test('storm of 20000 piece mutations through the whole extension: coalesced, no runaway, panel intact', async () => {
  const { dom, clock, page } = await boot();
  dom.deliveries = 0; const q0 = dom.queries;
  for (let i = 0; i < 20000; i++) dom.pieces.a2.setAttribute('class', `piece wp square-1${2 + (i % 2)}`);
  await tick(); await settle(clock, 600);
  assert.equal(dom.runaway, false);
  assert.ok(dom.deliveries < 10, `deliveries ${dom.deliveries}`);
  assert.ok(dom.queries - q0 < 60, `bounded work for one storm, got ${dom.queries - q0} queries`);
  assert.ok(panelOf(dom)); assert.equal(dom.observers.size, 1);
  void page;
});

// ---- move list shapes ----------------------------------------------------------------------------------------------
test('empty move list: readState + boot do not throw, user (white) turn analysed, panel shown', async () => {
  const { dom, page } = await boot({ moves: [] });
  const s = readState(page.board, dom.doc);
  assert.deepEqual(s.moves, []); assert.equal(typeof s.fen, 'string');
  assert.equal(panelOf(dom).style.display !== 'none', true);
});

test('huge move list: 5000 nested nodes read in bounded time; 5000 mixed-garbage nodes do not throw', () => {
  const dom = createDom();
  const page = dom.makeLivePage({ moveListEmpty: true });
  const mk = (txt, i) => {
    const row = dom.createElement('div'); row.className = 'move';
    const node = dom.createElement('div'); node.className = 'node white';
    const inner = dom.createElement('span'); inner.className = 'node-highlight-content';
    const fig = dom.createElement('span'); if (i % 3 === 0) fig.setAttribute('data-figurine', 'N');
    inner.appendChild(fig); inner.append(txt); node.appendChild(inner); row.appendChild(node); page.ml.appendChild(row);
  };
  for (let i = 0; i < 5000; i++) mk(i % 2 ? 'Nf6' : 'f3', i);
  let t0 = performance.now();
  const s = readState(page.board, dom.doc);
  assert.ok(performance.now() - t0 < 3000, `readState ${performance.now() - t0}ms`);
  assert.ok(Array.isArray(s.moves));
  const garbage = ['', '   ', '\u0000', '<script>alert(1)</script>', '😀', '\u202Ee4', '1.', '0-1', '--', 'e4'.repeat(50000), '\n\t', 'O-O-O-O', '﹣', '½-½', null];
  const page2 = dom.makeLivePage({ moveListEmpty: true });
  garbage.forEach((g, i) => mk(g === null ? '' : g, i + 1));
  assert.doesNotThrow(() => readState(page2.board, dom.doc));
  for (const g of garbage) { const n = dom.createElement('div'); n.textContent = g === null ? '' : g; assert.equal(typeof moveText(n), 'string'); }
});

test('garbage move text in a live page: extension keeps running, no loop, no unhandled rejection', async () => {
  const unhandled = []; const h = (e) => unhandled.push(e); process.on('unhandledRejection', h);
  const { dom, clock, page } = await boot();
  for (const g of ['???', '', '🙂🙂', 'e4e4e4', '<img src=x onerror=1>', 'Zz9', '0-0-0']) { page.addMove(g); await tick(); await settle(clock, 300); }
  assert.equal(dom.runaway, false); assert.equal(dom.observers.size, 1);
  await tick(); process.off('unhandledRejection', h); assert.deepEqual(unhandled, []);
});

// ---- board removed / replaced / SPA / flipped ----------------------------------------------------------------------
test('board replaced mid-storm: attaches to the new board only, old overlay gone, no runaway', async () => {
  const { dom, clock, page, watcher } = await boot();
  for (let i = 0; i < 300; i++) dom.pieces.a2.setAttribute('class', 'piece wp square-12');
  const old = page.board; const nb = dom.makeBoard(); nb.setAttribute('id', 'new');
  old.parentNode.removeChild(old); page.layout.appendChild(nb);
  for (let i = 0; i < 300; i++) nb.children[0].setAttribute('class', 'piece wr square-11');
  await tick(); await settle(clock, 800);
  assert.equal(watcher.board, nb);
  assert.equal(old.querySelectorAll('[data-chessmate-overlay]').length, 0, 'old board has no overlay');
  assert.equal(dom.runaway, false); assert.ok(panelOf(dom));
});

test('SPA navigation: whole page removed (no board), then a new page: watcher detaches then re-attaches; nothing throws', async () => {
  const { dom, clock, page, watcher } = await boot();
  const parts = [...dom.body.childNodes]; parts.forEach((p) => p.remove());
  await tick(); await settle(clock, 500);
  assert.equal(watcher.board, null); assert.equal(dom.runaway, false);
  for (let i = 0; i < 100; i++) { const d = dom.createElement('div'); dom.body.appendChild(d); d.remove(); }
  await settle(clock, 300);
  const page2 = dom.makeLivePage(); await tick(); await settle(clock, 600);
  assert.equal(watcher.board, page2.board); assert.equal(dom.runaway, false);
  void page;
});

test('watcher.stop(): further mutations cause no work and no throw', async () => {
  const { dom, clock, watcher, page } = await boot();
  watcher.stop(); const q = dom.queries;
  page.board.setAttribute('class', 'board z'); dom.body.appendChild(dom.makeBoard());
  await tick(); await settle(clock, 500);
  assert.equal(dom.queries, q); assert.doesNotThrow(() => watcher.check());
});

test('flipped board (black at bottom) with and without moves: no loop, arrow overlay is ours, idle is quiet', async () => {
  for (const moves of [[], ['e4']]) {
    const { dom, clock, page } = await boot({ moves });
    page.board.className = 'board flipped'; await tick(); await settle(clock, 1500);
    assert.equal(dom.runaway, false);
    const before = dom.recordsSeen; await settle(clock, 3000);
    assert.equal(dom.recordsSeen, before, 'nothing of ours mutates the DOM while idle');
    for (const s of ['board', 'board flipped', 'board', 'board flipped']) { page.board.className = s; await tick(); await settle(clock, 300); }
    assert.equal(dom.runaway, false);
  }
});

// ---- engine failure --------------------------------------------------------------------------------------------------
test('engine never answers uciok => timeout path: bounded Worker creation, no runaway, observer alive, warning kept', async () => {
  const unhandled = []; const h = (e) => unhandled.push(e); process.on('unhandledRejection', h);
  globalThis.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, ms === 20000 ? 5 : ms, ...a); // ENGINE_TIMEOUT_MS => 5ms
  try {
    content.__resetEngine(); workerMode = 'silent'; workersCreated = 0;
    const dom = createDom(); const clock = createClock(); globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage();
    const optStorage = { get: async () => ({ 'chessmate.liveWarning': true }), set: async () => {} };
    content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc: { pathname: '/game/live/9' }, storage: optStorage });
    for (let i = 0; i < 120; i++) {
      page.board.setAttribute('class', `board t${i}`); await tick(); clock.advance(300); await new Promise((r) => realSetTimeout(r, 8));
    }
    assert.ok(workersCreated <= 4, `engine rebuilt at most 3 times, got ${workersCreated}`);
    assert.equal(dom.runaway, false); assert.equal(dom.observers.size, 1);
    assert.equal(warnOf(dom).style.display, 'block');
    await tick();
  } finally { globalThis.setTimeout = realSetTimeout; process.off('unhandledRejection', h); workerMode = 'ok'; content.__resetEngine(); }
  assert.deepEqual(unhandled, []);
});

test('createEngine: silent worker => analyze stays pending; dispose() rejects it (AbortError), later analyze rejects', async () => {
  const w = { postMessage() {}, terminate() {}, onmessage: null };
  const eng = createEngine({ workerFactory: () => w });
  const p = eng.analyze('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', { movetime: 10 });
  let state = 'pending'; p.then(() => { state = 'ok'; }, () => { state = 'rejected'; });
  await tick(); assert.equal(state, 'pending');
  eng.dispose(); await tick(); assert.equal(state, 'rejected');
  await assert.rejects(eng.analyze('8/8/8/8/8/8/8/K6k w - - 0 1'), /disposed/);
});

test('engine variants: worker postMessage throws / garbage output / bestmove (none) => no loop, bounded retries, no unhandled rejection', async () => {
  const unhandled = []; const h = (e) => unhandled.push(e); process.on('unhandledRejection', h);
  globalThis.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, ms === 20000 ? 5 : ms, ...a);
  try {
    for (const mode of ['postThrows', 'garbage', 'none', 'throw']) {
      const { dom, clock, page } = await boot({ mode });
      for (let i = 0; i < 40; i++) { page.board.setAttribute('class', `board q${i}`); await tick(); clock.advance(300); await new Promise((r) => realSetTimeout(r, 6)); }
      assert.equal(dom.runaway, false, mode); assert.equal(dom.observers.size, 1, mode);
      assert.ok(workersCreated <= 4, `${mode}: workers ${workersCreated}`);
    }
  } finally { globalThis.setTimeout = realSetTimeout; process.off('unhandledRejection', h); workerMode = 'ok'; content.__resetEngine(); }
  assert.deepEqual(unhandled, []);
});

// ---- storage / messaging failures ------------------------------------------------------------------------------------
test('storage failure variants (pending forever, garbage values, throwing onChanged registration, no runtime): never throw/loop', async () => {
  const unhandled = []; const h = (e) => unhandled.push(e); process.on('unhandledRejection', h);
  let sets = 0;
  const variants = [
    { get: () => new Promise(() => {}), set: async () => { sets++; } },
    { get: async () => ({ 'chessmate.mode': { evil: 1 }, 'chessmate.blunderAlerts': 'maybe', 'chessmate.fairplayDismissed': 7 }), set: async () => { sets++; } },
    { get: async () => null, set: () => { sets++; return null; } },
    { get: 'nope', set: 5 },
    { get: () => Promise.reject(undefined), set: () => Promise.reject(undefined) },
  ];
  for (const storage of variants) {
    const { dom, clock } = await boot({ storage });
    await settle(clock, 400); assert.equal(dom.runaway, false); assert.equal(dom.observers.size, 1);
  }
  const apis = [
    { runtime: globalThis.chrome.runtime, storage: { local: {}, onChanged: { addListener() { throw new Error('ctx invalidated'); } } } },
    { runtime: undefined }, {}, { runtime: { sendMessage: undefined } }, { runtime: null, storage: null },
  ];
  for (const chromeApi of apis) {
    const { dom, clock } = await boot({ chromeApi, storage: undefined }); await settle(clock, 300);
    assert.equal(dom.runaway, false); assert.ok(panelOf(dom), 'panel still works without a usable chrome api');
  }
  await tick(); process.off('unhandledRejection', h);
  assert.deepEqual(unhandled, []); assert.equal(sets, 0, 'reading state never writes storage');
});

test('chrome.runtime.sendMessage variants (throws, rejects, undefined, garbage, never resolves): suggestion still shown, no throw; useAi:false skips messaging', async () => {
  const save = globalThis.chrome.runtime.sendMessage;
  const unhandled = []; const h = (e) => unhandled.push(e); process.on('unhandledRejection', h);
  try {
    let explainMsgs = 0;
    globalThis.chrome.runtime.sendMessage = async (m) => { if (m?.type === 'chessmate:explain') explainMsgs++; return { text: 'x', source: 'llm' }; };
    await boot();
    assert.equal(explainMsgs, 0, 'useAi: false triggers 0 explain messages');
    const aiStorage = { get: async () => ({ 'chessmate.settings': { useAi: true } }) };
    for (const fn of [() => { throw new Error('Extension context invalidated.'); }, async () => { throw new Error('x'); }, async () => undefined, async () => ({ text: 123 }), () => new Promise(() => {}), () => 'str']) {
      globalThis.chrome.runtime.sendMessage = fn;
      const { dom } = await boot({ storage: aiStorage });
      assert.equal(dom.runaway, false); assert.ok(panelOf(dom)); assert.equal(dom.observers.size, 1);
    }
  } finally { globalThis.chrome.runtime.sendMessage = save; process.off('unhandledRejection', h); }
  assert.deepEqual(unhandled, []);
});

// ---- animations / self-triggering --------------------------------------------------------------------------------------
test('SMIL marks/arrow animations and banner re-application: none of our own writes reach the board work (sync + coalesced modes)', async () => {
  for (const delay of [0, 120]) {
    const dom = createDom(); const clock = createClock(); globalThis.MutationObserver = dom.MutationObserver;
    const board = dom.makeBoard(); dom.body.appendChild(board);
    let notifies = 0;
    watchBoard({ doc: dom.doc, delay, setTimer: clock.setTimer, clearTimer: clock.clearTimer, attach() {}, notify: () => { notifies++; } });
    await tick(); clock.advance(500); notifies = 0;
    const panel = createPanel({ doc: dom.doc, getBoard: () => board });
    const opts = { setTimer: clock.setTimer, clearTimer: clock.clearTimer, reducedMotion: false };
    for (let i = 0; i < 300; i++) {
      showBlunderMarks(board, { kind: i % 2 ? 'user' : 'opp', square: 'e4' }, dom.doc, opts);
      updateArrow(board, { from: 'e2', to: 'e4' }, dom.doc, { emphasis: i % 2 === 0, reducedMotion: false });
      panel.setBanner({ kind: i % 2 ? 'user' : 'opp', text: `Blunder ${i % 3}` }); panel.setWarning(i % 5 ? LIVE_WARNING_TEXT : null);
      if (i % 3 === 0) { clearBlunderMarks(board, clock.clearTimer); removeArrow(board); panel.setBanner(null); }
      panel.result('e2e4', { text: 'x', source: 'llm' }); panel.clear(); panel.reposition();
      await tick();
    }
    clock.advance(1000); await tick();
    assert.equal(notifies, 0, `delay=${delay}: own SVG/SMIL/banner writes triggered ${notifies} board ticks`);
    assert.equal(dom.runaway, false);
  }
});

test('own banner / fair-play banner / notice / SMIL <animate> nodes (added, removed, text edited) are never relevant', () => {
  const dom = createDom(); const board = dom.makeBoard(); dom.body.appendChild(board);
  const mkOwn = (attr) => { const e = dom.createElement('div'); e.setAttribute(attr, ''); dom.body.appendChild(e); return e; };
  for (const attr of ['data-chessmate-panel', 'data-chessmate-fairplay', 'data-chessmate-notice']) {
    const e = mkOwn(attr); const kid = dom.createElement('span'); e.appendChild(kid); const t = dom.createTextNode('x'); kid.appendChild(t);
    assert.equal(relevantRecords([rec('childList', dom.body, { addedNodes: [e] }), rec('childList', e, { addedNodes: [kid] }), rec('characterData', t), rec('attributes', kid)], { board }), false, attr);
    e.remove();
    assert.equal(relevantRecords([rec('childList', dom.body, { removedNodes: [e] })], { board }), false, `${attr} removal`);
  }
  const svg = dom.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('data-chessmate-overlay', '1'); board.appendChild(svg);
  const anim = dom.createElementNS('http://www.w3.org/2000/svg', 'animate'); svg.appendChild(anim); anim.remove();
  assert.equal(relevantRecords([rec('childList', svg, { addedNodes: [anim] }), rec('childList', svg, { removedNodes: [anim] })], { board }), false);
  assert.equal(relevantRecords([rec('childList', board, { addedNodes: [svg] }), rec('childList', board, { removedNodes: [svg] })], { board }), false);
  const deep = (() => { let n = dom.createElement('div'); n.setAttribute('data-chessmate-panel', ''); dom.body.appendChild(n); for (let i = 0; i < 100; i++) { const c = dom.createElement('div'); n.appendChild(c); n = c; } return n; })();
  void isOwnNode(deep); // deeper than the walk limit must not throw
  assert.doesNotThrow(() => relevantRecords([rec('attributes', deep)], { board }));
});

test('notice shown by the watchdog does not re-trigger anything and exists exactly once', async () => {
  let cost = 0;
  const { dom, clock, page } = await boot({ onQuery: () => { cost += 80; }, watchdog: { now: () => cost, budgetMs: 100, strikes: 2 } });
  for (let i = 0; i < 30; i++) { page.board.setAttribute('class', `board n${i}`); await tick(); clock.advance(150); await tick(); }
  assert.equal(dom.doc.querySelectorAll('[data-chessmate-notice]').length, 1);
  assert.equal(dom.observers.size, 0); assert.equal(dom.runaway, false);
  assert.equal(page.board.querySelectorAll('[data-chessmate-overlay]').length, 0, 'overlay cleaned up');
});

// ---- watchdog -------------------------------------------------------------------------------------------------------
test('watchdog false-positive check: a normal 40-ply game with 100ms ticking clocks + ad churn never trips', async () => {
  let cost = 0;
  const { dom, clock, page } = await boot({ onQuery: () => { cost += 0.5; }, watchdog: { now: () => cost } }); // virtual cost: 0.5ms/query (readState does 1 query per move node); default budget (60ms) + duty rule
  for (let ply = 0; ply < 40; ply++) {
    const [f, t, san] = SHUTTLE[ply % 4];
    for (let k = 0; k < 20; k++) { // ~2s of 100ms clock ticks before the move
      dom.ticks.topT.textContent = `4:${59 - k}`; dom.ticks.botT.textContent = `4:${58 - k}`; dom.ticks.adT.textContent = `ad${ply}${k}`;
      clock.advance(100); await tick();
    }
    dom.movePiece(f, t); page.addMove(san); await tick(); await settle(clock, 400);
  }
  assert.equal(dom.observers.size, 1, 'still observing: watchdog did not trip');
  assert.equal(dom.doc.querySelector('[data-chessmate-notice]'), null);
  assert.ok(panelOf(dom)); assert.equal(dom.runaway, false);
});

test('watchdog true positives end-to-end: duty rule (cheap but constant) and a throwing tick that keeps overrunning', async () => {
  let cost = 0;
  const a = await boot({ onQuery: () => { cost += 6; }, watchdog: { now: () => cost, budgetMs: 100000, windowMs: 2000, dutyMs: 150 } });
  for (let i = 0; i < 40 && a.dom.observers.size; i++) { a.page.board.setAttribute('class', `board d${i}`); await tick(); a.clock.advance(125); await tick(); }
  assert.equal(a.dom.observers.size, 0, 'duty rule tripped'); assert.ok(a.dom.doc.querySelector('[data-chessmate-notice]'));
  cost = 0;
  const b = await boot({ onQuery: () => { cost += 80; }, watchdog: { now: () => cost, budgetMs: 100, strikes: 3 } });
  b.dom.rect = () => { throw new Error('layout thrash'); }; // reposition() throws inside measure(): error swallowed, still counted
  for (let i = 0; i < 20 && b.dom.observers.size; i++) { b.page.board.setAttribute('class', `board e${i}`); await tick(); b.clock.advance(125); await tick(); }
  assert.equal(b.dom.observers.size, 0);
});

test('a throwing tick (layout error) alone does not kill the observer or trip the watchdog', async () => {
  const { dom, clock, page } = await boot();
  dom.rect = () => { throw new Error('boom'); };
  for (let i = 0; i < 20; i++) { page.board.setAttribute('class', `board x${i}`); await tick(); clock.advance(130); await tick(); }
  assert.equal(dom.observers.size, 1); assert.equal(dom.doc.querySelector('[data-chessmate-notice]'), null);
});

test('trip while analysis and rationale are in flight: panel is not resurrected afterwards', async () => {
  const save = globalThis.chrome.runtime.sendMessage; let release;
  globalThis.chrome.runtime.sendMessage = () => new Promise((r) => { release = r; });
  try {
    let cost = 0, armed = false;
    const aiStorage = { get: async () => ({ 'chessmate.settings': { useAi: true } }) };
    const { dom, clock, page } = await boot({ storage: aiStorage, onQuery: () => { if (armed) cost += 500; }, watchdog: { now: () => cost, budgetMs: 100, strikes: 1 } });
    armed = true; page.board.setAttribute('class', 'board trip'); await tick(); await settle(clock, 400);
    assert.equal(dom.observers.size, 0, 'tripped'); assert.equal(panelOf(dom), null);
    assert.equal(typeof release, 'function', 'AI request was in flight');
    release({ text: 'late answer', source: 'llm' });
    await settle(clock, 500);
    assert.equal(panelOf(dom), null, 'late rationale must not rebuild the panel');
  } finally { globalThis.chrome.runtime.sendMessage = save; }
});

// ---- live-game warning -----------------------------------------------------------------------------------------------
test('isLiveGameVsPerson URL matrix (casing, trailing slash, subpaths, odd inputs)', () => {
  const live = ['/game/123', '/game/123/', '/GAME/LIVE/123', '/Game/Live/9876543210', '/game/live/123/', '/game/daily/5', '/live', '/LIVE', '/live/', '/live/game/55', '/game/123abc'];
  const not = ['/play/computer', '/PLAY/Computer', '/play/computer/', '/play/computer/stockfish', '/analysis', '/Analysis/game/live/1', '/analysis/live/1', '/puzzles', '/Puzzles/rated',
    '/puzzles/daily', '/game/review/123', '/game/live/123/review', '/game/live/123/analysis', '/game/archive/1', '/learn', '/learn/lessons/1', '/', '', '/members', '/games/archive', '/game', '/game/', '/game/live', '/game/abc', '/practice', '/explorer'];
  for (const p of live) assert.equal(isLiveGameVsPerson({ pathname: p }), true, p);
  for (const p of not) assert.equal(isLiveGameVsPerson({ pathname: p }), false, p);
  // query strings / hashes are not part of pathname, but must not matter even if a caller passes them along
  assert.equal(isLiveGameVsPerson({ pathname: '/game/live/1', search: '?analysis=1', hash: '#/play/computer' }), true);
  assert.equal(isLiveGameVsPerson({ pathname: '/play/computer', search: '?game=live/1', hash: '#/game/123' }), false);
  for (const bad of [null, undefined, 0, 'x', {}, { pathname: null }, { pathname: 42 }, { pathname: { toString: () => '/game/1' } }, []]) assert.doesNotThrow(() => isLiveGameVsPerson(bad));
});

test('start() with a location whose pathname getter throws: boots fail-closed (no suggestion/warning/engine) on static board, activates without warning when active signals appear', async () => {
  const loc = { get pathname() { throw new Error('nope'); } };
  const { dom, clock, page } = await boot({ loc });
  const p = panelOf(dom);
  assert.ok(p && p.style.display !== 'none', 'compact control bar stays visible with a board');
  assert.equal(p.getAttribute('data-chessmate-state'), 'bar');
  assert.equal(p.children.find((c) => c.getAttribute('data-chessmate-move') !== null)?.style.display, 'none');
  assert.equal(p.children.find((c) => c.getAttribute('data-chessmate-body') !== null)?.style.display, 'none');
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none');
  assert.equal(workersCreated, 0, 'no Stockfish loaded when inactive');
  assert.equal(dom.runaway, false);
  // Active signals appear (e.g. move played + user turn): activates safely without warning or crash
  page.board.className = 'board flipped';
  dom.movePiece('e2', 'e4'); page.addMove('e4'); await tick(); await settle(clock, 1200);
  assert.ok(panelOf(dom) && panelOf(dom).style.display !== 'none', 'activates when active signals present');
  assert.ok(!warnOf(dom) || warnOf(dom).style.display === 'none');
  assert.equal(dom.runaway, false);
});

test('warning is non-collapsible and non-dismissable: survives collapse, clear, banner on/off, results; control-free', () => {
  const dom = createDom(); const board = dom.makeBoard(); dom.body.appendChild(board);
  const panel = createPanel({ doc: dom.doc, getBoard: () => board });
  panel.setWarning(LIVE_WARNING_TEXT);
  const root = dom.doc.querySelector('[data-chessmate-panel]');
  const warn = root.children.find((c) => c.getAttribute('data-chessmate-warning'));
  const visible = () => { for (let n = warn; n && n !== root.parentNode; n = n.parentNode) if (n.style && n.style.display === 'none') return false; return true; };
  const check = (label) => { assert.equal(visible(), true, label); assert.equal(warn.style.display, 'block', label); assert.notEqual(root.style.display, 'none', label); assert.ok(warn.textContent.includes(LIVE_WARNING_TEXT), label); };
  check('initial');
  panel.setCollapsed(true); check('collapsed (idle)');
  panel.thinking('e2e4'); check('collapsed + thinking'); panel.result('e2e4', { text: 'why', source: 'llm' }); check('collapsed + result');
  panel.setBanner({ kind: 'user', text: 'Blunder' }); check('collapsed + banner'); panel.setBanner(null); check('banner removed');
  panel.clear(); check('cleared'); panel.setCollapsed(false); check('expanded');
  panel.reposition(); check('reposition');
  assert.equal(warn.style.pointerEvents, 'none', 'cannot be clicked away');
  const all = (n) => [n, ...n.childNodes.filter((c) => c.nodeType === 1).flatMap(all)];
  const controls = (n) => all(n).filter((e) => ['button', 'a', 'input'].includes(e.tag) || e.getAttribute('role') === 'button' || e.getAttribute('tabindex') !== null);
  assert.equal(controls(warn).length, 0, 'warning contains no control');
  assert.equal(warn.getAttribute('role'), 'alert');
  assert.equal(panel.getWarning(), LIVE_WARNING_TEXT);
  panel.setWarning(null); assert.equal(warn.style.display, 'none'); panel.setWarning(LIVE_WARNING_TEXT); check('re-shown');
});

test('warning setters are idempotent (no mutation churn) and survive panel destroy/rebuild', () => {
  const dom = createDom(); const panel = createPanel({ doc: dom.doc, getBoard: () => null });
  panel.setWarning(LIVE_WARNING_TEXT);
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } }; dom.observers.add(spy);
  for (let i = 0; i < 200; i++) panel.setWarning(LIVE_WARNING_TEXT);
  assert.equal(spy.queue.length, 0);
  panel.destroy(); panel.setWarning(null); panel.setWarning(LIVE_WARNING_TEXT);
  assert.ok(dom.doc.querySelector('[data-chessmate-warning]'));
});

test('live-game page: default OFF has no warning; opt-in warning present on every live URL variant, never on bot/analysis/puzzle; no auto-disable after hostile load', async () => {
  for (const p of ['/game/live/1', '/live', '/GAME/123', '/play/computer', '/analysis', '/puzzles/rated', '/game/review/5']) {
    const { dom } = await boot({ loc: { pathname: p } });
    const w = warnOf(dom);
    assert.ok(!w || w.style.display === 'none', `${p} default OFF`);
  }
  const optStorage = { get: async () => ({ 'chessmate.liveWarning': true }), set: async () => {} };
  for (const [p, want] of [['/game/live/1', true], ['/live', true], ['/GAME/123', true], ['/play/computer', false], ['/analysis', false], ['/puzzles/rated', false], ['/game/review/5', false]]) {
    const { dom, clock, page } = await boot({ loc: { pathname: p }, storage: optStorage });
    const w = warnOf(dom);
    assert.equal(!!w && w.style.display === 'block', want, p);
    // hostile load: clocks, ads, 3000 board mutations, a move: ChessMate must stay on and the warning must stay as-is
    for (let i = 0; i < 3000; i++) dom.pieces.h2.setAttribute('class', `piece wp square-8${2 + (i % 2)}`);
    dom.ticks.topT.textContent = '1:00'; page.addMove('e4'); await tick(); await settle(clock, 1500);
    assert.equal(dom.observers.size, 1, `${p}: not disabled`); assert.equal(dom.doc.querySelector('[data-chessmate-notice]'), null);
    assert.equal(!!warnOf(dom) && warnOf(dom).style.display === 'block', want, `${p} after load`);
  }
});

test('SPA navigation matrix: opt-in warning follows the URL through live -> bot -> live -> analysis -> live', async () => {
  const optStorage = { get: async () => ({ 'chessmate.liveWarning': true }), set: async () => {} };
  const loc = { pathname: '/game/live/1' };
  const { dom, clock, page } = await boot({ loc, storage: optStorage });
  const shown = () => warnOf(dom)?.style.display === 'block';
  assert.equal(shown(), true);
  for (const [p, want] of [['/play/computer', false], ['/Game/Live/22', true], ['/analysis', false], ['/live', true], ['/puzzles', false], ['/game/daily/3', true]]) {
    loc.pathname = p; page.board.setAttribute('class', `board ${p.length}${p[1]}`); await tick(); await settle(clock, 400);
    assert.equal(shown(), want, p);
  }
  assert.equal(dom.runaway, false);
});
