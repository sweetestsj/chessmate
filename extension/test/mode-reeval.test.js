// Comprehensive unit, integration, race-cancellation, and real Stockfish WASM tests for Issue #72:
// Re-evaluating recommended move with wider Stockfish MultiPV=10 when switching Play mode on the same turn.
import test from 'node:test';
import assert from 'node:assert/strict';

import { findOverlay } from '../src/overlay.js';
import { findPanel } from '../src/panel.js';
import { COACHING_MODE_KEY, START_FEN } from '../src/feedback.js';
import { BLUNDER_KEY } from '../src/blunder.js';
import { MODE_KEY, WIDE_MULTIPV, MAX_MULTIPV } from '../src/modes.js';
import { OPENING_KEY } from '../src/openings.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { THREAT_PLANNER_KEY } from '../src/threats.js';
import { LIVE_WARNING_KEY } from '../src/fairplay.js';
import { applyMove, sanOf } from '../src/san.js';
import { createDom, createClock, tick } from './fakedom.js';
import { realEngine } from './sf-helper.js';

const el = (dom, tag, cls = '', text = '', attrs = {}) => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  return n;
};

async function settle(clock, ms = 800, step = 40) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    clock.advance(step);
    await tick();
  }
}

async function waitUntil(pred, { timeoutMs = 15000, stepMs = 40, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  assert.ok(pred(), `timed out waiting for ${label}`);
}

const mv = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || null });
const mkLine = (u, evalCp, i, extra = {}) => ({ best: mv(u), evalCp, mate: null, pv: [u], depth: 12, multipv: i, ...extra });
const mkRes = (lines) => ({ best: lines[0].best, evalCp: lines[0].evalCp, mate: lines[0].mate ?? null, pv: lines[0].pv, lines });

function arrowMoveOf(board, orient = 'w') {
  const g = findOverlay(board)?.querySelector('[data-chessmate-arrow]');
  if (!g) return null;
  const ln = g.querySelector('line');
  const head = g.querySelector('polygon');
  if (!ln || !head) return null;
  const x1 = Number(ln.getAttribute('x1'));
  const y1 = Number(ln.getAttribute('y1'));
  const pts = head.getAttribute('points').trim().split(/\s+/).map((p) => p.split(',').map(Number));
  const tip = pts[1];
  const sqAt = (cx, cy) => {
    const col = Math.round((cx - 6.25) / 12.5);
    const row = Math.round((cy - 6.25) / 12.5);
    const file = orient === 'b' ? 7 - col : col;
    const rank = orient === 'b' ? row : 7 - row;
    return String.fromCharCode(97 + file) + String(rank + 1);
  };
  return sqAt(x1, y1) + sqAt(tip[0], tip[1]);
}

function makeStorage(seed = {}) {
  const store = { ...seed };
  const listeners = [];
  const storage = {
    get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }),
    set: async (obj) => { Object.assign(store, obj); },
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: (fn) => listeners.push(fn) } },
  };
  return { store, storage, api, listeners };
}

function setupLiveGame(dom, ucis, { flipped = false, abortBtn = true } = {}) {
  const page = dom.makeLivePage({ moveListEmpty: ucis.length === 0 });
  if (flipped) page.board.className = 'board flipped';
  const curMoves = [];
  let fen = START_FEN;
  for (const u of ucis) {
    const san = sanOf(fen, u);
    fen = applyMove(fen, u);
    curMoves.push(san);
    page.addMove(san);
    if (dom.pieces[u.slice(0, 2)]) dom.movePiece(u.slice(0, 2), u.slice(2, 4));
  }
  if (abortBtn) dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
  return { page, fen, moves: curMoves };
}

function mountCustomBoard(dom, pieces, moves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']) {
  const page = dom.makeLivePage({ moveListEmpty: false, moves });
  page.board.className = 'board';
  for (const c of [...page.board.children]) page.board.removeChild(c);
  dom.pieces = {};
  for (const [pc, sq] of pieces) {
    const f = sq.charCodeAt(0) - 96;
    const r = sq[1];
    const p = el(dom, 'div', `piece ${pc} square-${f}${r}`);
    page.board.appendChild(p);
    dom.pieces[sq] = p;
  }
  dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
  return page;
}

const ITALIAN_5_UCIS = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'd2d3', 'g8f6'];
const ITALIAN_LINES_10 = [
  mkLine('c2c3', 30, 1, { pv: ['c2c3', 'e8g8'] }),
  mkLine('b1d2', 26, 2, { pv: ['b1d2', 'e8g8'] }),
  mkLine('h2h3', 22, 3, { pv: ['h2h3', 'e8g8'] }),
  mkLine('d1e2', 18, 4, { pv: ['d1e2', 'e8g8'] }),
  mkLine('b1c3', 16, 5, { pv: ['b1c3', 'e8g8'] }),
  mkLine('a2a4', 14, 6, { pv: ['a2a4', 'e8g8'] }),
  mkLine('c1d2', 13, 7, { pv: ['c1d2', 'e8g8'] }),
  mkLine('c1g5', 22, 8, { pv: ['c1g5', 'h7h6', 'g5h4'] }),
  mkLine('e1g1', 15, 9, { pv: ['e1g1', 'e8g8'] }),
  mkLine('a2a3', 10, 10, { pv: ['a2a3', 'e8g8'] }),
];

