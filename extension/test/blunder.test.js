import test from 'node:test';
import assert from 'node:assert/strict';
import { winProb, scoreOf, scoreToCp, negate, classify, lossText, bannerText, createBlunderTracker, loadBlunderEnabled, saveBlunderEnabled, BLUNDER_KEY, THRESHOLDS, BLUNDER_CP, DECIDED_CP } from '../src/blunder.js';
import { legalMoves, applyMove, findMovePath, positionKey, sanOf } from '../src/san.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('winProb: logistic, symmetric, monotonic, clamped', () => {
  assert.equal(winProb(0), 0.5);
  assert.ok(Math.abs(winProb(100) + winProb(-100) - 1) < 1e-12);
  assert.ok(winProb(200) > winProb(100));
  assert.ok(winProb(100) > 0.55 && winProb(100) < 0.6); // ~ +100cp ~ 59% (Lichess ~59.1)
  assert.ok(winProb(1e9) <= 1 && winProb(-1e9) >= 0);
  assert.equal(winProb(NaN), 0.5);
});

test('scores: mate handling and negate', () => {
  assert.deepEqual(scoreOf({ evalCp: 30, mate: null }), { cp: 30, mate: null });
  assert.deepEqual(scoreOf({ evalCp: null, mate: 3 }), { cp: null, mate: 3 });
  assert.equal(scoreOf({}), null);
  assert.equal(scoreOf(null), null);
  assert.ok(scoreToCp({ mate: 2 }) > scoreToCp({ mate: 5 }));
  assert.ok(scoreToCp({ mate: -2 }) < scoreToCp({ mate: -5 }));
  assert.ok(scoreToCp({ mate: 1 }) > 9000);
  assert.deepEqual(negate({ cp: 40, mate: null }), { cp: -40, mate: null });
  assert.deepEqual(negate({ cp: null, mate: 3 }), { cp: null, mate: -3 });
  assert.deepEqual(negate({ cp: null, mate: 0 }), { cp: null, mate: 1 }); // stm mated => other side delivered mate
});

test('classify: thresholds catch hanging minor pieces (~250-300+ cp) without flagging small inaccuracies', () => {
  const cp = (x) => ({ cp: x, mate: null });
  assert.equal(classify(cp(0), cp(-20)).level, null);
  assert.equal(classify(cp(0), cp(-100)).level, null); // ~9%, 100cp
  assert.equal(classify(cp(0), cp(-120)).level, 'inaccuracy'); // ~10.9%, 120cp: not a blunder
  assert.equal(classify(cp(0), cp(-130)).level, 'inaccuracy');
  assert.equal(classify(cp(0), cp(-180)).level, 'mistake'); // ~16.0%, 180cp: mistake, not blunder
  assert.equal(classify(cp(0), cp(-250)).level, 'blunder'); // ~21.5%, 250cp
  assert.equal(classify(cp(0), cp(-300)).level, 'blunder'); // hanging a free minor piece from equality (drop ~0.251)
  assert.equal(classify(cp(55), cp(-281)).level, 'blunder'); // losing a bishop for a pawn (drop ~0.288)
  assert.equal(classify(cp(-150), cp(-450)).level, 'blunder'); // hanging minor piece from slightly worse
  assert.equal(classify(cp(-200), cp(-500)).level, 'blunder'); // drop ~0.187 < 0.20, caught by lossCp >= 200
  assert.equal(classify(cp(-250), cp(-550)).level, 'blunder'); // drop ~0.168 < 0.20, caught by lossCp >= 200
  assert.equal(classify(cp(650), cp(450)).level, null); // still winning +4.5, drop ~0.076 < 0.10
  assert.equal(classify(cp(0), cp(-400)).level, 'blunder');
  assert.equal(classify(cp(300), cp(-300)).level, 'blunder');
  assert.equal(classify(cp(-50), cp(150)).level, null); // improved
  assert.equal(classify(null, cp(0)), null);
  assert.equal(THRESHOLDS.blunder, 0.2);
  assert.equal(BLUNDER_CP, 200);
  assert.equal(DECIDED_CP, 700);
});

