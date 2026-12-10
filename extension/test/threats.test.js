// Comprehensive tests for deterministic opponent threat detection, overlay layer, panel callout, options, and content.js integration (issue #39).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  THREAT_ALERTS_KEY, DEFAULT_THREAT_ALERTS,
  loadThreatAlerts, saveThreatAlerts, normalizeThreatAlerts, detectOpponentThreats,
} from '../src/threats.js';
import { drawThreats, clearThreats, updateArrow, removeArrow, showBlunderMarks, clearBlunderMarks, findOverlay } from '../src/overlay.js';
import { createPanel } from '../src/panel.js';
import { createDom, createClock, tick } from './fakedom.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

function assertCrispTexts(threats, label) {
  for (const t of threats) {
    assert.equal(typeof t.text, 'string', `${label}: text must be string`);
    assert.ok(t.text.length > 0 && !t.text.includes('\n'), `${label}: single line text`);
    const wc = words(t.text);
    assert.ok(wc <= 20, `${label}: word count ${wc} <= 20 ("${t.text}")`);
  }
}

async function settle(clock, ms = 1000, step = 40) {
  for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); }
}

const el = (dom, tag, cls = '', text = '', attrs = {}) => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  return n;
};

// ---- 1. Mate-in-1 threats ----
test('detectOpponentThreats: Scholar\'s mate, back-rank mate, and underpromotion mate-in-1', () => {
  // Scholar's mate threat: 1. e4 e5 2. Bc4 Nc6 3. Qh5 (Black to move) -> Threat: mate on f7 with Qxf7#.
  const scholars = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
  const t1 = detectOpponentThreats(scholars);
  assert.equal(t1.length, 1);
  assert.equal(t1[0].kind, 'mate');
  assert.equal(t1[0].from, 'h5');
  assert.equal(t1[0].to, 'f7');
  assert.equal(t1[0].san, 'Qxf7#');
  assert.equal(t1[0].text, 'Threat: mate on f7 with Qxf7#.');
  assertCrispTexts(t1, 'scholars');

  // Back-rank mate threat: Black Rd8 threatens Rd1#
  const backRank = '3r2k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1';
  const t2 = detectOpponentThreats(backRank);
  assert.equal(t2.length, 1);
  assert.equal(t2[0].kind, 'mate');
  assert.equal(t2[0].from, 'd8');
  assert.equal(t2[0].to, 'd1');
  assert.equal(t2[0].san, 'Rd1#');
  assert.equal(t2[0].text, 'Threat: mate on d1 with Rd1#.');
  assertCrispTexts(t2, 'backRank');

  // Smothered knight underpromotion mate-in-1: White pawn on f7 threatens fxg8=N# (while fxg8=Q is NOT mate)
  const underpromo = '6r1/5Pbp/6pk/6pr/8/8/8/2K5 b - - 0 1';
  const t3 = detectOpponentThreats(underpromo);
  assert.ok(t3.length >= 1);
  assert.equal(t3[0].kind, 'mate');
  assert.equal(t3[0].from, 'f7');
  assert.equal(t3[0].to, 'g8');
  assert.equal(t3[0].san, 'fxg8=N#');
  assertCrispTexts(t3, 'underpromo');
});

// ---- 2. Hanging (undefended) pieces & pinned defenders ----
test('detectOpponentThreats: undefended hanging queen, rook, bishop, knight, pawn, and pinned defender', () => {
  const cases = [
    ['queen', '7k/3r4/8/8/3Q4/8/8/K7 w - - 0 1', 'd7', 'd4'],
    ['rook', '7k/1b6/8/8/4R3/8/8/K7 w - - 0 1', 'b7', 'e4'],
    ['bishop', '7k/8/8/4n3/2B5/8/8/K7 w - - 0 1', 'e5', 'c4'],
    ['knight', '7k/8/5q2/8/8/5N2/8/1K6 w - - 0 1', 'f6', 'f3'],
    ['pawn', 'rnbqkbnr/pppp1ppp/8/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 1 2', 'h5', 'e5'],
  ];
  for (const [piece, fen, from, to] of cases) {
    const res = detectOpponentThreats(fen);
    assert.equal(res.length, 1, `${piece}: expected 1 threat, got ${JSON.stringify(res)}`);
    assert.equal(res[0].kind, 'hanging', piece);
    assert.equal(res[0].from, from, piece);
    assert.equal(res[0].to, to, piece);
    assert.match(res[0].text, new RegExp(`undefended ${piece} on ${to}`, 'i'));
    assertCrispTexts(res, piece);
  }

  // Pinned user defender: Be2 is pinned to Ke1 by Re8, so Rc8 attacks an effectively undefended Nc4
  const pinnedDef = '2r1r1k1/8/8/8/2N5/8/4B3/4K3 w - - 0 1';
  const tp = detectOpponentThreats(pinnedDef);
  assert.equal(tp.length, 1);
  assert.equal(tp[0].kind, 'hanging');
  assert.equal(tp[0].from, 'c8');
  assert.equal(tp[0].to, 'c4');
  assertCrispTexts(tp, 'pinnedDefender');
});

