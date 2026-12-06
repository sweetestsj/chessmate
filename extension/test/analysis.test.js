import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysisScheduler } from '../src/analysis.js';

const FEN_A = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FEN_B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
const FEN_C = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2';

function fakeEngine() {
  const calls = []; let pendingAbort = null;
  const analyze = (fen, o) => new Promise((resolve, reject) => {
    const c = { fen, o, resolve: () => resolve({ evalCp: 10, best: { from: 'e2', to: 'e4' }, fen, o }), reject };
    calls.push(c); pendingAbort = c;
  });
  const stop = () => { const c = calls.find((x) => !x.done); if (c) { c.done = true; c.reject(Object.assign(new Error('x'), { name: 'AbortError' })); } };
  const finish = (i) => { calls[i].done = true; calls[i].resolve(); };
  return { analyze, stop, calls, finish, get last() { return pendingAbort; } };
}
const tick = () => new Promise((r) => setImmediate(r));

test('cache: same position (ignoring clocks) is not re-analysed; weaker request is satisfied by stronger result', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze });
  const p = s.get(FEN_A, { movetime: 1000, multipv: 5, priority: 'high' });
  await tick(); e.finish(0); await p;
  const r = await s.get(FEN_A.replace(' 0 1', ' 7 9'), { movetime: 700, multipv: 1 });
  assert.equal(e.calls.length, 1); assert.equal(r.evalCp, 10);
  assert.ok(s.peek(FEN_A));
  // a stronger request than cached triggers a new analysis
  const q = s.get(FEN_A, { movetime: 1000, multipv: 5 + 1 }); await tick();
  assert.equal(e.calls.length, 2); e.finish(1); await q;
});

test('dedupes in-flight requests for the same position', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze });
  const a = s.get(FEN_A, { priority: 'high', multipv: 5, movetime: 1000 });
  const b = s.get(FEN_A, { priority: 'low', multipv: 1, movetime: 700 });
  await tick(); assert.equal(e.calls.length, 1); e.finish(0);
  await Promise.all([a, b]);
});

test('high priority preempts a running low job; the low job is re-queued and still completes', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze });
  const low = s.get(FEN_B, { priority: 'low', multipv: 1, movetime: 700 });
  await tick(); assert.equal(e.calls[0].fen, FEN_B);
  const high = s.get(FEN_C, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick(); await tick();
  assert.equal(e.calls[1].fen, FEN_C, 'high job runs next');
  e.finish(1); await high;
  await tick(); await tick();
  assert.equal(e.calls[2].fen, FEN_B, 'preempted job retried');
  e.finish(2); assert.equal((await low).evalCp, 10);
});

test('low backlog is bounded (oldest dropped); engine failure rejects and does not wedge the queue', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, maxLow: 2 });
  const fens = ['4k3/8/8/8/8/8/8/4K3 w - - 0 1', '4k3/8/8/8/8/8/8/3K4 w - - 0 1', '4k3/8/8/8/8/8/8/2K5 w - - 0 1', '4k3/8/8/8/8/8/8/1K6 w - - 0 1', '4k3/8/8/8/8/8/8/K7 w - - 0 1'];
  const ps = fens.map((f) => s.get(f, { priority: 'low' }).then(() => 'ok', (x) => x.name));
  await tick();
  e.calls[0].reject(new Error('engine crashed'));
  await tick(); await tick();
  const res = await Promise.race([ps[0], Promise.resolve('pending')]);
  assert.equal(res, 'Error');
  assert.ok((await Promise.all(ps.slice(1, 3))).includes('DroppedError'));
  assert.ok(e.calls.length >= 2, 'queue keeps moving after a failure');
});