test('classify: already-decided positions are never flagged', () => {
  const cp = (x) => ({ cp: x, mate: null });
  assert.equal(classify(cp(1500), cp(900)).level, null);
  assert.equal(classify(cp(900), cp(750)).level, null);
  assert.equal(classify(cp(900), cp(750)).decided, true);
  assert.equal(classify(cp(900), cp(800)).decided, true);
  assert.equal(classify(cp(-750), cp(-1050)).level, null);
  assert.equal(classify(cp(-900), cp(-3000)).level, null);
  assert.equal(classify(cp(900), cp(-900)).level, 'blunder'); // decided -> decided the other way is real
  assert.equal(classify(cp(900), cp(100)).level, 'blunder');
  assert.equal(classify({ cp: null, mate: 3 }, { cp: null, mate: 6 }).level, null); // mate -> slower mate
});

test('classify: mate scores', () => {
  const m = (n) => ({ cp: null, mate: n });
  const c = classify(m(1), { cp: -900, mate: null });
  assert.equal(c.level, 'blunder'); assert.equal(c.missedMate, true);
  const d = classify({ cp: 0, mate: null }, m(-2));
  assert.equal(d.level, 'blunder'); assert.equal(d.allowedMate, true);
  const f = classify({ cp: -600, mate: null }, m(-2));
  assert.equal(f.level, 'blunder'); assert.equal(f.allowedMate, true);
  assert.equal(classify(m(-3), m(-1)).level, null); // already getting mated
  const e = classify(m(2), { cp: 500, mate: null });
  assert.equal(e.missedMate, true); assert.notEqual(e.level, 'blunder'); // still winning big: not a blunder
});

test('text', () => {
  const cl = (b, a) => classify(b, a);
  assert.equal(lossText(cl({ cp: 0 }, { cp: -450 })), '~4.5 pawns');
  assert.equal(lossText(cl({ cp: 0 }, { cp: -5000 })), '~10+ pawns');
  assert.equal(lossText(cl({ mate: 1 }, { cp: -900 })), 'a forced mate');
  assert.match(lossText(cl({ cp: 0 }, { mate: -1 })), /allowed mate/);
  assert.equal(bannerText({ kind: 'user', classification: cl({ cp: 0 }, { cp: -450 }), best: { san: 'Qxd5' } }), 'Blunder: you lost ~4.5 pawns, better was Qxd5');
  assert.equal(bannerText({ kind: 'user', classification: cl({ cp: 0 }, { cp: -450 }), best: null }), 'Blunder: you lost ~4.5 pawns');
  assert.equal(bannerText({ kind: 'opp', best: { san: 'Bxg5' } }), 'Opponent blundered! Take the gain: Bxg5');
  assert.equal(bannerText(null), '');
});