// ---- 3. Lower-value attacker threatening higher-value defended piece ----
test('detectOpponentThreats: lower-value attacker threatening higher-value defended piece', () => {
  // Pawn on d5 threatens defended White Queen on e4
  const pawnVsQ = '7k/8/8/3p4/4Q3/3P1N2/8/K7 w - - 0 1';
  const r1 = detectOpponentThreats(pawnVsQ);
  assert.equal(r1.length, 1);
  assert.equal(r1[0].kind, 'capture');
  assert.equal(r1[0].from, 'd5');
  assert.equal(r1[0].to, 'e4');
  assert.equal(r1[0].text, 'Threat: pawn on d5 threatens your queen on e4.');
  assertCrispTexts(r1, 'pawnVsQ');

  // Pawn on b5 threatens defended Black Knight on c6
  const pawnVsN = 'r1bqkbnr/1ppppppp/2n5/1P6/8/8/P1PPPPPP/RNBQKBNR b KQkq - 0 1';
  const r2 = detectOpponentThreats(pawnVsN);
  assert.equal(r2.length, 1);
  assert.equal(r2[0].kind, 'capture');
  assert.equal(r2[0].from, 'b5');
  assert.equal(r2[0].to, 'c6');
  assert.equal(r2[0].text, 'Threat: pawn on b5 threatens your knight on c6.');
  assertCrispTexts(r2, 'pawnVsN');

  // Bishop on b7 threatens defended Rook on e4
  const bishopVsR = '7k/1b6/8/8/4R3/8/8/K3R3 w - - 0 1';
  const r3 = detectOpponentThreats(bishopVsR);
  assert.equal(r3.length, 1);
  assert.equal(r3[0].kind, 'capture');
  assert.equal(r3[0].from, 'b7');
  assert.equal(r3[0].to, 'e4');
  assertCrispTexts(r3, 'bishopVsR');
});

// ---- 4. Active forks ----
test('detectOpponentThreats: active forks (knight, pawn, undefended multi-target) and non-fork guard', () => {
  // Black knight on c2 forks defended Queen on d4 and Rook on a1 (without duplicating c2->a1)
  const knightFork = '6k1/8/8/8/3Q4/4P3/2n2P2/R2R2K1 w - - 0 1';
  const f1 = detectOpponentThreats(knightFork);
  assert.equal(f1.length, 1);
  assert.equal(f1[0].kind, 'fork');
  assert.equal(f1[0].from, 'c2');
  assert.equal(f1[0].to, 'd4');
  assert.deepEqual(f1[0].targets, ['d4', 'a1']);
  assert.equal(f1[0].text, 'Threat: knight on c2 forks your queen and rook.');
  assertCrispTexts(f1, 'knightFork');

  // Black pawn on d5 forks White Bishop on e4 and Knight on c4 (both defended by d3)
  const pawnFork = '7k/8/8/3p4/2N1B3/3P4/8/K7 w - - 0 1';
  const f2 = detectOpponentThreats(pawnFork);
  assert.equal(f2.length, 1);
  assert.equal(f2[0].kind, 'fork');
  assert.equal(f2[0].from, 'd5');
  assert.equal(f2[0].targets.length, 2);
  assert.match(f2[0].text, /^Threat: pawn on d5 forks your (?:bishop and knight|knight and bishop)\.$/);
  assertCrispTexts(f2, 'pawnFork');

  // Non-fork: Nc2 attacks defended equal-value Be3 and undefended Pa3 -> single hanging pawn threat, NOT a fork
  const nonFork = '7k/8/8/8/8/P3B3/2n2P2/6K1 w - - 0 1';
  const f3 = detectOpponentThreats(nonFork);
  assert.equal(f3.length, 1);
  assert.equal(f3[0].kind, 'hanging');
  assert.equal(f3[0].to, 'a3');

  // Bishop fork on two undefended pieces (rook + pawn)
  const undefFork = '7k/8/1R6/8/3b4/8/5P2/7K w - - 0 1';
  const f4 = detectOpponentThreats(undefFork);
  assert.equal(f4.length, 1);
  assert.equal(f4[0].kind, 'fork');
  assert.equal(f4[0].from, 'd4');
  assert.deepEqual(f4[0].targets, ['b6', 'f2']);
  assert.equal(f4[0].text, 'Threat: bishop on d4 forks your rook and pawn.');
  assertCrispTexts(f4, 'undefFork');
});

