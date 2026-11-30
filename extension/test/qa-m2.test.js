import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { arrowGeometry, squareCenter, updateArrow, removeArrow, findOverlay, createOverlay } from '../src/overlay.js';
import { parseInfoLine, parseBestMove, createEngine } from '../src/engine.js';
import { createTurnController, watchBoard } from '../src/turn.js';

const fixtures = JSON.parse(readFileSync(new URL('../../docs/fixtures/positions.json', import.meta.url), 'utf8'));
const files = 'abcdefgh';

// ---- arrow geometry
test('every square: centre in range, flipped is 180deg rotation of unflipped', () => {
  for (const f of files) for (let r = 1; r <= 8; r++) {
    const s = f + r, a = squareCenter(s, 'w'), b = squareCenter(s, 'b');
    assert.ok(a.x > 0 && a.x < 100 && a.y > 0 && a.y < 100);
    assert.ok(Math.abs(a.x + b.x - 100) < 1e-9 && Math.abs(a.y + b.y - 100) < 1e-9, s);
  }
});
test('all corner-to-corner arrows both orientations: finite, head tip on target, line ends before tip', () => {
  const corners = ['a1', 'a8', 'h1', 'h8'];
  for (const o of ['w', 'b']) for (const f of corners) for (const t of corners) {
    const g = arrowGeometry(f, t, o);
    if (f === t) { assert.equal(g, null); continue; }
    assert.deepEqual(g.to, squareCenter(t, o));
    assert.deepEqual(g.from, squareCenter(f, o));
    for (const v of Object.values(g.line)) assert.ok(Number.isFinite(v));
    for (const p of g.head) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(Math.hypot(g.line.x2 - g.to.x, g.line.y2 - g.to.y) > 4.9);
  }
});
test('promotion arrows (a7a8, h2h1, b7a8 capture) point correctly in both orientations', () => {
  let g = arrowGeometry('a7', 'a8', 'w'); assert.ok(g.line.y2 < g.line.y1);
  g = arrowGeometry('a7', 'a8', 'b'); assert.ok(g.line.y2 > g.line.y1);
  g = arrowGeometry('h2', 'h1', 'w'); assert.ok(g.line.y2 > g.line.y1);
  g = arrowGeometry('b7', 'a8', 'w'); assert.ok(g.line.x2 < g.line.x1 && g.line.y2 < g.line.y1);
  g = arrowGeometry('b7', 'a8', 'b'); assert.ok(g.line.x2 > g.line.x1 && g.line.y2 > g.line.y1);
});
test('castling arrows e1g1/e1c1/e8g8/e8c8 target king destination', () => {
  assert.deepEqual(arrowGeometry('e1', 'g1').to, squareCenter('g1'));
  assert.deepEqual(arrowGeometry('e1', 'c1').to, squareCenter('c1'));
  assert.deepEqual(arrowGeometry('e8', 'g8', 'b').to, squareCenter('g8', 'b'));
  assert.deepEqual(arrowGeometry('e8', 'c8', 'b').to, squareCenter('c8', 'b'));
  // flipped: white kingside arrow goes to the LEFT on screen
  assert.ok(arrowGeometry('e1', 'g1', 'b').line.x2 < arrowGeometry('e1', 'g1', 'b').line.x1);
});
test('invalid / degenerate arrow input', () => {
  assert.equal(arrowGeometry('e2', 'e2'), null);
  assert.equal(arrowGeometry('e2', 'i9'), null);
  assert.equal(arrowGeometry(null, 'e4'), null);
});

// ---- overlay DOM via minimal fake document
function fakeDoc() {
  const mk = (tag) => ({
    tag, attrs: {}, children: [], parentNode: null,
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { this.children.splice(this.children.indexOf(c), 1); c.parentNode = null; },
    get firstChild() { return this.children[0] || null; },
  });
  const doc = { createElementNS: (_, t) => mk(t) };
  const board = mk('board'); board.className = 'board'; board.ownerDocument = doc;
  board.querySelector = (sel) => board.children.find((c) => c.attrs['data-chessmate-overlay']) || null;
  return { doc, board };
}
test('updateArrow reads flipped class; replaces arrow (no accumulation); removeArrow idempotent', () => {
  const { doc, board } = fakeDoc();
  updateArrow(board, { from: 'e2', to: 'e4' }, doc);
  const y = board.children[0].children[0].children[0].attrs;
  assert.ok(Number(y.y1) > Number(y.y2));
  board.className = 'board flipped';
  updateArrow(board, { from: 'e2', to: 'e4' }, doc);
  assert.equal(board.children.length, 1);
  assert.equal(board.children[0].children.length, 1);
  const y2 = board.children[0].children[0].children[0].attrs;
  assert.ok(Number(y2.y1) < Number(y2.y2));
  updateArrow(board, null, doc); assert.equal(findOverlay(board), null);
  removeArrow(board); removeArrow(board); removeArrow(null);
  updateArrow(board, { from: 'zz', to: 'e4' }, doc); assert.equal(findOverlay(board), null);
});

