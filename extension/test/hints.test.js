// Comprehensive tests for P8 Hint Ladder (3-step progressive disclosure, issue #43).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HINT_LEVEL_KEY,
  DEFAULT_HINT_LEVEL,
  HINT_LEVELS,
  normalizeHintLevel,
  hintLevelList,
  loadHintLevel,
  saveHintLevel,
  formatPieceHint,
  formatPrincipleHint,
} from '../src/hints.js';
import { OPENINGS } from '../src/openings.js';
import { explainMove, MAX_WORDS, MAX_CHARS } from '../src/explainer.js';
import { findOverlay } from '../src/overlay.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { THREAT_PLANNER_KEY } from '../src/threats.js';
import { bannerText } from '../src/blunder.js';
import { createDom, createClock, tick } from './fakedom.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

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

// ---- 1. Registry, prototype safety, and storage persistence ----
test('HINT_LEVELS registry, prototype-safe normalizeHintLevel, and chrome.storage persistence', async () => {
  assert.equal(HINT_LEVEL_KEY, 'chessmate.hintLevel');
  assert.equal(DEFAULT_HINT_LEVEL, 'full');
  assert.deepEqual(hintLevelList().map((h) => [h.id, h.label]), [
    ['piece', 'Piece'],
    ['principle', 'Idea'],
    ['full', 'Arrow'],
  ]);
  assert.deepEqual(Object.keys(HINT_LEVELS), ['piece', 'principle', 'full']);

  for (const id of ['piece', 'principle', 'full']) {
    assert.equal(normalizeHintLevel(id), id);
  }
  for (const bad of [
    undefined, null, '', 0, 42, {}, [], ['piece'], 'FULL', ' piece',
    '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf',
  ]) {
    assert.equal(normalizeHintLevel(bad), DEFAULT_HINT_LEVEL, String(bad));
  }

  const store = {};
  const storage = { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) };
  assert.equal(await loadHintLevel(storage), 'full');
  assert.equal(await saveHintLevel('piece', storage), 'piece');
  assert.equal(store[HINT_LEVEL_KEY], 'piece');
  assert.equal(await loadHintLevel(storage), 'piece');
  assert.equal(await saveHintLevel('principle', storage), 'principle');
  assert.equal(await loadHintLevel(storage), 'principle');

  assert.equal(await saveHintLevel('__proto__', storage), 'full');
  assert.equal(store[HINT_LEVEL_KEY], 'full');
  assert.equal(await loadHintLevel({ get: async () => ({ [HINT_LEVEL_KEY]: 'constructor' }) }), 'full');

  const failing = { get: async () => { throw new Error('err'); }, set: async () => { throw new Error('quota'); } };
  assert.equal(await loadHintLevel(failing), 'full');
  assert.equal(await saveHintLevel('piece', failing), 'piece');
  assert.equal(await loadHintLevel(null), 'full');
});

// ---- 2. formatPieceHint ----
test('formatPieceHint formats piece type / castling / safe fallback and never leaks destination square or SAN', () => {
  assert.deepEqual(formatPieceHint(START_FEN, 'g1f3'), { heading: 'Move your knight', from: 'g1' });
  assert.deepEqual(formatPieceHint(START_FEN, { from: 'e2', to: 'e4', promotion: null }), { heading: 'Move your pawn', from: 'e2' });
  assert.deepEqual(formatPieceHint('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', 'f1c4'), { heading: 'Move your bishop', from: 'f1' });
  assert.deepEqual(formatPieceHint('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 3 3', 'd1h5'), { heading: 'Move your queen', from: 'd1' });
  assert.deepEqual(formatPieceHint('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', 'd1e1'), { heading: 'Move your rook', from: 'd1' });

  const castleFen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  assert.deepEqual(formatPieceHint(castleFen, 'e1g1'), { heading: 'Castle', from: 'e1' });
  assert.deepEqual(formatPieceHint(castleFen, 'e1c1'), { heading: 'Castle', from: 'e1' });
  assert.deepEqual(formatPieceHint('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', 'e8g8'), { heading: 'Castle', from: 'e8' });
  assert.deepEqual(formatPieceHint(castleFen, 'e1e2'), { heading: 'Move your king', from: 'e1' });

  // Promotion never spoils =Q or e8
  const promoFen = '6k1/4Pppp/8/8/8/8/8/4R1K1 w - - 0 1';
  const promoHint = formatPieceHint(promoFen, { from: 'e7', to: 'e8', promotion: 'q' });
  assert.deepEqual(promoHint, { heading: 'Move your pawn', from: 'e7' });
  assert.ok(!promoHint.heading.includes('e8') && !promoHint.heading.includes('=Q') && !promoHint.heading.includes('e7'));

  // Partial { from } and fallbacks
  assert.deepEqual(formatPieceHint(START_FEN, { from: 'b1' }), { heading: 'Move your knight', from: 'b1' });
  assert.deepEqual(formatPieceHint('garbage', 'g1f3'), { heading: 'Move this piece', from: 'g1' });
  assert.deepEqual(formatPieceHint(START_FEN, 'e7e5'), { heading: 'Move this piece', from: 'e7' });
  assert.deepEqual(formatPieceHint(START_FEN, null), { heading: 'Move this piece', from: null });
  assert.deepEqual(formatPieceHint(null, { from: 'z9', to: 'a1' }), { heading: 'Move this piece', from: null });
});