test('LRU cache size bounded; clear() drops state; bad input rejects', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: (f, o) => Promise.resolve({ evalCp: 1, best: { from: 'a1', to: 'a2' } }), cacheSize: 2 });
  for (const f of ['8/8/8/8/8/8/8/4K2k w - - 0 1', '8/8/8/8/8/8/8/3K3k w - - 0 1', '8/8/8/8/8/8/8/2K4k w - - 0 1']) await s.get(f);
  assert.equal(s.size, 2);
  assert.equal(s.peek('8/8/8/8/8/8/8/4K2k w - - 0 1'), null);
  s.clear(); assert.equal(s.size, 0);
  await assert.rejects(s.get(''), /fen required/);
  assert.throws(() => createAnalysisScheduler({}), /analyze required/);
});

test('stale high job (takeback / quick move) is preempted by a newer high job and still cached afterwards', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze });
  const stale = s.get(FEN_B, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick();
  const fresh = s.get(FEN_C, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick(); await tick();
  assert.equal(e.calls[1].fen, FEN_C, 'newer high job starts immediately');
  e.finish(1); await fresh;
  await tick(); await tick();
  assert.equal(e.calls[2].fen, FEN_B, 'stale job re-run afterwards, its waiters still get a result');
  e.finish(2); assert.equal((await stale).evalCp, 10);
});

