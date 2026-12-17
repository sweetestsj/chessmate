import test from 'node:test';
import assert from 'node:assert/strict';
import { winProb, scoreOf, scoreToCp, negate, classify, lossText, bannerText, createBlunderTracker, loadBlunderEnabled, saveBlunderEnabled, BLUNDER_KEY, THRESHOLDS, BLUNDER_CP, SOFT_BLUNDER_CP, DECIDED_CP } from '../src/blunder.js';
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

test('classify: thresholds catch hard blunders & ~1-2 pawn soft blunders without flagging quiet opening moves', () => {
  const cp = (x) => ({ cp: x, mate: null });
  assert.equal(classify(cp(0), cp(-20)).level, null);
  assert.equal(classify(cp(0), cp(-50)).level, null); // ~4.6%, 50cp quiet opening move
  assert.equal(classify(cp(30), cp(-30)).level, null); // ~5.5%, 60cp quiet opening move
  assert.equal(classify(cp(0), cp(-85)).level, 'inaccuracy'); // ~7.8%, 85cp: inaccuracy only
  assert.equal(classify(cp(0), cp(-100)).level, 'inaccuracy'); // ~9.1%, 100cp: inaccuracy only
  assert.equal(classify(cp(0), cp(-120)).level, 'soft_blunder'); // 120cp, drop ~10.9% >= 8%, after < 450
  assert.equal(classify(cp(0), cp(-160)).level, 'soft_blunder'); // ~14.4%, 160cp: ~1.6 pawn slip
  assert.equal(classify(cp(100), cp(-50)).level, 'soft_blunder'); // ~13.7%, 150cp
  assert.equal(classify(cp(-100), cp(-250)).level, 'soft_blunder'); // ~12.4%, 150cp
  assert.equal(classify(cp(0), cp(-180)).level, 'soft_blunder'); // ~16.1%, 180cp (e.g. exchange slip)
  assert.equal(classify(cp(300), cp(180)).level, 'soft_blunder'); // lossCp 120 >= 110, drop ~9.1% >= 8%, after < 450
  assert.equal(classify(cp(-400), cp(-620)).level, 'soft_blunder'); // lossCp 220, drop ~9.4% < 10% hard floor, >= 8% soft floor
  assert.equal(classify(cp(0), cp(-250)).level, 'blunder'); // ~21.5%, 250cp
  assert.equal(classify(cp(0), cp(-300)).level, 'blunder'); // hanging a free minor piece from equality (drop ~0.251)
  assert.equal(classify(cp(55), cp(-281)).level, 'blunder'); // losing a bishop for a pawn (drop ~0.288)
  assert.equal(classify(cp(-150), cp(-450)).level, 'blunder'); // hanging minor piece from slightly worse
  assert.equal(classify(cp(-200), cp(-500)).level, 'blunder'); // drop ~0.187 < 0.20, caught by lossCp >= 200 & drop >= 0.10
  assert.equal(classify(cp(-250), cp(-550)).level, 'blunder'); // drop ~0.168 < 0.20, caught by lossCp >= 200 & drop >= 0.10
  assert.equal(classify(cp(650), cp(450)).level, 'inaccuracy'); // still +4.5, drop ~0.076 (< 0.08 soft floor, >= 0.07 inaccuracy)
  assert.equal(classify(cp(600), cp(470)).level, null); // drop ~0.052 < 0.07
  assert.equal(classify(cp(0), cp(-400)).level, 'blunder');
  assert.equal(classify(cp(300), cp(-300)).level, 'blunder');
  assert.equal(classify(cp(-50), cp(150)).level, null); // improved
  assert.equal(classify(null, cp(0)), null);
  assert.equal(THRESHOLDS.inaccuracy, 0.07);
  assert.equal(THRESHOLDS.softBlunder, 0.12);
  assert.equal(THRESHOLDS.blunder, 0.2);
  assert.equal(SOFT_BLUNDER_CP, 110);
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
  assert.equal(e.missedMate, true); assert.notEqual(e.level, 'blunder'); // still winning big: not a hard blunder
});

