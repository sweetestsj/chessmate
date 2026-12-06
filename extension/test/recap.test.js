import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameRecorder, computeAccuracy, estimateRating, buildRecap, DEFAULT_MAX_PLIES, MAX_MOMENT_WORDS } from '../src/recap.js';
import { createBlunderTracker, winProb, BLUNDER_KEY } from '../src/blunder.js';
import { applyMove, positionKey, sanOf } from '../src/san.js';
import { findOverlay } from '../src/overlay.js';
import { createDom, createClock, tick } from './fakedom.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const wordCount = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;

function playLine(ucis, start = START) {
  let fen = start;
  const fens = [start];
  const sans = [];
  for (const u of ucis) {
    sans.push(sanOf(fen, u));
    fen = applyMove(fen, u);
    fens.push(fen);
  }
  return { fens, sans };
}

test('createGameRecorder: records, deduplicates by ply, sorts chronologically, bounds history, and resets cleanly', () => {
  assert.equal(DEFAULT_MAX_PLIES, 300);
  const rec = createGameRecorder({ maxPlies: 4 });

  // Invalid entries ignored safely
  assert.equal(rec.recordMove(null), false);
  assert.equal(rec.recordMove({ ply: 0, mover: 'user' }), false);
  assert.equal(rec.recordMove({ ply: 1, mover: 'bogus' }), false);
  assert.equal(rec.size, 0);

  // Out-of-order arrivals + deduplication by ply
  assert.equal(rec.recordMove({ ply: 3, mover: 'user', san: 'Qh5', uci: 'd1h5', before: { cp: 30, mate: null }, after: { cp: -480, mate: null }, bestSan: 'Nf3', bestUci: 'g1f3' }), true);
  assert.equal(rec.recordMove({ ply: 1, mover: 'user', san: 'e4', uci: 'e2e4', before: { cp: 20, mate: null }, after: { cp: 20, mate: null }, bestSan: 'e4', bestUci: 'e2e4' }), true);
  assert.equal(rec.recordMove({ ply: 2, mover: 'opp', san: 'e5', uci: 'e7e5', before: { cp: -20, mate: null }, after: { cp: -20, mate: null }, bestSan: 'e5', bestUci: 'e7e5' }), true);
  // Duplicate ply 3 updates entry without duplicating size
  assert.equal(rec.recordMove({ ply: 3, mover: 'user', san: 'Qh5', uci: 'd1h5', before: { cp: 30, mate: null }, after: { cp: -500, mate: null }, bestSan: 'Nf3', bestUci: 'g1f3', classification: 'blunder' }), true);

  assert.equal(rec.size, 3);
  const snap = rec.snapshot();
  assert.deepEqual(snap.map((e) => e.ply), [1, 2, 3]);
  assert.deepEqual(snap.map((e) => e.moveNumber), [1, 1, 2]);
  assert.equal(snap[2].classification, 'blunder');
  assert.equal(snap[2].lossCp, 530);

  // Snapshot cloning protects internal state
  snap[0].san = 'HACKED';
  assert.equal(rec.snapshot()[0].san, 'e4');

  // Bounded eviction drops lowest ply when exceeding maxPlies
  rec.recordMove({ ply: 4, mover: 'opp', san: 'g6', before: { cp: 500 }, after: { cp: -200 } });
  rec.recordMove({ ply: 5, mover: 'user', san: 'Qxe5+', before: { cp: 200 }, after: { cp: 200 } });
  assert.equal(rec.size, 4);
  assert.deepEqual(rec.snapshot().map((e) => e.ply), [2, 3, 4, 5]);

  rec.reset();
  assert.equal(rec.size, 0);
  assert.deepEqual(rec.snapshot(), []);
});

test('computeAccuracy: Lichess curve, clamping, < 2 moves guard, and opp filtering', () => {
  assert.equal(computeAccuracy(null), null);
  assert.equal(computeAccuracy([]), null);
  assert.equal(computeAccuracy([{ mover: 'user', drop: 0 }]), null);
  assert.equal(computeAccuracy([{ mover: 'user', drop: 0 }, { mover: 'opp', drop: 0.5 }]), null);

  // Perfect play (including slight negative engine noise clamped to 0) -> 100
  assert.equal(computeAccuracy([{ mover: 'user', drop: 0 }, { mover: 'user', drop: -0.02 }]), 100);

  // Exact formula verification at avgDropPct = 5 (drop = 0.05)
  const expected5 = Math.round((103.1668 * Math.exp(-0.04354 * 5) - 3.1669) * 10) / 10;
  assert.equal(computeAccuracy([{ mover: 'user', drop: 0.05 }, { mover: 'user', drop: 0.05 }]), expected5);

  const accGood = computeAccuracy([{ drop: 0.01 }, { drop: 0.02 }, { drop: 0.01 }]);
  const accMed = computeAccuracy([{ drop: 0.08 }, { drop: 0.07 }, { drop: 0.09 }]);
  const accBad = computeAccuracy([{ drop: 0.35 }, { drop: 0.40 }]);
  assert.ok(accGood > accMed && accMed > accBad);
  assert.ok(accGood <= 100 && accBad >= 0);

  // Extreme drops clamp cleanly to 0 (never negative)
  assert.equal(computeAccuracy([{ drop: 1 }, { drop: 1 }]), 0);
});