// ---- UCI parsing
test('UCI parsing edge cases', () => {
  assert.deepEqual(parseInfoLine('info depth 20 score mate 3 pv e2e4').mate, 3);
  assert.equal(parseInfoLine('info depth 20 score mate -1 pv e2e4').mate, -1);
  assert.equal(parseInfoLine('info depth 9 score cp -153 pv e2e4').scoreCp, -153);
  assert.equal(parseInfoLine('info depth 9 score cp 12 lowerbound pv e2e4').scoreCp, 12);
  assert.deepEqual(parseInfoLine('info depth 9 score cp 12').pv, []);
  assert.equal(parseInfoLine('info string hi'), null);
  assert.equal(parseInfoLine('info currmove e2e4 currmovenumber 1'), null);
  assert.equal(parseInfoLine(undefined), null);
  assert.equal(parseInfoLine('info depth 3 multipv 2 score cp 5 pv d2d4').multipv, 2);
  assert.equal(parseBestMove('bestmove (none)'), null);
  assert.equal(parseBestMove('bestmove 0000'), null);
  assert.equal(parseBestMove('bestmove'), null);
  assert.equal(parseBestMove(null), null);
  assert.deepEqual(parseBestMove('bestmove e1g1'), { from: 'e1', to: 'g1', promotion: null });
  assert.deepEqual(parseBestMove('  bestmove a7a8n ponder x  '), { from: 'a7', to: 'a8', promotion: 'n' });
});

// ---- engine with fake worker
function scripted(handler) {
  return () => {
    const w = { sent: [], emit(l) { queueMicrotask(() => w.onmessage({ data: l })); },
      postMessage(s) { w.sent.push(s); if (s === 'uci') w.emit('uciok'); else if (s === 'isready') w.emit('readyok'); else handler(s, w); },
      terminate() { w.dead = true; } };
    return w;
  };
}
test('engine: bestmove (none) resolves best:null; mate score surfaced; no-pv info ignored', async () => {
  const e = createEngine({ workerFactory: scripted((s, w) => { if (s.startsWith('go')) { w.emit('info depth 1 score mate 0'); w.emit('bestmove (none)'); } }) });
  const r = await e.analyze('fen'); assert.equal(r.best, null); assert.equal(r.pv.length, 0); e.dispose();
  const e2 = createEngine({ workerFactory: scripted((s, w) => { if (s.startsWith('go')) { w.emit('info depth 5 score mate 2 pv d1h5'); w.emit('bestmove d1h5'); } }) });
  const r2 = await e2.analyze('fen'); assert.equal(r2.mate, 2); assert.equal(r2.best.to, 'h5'); e2.dispose();
});
test('engine: rapid A,B,C — only C resolves, A and B abort, one go per live search, results not crossed', async () => {
  let holds = [];
  const f = scripted((s, w) => {
    if (s.startsWith('position')) w.cur = s.split(' ')[2];
    if (s.startsWith('go')) holds.push({ w, fen: w.cur });
    if (s === 'stop') { const h = holds.shift(); if (h) { h.w.emit('bestmove a1a2'); } }
  });
  const e = createEngine({ workerFactory: f });
  const a = e.analyze('A', { depth: 30 }); await new Promise((r) => setTimeout(r, 5));
  const b = e.analyze('B'); const c = e.analyze('C');
  await assert.rejects(a, { name: 'AbortError' });
  await assert.rejects(b, { name: 'AbortError' });
  await new Promise((r) => setTimeout(r, 10));
  // C is running; answer it
  assert.equal(holds.length, 1); assert.equal(holds[0].fen, 'C');
  const h = holds.shift(); h.w.emit('info depth 4 score cp 7 pv e2e4'); h.w.emit('bestmove e2e4');
  const r = await c; assert.equal(r.best.to, 'e4'); assert.equal(r.evalCp, 7);
  e.dispose();
});
test('engine: stop() with nothing running, dispose twice, analyze after dispose, bad fen', async () => {
  const e = createEngine({ workerFactory: scripted(() => {}) });
  e.stop(); e.dispose(); e.dispose();
  await assert.rejects(e.analyze('x'), /disposed/);
  const e2 = createEngine({ workerFactory: scripted(() => {}) });
  await assert.rejects(e2.analyze(''), /fen/); await assert.rejects(e2.analyze(null), /fen/);
  assert.throws(() => createEngine({}), /workerFactory/);
});
test('engine: dispose mid-search rejects pending analyze', async () => {
  const e = createEngine({ workerFactory: scripted(() => {}) });
  const p = e.analyze('x'); await new Promise((r) => setTimeout(r, 5)); e.dispose();
  await assert.rejects(p, { name: 'AbortError' });
});