test('text', () => {
  const cl = (b, a) => classify(b, a);
  assert.equal(lossText(cl({ cp: 0 }, { cp: -450 })), '~4.5 pawns');
  assert.equal(lossText(cl({ cp: 0 }, { cp: -5000 })), '~10+ pawns');
  assert.equal(lossText(cl({ mate: 1 }, { cp: -900 })), 'a forced mate');
  assert.match(lossText(cl({ cp: 0 }, { mate: -1 })), /allowed mate/);
  assert.equal(bannerText({ kind: 'user', classification: cl({ cp: 0 }, { cp: -450 }), best: { san: 'Qxd5' } }), 'Blunder — gives up a decisive advantage (better: Qxd5)');
  assert.equal(bannerText({ kind: 'user', classification: cl({ cp: 0 }, { cp: -450 }), best: null }), 'Blunder — gives up a decisive advantage');
  assert.equal(bannerText({ kind: 'opp', best: { san: 'Bxg5' } }), 'Opponent blundered — weakens their position! Play Bxg5');
  assert.equal(
    bannerText({ kind: 'user', severity: 'soft_blunder', classification: cl({ cp: 0 }, { cp: -160 }), best: { san: 'Qc2' } }),
    'Soft blunder — gives up a clear advantage (better: Qc2)',
  );
  assert.equal(
    bannerText({ kind: 'user', severity: 'soft_blunder', classification: cl({ cp: 0 }, { cp: -160 }), best: null }),
    'Soft blunder — gives up a clear advantage',
  );
  assert.equal(
    bannerText({ kind: 'user', severity: 'soft_blunder', classification: cl({ cp: 0 }, { cp: -160 }), best: { san: 'Qc2' } }, { lang: 'ko' }),
    '경미한 실수 — 분명한 이점을 내줌 (최선: Qc2)',
  );
  assert.equal(
    bannerText({ kind: 'opp', severity: 'soft_blunder', best: { san: 'Qxb2' } }),
    'Opponent slipped — hands you a clear advantage! Play Qxb2',
  );
  assert.equal(
    bannerText({ kind: 'opp', severity: 'soft_blunder', best: { san: 'Qxb2' } }, { revealMove: false }),
    'Opponent slipped — hands you a clear advantage. Find the best reply!',
  );
  assert.equal(
    bannerText({ kind: 'opp', severity: 'soft_blunder', best: { san: 'Qxb2' } }, { lang: 'ko' }),
    '상대 실수 — 분명한 이점을 넘겨줌! 최선수: Qxb2',
  );
  assert.equal(
    bannerText({ kind: 'opp', severity: 'soft_blunder', best: { san: 'Qxb2' } }, { revealMove: false, lang: 'ko' }),
    '상대 실수 — 분명한 이점을 넘겨줌. 최선수를 찾아보세요!',
  );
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
  assert.equal(v.text, 'Blunder — gives up a decisive advantage (better: Nf3)');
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
  assert.equal(v.reason, 'left their queen undefended');
  assert.equal(v.text, 'Opponent blundered — left their queen undefended! Play Bxg5');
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

test('tracker: user & opponent soft_blunder (~1.5-2 pawns) emit distinct severity/markKind/best SAN and expire cleanly', async () => {
  const g = game(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'g1f3']);
  const judged = [];
  const h = harness({ evals: {
    [key(g.fens[2])]: { evalCp: 10, best: 'g1f3' },    // white before Qh5
    [key(g.fens[3])]: { evalCp: 160, best: 'b8c6' },   // after Qh5 black +160 => white lost 170cp (drop ~0.15)
    [key(g.fens[4])]: { evalCp: -155, best: 'g1f3' },  // after Nc6 white -155 => black kept edge
  } });
  // Wrap onMoveJudged via a dedicated tracker too
  const tr = createBlunderTracker({
    peek: (fen) => (h.known.has(key(fen)) ? {
      evalCp: h.known.get(key(fen)).evalCp,
      best: { from: h.known.get(key(fen)).best.slice(0, 2), to: h.known.get(key(fen)).best.slice(2, 4), promotion: null },
      lines: [],
    } : null),
    request: async () => null,
    onVerdict: (v) => h.verdicts.push(v),
    onMoveJudged: (e) => judged.push(e),
    setTimer: () => 1, clearTimer: () => {},
  });
  for (let i = 0; i <= 3; i++) tr.observe({ fen: g.fens[i], moves: g.sans.slice(0, i), orient: 'w' });
  await h.flush(); await h.flush();

  const uv = tr.verdict;
  assert.equal(uv?.kind, 'user');
  assert.equal(uv?.severity, 'soft_blunder');
  assert.equal(uv?.level, 'soft_blunder');
  assert.equal(uv?.markKind, 'user_soft');
  assert.equal(uv?.best?.san, 'Nf3');
  assert.equal(uv?.text, 'Soft blunder — hands over the initiative (better: Nf3)');
  assert.equal(judged.at(-1)?.classification, 'soft_blunder');

  // Opponent replies soundly: user soft verdict lives 2 plies
  tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  await h.flush(); await h.flush();
  assert.equal(tr.verdict?.markKind, 'user_soft');

  // Next user move clears user soft verdict
  tr.observe({ fen: g.fens[5], moves: g.sans.slice(0, 5), orient: 'w' });
  assert.equal(tr.verdict, null);

  // Opponent soft blunder (~155 cp loss)
  const g2 = game(['d2d4', 'e7e5', 'g1f3', 'f7f6']);
  const h2 = harness({ evals: {
    [key(g2.fens[3])]: { evalCp: 0, best: 'b8c6' },
    [key(g2.fens[4])]: { evalCp: 155, best: 'd4e5' },
  } });
  for (let i = 2; i <= 4; i++) h2.tr.observe({ fen: g2.fens[i], moves: g2.sans.slice(0, i), orient: 'w' });
  await h2.flush(); await h2.flush();
  const ov = h2.tr.verdict;
  assert.equal(ov?.kind, 'opp');
  assert.equal(ov?.severity, 'soft_blunder');
  assert.equal(ov?.level, 'soft_blunder');
  assert.equal(ov?.markKind, 'opp_soft');
  assert.equal(ov?.best?.san, 'dxe5');
  assert.equal(ov?.reason, 'gives up a free pawn');
  assert.equal(ov?.text, 'Opponent slipped — gives up a free pawn! Play dxe5');
});

test('content.js integration: user/opp soft_blunder marks & banners, no gold-arrow override on opp soft blunder, Hint Ladder & EN/KO live switch', async () => {
  const { createDom, createClock, tick } = await import('./fakedom.js');
  const { findOverlay } = await import('../src/overlay.js');
  const { MODE_KEY } = await import('../src/modes.js');
  const { HINT_LEVEL_KEY } = await import('../src/hints.js');
  const { LANG_KEY } = await import('../src/i18n.js');

  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  // Game: 1. e4 e5 2. Bd3 (user soft blunder ~160cp) Nc6 (opp normal) 3. Nf3 h6 (opp soft blunder ~155cp) 4. c3 Qh4 (opp hard blunder ~885cp)
  const g = game(['e2e4', 'e7e5', 'f1d3', 'b8c6', 'g1f3', 'h7h6', 'c2c3', 'd8h4']);
  const k = positionKey;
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
      'info depth 10 multipv 1 score cp 20 pv g1f3 b8c6',
      'info depth 10 multipv 2 score cp -140 pv f1d3 b8c6', // user soft blunder (~160cp loss, drop ~0.14)
      'bestmove g1f3',
    ],
    [k(g.fens[3])]: [
      'info depth 10 multipv 1 score cp 140 pv b8c6 g1f3',
      'bestmove b8c6',
    ],
    [k(g.fens[4])]: [
      'info depth 10 multipv 1 score cp -140 pv g1f3 g8f6',
      'bestmove g1f3',
    ],
    [k(g.fens[5])]: [
      'info depth 10 multipv 1 score cp 135 pv g8f6 b1c3', // black to move before h6 (+135cp)
      'bestmove g8f6',
    ],
    [k(g.fens[6])]: [
      // After 3...h6?! white is +20cp => black went +135 -> -20 (loss 155cp, drop ~0.14 => opp soft_blunder)
      // MultiPV 1 is d3c4 (Bc4), MultiPV 2 is a2a3 (a3, picked by gimmicky mode within 50cp budget!)
      'info depth 10 multipv 1 score cp 20 pv d3c4 g8f6',
      'info depth 10 multipv 2 score cp 0 pv a2a3 g8f6',
      'bestmove d3c4',
    ],
    [k(g.fens[7])]: [
      'info depth 10 multipv 1 score cp -15 pv g8f6 d3c4', // after 4.c3 White stays ~+15cp
      'bestmove g8f6',
    ],
    [k(g.fens[8])]: [
      // After 4...Qh4?? white has +900cp (black lost ~885cp => opp hard blunder!)
      'info depth 10 multipv 1 score cp 900 pv f3h4 c6d4',
      'info depth 10 multipv 2 score cp 860 pv a2a3 c6d4',
      'bestmove f3h4',
    ],
  };

  let goCalls = 0;
  const store = { [MODE_KEY]: 'gimmicky', [HINT_LEVEL_KEY]: 'full', [LANG_KEY]: 'en' };
  const storageListeners = [];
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

  try {
    content.__resetEngine();
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/6060' }, chromeApi: api, storage,
    });
    await settle(clock, 1200);

    // 1. e4 e5
    dom.movePiece('e2', 'e4'); page.addMove('e4');
    await settle(clock, 600);
    dom.movePiece('e7', 'e5'); page.addMove('e5');
    await settle(clock, 1200);

    // 2. Bd3 (user soft blunder -> amber ? mark + amber dashed banner)
    dom.movePiece('f1', 'd3'); page.addMove('Bd3');
    await settle(clock, 600);
    const marks1 = findOverlay(page.board)?.querySelector('[data-chessmate-marks]');
    const banner = dom.doc.querySelector('[data-chessmate-banner]');
    assert.equal(marks1?.getAttribute('data-chessmate-marks'), 'user_soft');
    assert.equal(marks1?.getAttribute('data-chessmate-severity'), 'soft_blunder');
    assert.equal(marks1?.querySelector('text')?.textContent, '?');
    assert.equal(banner?.getAttribute('data-chessmate-banner'), 'user_soft');
    assert.equal(banner?.style.border, '2px dashed #f59f00');
    assert.equal(banner?.textContent || '', '⚠ Soft blunder — hands over the initiative (better: Nf3)');

    // Live EN -> KO on user soft blunder with 0 extra engine calls
    const goAtUserSoft = goCalls;
    dom.doc.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(goCalls, goAtUserSoft);
    assert.equal(banner?.textContent || '', '⚠ 경미한 실수 — 주도권을 넘겨줌 (최선: Nf3)');
    dom.doc.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();

    // 2... Nc6 3. Nf3
    dom.movePiece('b8', 'c6'); page.addMove('Nc6');
    await settle(clock, 1200);
    dom.movePiece('g1', 'f3'); page.addMove('Nf3');
    await settle(clock, 600);

    // 3... h6?! (opp soft blunder -> teal ?! mark + teal dashed ⚡ banner, NO gold arrow override!)
    dom.movePiece('h7', 'h6'); page.addMove('h6');
    await settle(clock, 1200);
    const marks2 = findOverlay(page.board)?.querySelector('[data-chessmate-marks]');
    const arrow2 = findOverlay(page.board)?.querySelector('[data-chessmate-arrow]');
    const line2 = arrow2?.children?.[0];
    const head2 = arrow2?.children?.[1];
    assert.equal(marks2?.getAttribute('data-chessmate-marks'), 'opp_soft');
    assert.equal(marks2?.getAttribute('data-chessmate-severity'), 'soft_blunder');
    assert.equal(marks2?.querySelector('text')?.textContent, '?!');
    assert.equal(banner?.getAttribute('data-chessmate-banner'), 'opp_soft');
    assert.equal(banner?.style.border, '2px dashed #20c997');
    assert.equal(banner?.textContent || '', '⚡ Opponent slipped — exposes their king to a strong attack! Play Bc4');
    // Soft blunder must NOT force thick pulsing gold-outlined arrow or Orthodox override (gimmicky a3 stays!)
    assert.equal(line2?.getAttribute('stroke-width'), '2.6', 'opp soft blunder keeps normal arrow width');
    assert.equal(head2?.getAttribute('stroke'), null, 'opp soft blunder does not add gold outline');
    assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.textContent, 'a3', 'active Vibe (gimmicky a3) preserved');

    // Hint Ladder Idea mode hides : Bc4 in soft opp banner, then Arrow reveals it again
    const goAtOppSoft = goCalls;
    dom.doc.querySelector('[data-chessmate-hint-level="principle"]').click();
    await tick();
    assert.equal(goCalls, goAtOppSoft);
    assert.equal(banner?.textContent, '⚡ Opponent slipped — exposes their king to a strong attack. Find the best reply!');
    dom.doc.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();
    assert.equal(banner?.textContent, '⚡ 상대 실수 — 킹이 강한 공격에 노출됨. 최선수를 찾아보세요!');
    dom.doc.querySelector('[data-chessmate-hint-level="full"]').click();
    await tick();
    assert.equal(banner?.textContent, '⚡ 상대 실수 — 킹이 강한 공격에 노출됨! 최선수: Bc4');
    dom.doc.querySelector('[data-chessmate-lang-toggle]').click();
    await tick();

    // 4. c3 Qh4?? (opp hard blunder -> green ! mark + green 🎯 banner + thick gold-outlined arrow + Orthodox override Nxh4)
    dom.movePiece('c2', 'c3'); page.addMove('c3');
    await settle(clock, 600);
    dom.movePiece('d8', 'h4'); page.addMove('Qh4');
    await settle(clock, 1200);
    const marks3 = findOverlay(page.board)?.querySelector('[data-chessmate-marks]');
    const arrow3 = findOverlay(page.board)?.querySelector('[data-chessmate-arrow]');
    assert.equal(marks3?.getAttribute('data-chessmate-marks'), 'opp');
    assert.equal(marks3?.querySelector('text')?.textContent, '!');
    assert.equal(banner?.getAttribute('data-chessmate-banner'), 'opp');
    assert.equal(banner?.textContent || '', '🎯 Opponent blundered — left their queen undefended! Play Nxh4');
    assert.equal(arrow3?.children?.[0]?.getAttribute('stroke-width'), '4', 'hard opp blunder keeps thick emphasised arrow');
    assert.equal(arrow3?.children?.[1]?.getAttribute('stroke'), '#ffd43b', 'hard opp blunder keeps gold outline');
    assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.textContent, 'Nxh4', 'hard opp blunder forces Orthodox best move');

    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