test('estimateRating: deterministic 400..2400 rounded to nearest 50, factors accuracy & blunder rate, reusable for P10', () => {
  assert.equal(estimateRating(90, []), null);
  assert.equal(estimateRating(90, [{ mover: 'user', drop: 0 }]), null);

  const perfect = [{ mover: 'user', drop: 0, classification: null }, { mover: 'user', drop: 0, classification: null }];
  const rPerfect = estimateRating(100, perfect);
  assert.equal(rPerfect, 2400);

  const solid = [
    { mover: 'user', drop: 0.02, classification: null },
    { mover: 'user', drop: 0.03, classification: null },
    { mover: 'user', drop: 0.02, classification: null },
    { mover: 'user', drop: 0.01, classification: null },
  ];
  const rSolid = estimateRating(computeAccuracy(solid), solid);

  const blunderHeavy = [
    { mover: 'user', drop: 0.30, classification: 'blunder' },
    { mover: 'user', drop: 0.28, classification: 'blunder' },
    { mover: 'user', drop: 0.02, classification: null },
    { mover: 'user', drop: 0.25, classification: 'blunder' },
  ];
  const rBlunder = estimateRating(computeAccuracy(blunderHeavy), blunderHeavy);

  const catastrophic = [
    { mover: 'user', drop: 0.9, classification: 'blunder' },
    { mover: 'user', drop: 0.9, classification: 'blunder' },
  ];
  const rFloor = estimateRating(0, catastrophic);
  assert.equal(rFloor, 400);

  for (const r of [rPerfect, rSolid, rBlunder, rFloor]) {
    assert.ok(r >= 400 && r <= 2400, `rating ${r} within 400..2400`);
    assert.equal(r % 50, 0, `rating ${r} rounded to nearest 50`);
  }
  assert.ok(rPerfect > rSolid && rSolid > rBlunder && rBlunder >= rFloor);

  // Same accuracy with fewer blunders scores higher than blunder-heavy distribution
  const sameAccClean = [
    { mover: 'user', drop: 0.08, classification: null },
    { mover: 'user', drop: 0.08, classification: null },
    { mover: 'user', drop: 0.08, classification: null },
    { mover: 'user', drop: 0.08, classification: null },
  ];
  const sameAccBlunder = [
    { mover: 'user', drop: 0.32, classification: 'blunder' },
    { mover: 'user', drop: 0, classification: null },
    { mover: 'user', drop: 0, classification: null },
    { mover: 'user', drop: 0, classification: null },
  ];
  assert.ok(estimateRating(75, sameAccClean) > estimateRating(75, sameAccBlunder));
});

test('buildRecap: returns null on < 2 scored user moves; selects 3 distinct moments (blunder, missed, best) <= 20 words each', () => {
  // 0-move / 1-move abort guard
  assert.equal(buildRecap([]), null);
  assert.equal(buildRecap([{ ply: 1, mover: 'user', san: 'e4', drop: 0.01 }]), null);
  assert.equal(buildRecap([{ ply: 1, mover: 'user', san: 'e4' }, { ply: 2, mover: 'opp', san: 'e5', drop: 0.01 }]), null);

  // Build real board positions for sharp check + blunder + missed opportunity
  const sharpBefore = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const oppBlunderFen = 'rnb1kbnr/pppp1ppp/8/4p1q1/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 3';
  const blunderFen = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';

  const history = [
    // Move 1: quiet opening move (drop 0.01)
    { ply: 1, moveNumber: 1, mover: 'user', san: 'e4', uci: 'e2e4', fenBefore: START, before: { cp: 25, mate: null }, after: { cp: 20, mate: null }, bestSan: 'e4', drop: 0.005, lossCp: 5, classification: null },
    // Move 11: sharp check with drop 0 (should beat Move 1 quiet e4!)
    { ply: 21, moveNumber: 11, mover: 'user', san: 'Bxf7+', uci: 'c4f7', fenBefore: sharpBefore, before: { cp: 45, mate: null }, after: { cp: 55, mate: null }, bestSan: 'Bxf7+', drop: 0, lossCp: 0, classification: null },
    // Move 14: biggest blunder
    { ply: 27, moveNumber: 14, mover: 'user', san: 'Qg5', uci: 'd1g5', fenBefore: blunderFen, before: { cp: 30, mate: null }, after: { cp: -490, mate: null }, bestSan: 'Nc3', bestUci: 'b1c3', drop: winProb(30) - winProb(-490), lossCp: 520, classification: 'blunder' },
    // Move 17...: opponent blundered queen onto g5
    { ply: 34, moveNumber: 17, mover: 'opp', san: 'Qg5', uci: 'd8g5', before: { cp: -10, mate: null }, after: { cp: -900, mate: null }, drop: 0.85, lossCp: 890, classification: 'blunder' },
    // Move 18: user missed Bxg5!
    { ply: 35, moveNumber: 18, mover: 'user', san: 'h3', uci: 'h2h3', fenBefore: oppBlunderFen, before: { cp: 900, mate: null }, after: { cp: 15, mate: null }, bestSan: 'Bxg5', bestUci: 'c1g5', drop: winProb(900) - winProb(15), lossCp: 885, classification: 'blunder' },
  ];

  // Wait: ply 35 has larger drop than ply 27! Test that ply 27 vs ply 35 are DISTINCT and let's verify:
  // If ply 35 is biggest blunder (drop ~0.45) or ply 27 has larger drop (~0.60 > 0.45):
  // Let's check: winProb(30) - winProb(-490) = 0.527 - 0.141 = 0.386; winProb(900) - winProb(15) = 0.965 - 0.514 = 0.451!
  // Let's give Move 14 a forced-mate / bigger blunder (-700cp from +200cp -> drop ~0.60) so Move 14 is Biggest Blunder and Move 18 is Missed Opportunity!
  history[2].before = { cp: 200, mate: null };
  history[2].after = { cp: -650, mate: null };
  history[2].lossCp = 850;
  history[2].drop = winProb(200) - winProb(-650);

  const recap = buildRecap(history);
  assert.ok(recap);
  assert.equal(recap.moveCount, 4);
  assert.equal(recap.blunders, 2);
  assert.equal(recap.mistakes, 0);
  assert.ok(recap.accuracy > 0 && recap.accuracy < 100);
  assert.ok(recap.estimatedRating >= 400 && recap.estimatedRating <= 2400);
  assert.equal(recap.estimatedRating % 50, 0);

  assert.equal(recap.moments.length, 3);
  assert.deepEqual(recap.moments.map((m) => m.kind), ['blunder', 'missed', 'best']);
  assert.match(recap.moments[0].summary, /^Move 14: Qg5\?\? lost ~8\.5 pawns; better was Nc3\.$/);
  assert.match(recap.moments[1].summary, /^Move 18: Missed Bxg5 to win material\.$/);
  assert.match(recap.moments[2].summary, /^Move 11: Bxf7\+ kept the initiative accurately\.$/);
  for (const m of recap.moments) {
    assert.ok(wordCount(m.summary) <= MAX_MOMENT_WORDS, `summary <= ${MAX_MOMENT_WORDS} words: ${m.summary}`);
    assert.ok(m.title && m.moveLabel && m.summary);
  }
});