test('no stop() race: preemption never cancels the job that replaced the preempted one', async () => {
  // engine that, like the real one, cancels the previous analyze() when a new one starts
  const rejects = []; const started = [];
  const analyze = (fen) => new Promise((resolve, reject) => { rejects.forEach((r) => r(Object.assign(new Error('c'), { name: 'AbortError' }))); rejects.length = 0; rejects.push(reject); started.push({ fen, resolve: () => resolve({ evalCp: 1, best: { from: 'a1', to: 'a2' } }) }); });
  const s = createAnalysisScheduler({ analyze });
  const low = s.get(FEN_B, { priority: 'low' });
  await tick();
  const high = s.get(FEN_C, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick(); await tick();
  started.find((x) => x.fen === FEN_C).resolve();
  assert.equal((await high).evalCp, 1); // not AbortError
  await tick(); await tick();
  started.filter((x) => x.fen === FEN_B).at(-1).resolve();
  assert.equal((await low).evalCp, 1);
});

test('high priority preempts same-FEN low job when stronger opts needed, then resolves low from cache with zero re-run', async () => {
  const calls = [];
  const analyze = (fen, o) => new Promise((resolve, reject) => {
    const prev = calls.at(-1);
    if (prev && !prev.done) { prev.done = true; prev.reject(Object.assign(new Error('c'), { name: 'AbortError' })); }
    const c = { fen, o, done: false, resolve: () => { c.done = true; resolve({ evalCp: 42, best: { from: 'e2', to: 'e4' }, lines: [] }); }, reject };
    calls.push(c);
  });
  const s = createAnalysisScheduler({ analyze });
  const low = s.get(FEN_B, { priority: 'low', multipv: 1, movetime: 700 });
  await tick();
  assert.equal(calls.length, 1);
  const high = s.get(FEN_B, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick(); await tick();
  assert.equal(calls.length, 2, 'high preempted running same-FEN low job');
  assert.equal(calls[1].o.multipv, 5);
  calls[1].resolve();
  assert.equal((await high).evalCp, 42);
  await tick(); await tick();
  assert.equal(calls.length, 2, 're-queued low job satisfied from cache without re-running engine');
  assert.equal((await low).evalCp, 42);
});

test('scoreless engine result ({ best, evalCp: null, mate: null }) is not cached', async () => {
  let n = 0;
  const s = createAnalysisScheduler({
    analyze: async () => (n++ === 0 ? { best: { from: 'e2', to: 'e4' }, evalCp: null, mate: null } : { best: { from: 'e2', to: 'e4' }, evalCp: 25, mate: null }),
  });
  const first = await s.get(FEN_A, { priority: 'low' });
  assert.equal(first.evalCp, null);
  assert.equal(s.peek(FEN_A), null, 'scoreless result must not populate cache');
  const second = await s.get(FEN_A, { priority: 'low' });
  assert.equal(second.evalCp, 25);
  assert.equal(s.peek(FEN_A).evalCp, 25);
});

test('lookup(fen, minMultipv): multipv=5 hits 5, misses 10 and upgrades cleanly, then hits subsequent 10 even with <10 legal moves', async () => {
  // Position with 8 legal moves (g6 King moves x6 + h2 pawn x2) — >5 and <10
  const FEN_8_LEGAL = '7k/8/6K1/8/8/8/7P/8 w - - 0 1';
  // Position with 3 legal moves (h6 King: Kg6, Kg5, Kh5) — <=5 so multipv=5 already exhausts legal moves
  const FEN_3_LEGAL = '6k1/8/7K/8/8/8/8/8 w - - 0 1';
  const line = (u, i) => ({ best: { from: u.slice(0, 2), to: u.slice(2, 4), promotion: null }, evalCp: 20 - i, mate: null, pv: [u], multipv: i });
  const calls = [];
  const s = createAnalysisScheduler({
    analyze: async (fen, opts) => {
      calls.push({ fen, multipv: opts.multipv, movetime: opts.movetime });
      if (fen.startsWith('6k1/')) {
        const lines = ['h6g6', 'h6g5', 'h6h5'].slice(0, opts.multipv).map((u, idx) => line(u, idx + 1));
        return { best: lines[0].best, evalCp: 0, mate: null, pv: lines[0].pv, lines };
      }
      const pool = ['h2h3', 'h2h4', 'g6f6', 'g6f5', 'g6g5', 'g6h5', 'g6h6', 'g6f7'];
      const lines = pool.slice(0, opts.multipv).map((u, idx) => line(u, idx + 1));
      return { best: lines[0].best, evalCp: 20, mate: null, pv: lines[0].pv, lines };
    },
  });

  // 1. 8-legal-move position: multipv=5 returns 5 lines; hits lookup(5), misses lookup(10)
  const res5 = await s.get(FEN_8_LEGAL, { movetime: 1000, multipv: 5, priority: 'high' });
  assert.equal(res5.lines.length, 5);
  assert.equal(calls.length, 1);
  assert.ok(s.lookup(FEN_8_LEGAL, 5), 'multipv=5 cache entry satisfies minMultipv=5');
  assert.equal(s.lookup(FEN_8_LEGAL, 10), null, 'multipv=5 must NOT satisfy minMultipv=10 when >5 legal moves exist');

  // 2. Same-FEN request with multipv=10 runs fresh Stockfish search and upgrades cache entry
  const res10 = await s.get(FEN_8_LEGAL, { movetime: 1000, multipv: 10, priority: 'high' });
  assert.equal(res10.lines.length, 8, 'all 8 legal moves returned');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].multipv, 10);
  assert.ok(s.lookup(FEN_8_LEGAL, 10), 'requestedMultipv=10 satisfies subsequent minMultipv=10 even with 8 lines');
  assert.equal(s.lookup(FEN_8_LEGAL, 10).res.lines.length, 8);

  // 3. Subsequent multipv=10 and multipv=5 hits cache with ZERO extra engine calls
  const hit10 = await s.get(FEN_8_LEGAL, { movetime: 1000, multipv: 10, priority: 'high' });
  const hit5 = await s.get(FEN_8_LEGAL, { movetime: 1000, multipv: 5, priority: 'high' });
  assert.equal(hit10.lines.length, 8);
  assert.equal(hit5.lines.length, 8);
  assert.equal(calls.length, 2, 'upgraded cache satisfies both multipv=10 and multipv=5 with 0 extra engine calls');

  // 4. Exhausted <5 legal-move position already satisfies multipv=10 on the first multipv=5 search
  const res3 = await s.get(FEN_3_LEGAL, { movetime: 1000, multipv: 5, priority: 'high' });
  assert.equal(res3.lines.length, 3);
  assert.equal(calls.length, 3);
  assert.ok(s.lookup(FEN_3_LEGAL, 10), 'position with all 3 legal moves exhausted satisfies minMultipv=10 without re-search');
  await s.get(FEN_3_LEGAL, { movetime: 1000, multipv: 10, priority: 'high' });
  assert.equal(calls.length, 3, '0 extra calls when legal moves were already exhausted');
});