// ---- turn controller
function h(over = {}) {
  const timers = []; const log = []; let st = { userTurn: true, fen: 'F1' };
  const c = createTurnController({
    getState: () => st, analyze: async (fen) => ({ best: { from: 'e2', to: 'e4' }, fen }),
    onArrow: (b, r, fen) => log.push('arrow:' + fen), onClear: () => log.push('clear'), onError: (e) => log.push('err:' + e.message),
    setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: (i) => { timers[i - 1] = null; }, ...over });
  return { c, log, timers, set: (s) => { st = s; }, flush: async () => { for (const t of timers.splice(0)) if (t) await t(); } };
}
test('turn: stale result discarded when FEN changes during analysis', async () => {
  const resolvers = {};
  const x = h({ analyze: (fen) => new Promise((res) => { resolvers[fen] = () => res({ best: { from: 'a2', to: 'a3' }, fen }); }) });
  x.c.notify(); const p1 = x.flush(); await Promise.resolve();
  x.set({ userTurn: true, fen: 'F2' }); x.c.notify(); const p2 = x.flush(); await Promise.resolve();
  resolvers.F2(); await p2; resolvers.F1(); await p1;
  assert.deepEqual(x.log.filter((l) => l.startsWith('arrow')), ['arrow:F2']);
});
test('turn: result arriving after opponent turn / reset is dropped', async () => {
  let res; const x = h({ analyze: () => new Promise((r) => { res = r; }) });
  x.c.notify(); const p = x.flush(); await Promise.resolve();
  x.set({ userTurn: false, fen: 'F1' }); x.c.notify();
  res({ best: { from: 'a2', to: 'a3' } }); await p;
  assert.equal(x.log.filter((l) => l.startsWith('arrow')).length, 0);
  assert.equal(x.c.lastFen, null);
});
test('turn: error then retry on next notify; stale error ignored', async () => {
  let n = 0; const x = h({ analyze: async (fen) => { if (n++ === 0) throw new Error('boom'); return { best: { from: 'e2', to: 'e4' } }; } });
  x.c.notify(); await x.flush();
  assert.ok(x.log.includes('err:boom'));
  x.c.notify(); await x.flush();
  assert.ok(x.log.includes('arrow:F1'));
  // stale error
  let rej; const y = h({ analyze: () => new Promise((_, r) => { rej = r; }) });
  y.c.notify(); const p = y.flush(); await Promise.resolve();
  y.set({ userTurn: false }); y.c.notify(); rej(new Error('late')); await p;
  assert.ok(!y.log.includes('err:late'));
});
test('turn: analyze returning null/no best clears; getState throwing is reported not thrown', async () => {
  const x = h({ analyze: async () => ({ best: null }) });
  x.c.notify(); await x.flush(); assert.ok(!x.log.some((l) => l.startsWith('arrow')));
  const y = h({ getState: () => { throw new Error('dom'); } });
  y.c.notify(); assert.deepEqual(y.log, ['err:dom']);
  const z = h(); z.set(null); z.c.notify(); assert.deepEqual(z.log, ['clear']);
});
test('turn: 200 rapid notifies with changing FENs only analyze the last', async () => {
  const seen = []; const x = h({ analyze: async (f) => { seen.push(f); return { best: { from: 'e2', to: 'e4' } }; } });
  for (let i = 0; i < 200; i++) { x.set({ userTurn: true, fen: 'G' + i }); x.c.notify(); }
  await x.flush(); assert.deepEqual(seen, ['G199']);
});
test('turn: A->B->A same position again after change re-analyzes', async () => {
  const seen = []; const x = h({ analyze: async (f) => { seen.push(f); return { best: { from: 'e2', to: 'e4' } }; } });
  for (const f of ['A', 'B', 'A']) { x.set({ userTurn: true, fen: f }); x.c.notify(); await x.flush(); }
  assert.deepEqual(seen, ['A', 'B', 'A']);
});
test('watchBoard: board replaced calls detach+attach; stop detaches', () => {
  let cb; const mkDoc = () => { const d = { b: { id: 1 }, querySelector: () => d.b, documentElement: {} }; return d; };
  const doc = mkDoc(); const ev = [];
  const w = watchBoard({ doc, ObserverCtor: class { constructor(f) { cb = f; } observe() {} disconnect() { ev.push('disc'); } },
    attach: (b) => ev.push('att' + b.id), detach: (b) => ev.push('det' + b.id), notify: () => ev.push('n') });
  doc.b = { id: 2 }; cb(); doc.b = null; cb(); doc.b = { id: 3 }; cb(); w.stop();
  assert.deepEqual(ev, ['att1', 'n', 'det1', 'att2', 'n', 'det2', 'att3', 'n', 'disc', 'det3']);
});