const SCHOLAR_UCIS = ['e2e4', 'e7e5', 'f1c4', 'b8c6'];
// Ranks 1-5 are quiet non-aggressive/non-defensive-bonus moves; ranks 6-10 introduce rank-8 Qh5 (Aggressive + PLANTS mate!) and rank-9 h3 (Defensive prophylaxis)
const SCHOLAR_LINES_10 = [
  mkLine('c2c3', 30, 1, { pv: ['c2c3', 'g8f6'] }),
  mkLine('d2d3', 26, 2, { pv: ['d2d3', 'g8f6'] }),
  mkLine('b1c3', 22, 3, { pv: ['b1c3', 'g8f6'] }),
  mkLine('g1f3', 18, 4, { pv: ['g1f3', 'g8f6'] }),
  mkLine('g1e2', 16, 5, { pv: ['g1e2', 'g8f6'] }),
  mkLine('d1e2', 14, 6, { pv: ['d1e2', 'g8f6'] }),
  mkLine('c4b3', 13, 7, { pv: ['c4b3', 'g8f6'] }),
  mkLine('d1h5', 22, 8, { pv: ['d1h5', 'g7g6', 'h5f3'] }),
  mkLine('h2h3', 15, 9, { pv: ['h2h3', 'g8f6'] }),
  mkLine('a2a3', 10, 10, { pv: ['a2a3', 'g8f6'] }),
];