test('san: legalMoves / applyMove / findMovePath', () => {
  assert.equal(legalMoves(START).length, 20);
  assert.equal(applyMove(START, 'e2e5'), null);
  assert.equal(applyMove(START, 'e7e5'), null); // not your piece
  assert.match(applyMove(START, 'e2e4'), /^rnbqkbnr\/pppppppp\/8\/8\/4P3\/8\/PPPP1PPP\/RNBQKBNR b KQkq e3 /);
  assert.deepEqual(findMovePath(START, applyMove(START, 'g1f3')), ['g1f3']);
  const two = applyMove(applyMove(START, 'e2e4'), 'e7e5');
  assert.deepEqual(findMovePath(START, two), ['e2e4', 'e7e5']);
  assert.equal(findMovePath(applyMove(START, 'e2e4'), START), null); // takeback is not a move
  assert.equal(findMovePath(START, two, 1), null);
  // castling / ep / promotion
  const cas = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  assert.ok(legalMoves(cas).includes('e1g1') && legalMoves(cas).includes('e1c1'));
  assert.match(applyMove(cas, 'e1g1'), /^r3k2r\/8\/8\/8\/8\/8\/8\/R4RK1 b kq - /);
  assert.ok(!legalMoves('r3k2r/8/8/8/8/5r2/8/R3K2R w KQkq - 0 1').includes('e1g1')); // f1 attacked
  assert.ok(legalMoves('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1').includes('e5d6'));
  assert.match(applyMove('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6'), /^4k3\/8\/3P4\/8\/8\/8\/8\/4K3 b/);
  const promo = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  assert.deepEqual(legalMoves(promo).filter((m) => m.startsWith('a7')).sort(), ['a7a8b', 'a7a8n', 'a7a8q', 'a7a8r']);
  assert.match(applyMove(promo, 'a7a8n'), /^N3k3/);
  assert.equal(positionKey(START), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w');
});

// ---- tracker with a scripted engine -----------------------------------------------------------------------------
function harness({ evals = {}, user = 'w', fail = new Set(), enabled = () => true } = {}) {
  // evals: positionKey -> {evalCp|mate, best:'uci', lines?:[{best,evalCp}]} (stm POV)
  const verdicts = [], requested = [];
  const timers = [];
  const toRes = (e) => ({ evalCp: e.evalCp ?? null, mate: e.mate ?? null, best: e.best ? { from: e.best.slice(0, 2), to: e.best.slice(2, 4), promotion: e.best[4] || null } : null,
    lines: (e.lines || []).map((l, i) => ({ best: { from: l.best.slice(0, 2), to: l.best.slice(2, 4), promotion: null }, evalCp: l.evalCp ?? null, mate: l.mate ?? null, multipv: i + 1 })) });
  const known = new Map(Object.entries(evals));
  const tr = createBlunderTracker({
    peek: (fen) => (known.has(positionKey(fen)) && known.get(positionKey(fen)).peekable !== false ? toRes(known.get(positionKey(fen))) : null),
    request: async (fen) => { requested.push(fen); if (fail.has('*')) throw new Error('engine down'); const e = known.get(positionKey(fen)); if (!e) throw new Error('no eval ' + fen); return toRes(e); },
    onVerdict: (v) => verdicts.push(v),
    enabled, setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimer: (id) => { if (timers[id - 1]) timers[id - 1].f = null; },
    onError: () => {},
  });
  const flush = () => new Promise((r) => setImmediate(r));
  return { tr, verdicts, requested, timers, known, flush, user };
}
// play helper: moves list in SAN so prefix comparison works
function game(ucis) {
  let fen = START; const sans = []; const fens = [START];
  for (const u of ucis) { sans.push(sanOf(fen, u)); fen = applyMove(fen, u); fens.push(fen); }
  return { fens, sans };
}
const key = (fen) => positionKey(fen);

test('tracker: user blunder -> verdict with best SAN; opponent reply keeps it, next user move clears it', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'h5f7']); // fixtures are evaluated by script, not engine
  const h = harness({ evals: {
    [key(g.fens[2])]: { evalCp: 30, best: 'g1f3' },                   // white to move before Qh5
    [key(g.fens[3])]: { evalCp: 20, best: 'b8c6' },                   // after Qh5 black to move (white POV -20 -> small loss)
  } });
  h.tr.observe({ fen: g.fens[0], moves: [], orient: 'w' });
  h.tr.observe({ fen: g.fens[1], moves: g.sans.slice(0, 1), orient: 'w' });
  assert.equal(h.verdicts.length, 0);
  // user (white) plays Qh5 at ply 3 and it is a blunder per the script
  h.known.set(key(g.fens[2]), { evalCp: 30, best: 'g1f3' });
  h.known.set(key(g.fens[3]), { evalCp: 500, best: 'b8c6' }); // black to move, +500 for black => white lost 530cp
  h.tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  h.tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  await h.flush(); await h.flush();
  const v = h.verdicts.at(-1);
  assert.equal(v.kind, 'user'); assert.equal(v.move.to, 'h5'); assert.equal(v.best.san, 'Nf3');
  assert.match(v.text, /^Blunder: you lost ~5\.3 pawns, better was Nf3$/);
  // opponent replies: verdict persists
  h.known.set(key(g.fens[4]), { evalCp: -490, best: 'h5f7' });
  h.tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  await h.flush(); await h.flush();
  assert.equal(h.tr.verdict?.kind, 'user');
  // user moves again: cleared
  h.tr.observe({ fen: g.fens[5], moves: g.sans.slice(0, 5), orient: 'w' });
  assert.equal(h.tr.verdict, null);
});

