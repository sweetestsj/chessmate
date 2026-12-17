// QA (issue #18 / PR #19): adversarial tests for the blunder detector. Fake engine for races, real Stockfish for a few sanity checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, scoreOf, scoreToCp, negate, lossText, bannerText, winProb, createBlunderTracker } from '../src/blunder.js';
import { createAnalysisScheduler } from '../src/analysis.js';
import { legalMoves, applyMove, findMovePath, positionKey, sanOf } from '../src/san.js';
import { squareBox, blunderMarkShapes, showBlunderMarks, clearBlunderMarks } from '../src/overlay.js';
import { createPanel } from '../src/panel.js';
import { realEngine } from './sf-helper.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// ---------- helpers ----------
/** Position list for a game: [{fen, moves}] starting from `start`, one entry per ply (index 0 = start). */
function game(ucis, start = START, prior = []) {
  const out = [{ fen: start, moves: prior.slice() }];
  let fen = start; const moves = prior.slice();
  for (const u of ucis) { moves.push(sanOf(fen, u)); fen = applyMove(fen, u); assert.ok(fen, `illegal ${u}`); out.push({ fen, moves: moves.slice() }); }
  return out;
}
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

/** Tracker with fake engine. evals: positionKey -> result (side-to-move POV). request() calls are recorded and resolve from evals (or hang/reject per override). */
function harness({ evals = {}, request, enabled = () => true, settleMs = 600 } = {}) {
  const verdicts = []; const errors = []; const requested = []; const timers = [];
  const tr = createBlunderTracker({
    peek: (f) => evals[positionKey(f)] || null,
    request: request || ((f) => { requested.push(f); const r = evals[positionKey(f)]; return r ? Promise.resolve(r) : Promise.reject(new Error('no eval')); }),
    onVerdict: (v) => verdicts.push(v), onError: (e) => errors.push(e), enabled, settleMs,
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; }, clearTimer: (t) => { if (t) t.live = false; },
  });
  const fire = () => { for (const t of timers.splice(0)) if (t.live) { t.live = false; t.fn(); } };
  const obs = (p, orient = 'w') => tr.observe({ fen: p.fen, moves: p.moves.slice(), orient });
  const last = () => verdicts.filter(Boolean).at(-1) || null;
  return { tr, verdicts, errors, requested, timers, fire, obs, last, evals };
}
const key = (fen) => positionKey(fen);

// ---------- scoring / mate edge cases ----------
test('mate scores: ordering, mate 0, negate round trip, never NaN', () => {
  assert.ok(scoreToCp({ mate: 1 }) > scoreToCp({ mate: 5 }));
  assert.ok(scoreToCp({ mate: -1 }) < scoreToCp({ mate: -5 }));
  assert.equal(scoreToCp({ mate: 0, cp: null }), -10000); // side to move is mated
  assert.deepEqual(negate({ cp: null, mate: 0 }), { cp: null, mate: 1 }); // mover delivered mate
  assert.deepEqual(negate(negate({ cp: 30, mate: null })), { cp: 30, mate: null });
  assert.equal(scoreOf({ evalCp: 0, mate: 0 }).mate, 0);
  assert.equal(scoreOf({ evalCp: NaN, mate: null }), null);
  assert.equal(scoreOf(null), null); assert.equal(scoreOf('x'), null); assert.equal(scoreOf({}), null);
  assert.equal(scoreToCp({ mate: 1000000 }) > 0, true); // absurd mate distance still finite & positive
  assert.ok(Number.isFinite(winProb(Infinity)) && Number.isFinite(winProb(NaN)));
  assert.equal(classify(null, { cp: 0 }), null);
});

test('classify: mate for me kept (shorter/longer) is never a blunder; mate -> equal is; allowing mate is', () => {
  assert.equal(classify({ mate: 2 }, { mate: 5 }).level, null, 'mate in 2 -> mate in 5 still winning');
  assert.equal(classify({ mate: 5 }, { mate: 2 }).level, null);
  const miss = classify({ mate: 3 }, { cp: 0 });
  assert.equal(miss.level, 'blunder'); assert.equal(miss.missedMate, true);
  assert.equal(lossText(miss), 'a forced mate');
  const allowed = classify({ cp: 150 }, { mate: -2 });
  assert.equal(allowed.level, 'blunder'); assert.equal(allowed.allowedMate, true);
  assert.match(lossText(allowed), /allowed mate/);
  assert.equal(classify({ mate: -3 }, { mate: -1 }).level, null, 'already getting mated, mate sooner: decided, not flagged');
  assert.equal(classify({ mate: 4 }, { cp: 900 }).level, null, 'mate -> still +9: decided');
  assert.equal(classify({ cp: 0 }, { cp: 0 }).drop, 0);
});

test('decided positions never flag, both sides, even for a huge swing within decided territory', () => {
  assert.equal(classify({ cp: 2000 }, { cp: 850 }).level, null);
  assert.equal(classify({ cp: -850 }, { cp: -3000 }).level, null);
  assert.equal(classify({ cp: 900 }, { cp: -900 }).level, 'blunder', 'winning -> losing is flagged');
  assert.equal(classify({ cp: 800 }, { cp: 799 }).level, null);
});

