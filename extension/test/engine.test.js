import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseInfoLine, parseBestMove, formatEval, createEngine } from '../src/engine.js';

test('parseInfoLine cp/mate/pv', () => {
  const r = parseInfoLine('info depth 12 seldepth 18 multipv 1 score cp 34 nodes 1 nps 2 pv e2e4 e7e5 g1f3');
  assert.deepEqual([r.depth, r.scoreCp, r.mate, r.pv], [12, 34, null, ['e2e4', 'e7e5', 'g1f3']]);
  const m = parseInfoLine('info depth 5 score mate -2 pv h5h7');
  assert.equal(m.mate, -2);
  assert.equal(parseInfoLine('info string NNUE evaluation'), null);
  assert.equal(parseInfoLine('bestmove e2e4'), null);
});

test('parseBestMove', () => {
  assert.deepEqual(parseBestMove('bestmove e2e4 ponder e7e5'), { from: 'e2', to: 'e4', promotion: null });
  assert.deepEqual(parseBestMove('bestmove e7e8q'), { from: 'e7', to: 'e8', promotion: 'q' });
  assert.equal(parseBestMove('bestmove (none)'), null);
  assert.equal(parseBestMove('info depth 1'), null);
});

test('formatEval', () => {
  assert.equal(formatEval({ evalCp: 35 }), '+0.35');
  assert.equal(formatEval({ evalCp: -120 }), '-1.20');
  assert.equal(formatEval({ evalCp: 0 }), '0.00');
  assert.equal(formatEval({ mate: 3 }), 'M3');
  assert.equal(formatEval({ mate: -2 }), '-M2');
  assert.equal(formatEval({}), '?');
});

// Fake UCI worker; `go` replies after a tick unless held until `stop`.
function fakeFactory(log, { hold = false } = {}) {
  return () => {
    const w = {
      sent: log, searching: false,
      emit(l) { queueMicrotask(() => w.onmessage({ data: l })); },
      postMessage(s) {
        log.push(s);
        if (s === 'uci') w.emit('uciok');
        else if (s === 'isready') w.emit('readyok');
        else if (s.startsWith('go')) {
          w.searching = true;
          const fin = () => { w.searching = false; w.emit('info depth 3 score cp 25 pv e2e4 e7e5'); w.emit('bestmove e2e4 ponder e7e5'); };
          if (hold) w.pending = fin; else fin();
        } else if (s === 'stop' && w.pending) { const f = w.pending; w.pending = null; f(); }
      },
      terminate() { log.push('TERMINATE'); },
    };
    return w;
  };
}

test('analyze returns best/eval/pv and uses depth', async () => {
  const log = [];
  const e = createEngine({ workerFactory: fakeFactory(log) });
  const r = await e.analyze('startfen w - - 0 1', { depth: 8 });
  assert.deepEqual(r.best, { from: 'e2', to: 'e4', promotion: null });
  assert.equal(r.evalCp, 25); assert.equal(r.depth, 3); assert.deepEqual(r.pv, ['e2e4', 'e7e5']);
  assert.ok(log.includes('position fen startfen w - - 0 1') && log.includes('go depth 8'));
  await e.analyze('x', { movetime: 500 });
  assert.ok(log.includes('go movetime 500'));
  e.dispose();
  assert.ok(log.includes('TERMINATE'));
  await assert.rejects(e.analyze('x'), /disposed/);
});

test('new analyze cancels the prior search and sends stop', async () => {
  const log = [];
  const e = createEngine({ workerFactory: fakeFactory(log, { hold: true }) });
  const a = e.analyze('fenA', { depth: 20 });
  await new Promise((r) => setTimeout(r, 10));
  const b = e.analyze('fenB', { depth: 5 });
  await assert.rejects(a, { name: 'AbortError' });
  // the stale bestmove from A must not resolve B; B's own go is still pending until stop
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(log.indexOf('stop') > -1);
  assert.ok(log.indexOf('position fen fenB') > log.indexOf('stop'));
  e.stop(); // stop B too
  await assert.rejects(b, { name: 'AbortError' });
  e.dispose();
});

test('real Stockfish (vendored, under node) returns a legal bestmove from startpos', async () => {
  const script = fileURLToPath(new URL('../vendor/stockfish/stockfish-lite-single.js', import.meta.url));
  const factory = () => {
    const p = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    const w = {
      postMessage: (s) => p.stdin.write(s + '\n'),
      terminate: () => p.kill(),
    };
    p.stdout.on('data', (d) => {
      buf += d; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) w.onmessage({ data: l });
    });
    return w;
  };
  const e = createEngine({ workerFactory: factory });
  const r = await e.analyze('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', { depth: 8 });
  e.dispose();
  const ok = new Set(['e2e4', 'd2d4', 'g1f3', 'c2c4', 'b1c3', 'e2e3', 'g2g3', 'b2b3', 'f2f4', 'a2a3', 'b1a3', 'g1h3']);
  assert.ok(r.best && ok.has(r.best.from + r.best.to), JSON.stringify(r));
  assert.ok(r.pv.length > 0 && typeof r.evalCp === 'number');
  console.log('real stockfish:', JSON.stringify(r));
});