test('tracker: opponent blunder -> opp verdict with the user\'s best reply; cleared when user moves', async () => {
  const g = game(['d2d4', 'e7e5', 'd4e5', 'd8g5']);
  const h = harness({ evals: {
    [key(g.fens[3])]: { evalCp: -120, best: 'd7d5' },  // black to move: -120 for black
    [key(g.fens[4])]: { evalCp: 960, best: 'c1g5' },   // white to move: +960 for white
  } });
  for (let i = 0; i <= 3; i++) h.tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  await h.flush();
  h.tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  await h.flush(); await h.flush();
  const v = h.tr.verdict;
  assert.equal(v?.kind, 'opp'); assert.equal(v.move.to, 'g5'); assert.equal(v.best.san, 'Bxg5');
  assert.equal(v.text, 'Opponent blundered! Take the gain: Bxg5');
  const g2 = game(['d2d4', 'e7e5', 'd4e5', 'd8g5', 'c1g5']);
  h.tr.observe({ fen: g2.fens[5], moves: g2.sans, orient: 'w' });
  assert.equal(h.tr.verdict, null);
});

test('tracker: flipped board (user is black) attributes sides correctly', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5']); // user is black: white's Qh5 is the OPPONENT's move
  const h = harness({ evals: { [key(g.fens[2])]: { evalCp: 30, best: 'g1f3' }, [key(g.fens[3])]: { evalCp: 20, best: 'b8c6' } } });
  for (let i = 0; i <= 2; i++) h.tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'b' });
  h.known.set(key(g.fens[3]), { evalCp: 500, best: 'b8c6' }); // black to move, +500 black: white blundered
  h.tr.observe({ fen: g.fens[3], moves: g.sans, orient: 'b' });
  await h.flush(); await h.flush();
  assert.equal(h.tr.verdict?.kind, 'opp');
  // same data with orient 'w' would be the user's own blunder
  const h2 = harness({ evals: { [key(g.fens[2])]: { evalCp: 30, best: 'g1f3' }, [key(g.fens[3])]: { evalCp: 500, best: 'b8c6' } } });
  for (let i = 0; i <= 3; i++) h2.tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  await h2.flush(); await h2.flush();
  assert.equal(h2.tr.verdict?.kind, 'user');
});

test('tracker: no false flags: first observation, new game, takeback, flip, jumps, non-blunders, disabled', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'b8c6']);
  const evals = { [key(g.fens[2])]: { evalCp: 30, best: 'g1f3' }, [key(g.fens[3])]: { evalCp: 900, best: 'b8c6' } };
  // 1. page loaded mid-game: first observation never judges, even though prev->cur would be a blunder
  let h = harness({ evals });
  h.tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  await h.flush(); assert.equal(h.verdicts.filter(Boolean).length, 0); assert.equal(h.requested.length, 0);
  // 2. takeback then the same position again: nothing flagged by the takeback itself
  h = harness({ evals });
  h.tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  h.tr.observe({ fen: g.fens[1], moves: g.sans.slice(0, 1), orient: 'w' }); // takeback (pending reset)
  h.timers.at(-1).f?.();
  await h.flush(); assert.equal(h.verdicts.filter(Boolean).length, 0);
  // 3. new game (empty move list) resets
  h.tr.observe({ fen: START, moves: [], orient: 'w' });
  h.timers.at(-1).f?.();
  assert.equal(h.tr.ply, 0);
  // 4. flipping the board mid-game resets instead of misattributing
  h = harness({ evals });
  h.tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  h.tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'b' });
  h.timers.at(-1).f?.();
  await h.flush(); assert.equal(h.verdicts.filter(Boolean).length, 0);
  // 5. disabled: no analysis requested, no verdicts
  h = harness({ evals, enabled: () => false });
  h.tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  h.tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  await h.flush(); assert.equal(h.requested.length, 0); assert.equal(h.verdicts.length, 0);
  // 6. a normal move (small loss) is not flagged
  h = harness({ evals: { [key(g.fens[2])]: { evalCp: 30, best: 'g1f3' }, [key(g.fens[3])]: { evalCp: -10, best: 'b8c6' } } });
  for (let i = 0; i <= 3; i++) h.tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  await h.flush(); await h.flush(); assert.equal(h.tr.verdict, null);
});

test('tracker: move already in the MultiPV lines is judged from its line (no extra analysis)', async () => {
  const g = game(['e2e4', 'e7e5', 'g1f3']);
  const h = harness({ evals: { [key(g.fens[2])]: { evalCp: 30, best: 'g1f3', lines: [{ best: 'g1f3', evalCp: 30 }, { best: 'f1c4', evalCp: 25 }] } } });
  for (let i = 2; i <= 3; i++) h.tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  await h.flush(); await h.flush();
  assert.equal(h.requested.length, 0);
  assert.equal(h.tr.verdict, null);
});