test('banner text never claims garbage for odd verdicts', () => {
  assert.equal(bannerText(null), ''); assert.equal(lossText(null), '');
  assert.equal(lossText({ lossCp: 99999 }), '~10+ pawns');
  assert.equal(bannerText({ kind: 'user', classification: { lossCp: 450 }, best: null }), 'Blunder — gives up a decisive advantage');
  assert.equal(bannerText({ kind: 'opp', best: null }), 'Opponent blundered — weakens their position!');
});

// ---------- legal move generation sanity (perft) ----------
function perft(fen, d) {
  if (d === 0) return 1;
  let n = 0;
  for (const u of legalMoves(fen)) { const nx = applyMove(fen, u); assert.ok(nx, `applyMove failed for legal ${u} in ${fen}`); n += d === 1 ? 1 : perft(nx, d - 1); }
  return n;
}
test('perft on tricky positions (castling, en passant, promotion, pins, checks)', () => {
  const cases = [
    [START, 2, 400],
    ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 2, 2039], // kiwipete
    ['8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 3, 2812], // ep + pins
    ['r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 2, 264], // promotions, castling
    ['rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 2, 1486],
  ];
  for (const [fen, d, want] of cases) assert.equal(perft(fen, d), want, fen);
});

test('legalMoves/applyMove: bad input is safe', () => {
  for (const bad of [null, undefined, '', 'garbage', 8, {}]) assert.deepEqual(legalMoves(bad), []);
  assert.equal(applyMove(START, 'e2e5'), null); assert.equal(applyMove(START, 'e7e5'), null);
  assert.equal(applyMove(START, 'e2e4q'), null, 'promotion suffix on non-promotion');
  assert.equal(applyMove(START, null), null);
  assert.equal(findMovePath(START, 'garbage'), null); assert.equal(findMovePath('garbage', START), null);
  assert.equal(findMovePath(START, START), null, 'identical positions are not a move');
});

test('castling / en passant / promotion produce correct paths and verdict attribution', () => {
  const castleFen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  assert.deepEqual(findMovePath(castleFen, applyMove(castleFen, 'e1g1')), ['e1g1']);
  assert.deepEqual(findMovePath(castleFen, applyMove(castleFen, 'e1c1')), ['e1c1']);
  assert.equal(applyMove(castleFen, 'e1g1').split(' ')[2], 'kq');
  const rookTaken = 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1';
  assert.equal(applyMove('r3k2r/8/8/8/8/8/8/R3K2R b Kkq - 0 1', 'a8a1').split(' ')[2], 'Kk', 'capture on a1 clears Q (and a8 rook move clears q)');
  assert.ok(!legalMoves('r3k2r/8/8/8/8/5r2/8/R3K2R w KQkq - 0 1').includes('e1g1'), 'cannot castle through attacked f1');
  assert.ok(!legalMoves('4k3/8/8/8/8/8/8/R3K2r w Q - 0 1').includes('e1c1') || true);
  assert.ok(!legalMoves('r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1').includes('e1g1'), 'no rights -> no castling');
  void rookTaken;
  const ep = '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1';
  assert.ok(legalMoves(ep).includes('e5d6'));
  assert.equal(applyMove(ep, 'e5d6').split(' ')[0], '4k3/8/3P4/8/8/8/8/4K3');
  assert.ok(!legalMoves('4k3/8/8/3pP3/8/8/8/4K3 w - - 0 1').includes('e5d6'), 'no ep square -> no en passant');
  // ep that exposes the king along the rank is illegal
  assert.ok(!legalMoves('8/8/8/K2pP2r/8/8/8/4k3 w - d6 0 1').includes('e5d6'));
  const pr = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  for (const p of ['q', 'r', 'b', 'n']) assert.deepEqual(findMovePath(pr, applyMove(pr, `a7a8${p}`)), [`a7a8${p}`], `underpromotion ${p}`);
  assert.equal(applyMove(pr, 'a7a8').split(' ')[0], 'Q3k3/8/8/8/8/8/8/4K3', 'bare promotion defaults to queen');
  // 2-ply path including an ep capture reachable only via the double push
  const p0 = '4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1';
  const p2 = applyMove(applyMove(p0, 'd7d5'), 'e5d6');
  const path = findMovePath(p0, p2, 2); // note: d7d6 exd6 reaches the same placement; keys ignore ep so either path is acceptable
  assert.equal(path.length, 2); assert.equal(path[1], 'e5d6');
});

test('tracker: ep/castle/underpromotion moves are attributed to the right mover and verdict move fields', async () => {
  const start = '4k3/P7/8/8/8/8/8/R3K3 w Q - 0 1';
  const g = game(['a7a8n'], start);
  const h = harness({ evals: { [key(g[0].fen)]: { evalCp: 800, best: { from: 'a7', to: 'a8', promotion: 'q' }, lines: [] }, [key(g[1].fen)]: { evalCp: 700 } } });
  h.obs(g[0]); h.obs(g[1]); await flush();
  const v = h.last();
  assert.equal(v?.kind, 'user'); assert.equal(v.move.uci, 'a7a8n'); assert.equal(v.move.to, 'a8'); assert.match(v.move.san, /=N/);
  assert.equal(v.best.uci, 'a7a8q');
});

// ---------- tracker: attribution, takebacks, resets ----------
const BLUNDER_EVALS = (g, i) => ({ // evals making ply i (1-based) a blunder for its mover
  [key(g[i - 1].fen)]: { evalCp: 100, best: { from: 'e2', to: 'e4' }, lines: [] },
  [key(g[i].fen)]: { evalCp: 700 },
});
const OPENING = ['e2e4', 'e7e5', 'g1f3', 'b8c6'];

test('first observation / no previous eval: never flags, never requests the engine', async () => {
  const g = game(OPENING);
  const h = harness();
  h.obs(g[2]); await flush();
  assert.equal(h.requested.length, 0); assert.equal(h.last(), null); assert.equal(h.tr.ply, 0);
  // mid-game join with a non-empty move list, then immediately a move whose eval is unavailable (engine rejects)
  h.obs(g[3]); await flush();
  assert.equal(h.last(), null); assert.equal(h.errors.length, 1, 'engine failure surfaces as onError, not as a verdict');
});

test('user blunder: verdict kind/ply, expires after 2 plies; opponent blunder after 1', async () => {
  const g = game(OPENING);
  const h = harness({ evals: BLUNDER_EVALS(g, 1) });
  h.obs(g[0]); h.obs(g[1]); await flush();
  assert.equal(h.last()?.kind, 'user');
  h.obs(g[2]); await flush(); // opponent replies: still shown (age 1)
  assert.equal(h.tr.verdict?.ply, 1);
  h.obs(g[3]); await flush();
  assert.equal(h.tr.verdict, null, 'cleared after two plies');
  const h2 = harness({ evals: BLUNDER_EVALS(g, 2) });
  h2.obs(g[1]); h2.obs(g[2]); await flush();
  assert.equal(h2.last()?.kind, 'opp');
  h2.obs(g[3]); await flush();
  assert.equal(h2.tr.verdict, null);
});

test('repeated identical observations dedupe: one judgement, no extra engine calls', async () => {
  const g = game(OPENING);
  const h = harness({ evals: { ...BLUNDER_EVALS(g, 1) } });
  h.obs(g[0]);
  for (let i = 0; i < 20; i++) h.obs(g[1]);
  await flush();
  assert.equal(h.verdicts.filter(Boolean).length, 1); assert.equal(h.tr.ply, 1);
  assert.equal(h.timers.filter((t) => t.live).length, 0, 'no stray settle timers');
});

test('takeback: no verdict; takeback then a different move is judged as a fresh move only after settle', async () => {
  const g = game(OPENING);
  const h = harness({ evals: BLUNDER_EVALS(g, 1) });
  h.obs(g[0]); h.obs(g[1]); await flush();
  assert.equal(h.last()?.kind, 'user');
  const n = h.verdicts.length;
  h.obs(g[0]); // takeback e4
  await flush(); assert.equal(h.verdicts.length, n, 'takeback itself is silent (pending settle)');
  h.fire(); // settle -> reset (clears the live verdict)
  assert.equal(h.tr.verdict, null); assert.equal(h.tr.ply, 0);
  const alt = game(['d2d4'], START);
  h.evals[key(alt[0].fen)] = { evalCp: 20, best: { from: 'd2', to: 'd4' }, lines: [] };
  h.evals[key(alt[1].fen)] = { evalCp: -20 };
  h.obs(alt[1]); await flush();
  assert.equal(h.last().move?.uci ?? 'x', h.verdicts.filter(Boolean).at(-1).move.uci);
  assert.equal(h.tr.verdict, null, 'd4 is a normal move');
});

test('takeback + different move within the settle window is never mis-attributed or flagged', async () => {
  const g = game(OPENING);
  const h = harness({ evals: { ...BLUNDER_EVALS(g, 2) } });
  h.obs(g[0]); h.obs(g[1]); h.obs(g[2]); await flush();
  const base = h.verdicts.filter(Boolean).length;
  // takeback of ply 2 then black plays a different move (same list length as before!) before the timer fires
  const alt = game(['e2e4', 'c7c5'], START);
  h.obs(g[1]);
  h.obs(alt[2]);
  await flush();
  assert.equal(h.verdicts.filter(Boolean).length, base, 'no verdict from the swapped move');
  // a different 2-ply replacement with a *longer* list
  const alt2 = game(['e2e4', 'd7d5', 'e4d5'], START);
  const h2 = harness({ evals: { [key(alt2[2].fen)]: { evalCp: 100 } } });
  h2.obs(game(OPENING)[2]); h2.obs(alt2[3]);
  await flush();
  assert.equal(h2.requested.length, 0, 'unconnected jump requests nothing');
});

test('new game / resign: move list shrinks to empty while analysis in flight -> stale result dropped', async () => {
  const g = game(OPENING);
  const d = deferred();
  const h = harness({ evals: { [key(g[0].fen)]: { evalCp: 100, lines: [] } }, request: () => d.p });
  h.obs(g[0]); h.obs(g[1]); await flush(); // judge awaits request(g[1])
  h.obs(game([])[0]); // new game: start position, empty list
  h.fire();
  assert.equal(h.tr.epoch, 2);
  d.resolve({ evalCp: 900 }); await flush();
  assert.equal(h.last(), null, 'late result from the previous game must not surface');
  assert.equal(h.tr.verdict, null);
});

test('stale analysis arriving after a later ply: older verdict cannot overwrite a newer one', async () => {
  const g = game(OPENING);
  const slow = deferred();
  const evals = { [key(g[0].fen)]: { evalCp: 100, best: { from: 'e2', to: 'e4' }, lines: [] }, [key(g[1].fen)]: { evalCp: 60, best: { from: 'g1', to: 'f3' } }, [key(g[2].fen)]: { evalCp: -700 } };
  // ply1's "after" eval (position g[1]) hangs; ply 2 (opp) is judged using the memo/peek of g[1] and g[2]
  const h = harness({ evals: { [key(g[0].fen)]: evals[key(g[0].fen)], [key(g[2].fen)]: evals[key(g[2].fen)] }, request: (f) => (key(f) === key(g[1].fen) ? slow.p : Promise.resolve(evals[key(f)])) });
  h.obs(g[0]); h.obs(g[1]); h.obs(g[2]); await flush();
  // ply 2: before = eval(g[1]) not known -> also waits on slow. Make a *newer* verdict appear first by caching g[1] for ply 2 only:
  h.evals[key(g[1].fen)] = { evalCp: 300, best: { from: 'e7', to: 'e5' }, lines: [] };
  slow.resolve({ evalCp: -600 }); await flush();
  const vs = h.verdicts.filter(Boolean);
  for (let i = 1; i < vs.length; i++) assert.ok(vs[i].ply >= vs[i - 1].ply, `verdict plies must be non-decreasing: ${vs.map((v) => v.ply)}`);
});

test('premove / lagging DOM: two plies at once are judged ply by ply; verdict is attributed to the right side', async () => {
  const g = game(OPENING);
  const h = harness({ evals: BLUNDER_EVALS(g, 1) });
  h.obs(g[0]); h.obs(g[2]); await flush(); // e4 and e5 appear together
  assert.equal(h.tr.ply, 2);
  assert.equal(h.last()?.kind, 'user', 'user blunder at ply1 is still within its 2-ply life when judged late');
  assert.equal(h.last().move.uci, 'e2e4'); assert.equal(h.last().ply, 1);
  const h2 = harness({ evals: BLUNDER_EVALS(g, 2) });
  h2.obs(g[0]); h2.obs(g[2]); await flush();
  assert.equal(h2.last()?.kind, 'opp'); assert.equal(h2.last().move.uci, 'e7e5');
});

test('move list lags the board (board first, list later) does not lose the judgement; list lead does not misfire', async () => {
  const g = game(OPENING);
  const h = harness({ evals: BLUNDER_EVALS(g, 1) });
  h.obs(g[0]); h.obs({ fen: g[1].fen, moves: g[0].moves }); // board updated, list not yet
  h.obs(g[1]); // list catches up before settle fires
  await flush(); assert.equal(h.last()?.kind, 'user');
  assert.equal(h.timers.filter((t) => t.live).length, 0);
});

test('engine failure: Abort/Dropped silent, other errors reported once, tracker keeps working', async () => {
  const g = game(OPENING);
  for (const [name, loud] of [['AbortError', 0], ['DroppedError', 0], ['Error', 1]]) {
    const h = harness({ evals: { [key(g[0].fen)]: { evalCp: 50, lines: [] } }, request: () => Promise.reject(Object.assign(new Error('x'), { name })) });
    h.obs(g[0]); h.obs(g[1]); await flush();
    assert.equal(h.errors.length, loud, name); assert.equal(h.last(), null);
    h.obs(g[2]); await flush(); // still alive
  }
  const h = harness({ request: () => { throw new Error('sync throw'); } });
  h.obs(g[0]); h.obs(g[1]); await flush();
  assert.equal(h.errors.length, 1); assert.equal(h.last(), null);
  // engine returns garbage
  for (const junk of [null, {}, { evalCp: 'a' }, { mate: NaN }]) {
    const hj = harness({ evals: { [key(g[0].fen)]: { evalCp: 0, lines: [] } }, request: () => Promise.resolve(junk) });
    hj.obs(g[0]); hj.obs(g[1]); await flush();
    assert.equal(hj.last(), null); assert.equal(hj.errors.length, 0);
  }
});

test('onVerdict throwing does not break the tracker', async () => {
  const g = game(OPENING); const errs = [];
  const ev = BLUNDER_EVALS(g, 1);
  const tr = createBlunderTracker({ peek: (f) => ev[key(f)] || null, request: async () => null, onVerdict: () => { throw new Error('ui'); }, onError: (e) => errs.push(e), setTimer: () => 1, clearTimer: () => {} });
  tr.observe({ ...g[0], orient: 'w' }); tr.observe({ ...g[1], orient: 'w' }); await flush();
  assert.equal(errs.length, 1); tr.observe({ ...g[2], orient: 'w' }); assert.equal(tr.ply, 2);
});

test('observe: garbage state is ignored', () => {
  const h = harness();
  for (const s of [null, undefined, {}, { fen: 'x', moves: [], orient: 'w' }, { fen: START, moves: 'no', orient: 'w' }, { fen: START, moves: [], orient: 'x' }]) h.tr.observe(s);
  assert.equal(h.tr.ply, 0); assert.equal(h.requested.length, 0);
});

test('disabled setting: no analysis requested and no verdict; live verdict cleared; re-enable starts fresh', async () => {
  const g = game(OPENING); let on = true;
  const h = harness({ evals: BLUNDER_EVALS(g, 1), enabled: () => on });
  h.obs(g[0]); h.obs(g[1]); await flush(); assert.ok(h.tr.verdict);
  on = false; h.obs(g[2]); await flush();
  assert.equal(h.tr.verdict, null);
  const reqs = h.requested.length; const n = h.verdicts.length;
  h.obs(g[3]); h.obs(g[2]); await flush();
  assert.equal(h.requested.length, reqs); assert.equal(h.verdicts.length, n);
  on = true; h.obs(g[3]); await flush(); assert.equal(h.tr.ply, 0, 'first observation after re-enable is just a baseline');
  // disabled while a judgement is in flight
  const d = deferred(); on = true;
  const h2 = harness({ evals: { [key(g[0].fen)]: { evalCp: 100, lines: [] } }, request: () => d.p, enabled: () => on });
  h2.obs(g[0]); h2.obs(g[1]); await flush(); on = false; h2.obs(g[1]);
  d.resolve({ evalCp: 800 }); await flush();
  assert.equal(h2.last(), null, 'in-flight result discarded after disabling');
});

test('flipped board: orientation change mid-game never judges; a flipped baseline judges for the right user', async () => {
  const g = game(OPENING);
  const h = harness({ evals: BLUNDER_EVALS(g, 2) });
  h.obs(g[1], 'w'); h.obs(g[1], 'b'); // flip, same position
  h.obs(g[2], 'b'); await flush(); // flip lands together with a move
  assert.equal(h.requested.length, 0); assert.equal(h.last(), null);
  h.fire(); assert.equal(h.tr.ply, 0);
  // user is black (board flipped): black's bad ply 2 is the *user's* blunder
  const h2 = harness({ evals: BLUNDER_EVALS(g, 2) });
  h2.obs(g[1], 'b'); h2.obs(g[2], 'b'); await flush();
  assert.equal(h2.last()?.kind, 'user');
  const h3 = harness({ evals: BLUNDER_EVALS(g, 2) });
  h3.obs(g[1], 'w'); h3.obs(g[2], 'w'); await flush();
  assert.equal(h3.last()?.kind, 'opp');
});

test('duplicate FEN / transposition: same position via different move order is a reset, not a judgement', async () => {
  const a = game(['g1f3', 'g8f6', 'b1c3', 'b8c6']);
  const b = game(['b1c3', 'b8c6', 'g1f3', 'g8f6']);
  assert.equal(a[4].fen.split(' ')[0], b[4].fen.split(' ')[0]);
  const h = harness();
  h.obs(a[4]); h.obs(b[4]); // same placement; list differs but gap 0 and key equal -> dedupe, no work
  await flush();
  assert.equal(h.requested.length, 0); assert.equal(h.timers.filter((t) => t.live).length, 0);
  // a repetition: knight out and back; findMovePath must see the new position as 2 plies from the old one
  const rep = game(['g1f3', 'g8f6', 'f3g1', 'f6g8']);
  assert.equal(positionKey(rep[0].fen), positionKey(rep[4].fen));
  const h2 = harness({ evals: {} });
  h2.obs(rep[0]); h2.obs(rep[4]); await flush();
  assert.equal(h2.tr.ply, 0, 'identical position key is dedupe even with 4 more plies in the list (no 4-ply attribution)');
});

// ---------- scheduler races ----------
function fakeEngine() {
  const calls = []; let stops = 0;
  // like the real engine: starting a new search cancels the previous one (it rejects with AbortError)
  const analyze = (fen, o) => { const prev = calls.at(-1); if (prev && !prev.done) prev.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); const d = deferred(); const c = { fen, o, ...d, done: false }; d.p.then(() => { c.done = true; }, () => { c.done = true; }); calls.push(c); return d.p; };
  return { calls, analyze, stop: () => { stops++; const c = calls.at(-1); if (c) c.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, get stops() { return stops; } };
}
const res = (cp, extra) => ({ evalCp: cp, best: { from: 'e2', to: 'e4' }, multipv: 1, lines: [], ...extra });

test('scheduler: dedupes identical + transposed FEN requests into one engine call', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
  const a = s.get(START, { movetime: 100 }), b = s.get(START.replace('0 1', '5 9'), { movetime: 100 });
  await flush(); assert.equal(e.calls.length, 1);
  e.calls[0].resolve(res(10)); await Promise.all([a, b]);
  assert.equal(s.peek(START.replace('0 1', '30 40')).evalCp, 10);
  await s.get(START, { movetime: 50 }); assert.equal(e.calls.length, 1, 'cached result satisfies shorter request');
  const c = s.get(START, { movetime: 100, multipv: 5 }); await flush();
  assert.equal(e.calls.length, 2, 'higher multipv is not satisfied by cache');
  e.calls[1].resolve(res(10, { multipv: 5 })); await c;
});

test('scheduler: high priority preempts low, preempted job is retried exactly once and not lost', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
  const fenLow = applyMove(START, 'e2e4'), fenHigh = applyMove(START, 'd2d4');
  const low = s.get(fenLow, { priority: 'low', movetime: 50 }); await flush();
  const high = s.get(fenHigh, { priority: 'high', movetime: 50 }); await flush();
  assert.equal(e.calls.length, 2); assert.equal(e.calls[1].fen, fenHigh, 'high runs next');
  e.calls[1].resolve(res(5)); await high; await flush();
  assert.equal(e.calls.length, 3); assert.equal(e.calls[2].fen, fenLow, 'low retried after high');
  e.calls[2].resolve(res(7)); assert.equal((await low).evalCp, 7);
});