// ---- 5. Already-in-check case ----
test('detectOpponentThreats: already in check reports check (incl. double check) and skips null-move analysis', () => {
  // White Ke1 is in check from Black Qh4 (Ng3 can block). White also has an undefended Ra1, which must NOT trigger null-move capture threats.
  const inCheckFen = 'rnbqkbnr/pppp1ppp/8/4p3/5PPq/8/PPPPN2P/RNBQKB1R w KQkq - 1 3';
  const res = detectOpponentThreats(inCheckFen);
  assert.equal(res.length, 1);
  assert.equal(res[0].kind, 'check');
  assert.equal(res[0].from, 'h4');
  assert.equal(res[0].to, 'e1');
  assert.equal(res[0].text, 'In check: your king is attacked by the queen on h4.');
  assertCrispTexts(res, 'inCheck');

  // Double check (Black Rd8 + Bg4 both checking White Kd1; Kf1 escapes): reports up to max=2 check threats
  const dblCheck = '3rk3/8/8/8/6b1/8/8/3K4 w - - 0 1';
  const res2 = detectOpponentThreats(dblCheck, { lastOppMove: 'c8d8' });
  assert.equal(res2.length, 2);
  assert.equal(res2[0].kind, 'check');
  assert.equal(res2[0].from, 'd8', 'prioritizes lastOppMove.to on double check');
  assert.equal(res2[1].kind, 'check');
  assert.equal(res2[1].from, 'g4');
  assertCrispTexts(res2, 'dblCheck');
});