test('classify (#96): Dominate suppresses user mate-skip / edge-keeping alerts >= +300cp while preserving safety and non-Dominate behavior', async () => {
  const { DOMINATE_DECIDED_CP } = await import('../src/blunder.js');
  assert.equal(DOMINATE_DECIDED_CP, 300);
  assert.equal(DECIDED_CP, 700);
  const cp = (x) => ({ cp: x, mate: null });
  const mate = (m) => ({ cp: null, mate: m });

  // Dominate: skipping forced mate while keeping >= 300cp or mate > 0 is suppressed
  for (const after of [cp(350), cp(300), mate(4)]) {
    const c = classify(mate(1), after, { dominate: true });
    assert.equal(c.decided, true);
    assert.equal(c.level, null);
    assert.equal(c.missedMate, false);
  }
  const dropSafe = classify(cp(800), cp(310), { dominate: true });
  assert.equal(dropSafe.decided, true);
  assert.equal(dropSafe.level, null);
  assert.equal(dropSafe.missedMate, false);

  // Dominate safety preserved: stalemate (0.0), dropping < 300cp, or allowing mate still flag blunder
  const stale = classify(mate(1), cp(0), { dominate: true });
  assert.equal(stale.decided, false);
  assert.equal(stale.level, 'blunder');
  assert.equal(stale.missedMate, true);

  const collapse = classify(mate(1), cp(150), { dominate: true });
  assert.equal(collapse.decided, false);
  assert.equal(collapse.level, 'blunder');

  const cpCollapse = classify(cp(800), cp(100), { dominate: true });
  assert.equal(cpCollapse.decided, false);
  assert.equal(cpCollapse.level, 'blunder');

  const allowM = classify(cp(800), mate(-2), { dominate: true });
  assert.equal(allowM.decided, false);
  assert.equal(allowM.level, 'blunder');
  assert.equal(allowM.allowedMate, true);

  const notWinningBefore = classify(cp(200), cp(-200), { dominate: true });
  assert.equal(notWinningBefore.decided, false);
  assert.equal(notWinningBefore.level, 'blunder');

  // Non-Dominate (Orthodox/Defensive/Aggressive/Chaotic/Gimmicky): skipping M1 into +350cp / +400cp still flags
  const orthoHard = classify(mate(1), cp(350), { dominate: false });
  assert.equal(orthoHard.decided, false);
  assert.equal(orthoHard.level, 'blunder');
  assert.equal(orthoHard.missedMate, true);
  const orthoSoft = classify(mate(1), cp(400), { dominate: false });
  assert.equal(orthoSoft.decided, false);
  assert.equal(orthoSoft.level, 'soft_blunder');
  assert.equal(orthoSoft.missedMate, true);
  assert.equal(classify(cp(650), cp(350)).level, 'blunder');
  assert.equal(classify(cp(650), cp(410)).level, 'soft_blunder');
});