test('high priority same-FEN multipv=10 cleanly preempts running multipv=5 and upgrades queued jobs without dropping', async () => {
  const calls = [];
  const analyze = (fen, o) => new Promise((resolve, reject) => {
    const prev = calls.at(-1);
    if (prev && !prev.done) { prev.done = true; prev.reject(Object.assign(new Error('c'), { name: 'AbortError' })); }
    const lines = Array.from({ length: o.multipv }, (_, i) => ({
      best: { from: 'e2', to: 'e4', promotion: null }, evalCp: 30 - i, mate: null, pv: ['e2e4'], multipv: i + 1,
    }));
    const c = { fen, o, done: false, resolve: () => { c.done = true; resolve({ evalCp: 30, best: lines[0].best, pv: ['e2e4'], lines }); }, reject };
    calls.push(c);
  });
  const s = createAnalysisScheduler({ analyze });

  // Running high multipv=5 job gets preempted when a same-FEN high multipv=10 arrives
  const p5 = s.get(FEN_A, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].o.multipv, 5);
  const p10 = s.get(FEN_A, { priority: 'high', multipv: 10, movetime: 1000 });
  await tick(); await tick();
  assert.equal(calls.length, 2, 'high multipv=10 preempted running same-FEN high multipv=5');
  assert.equal(calls[1].o.multipv, 10);
  calls[1].resolve();
  const r10 = await p10;
  await tick(); await tick();
  const r5 = await p5;
  assert.equal(r10.lines.length, 10);
  assert.equal(r5.lines.length, 10, 're-queued p5 waiter resolved cleanly from upgraded cache');
  assert.equal(calls.length, 2, 'no duplicate run after upgrade');

  // Queued behind another FEN: multipv=5 and multipv=10 both queued on FEN_C -> multipv=10 runs first, 1 total run
  const blocker = s.get(FEN_B, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick();
  const q5 = s.get(FEN_C, { priority: 'low', multipv: 5, movetime: 1000 });
  const q10 = s.get(FEN_C, { priority: 'low', multipv: 10, movetime: 1000 });
  calls[2].resolve();
  await blocker;
  await tick(); await tick();
  assert.equal(calls.length, 4, 'stronger queued multipv=10 picked before multipv=5');
  assert.equal(calls[3].o.multipv, 10);
  calls[3].resolve();
  const [rq5, rq10] = await Promise.all([q5, q10]);
  await tick();
  assert.equal(calls.length, 4, 'queued multipv=5 resolved from upgraded multipv=10 cache with 0 extra engine runs');
  assert.equal(rq5.lines.length, 10);
  assert.equal(rq10.lines.length, 10);
});

test('remember() never downgrades wider multipv=10 cache when narrower multipv=1 with longer movetime resolves', async () => {
  const calls = [];
  const s = createAnalysisScheduler({
    analyze: async (fen, opts) => {
      calls.push({ fen, multipv: opts.multipv, movetime: opts.movetime });
      const lines = Array.from({ length: opts.multipv }, (_, i) => ({
        best: { from: 'e2', to: 'e4', promotion: null }, evalCp: 25 - i, mate: null, pv: ['e2e4'], multipv: i + 1,
      }));
      return { best: lines[0].best, evalCp: 25, mate: null, pv: ['e2e4'], lines };
    },
  });

  await s.get(FEN_A, { movetime: 1000, multipv: 10, priority: 'high' });
  assert.equal(s.lookup(FEN_A, 10).res.lines.length, 10);

  const slow1 = await s.get(FEN_A, { movetime: 1500, multipv: 1, priority: 'low' });
  assert.equal(slow1.lines.length, 1);
  assert.equal(calls.length, 2);

  // Cache MUST preserve the 10-line entry so lookup(10) and lookup(5) still hit with 0 downgrades
  const cached10 = s.lookup(FEN_A, 10);
  assert.ok(cached10, 'lookup(fen, 10) must stay cached after multipv: 1 movetime: 1500');
  assert.equal(cached10.res.lines.length, 10);
  assert.equal(cached10.requestedMultipv, 10);
  assert.equal(s.lookup(FEN_A, 5).res.lines.length, 10);
});