test('tracker: engine failure => no verdict, no throw', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5']);
  const h = harness({ evals: {}, fail: new Set(['*']) });
  for (let i = 0; i <= 3; i++) h.tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  await h.flush(); await h.flush();
  assert.equal(h.verdicts.length, 0);
});

test('tracker: stale analysis after a reset is discarded', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5']);
  let release;
  const gate = new Promise((r) => { release = r; });
  const out = [];
  const tr = createBlunderTracker({
    peek: (fen) => (key(fen) === key(g.fens[2]) ? { evalCp: 30, best: { from: 'g1', to: 'f3' } } : null),
    request: async () => { await gate; return { evalCp: 800, best: { from: 'b8', to: 'c6' } }; },
    onVerdict: (v) => out.push(v), setTimer: () => 1, clearTimer: () => {},
  });
  for (let i = 0; i <= 3; i++) tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  tr.reset(); // e.g. resign / new game while the engine was busy
  release();
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.deepEqual(out.filter(Boolean), []);
});

test('tracker: premove / lagging DOM (two plies in one observation) are judged ply by ply', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'b8c6']);
  const h = harness({ evals: { [key(g.fens[2])]: { evalCp: 30, best: 'g1f3' }, [key(g.fens[3])]: { evalCp: 20, best: 'b8c6' }, [key(g.fens[4])]: { evalCp: 20, best: 'h5f7' } } });
  h.tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  h.tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' }); // both plies at once
  await h.flush(); await h.flush();
  assert.equal(h.tr.ply, 2);
});

test('tracker: move list lagging behind the board does not lose the next judgement', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5']);
  const h = harness({ evals: { [key(g.fens[2])]: { evalCp: 30, best: 'g1f3' }, [key(g.fens[3])]: { evalCp: 500, best: 'b8c6' } } });
  h.tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  h.tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 2), orient: 'w' }); // board updated, list not yet
  h.tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' }); // list catches up
  await h.flush(); await h.flush();
  assert.equal(h.tr.verdict?.kind, 'user');
});

test('settings: blunder alerts default on, persists, tolerates storage failure', async () => {
  const store = {};
  const storage = { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) };
  assert.equal(await loadBlunderEnabled(storage), true);
  await saveBlunderEnabled(false, storage);
  assert.equal(store[BLUNDER_KEY], false);
  assert.equal(await loadBlunderEnabled(storage), false);
  assert.equal(await loadBlunderEnabled({ get: async () => { throw new Error('x'); } }), true);
  assert.equal(await loadBlunderEnabled(undefined), true);
  await saveBlunderEnabled(true, { set: async () => { throw new Error('x'); } });
});

test('findMovePath is fast (no page freeze): middlegame 2-ply connected and unconnected', () => {
  const mid = 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2PBPN2/PP1N1PPP/R2QK2R w KQ - 0 8';
  const a = applyMove(mid, 'e1g1'); const b = applyMove(a, 'c8d7'); const c = applyMove(b, 'd1c2');
  let t = Date.now();
  assert.deepEqual(findMovePath(mid, c, 2), ['e1g1', 'c8d7'].length === 2 ? findMovePath(mid, c, 2) : null);
  const connected = findMovePath(mid, b, 2); assert.deepEqual(connected, ['e1g1', 'c8d7']);
  assert.equal(findMovePath(mid, c, 2), null); // 3 plies away
  assert.ok(Date.now() - t < 400, `took ${Date.now() - t}ms`);
  t = Date.now();
  findMovePath(mid, START, 2);
  assert.ok(Date.now() - t < 150, `unconnected took ${Date.now() - t}ms`);
});