test('Issue #72 full-mode E2E: same-turn switch renders 0 ms from cache, upgrades via MultiPV=10 (ranks 6-10), then uses 0 extra calls', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    const calls = [];
    const pendingWide = [];
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv, movetime: opts.movetime });
        if (opts.multipv <= MAX_MULTIPV) {
          return Promise.resolve(mkRes(SCHOLAR_LINES_10.slice(0, 5)));
        }
        return new Promise((resolve) => {
          pendingWide.push(() => resolve(mkRes(SCHOLAR_LINES_10)));
        });
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { store, storage, api } = makeStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [THREAT_PLANNER_KEY]: true,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = api;

    const { page } = setupLiveGame(dom, SCHOLAR_UCIS);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7201' }, chromeApi: api, storage,
    });
    await settle(clock, 600);

    // 1. Initial Orthodox recommendation from fast MultiPV=5
    assert.equal(calls.length, 1);
    assert.equal(calls[0].multipv, MAX_MULTIPV);
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^c3\b/);
    assert.equal(arrowMoveOf(page.board), 'c2c3');

    // 2. Click Aggressive mid-turn -> instant 0 ms cached render (fallback c3 since top 5 had no aggressive line),
    //    AND launches background MultiPV=10 (movetime: 1000, priority: 'high')
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    assert.equal(store[MODE_KEY], 'aggressive');
    assert.equal(arrowMoveOf(page.board), 'c2c3', '0 ms immediate cache render keeps UI responsive without flicker');
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].multipv, WIDE_MULTIPV);
    assert.equal(calls[1].movetime, 1000);

    // Resolve MultiPV=10 -> arrow, SAN heading, WHY, and PLANTS update to rank-8 Qh5!
    pendingWide.shift()();
    await tick(); await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^Qh5\b/);
    assert.equal(arrowMoveOf(page.board), 'd1h5');
    assert.match(dom.doc.querySelector('[data-chessmate-body]').textContent, /king|pressure|attack/i);
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]').style.display, 'flex', 'PLANTS updates for newly selected Qh5');

    // 3. Switch back to Orthodox, then Defensive -> 0 extra Stockfish calls, Defensive picks rank-9 h3 prophylaxis from upgraded cache!
    dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^c3\b/);
    assert.equal(arrowMoveOf(page.board), 'c2c3');
    assert.equal(calls.length, 2, 'Orthodox switch uses 0 extra calls');

    dom.doc.querySelector('[data-chessmate-vibe="defensive"]').click();
    await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^h3\b/);
    assert.equal(arrowMoveOf(page.board), 'h2h3');
    assert.equal(calls.length, 2, 'Defensive switch reuses already-cached MultiPV=10 with 0 extra calls');

    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #72 mid-upgrade Gimmicky -> Orthodox -> Aggressive reuses scheduler MultiPV=10 cache with 0 redundant calls', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    const calls = [];
    let resolveWide;
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv });
        if (opts.multipv <= MAX_MULTIPV) return Promise.resolve(mkRes(SCHOLAR_LINES_10.slice(0, 5)));
        return new Promise((resolve) => { resolveWide = () => resolve(mkRes(SCHOLAR_LINES_10)); });
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { storage, api } = makeStorage({ [SETTINGS_KEY]: { useAi: false }, [MODE_KEY]: 'orthodox', [LIVE_WARNING_KEY]: false });
    globalThis.chrome = api;

    const { page } = setupLiveGame(dom, SCHOLAR_UCIS);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7202' }, chromeApi: api, storage,
    });
    await settle(clock, 600);
    assert.equal(calls.length, 1);

    // Click Gimmicky -> triggers MultiPV=10
    dom.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    await tick();
    assert.equal(calls.length, 2);

    // Before MultiPV=10 finishes, switch back to Orthodox
    dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^c3\b/);

    // MultiPV=10 resolves in background -> stale Gimmicky callback ignored (UI stays Orthodox c3),
    // but scheduler remembers the MultiPV=10 result in its cache.
    resolveWide();
    await tick(); await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^c3\b/, 'stale Gimmicky UI update discarded');
    assert.equal(arrowMoveOf(page.board), 'c2c3');

    // Now click Aggressive -> finds cached MultiPV=10 synchronously and immediately upgrades to Qh5 with 0 extra engine calls!
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^Qh5\b/);
    assert.equal(arrowMoveOf(page.board), 'd1h5');
    await tick();
    assert.equal(calls.length, 2, 'zero duplicate MultiPV=10 searches');

    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #72 Opening Book override: Play mode pill overrides book on same turn, including re-clicking active non-Orthodox pill, and resets next turn / on Opening change', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    const calls = [];
    // White turn after 1. e4 e5 2. Nf3 Nc6: Italian Game Opening Book recommends 3. Bc4 (f1c4).
    const italianTurn3_5 = [
      mkLine('d2d3', 20, 1, { pv: ['d2d3', 'f8c5'] }),
      mkLine('f1e2', 18, 2, { pv: ['f1e2', 'f8c5'] }),
      mkLine('b1c3', 16, 3, { pv: ['b1c3', 'f8c5'] }),
      mkLine('c2c3', 15, 4, { pv: ['c2c3', 'f8c5'] }),
      mkLine('h2h3', 12, 5, { pv: ['h2h3', 'f8c5'] }),
    ];
    const italianTurn3_10 = [
      ...italianTurn3_5,
      mkLine('d2d4', 18, 6, { pv: ['d2d4', 'e5d4'] }), // Aggressive capture/break in ranks 6-10!
      mkLine('g2g3', 10, 7, { pv: ['g2g3', 'f8c5'] }),
      mkLine('a2a4', 9, 8, { pv: ['a2a4', 'f8c5'] }),
      mkLine('b2b3', 8, 9, { pv: ['b2b3', 'f8c5'] }),
      mkLine('a2a3', 5, 10, { pv: ['a2a3', 'f8c5'] }),
    ];
    // Next White turn after 3. Bc4 Bc5: Italian Book continues c2c3.
    const italianTurn4 = [
      mkLine('d2d3', 22, 1, { pv: ['d2d3', 'g8f6'] }),
      mkLine('c2c3', 20, 2, { pv: ['c2c3', 'g8f6'] }),
    ];

    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv });
        if (fen.includes(' 0 4') || fen.includes(' 1 4')) return Promise.resolve(mkRes(italianTurn4));
        return Promise.resolve(mkRes(opts.multipv >= WIDE_MULTIPV ? italianTurn3_10 : italianTurn3_5));
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { storage, api } = makeStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'aggressive', // already non-Orthodox at startup!
      [OPENING_KEY]: 'italian',
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = api;

    const { page } = setupLiveGame(dom, ['e2e4', 'e7e5', 'g1f3', 'b8c6']);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7203' }, chromeApi: api, storage,
    });
    await settle(clock, 600);

    // Book move Bc4 is initially shown with Book badge
    assert.equal(calls.length, 1);
    assert.equal(arrowMoveOf(page.board), 'f1c4');
    assert.match(dom.doc.querySelector('[data-chessmate-book-badge]').textContent, /Italian Game/i);
    assert.match(dom.doc.querySelector('[data-chessmate-body]').textContent, /Opening Book/i);

    // 1. Clicking the ALREADY-SELECTED Aggressive pill overrides Opening Book on this turn AND runs MultiPV=10!
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick(); await tick();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].multipv, WIDE_MULTIPV);
    assert.equal(dom.doc.querySelector('[data-chessmate-book-badge]').style.display, 'none');
    assert.doesNotMatch(dom.doc.querySelector('[data-chessmate-body]').textContent, /Opening Book|Italian Game/i);
    assert.equal(arrowMoveOf(page.board), 'd2d4', 'Aggressive MultiPV=10 pawn break overrides Italian book move');

    // 2. Switching Opening <select> resets bookOverrideKey -> restores Italian Book Bc4 immediately with 0 extra engine calls!
    const sel = dom.doc.querySelector('[data-chessmate-opening]');
    sel.value = 'italian';
    sel.dispatchEvent({ type: 'change', bubbles: true });
    await tick();
    assert.equal(arrowMoveOf(page.board), 'f1c4');
    assert.match(dom.doc.querySelector('[data-chessmate-book-badge]').textContent, /Italian Game/i);
    assert.match(dom.doc.querySelector('[data-chessmate-body]').textContent, /Opening Book/i);
    assert.equal(calls.length, 2, 'restoring Opening uses cached analysis');

    // 3. Override book again with Gimmicky -> turns off book, then play 3. Bc4 Bc5 -> bookOverrideKey resets for next user turn!
    dom.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    await tick();
    assert.equal(arrowMoveOf(page.board), 'h2h3', 'Gimmicky overrides Italian book with lowest-loss flank move h2h3');
    assert.equal(dom.doc.querySelector('[data-chessmate-book-badge]').style.display, 'none');

    dom.movePiece('f1', 'c4'); page.addMove('Bc4');
    dom.movePiece('f8', 'c5'); page.addMove('Bc5');
    await settle(clock, 600);
    assert.equal(arrowMoveOf(page.board), 'c2c3');
    assert.match(dom.doc.querySelector('[data-chessmate-book-badge]').textContent, /Italian Game/i, 'bookOverrideKey reset on turn transition');

    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #72 Point Coaching revealed hint: Play mode switch re-renders immediately & upgrades via MultiPV=10 (even with blunderAlerts=false)', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    const calls = [];
    let resolveWide;
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv, movetime: opts.movetime });
        if (opts.multipv <= MAX_MULTIPV) return Promise.resolve(mkRes(SCHOLAR_LINES_10.slice(0, 5)));
        return new Promise((resolve) => { resolveWide = () => resolve(mkRes(SCHOLAR_LINES_10)); });
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { storage, api } = makeStorage({
      [COACHING_MODE_KEY]: 'point',
      [BLUNDER_KEY]: false, // ensures canRunEngine() specifically allows isPointHintRevealed()
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [THREAT_PLANNER_KEY]: true,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = api;

    const { page } = setupLiveGame(dom, SCHOLAR_UCIS);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7204' }, chromeApi: api, storage,
    });
    await settle(clock, 400);

    // Before revealing Hint next move: background MultiPV=5 precomputed, switching Play mode triggers 0 Stockfish calls and displays 0 UI!
    assert.equal(calls.filter((c) => c.multipv === 5).length, 1, 'Point mode precomputes MultiPV=5 in background');
    const callsBeforeVibeSwitch = calls.length;
    dom.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    await settle(clock, 200);
    assert.equal(calls.length, callsBeforeVibeSwitch, 'unrevealed Point mode mode-switch makes 0 engine calls');
    assert.equal(arrowMoveOf(page.board), null, 'unrevealed Point mode renders 0 suggestion arrows');
    dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();

    // Reveal one-shot hint -> renders immediately from cached MultiPV=5 (0 extra Stockfish calls!)
    const callsBeforeHintReveal = calls.length;
    findPanel(dom.doc).querySelector('[data-chessmate-point-hint]').click();
    await tick(); await tick();
    assert.equal(calls.length, callsBeforeHintReveal, 'cached Hint next move hits 0ms cache with 0 extra Stockfish calls');
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^c3\b/);
    assert.equal(arrowMoveOf(page.board), 'c2c3');

    // Switch to Aggressive -> instant re-render (0 ms), launches MultiPV=10, updates to rank-8 Qh5!
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick();
    assert.equal(calls.length, callsBeforeHintReveal + 1);
    assert.equal(calls[callsBeforeHintReveal].multipv, WIDE_MULTIPV);
    resolveWide();
    await tick(); await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^Qh5\b/);
    assert.equal(arrowMoveOf(page.board), 'd1h5');
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]').style.display, 'flex');

    // Switch back to Orthodox then Defensive -> both render cleanly with 0 extra engine calls!
    dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^c3\b/);
    dom.doc.querySelector('[data-chessmate-vibe="defensive"]').click();
    await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^h3\b/);
    assert.equal(arrowMoveOf(page.board), 'h2h3');
    assert.equal(calls.length, callsBeforeHintReveal + 1, 'Point mode caches MultiPV=10 for subsequent Play mode switches');

    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #72 cancellation races: move played (pre- and post-debounce), rapid second switch, neg:game-over, full -> disabled', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  let pending = [];
  try {
    // Race 1: Rapid second Play mode switch (Gimmicky -> Defensive) deduplicates scheduler MultiPV=10 and discards Gimmicky callback
    const calls = [];
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv });
        if (opts.multipv <= MAX_MULTIPV) return Promise.resolve(mkRes(ITALIAN_LINES_10.slice(0, 5)));
        return new Promise((resolve) => { pending.push(() => resolve(mkRes(ITALIAN_LINES_10))); });
      },
      stop() {},
      dispose() {},
    }));

    const dom1 = createDom();
    const clock1 = createClock();
    globalThis.MutationObserver = dom1.MutationObserver;
    const { storage, api } = makeStorage({ [SETTINGS_KEY]: { useAi: false }, [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: false, [LIVE_WARNING_KEY]: false });
    globalThis.chrome = api;

    const { page: p1 } = setupLiveGame(dom1, ITALIAN_5_UCIS);
    const w1 = content.start(dom1.doc, {
      setTimer: clock1.setTimer, clearTimer: clock1.clearTimer, now: clock1.now,
      loc: { pathname: '/game/live/7205' }, chromeApi: api, storage,
    });
    await settle(clock1, 600);
    assert.equal(calls.length, 1);

    dom1.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    dom1.doc.querySelector('[data-chessmate-vibe="defensive"]').click();
    await tick();
    assert.equal(calls.length, 2, 'rapid Gimmicky -> Defensive shares single MultiPV=10 job');
    pending.shift()();
    await tick(); await tick();
    assert.match(dom1.doc.querySelector('[data-chessmate-move]').textContent, /^O-O\b/);
    assert.equal(arrowMoveOf(p1.board), 'e1g1');

    // Race 2: Move played on board mid-re-eval BEFORE watcher debounce fires -> stale MultiPV=10 discarded cleanly
    // Advance to next White turn first (complete castling moves cleanly)
    dom1.movePiece('e1', 'g1'); dom1.movePiece('h1', 'f1'); p1.addMove('O-O');
    dom1.movePiece('e8', 'g8'); dom1.movePiece('h8', 'f8'); p1.addMove('O-O');
    await settle(clock1, 600);
    assert.equal(calls.length, 3);
    dom1.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick();
    assert.equal(calls.length, 4);
    // Play a4 immediately (before 150ms debounce & before MultiPV=10 resolves!)
    dom1.movePiece('a2', 'a4'); p1.addMove('a4');
    pending.shift()();
    await tick(); await tick();
    assert.equal(arrowMoveOf(p1.board), 'c2c3', 'stale MultiPV=10 result discarded and must not overwrite before debounce');
    await settle(clock1, 400);
    assert.equal(findOverlay(p1.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'debounced turn transition clears overlay cleanly');
    w1.stop();

    // Race 3: neg:game-over modal appears mid-re-eval -> stale MultiPV=10 discarded
    pending = [];
    calls.length = 0;
    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    const { storage: storage2, api: api2 } = makeStorage({ [SETTINGS_KEY]: { useAi: false }, [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: false, [LIVE_WARNING_KEY]: false });
    globalThis.chrome = api2;
    const { page: p2 } = setupLiveGame(dom2, ITALIAN_5_UCIS);
    const w2 = content.start(dom2.doc, {
      setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now,
      loc: { pathname: '/game/live/7206' }, chromeApi: api2, storage: storage2,
    });
    await settle(clock2, 600);
    dom2.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick();
    assert.equal(calls.length, 2);
    dom2.body.appendChild(el(dom2, 'div', 'game-over-modal-content', 'White won by resignation'));
    await settle(clock2, 300);
    pending.shift()();
    await tick(); await tick();
    assert.equal(findOverlay(p2.board), null, 'game-over modal prevents stale MultiPV=10 overlay');
    w2.stop();

    // Race 4: Coaching mode switched full -> disabled mid-re-eval -> stale MultiPV=10 discarded
    pending = [];
    calls.length = 0;
    const dom3 = createDom();
    const clock3 = createClock();
    globalThis.MutationObserver = dom3.MutationObserver;
    const { storage: storage3, api: api3 } = makeStorage({ [SETTINGS_KEY]: { useAi: false }, [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: false, [LIVE_WARNING_KEY]: false });
    globalThis.chrome = api3;
    const { page: p3 } = setupLiveGame(dom3, ITALIAN_5_UCIS);
    const w3 = content.start(dom3.doc, {
      setTimer: clock3.setTimer, clearTimer: clock3.clearTimer, now: clock3.now,
      loc: { pathname: '/game/live/7207' }, chromeApi: api3, storage: storage3,
    });
    await settle(clock3, 600);
    dom3.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick();
    assert.equal(calls.length, 2);
    const coachSel = dom3.doc.querySelector('[data-chessmate-coaching]');
    coachSel.value = 'disabled';
    coachSel.dispatchEvent({ type: 'change', bubbles: true });
    await settle(clock3, 200);
    pending.shift()();
    await tick(); await tick();
    assert.equal(findOverlay(p3.board), null, 'switching to disabled discards in-flight MultiPV=10 re-eval');
    w3.stop();
  } finally {
    while (pending.length) pending.shift()();
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #72 invariants: pre-game lobby, game-over, opponent turn, disabled, post_game, hard opp-blunder, and exhausted legal moves trigger ZERO extra Stockfish calls', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    const calls = [];
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv });
        // White has 3 legal moves in exhausted board (Kh6: Kg6, Kg5, Kh5)
        if (fen.startsWith('6k1/')) {
          return Promise.resolve(mkRes([
            mkLine('h6g6', 0, 1, { pv: ['h6g6'] }),
            mkLine('h6g5', 0, 2, { pv: ['h6g5'] }),
            mkLine('h6h5', 0, 3, { pv: ['h6h5'] }),
          ]));
        }
        return Promise.resolve(mkRes(ITALIAN_LINES_10.slice(0, 5)));
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { storage, api } = makeStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = api;

    // 1. Pre-game lobby -> 0 calls on Play mode clicks
    const page = dom.makeLivePage({ moveListEmpty: true });
    const lobby = el(dom, 'div', 'new-game-index-component');
    lobby.appendChild(el(dom, 'button', 'cc-button-primary', 'Start Game'));
    dom.body.appendChild(lobby);
    const loc = { pathname: '/play/online' };
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc, chromeApi: api, storage,
    });
    await settle(clock, 400);
    dom.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await settle(clock, 200);
    assert.equal(calls.length, 0, 'pre-game lobby triggers 0 Stockfish calls');

    // 2. Start game on Black's turn (after 1. e4) -> opponent's turn -> 0 extra calls on Play mode clicks
    lobby.remove();
    loc.pathname = '/game/live/7208';
    dom.movePiece('e2', 'e4');
    page.addMove('e4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    await settle(clock, 600);
    const baselineOpp = calls.length; // may be 0 or 1 from blunder tracker baseline
    dom.doc.querySelector('[data-chessmate-vibe="defensive"]').click();
    dom.doc.querySelector('[data-chessmate-vibe="chaotic"]').click();
    await settle(clock, 200);
    assert.equal(calls.length, baselineOpp, 'opponent turn Play mode switch triggers 0 extra Stockfish calls');

    // 3. post_game and disabled coaching modes -> 0 extra calls
    const coachSel = dom.doc.querySelector('[data-chessmate-coaching]');
    coachSel.value = 'post_game';
    coachSel.dispatchEvent({ type: 'change', bubbles: true });
    await tick();
    dom.doc.querySelector('[data-chessmate-vibe="dominate"]').click();
    await tick();
    coachSel.value = 'disabled';
    coachSel.dispatchEvent({ type: 'change', bubbles: true });
    await tick();
    dom.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    await tick();
    assert.equal(calls.length, baselineOpp, 'post_game and disabled modes trigger 0 extra calls');

    // 4. Game-over modal -> 0 extra calls
    coachSel.value = 'full';
    coachSel.dispatchEvent({ type: 'change', bubbles: true });
    dom.body.appendChild(el(dom, 'div', 'game-over-modal-content', 'Draw'));
    await settle(clock, 300);
    const preOver = calls.length;
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick();
    assert.equal(calls.length, preOver, 'game-over triggers 0 extra calls');
    w.stop();

    // 5. Exhausted 3-legal-move endgame position: initial multipv=5 already gets all 3 moves -> 0 extra calls on mode switch
    calls.length = 0;
    const domEx = createDom();
    const clockEx = createClock();
    globalThis.MutationObserver = domEx.MutationObserver;
    mountCustomBoard(domEx, [['bk', 'g8'], ['wk', 'h6']], ['e4', 'e5']);
    const wEx = content.start(domEx.doc, {
      setTimer: clockEx.setTimer, clearTimer: clockEx.clearTimer, now: clockEx.now,
      loc: { pathname: '/game/live/7209' }, chromeApi: api, storage,
    });
    await settle(clockEx, 600);
    assert.equal(calls.length, 1);
    domEx.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await settle(clockEx, 200);
    assert.equal(calls.length, 1, 'exhausted <=5 legal moves position makes 0 extra MultiPV=10 calls');
    wEx.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #72 hard opponent-blunder Orthodox override skips MultiPV=10 upgrade', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    const calls = [];
    // Position before opp move: after 1. e4 e5 2. Nf3 f6 (Damiano blunder! Opp blundered eval drop >= 300cp)
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv });
        // Before black's 2...f6 (white's turn or black's turn at ply 3 after Nf3): black was ~ +30cp
        if (fen.includes('5N2/PPPP1PPP/RNBQKB1R b')) {
          return Promise.resolve({ best: mv('b8c6'), evalCp: -30, mate: null, pv: ['b8c6'], lines: [mkLine('b8c6', -30, 1)] });
        }
        // After 2...f6 (ply 4, white to move): top move Nf3xe5 wins +320cp!
        return Promise.resolve(mkRes([
          mkLine('f3e5', 320, 1, { pv: ['f3e5', 'f6e5'] }),
          mkLine('f1c4', 80, 2, { pv: ['f1c4'] }),
          mkLine('d2d4', 75, 3, { pv: ['d2d4'] }),
          mkLine('b1c3', 70, 4, { pv: ['b1c3'] }),
          mkLine('h2h3', 40, 5, { pv: ['h2h3'] }),
        ]));
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { storage, api } = makeStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [BLUNDER_KEY]: true,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = api;

    const { page } = setupLiveGame(dom, ['e2e4', 'e7e5', 'g1f3']);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7210' }, chromeApi: api, storage,
    });
    await settle(clock, 600);
    // Opponent plays 2...f6 (hard blunder)
    dom.movePiece('f7', 'f6'); page.addMove('f6');
    await settle(clock, 700);
    assert.match(dom.doc.querySelector('[data-chessmate-banner]').textContent, /blunder|Nxe5/i);
    assert.equal(arrowMoveOf(page.board), 'f3e5');

    const preSwitchCalls = calls.length;
    dom.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    await settle(clock, 200);
    assert.equal(calls.length, preSwitchCalls, 'hard opponent-blunder Orthodox override makes 0 MultiPV=10 calls');
    assert.equal(arrowMoveOf(page.board), 'f3e5', 'Orthodox takeback arrow remains enforced');
    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('real Stockfish WASM E2E (#72): same-turn Orthodox -> Aggressive upgrades Italian move 5 from fallback to rank 6-10 sound move', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');
  const real = await realEngine();

  try {
    const engineCalls = [];
    const results = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (fen, opts) => {
        engineCalls.push({ fen, multipv: opts.multipv, movetime: opts.movetime });
        // Use deterministic fixed depth in the WASM test wrapper so parallel npm test CPU load never truncates movetime mid-iteration.
        const r = await real.analyze(fen, { multipv: opts.multipv, depth: 10 });
        results.push({ multipv: opts.multipv, best: `${r.best.from}${r.best.to}`, lines: r.lines.length });
        return r;
      },
      stop: () => real.stop(),
      dispose: () => real.dispose(),
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { storage, api } = makeStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [BLUNDER_KEY]: false,
      [THREAT_PLANNER_KEY]: true,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = api;

    const { page } = setupLiveGame(dom, ITALIAN_5_UCIS);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7211' }, chromeApi: api, storage,
    });

    await settle(clock, 400);
    await waitUntil(() => results.length >= 1 && findPanel(dom.doc)?.querySelector('[data-chessmate-move]')?.textContent, { label: 'initial Stockfish MultiPV=5 suggestion' });
    assert.equal(engineCalls.length, 1);
    assert.equal(engineCalls[0].multipv, MAX_MULTIPV);
    const orthoArrow = arrowMoveOf(page.board);
    assert.ok(orthoArrow);

    // Switch to Aggressive on the same turn -> triggers real Stockfish MultiPV=10 search and upgrades from MultiPV=5 fallback!
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await waitUntil(() => results.length >= 2, { label: 'Stockfish MultiPV=10 upgrade search' });
    await tick(); await tick();

    assert.equal(engineCalls.length, 2);
    assert.equal(engineCalls[1].multipv, WIDE_MULTIPV);
    assert.equal(engineCalls[1].movetime, 1000);
    assert.equal(results[1].lines, 10);

    const aggArrow = arrowMoveOf(page.board);
    assert.ok(aggArrow);
    assert.notEqual(aggArrow, results[1].best, `expected MultiPV=10 Aggressive (${aggArrow}) to pick a sound alternative over r10 top (${results[1].best})`);
    assert.doesNotMatch(dom.doc.querySelector('[data-chessmate-note]')?.textContent || '', /Playing top move instead/i);

    // Switching back to Orthodox & then Gimmicky reuses cached MultiPV=10 with ZERO extra Stockfish runs
    dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();
    assert.equal(arrowMoveOf(page.board), results[1].best);
    dom.doc.querySelector('[data-chessmate-vibe="gimmicky"]').click();
    await tick();
    assert.equal(engineCalls.length, 2, 'Orthodox & Gimmicky switches after MultiPV=10 reuse cache with 0 extra engine runs');

    w.stop();
  } finally {
    content.__resetEngine();
    real.dispose();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #72 MV3 storage.onChanged self-echo preserves in-flight MultiPV=10 upgrade in Full overlay and Point coaching (while cross-tab switch still cancels)', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  function makeEchoingStorage(seed = {}) {
    const store = { ...seed };
    const listeners = [];
    const storage = {
      get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }),
      set: async (obj) => {
        const changes = {};
        for (const [k, v] of Object.entries(obj)) {
          if (store[k] !== v) {
            changes[k] = { oldValue: store[k], newValue: v };
            store[k] = v;
          }
        }
        if (Object.keys(changes).length) {
          Promise.resolve().then(() => {
            for (const fn of listeners) fn(changes, 'local');
          });
        }
      },
    };
    const api = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage, onChanged: { addListener: (fn) => listeners.push(fn) } },
    };
    return { store, storage, api, listeners };
  }

  let pending = [];
  try {
    const calls = [];
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv });
        if (opts.multipv <= MAX_MULTIPV) return Promise.resolve(mkRes(SCHOLAR_LINES_10.slice(0, 5)));
        return new Promise((resolve) => { pending.push(() => resolve(mkRes(SCHOLAR_LINES_10))); });
      },
      stop() {},
      dispose() {},
    }));

    // 1. Full overlay mode with MV3 storage self-echo on saveMode()
    const domFull = createDom();
    const clockFull = createClock();
    globalThis.MutationObserver = domFull.MutationObserver;
    const mv3Full = makeEchoingStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [BLUNDER_KEY]: false,
      [THREAT_PLANNER_KEY]: true,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = mv3Full.api;

    const { page: pageFull } = setupLiveGame(domFull, SCHOLAR_UCIS);
    const wFull = content.start(domFull.doc, {
      setTimer: clockFull.setTimer, clearTimer: clockFull.clearTimer, now: clockFull.now,
      loc: { pathname: '/game/live/7212' }, chromeApi: mv3Full.api, storage: mv3Full.storage,
    });
    await settle(clockFull, 600);
    assert.equal(arrowMoveOf(pageFull.board), 'c2c3');

    domFull.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick(); await tick(); // allows storage.set -> async storage.onChanged self-echo to run BEFORE MultiPV=10 finishes
    assert.equal(calls.length, 2);
    pending.shift()();
    await tick(); await tick();
    assert.equal(arrowMoveOf(pageFull.board), 'd1h5', 'Full overlay upgrade must survive storage.onChanged self-echo');
    assert.match(domFull.doc.querySelector('[data-chessmate-move]').textContent, /^Qh5\b/);
    wFull.stop();

    // 2. Point coaching revealed hint with MV3 storage self-echo on saveMode()
    calls.length = 0;
    pending = [];
    const domPt = createDom();
    const clockPt = createClock();
    globalThis.MutationObserver = domPt.MutationObserver;
    const mv3Pt = makeEchoingStorage({
      [COACHING_MODE_KEY]: 'point',
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [BLUNDER_KEY]: false,
      [THREAT_PLANNER_KEY]: true,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = mv3Pt.api;

    const { page: pagePt } = setupLiveGame(domPt, SCHOLAR_UCIS);
    const wPt = content.start(domPt.doc, {
      setTimer: clockPt.setTimer, clearTimer: clockPt.clearTimer, now: clockPt.now,
      loc: { pathname: '/game/live/7213' }, chromeApi: mv3Pt.api, storage: mv3Pt.storage,
    });
    await settle(clockPt, 400);
    findPanel(domPt.doc).querySelector('[data-chessmate-point-hint]').click();
    await tick(); await tick();
    assert.equal(arrowMoveOf(pagePt.board), 'c2c3');

    domPt.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick(); await tick(); // self-echo fires while MultiPV=10 is still pending
    assert.equal(calls.length, 2);
    pending.shift()();
    await tick(); await tick();
    assert.equal(arrowMoveOf(pagePt.board), 'd1h5', 'Point coaching upgrade must survive storage.onChanged self-echo');
    assert.match(domPt.doc.querySelector('[data-chessmate-move]').textContent, /^Qh5\b/);
    wPt.stop();

    // 3. Real cross-tab storage.onChanged to a DIFFERENT Play mode still cancels in-flight MultiPV=10 upgrade
    calls.length = 0;
    pending = [];
    const domCross = createDom();
    const clockCross = createClock();
    globalThis.MutationObserver = domCross.MutationObserver;
    const mv3Cross = makeEchoingStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [BLUNDER_KEY]: false,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = mv3Cross.api;

    const { page: pageCross } = setupLiveGame(domCross, SCHOLAR_UCIS);
    const wCross = content.start(domCross.doc, {
      setTimer: clockCross.setTimer, clearTimer: clockCross.clearTimer, now: clockCross.now,
      loc: { pathname: '/game/live/7214' }, chromeApi: mv3Cross.api, storage: mv3Cross.storage,
    });
    await settle(clockCross, 600);
    domCross.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick(); await tick(); // self-echo keeps upgrade alive
    assert.equal(calls.length, 2);
    // Simulate a second tab switching to orthodox while Aggressive MultiPV=10 is still pending
    for (const fn of mv3Cross.listeners) fn({ [MODE_KEY]: { oldValue: 'aggressive', newValue: 'orthodox' } }, 'local');
    await tick();
    assert.equal(arrowMoveOf(pageCross.board), 'c2c3');
    pending.shift()();
    await tick(); await tick();
    assert.equal(arrowMoveOf(pageCross.board), 'c2c3', 'cross-tab change to different mode cancels stale in-flight upgrade');
    assert.match(domCross.doc.querySelector('[data-chessmate-move]').textContent, /^c3\b/);
    wCross.stop();
  } finally {
    while (pending.length) pending.shift()();
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('Issue #76 E2E: Chaotic upgrades via MultiPV=10 and legacy "solid" in storage migrates to Defensive on startup & storage.onChanged', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    // 1. Chaotic same-turn switch triggers MultiPV=10 upgrade and finds rank-8 Qh5 tactical chaos (with PLANTS mate threat)
    const calls = [];
    const pendingWide = [];
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv, movetime: opts.movetime });
        if (opts.multipv <= MAX_MULTIPV) return Promise.resolve(mkRes(SCHOLAR_LINES_10.slice(0, 5)));
        return new Promise((resolve) => { pendingWide.push(() => resolve(mkRes(SCHOLAR_LINES_10))); });
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { store, storage, api } = makeStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'orthodox',
      [THREAT_PLANNER_KEY]: true,
      [LIVE_WARNING_KEY]: false,
    });
    globalThis.chrome = api;

    const { page } = setupLiveGame(dom, SCHOLAR_UCIS);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7601' }, chromeApi: api, storage,
    });
    await settle(clock, 600);
    assert.equal(arrowMoveOf(page.board), 'c2c3');
    assert.equal(dom.doc.querySelector('[data-chessmate-vibe="solid"]'), null, 'no solid pill in DOM');
    assert.ok(dom.doc.querySelector('[data-chessmate-vibe="chaotic"]'), 'chaotic pill present in DOM');

    dom.doc.querySelector('[data-chessmate-vibe="chaotic"]').click();
    assert.equal(store[MODE_KEY], 'chaotic');
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].multipv, WIDE_MULTIPV);
    pendingWide.shift()();
    await tick(); await tick();
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^Qh5\b/);
    assert.equal(arrowMoveOf(page.board), 'd1h5');
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]').style.display, 'flex');
    w.stop();

    // 2. Stored 'solid' migrates transparently to 'defensive' on startup & storage.onChanged
    calls.length = 0;
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        calls.push({ fen, multipv: opts.multipv });
        return Promise.resolve(mkRes(opts.multipv <= MAX_MULTIPV ? ITALIAN_LINES_10.slice(0, 5) : ITALIAN_LINES_10));
      },
      stop() {},
      dispose() {},
    }));
    const domMig = createDom();
    const clockMig = createClock();
    globalThis.MutationObserver = domMig.MutationObserver;
    const listeners = [];
    const migApi = makeStorage({
      [SETTINGS_KEY]: { useAi: false },
      [MODE_KEY]: 'solid',
      [BLUNDER_KEY]: false,
      [LIVE_WARNING_KEY]: false,
    });
    migApi.api.storage.onChanged = { addListener: (fn) => listeners.push(fn), removeListener: () => {} };
    globalThis.chrome = migApi.api;

    const { page: pageMig } = setupLiveGame(domMig, ITALIAN_5_UCIS);
    const wMig = content.start(domMig.doc, {
      setTimer: clockMig.setTimer, clearTimer: clockMig.clearTimer, now: clockMig.now,
      loc: { pathname: '/game/live/7602' }, chromeApi: migApi.api, storage: migApi.storage,
    });
    await settle(clockMig, 600);
    const defPill = domMig.doc.querySelector('[data-chessmate-vibe="defensive"]');
    assert.equal(defPill.getAttribute('aria-checked'), 'true', 'stored solid highlights merged defensive pill');
    assert.match(domMig.doc.querySelector('[data-chessmate-move]').textContent, /^h3\b|O-O/);

    // Switch to chaotic, then receive cross-tab onChanged legacy 'solid' -> falls back into 'defensive' cleanly
    domMig.doc.querySelector('[data-chessmate-vibe="chaotic"]').click();
    await settle(clockMig, 100);
    for (const fn of listeners) fn({ [MODE_KEY]: { oldValue: 'chaotic', newValue: 'solid' } }, 'local');
    await tick();
    assert.equal(defPill.getAttribute('aria-checked'), 'true', 'onChanged legacy solid activates defensive pill');
    assert.equal(arrowMoveOf(pageMig.board), 'e1g1', 'cached MultiPV=10 picks O-O under migrated defensive');
    wMig.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});