test('createBlunderTracker (#96): suppresses user mate-skip >= +300cp only in Dominate, catches terminal stalemate & opponent blunders', async () => {
  // 1. User skips Qh5# (M1) with 3. d4 (+370cp) in 1. e4 f5 2. exf5 g5
  const g = game(['e2e4', 'f7f5', 'e4f5', 'g7g5', 'd2d4']);
  let mode = 'dominate';
  const makeEvals = () => ({
    [key(g.fens[4])]: { evalCp: null, mate: 1, best: 'd1h5' }, // before 3. d4: M1 available
    [key(g.fens[5])]: { evalCp: -370, mate: null, best: 'g8f6' }, // after 3. d4: White is +370cp
  });

  const makeDomTracker = (evalMap) => {
    const verdicts = [];
    const judged = [];
    const tr = createBlunderTracker({
      peek: (f) => {
        const hit = evalMap[key(f)];
        if (!hit) return null;
        return {
          evalCp: hit.evalCp,
          mate: hit.mate,
          best: hit.best ? { from: hit.best.slice(0, 2), to: hit.best.slice(2, 4), promotion: hit.best[4] || null } : null,
          lines: [],
        };
      },
      request: async () => null,
      getMode: () => mode,
      onVerdict: (v) => { if (v) verdicts.push(v); },
      onMoveJudged: (e) => judged.push(e),
      setTimer: () => 1,
      clearTimer: () => {},
    });
    return { tr, verdicts, judged };
  };

  // Dominate: no verdict, classification === null, decided === true
  const domRun = makeDomTracker(makeEvals());
  domRun.tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  domRun.tr.observe({ fen: g.fens[5], moves: g.sans.slice(0, 5), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(domRun.verdicts.length, 0);
  assert.equal(domRun.tr.verdict, null);
  assert.equal(domRun.judged.at(-1)?.classification, null);
  assert.equal(domRun.judged.at(-1)?.decided, true);

  // Orthodox: exact same position and move flags blunder ("missed forced mate")
  mode = 'orthodox';
  const orthoRun = makeDomTracker(makeEvals());
  orthoRun.tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'w' });
  orthoRun.tr.observe({ fen: g.fens[5], moves: g.sans.slice(0, 5), orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(orthoRun.verdicts.at(-1)?.kind, 'user');
  assert.equal(orthoRun.verdicts.at(-1)?.severity, 'blunder');
  assert.equal(orthoRun.verdicts.at(-1)?.reason, 'missed forced mate');
  assert.equal(orthoRun.judged.at(-1)?.classification, 'blunder');

  // Opponent move in Dominate mode skipping M1 into +400cp STILL flags opponent blunder
  mode = 'dominate';
  const gOpp = game(['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'f8c5', 'g2g4']); // dummy line, test user = 'b' so 'e2e4'.. wait: play as Black where White (opp) plays 3. d4 skipping M1
  const oppSkipRun = makeDomTracker({
    [key(g.fens[4])]: { evalCp: null, mate: 1, best: 'd1h5' },
    [key(g.fens[5])]: { evalCp: -370, mate: null, best: 'g8f6' },
  });
  oppSkipRun.tr.observe({ fen: g.fens[4], moves: g.sans.slice(0, 4), orient: 'b' }); // user=Black => White is opp!
  oppSkipRun.tr.observe({ fen: g.fens[5], moves: g.sans.slice(0, 5), orient: 'b' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(oppSkipRun.verdicts.at(-1)?.kind, 'opp');
  assert.equal(oppSkipRun.verdicts.at(-1)?.severity, 'blunder');
  void gOpp;

  // Terminal stalemate fallback in Dominate mode: engine returns null evalCp/mate -> STILL flags blunder!
  const staleFen = '8/P4K1k/4Q3/8/8/8/8/8 w - - 0 1';
  const staleAfter = applyMove(staleFen, 'a7a8q');
  const staleVerdicts = [];
  const staleJudged = [];
  const trStale = createBlunderTracker({
    peek: (f) => (key(f) === key(staleFen)
      ? { evalCp: null, mate: 1, best: { from: 'e6', to: 'g6', promotion: null }, lines: [] }
      : null),
    request: async () => ({ best: null, evalCp: null, mate: null, lines: [] }),
    getMode: () => 'dominate',
    onVerdict: (v) => { if (v) staleVerdicts.push(v); },
    onMoveJudged: (e) => staleJudged.push(e),
    setTimer: () => 1,
    clearTimer: () => {},
  });
  trStale.observe({ fen: staleFen, moves: [], orient: 'w' });
  trStale.observe({ fen: staleAfter, moves: ['a8=Q'], orient: 'w' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(staleVerdicts.at(-1)?.kind, 'user');
  assert.equal(staleVerdicts.at(-1)?.severity, 'blunder');
  assert.equal(staleJudged.at(-1)?.classification, 'blunder');
});

test('content.js integration (#96): Dominate never marks/scolds skipping M1 while keeping >= +300cp, still alerts on collapse, and Orthodox still flags', async () => {
  const { createDom, createClock, tick } = await import('./fakedom.js');
  const { findOverlay } = await import('../src/overlay.js');
  const { MODE_KEY } = await import('../src/modes.js');
  const { HINT_LEVEL_KEY } = await import('../src/hints.js');
  const { LANG_KEY } = await import('../src/i18n.js');

  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  // Game lines from f5g5 position (Qh5# M1 available):
  // - d2d4 keeps +370cp (Dominate rec; skipped M1)
  // - b1c3 keeps +350cp (user chooses different move than d2d4 -> alt_good, NOT inaccuracy/blunder)
  // - h2h4 collapses to +50cp (Dominate still flags blunder!)
  const gD4 = game(['e2e4', 'f7f5', 'e4f5', 'g7g5', 'd2d4']);
  const gNc3 = game(['e2e4', 'f7f5', 'e4f5', 'g7g5', 'b1c3']);
  const gCollapse = game(['e2e4', 'f7f5', 'e4f5', 'g7g5', 'h2h4']);
  const k = positionKey;
  const workerEvals = {
    [k(gD4.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv e2e4 e7e5', 'bestmove e2e4'],
    [k(gD4.fens[1])]: ['info depth 10 multipv 1 score cp -20 pv f7f5', 'bestmove f7f5'],
    [k(gD4.fens[2])]: ['info depth 10 multipv 1 score mate 2 pv e4f5', 'bestmove e4f5'],
    [k(gD4.fens[3])]: ['info depth 10 multipv 1 score mate -2 pv e7e6', 'bestmove e7e6'],
    [k(gD4.fens[4])]: [
      'info depth 10 multipv 1 score mate 1 pv d1h5',
      'info depth 10 multipv 2 score cp 370 pv d2d4 g8f6',
      'info depth 10 multipv 3 score cp 350 pv b1c3 g8f6',
      'bestmove d1h5',
    ],
    [k(gD4.fens[5])]: ['info depth 10 multipv 1 score cp -370 pv g8f6', 'bestmove g8f6'],
    [k(gNc3.fens[5])]: ['info depth 10 multipv 1 score cp -350 pv g8f6', 'bestmove g8f6'],
    [k(gCollapse.fens[5])]: ['info depth 10 multipv 1 score cp -50 pv g5g4', 'bestmove g5g4'],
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
  const setupRun = async (initialMode, pathId) => {
    content.__resetEngine();
    const store = { [MODE_KEY]: initialMode, [HINT_LEVEL_KEY]: 'full', [LANG_KEY]: 'en' };
    const storage = {
      get: async (keys) => (typeof keys === 'string' && keys in store ? { [keys]: store[keys] } : {}),
      set: async (o) => Object.assign(store, o),
    };
    const api = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage, onChanged: { addListener: () => {} } },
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
          const lines = workerEvals[k(this.fen)] || ['info depth 10 multipv 1 score cp 0 pv e2e4', 'bestmove e2e4'];
          for (const l of lines) say(l);
        }
      }
      terminate() {}
    };

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: `/game/live/${pathId}` }, chromeApi: api, storage,
    });
    await settle(clock, 1200);
    // Play 1. e4 f5 2. exf5 g5
    dom.movePiece('e2', 'e4'); page.addMove('e4');
    await settle(clock, 600);
    dom.movePiece('f7', 'f5'); page.addMove('f5');
    await settle(clock, 1200);
    if (dom.pieces['f5']) { dom.pieces['f5'].remove(); delete dom.pieces['f5']; }
    dom.movePiece('e4', 'f5'); page.addMove('exf5');
    await settle(clock, 600);
    dom.movePiece('g7', 'g5'); page.addMove('g5');
    await settle(clock, 1200);
    return { dom, clock, page, w };
  };

  try {
    // A: Dominate recommends d4 (not Qh5#); user plays d4 -> NO blunder banner, NO ?? mark
    const rA = await setupRun('dominate', 9601);
    assert.equal(rA.dom.doc.querySelector('[data-chessmate-move]')?.textContent, 'd4');
    rA.dom.movePiece('d2', 'd4'); rA.page.addMove('d4');
    await settle(rA.clock, 600);
    assert.equal(findOverlay(rA.page.board)?.querySelector('[data-chessmate-marks]') || null, null);
    const bannerA = rA.dom.doc.querySelector('[data-chessmate-banner]');
    assert.ok(!bannerA || bannerA.style.display === 'none');
    rA.w.stop();

    // B: Dominate recommends d4; user plays alternative Nc3 (+350cp) -> alt_good (not inaccuracy/blunder), NO ?? mark
    const rB = await setupRun('dominate', 9602);
    assert.equal(rB.dom.doc.querySelector('[data-chessmate-move]')?.textContent, 'd4');
    rB.dom.movePiece('b1', 'c3'); rB.page.addMove('Nc3');
    await settle(rB.clock, 600);
    assert.equal(findOverlay(rB.page.board)?.querySelector('[data-chessmate-marks]') || null, null);
    const bB = rB.dom.doc.querySelector('[data-chessmate-banner]');
    assert.equal(bB?.getAttribute('data-chessmate-banner'), 'alt_good');
    assert.doesNotMatch(bB?.textContent || '', /missed forced mate/i);
    rB.w.stop();

    // C: Dominate safety: user plays h4 dropping to +50cp -> STILL marks user blunder!
    const rC = await setupRun('dominate', 9603);
    rC.dom.movePiece('h2', 'h4'); rC.page.addMove('h4');
    await settle(rC.clock, 1200);
    const markC = findOverlay(rC.page.board)?.querySelector('[data-chessmate-marks]');
    const bannerC = rC.dom.doc.querySelector('[data-chessmate-banner]');
    assert.equal(markC?.getAttribute('data-chessmate-marks'), 'user');
    assert.equal(bannerC?.getAttribute('data-chessmate-banner'), 'user');
    rC.w.stop();

    // D: Orthodox recommends Qh5#; user plays d4 -> STILL flags blunder ("missed forced mate")!
    const rD = await setupRun('orthodox', 9604);
    assert.equal(rD.dom.doc.querySelector('[data-chessmate-move]')?.textContent, 'Qh5#');
    rD.dom.movePiece('d2', 'd4'); rD.page.addMove('d4');
    await settle(rD.clock, 600);
    const markD = findOverlay(rD.page.board)?.querySelector('[data-chessmate-marks]');
    const bannerD = rD.dom.doc.querySelector('[data-chessmate-banner]');
    assert.equal(markD?.getAttribute('data-chessmate-marks'), 'user');
    assert.match(bannerD?.textContent || '', /missed forced mate/i);
    rD.w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});