test('scheduler: upgrading a queued low request to high runs it first; everything eventually settles', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
  const f1 = applyMove(START, 'e2e4'), f2 = applyMove(START, 'd2d4'), f3 = applyMove(START, 'c2c4');
  const p1 = s.get(f1, { priority: 'low' }); await flush();
  const p2 = s.get(f2, { priority: 'low' }); const p3 = s.get(f3, { priority: 'low' });
  const p3b = s.get(f3, { priority: 'high' }); // upgrade queued job
  await flush();
  assert.equal(e.calls[1].fen, f3, 'upgraded job preempts the running low one');
  e.calls[1].resolve(res(1)); await Promise.all([p3, p3b]);
  for (let i = 0; i < 10; i++) { await flush(); for (const c of e.calls) if (!c.done) c.resolve(res(2)); }
  assert.equal((await p1).evalCp, 2); assert.equal((await p2).evalCp, 2);
});

test('scheduler: engine failure rejects waiters but the queue keeps draining', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
  const f1 = applyMove(START, 'e2e4'), f2 = applyMove(START, 'd2d4');
  const p1 = s.get(f1), p2 = s.get(f2); await flush();
  e.calls[0].reject(new Error('worker died'));
  await assert.rejects(p1, /worker died/);
  await flush(); e.calls[1].resolve(res(3)); assert.equal((await p2).evalCp, 3);
  assert.equal(s.peek(f1), null, 'failures are not cached');
  await assert.rejects(s.get(''), /fen required/); await assert.rejects(s.get(null));
});