// ---- 3. formatPrincipleHint ----
test('formatPrincipleHint redacts algebraic squares, UCI, and SAN tokens cleanly within 1 sentence <= 25 words', () => {
  assert.equal(
    formatPrincipleHint('Win the undefended queen on g5.', {
      fen: 'rnb1kbnr/pppp1ppp/8/4P1q1/8/8/PPP1PPPP/RNBQKBNR w KQkq - 1 3',
      move: 'c1g5',
    }),
    'Win the undefended queen.',
  );
  assert.equal(formatPrincipleHint('Win the undefended queen on g5.'), 'Win the undefended queen.');

  const crispPrinciple = 'Stake out central space with your pawn to open lines for your minor pieces.';
  assert.equal(formatPrincipleHint(crispPrinciple, { fen: START_FEN, move: 'e2e4' }), crispPrinciple);

  assert.equal(
    formatPrincipleHint('Capture the queen on d5 to win material.', { fen: START_FEN, move: 'e4d5' }),
    'Capture the queen to win material.',
  );
  assert.equal(
    formatPrincipleHint('Save your attacked knight by moving it to safety on c3.', { fen: START_FEN, move: 'b1c3' }),
    'Save your attacked knight by moving it to safety.',
  );
  assert.equal(
    formatPrincipleHint('Play Nf3 to develop your knight toward f3.', { fen: START_FEN, move: 'g1f3' }),
    'Develop your knight.',
  );
  assert.equal(
    formatPrincipleHint('1. e4 e5 2. Nf3 develops your knight toward the centre.'),
    'Develops your knight toward the centre.',
  );
  assert.equal(
    formatPrincipleHint('Play O-O to tuck your king safely on g1.'),
    'Tuck your king safely.',
  );

  // SAN-only / empty text falls back cleanly via explainMove (when fen+move given) or generic principle
  const fbFromMove = formatPrincipleHint('Nf3.', { fen: START_FEN, move: 'g1f3' });
  assert.doesNotMatch(fbFromMove, /\b[a-h][1-8]\b/i);
  assert.match(fbFromMove, /Develop your knight/i);
  const fbGeneric = formatPrincipleHint('', {});
  assert.ok(words(fbGeneric) >= 4 && words(fbGeneric) <= 25);

  // Multi-sentence LLM / markdown text is strictly 1 sentence <= 25 words
  const multi = formatPrincipleHint('**Why:** Win the queen on g5. Also g1f3 or Qxg5# works great and keeps control of e4 and d5 forever and ever.');
  assert.equal(multi.split(/[.!?]+/).filter(Boolean).length, 1, multi);
  assert.ok(words(multi) <= MAX_WORDS && multi.length <= MAX_CHARS, multi);
  assert.doesNotMatch(multi, /\b[a-h][1-8]\b/i);
  assert.doesNotMatch(multi, /Qxg5|g1f3/);

  // Exhaustive sweep over every curated opening note in OPENINGS + tactical explainer outputs
  const sanRe = /\b(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8]|[a-h][1-8]=[QRBN])[+#!?]?\b/;
  const sqRe = /\b[a-h][1-8]\b/i;
  for (const def of Object.values(OPENINGS)) {
    for (const entry of def.book.values()) {
      const out = formatPrincipleHint(entry.note, { move: entry.uci });
      assert.ok(words(out) >= 2 && words(out) <= MAX_WORDS, `${entry.openingId}: ${out}`);
      assert.ok(out.length <= MAX_CHARS, out);
      assert.equal(out.split(/[.!?]+/).filter(Boolean).length, 1, `1 sentence: ${out}`);
      assert.doesNotMatch(out, sqRe, `leaked square in ${entry.openingId}: "${entry.note}" -> "${out}"`);
      assert.doesNotMatch(out, sanRe, `leaked SAN in ${entry.openingId}: "${entry.note}" -> "${out}"`);
    }
  }
  const exSamples = [
    explainMove({ fen: 'rnb1kbnr/pppp1ppp/8/4P1q1/8/8/PPP1PPPP/RNBQKBNR w KQkq - 1 3', best: 'c1g5' }),
    explainMove({ fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', best: 'f1b5' }),
    explainMove({ fen: 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', best: 'e1g1' }),
    explainMove({ fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', best: 'd1e1', mate: 2 }),
  ];
  for (const txt of exSamples) {
    const out = formatPrincipleHint(txt);
    assert.ok(words(out) >= 2 && words(out) <= MAX_WORDS && out.length <= MAX_CHARS);
    assert.doesNotMatch(out, sqRe);
    assert.doesNotMatch(out, sanRe);
  }

  // Reviewer & QA regression vectors: boundaries (—/–/-///:), LAN, figurines, lowercase o-o, abbreviations, degenerate phrasing
  const regressionCases = [
    ['Play Bc4—targeting f7—to build pressure against the enemy king.', { move: 'f1c4' }],
    ['Play Bc4/Bb5 to pressure the center.', { move: 'f1c4' }],
    ['Compare Nf3/Bc4 for quick development.', {}],
    ['Win immediately with Qxf7#—checkmate is forced.', {}],
    ['Why:Nxc7+ wins the rook.', {}],
    ['Play Ng1-f3 to develop.', { move: 'g1f3' }],
    ['Play Qd1-h5 to threaten mate.', {}],
    ['Play ♕xf7# to win on the spot.', {}],
    ['Play o-o to tuck your king away safely.', {}],
    ['Wait—O-O—keeps the king safe.', { move: 'e1g1' }],
    ['Win with Qa4+—forcing the king to move.', { move: 'd1a4' }],
    ['Promote with e8=Q+ to win the endgame.', {}],
    ['Play Qxf7# and win immediately.', {}],
    ['Push e4! to seize central space.', {}],
    ['Avoid 1...Qh4+ by developing cleanly.', {}],
    ['Control the e4-square and d5-square.', {}],
    ['Attack the f7-pawn immediately.', {}],
    ['Use (Nxc7+) to fork the king and rook.', {}],
    ['Target f7, e5, and d4 to dominate the board.', {}],
    ['Why: 1. e4 e5 2. Nf3 develops your knight.', {}],
    ['1... c5', { move: 'c7c5' }],
  ];
  const broadSanRe = /(?:O-O(?:-O)?|o-o(?:-o)?|0-0(?:-0)?|[KQRBN♔♕♖♗♘♚♛♜♝♞](?:[a-h][1-8]?|[1-8])?[x×-]?[a-h][1-8]|♕|♘|♗|♖|♔)/;
  for (const [input, opt] of regressionCases) {
    const out = formatPrincipleHint(input, opt);
    assert.ok(words(out) >= 2 && words(out) <= MAX_WORDS && out.length <= MAX_CHARS, `${input} -> ${out}`);
    assert.doesNotMatch(out, sqRe, `leaked square in "${input}" -> "${out}"`);
    assert.doesNotMatch(out, broadSanRe, `leaked SAN/figurine in "${input}" -> "${out}"`);
    assert.doesNotMatch(out, /\(\)|-square|-pawn|key squares,\s+and\s+key squares|key squares\s+squares/i, `mangled "${input}" -> "${out}"`);
    assert.doesNotMatch(out, /^(?:Key squares\.|And |With |Avoid by |Promote with |Push to )/i, `degenerate "${input}" -> "${out}"`);
  }

  // Exact structural checks on abbreviations & specific Reviewer/QA outputs
  assert.equal(formatPrincipleHint('Develop pieces, e.g. knights and bishops, toward the center.'), 'Develop pieces, e.g. knights and bishops, toward the center.');
  assert.equal(formatPrincipleHint('Capture exd6 e.p. to open the d-file.'), 'Capture e.p. to open the d-file.');
  assert.equal(formatPrincipleHint('Play cxd5 e.p. to remove the passed pawn.', { move: 'c5d6' }), 'Play e.p. to remove the passed pawn.');
  assert.equal(formatPrincipleHint('Win immediately with Qxf7#—checkmate is forced.'), 'Win immediately—checkmate is forced.');
  assert.equal(formatPrincipleHint('Win with Qa4+—forcing the king to move.', { move: 'd1a4' }), 'Win—forcing the king to move.');
  assert.equal(formatPrincipleHint('Why: 1. e4 e5 2. Nf3 develops your knight.'), 'Develops your knight.');
  assert.equal(formatPrincipleHint('Control the e4-square.'), 'Control the central square.');
  assert.equal(formatPrincipleHint('Control the e4-square and d5-square.'), 'Control key squares.');
  assert.equal(formatPrincipleHint('Attack the f7-pawn immediately.'), 'Attack the key pawn immediately.');
  assert.equal(formatPrincipleHint('Use (Nxc7+) to fork the king and rook.'), 'Fork the king and rook.');
  assert.equal(formatPrincipleHint('Target f7, e5, and d4 to dominate the board.'), 'Target key squares to dominate the board.');
  assert.equal(formatPrincipleHint('Promote with e8=Q+ to win the endgame.'), 'Promote to win the endgame.');
  assert.equal(formatPrincipleHint('Play Qxf7# and win immediately.'), 'Win immediately.');
  assert.equal(formatPrincipleHint('Push e4! to seize central space.'), 'Push your pawn to seize central space.');
  assert.equal(formatPrincipleHint('Avoid 1...Qh4+ by developing cleanly.'), 'Avoid that threat by developing cleanly.');
  assert.notEqual(formatPrincipleHint('1... c5', { move: 'c7c5' }), 'Key squares.');

  // bannerText withhold SAN option
  assert.equal(bannerText({ kind: 'opp', best: { san: 'Bxg5' } }, { revealMove: false }), 'Opponent blundered! Find the winning move.');
  assert.equal(bannerText({ kind: 'opp', best: { san: 'Bxg5' } }), 'Opponent blundered! Take the gain: Bxg5');
});

// ---- 4. End-to-end content.js integration ----
test('content.js integration: Hint Ladder (Piece | Idea | Arrow), 0-cost live toggle, Book/Mate/Planned/Threats, anti-flash guard, and #22 gate', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const store = {};
  const storageListeners = [];
  let workersCreated = 0;
  let goCalls = 0;
  let llmCalls = 0;
  let engineMode = 'scholars'; // 'scholars' | 'mate3' | 'freeQueen'

  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (m) => {
        if (m?.type === 'chessmate:explain') {
          llmCalls++;
          return { text: 'Win the undefended queen on h5 and keep attacking f7.', source: 'llm' };
        }
        return { ok: true };
      },
    },
    storage: {
      local: storage,
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
    },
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
        goCalls++;
        if (engineMode === 'mate3') {
          say('info depth 10 multipv 1 score mate 3 pv d1d8 b8d8 e2e8 d8e8 e1e8');
          say('bestmove d1d8');
        } else if (engineMode === 'freeQueen') {
          say('info depth 10 multipv 1 score cp 900 pv c1g5 d7d6');
          say('bestmove c1g5');
        } else {
          // Scholar's setup 1. e4 e5 2. Bc4 Nc6 -> Qh5 plants Qxf7#
          say('info depth 10 multipv 1 score cp 35 pv d1h5 g7g6 h5f3');
          say('info depth 10 multipv 2 score cp 20 pv g1f3 g8f6');
          say('bestmove d1h5');
        }
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();

  const hintPill = (dom, id) => dom.doc.querySelector(`[data-chessmate-hint-level="${id}"]`);
  const moveEl = (dom) => dom.doc.querySelector('[data-chessmate-move]');
  const bodyEl = (dom) => dom.doc.querySelector('[data-chessmate-body]');
  const plannedEl = (dom) => dom.doc.querySelector('[data-chessmate-planned]');
  const mateEl = (dom) => dom.doc.querySelector('[data-chessmate-mate]');
  const mateBadge = (dom) => dom.doc.querySelector('[data-chessmate-mate-badge]');
  const mateLine = (dom) => dom.doc.querySelector('[data-chessmate-mate-line]');

  try {
    // Part A: Pre-game lobby (#22 gate): Hint selector works & persists with 0 Stockfish / 0 LLM / 0 overlay
    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    const pageLobby = domLobby.makeLivePage({ moveListEmpty: true });
    const lobbyUi = el(domLobby, 'div', 'sidebar-play-component new-game-index-component');
    lobbyUi.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobbyUi);

    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage,
    });
    await settle(clockLobby, 400);
    assert.equal(hintPill(domLobby, 'full')?.getAttribute('aria-checked'), 'true');
    hintPill(domLobby, 'piece').click();
    await tick();
    assert.equal(store[HINT_LEVEL_KEY], 'piece');
    assert.equal(hintPill(domLobby, 'piece')?.getAttribute('aria-checked'), 'true');
    assert.equal(workersCreated, 0);
    assert.equal(goCalls, 0);
    assert.equal(llmCalls, 0);
    assert.equal(findOverlay(pageLobby.board), null);
    wLobby.stop();

    // Part B: Active Scholar's game (useAi: true) -> starts in Arrow (full), switches Piece <-> Idea <-> Arrow with 0 extra engine/LLM calls
    delete store[HINT_LEVEL_KEY];
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };
    store[THREAT_PLANNER_KEY] = true;
    engineMode = 'scholars';
    workersCreated = 0; goCalls = 0; llmCalls = 0;

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('f1', 'c4');
    dom.movePiece('b8', 'c6');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/4301' }, chromeApi: api, storage,
    });
    await settle(clock, 800);

    // 1. Default 'full' (Arrow): full arrow + SAN Qh5 + WHY + PLANTS + 1 AI call
    assert.equal(goCalls, 1);
    assert.equal(llmCalls, 1);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'full: primary arrow visible');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]'), null, 'full: no piece-hint ring');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]'), 'full: planned threats visible');
    assert.match(moveEl(dom).textContent, /^Qh5/);
    assert.equal(bodyEl(dom).style.display, 'block');
    assert.equal(plannedEl(dom).style.display, 'flex');

    // 2. Click 'Piece' -> 0 engine calls, 0 LLM calls, ONLY origin ring on d1, "Move your queen", WHY & PLANTS hidden
    hintPill(dom, 'piece').click();
    await tick();
    assert.equal(goCalls, 1, 'Piece switch uses cached analysis (0 extra engine calls)');
    assert.equal(llmCalls, 1, 'Piece switch makes 0 extra LLM calls');
    assert.equal(store[HINT_LEVEL_KEY], 'piece');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), null, 'piece: arrow cleared');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]'), null, 'piece: planned threats cleared');
    const pieceLayer = findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]');
    assert.ok(pieceLayer, 'piece: origin ring rendered');
    assert.equal(pieceLayer.getAttribute('data-chessmate-piece-square'), 'd1');
    assert.equal(moveEl(dom).textContent, 'Move your queen');
    assert.equal(bodyEl(dom).style.display, 'none', 'piece: WHY body hidden');
    assert.equal(plannedEl(dom).style.display, 'none', 'piece: PLANTS hidden');

    // 3. Click 'Idea' (principle) -> 0 engine calls, 0 LLM calls, no arrow, no piece ring, no PLANTS, heading "Hint · Idea", spoiler-free text
    hintPill(dom, 'principle').click();
    await tick();
    assert.equal(goCalls, 1, 'Idea switch uses cached analysis (0 extra engine calls)');
    assert.equal(llmCalls, 1, 'Idea switch reuses cached LLM rationale (0 extra LLM calls)');
    assert.equal(store[HINT_LEVEL_KEY], 'principle');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'principle: arrow, piece-hint, and planned-threats all cleared');
    assert.equal(moveEl(dom).textContent, 'Hint · Idea');
    assert.equal(bodyEl(dom).style.display, 'block');
    assert.doesNotMatch(bodyEl(dom).textContent, /\bh5\b|\bf7\b|Qh5/i, 'principle: algebraic squares and SAN redacted');
    assert.equal(plannedEl(dom).style.display, 'none', 'principle: PLANTS hidden');

    // 4. Click 'Arrow' -> restores full arrow + Qh5 + WHY + PLANTS immediately with 0 extra engine/LLM calls
    hintPill(dom, 'full').click();
    await tick();
    assert.equal(goCalls, 1);
    assert.equal(llmCalls, 1);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'));
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]'));
    assert.match(moveEl(dom).textContent, /^Qh5/);
    assert.ok(bodyEl(dom).textContent.includes('Win the undefended queen on h5'));
    assert.equal(plannedEl(dom).style.display, 'flex');

    // 5. Cross-tab sync via storage.onChanged (including prototype-pollution guard)
    for (const fn of storageListeners) fn({ [HINT_LEVEL_KEY]: { newValue: 'piece' } }, 'local');
    await tick();
    assert.equal(hintPill(dom, 'piece').getAttribute('aria-checked'), 'true');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]'));
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), null);

    for (const fn of storageListeners) fn({ [HINT_LEVEL_KEY]: { newValue: '__proto__' } }, 'local');
    await tick();
    assert.equal(hintPill(dom, 'full').getAttribute('aria-checked'), 'true');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'));

    // 6. Opponent's turn clears piece-hint / arrow, keeps Hint pills selectable without engine/LLM
    hintPill(dom, 'piece').click();
    await tick();
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]'));
    dom.movePiece('d1', 'h5');
    page.addMove('Qh5');
    await tick();
    await settle(clock, 300);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'opponent turn clears piece-hint overlay');
    const goBeforeOppPill = goCalls;
    hintPill(dom, 'principle').click();
    await tick();
    assert.equal(store[HINT_LEVEL_KEY], 'principle');
    assert.equal(goCalls, goBeforeOppPill, 'switching Hint pill on opponent turn triggers 0 extra engine calls');
    assert.equal(dom.runaway, false);
    watcher.stop();

    // Part C: Mate-in-3 behavior across Piece | Idea | Arrow (and Opening Book in Idea mode)
    content.__resetEngine();
    engineMode = 'mate3';
    store[HINT_LEVEL_KEY] = 'piece';
    store[SETTINGS_KEY] = { useAi: false };
    llmCalls = 0; goCalls = 0;

    const domM = createDom();
    const clockM = createClock();
    globalThis.MutationObserver = domM.MutationObserver;
    const pageM = domM.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    for (const c of [...pageM.board.children]) pageM.board.removeChild(c);
    domM.pieces = {};
    for (const [pc, sq] of [
      ['bq', 'b8'], ['br', 'd8'], ['bk', 'g8'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wr', 'e2'], ['wq', 'd1'], ['wr', 'e1'], ['wk', 'g1'],
    ]) {
      const p = el(domM, 'div', `piece ${pc} square-${sq.charCodeAt(0) - 96}${sq[1]}`);
      pageM.board.appendChild(p);
      domM.pieces[sq] = p;
    }
    pageM.board.className = 'board';
    domM.body.appendChild(el(domM, 'button', 'abort-button', 'Abort'));

    const wM = content.start(domM.doc, {
      setTimer: clockM.setTimer, clearTimer: clockM.clearTimer, now: clockM.now,
      loc: { pathname: '/game/live/4302' }, chromeApi: api, storage,
    });
    await settle(clockM, 800);

    // Piece mode on Mate-in-3: origin ring ONLY on d1, NO mate-seq, NO MATE IN 3 box, NO arrow, 0 LLM calls
    assert.equal(llmCalls, 0);
    const pieceM = findOverlay(pageM.board)?.querySelector('[data-chessmate-piece-hint]');
    assert.ok(pieceM && pieceM.getAttribute('data-chessmate-piece-square') === 'd1');
    assert.equal(Boolean(findOverlay(pageM.board)?.querySelector('[data-chessmate-arrow]')), false);
    assert.equal(Boolean(findOverlay(pageM.board)?.querySelector('[data-chessmate-mate-seq]')), false);
    assert.ok(findOverlay(pageM.board)?.querySelector('[data-chessmate-threats]'), 'piece mode keeps independent opponent threat layer');
    assert.equal(moveEl(domM).textContent, 'Move your queen');
    assert.equal(bodyEl(domM).style.display, 'none');
    assert.ok(!mateEl(domM) || mateEl(domM).style.display === 'none', 'piece mode hides MATE IN 3');

    // Switch to Idea (principle) on Mate-in-3: MATE IN 3 badge shown WITHOUT SAN line, NO mate-seq/arrow/piece/planned layers
    hintPill(domM, 'principle').click();
    await tick();
    const ovPrinciple = findOverlay(pageM.board);
    assert.equal(Boolean(ovPrinciple?.querySelector('[data-chessmate-piece-hint]')), false, 'principle clears piece-hint SVG');
    assert.equal(Boolean(ovPrinciple?.querySelector('[data-chessmate-mate-seq]')), false, 'principle clears mate-seq SVG');
    assert.equal(Boolean(ovPrinciple?.querySelector('[data-chessmate-arrow]')), false, 'principle clears move arrow SVG');
    assert.equal(Boolean(ovPrinciple?.querySelector('[data-chessmate-planned-threats]')), false, 'principle clears planned-threats SVG');
    assert.ok(ovPrinciple?.querySelector('[data-chessmate-threats]'), 'principle preserves independent opponent threat layer');
    assert.equal(moveEl(domM).textContent, 'Hint · Idea');
    assert.equal(mateEl(domM)?.style.display, 'flex');
    assert.equal(mateBadge(domM)?.textContent, 'MATE IN 3');
    assert.equal(mateLine(domM)?.textContent, '', 'principle hides MATE IN 3 SAN line');
    assert.equal(mateLine(domM)?.style.display, 'none');

    // Switch to Arrow (full) on Mate-in-3: restores arrow + SAN + MATE IN 3 SAN line + mate-seq SVG
    hintPill(domM, 'full').click();
    await tick();
    assert.ok(findOverlay(pageM.board)?.querySelector('[data-chessmate-arrow]'));
    assert.ok(findOverlay(pageM.board)?.querySelector('[data-chessmate-mate-seq]'));
    assert.match(moveEl(domM).textContent, /^Qxd8\+/);
    assert.equal(mateBadge(domM)?.textContent, 'MATE IN 3');
    assert.ok(mateLine(domM)?.textContent.includes('2. Qxd8+'));
    wM.stop();

    // Part C2: Opening Book in Idea mode redacts book note square names + flipped Black Piece mode
    content.__resetEngine();
    engineMode = 'scholars';
    store[HINT_LEVEL_KEY] = 'principle';
    store['chessmate.opening'] = 'italian';
    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3', 'Nc6'] });
    domB.movePiece('e2', 'e4');
    domB.movePiece('e7', 'e5');
    domB.movePiece('g1', 'f3');
    domB.movePiece('b8', 'c6');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));
    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/4305' }, chromeApi: api, storage,
    });
    await settle(clockB, 800);
    assert.equal(moveEl(domB).childNodes[0].textContent, 'Hint · Idea');
    assert.equal(domB.doc.querySelector('[data-chessmate-book-badge]')?.textContent, 'Book · Italian Game');
    assert.ok(bodyEl(domB).textContent.includes('Source: Opening Book'));
    assert.doesNotMatch(bodyEl(domB).textContent, /\b[a-h][1-8]\b|Bc4/i, 'book note redacted in Idea mode');
    hintPill(domB, 'piece').click();
    await tick();
    assert.equal(moveEl(domB).textContent, 'Move your bishop');
    assert.equal(findOverlay(pageB.board)?.querySelector('[data-chessmate-piece-hint]')?.getAttribute('data-chessmate-piece-square'), 'f1');
    wB.stop();
    delete store['chessmate.opening'];

    // Part D: Anti-flash guard when stored chessmate.hintLevel is 'piece' behind slow deferred storage.get
    content.__resetEngine();
    engineMode = 'freeQueen';
    let resolveHintGet;
    const deferredStorage = {
      get: (k) => (k === HINT_LEVEL_KEY ? new Promise((r) => { resolveHintGet = r; }) : Promise.resolve({})),
      set: async () => {},
    };
    const apiDef = {
      runtime: api.runtime,
      storage: { local: deferredStorage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiDef;

    const domDef = createDom();
    const clockDef = createClock();
    globalThis.MutationObserver = domDef.MutationObserver;
    const pageDef = domDef.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'd4', 'Qg5'] });
    domDef.movePiece('e2', 'e4');
    domDef.movePiece('e7', 'e5');
    domDef.movePiece('d2', 'd4');
    domDef.movePiece('d8', 'g5');
    domDef.body.appendChild(el(domDef, 'button', 'abort-button', 'Abort'));

    // Track if updateArrow ever created <g data-chessmate-arrow> at any point while storage was pending
    let arrowFlashed = false;
    const wDef = content.start(domDef.doc, {
      setTimer: clockDef.setTimer, clearTimer: clockDef.clearTimer, now: clockDef.now,
      loc: { pathname: '/game/live/4303' }, chromeApi: apiDef, storage: deferredStorage,
    });
    await settle(clockDef, 700); // engine finished while hintLevelReady is still false
    if (findOverlay(pageDef.board)?.querySelector('[data-chessmate-arrow]')) arrowFlashed = true;
    assert.equal(arrowFlashed, false, 'stored piece level: zero full-arrow flash while storage pending');
    assert.equal(moveEl(domDef).style.display, 'none', 'stored piece level: zero SAN flash while storage pending');

    resolveHintGet({ [HINT_LEVEL_KEY]: 'piece' });
    await tick();
    assert.equal(findOverlay(pageDef.board)?.querySelector('[data-chessmate-arrow]'), null, 'settled piece: still no arrow');
    assert.equal(findOverlay(pageDef.board)?.querySelector('[data-chessmate-piece-hint]')?.getAttribute('data-chessmate-piece-square'), 'c1');
    assert.equal(moveEl(domDef).textContent, 'Move your bishop');
    assert.equal(bodyEl(domDef).style.display, 'none');

    // Game-over modal clears piece-hint immediately (#22)
    domDef.body.appendChild(el(domDef, 'div', 'game-over-modal-component', 'Checkmate'));
    await tick();
    await settle(clockDef, 200);
    assert.equal(findOverlay(pageDef.board), null, 'game-over clears piece-hint overlay');
    wDef.stop();

    // Part E: hintLevelTouched prevents slow initial load from overwriting an early user click
    content.__resetEngine();
    let resolveSlowRace;
    const raceStore = {};
    const raceStorage = {
      get: (k) => (k === HINT_LEVEL_KEY ? new Promise((r) => { resolveSlowRace = r; }) : Promise.resolve({})),
      set: async (o) => Object.assign(raceStore, o),
    };
    const domRace = createDom();
    const clockRace = createClock();
    globalThis.MutationObserver = domRace.MutationObserver;
    domRace.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'd4', 'Qg5'] });
    domRace.movePiece('e2', 'e4');
    domRace.movePiece('e7', 'e5');
    domRace.movePiece('d2', 'd4');
    domRace.movePiece('d8', 'g5');
    domRace.body.appendChild(el(domRace, 'button', 'abort-button', 'Abort'));

    const wRace = content.start(domRace.doc, {
      setTimer: clockRace.setTimer, clearTimer: clockRace.clearTimer, now: clockRace.now,
      loc: { pathname: '/game/live/4304' }, chromeApi: apiDef, storage: raceStorage,
    });
    await settle(clockRace, 200);
    hintPill(domRace, 'principle').click();
    await tick();
    resolveSlowRace({ [HINT_LEVEL_KEY]: 'full' });
    await settle(clockRace, 600);
    assert.equal(hintPill(domRace, 'principle').getAttribute('aria-checked'), 'true', 'hintLevelTouched preserves user pick');
    assert.equal(moveEl(domRace).textContent, 'Hint · Idea');
    assert.equal(bodyEl(domRace).textContent.includes('Win the undefended queen.'), true);
    wRace.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 5. Opponent-blunder banner redaction & Hint Ladder live sync ----