test('hasExhaustedLegalMoves counts unique UCI moves rather than raw lines.length (handles mid-iteration duplicates)', async () => {
  // 3 legal moves: h6g6, h6g5, h6h5
  const FEN_3_LEGAL = '6k1/8/7K/8/8/8/8/8 w - - 0 1';
  const mv = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: null });
  let step = 0;
  const s = createAnalysisScheduler({
    analyze: async () => {
      step++;
      if (step === 1) {
        // Simulates 3 lines containing only 2 unique UCIs (duplicate slot from mid-iteration cutoff)
        return {
          best: mv('h6g6'), evalCp: 0, mate: null, pv: ['h6g6'],
          lines: [
            { best: mv('h6g6'), evalCp: 0, mate: null, pv: ['h6g6'], multipv: 1 },
            { best: mv('h6g5'), evalCp: 0, mate: null, pv: ['h6g5'], multipv: 2 },
            { best: mv('h6g6'), evalCp: 0, mate: null, pv: ['h6g6'], multipv: 3 },
          ],
        };
      }
      return {
        best: mv('h6g6'), evalCp: 0, mate: null, pv: ['h6g6'],
        lines: [
          { best: mv('h6g6'), evalCp: 0, mate: null, pv: ['h6g6'], multipv: 1 },
          { best: mv('h6g5'), evalCp: 0, mate: null, pv: ['h6g5'], multipv: 2 },
          { best: mv('h6h5'), evalCp: 0, mate: null, pv: ['h6h5'], multipv: 3 },
        ],
      };
    },
  });

  await s.get(FEN_3_LEGAL, { movetime: 1000, multipv: 5, priority: 'high' });
  assert.equal(s.lookup(FEN_3_LEGAL, 10), null, 'duplicate UCIs must NOT mark position as legally exhausted');

  await s.get(FEN_3_LEGAL, { movetime: 1000, multipv: 10, priority: 'high' });
  assert.ok(s.lookup(FEN_3_LEGAL, 10));
});

