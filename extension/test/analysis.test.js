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