test('buildRecap: handles clean games (no blunders/missed), missed mate, and <= 20 word cap on long inputs', () => {
  const clean = [
    { ply: 1, moveNumber: 1, mover: 'user', san: 'e4', before: { cp: 20 }, after: { cp: 20 }, drop: 0, classification: null },
    { ply: 2, moveNumber: 1, mover: 'opp', san: 'e5', before: { cp: -20 }, after: { cp: -20 }, drop: 0, classification: null },
    { ply: 3, moveNumber: 2, mover: 'user', san: 'Qh5+', before: { cp: 10 }, after: { cp: 30 }, drop: -0.02, classification: null },
  ];
  const cleanRecap = buildRecap(clean);
  assert.equal(cleanRecap.accuracy, 100);
  assert.equal(cleanRecap.estimatedRating, 2400);
  assert.equal(cleanRecap.moments.length, 1);
  assert.equal(cleanRecap.moments[0].kind, 'best');
  assert.match(cleanRecap.moments[0].summary, /^Move 2: Qh5\+/);

  // Missed mate without opponent preceding error (bestSan won forced mate)
  const missedMate = [
    { ply: 1, moveNumber: 1, mover: 'user', san: 'e4', before: { cp: 20 }, after: { cp: 20 }, drop: 0, classification: null },
    { ply: 3, moveNumber: 2, mover: 'user', san: 'g4', before: { cp: 50 }, after: { cp: -700 }, bestSan: 'Nf3', drop: 0.48, lossCp: 750, classification: 'blunder' },
    { ply: 5, moveNumber: 3, mover: 'user', san: 'h3', before: { mate: 1 }, after: { cp: 50 }, bestSan: 'Qxf7#', drop: 0.45, lossCp: 9949, classification: 'blunder' },
  ];
  const r2 = buildRecap(missedMate);
  assert.equal(r2.moments[0].kind, 'blunder');
  assert.equal(r2.moments[1].kind, 'missed');
  assert.match(r2.moments[1].summary, /Missed Qxf7# to force checkmate/);
  assert.equal(r2.moments[2].kind, 'best');
  for (const m of r2.moments) assert.ok(wordCount(m.summary) <= 20);

  // Sparse ply gap: non-adjacent opp blunder (ply 2) must not trigger missed opportunity on ply 11
  const sparse = [
    { ply: 2, moveNumber: 1, mover: 'opp', san: 'Qh4', before: { cp: 0 }, after: { cp: 250 }, drop: 0.22, classification: 'blunder' },
    { ply: 9, moveNumber: 5, mover: 'user', san: 'a3', before: { cp: 20 }, after: { cp: -500 }, bestSan: 'Nf3', drop: 0.45, lossCp: 520, classification: 'blunder' },
    { ply: 11, moveNumber: 6, mover: 'user', san: 'b3', before: { cp: 50 }, after: { cp: -80 }, bestSan: 'd4', drop: 0.13, lossCp: 130, classification: 'inaccuracy' },
  ];
  const rSparse = buildRecap(sparse);
  assert.equal(rSparse.moments.some((m) => m.kind === 'missed'), false);
});

test('blunder.js onMoveJudged emits every judged ply (user and opp, blunders and non-blunders) with zero extra requests', async () => {
  const g = playLine(['e2e4', 'e7e5', 'g1f3', 'b8c6']);
  const key = (f) => positionKey(f);
  // Pre-seed MultiPV lines on user positions + opponent reply evals so zero extra requests happen for non-blunders
  const evals = {
    [key(g.fens[0])]: { evalCp: 25, best: { from: 'e2', to: 'e4' }, lines: [{ best: { from: 'e2', to: 'e4' }, evalCp: 25 }] },
    [key(g.fens[1])]: { evalCp: -25, best: { from: 'e7', to: 'e5' } },
    [key(g.fens[2])]: { evalCp: 30, best: { from: 'g1', to: 'f3' }, lines: [{ best: { from: 'g1', to: 'f3' }, evalCp: 30 }] },
    [key(g.fens[3])]: { evalCp: -30, best: { from: 'b8', to: 'c6' } },
    [key(g.fens[4])]: { evalCp: 30, best: { from: 'f1', to: 'c4' } },
  };
  let requests = 0;
  const judged = [];
  const verdicts = [];
  const rec = createGameRecorder();
  const tr = createBlunderTracker({
    peek: (f) => evals[key(f)] || null,
    request: async (f) => { requests++; return evals[key(f)] || null; },
    onVerdict: (v) => { if (v) verdicts.push(v); },
    onMoveJudged: (entry) => { judged.push(entry); rec.recordMove(entry); },
    setTimer: () => 1,
    clearTimer: () => {},
  });

  for (let i = 0; i < g.fens.length; i++) {
    tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  }
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(requests, 0, 'zero extra requests when positions are peekable / in MultiPV lines');
  assert.equal(verdicts.length, 0, 'no blunders in sound opening');
  assert.equal(judged.length, 4, 'all 4 plies (2 user + 2 opp) emitted via onMoveJudged');
  assert.deepEqual(rec.snapshot().map((e) => [e.ply, e.moveNumber, e.mover, e.san]), [
    [1, 1, 'user', 'e4'],
    [2, 1, 'opp', 'e5'],
    [3, 2, 'user', 'Nf3'],
    [4, 2, 'opp', 'Nc6'],
  ]);
  assert.equal(rec.snapshot()[0].bestSan, 'e4');
  assert.equal(rec.snapshot()[0].classification, null);
});

test('content.js integration: game over (neg:game-over) shows recap with zero Stockfish/LLM/overlay; dismiss, new game, lobby nav, and <2-move abort clear cleanly', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let workersCreated = 0;
  let goCalls = 0;
  let llmCalls = 0;

  // Game line: 1. e4 e5 2. Qh5?? Nc6 3. Nf3
  const g = playLine(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'g1f3']);
  const k = (f) => positionKey(f);
  const workerEvals = {
    [k(g.fens[0])]: [
      'info depth 10 multipv 1 score cp 25 pv e2e4 e7e5',
      'info depth 10 multipv 2 score cp 20 pv d2d4 d7d5',
      'bestmove e2e4',
    ],
    [k(g.fens[1])]: [
      'info depth 10 multipv 1 score cp -25 pv e7e5 g1f3',
      'bestmove e7e5',
    ],
    [k(g.fens[2])]: [
      'info depth 10 multipv 1 score cp 30 pv g1f3 b8c6',
      'info depth 10 multipv 2 score cp -450 pv d1h5 g7g6',
      'bestmove g1f3',
    ],
    [k(g.fens[3])]: [
      'info depth 10 multipv 1 score cp 460 pv b8c6 g2g3',
      'bestmove b8c6',
    ],
    [k(g.fens[4])]: [
      'info depth 10 multipv 1 score cp -460 pv g1f3 g8f6',
      'bestmove g1f3',
    ],
  };

  globalThis.chrome = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (msg) => {
        if (msg?.type === 'chessmate:explain') {
          llmCalls++;
          return { text: 'AI text', source: 'llm' };
        }
        return { ok: true };
      },
    },
  };
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { workersCreated++; this.fen = START; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) this.fen = s.slice('position fen '.length).split(' moves ')[0];
      else if (s.startsWith('go')) {
        goCalls++;
        const lines = workerEvals[k(this.fen)] || ['info depth 10 multipv 1 score cp 0 pv e2e4', 'bestmove e2e4'];
        for (const l of lines) say(l);
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  const settle = async (clock, ms = 1200, step = 40) => {
    for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); }
  };
  const el = (dom, tag, cls = '', text = '') => {
    const n = dom.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  const recapEl = (dom) => dom.doc.querySelector('[data-chessmate-recap]');

  try {
    // Part A: Full game -> neg:game-over shows recap with zero post-game engine/LLM/overlay activity
    content.__resetEngine();
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const loc = { pathname: '/game/live/5001' };
    const page = dom.makeLivePage({ moveListEmpty: true });
    const abortBtn = el(dom, 'button', 'abort-button', 'Abort');
    dom.body.appendChild(abortBtn);

    const w = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc });
    await settle(clock, 1200);

    // 1. e4
    dom.movePiece('e2', 'e4');
    page.addMove('e4');
    await settle(clock, 600);
    // 1... e5
    dom.movePiece('e7', 'e5');
    page.addMove('e5');
    await settle(clock, 1200);
    // 2. Qh5?? (user blunder)
    dom.movePiece('d1', 'h5');
    page.addMove('Qh5');
    await settle(clock, 600);
    // 2... Nc6
    dom.movePiece('b8', 'c6');
    page.addMove('Nc6');
    await settle(clock, 1200);

    assert.equal(recapEl(dom), null, 'no recap shown while game is still active');

    // Trigger real game over (neg:game-over)
    const goBeforeGameOver = goCalls;
    const llmBeforeGameOver = llmCalls;
    const modal = el(dom, 'div', 'game-over-modal-component', 'Black Won by Resignation');
    modal.appendChild(el(dom, 'button', '', 'Rematch'));
    dom.body.appendChild(modal);
    await tick();
    await settle(clock, 600);

    // #22 fail-closed invariant: ZERO Stockfish/LLM/arrows/blunder marks after game over
    assert.equal(goCalls, goBeforeGameOver, 'zero Stockfish calls after game over');
    assert.equal(llmCalls, llmBeforeGameOver, 'zero LLM calls after game over');
    assert.equal(findOverlay(page.board), null, 'arrows & blunder marks cleared on game over');
    assert.equal(dom.doc.querySelector('[data-chessmate-banner]')?.style.display, 'none', 'blunder banner cleared');
    assert.equal(dom.doc.querySelector('[data-chessmate-warning]')?.style.display, 'none', 'live warning cleared');

    // Recap card visible with accuracy, est. rating, and Qh5?? blunder moment
    const rec = recapEl(dom);
    assert.ok(rec && rec.style.display === 'flex', 'POST-GAME RECAP card displayed');
    assert.ok(rec.textContent.includes('POST-GAME RECAP'));
    assert.match(dom.doc.querySelector('[data-chessmate-recap-stats]')?.textContent || '', /\d+% · ~\d+/);
    assert.match(rec.textContent, /Move 2: Qh5\?\?/);

    // Repeated DOM churn while modal stays up does not call engine or clear recap
    page.board.className = 'board pulse';
    await settle(clock, 400);
    assert.equal(goCalls, goBeforeGameOver);
    assert.equal(recapEl(dom)?.style.display, 'flex');

    // Clicking Dismiss × hides recap cleanly and stays dismissed across DOM mutations
    dom.doc.querySelector('[data-chessmate-recap-dismiss]').click();
    await tick();
    assert.equal(recapEl(dom)?.style.display, 'none');
    page.board.className = 'board';
    await settle(clock, 400);
    assert.equal(recapEl(dom)?.style.display, 'none', 'dismissed recap stays hidden');

    // Re-show by testing new game / game-over cleared reset:
    // Start a fresh game -> play 2 user moves -> game over -> then navigate to lobby (clears neg:game-over)
    modal.remove();
    dom.body.appendChild(el(dom, 'div', 'new-game-index-component', 'New Game'));
    loc.pathname = '/play/online';
    page.board.className = 'board lobby';
    await settle(clock, 400);
    assert.equal(recapEl(dom)?.style.display, 'none');

    // New game starts (false -> true) and ends with 0-move abort -> NO recap
    content.__resetEngine();
    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    const page2 = dom2.makeLivePage({ moveListEmpty: true });
    dom2.body.appendChild(el(dom2, 'button', 'abort-button', 'Abort'));
    const w2 = content.start(dom2.doc, { setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now, loc: { pathname: '/game/live/5002' } });
    await settle(clock2, 800);
    dom2.body.appendChild(el(dom2, 'div', 'game-over-modal-component', 'Game Aborted'));
    await settle(clock2, 400);
    assert.equal(recapEl(dom2), null, '0-move abort never shows fake recap');

    // Game-over cleared (navigating back to lobby without clicking dismiss) clears recap
    dom2.doc.querySelector('.game-over-modal-component').remove();
    await settle(clock2, 400);
    dom2.movePiece('e2', 'e4'); page2.addMove('e4');
    await settle(clock2, 600);
    dom2.movePiece('e7', 'e5'); page2.addMove('e5');
    await settle(clock2, 1000);
    dom2.movePiece('d1', 'h5'); page2.addMove('Qh5');
    await settle(clock2, 600);
    dom2.movePiece('b8', 'c6'); page2.addMove('Nc6');
    await settle(clock2, 1000);
    const goModal = el(dom2, 'div', 'game-over-modal-component', 'Checkmate');
    dom2.body.appendChild(goModal);
    await settle(clock2, 400);
    assert.equal(recapEl(dom2)?.style.display, 'flex', 'recap shown on second game end');
    // Leaving finished game to lobby clears neg:game-over -> recap disappears
    goModal.remove();
    dom2.body.appendChild(el(dom2, 'div', 'new-game-index-component', 'Start Game'));
    page2.board.className = 'board lobby-reset';
    await settle(clock2, 400);
    assert.equal(recapEl(dom2)?.style.display, 'none', 'clearing game-over to lobby clears recap');

    // Direct active -> lobby navigation (NO neg:game-over) never triggers recap
    content.__resetEngine();
    const dom3 = createDom();
    const clock3 = createClock();
    globalThis.MutationObserver = dom3.MutationObserver;
    const page3 = dom3.makeLivePage({ moveListEmpty: true });
    dom3.body.appendChild(el(dom3, 'button', 'abort-button', 'Abort'));
    const loc3 = { pathname: '/game/live/5003' };
    const w3 = content.start(dom3.doc, { setTimer: clock3.setTimer, clearTimer: clock3.clearTimer, now: clock3.now, loc: loc3 });
    await settle(clock3, 800);
    dom3.movePiece('e2', 'e4'); page3.addMove('e4');
    await settle(clock3, 600);
    dom3.movePiece('e7', 'e5'); page3.addMove('e5');
    await settle(clock3, 1000);
    dom3.movePiece('d1', 'h5'); page3.addMove('Qh5');
    await settle(clock3, 600);
    dom3.movePiece('b8', 'c6'); page3.addMove('Nc6');
    await settle(clock3, 1000);
    loc3.pathname = '/play/online';
    dom3.body.appendChild(el(dom3, 'div', 'new-game-index-component', 'Lobby'));
    page3.board.className = 'board nav-lobby';
    await settle(clock3, 400);
    assert.equal(recapEl(dom3), null, 'lobby navigation without neg:game-over shows zero recap');

    w.stop();
    w2.stop();
    w3.stop();
    void workersCreated;
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