// ---- 6. False-alert suppression, pinned opponent piece, tie-breaking, max cap, malformed FENs ----
test('detectOpponentThreats: zero false alerts on openings/defended equal trades/pinned attackers and safe on bad input', () => {
  const quietFens = [
    ['startpos', START_FEN],
    ['after 1.e4 e5 2.Nf3 Nc6', 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3'],
    ['Italian 3.Bc4 Bc5 (f7/f2 defended by kings)', 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'],
    ['Ruy Lopez 3.Bb5 (defended Nc6, equal value)', 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3'],
    ['Queens Gambit 1.d4 d5 2.c4 (d5 defended by Qd8)', 'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2'],
    ['Queen attacking defended pawn', '7k/8/8/8/4P3/3P4/7K/4q3 w - - 0 1'],
    ['Pinned opponent knight (cannot legally fork or capture)', '4k3/8/8/4n3/2N5/3Q4/8/K3R3 w - - 0 1'],
  ];
  for (const [label, fen] of quietFens) {
    assert.deepEqual(detectOpponentThreats(fen), [], `expected 0 threats for ${label}`);
  }

  // Tie-breaking by lastOppMove.to on equal target values (two hanging knights: b3 attacked by Rb8, g3 attacked by Rg8)
  const tieFen = '1r4rk/8/8/8/8/1N4N1/8/K7 w - - 0 1';
  const tieB = detectOpponentThreats(tieFen, { lastOppMove: { from: 'b5', to: 'b8' } });
  assert.equal(tieB.length, 2);
  assert.equal(tieB[0].from, 'b8');
  const tieG = detectOpponentThreats(tieFen, { lastOppMove: 'g5g8' });
  assert.equal(tieG[0].from, 'g8');

  // max option cap
  assert.equal(detectOpponentThreats(tieFen, { max: 1 }).length, 1);
  assert.equal(detectOpponentThreats(tieFen, { max: 0 }).length, 0);

  // Garbage / malformed / kingless FENs never throw
  for (const bad of [null, undefined, '', 42, {}, [], 'not-a-fen', '8/8/8/8/8/8/8/8 w - - 0 1', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x - - 0 1']) {
    assert.doesNotThrow(() => detectOpponentThreats(bad, null));
    assert.deepEqual(detectOpponentThreats(bad, null), []);
  }
});

// ---- 6b. Panel idempotency (MutationObserver safety) & sticky height placement ----
test('panel.setThreats is MutationObserver-idempotent and accounts for threat callout height in place()', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  dom.body.appendChild(board);
  const panel = createPanel({ doc: dom.doc, getBoard: () => board });
  const sample = [{ kind: 'mate', from: 'h5', to: 'f7', text: 'Threat: mate on f7 with Qxf7#.' }];
  panel.setThreats(sample);
  const root = dom.doc.querySelector('[data-chessmate-panel]');
  const top = parseFloat(root.style.top);
  assert.ok(top + 44 <= 680 - 8 + 1, 'placed without clipping bottom');

  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 50; i++) panel.setThreats(sample);
  assert.equal(spy.queue.length, 0, 'repeated identical setThreats queues 0 DOM mutations');
  panel.setThreats([]);
  spy.queue.length = 0;
  for (let i = 0; i < 50; i++) panel.setThreats([]);
  assert.equal(spy.queue.length, 0, 'repeated empty setThreats queues 0 DOM mutations');
});

// ---- 7. Settings persistence & Options UI ----
test('threatAlerts settings persistence and options.html/options.js wiring', async () => {
  assert.equal(THREAT_ALERTS_KEY, 'chessmate.threatAlerts');
  assert.equal(DEFAULT_THREAT_ALERTS, true);
  assert.equal(normalizeThreatAlerts(undefined), true);
  assert.equal(normalizeThreatAlerts(false), false);

  const store = {};
  const storage = { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) };
  assert.equal(await loadThreatAlerts(storage), true);
  await saveThreatAlerts(false, storage);
  assert.equal(store[THREAT_ALERTS_KEY], false);
  assert.equal(await loadThreatAlerts(storage), false);

  const failing = { get: async () => { throw new Error('err'); }, set: async () => { throw new Error('quota'); } };
  assert.equal(await loadThreatAlerts(failing), true);
  assert.equal(await saveThreatAlerts(false, failing), false);
  assert.equal(await loadThreatAlerts(null), true);

  // options.html exposes #threatAlerts
  const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
  assert.match(html, /id="threatAlerts"/);
  assert.match(html, /Opponent threat alerts/);

  // options.js loads and toggles #threatAlerts cleanly
  const elems = new Map();
  for (const id of [
    'fairplayTitle', 'fairplayText', 'learning', 'useAi', 'provider',
    'endpoint', 'model', 'apiKey', 'blunderAlerts', 'threatAlerts', 'save', 'status',
    'err-provider', 'err-endpoint', 'err-model', 'err-apiKey',
  ]) {
    const listeners = {};
    elems.set(id, { id, value: '', checked: false, textContent: '', className: '', listeners, addEventListener(t, f) { listeners[t] = f; } });
  }
  const optMem = {};
  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  globalThis.document = { getElementById: (id) => elems.get(id) };
  globalThis.chrome = {
    storage: { local: { get: async (k) => ({ [k]: optMem[k] }), set: async (o) => Object.assign(optMem, o) } },
    permissions: { request: async () => true },
  };
  try {
    await import(`../src/options.js?threats=${Date.now()}`);
    await tick();
    assert.equal(elems.get('threatAlerts').checked, true, 'defaults ON');
    elems.get('threatAlerts').checked = false;
    elems.get('threatAlerts').listeners.change();
    await tick();
    assert.equal(optMem[THREAT_ALERTS_KEY], false);
    assert.equal(elems.get('status').textContent, 'Opponent threat alerts off.');
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

// ---- 8. End-to-end content.js integration (0ms user turn, opponent turn clear, live toggle OFF, #22 inactive gate) ----
test('content.js integration: 0ms threat alert on user turn, clears on opp turn & live toggle off, and respects #22 gate', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const store = {};
  const storageListeners = [];
  let workersCreated = 0;

  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: (fn) => storageListeners.push(fn) } },
  };

  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { workersCreated++; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('go')) {
        say('info depth 10 multipv 1 score cp 20 pv g7g6 h5f3');
        say('bestmove g7g6');
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();

  try {
    // Part A: #22 fail-closed gate on lobby even if board pieces show a hanging/mate threat
    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    const pageLobby = domLobby.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5'] });
    pageLobby.board.className = 'board flipped';
    domLobby.movePiece('e2', 'e4');
    domLobby.movePiece('e7', 'e5');
    domLobby.movePiece('f1', 'c4');
    domLobby.movePiece('b8', 'c6');
    domLobby.movePiece('d1', 'h5');
    const lobbyUi = el(domLobby, 'div', 'sidebar-play-component new-game-index-component');
    lobbyUi.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobbyUi);

    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage,
    });
    await settle(clockLobby, 600);
    assert.equal(workersCreated, 0, 'inactive lobby keeps zero-engine invariant');
    assert.equal(findOverlay(pageLobby.board), null, 'inactive lobby draws zero threat overlays');
    assert.equal(domLobby.doc.querySelector('[data-chessmate-threat]'), null, 'inactive lobby shows zero threat callouts');
    wLobby.stop();

    // Part B: Active game, flipped board (user is Black), Scholar's mate threat after 3. Qh5
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5'] });
    page.board.className = 'board flipped';
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('f1', 'c4');
    dom.movePiece('b8', 'c6');
    dom.movePiece('d1', 'h5');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/3901' }, chromeApi: api, storage,
    });

    // At 160ms (after 120ms observer coalesce, BEFORE 300ms Stockfish debounce completes), threat alert is ALREADY rendered (0ms)!
    await settle(clock, 160);
    const threatCallout = dom.doc.querySelector('[data-chessmate-threat]');
    assert.ok(threatCallout && threatCallout.style.display === 'flex', '0ms threat callout shown before engine finishes');
    assert.ok(threatCallout.textContent.includes('Qxf7#'));
    const threatLayer = findOverlay(page.board)?.querySelector('[data-chessmate-threats]');
    assert.ok(threatLayer, '0ms dashed crimson threat arrow rendered on flipped board');

    // After Stockfish completes (~500ms total), green move arrow and threat layer coexist
    await settle(clock, 600);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'primary green arrow shown');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-threats]'), 'threat layer preserved alongside green arrow');
    assert.equal(dom.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex');

    // Live toggle OFF via storage.onChanged immediately clears threat overlay & panel callout while preserving move suggestion
    for (const fn of storageListeners) fn({ [THREAT_ALERTS_KEY]: { newValue: false } }, 'local');
    await tick();
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-threats]'), null, 'live toggle off clears threat SVG layer');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'primary move arrow kept');
    assert.equal(dom.doc.querySelector('[data-chessmate-threat]')?.style.display, 'none', 'live toggle off hides THREAT callout');

    // Toggle back ON restores threat layer & callout; then playing a move (opponent's turn) clears both
    for (const fn of storageListeners) fn({ [THREAT_ALERTS_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-threats]'), 'live toggle on restores threat SVG layer');
    assert.equal(dom.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex');

    dom.movePiece('g7', 'g6');
    page.addMove('g6');
    await tick();
    await settle(clock, 400);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'opponent turn clears threat SVG layer and overlay');
    assert.equal(dom.doc.querySelector('[data-chessmate-threat]')?.style.display, 'none', 'opponent turn clears THREAT callout');

    // Return to user turn with hanging/mate threat, then end game -> #22 fail-closed gate clears threats immediately
    dom.movePiece('h5', 'h4');
    page.addMove('Qh4');
    await tick();
    await settle(clock, 200);
    // Game over modal appears on board
    dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Checkmate'));
    await tick();
    await settle(clock, 200);
    assert.equal(findOverlay(page.board), null, 'game-over clears threat overlay');
    assert.equal(dom.doc.querySelector('[data-chessmate-threat]')?.style.display, 'none', 'game-over clears THREAT callout');
    assert.equal(dom.runaway, false);

    watcher.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 9. Regression: Repro A (engine failure + retry) & Repro B (best: null) keep SVG + THREAT callout synced ----
test('regression: board/panel threats stay synced across onClear() during engine failure retry and best:null', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const storage = { get: async () => ({}), set: async () => {} };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: () => {} } },
  };
  globalThis.chrome = api;

  const content = await import('../src/content.js');

  try {
    // Repro A: Engine fails on first attempt, benign DOM mutation triggers retry -> onClear() -> panel.clear() while sig === lastThreatSig
    let attempts = 0;
    content.__resetEngine(Promise.resolve({
      analyze: async () => {
        attempts++;
        if (attempts === 1) throw new Error('offline');
        return {
          best: { from: 'g7', to: 'g6', promotion: null },
          evalCp: 20,
          pv: ['g7g6', 'h5f3'],
          lines: [{ best: { from: 'g7', to: 'g6', promotion: null }, evalCp: 20, pv: ['g7g6', 'h5f3'], multipv: 1 }],
        };
      },
      stop() {},
      dispose() {},
    }));

    const domA = createDom();
    const clockA = createClock();
    globalThis.MutationObserver = domA.MutationObserver;
    const pageA = domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5'] });
    pageA.board.className = 'board flipped';
    domA.movePiece('e2', 'e4');
    domA.movePiece('e7', 'e5');
    domA.movePiece('f1', 'c4');
    domA.movePiece('b8', 'c6');
    domA.movePiece('d1', 'h5');
    domA.body.appendChild(el(domA, 'button', 'abort-button', 'Abort'));

    const wA = content.start(domA.doc, {
      setTimer: clockA.setTimer, clearTimer: clockA.clearTimer, now: clockA.now,
      loc: { pathname: '/game/live/3905' }, chromeApi: api, storage,
    });

    await settle(clockA, 160);
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-threats]'), 'Repro A: initial SVG threats rendered');
    assert.equal(domA.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'Repro A: initial THREAT callout visible');

    // Engine rejects at 300ms (turn.js clears lastFen for retry)
    await settle(clockA, 300);
    assert.equal(attempts, 1);
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-threats]'));
    assert.equal(domA.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex');

    // Benign board DOM mutation triggers retry -> onClear() -> panel.clear(), while syncThreats sees cached sig
    pageA.board.setAttribute('data-dummy', '1');
    await settle(clockA, 160);
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-threats]'), 'Repro A: SVG threats preserved after onClear retry');
    assert.equal(domA.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'Repro A: THREAT callout stays visible after onClear retry');

    // Wait for retry analyze() to succeed
    await settle(clockA, 400);
    assert.equal(attempts, 2);
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow]'), 'Repro A: move arrow renders on retry');
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-threats]'), 'Repro A: SVG threats kept alongside arrow');
    assert.equal(domA.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'Repro A: THREAT callout kept alongside suggestion');
    wA.stop();

    // Repro B: Engine resolves { best: null } -> turn.js calls onClear() asynchronously with no subsequent syncThreats()
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({ best: null, evalCp: null, mate: null, pv: [], lines: [] }),
      stop() {},
      dispose() {},
    }));

    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5'] });
    pageB.board.className = 'board flipped';
    domB.movePiece('e2', 'e4');
    domB.movePiece('e7', 'e5');
    domB.movePiece('f1', 'c4');
    domB.movePiece('b8', 'c6');
    domB.movePiece('d1', 'h5');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));

    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/3906' }, chromeApi: api, storage,
    });

    await settle(clockB, 160);
    assert.ok(findOverlay(pageB.board)?.querySelector('[data-chessmate-threats]'), 'Repro B: initial SVG threats rendered');
    assert.equal(domB.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'Repro B: initial THREAT callout visible');

    // Debounce completes at 300ms with { best: null } -> calls onClear() -> flow.clear() -> panel.clear()
    await settle(clockB, 400);
    assert.ok(findOverlay(pageB.board)?.querySelector('[data-chessmate-threats]'), 'Repro B: SVG threats preserved when best is null');
    assert.equal(domB.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'Repro B: THREAT callout stays synced when best is null');
    assert.equal(domB.doc.querySelector('[data-chessmate-panel]')?.style.display, 'flex', 'Repro B: panel remains visible for THREAT callout');

    // Moving onto opponent's turn still explicitly clears both SVG and panel THREAT callout
    domB.movePiece('g7', 'g6');
    pageB.addMove('g6');
    await tick();
    await settle(clockB, 300);
    assert.equal(findOverlay(pageB.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'Repro B: opponent turn still clears threat SVG');
    assert.equal(domB.doc.querySelector('[data-chessmate-threat]')?.style.display, 'none', 'Repro B: opponent turn still clears THREAT callout');
    wB.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 10. Regression: no synchronous startup flash when stored threatAlerts is false; storage:null remains synchronous ----
test('regression: no startup flash when stored threatAlerts is false, and storage:null stays synchronous', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const mountScholars = () => {
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5'] });
    page.board.className = 'board flipped';
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('f1', 'c4');
    dom.movePiece('b8', 'c6');
    dom.movePiece('d1', 'h5');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    return { dom, clock, page };
  };

  try {
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'g7', to: 'g6', promotion: null },
        evalCp: 20,
        pv: ['g7g6', 'h5f3'],
        lines: [{ best: { from: 'g7', to: 'g6', promotion: null }, evalCp: 20, pv: ['g7g6', 'h5f3'], multipv: 1 }],
      }),
      stop() {},
      dispose() {},
    }));

    // 1. Stored threatAlerts = false (deferred storage read): zero threat flash at t=0, during pending load, or after settle
    let resolveFalseGet;
    const falseStorage = {
      get: (k) => (k === THREAT_ALERTS_KEY ? new Promise((r) => { resolveFalseGet = r; }) : Promise.resolve({})),
      set: async () => {},
    };
    const apiFalse = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: falseStorage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiFalse;

    const { dom: domF, clock: clockF, page: pageF } = mountScholars();
    const wF = content.start(domF.doc, {
      setTimer: clockF.setTimer, clearTimer: clockF.clearTimer, now: clockF.now,
      loc: { pathname: '/game/live/3907' }, chromeApi: apiFalse, storage: falseStorage,
    });
    assert.equal(findOverlay(pageF.board)?.querySelector('[data-chessmate-threats]') || null, null, 't=0: no SVG threat flash before storage resolves');
    assert.equal(domF.doc.querySelector('[data-chessmate-threat]') || null, null, 't=0: no THREAT callout flash before storage resolves');

    await settle(clockF, 160);
    assert.equal(findOverlay(pageF.board)?.querySelector('[data-chessmate-threats]') || null, null, 'pending: still no SVG threat flash');
    assert.equal(domF.doc.querySelector('[data-chessmate-threat]') || null, null, 'pending: still no THREAT callout flash');

    resolveFalseGet({ [THREAT_ALERTS_KEY]: false });
    await settle(clockF, 600);
    assert.equal(findOverlay(pageF.board)?.querySelector('[data-chessmate-threats]') || null, null, 'settled false: never renders SVG threats');
    assert.equal(domF.doc.querySelector('[data-chessmate-threat]') || null, null, 'settled false: never renders THREAT callout');
    assert.ok(findOverlay(pageF.board)?.querySelector('[data-chessmate-arrow]'), 'settled false: normal move suggestion still renders');
    wF.stop();

    // 2. Stored threatAlerts = true (deferred): silent at t=0, renders as soon as storage resolves (before Stockfish 300ms)
    let resolveTrueGet;
    const trueStorage = {
      get: (k) => (k === THREAT_ALERTS_KEY ? new Promise((r) => { resolveTrueGet = r; }) : Promise.resolve({})),
      set: async () => {},
    };
    const apiTrue = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: trueStorage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiTrue;

    const { dom: domT, clock: clockT, page: pageT } = mountScholars();
    const wT = content.start(domT.doc, {
      setTimer: clockT.setTimer, clearTimer: clockT.clearTimer, now: clockT.now,
      loc: { pathname: '/game/live/3908' }, chromeApi: apiTrue, storage: trueStorage,
    });
    assert.equal(findOverlay(pageT.board)?.querySelector('[data-chessmate-threats]') || null, null, 't=0: waits for storage read');
    resolveTrueGet({ [THREAT_ALERTS_KEY]: true });
    await tick();
    assert.ok(findOverlay(pageT.board)?.querySelector('[data-chessmate-threats]'), 'draws SVG threats immediately once storage resolves true');
    assert.equal(domT.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'shows THREAT callout immediately once storage resolves true');
    wT.stop();

    // 3. Explicit storage: null remains immediately synchronous at t=0
    globalThis.chrome = undefined;
    const { dom: domN, clock: clockN, page: pageN } = mountScholars();
    const wN = content.start(domN.doc, {
      setTimer: clockN.setTimer, clearTimer: clockN.clearTimer, now: clockN.now,
      loc: { pathname: '/game/live/3909' }, chromeApi: { runtime: { sendMessage: async () => ({}) } }, storage: null,
    });
    assert.ok(findOverlay(pageN.board)?.querySelector('[data-chessmate-threats]'), 'storage:null renders SVG threats synchronously');
    assert.equal(domN.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'storage:null renders THREAT callout synchronously');
    wN.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