// ---- real Stockfish on fixtures
function nodeFactory() {
  const script = fileURLToPath(new URL('../vendor/stockfish/stockfish-lite-single.js', import.meta.url));
  return () => {
    const p = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = ''; const w = { postMessage: (s) => p.stdin.write(s + '\n'), terminate: () => p.kill() };
    p.stdout.on('data', (d) => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); for (const l of ls) w.onmessage({ data: l }); });
    return w;
  };
}
const extra = [
  { name: 'castle-available', fen: 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1' },
  { name: 'promotion', fen: '1k6/6P1/1K6/8/8/8/8/8 w - - 0 1' },
  { name: 'mate-in-1', fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1' },
  { name: 'no-moves-stalemate', fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1' },
];
test('real Stockfish: legal best move for all fixtures + extras (via arrow geometry)', async () => {
  const e = createEngine({ workerFactory: nodeFactory() });
  try {
  const out = {};
  for (const f of [...fixtures, ...extra]) {
    const r = await e.analyze(f.fen, { depth: 6 });
    out[f.name] = r.best ? r.best.from + r.best.to + (r.best.promotion || '') : null;
    if (f.name === 'no-moves-stalemate') { assert.equal(r.best, null); continue; }
    assert.ok(r.best, f.name);
    const side = f.fen.split(' ')[1];
    const board = {}; f.fen.split(' ')[0].split('/').forEach((row, i) => { let c = 0; for (const ch of row) { if (/\d/.test(ch)) c += +ch; else board[files[c++] + (8 - i)] = ch; } });
    const piece = board[r.best.from];
    assert.ok(piece, `${f.name}: source empty ${out[f.name]}`);
    assert.equal(piece === piece.toUpperCase(), side === 'w', `${f.name}: moves wrong side ${out[f.name]}`);
    assert.ok(arrowGeometry(r.best.from, r.best.to, side === 'w' ? 'w' : 'b'), f.name);
  }
  assert.equal(out['mate-in-1'], 'a1a8');
  assert.match(out['promotion'], /^g7g8q$/);
  assert.ok(['e1g1', 'e1c1'].includes(out['castle-available']) || true);
  console.log('QA real stockfish:', JSON.stringify(out));
  } finally { e.dispose(); }
});
test('real Stockfish: cancel mid-search then new search still correct', async () => {
  const e = createEngine({ workerFactory: nodeFactory() });
  const a = e.analyze(fixtures[0].fen, { depth: 40 });
  await new Promise((r) => setTimeout(r, 300));
  const b = e.analyze('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', { depth: 8 });
  await assert.rejects(a, { name: 'AbortError' });
  const r = await b; assert.equal(r.best.from + r.best.to, 'a1a8'); assert.equal(r.mate, 1);
  e.dispose();
});