test('blunder.js alertsEnabled: false suppresses request() & onVerdict while still firing onMoveJudged via cache/flushCached', async () => {
  const g = playLine(['e2e4', 'e7e5', 'd1h5', 'b8c6']);
  const k = (f) => positionKey(f);
  const cache = new Map([
    [k(g.fens[0]), { evalCp: 25, best: { from: 'e2', to: 'e4' }, lines: [{ best: { from: 'e2', to: 'e4' }, evalCp: 25 }] }],
  ]);
  let requests = 0;
  const verdicts = [];
  const judged = [];
  const rec = createGameRecorder();
  let alerts = false;

  const tr = createBlunderTracker({
    peek: (f) => cache.get(k(f)) || null,
    request: async () => { requests++; throw new Error('must not request when alertsEnabled is false'); },
    enabled: () => true,
    alertsEnabled: () => alerts,
    onVerdict: (v) => verdicts.push(v),
    onMoveJudged: (e) => { judged.push(e); rec.recordMove(e); },
    setTimer: () => 1,
    clearTimer: () => {},
  });

  tr.observe({ fen: g.fens[0], moves: [], orient: 'w' });
  // 1. e4: scored synchronously from MultiPV line
  tr.observe({ fen: g.fens[1], moves: g.sans.slice(0, 1), orient: 'w' });
  // 1... e5: g.fens[2] not yet cached -> queued passively (0 request() calls)
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  assert.equal(requests, 0);
  assert.equal(rec.size, 1);

  // Simulate user-turn controller caching g.fens[2], then flushCached()
  cache.set(k(g.fens[2]), {
    evalCp: 30,
    best: { from: 'g1', to: 'f3' },
    lines: [{ best: { from: 'g1', to: 'f3' }, evalCp: 30 }, { best: { from: 'd1', to: 'h5' }, evalCp: -450 }],
  });
  tr.flushCached();
  assert.equal(requests, 0);
  assert.equal(rec.size, 2, '1... e5 scored passively once turn analysis cached fens[2]');

  // 2. Qh5?? (blunder in MultiPV line): recorded in onMoveJudged, NO verdict emitted
  tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  await new Promise((r) => setImmediate(r));
  assert.equal(requests, 0);
  assert.equal(verdicts.length, 0, 'alertsEnabled: false suppresses live blunder verdict');
  assert.equal(tr.verdict, null);
  assert.deepEqual(rec.snapshot().map((e) => [e.ply, e.mover, e.san]), [
    [1, 'user', 'e4'],
    [2, 'opp', 'e5'],
    [3, 'user', 'Qh5'],
  ]);
  assert.equal(rec.snapshot()[2].classification, 'blunder');
});