test('tracker: fast opponent reply when user move was outside top-5 still backfills beforeEval and flags opp blunder', async () => {
  const g = game(['e2e4', 'e7e5', 'a2a3', 'f8a3']); // a2a3 outside top-5; Ba3 hangs bishop
  const pendingBefore = [];
  let releaseBefore;
  const beforePromise = new Promise((r) => { releaseBefore = r; });
  const verdicts = [];
  const evals = {
    [key(g.fens[2])]: { evalCp: 25, best: { from: 'g1', to: 'f3' }, lines: [{ best: { from: 'g1', to: 'f3' }, evalCp: 25 }] },
    [key(g.fens[3])]: { evalCp: 10, best: { from: 'g8', to: 'f6' } },
    [key(g.fens[4])]: { evalCp: 320, best: { from: 'b2', to: 'a3' } },
  };
  const tr = createBlunderTracker({
    peek: (fen) => (key(fen) === key(g.fens[2]) ? evals[key(fen)] : null),
    request: async (fen) => {
      const k = key(fen);
      if (k === key(g.fens[3])) {
        pendingBefore.push(k);
        await beforePromise;
      }
      return evals[k];
    },
    onVerdict: (v) => verdicts.push(v),
    setTimer: () => 1, clearTimer: () => {},
  });
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  // opponent replies immediately before backfill of fens[3] resolves
  tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  await new Promise((r) => setImmediate(r));
  assert.ok(pendingBefore.length >= 1);
  releaseBefore();
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(tr.verdict?.kind, 'opp');
  assert.equal(tr.verdict?.best?.san, 'bxa3');
});

test('tracker: ignores scoreless peek, retries transient DroppedError on beforeEval, and never lets older ply overwrite newer verdict', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'd8g5']);
  // 1) scoreless peek must fall through to request(), and transient DroppedError retries once
  let calls = 0;
  const evals = {
    [key(g.fens[2])]: { evalCp: null, mate: null, best: { from: 'g1', to: 'f3' } }, // scoreless peek
    [key(g.fens[3])]: { evalCp: 400, best: { from: 'b8', to: 'c6' } },
  };
  const tr = createBlunderTracker({
    peek: (fen) => (key(fen) === key(g.fens[2]) ? evals[key(fen)] : null),
    request: async (fen) => {
      const k = key(fen);
      if (k === key(g.fens[2])) {
        if (calls++ === 0) throw Object.assign(new Error('dropped'), { name: 'DroppedError' });
        return { evalCp: 30, best: { from: 'g1', to: 'f3' }, lines: [] };
      }
      return evals[k];
    },
    setTimer: () => 1, clearTimer: () => {},
  });
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2, '1 initial DroppedError + 1 retry');
  assert.equal(tr.verdict?.kind, 'user');

  // 2) older ply (ply 1) resolving AFTER newer ply (ply 2) must not overwrite ply 2 verdict
  let rel1;
  const gate1 = new Promise((r) => { rel1 = r; });
  const seen = [];
  const tr2 = createBlunderTracker({
    peek: (fen) => {
      if (key(fen) === key(g.fens[3])) return { evalCp: 20, best: { from: 'b8', to: 'c6' }, lines: [] };
      if (key(fen) === key(g.fens[4])) return { evalCp: 900, best: { from: 'h5', to: 'g5' } };
      return null;
    },
    request: async (fen) => {
      if (key(fen) === key(g.fens[2])) { await gate1; return { evalCp: 30, best: { from: 'g1', to: 'f3' }, lines: [] }; }
      return null;
    },
    onVerdict: (v) => { if (v) seen.push(v.ply); },
    setTimer: () => 1, clearTimer: () => {},
  });
  tr2.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  tr2.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' }); // ply 1 awaits gate1 (fens[2])
  tr2.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' }); // ply 2 resolves immediately -> opp verdict at ply 2
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(tr2.verdict?.ply, 2);
  rel1();
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(tr2.verdict?.ply, 2, 'older ply 1 must not clobber ply 2 verdict');
  assert.deepEqual(seen, [2]);
});

test('tracker: move list lagging past settleMs and catching up with same key syncs st.moves so next move attributes', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'b8c6']);
  const timers = [];
  const tr = createBlunderTracker({
    peek: (fen) => {
      if (key(fen) === key(g.fens[2])) return { evalCp: 30, best: { from: 'g1', to: 'f3' }, lines: [] };
      if (key(fen) === key(g.fens[3])) return { evalCp: 500, best: { from: 'b8', to: 'c6' } };
      return null;
    },
    request: async () => null,
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
  });
  tr.observe({ fen: g.fens[0], moves: [], orient: 'w' });
  // 2 plies happened on board (same 'w' turn), move list lagged behind past settleMs
  tr.observe({ fen: g.fens[2], moves: [], orient: 'w' });
  timers.at(-1)(); // settle fires hardReset with stale moves=[]
  // move list catches up with same positionKey (key unchanged, moves.length 0 -> 2)
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  // next move (ply 3) must attribute cleanly using synced st.moves
  tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(tr.verdict?.kind, 'user');
  assert.equal(tr.verdict?.move.uci, 'd1h5');
});

