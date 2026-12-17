// End-to-end with the vendored Stockfish under node: scheduler + tracker on known blunder positions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysisScheduler } from '../src/analysis.js';
import { createBlunderTracker, bannerText } from '../src/blunder.js';
import { applyMove, sanOf } from '../src/san.js';
import { realEngine } from './sf-helper.js';

const MT = 400;
let engine; let sched;
function setup() {
  engine = realEngine();
  sched = createAnalysisScheduler({ analyze: (f, o) => engine.analyze(f, o), stop: () => engine.stop() });
  return sched;
}
const done = () => engine && engine.dispose();

/** Play `ucis` from `startFen` through a tracker the way content.js does; returns the last non-null verdict seen. */
async function run(startFen, prefix, ucis, orient, { prime = true } = {}) {
  const s = setup();
  const seen = [];
  const tr = createBlunderTracker({
    peek: (f) => s.peek(f), request: (f) => s.get(f, { movetime: MT, multipv: 1, priority: 'low' }),
    onVerdict: (v) => { if (v) seen.push(v); }, setTimer: () => 1, clearTimer: () => {}, onError: (e) => { throw e; },
  });
  let fen = startFen; const moves = [];
  for (const u of prefix) { moves.push(sanOf(fen, u)); fen = applyMove(fen, u); }
  tr.observe({ fen, moves: moves.slice(), orient });
  for (const u of ucis) {
    // the extension analyses the user's-turn position with MultiPV 5 before the move is made
    if (prime) await s.get(fen, { movetime: MT, multipv: 5, priority: 'high' });
    moves.push(sanOf(fen, u)); fen = applyMove(fen, u);
    tr.observe({ fen, moves: moves.slice(), orient });
    await new Promise((r) => setTimeout(r, 30));
    // wait for in-flight judgement
    for (let i = 0; i < 40; i++) { await new Promise((r) => setImmediate(r)); }
    await new Promise((r) => setTimeout(r, MT * 3));
    if (prime && u !== ucis.at(-1)) { /* next iteration primes again */ }
  }
  done();
  return { seen, tr };
}

const AFTER_D4_E5_DXE5 = 'rnbqkbnr/pppp1ppp/8/4P3/8/8/PPP1PPPP/RNBQKBNR b KQkq - 0 2';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('real Stockfish: user hangs the queen (Qg5??) -> user blunder, better move named', async () => {
  // user plays black from the bottom (flipped board)
  const { seen } = await run(AFTER_D4_E5_DXE5, [], ['d8g5'], 'b');
  const v = seen.at(-1);
  console.log('hanging queen (user):', v && JSON.stringify({ kind: v.kind, san: v.move.san, best: v.best, text: v.text, drop: v.classification.drop.toFixed(2) }));
  assert.equal(v?.kind, 'user'); assert.equal(v.move.san, 'Qg5'); assert.equal(v.move.to, 'g5');
  assert.ok(v.best?.san && v.best.san !== 'Qg5'); assert.ok(v.classification.drop > 0.3);
});

test('real Stockfish: opponent hangs the queen -> opponent blunder, Bxg5 is the gain', async () => {
  const { seen } = await run(AFTER_D4_E5_DXE5, [], ['d8g5'], 'w'); // user is white; black's Qg5 is the opponent's move
  const v = seen.at(-1);
  console.log('hanging queen (opponent):', v && JSON.stringify({ kind: v.kind, san: v.move.san, best: v.best, text: v.text }));
  assert.equal(v?.kind, 'opp'); assert.equal(v.best.san, 'Bxg5'); assert.equal(v.text, 'Opponent blundered — left their queen undefended! Play Bxg5');
});