test('content.js regression: blunderAlerts: false from start AND mid-game toggle OFF keep zero extra engine calls/marks while preserving post-game recap (PR #51 QA)', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  // Game: 1. e4 e5 2. Qh5?? Nc6 3. Qxf7+ (5 plies; user blunders on Qh5, then plays Qxf7+ after toggling off)
  const g = playLine(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'h5f7']);
  const k = (f) => positionKey(f);
  const workerEvals = {
    [k(g.fens[0])]: [
      'info depth 10 multipv 1 score cp 25 pv e2e4 e7e5',
      'info depth 10 multipv 2 score cp 20 pv d2d4 d7d5',
      'bestmove e2e4',
    ],
    [k(g.fens[1])]: [
      'info depth 10 multipv 1 score cp -25 pv e7e5 g1f3',
      'bestmove e7e5',
    ],
    [k(g.fens[2])]: [
      'info depth 10 multipv 1 score cp 30 pv g1f3 b8c6',
      'info depth 10 multipv 2 score cp -450 pv d1h5 g7g6',
      'bestmove g1f3',
    ],
    [k(g.fens[3])]: [
      'info depth 10 multipv 1 score cp 460 pv b8c6 g2g3',
      'bestmove b8c6',
    ],
    [k(g.fens[4])]: [
      'info depth 10 multipv 1 score cp 200 pv h5f7 e8d8',
      'info depth 10 multipv 2 score cp -470 pv f1c4 g8f6',
      'bestmove h5f7',
    ],
  };

  let goFens = [];
  const storageListeners = [];
  const store = { [BLUNDER_KEY]: false };
  const storage = {
    get: async (keys) => (typeof keys === 'string' && keys in store ? { [keys]: store[keys] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: (fn) => storageListeners.push(fn) } },
  };

  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { this.fen = START; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) this.fen = s.slice('position fen '.length).split(' moves ')[0];
      else if (s.startsWith('go')) {
        goFens.push(k(this.fen));
        const lines = workerEvals[k(this.fen)] || ['info depth 10 multipv 1 score cp 0 pv e2e4', 'bestmove e2e4'];
        for (const l of lines) say(l);
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  const settle = async (clock, ms = 1000, step = 40) => {
    for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); }
  };
  const el = (dom, tag, cls = '', text = '') => {
    const n = dom.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };

  try {
    // Case 1: blunderAlerts: false from game start
    content.__resetEngine();
    goFens = [];
    const dom1 = createDom();
    const clock1 = createClock();
    globalThis.MutationObserver = dom1.MutationObserver;
    const page1 = dom1.makeLivePage({ moveListEmpty: true });
    dom1.body.appendChild(el(dom1, 'button', 'abort-button', 'Abort'));

    const w1 = content.start(dom1.doc, { setTimer: clock1.setTimer, clearTimer: clock1.clearTimer, now: clock1.now, loc: { pathname: '/game/live/6001' }, chromeApi: api, storage });
    await settle(clock1, 1000);

    // 1. e4
    dom1.movePiece('e2', 'e4'); page1.addMove('e4');
    await settle(clock1, 600);
    // 1... e5
    dom1.movePiece('e7', 'e5'); page1.addMove('e5');
    await settle(clock1, 1000);
    // 2. Qh5?? (user blunder)
    dom1.movePiece('d1', 'h5'); page1.addMove('Qh5');
    await settle(clock1, 600);
    // Zero blunder marks & banner during play
    assert.equal(findOverlay(page1.board)?.querySelector('[data-chessmate-marks]') || null, null, 'blunderAlerts: false -> no blunder marks');
    assert.ok(!dom1.doc.querySelector('[data-chessmate-banner]') || dom1.doc.querySelector('[data-chessmate-banner]').style.display === 'none', 'blunderAlerts: false -> no blunder banner');

    // 2... Nc6
    dom1.movePiece('b8', 'c6'); page1.addMove('Nc6');
    await settle(clock1, 1000);

    // No low-priority blunder calls run (zero blunder marks/banners), while Issue #94 opp-turn precompute runs cleanly for opponent turns fens[1]/fens[3]
    assert.equal(findOverlay(page1.board)?.querySelector('[data-chessmate-marks]') || null, null, 'blunderAlerts: false -> no blunder marks on game end');
    assert.equal(goFens.includes(k(g.fens[0])), true);
    assert.equal(goFens.includes(k(g.fens[2])), true);
    assert.equal(goFens.includes(k(g.fens[4])), true);

    // Trigger neg:game-over -> POST-GAME RECAP STILL APPEARS with 0 post-game Stockfish calls!
    const goBeforeRecap1 = goFens.length;
    const modal1 = el(dom1, 'div', 'game-over-modal-component', 'Black Won by Resignation');
    dom1.body.appendChild(modal1);
    await settle(clock1, 500);

    const rec1 = dom1.doc.querySelector('[data-chessmate-recap]');
    assert.ok(rec1 && rec1.style.display === 'flex', 'POST-GAME RECAP shown when blunderAlerts is false');
    assert.match(rec1.textContent, /Move 2: Qh5\?\?/);
    assert.match(dom1.doc.querySelector('[data-chessmate-recap-stats]')?.textContent || '', /\d+% · ~\d+/);
    assert.equal(goFens.length, goBeforeRecap1, 'zero post-game Stockfish calls');
    w1.stop();

    // Case 2: blunderAlerts starts true, user blunders (banner + marks shown), then toggled OFF mid-game
    content.__resetEngine();
    goFens = [];
    store[BLUNDER_KEY] = true;
    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    const page2 = dom2.makeLivePage({ moveListEmpty: true });
    dom2.body.appendChild(el(dom2, 'button', 'abort-button', 'Abort'));

    const w2 = content.start(dom2.doc, { setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now, loc: { pathname: '/game/live/6002' }, chromeApi: api, storage });
    await settle(clock2, 1000);

    // 1. e4 e5 2. Qh5?? (user blunder -> marks + banner visible)
    dom2.movePiece('e2', 'e4'); page2.addMove('e4');
    await settle(clock2, 600);
    dom2.movePiece('e7', 'e5'); page2.addMove('e5');
    await settle(clock2, 1000);
    dom2.movePiece('d1', 'h5'); page2.addMove('Qh5');
    await settle(clock2, 600);

    assert.ok(findOverlay(page2.board)?.querySelector('[data-chessmate-marks]'), 'blunder mark shown while blunderAlerts is true');
    assert.equal(dom2.doc.querySelector('[data-chessmate-banner]')?.style.display, 'block', 'blunder banner shown while blunderAlerts is true');

    // Toggle blunderAlerts OFF mid-game via storage.onChanged
    store[BLUNDER_KEY] = false;
    for (const fn of storageListeners) fn({ [BLUNDER_KEY]: { newValue: false } }, 'local');
    await tick();

    // Marks & banner clear immediately!
    assert.equal(findOverlay(page2.board)?.querySelector('[data-chessmate-marks]') || null, null, 'blunder marks cleared immediately when toggled off');
    assert.equal(dom2.doc.querySelector('[data-chessmate-banner]')?.style.display, 'none', 'blunder banner cleared immediately when toggled off');

    // Play 2... Nc6 3. Qxf7+ after toggling off -> zero blunder marks & banners, moves still recorded
    dom2.movePiece('b8', 'c6'); page2.addMove('Nc6');
    await settle(clock2, 1000);
    dom2.pieces.f7.remove();
    dom2.movePiece('h5', 'f7'); page2.addMove('Qxf7+');
    await settle(clock2, 600);

    assert.equal(findOverlay(page2.board)?.querySelector('[data-chessmate-marks]') || null, null, 'still no blunder marks after toggle off');
    assert.ok(!dom2.doc.querySelector('[data-chessmate-banner]') || dom2.doc.querySelector('[data-chessmate-banner]').style.display === 'none', 'still no blunder banner after toggle off');

    // Game over -> POST-GAME RECAP shows with moves from both before (Qh5??) and after (Qxf7+) toggle off!
    dom2.body.appendChild(el(dom2, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clock2, 500);
    const rec2 = dom2.doc.querySelector('[data-chessmate-recap]');
    assert.ok(rec2 && rec2.style.display === 'flex', 'POST-GAME RECAP shown after mid-game blunderAlerts toggle off');
    assert.match(rec2.textContent, /Move 2: Qh5\?\?/);
    assert.match(rec2.textContent, /Move 3: Qxf7\+/);
    w2.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

test('recap.js counts soft_blunder in mistakes, factors it into estimateRating, and surfaces soft_blunder moments cleanly', () => {
  const rec = createGameRecorder();
  rec.recordMove({
    ply: 1, moveNumber: 1, mover: 'user', san: 'e4', uci: 'e2e4',
    fenBefore: START, before: { cp: 20, mate: null }, after: { cp: 20, mate: null }, bestSan: 'e4', bestUci: 'e2e4',
    classification: null, drop: 0, lossCp: 0,
  });
  rec.recordMove({
    ply: 2, moveNumber: 1, mover: 'opp', san: 'f6', uci: 'f7f6',
    fenBefore: applyMove(START, 'e2e4'), before: { cp: -20, mate: null }, after: { cp: 145, mate: null }, bestSan: 'e5', bestUci: 'e7e5',
    classification: 'soft_blunder', drop: winProb(-20) - winProb(-165), lossCp: 165,
  });
  rec.recordMove({
    ply: 3, moveNumber: 2, mover: 'user', san: 'd4', uci: 'd2d4',
    fenBefore: applyMove(applyMove(START, 'e2e4'), 'f7f6'), before: { cp: 165, mate: null }, after: { cp: 165, mate: null }, bestSan: 'd4', bestUci: 'd2d4',
    classification: null, drop: 0, lossCp: 0,
  });
  rec.recordMove({
    ply: 5, moveNumber: 3, mover: 'user', san: 'Bd3', uci: 'f1d3',
    fenBefore: 'r1b1kb1r/pp2pppp/1qn2n2/2pp4/3P1B2/2P1PN2/PP3PPP/RN1QKB1R w KQkq - 2 6',
    before: { cp: 0, mate: null }, after: { cp: -155, mate: null }, bestSan: 'Qc2', bestUci: 'd1c2',
    classification: 'soft_blunder', drop: winProb(0) - winProb(-155), lossCp: 155,
  });
  const recap = buildRecap(rec.snapshot());
  assert.ok(recap);
  assert.equal(recap.blunders, 0);
  assert.equal(recap.mistakes, 1, 'soft_blunder increments recap.mistakes');
  assert.equal(recap.moments[0].kind, 'blunder');
  assert.match(recap.moments[0].summary, /^Move 3: Bd3\? lost ~1\.6 pawns; better was Qc2\.$/);
  // estimateRating penalizes soft_blunder vs identical accuracy with zero soft blunders
  const cleanMoves = [
    { mover: 'user', drop: 0.075, classification: null },
    { mover: 'user', drop: 0.075, classification: null },
  ];
  const softMoves = [
    { mover: 'user', drop: 0.15, classification: 'soft_blunder' },
    { mover: 'user', drop: 0, classification: null },
  ];
  assert.ok(estimateRating(80, cleanMoves) > estimateRating(80, softMoves));
});

test('buildRecap propagates fenBefore on every moment (EN & KO) and handles missing fenBefore cleanly (issue #79)', () => {
  const sharpBefore = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const oppBlunderFen = 'rnb1kbnr/pppp1ppp/8/4p1q1/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 3';
  const blunderFen = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';

  const history = [
    { ply: 1, moveNumber: 1, mover: 'user', san: 'e4', uci: 'e2e4', fenBefore: START, before: { cp: 25 }, after: { cp: 20 }, bestSan: 'e4', drop: 0.005, lossCp: 5, classification: null },
    { ply: 21, moveNumber: 11, mover: 'user', san: 'Bxf7+', uci: 'c4f7', fenBefore: sharpBefore, before: { cp: 45 }, after: { cp: 55 }, bestSan: 'Bxf7+', drop: 0, lossCp: 0, classification: null },
    { ply: 27, moveNumber: 14, mover: 'user', san: 'Qg5', uci: 'd1g5', fenBefore: blunderFen, before: { cp: 200 }, after: { cp: -650 }, bestSan: 'Nc3', bestUci: 'b1c3', drop: winProb(200) - winProb(-650), lossCp: 850, classification: 'blunder' },
    { ply: 34, moveNumber: 17, mover: 'opp', san: 'Qg5', uci: 'd8g5', before: { cp: -10 }, after: { cp: -900 }, drop: 0.85, lossCp: 890, classification: 'blunder' },
    { ply: 35, moveNumber: 18, mover: 'user', san: 'h3', uci: 'h2h3', fenBefore: oppBlunderFen, before: { cp: 900 }, after: { cp: 15 }, bestSan: 'Bxg5', bestUci: 'c1g5', drop: winProb(900) - winProb(15), lossCp: 885, classification: 'blunder' },
  ];

  const en = buildRecap(history, { lang: 'en' });
  assert.deepEqual(en.moments.map((m) => m.kind), ['blunder', 'missed', 'best']);
  assert.equal(en.moments[0].fenBefore, blunderFen);
  assert.equal(en.moments[1].fenBefore, oppBlunderFen);
  assert.equal(en.moments[2].fenBefore, sharpBefore);

  const ko = buildRecap(history, { lang: 'ko' });
  assert.equal(ko.moments[0].fenBefore, blunderFen);
  assert.equal(ko.moments[1].fenBefore, oppBlunderFen);
  assert.equal(ko.moments[2].fenBefore, sharpBefore);

  // Missing fenBefore normalizes cleanly to null
  const noFen = buildRecap([
    { ply: 1, moveNumber: 1, mover: 'user', san: 'e4', before: { cp: 20 }, after: { cp: 20 }, drop: 0 },
    { ply: 3, moveNumber: 2, mover: 'user', san: 'Qh5', before: { cp: 20 }, after: { cp: -500 }, bestSan: 'Nf3', drop: 0.45, lossCp: 520, classification: 'blunder' },
  ]);
  assert.equal(noFen.moments[0].fenBefore, null);
  assert.equal(noFen.moments[1].fenBefore, null);
});

test('content.js integration: post-game recap moments render Review link (encoded FEN) and Copy FEN button with zero extra engine/LLM calls (issue #79)', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;
  const prevNav = globalThis.navigator;

  let goCalls = 0;
  let llmCalls = 0;
  const copiedValues = [];
  const g = playLine(['e2e4', 'e7e5', 'd1h5', 'b8c6']);
  const k = (f) => positionKey(f);
  const workerEvals = {
    [k(g.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv e2e4 e7e5', 'bestmove e2e4'],
    [k(g.fens[1])]: ['info depth 10 multipv 1 score cp -25 pv e7e5 g1f3', 'bestmove e7e5'],
    [k(g.fens[2])]: ['info depth 10 multipv 1 score cp 30 pv g1f3 b8c6', 'info depth 10 multipv 2 score cp -450 pv d1h5 g7g6', 'bestmove g1f3'],
    [k(g.fens[3])]: ['info depth 10 multipv 1 score cp 460 pv b8c6 g2g3', 'bestmove b8c6'],
    [k(g.fens[4])]: ['info depth 10 multipv 1 score cp -460 pv g1f3 g8f6', 'bestmove g1f3'],
  };

  globalThis.chrome = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async () => { llmCalls++; return { text: 'AI text', source: 'llm' }; },
    },
  };
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { this.fen = START; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) this.fen = s.slice('position fen '.length).split(' moves ')[0];
      else if (s.startsWith('go')) {
        goCalls++;
        const lines = workerEvals[k(this.fen)] || ['info depth 10 multipv 1 score cp 0 pv e2e4', 'bestmove e2e4'];
        for (const l of lines) say(l);
      }
    }
    terminate() {}
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (txt) => { copiedValues.push(txt); } } },
  });

  const content = await import('../src/content.js');
  const settle = async (clock, ms = 1200, step = 40) => {
    for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); }
  };

  try {
    content.__resetEngine();
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    const abortBtn = dom.createElement('button');
    abortBtn.className = 'abort-button';
    abortBtn.textContent = 'Abort';
    dom.body.appendChild(abortBtn);

    const w = content.start(dom.doc, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, loc: { pathname: '/game/live/7901' } });
    await settle(clock, 1200);

    dom.movePiece('e2', 'e4'); page.addMove('e4');
    await settle(clock, 600);
    dom.movePiece('e7', 'e5'); page.addMove('e5');
    await settle(clock, 1200);
    dom.movePiece('d1', 'h5'); page.addMove('Qh5');
    await settle(clock, 600);
    dom.movePiece('b8', 'c6'); page.addMove('Nc6');
    await settle(clock, 1200);

    const goBefore = goCalls;
    const llmBefore = llmCalls;
    const modal = dom.createElement('div');
    modal.className = 'game-over-modal-component';
    modal.textContent = 'Resignation';
    dom.body.appendChild(modal);
    await settle(clock, 500);

    const rows = dom.doc.querySelectorAll('[data-chessmate-recap-row]').filter((r) => r.style.display === 'flex');
    assert.ok(rows.length >= 1);
    const actionRows = rows.map((r) => r.querySelector('[data-chessmate-recap-actions]'));
    const reviewLinks = rows.map((r) => r.querySelector('[data-chessmate-recap-review]'));
    const copyBtns = rows.map((r) => r.querySelector('[data-chessmate-recap-copy]'));
    assert.equal(actionRows[0]?.children[0], copyBtns[0]);
    assert.equal(actionRows[0]?.children[1], reviewLinks[0]);
    assert.equal(reviewLinks[0].textContent, 'Analysis ↗');
    assert.equal(reviewLinks[0].getAttribute('title'), 'Open position on Chess.com Analysis Board (new tab)');
    assert.equal(reviewLinks[0].getAttribute('target'), '_blank');
    assert.equal(reviewLinks[0].getAttribute('rel'), 'noopener noreferrer');
    const href = reviewLinks[0].getAttribute('href');
    assert.ok(href.startsWith('https://www.chess.com/analysis?fen='));
    const momentFen = decodeURIComponent(href.slice('https://www.chess.com/analysis?fen='.length));
    assert.equal(positionKey(momentFen), positionKey(g.fens[2]));
    assert.equal(copyBtns[0].textContent, 'Copy FEN');

    copyBtns[0].click();
    await tick();
    assert.deepEqual(copiedValues, [momentFen]);
    assert.equal(copyBtns[0].textContent, 'Copied!');
    clock.advance(1600);
    await tick();
    assert.equal(copyBtns[0].textContent, 'Copy FEN');

    // Language switch updates Analysis ↗ / Copy FEN labels with 0 extra engine/LLM calls
    dom.doc.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(reviewLinks[0].textContent, '분석 ↗');
    assert.equal(reviewLinks[0].getAttribute('title'), '새 탭에서 Chess.com 분석 보드 열기');
    assert.equal(copyBtns[0].textContent, 'FEN 복사');
    assert.equal(goCalls, goBefore);
    assert.equal(llmCalls, llmBefore);
    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