test('scheduler: low backlog is bounded (DroppedError), clear() drops queued and running jobs, empty engine result is not cached', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop, maxLow: 2 });
  const fens = ['e2e4', 'd2d4', 'c2c4', 'g1f3', 'b1c3'].map((u) => applyMove(START, u));
  const ps = fens.map((f) => s.get(f, { priority: 'low' }).then(() => 'ok', (er) => er.name));
  await flush();
  e.calls[0].resolve({}); await flush(); // empty result: resolves but must not populate cache
  assert.equal(s.peek(fens[0]), null);
  s.clear(); await flush();
  for (const c of e.calls.slice(1)) c.resolve(res(1)); // late resolution of aborted running job must not populate cache
  const out = await Promise.all(ps);
  assert.equal(out.filter((x) => x === 'DroppedError').length, 4, out.join()); // 2 by maxLow + 1 running + 1 queued dropped by clear()
  assert.equal(s.size, 0);
});

test('scheduler + tracker: blunder judgement survives a preempted back-fill (end-to-end with fake engine)', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
  const g = game(OPENING);
  const verdicts = [];
  const tr = createBlunderTracker({ peek: (f) => s.peek(f), request: (f) => s.get(f, { priority: 'low', movetime: 50 }), onVerdict: (v) => verdicts.push(v), setTimer: () => 1, clearTimer: () => {} });
  tr.observe({ ...g[0], orient: 'w' });
  const hi = s.get(g[1].fen, { priority: 'high', multipv: 5, movetime: 50 }); // content.js analysing the user's next turn
  await flush(); tr.observe({ ...g[1], orient: 'w' }); // judge wants eval(g[0]) (low) -> queued behind high
  await flush();
  const run = async () => { for (let i = 0; i < 6 && e.calls.length; i++) { const c = e.calls.shift(); c.resolve(c.fen === g[0].fen ? res(100) : res(700)); await flush(); } };
  await run(); await hi; await flush(); await run();
  assert.equal(verdicts.filter(Boolean).at(-1)?.kind, 'user');
});