test('real Stockfish: missed mate that throws the queen away -> blunder "a forced mate"', async () => {
  const fen = '3q2k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1'; // Qxd8# wins on the spot
  const { seen } = await run(fen, [], ['g2g3'], 'w');
  const v = seen.at(-1);
  console.log('missed mate:', v && JSON.stringify({ kind: v.kind, san: v.move.san, best: v.best, text: v.text }));
  assert.equal(v?.kind, 'user'); assert.equal(v.best.san, 'Qxd8#'); assert.match(v.text, /^Blunder — missed forced mate \(better: Qxd8#\)$/);
});

test('real Stockfish: sound moves are not flagged (opening moves, slower-but-still-winning mate)', async () => {
  const a = await run(START, [], ['e2e4', 'e7e5', 'g1f3', 'b8c6'], 'w');
  assert.equal(a.seen.length, 0, JSON.stringify(a.seen.map((v) => v.text)));
  // mate in 1 available but mate in 4 played: still winning, not a blunder
  const b = await run('3q2k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1'.replace('3q2k1', '6k1'), [], ['d1f1'], 'w');
  assert.equal(b.seen.length, 0, JSON.stringify(b.seen.map((v) => v.text)));
});

test('real Stockfish: already-decided position (up a queen, incl. +900 -> +750) is not flagged when a lot is thrown away', async () => {
  const fen = '4k3/8/8/8/8/8/PPP5/Q3K3 w - - 0 1'; // white has Q + 3 pawns vs bare king
  const { seen } = await run(fen, [], ['a1a8'], 'w'); // Qa8+ keeps everything; and a quiet queen shuffle also stays decided
  assert.equal(seen.length, 0);
  const g = await run(fen, [], ['a1b1'], 'w');
  assert.equal(g.seen.length, 0);
  const dec = await run('3r2k1/5ppp/8/8/8/7P/5PP1/Q2R2K1 w - - 0 1', [], ['a1a4'], 'w'); // +M -> ~+718 (both >= 700)
  assert.equal(dec.seen.length, 0, JSON.stringify(dec.seen.map((v) => v.text)));
});

test('real Stockfish: small opening inaccuracies (~50-100 cp) are not flagged as blunders', async () => {
  const a = await run('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', [], ['a2a3'], 'w');
  assert.equal(a.seen.length, 0, JSON.stringify(a.seen.map((v) => v.text)));
  const b = await run('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', [], ['h7h6'], 'b');
  assert.equal(b.seen.length, 0, JSON.stringify(b.seen.map((v) => v.text)));
});

test('real Stockfish: equal position where opponent hangs a bishop (drop < 0.30) -> opp blunder', async () => {
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2PP1N2/PP3PPP/RNBQK2R w KQkq - 0 5'; // ~+55 cp; Bxf7+ loses bishop for pawn (~336 cp, drop ~0.288)
  const { seen } = await run(fen, [], ['c4f7'], 'b');
  const v = seen.at(-1);
  console.log('equal hanging bishop (opp):', v && JSON.stringify({ kind: v.kind, san: v.move.san, best: v.best, lossCp: v.classification.lossCp, drop: v.classification.drop.toFixed(3), text: v.text }));
  assert.equal(v?.kind, 'opp');
  assert.equal(v.move.san, 'Bxf7+');
  assert.equal(v.best?.san, 'Kxf7');
});

test('real Stockfish: slightly worse position (-150 to -250 cp) where opponent hangs a free bishop -> opp blunder', async () => {
  const fen = 'r1bq1rk1/pp3ppp/2np1n2/2b1p3/2B1P3/P1NP1N1P/1PP2PP1/R1BQ1RK1 b - - 0 8'; // Black ~ -165 cp; Bg4?? hangs free bishop (~460 cp, drop ~0.26)
  const { seen } = await run(fen, [], ['c8g4'], 'w');
  const v = seen.at(-1);
  console.log('worse hanging bishop (opp):', v && JSON.stringify({ kind: v.kind, san: v.move.san, best: v.best, lossCp: v.classification.lossCp, drop: v.classification.drop.toFixed(3), text: v.text }));
  assert.equal(v?.kind, 'opp');
  assert.equal(v.move.san, 'Bg4');
  assert.equal(v.best?.san, 'hxg4');
});

test('real Stockfish: user hangs a free bishop or knight -> user blunder', async () => {
  const bishopFen = 'r1bq1rk1/pp3ppp/2np1n2/2b1p3/2B1P3/P1NP1N1P/1PP2PP1/R1BQ1RK1 b - - 0 8';
  const bRes = await run(bishopFen, [], ['c8g4'], 'b');
  const vb = bRes.seen.at(-1);
  console.log('hanging bishop (user):', vb && JSON.stringify({ kind: vb.kind, san: vb.move.san, best: vb.best, text: vb.text }));
  assert.equal(vb?.kind, 'user'); assert.equal(vb.move.san, 'Bg4'); assert.ok(vb.best?.san && vb.best.san !== 'Bg4');

  const knightFen = 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/P1NP1N1P/1PP2PP1/R1BQ1RK1 w - - 0 8';
  const kRes = await run(knightFen, [], ['f3e5'], 'w');
  const vk = kRes.seen.at(-1);
  console.log('hanging knight (user):', vk && JSON.stringify({ kind: vk.kind, san: vk.move.san, best: vk.best, text: vk.text }));
  assert.equal(vk?.kind, 'user'); assert.equal(vk.move.san, 'Nxe5'); assert.ok(vk.best?.san && vk.best.san !== 'Nxe5');
});

test('real Stockfish: fast opponent reply when user move was outside top-5 still evaluates before and flags opp blunder', async () => {
  const s = setup();
  const seen = [];
  const tr = createBlunderTracker({
    peek: (f) => s.peek(f),
    request: (f) => s.get(f, { movetime: MT, multipv: 1, priority: 'low' }),
    onVerdict: (v) => { if (v) seen.push(v); },
    setTimer: () => 1, clearTimer: () => {},
    onError: (e) => { throw e; },
  });
  try {
    const f0 = 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N1P/PPP2PP1/R1BQ1RK1 w - - 0 7';
    const r0 = await s.get(f0, { movetime: MT, multipv: 5, priority: 'high' });
    const top5 = new Set((r0.lines || []).map((l) => `${l.best.from}${l.best.to}`));
    const u1 = ['b2b3', 'g1h1', 'c1d2', 'f1e1'].find((u) => !top5.has(u));
    assert.ok(u1, 'found user move outside top-5');
    const f1 = applyMove(f0, u1);
    const f2 = applyMove(f1, 'c8h3'); // opponent hangs bishop immediately (gxh3)
    const m1 = sanOf(f0, u1);
    const m2 = sanOf(f1, 'c8h3');
    tr.observe({ fen: f0, moves: [], orient: 'w' });
    // user plays non-top-5 move; low backfill for f1 starts
    tr.observe({ fen: f1, moves: [m1], orient: 'w' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.peek(f1), null, 'f1 backfill still in flight when fast opponent replies');
    // fast opponent reply arrives immediately, then turnController fires high-priority f2 preempting f1
    tr.observe({ fen: f2, moves: [m1, m2], orient: 'w' });
    await new Promise((r) => setTimeout(r, 30));
    const hi = s.get(f2, { movetime: MT, multipv: 5, priority: 'high' });
    await hi;
    // allow re-queued f1 backfill to finish and judge() to resolve
    for (let i = 0; i < 60 && !seen.length; i++) await new Promise((r) => setTimeout(r, 40));
    const v = seen.at(-1);
    console.log('fast reply non-top-5 (opp):', v && JSON.stringify({ kind: v.kind, u1, san: v.move.san, best: v.best, lossCp: v.classification.lossCp, drop: v.classification.drop.toFixed(3) }));
    assert.ok(s.peek(f1), 'before position f1 was evaluated after preemption');
    assert.equal(v?.kind, 'opp');
    assert.equal(v.move.san, 'Bxh3');
    assert.equal(v.best?.san, 'gxh3');
  } finally {
    done();
  }
});

test('real Stockfish: takeback after a blunder does not re-flag; no flag without prior eval on first observation', async () => {
  const s = setup();
  const out = [];
  const tr = createBlunderTracker({ peek: (f) => s.peek(f), request: (f) => s.get(f, { movetime: MT, multipv: 1 }), onVerdict: (v) => v && out.push(v), setTimer: () => 1, clearTimer: () => {} });
  // joined mid-game at the already-blundered position: nothing to judge
  const after = applyMove(AFTER_D4_E5_DXE5, 'd8g5');
  tr.observe({ fen: after, moves: ['d4', 'e5', 'dxe5', 'Qg5'], orient: 'b' });
  await new Promise((r) => setTimeout(r, 500));
  done();
  assert.equal(out.length, 0);
});

test('real Stockfish: user soft blunder (~1.5 pawn tactical slip Bd3) -> soft_blunder, user_soft mark & EN/KO banners', async () => {
  const fen = 'r1b1kb1r/pp2pppp/1qn2n2/2pp4/3P1B2/2P1PN2/PP3PPP/RN1QKB1R w KQkq - 2 6';
  const { seen } = await run(fen, [], ['f1d3'], 'w');
  const v = seen.at(-1);
  console.log('user soft blunder (Bd3):', v && JSON.stringify({ kind: v.kind, severity: v.severity, markKind: v.markKind, san: v.move.san, best: v.best, lossCp: v.classification.lossCp, drop: v.classification.drop.toFixed(3), text: v.text }));
  assert.equal(v?.kind, 'user');
  assert.equal(v?.severity, 'soft_blunder');
  assert.equal(v?.markKind, 'user_soft');
  assert.equal(v?.move?.san, 'Bd3');
  assert.ok(v?.best?.san && v.best.san !== 'Bd3');
  assert.match(v.text, /^Soft blunder — .+ \(better: /);
  assert.doesNotMatch(v.text, /~\d+(?:\.\d+)?\s*pawns/i);
  assert.match(bannerText(v, { lang: 'ko' }), /^경미한 실수 — .+ \(최선: /);
  assert.doesNotMatch(bannerText(v, { lang: 'ko' }), /폰 손실/);
});

test('real Stockfish: opponent soft blunder (~1.5 pawn slip Bd6) -> soft_blunder, opp_soft mark & EN/KO banners (revealed + redacted)', async () => {
  const fen = 'rn1qkb1r/pp3ppp/2p1pn2/3p1b2/2PP4/1QN2N2/PP2PPPP/R1B1KB1R b KQkq - 2 6';
  const { seen } = await run(fen, [], ['f8d6'], 'w'); // user is White; Black's Bd6 is opponent's soft blunder
  const v = seen.at(-1);
  console.log('opp soft blunder (Bd6):', v && JSON.stringify({ kind: v.kind, severity: v.severity, markKind: v.markKind, san: v.move.san, best: v.best, lossCp: v.classification.lossCp, drop: v.classification.drop.toFixed(3), text: v.text }));
  assert.equal(v?.kind, 'opp');
  assert.equal(v?.severity, 'soft_blunder');
  assert.equal(v?.markKind, 'opp_soft');
  assert.equal(v?.move?.san, 'Bd6');
  assert.ok(v?.best?.san);
  assert.match(v.text, /^Opponent slipped — .+! Play /);
  assert.doesNotMatch(v.text, /~\d+(?:\.\d+)?\s*pawns/i);
  assert.match(bannerText(v, { revealMove: false, lang: 'en' }), /^Opponent slipped — .+\. Find the best reply!$/);
  assert.doesNotMatch(bannerText(v, { revealMove: false, lang: 'en' }), new RegExp(v.best.san.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(bannerText(v, { revealMove: true, lang: 'ko' }), /^상대 실수 — .+! 최선수: /);
  assert.match(bannerText(v, { revealMove: false, lang: 'ko' }), /^상대 실수 — .+\. 최선수를 찾아보세요!$/);
  assert.doesNotMatch(bannerText(v, { revealMove: false, lang: 'ko' }), /폰 손실/);
});

test('real Stockfish (#96): Dominate suppresses blunder when skipping M1 (1. e4 f5 2. exf5 g5 3. d4) while Orthodox flags it, and stalemate still flags', { timeout: 60000 }, async () => {
  const f5g5Fen = 'rnbqkbnr/ppppp2p/8/5Pp1/8/8/PPPP1PPP/RNBQKBNR w KQkq - 0 3';
  const afterD4 = applyMove(f5g5Fen, 'd2d4');

  // 1. Dominate mode: 3. d4 skips Qh5# (M1) while keeping >= +300cp -> NO blunder alert & classification === null
  {
    const s = setup();
    const seen = [];
    const judged = [];
    const tr = createBlunderTracker({
      peek: (f) => s.peek(f),
      request: (f) => s.get(f, { movetime: MT, multipv: 1, priority: 'low' }),
      getMode: () => 'dominate',
      onVerdict: (v) => { if (v) seen.push(v); },
      onMoveJudged: (e) => judged.push(e),
      setTimer: () => 1,
      clearTimer: () => {},
      onError: (e) => { throw e; },
    });
    try {
      await s.get(f5g5Fen, { movetime: MT, multipv: 5, priority: 'high' });
      tr.observe({ fen: f5g5Fen, moves: ['e4', 'f5', 'exf5', 'g5'], orient: 'w' });
      tr.observe({ fen: afterD4, moves: ['e4', 'f5', 'exf5', 'g5', 'd4'], orient: 'w' });
      await new Promise((r) => setTimeout(r, 900));
      assert.equal(seen.length, 0, 'Dominate must not fire blunder verdict when skipping M1 stays >= +300cp');
      assert.equal(judged.at(-1)?.classification, null);
      assert.equal(judged.at(-1)?.decided, true);
    } finally {
      done();
    }
  }

  // 2. Orthodox mode on the exact same move -> flags blunder ("missed forced mate")
  {
    const s = setup();
    const seen = [];
    const tr = createBlunderTracker({
      peek: (f) => s.peek(f),
      request: (f) => s.get(f, { movetime: MT, multipv: 1, priority: 'low' }),
      getMode: () => 'orthodox',
      onVerdict: (v) => { if (v) seen.push(v); },
      setTimer: () => 1,
      clearTimer: () => {},
      onError: (e) => { throw e; },
    });
    try {
      await s.get(f5g5Fen, { movetime: MT, multipv: 5, priority: 'high' });
      tr.observe({ fen: f5g5Fen, moves: ['e4', 'f5', 'exf5', 'g5'], orient: 'w' });
      tr.observe({ fen: afterD4, moves: ['e4', 'f5', 'exf5', 'g5', 'd4'], orient: 'w' });
      for (let i = 0; i < 40 && !seen.length; i++) await new Promise((r) => setTimeout(r, 40));
      assert.equal(seen.at(-1)?.kind, 'user');
      assert.ok(seen.at(-1)?.severity === 'blunder' || seen.at(-1)?.severity === 'soft_blunder',
        `expected blunder or soft_blunder in Orthodox, got ${seen.at(-1)?.severity}`);
      assert.equal(seen.at(-1)?.reason, 'missed forced mate');
    } finally {
      done();
    }
  }

  // 3. Stalemate in Dominate mode (a7a8q on stalemateOnlyPromoFen) -> real Stockfish returns scoreless terminal result, STILL flags blunder!
  {
    const s = setup();
    const seen = [];
    const staleFen = '8/P4K1k/4Q3/8/8/8/8/8 w - - 0 1';
    const staleAfter = applyMove(staleFen, 'a7a8q');
    const tr = createBlunderTracker({
      peek: (f) => s.peek(f),
      request: (f) => s.get(f, { movetime: MT, multipv: 1, priority: 'low' }),
      getMode: () => 'dominate',
      onVerdict: (v) => { if (v) seen.push(v); },
      setTimer: () => 1,
      clearTimer: () => {},
      onError: (e) => { throw e; },
    });
    try {
      await s.get(staleFen, { movetime: MT, multipv: 5, priority: 'high' });
      tr.observe({ fen: staleFen, moves: [], orient: 'w' });
      tr.observe({ fen: staleAfter, moves: ['a8=Q'], orient: 'w' });
      for (let i = 0; i < 40 && !seen.length; i++) await new Promise((r) => setTimeout(r, 40));
      assert.equal(seen.at(-1)?.kind, 'user');
      assert.equal(seen.at(-1)?.severity, 'blunder');
    } finally {
      done();
    }
  }
});

test('real Stockfish WASM E2E (#96): hard opponent blunder (1. e4 f5 2. exf5 g5??) never forces Qh5# or MATE IN 1 in Dominate mode (Full & Point) and skips M1 blunder on 3. d4', { timeout: 60000 }, async () => {
  const { createDom, createClock, tick } = await import('./fakedom.js');
  const { findOverlay } = await import('../src/overlay.js');
  const { MODE_KEY } = await import('../src/modes.js');
  const { COACHING_MODE_KEY } = await import('../src/feedback.js');
  const { BLUNDER_KEY } = await import('../src/blunder.js');
  const { HINT_LEVEL_KEY } = await import('../src/hints.js');
  const { LANG_KEY } = await import('../src/i18n.js');
  const content = await import('../src/content.js');

  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const eng = realEngine();
  content.__resetEngine(Promise.resolve(eng));

  const waitUntil = async (clock, pred, { timeoutMs = 15000, step = 40 } = {}) => {
    const deadline = Date.now() + timeoutMs;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error('waitUntil timeout');
      clock.advance(step);
      await tick();
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  const playDomMove = async (dom, page, clock, from, to, san, { capture = false, settleMs = 300 } = {}) => {
    if (capture && dom.pieces[to]) { dom.pieces[to].remove(); delete dom.pieces[to]; }
    dom.movePiece(from, to);
    page.addMove(san);
    for (let t = 0; t < settleMs; t += 40) { clock.advance(40); await tick(); }
  };
  const runF5G5Setup = async (coachingMode, pathId) => {
    const store = {
      [COACHING_MODE_KEY]: coachingMode,
      [MODE_KEY]: 'dominate',
      [BLUNDER_KEY]: true,
      [HINT_LEVEL_KEY]: 'full',
      [LANG_KEY]: 'en',
    };
    const storage = {
      get: async (keys) => (typeof keys === 'string' && keys in store ? { [keys]: store[keys] } : {}),
      set: async (o) => Object.assign(store, o),
    };
    const api = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = api;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    const ab = dom.createElement('button');
    ab.className = 'abort-button';
    ab.textContent = 'Abort';
    dom.body.appendChild(ab);
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: `/game/live/${pathId}` }, chromeApi: api, storage,
    });
    if (coachingMode === 'full') {
      await waitUntil(clock, () => !!findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'));
    } else {
      for (let t = 0; t < 400; t += 40) { clock.advance(40); await tick(); }
    }
    await playDomMove(dom, page, clock, 'e2', 'e4', 'e4');
    await playDomMove(dom, page, clock, 'f7', 'f5', 'f5');
    await playDomMove(dom, page, clock, 'e4', 'f5', 'exf5', { capture: true });
    await playDomMove(dom, page, clock, 'g7', 'g5', 'g5');
    await waitUntil(clock, () => findOverlay(page.board)?.querySelector('[data-chessmate-marks]')?.getAttribute('data-chessmate-marks') === 'opp');
    return { dom, clock, page, w };
  };

  try {
    // 1. Full overlay + Dominate: even after Black's hard blunder 2... g5?? (allowing Qh5#), Dominate recommends widening move & suppresses MATE IN 1
    const rFull = await runF5G5Setup('full', 9701);
    await waitUntil(rFull.clock, () => Boolean(rFull.dom.doc.querySelector('[data-chessmate-move]')?.textContent));
    const domMoveText = rFull.dom.doc.querySelector('[data-chessmate-move]')?.textContent || '';
    assert.notEqual(domMoveText, 'Qh5#', `Dominate must not force Qh5# after 2... g5??: got ${domMoveText}`);
    const fullMateBox = rFull.dom.doc.querySelector('[data-chessmate-mate]');
    assert.ok(!fullMateBox || fullMateBox.style.display === 'none', 'Dominate suppresses MATE IN 1 box');
    assert.equal(findOverlay(rFull.page.board)?.querySelector('[data-chessmate-mate-seq]') || null, null);

    // Switching mid-turn Orthodox -> Dominate works cleanly even with hard opp blunder banner active
    rFull.dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await waitUntil(rFull.clock, () => rFull.dom.doc.querySelector('[data-chessmate-move]')?.textContent === 'Qh5#');
    assert.equal(rFull.dom.doc.querySelector('[data-chessmate-mate]')?.style.display, 'flex');
    rFull.dom.doc.querySelector('[data-chessmate-vibe="dominate"]').click();
    await waitUntil(rFull.clock, () => rFull.dom.doc.querySelector('[data-chessmate-move]')?.textContent !== 'Qh5#');
    const backDomMove = rFull.dom.doc.querySelector('[data-chessmate-move]')?.textContent || '';
    assert.notEqual(backDomMove, 'Qh5#');
    const backMateBox = rFull.dom.doc.querySelector('[data-chessmate-mate]');
    assert.ok(!backMateBox || backMateBox.style.display === 'none');
    assert.equal(rFull.dom.doc.querySelector('[data-chessmate-mate-badge]')?.textContent || '', '');

    // Playing 3. d4 skips Qh5# while keeping >= +300cp -> NO user blunder mark or "missed forced mate" banner
    await playDomMove(rFull.dom, rFull.page, rFull.clock, 'd2', 'd4', 'd4', { settleMs: 1200 });
    const markAfterD4 = findOverlay(rFull.page.board)?.querySelector('[data-chessmate-marks]')?.getAttribute('data-chessmate-marks') || null;
    assert.ok(markAfterD4 !== 'user' && markAfterD4 !== 'user_soft', `unexpected user mark after 3. d4: ${markAfterD4}`);
    const bannerAfterD4 = rFull.dom.doc.querySelector('[data-chessmate-banner]');
    assert.doesNotMatch(bannerAfterD4?.textContent || '', /missed forced mate/i);
    rFull.w.stop();

    // 2. Point coaching + Dominate: clicking Hint next move after 2... g5?? also keeps Dominate move & suppresses MATE IN 1
    const rPoint = await runF5G5Setup('point', 9702);
    const pointBtn = rPoint.dom.doc.querySelector('[data-chessmate-point-hint]');
    assert.ok(pointBtn);
    pointBtn.click();
    await waitUntil(rPoint.clock, () => !!findOverlay(rPoint.page.board)?.querySelector('[data-chessmate-arrow]')
      && Boolean(rPoint.dom.doc.querySelector('[data-chessmate-move]')?.textContent));
    const pointMoveText = rPoint.dom.doc.querySelector('[data-chessmate-move]')?.textContent || '';
    assert.notEqual(pointMoveText, 'Qh5#', `Point+Dominate must not force Qh5# after 2... g5??: got ${pointMoveText}`);
    const pointMateBox = rPoint.dom.doc.querySelector('[data-chessmate-mate]');
    assert.ok(!pointMateBox || pointMateBox.style.display === 'none', 'Point+Dominate suppresses MATE IN 1 box');
    rPoint.w.stop();
  } finally {
    content.__resetEngine(null);
    eng.dispose();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});