test('preempted originally-high jobs are never evicted by low-priority maxLow backlog cap', async () => {
  const FEN_D = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  const active = [];
  const analyze = (fen, o) => new Promise((resolve, reject) => {
    const prev = active.at(-1);
    if (prev && !prev.done) { prev.done = true; prev.reject(Object.assign(new Error('c'), { name: 'AbortError' })); }
    const c = { fen, o, done: false, resolve: () => { c.done = true; resolve({ evalCp: 15, best: { from: 'e2', to: 'e4' }, lines: [] }); }, reject };
    active.push(c);
  });
  const s = createAnalysisScheduler({ analyze, maxLow: 2 });

  const p5 = s.get(FEN_A, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick();
  const p10 = s.get(FEN_A, { priority: 'high', multipv: 10, movetime: 1000 });
  await tick();
  const pB = s.get(FEN_B, { priority: 'high', multipv: 5, movetime: 1000 });
  await tick();

  // Flood with > maxLow low-priority jobs while p5 and p10 are re-queued
  const lowC = s.get(FEN_C, { priority: 'low', multipv: 1, movetime: 700 });
  const lowD = s.get(FEN_D, { priority: 'low', multipv: 1, movetime: 700 });
  const lowA = s.get('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', { priority: 'low', multipv: 1, movetime: 700 });
  lowC.catch(() => {});

  // Resolve active jobs in sequence until queue drains
  for (let guard = 0; guard < 12 && active.some((c) => !c.done); guard++) {
    const cur = active.find((c) => !c.done);
    cur.resolve();
    await tick(); await tick();
  }

  assert.equal((await p5).evalCp, 15, 'preempted high multipv=5 must not be dropped by low backlog');
  assert.equal((await p10).evalCp, 15, 'preempted high multipv=10 must not be dropped by low backlog');
  assert.equal((await pB).evalCp, 15);
  await Promise.allSettled([lowC, lowD, lowA]);
});

test('dropOnPreempt rejects speculative low jobs when preempted by high without re-queueing or caching stale results', async () => {
  const FEN_D = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  const started = [];
  const active = [];
  const analyze = (fen, o) => new Promise((resolve, reject) => {
    started.push({ fen, ...o });
    const c = { fen, o, done: false, resolve: (val) => { c.done = true; resolve(val); }, reject };
    active.push(c);
  });
  const s = createAnalysisScheduler({ analyze });

  const ponderP = s.get(FEN_A, { priority: 'low', multipv: 5, movetime: 800, tag: 'ponder', dropOnPreempt: true });
  await tick();
  assert.equal(started.length, 1);

  // High-priority real turn arrives and preempts the ponder job
  const highP = s.get(FEN_D, { priority: 'high', multipv: 5, movetime: 1000 });
  await assert.rejects(ponderP, (e) => e.name === 'DroppedError');

  await tick();
  assert.equal(started.length, 2);
  assert.equal(started[1].fen, FEN_D);

  // Even if underlying analyze Promise #0 late-resolves, it must not poison cache for FEN_A
  active[0].resolve({ evalCp: 999, best: { from: 'a2', to: 'a3' }, lines: [{ best: { from: 'a2', to: 'a3' }, evalCp: 999, pv: ['a2a3'], multipv: 1 }] });
  active[1].resolve({ evalCp: -20, best: { from: 'b8', to: 'c6' }, lines: [{ best: { from: 'b8', to: 'c6' }, evalCp: -20, pv: ['b8c6'], multipv: 1 }] });
  const highRes = await highP;
  assert.equal(highRes.evalCp, -20);
  await tick(); await tick();
  // Speculative ponder job must NOT have been re-queued or cached
  assert.equal(started.length, 2);
  assert.equal(s.lookup(FEN_A, 1), null);
});

test('cancelTag drops matching running & queued waiters cleanly while keeping non-matching waiters on shared jobs', async () => {
  const active = [];
  const analyze = (fen, o) => new Promise((resolve, reject) => {
    const c = { fen, o, done: false, resolve: (v) => { c.done = true; resolve(v); }, reject };
    active.push(c);
  });
  const s = createAnalysisScheduler({ analyze });

  // Shared running job with both 'ponder' and non-ponder ('tracker') waiters
  const pPonder = s.get(FEN_A, { priority: 'low', multipv: 5, movetime: 800, tag: 'ponder', dropOnPreempt: true });
  const pTracker = s.get(FEN_A, { priority: 'low', multipv: 1, movetime: 700, tag: 'tracker' });
  // Queued job owned solely by 'ponder'
  const pQueuedPonder = s.get(FEN_B, { priority: 'low', multipv: 5, movetime: 800, tag: 'ponder', dropOnPreempt: true });
  await tick();

  s.cancelTag('ponder');
  await assert.rejects(pPonder, (e) => e.name === 'DroppedError');
  await assert.rejects(pQueuedPonder, (e) => e.name === 'DroppedError');

  // Non-ponder waiter on FEN_A stays alive and resolves cleanly
  active[0].resolve({ evalCp: 33, best: { from: 'e2', to: 'e4' }, lines: [] });
  assert.equal((await pTracker).evalCp, 33);
  await tick();
  assert.equal(active.length, 1, 'queued pure-ponder job FEN_B must never start after cancelTag');

  // Now test pure running 'ponder' job cancelled via cancelTag
  const pSolo = s.get(FEN_C, { priority: 'low', multipv: 5, movetime: 800, tag: 'ponder', dropOnPreempt: true });
  await tick();
  assert.equal(active.length, 2);
  s.cancelTag('ponder');
  await assert.rejects(pSolo, (e) => e.name === 'DroppedError');
  // Late resolve of cancelled running job must NOT populate cache
  active[1].resolve({ evalCp: 77, best: { from: 'd2', to: 'd4' }, lines: [] });
  await tick();
  assert.equal(s.lookup(FEN_C, 1), null);
});