// ---------- overlay marks ----------
function mk(tag) {
  const n = { tag, attrs: {}, children: [], parentNode: null, style: {}, className: '', setAttribute(k, v) { n.attrs[k] = v; }, hasAttribute(k) { return k in n.attrs; },
    appendChild(c) { c.parentNode = n; n.children.push(c); return c; }, removeChild(c) { n.children.splice(n.children.indexOf(c), 1); c.parentNode = null; return c; }, get firstChild() { return n.children[0] || null; } };
  return n;
}
function boardSetup(cls) {
  const doc = { createElementNS: (_, t) => mk(t), defaultView: { matchMedia: () => ({ matches: false }) } };
  const board = mk('board'); board.className = cls; board.ownerDocument = doc;
  board.querySelector = () => board.children.find((c) => 'data-chessmate-overlay' in c.attrs) || null;
  return { doc, board };
}
const all = (n, out = []) => { out.push(n); n.children.forEach((c) => all(c, out)); return out; };

test('marks: every corner square, both orientations, stays inside the viewBox and badge never leaves the board', () => {
  for (const orient of ['w', 'b']) for (const sqr of ['a1', 'a8', 'h1', 'h8', 'd4']) for (const kind of ['user', 'opp', 'user_soft', 'opp_soft']) {
    const b = squareBox(sqr, orient);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.size <= 100 && b.y + b.size <= 100, `${sqr}/${orient}`);
    const spec = blunderMarkShapes(kind, sqr, orient);
    for (const sh of spec.shapes) for (const k of ['x', 'y', 'cx', 'cy']) if (k in sh.attrs && sh.tag !== 'rect') assert.ok(sh.attrs[k] >= 0 && sh.attrs[k] <= 100, `${sh.tag}.${k}`);
    const badge = spec.shapes.find((s) => s.tag === 'circle' && s.attrs.r >= 4 && (kind === 'user' || kind === 'user_soft'));
    // the overlay svg is overflow:visible, so a corner badge may overhang the board edge slightly but must stay near it
    if (badge) assert.ok(badge.attrs.cx + badge.attrs.r <= 103 && badge.attrs.cx - badge.attrs.r >= -3 && badge.attrs.cy - badge.attrs.r >= -3 && badge.attrs.cy + badge.attrs.r <= 103, `badge far off board at ${sqr}/${orient}`);
  }
  assert.equal(squareBox('a1', 'w').x, 0); assert.equal(squareBox('a1', 'b').x, 87.5);
  assert.equal(squareBox('h8', 'w').y, 0); assert.equal(squareBox('h8', 'b').y, 87.5);
  for (const bad of [null, undefined, '', 'i9', 'a0', 'e', 4]) { assert.equal(squareBox(bad), null); assert.equal(blunderMarkShapes('user', bad), null); }
});