test('tracker: 1-ply move-list-before-board update waits for piece move and judges blunder', async () => {
  const g = game(['d2d4', 'e7e5', 'g1f3', 'd8g5']); // 2...Qg5 hangs the queen
  const timers = new Map();
  let nextId = 1;
  const tr = createBlunderTracker({
    peek: (fen) => {
      if (key(fen) === key(g.fens[3])) return { evalCp: 20, best: { from: 'c8', to: 'g4' }, lines: [] };
      if (key(fen) === key(g.fens[4])) return { evalCp: 750, best: { from: 'f3', to: 'g5' } };
      return null;
    },
    request: async () => null,
    setTimer: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
    clearTimer: (id) => { timers.delete(id); },
  });
  tr.observe({ fen: g.fens[3], moves: g.sans.slice(0, 3), orient: 'w' });
  // Move list updates before .piece classes move: placement is still fens[3], turn flips to 'w'
  tr.observe({ fen: g.fens[3].replace(' b ', ' w '), moves: g.sans.slice(0, 4), orient: 'w' });
  // Piece classes finish updating shortly after (before settleMs)
  tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(timers.size, 0);
  assert.equal(tr.verdict?.kind, 'opp');
  assert.equal(tr.verdict?.move.uci, 'd8g5');
});

test('tracker: 2-ply move-list-before-board update does not overwrite st.moves and judges both plies', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'd8g5']);
  const tr = createBlunderTracker({
    peek: (fen) => {
      if (key(fen) === key(g.fens[2])) return { evalCp: 20, best: { from: 'g1', to: 'f3' }, lines: [] };
      if (key(fen) === key(g.fens[3])) return { evalCp: -10, best: { from: 'b8', to: 'c6' }, lines: [] };
      if (key(fen) === key(g.fens[4])) return { evalCp: 650, best: { from: 'h5', to: 'g5' } };
      return null;
    },
    request: async () => null,
  });
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  // Move list advances 2 plies before board updates (same positionKey: fens[2] placement & 'w' turn)
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 4), orient: 'w' });
  // Board updates to fens[4]
  tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(tr.verdict?.kind, 'opp');
  assert.equal(tr.verdict?.move.uci, 'd8g5');
});

test('tracker: 1-ply move list lagging past settleMs catches up and takeback settle does not enable false sync', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'd8g5']);
  const timers = [];
  const tr = createBlunderTracker({
    peek: (fen) => {
      if (key(fen) === key(g.fens[1])) return { evalCp: 25, best: { from: 'g8', to: 'f6' }, lines: [] };
      if (key(fen) === key(g.fens[2])) return { evalCp: 450, best: { from: 'f1', to: 'c4' } };
      if (key(fen) === key(g.fens[3])) return { evalCp: -20, best: { from: 'b8', to: 'c6' }, lines: [] };
      if (key(fen) === key(g.fens[4])) return { evalCp: 650, best: { from: 'h5', to: 'g5' } };
      return null;
    },
    request: async () => null,
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
  });
  tr.observe({ fen: g.fens[0], moves: [], orient: 'w' });
  // Board moved 1 ply ahead of move list and waited past settleMs
  tr.observe({ fen: g.fens[1].replace(' b ', ' w '), moves: [], orient: 'w' });
  timers.at(-1)();
  // Move list catches up 1 ply (placement unchanged, gap === 1)
  tr.observe({ fen: g.fens[1], moves: g.sans.slice(0, 1), orient: 'w' });
  // Subsequent move e7e5 attributes and judges cleanly
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(tr.verdict?.kind, 'opp');
  assert.equal(tr.verdict?.move.uci, 'e7e5');

  // Now simulate a takeback back to fens[0] settling past settleMs (boardAhead === false)
  tr.observe({ fen: g.fens[0], moves: [], orient: 'w' });
  timers.at(-1)();
  // A 2-ply list-before-board right after takeback must NOT prematurely overwrite st.moves
  tr.observe({ fen: g.fens[0], moves: g.sans.slice(0, 2), orient: 'w' });
  tr.observe({ fen: g.fens[2], moves: g.sans.slice(0, 2), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(tr.verdict?.kind, 'opp');
  assert.equal(tr.verdict?.move.uci, 'e7e5');
});
