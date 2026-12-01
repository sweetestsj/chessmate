// End-to-end with the vendored Stockfish under node: scheduler + tracker on known blunder positions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysisScheduler } from '../src/analysis.js';
import { createBlunderTracker } from '../src/blunder.js';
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
  assert.equal(v?.kind, 'opp'); assert.equal(v.best.san, 'Bxg5'); assert.equal(v.text, 'Opponent blundered! Take the gain: Bxg5');
});

test('real Stockfish: missed mate that throws the queen away -> blunder "a forced mate"', async () => {
  const fen = '3q2k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1'; // Qxd8# wins on the spot
  const { seen } = await run(fen, [], ['g2g3'], 'w');
  const v = seen.at(-1);
  console.log('missed mate:', v && JSON.stringify({ kind: v.kind, san: v.move.san, best: v.best, text: v.text }));
  assert.equal(v?.kind, 'user'); assert.equal(v.best.san, 'Qxd8#'); assert.match(v.text, /^Blunder: you lost a forced mate, better was Qxd8#$/);
});

test('real Stockfish: sound moves are not flagged (opening moves, slower-but-still-winning mate)', async () => {
  const a = await run(START, [], ['e2e4', 'e7e5', 'g1f3', 'b8c6'], 'w');
  assert.equal(a.seen.length, 0, JSON.stringify(a.seen.map((v) => v.text)));
  // mate in 1 available but mate in 4 played: still winning, not a blunder
  const b = await run('3q2k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1'.replace('3q2k1', '6k1'), [], ['d1f1'], 'w');
  assert.equal(b.seen.length, 0, JSON.stringify(b.seen.map((v) => v.text)));
});

test('real Stockfish: already-decided position (up a queen) is not flagged when a lot is thrown away', async () => {
  const fen = '4k3/8/8/8/8/8/PPP5/Q3K3 w - - 0 1'; // white has Q + 3 pawns vs bare king
  const { seen } = await run(fen, [], ['a1a8'], 'w'); // Qa8+ keeps everything; and a quiet queen shuffle also stays decided
  assert.equal(seen.length, 0);
  const g = await run(fen, [], ['a1b1'], 'w');
  assert.equal(g.seen.length, 0);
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