test('content.js opponent-blunder banner: hides ": <SAN>" in Piece & Idea modes, anti-flashes, and syncs live toggles', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const store = { [HINT_LEVEL_KEY]: 'piece', [SETTINGS_KEY]: { useAi: false } };
  const storageListeners = [];
  let goCalls = 0;

  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: {
      local: storage,
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
    },
  };

  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { this.turn = 'w'; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) {
        this.turn = s.split(' ')[3] || 'w';
      } else if (s.startsWith('go')) {
        goCalls++;
        if (this.turn === 'b') {
          say('info depth 10 multipv 1 score cp 20 pv g8f6');
          say('bestmove g8f6');
        } else {
          say('info depth 10 multipv 1 score cp 900 pv c1g5 d7d6');
          say('bestmove c1g5');
        }
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  content.__resetEngine();

  const bannerEl = (dom) => dom.doc.querySelector('[data-chessmate-banner]');
  const hintPill = (dom, id) => dom.doc.querySelector(`[data-chessmate-hint-level="${id}"]`);
  const moveEl = (dom) => dom.doc.querySelector('[data-chessmate-move]');

  try {
    // Part A: Opponent hangs queen (Qg5) while stored hintLevel is 'piece' -> banner hides ": Bxg5"
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'd4'] });
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('d2', 'd4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/4310' }, chromeApi: api, storage,
    });
    await settle(clock, 300);

    // Opponent blunders queen onto g5
    dom.movePiece('d8', 'g5');
    page.addMove('Qg5');
    await settle(clock, 900);

    assert.equal(bannerEl(dom)?.style.display, 'block');
    assert.match(bannerEl(dom)?.textContent || '', /Opponent blundered! Find the winning move — left their queen undefended/);
    assert.doesNotMatch(bannerEl(dom)?.textContent || '', /Bxg5|g5/, 'piece mode must not leak : Bxg5 or target square in banner');
    assert.equal(moveEl(dom)?.textContent, 'Move your bishop');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]')?.getAttribute('data-chessmate-piece-square'), 'c1');
    assert.equal(Boolean(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]')), false);
    const baseGoCalls = goCalls;

    // Live click Piece -> Idea ('principle'): banner still omits ": Bxg5" (0 extra engine calls)
    hintPill(dom, 'principle').click();
    await tick();
    assert.equal(goCalls, baseGoCalls);
    assert.match(bannerEl(dom)?.textContent || '', /Opponent blundered! Find the winning move — left their queen undefended/);
    assert.doesNotMatch(bannerEl(dom)?.textContent || '', /Bxg5|g5/, 'principle mode must not leak : Bxg5 or target square in banner');
    assert.equal(moveEl(dom)?.textContent, 'Hint · Idea');

    // Live click Idea -> Arrow ('full'): banner immediately reveals ": Bxg5" (0 extra engine calls)
    hintPill(dom, 'full').click();
    await tick();
    assert.equal(goCalls, baseGoCalls);
    assert.match(bannerEl(dom)?.textContent || '', /Opponent blundered! Take the gain: Bxg5 — left their queen undefended/);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'));

    // Live click Arrow -> Piece: banner immediately strips ": Bxg5"
    hintPill(dom, 'piece').click();
    await tick();
    assert.doesNotMatch(bannerEl(dom)?.textContent || '', /Bxg5|g5/);
    assert.match(bannerEl(dom)?.textContent || '', /Opponent blundered! Find the winning move — left their queen undefended/);

    // Cross-tab storage.onChanged Arrow -> Idea sync strips ": Bxg5"
    for (const fn of storageListeners) fn({ [HINT_LEVEL_KEY]: { newValue: 'full' } }, 'local');
    await tick();
    assert.match(bannerEl(dom)?.textContent || '', /Take the gain: Bxg5/);
    for (const fn of storageListeners) fn({ [HINT_LEVEL_KEY]: { newValue: 'principle' } }, 'local');
    await tick();
    assert.doesNotMatch(bannerEl(dom)?.textContent || '', /Bxg5|g5/);
    assert.match(bannerEl(dom)?.textContent || '', /Opponent blundered! Find the winning move — left their queen undefended/);
    w.stop();

    // Part B: Deferred loadHintLevel resolving AFTER opponent blunder arrives never flashes ": Bxg5" while pending
    content.__resetEngine();
    let resolveHintGet;
    const defStorage = {
      get: (k) => (k === HINT_LEVEL_KEY ? new Promise((r) => { resolveHintGet = r; }) : Promise.resolve({})),
      set: async () => {},
    };
    const apiDef = {
      runtime: api.runtime,
      storage: { local: defStorage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiDef;

    const domDef = createDom();
    const clockDef = createClock();
    globalThis.MutationObserver = domDef.MutationObserver;
    const pageDef = domDef.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'd4'] });
    domDef.movePiece('e2', 'e4');
    domDef.movePiece('e7', 'e5');
    domDef.movePiece('d2', 'd4');
    domDef.body.appendChild(el(domDef, 'button', 'abort-button', 'Abort'));

    const wDef = content.start(domDef.doc, {
      setTimer: clockDef.setTimer, clearTimer: clockDef.clearTimer, now: clockDef.now,
      loc: { pathname: '/game/live/4311' }, chromeApi: apiDef, storage: defStorage,
    });
    await settle(clockDef, 300);
    domDef.movePiece('d8', 'g5');
    pageDef.addMove('Qg5');
    await settle(clockDef, 900);

    // While hintLevelReady is false: banner does NOT leak : Bxg5 even though hintLevel defaults to 'full'
    assert.doesNotMatch(bannerEl(domDef)?.textContent || '', /Bxg5|g5/, 'deferred pending: zero : Bxg5 banner flash');
    assert.match(bannerEl(domDef)?.textContent || '', /Opponent blundered! Find the winning move — left their queen undefended/);

    // Once deferred storage resolves to 'full', banner immediately updates to include ": Bxg5"
    resolveHintGet({ [HINT_LEVEL_KEY]: 'full' });
    await tick();
    assert.match(bannerEl(domDef)?.textContent || '', /Take the gain: Bxg5/);
    wDef.stop();

    // Part C: Early user click on 'full' while deferred storage is pending (!wasReady && next === prev) reveals banner cleanly
    content.__resetEngine();
    let resolvePending;
    const earlyStorage = {
      get: (k) => (k === HINT_LEVEL_KEY ? new Promise((r) => { resolvePending = r; }) : Promise.resolve({})),
      set: async () => {},
    };
    const domEarly = createDom();
    const clockEarly = createClock();
    globalThis.MutationObserver = domEarly.MutationObserver;
    const pageEarly = domEarly.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'd4'] });
    domEarly.movePiece('e2', 'e4');
    domEarly.movePiece('e7', 'e5');
    domEarly.movePiece('d2', 'd4');
    domEarly.body.appendChild(el(domEarly, 'button', 'abort-button', 'Abort'));

    const wEarly = content.start(domEarly.doc, {
      setTimer: clockEarly.setTimer, clearTimer: clockEarly.clearTimer, now: clockEarly.now,
      loc: { pathname: '/game/live/4312' }, chromeApi: apiDef, storage: earlyStorage,
    });
    await settle(clockEarly, 300);
    domEarly.movePiece('d8', 'g5');
    pageEarly.addMove('Qg5');
    await settle(clockEarly, 900);

    assert.doesNotMatch(bannerEl(domEarly)?.textContent || '', /Bxg5/);
    const goBeforeClick = goCalls;
    hintPill(domEarly, 'full').click();
    await tick();
    assert.equal(goCalls, goBeforeClick);
    assert.match(bannerEl(domEarly)?.textContent || '', /Take the gain: Bxg5/);
    assert.ok(findOverlay(pageEarly.board)?.querySelector('[data-chessmate-arrow]'));
    resolvePending({ [HINT_LEVEL_KEY]: 'piece' });
    await tick();
    assert.match(bannerEl(domEarly)?.textContent || '', /Take the gain: Bxg5/, 'early user click preserved');
    wEarly.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});