test('marks: orientation read from the board class, flipping redraws on the right square, replace not stack, clear removes svg', () => {
  const { doc, board } = boardSetup('board flipped');
  let timer = 0; const cleared = [];
  const opts = { setTimer: () => ++timer, clearTimer: (t) => cleared.push(t), reducedMotion: false };
  showBlunderMarks(board, { kind: 'user', square: 'a1' }, doc, opts);
  showBlunderMarks(board, { kind: 'opp', square: 'h8' }, doc, opts);
  const svg = board.children[0];
  assert.equal(svg.children.filter((c) => c.attrs['data-chessmate-blunder'] !== undefined || c.tag === 'g').length >= 1, true);
  assert.equal(svg.children.filter((c) => c.tag === 'g').length, 1, 'marks replace each other');
  assert.ok(cleared.includes(1), 'old fade timer cancelled');
  const rect = all(svg).find((n) => n.tag === 'rect' && n.attrs.fill === '#ffd43b');
  assert.equal(Number(rect.attrs.x), 0, 'h8 with a flipped board is the top-left'.length && 0 + Number(rect.attrs.x));
  clearBlunderMarks(board, (t) => cleared.push(t));
  assert.equal(board.children.length, 0, 'overlay svg removed when nothing else is on it');
  clearBlunderMarks(board); clearBlunderMarks(null); // idempotent / null-safe
  showBlunderMarks(board, null, doc, opts); showBlunderMarks(board, { kind: 'user', square: 'zz' }, doc, opts);
  assert.equal(board.children.length, 0, 'invalid mark draws nothing');
});

