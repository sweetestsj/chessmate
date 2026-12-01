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
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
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
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
  const a = s.get(FEN_A, { priority: 'high', multipv: 5, movetime: 1000 });
  const b = s.get(FEN_A, { priority: 'low', multipv: 1, movetime: 700 });
  await tick(); assert.equal(e.calls.length, 1); e.finish(0);
  await Promise.all([a, b]);
});

test('high priority preempts a running low job; the low job is re-queued and still completes', async () => {
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop });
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
  const e = fakeEngine(); const s = createAnalysisScheduler({ analyze: e.analyze, stop: e.stop, maxLow: 2 });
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