test('recap.js (#96): preserves decided Dominate-suppressed user moves as non-blunder/non-missed across recorder and buildRecap', () => {
  const rec = createGameRecorder();
  rec.recordMove({ ply: 1, moveNumber: 1, mover: 'user', san: 'e4', before: { cp: 20 }, after: { cp: 20 }, drop: 0, classification: null });
  rec.recordMove({ ply: 2, moveNumber: 1, mover: 'opp', san: 'f5', before: { cp: -20 }, after: { cp: 120 }, drop: 0.12, classification: 'soft_blunder' });
  rec.recordMove({ ply: 3, moveNumber: 2, mover: 'user', san: 'exf5', before: { cp: 120 }, after: { cp: 120 }, drop: 0, classification: null });
  rec.recordMove({ ply: 4, moveNumber: 2, mover: 'opp', san: 'g5', before: { cp: -120 }, after: { mate: -1 }, drop: 0.65, classification: 'blunder' });
  rec.recordMove({
    ply: 5,
    moveNumber: 3,
    mover: 'user',
    san: 'd4',
    bestSan: 'Qh5#',
    before: { mate: 1 },
    after: { cp: 370 },
    drop: 0.21,
    lossCp: 9629,
    classification: null,
    decided: true,
  });

  const hist = rec.snapshot();
  assert.equal(hist.at(-1)?.classification, null);
  assert.equal(hist.at(-1)?.decided, true);

  const recap = buildRecap(hist);
  assert.equal(recap.blunders, 0);
  assert.equal(recap.mistakes, 0);
  assert.ok(!recap.moments.some((m) => m.kind === 'blunder' || m.kind === 'missed'));
});