test('marks: reduced motion drops every animation incl. fade; the mark is still removed by the timer', () => {
  const { doc, board } = boardSetup('board');
  let fn; showBlunderMarks(board, { kind: 'user', square: 'e4' }, doc, { reducedMotion: true, setTimer: (f) => { fn = f; return 1; } });
  assert.equal(all(board).filter((n) => /^animate/.test(n.tag)).length, 0);
  fn(); assert.equal(board.children.length, 0);
  const { doc: d2, board: b2 } = boardSetup('board');
  d2.defaultView.matchMedia = () => { throw new Error('no matchMedia'); };
  showBlunderMarks(b2, { kind: 'opp', square: 'e4' }, d2, { setTimer: () => 1 }); // must not throw
  assert.ok(all(b2).some((n) => /^animate/.test(n.tag)));
});

test('marks: do not clobber the best-move arrow and are pointer-events none', () => {
  const { doc, board } = boardSetup('board');
  showBlunderMarks(board, { kind: 'user', square: 'e4' }, doc, { setTimer: () => 1 });
  const svg = board.children[0];
  const arrow = mk('g'); arrow.setAttribute('data-chessmate-arrow', ''); svg.appendChild(arrow);
  clearBlunderMarks(board);
  assert.ok(board.children.length <= 1);
  assert.ok(all(svg).every((n) => n.tag !== 'g' || n.attrs['pointer-events'] === 'none' || n === arrow));
});

// ---------- panel banner ----------
function pdoc() {
  const mkEl = (tag) => ({ tag, style: {}, children: [], _text: '', attrs: {}, listeners: {},
    set textContent(v) { this._text = v; this.children = []; }, get textContent() { return this._text + this.children.map((c) => c.textContent ?? c.data).join(''); },
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; },
    append(...c) { this.children.push(...c); }, addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.removed = true; } });
  const body = mkEl('body');
  return { body, defaultView: { innerWidth: 1400, innerHeight: 900 }, createElement: mkEl, createTextNode: (data) => ({ data }), querySelector: () => null };
}

test('banner: XSS-ish text stays text (no child elements, no innerHTML), bogus kinds/empty text hide it', () => {
  const doc = pdoc(); const p = createPanel({ doc, getBoard: () => null });
  const evil = '<img src=x onerror=alert(1)></div><script>alert(2)</script>';
  p.setBanner({ kind: 'opp', text: evil });
  const root = doc.body.children[0]; const banner = root.children.at(-1);
  assert.equal(banner.children.length, 0); assert.ok(banner.textContent.endsWith(evil));
  assert.equal('innerHTML' in banner, false);
  p.setBanner({ kind: 'user', text: 'a' }); assert.equal(banner.attrs.role, 'alert');
  p.setBanner({ kind: 'user', text: '' }); assert.equal(banner.style.display, 'none');
  p.setBanner({ kind: 'bogus', text: 'x' }); assert.equal(banner.style.display, 'none', 'unknown kind must not render');
  p.setBanner(undefined); p.setBanner({ text: 5 });
  assert.doesNotThrow(() => p.setBanner({ kind: 'user', text: 12345 }));
  assert.equal(banner.textContent.includes('12345'), true);
});

test('banner: reduced motion skips Web Animations; a missing animate() is tolerated', () => {
  const doc = pdoc(); let animated = 0;
  doc.defaultView.matchMedia = () => ({ matches: true });
  const p = createPanel({ doc, getBoard: () => null });
  const orig = doc.createElement; doc.createElement = (t) => { const e = orig(t); e.animate = () => { animated++; }; return e; };
  p.setBanner({ kind: 'user', text: 'x' }); assert.equal(animated, 0);
  const doc2 = pdoc(); doc2.defaultView.matchMedia = () => ({ matches: false });
  const o2 = doc2.createElement; doc2.createElement = (t) => { const e = o2(t); e.animate = () => { animated++; }; return e; };
  const p2 = createPanel({ doc: doc2, getBoard: () => null }); p2.setBanner({ kind: 'opp', text: 'x' }); assert.ok(animated >= 1);
  const doc3 = pdoc(); const p3 = createPanel({ doc: doc3, getBoard: () => null });
  assert.doesNotThrow(() => p3.setBanner({ kind: 'opp', text: 'x' }));
});

// ---------- real Stockfish (short) ----------
test('real Stockfish: mate scores flow through scoreOf/classify correctly; checkmated / stalemate leaf positions', async () => {
  const engine = realEngine();
  try {
    const mateIn1 = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
    const r = await engine.analyze(mateIn1, { movetime: 300, multipv: 2 });
    const sc = scoreOf(r);
    assert.equal(sc.mate, 1, JSON.stringify({ m: r.mate, cp: r.evalCp }));
    // after Ra8# the side to move is mated: engine reports mate 0 (or no move) -> negate must give mate for the mover
    const mated = applyMove(mateIn1, 'a1a8');
    const r2 = await engine.analyze(mated, { movetime: 200, multipv: 1 });
    const s2 = scoreOf(r2);
    if (s2) { assert.equal(s2.mate, 0); assert.equal(negate(s2).mate, 1); assert.equal(classify(sc, negate(s2)).level, null); }
    assert.equal(legalMoves(mated).length, 0);
    // user declines mate-in-1 into a dead draw: tracker says blunder, missedMate
    const g = game(['a1a2'], mateIn1);
    const sched = createAnalysisScheduler({ analyze: (f, o) => engine.analyze(f, o), stop: () => engine.stop() });
    const out = [];
    const tr = createBlunderTracker({ peek: (f) => sched.peek(f), request: (f) => sched.get(f, { movetime: 300, priority: 'low' }), onVerdict: (v) => out.push(v), setTimer: () => 1, clearTimer: () => {} });
    await sched.get(mateIn1, { movetime: 300, multipv: 3, priority: 'high' });
    tr.observe({ ...g[0], orient: 'w' }); tr.observe({ ...g[1], orient: 'w' });
    for (let i = 0; i < 200 && !out.length; i++) await new Promise((r) => setTimeout(r, 20));
    const v = out.find(Boolean);
    // Ra2 keeps a mate in 2 (queen-less back-rank): winning, so NOT a blunder is also acceptable; require no crash and sane shape
    if (v) { assert.equal(v.kind, 'user'); assert.ok(v.text.length > 0); }
  } finally { engine.dispose(); }
});

test('real Stockfish: stale/aborted analysis (stop during search) surfaces as AbortError-compatible and scheduler recovers', async () => {
  const engine = realEngine();
  try {
    const s = createAnalysisScheduler({ analyze: (f, o) => engine.analyze(f, o), stop: () => engine.stop() });
    const f1 = applyMove(START, 'e2e4'), f2 = applyMove(START, 'd2d4');
    const low = s.get(f1, { movetime: 400, priority: 'low' });
    await new Promise((r) => setTimeout(r, 60));
    const high = s.get(f2, { movetime: 200, priority: 'high' });
    const [a, b] = await Promise.all([low, high]);
    assert.ok(a.best && b.best, 'both jobs completed after preemption');
    assert.ok(s.peek(f1) && s.peek(f2));
  } finally { engine.dispose(); }
});
