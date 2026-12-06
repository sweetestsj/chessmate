import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnController, watchBoard, readState, moveText } from '../src/turn.js';

function harness(over = {}) {
  const timers = [];
  const log = [];
  let state = { userTurn: true, fen: 'F1' };
  const calls = [];
  const c = createTurnController({
    getState: () => state,
    analyze: async (fen) => { calls.push(fen); return { best: { from: 'e2', to: 'e4' }, fen }; },
    onArrow: (b, r, fen) => log.push(['arrow', fen]),
    onClear: () => log.push(['clear']),
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: (id) => { timers[id - 1] = null; },
    ...over,
  });
  const flush = async () => { for (const t of timers.splice(0)) if (t) await t(); };
  return { c, log, calls, flush, set: (s) => { state = s; } };
}

test('debounces, analyzes once, dedupes same FEN', async () => {
  const h = harness();
  h.c.notify(); h.c.notify(); h.c.notify();
  await h.flush();
  assert.deepEqual(h.calls, ['F1']);
  assert.deepEqual(h.log.filter((l) => l[0] === 'arrow'), [['arrow', 'F1']]);
  h.c.notify(); await h.flush();
  assert.equal(h.calls.length, 1);
});
test('new FEN clears arrow and re-analyzes; debounce collapses rapid changes', async () => {
  const h = harness();
  h.c.notify(); await h.flush();
  h.set({ userTurn: true, fen: 'F2' }); h.c.notify();
  h.set({ userTurn: true, fen: 'F3' }); h.c.notify();
  await h.flush();
  assert.deepEqual(h.calls, ['F1', 'F3']);
});
test('not user turn clears and skips analysis', async () => {
  const h = harness();
  h.set({ userTurn: false, fen: 'X' });
  h.c.notify(); await h.flush();
  assert.equal(h.calls.length, 0);
  assert.ok(h.log.some((l) => l[0] === 'clear'));
});
test('turn lost while pending cancels; stale result discarded', async () => {
  const h = harness();
  h.c.notify();
  h.set({ userTurn: false, fen: 'F1' });
  h.c.notify(); await h.flush();
  assert.equal(h.calls.length, 0);
  // stale: analysis in flight when position changes
  let release;
  const h2 = harness({ analyze: (fen) => new Promise((r) => { release = () => r({ best: { from: 'a2', to: 'a3' } }); }) });
  h2.c.notify();
  const p = h2.flush();
  h2.set({ userTurn: false, fen: 'F1' }); h2.c.notify();
  release(); await p;
  assert.equal(h2.log.filter((l) => l[0] === 'arrow').length, 0);
});
test('analysis error resets so same FEN retries', async () => {
  let n = 0, errs = 0;
  const h = harness({ analyze: async () => { if (n++ === 0) throw new Error('boom'); return { best: { from: 'e2', to: 'e4' } }; }, onError: () => errs++ });
  h.c.notify(); await h.flush();
  assert.equal(errs, 1);
  h.c.notify(); await h.flush();
  assert.equal(n, 2);
});

// --- DOM wiring with fakes ---
function node(text, fig) {
  return { textContent: text, contains: () => false, querySelector: () => (fig ? { getAttribute: () => fig } : null) };
}
const START = ['wr1', 'wn', 'wb', 'wq', 'wk', 'wb', 'wn', 'wr'];
test('moveText prepends figurine letter and preserves DOM order for promotions, move-number prefixes, and glyphs', () => {
  assert.equal(moveText(node('f3', 'N')), 'Nf3');
  assert.equal(moveText(node(' e4 ')), 'e4');
  assert.equal(moveText(node('e8=', 'Q')), 'e8=Q');
  assert.equal(moveText(node('e8=+', 'Q')), 'e8=Q+');
  assert.equal(moveText(node('1...c5', 'B')), '1...Bc5');

  const mkEl = (tag, attrs = {}, kids = []) => ({
    nodeType: 1, tag, childNodes: kids,
    getAttribute: (k) => attrs[k] ?? null,
    get textContent() { return kids.map((c) => c.textContent ?? c.data ?? '').join(''); },
  });
  const txt = (s) => ({ nodeType: 3, data: s, textContent: s });
  const fig = (letter, inner = '') => mkEl('span', { 'data-figurine': letter }, inner ? [txt(inner)] : []);

  assert.equal(moveText(mkEl('span', {}, [txt('e8='), fig('Q'), txt('+')])), 'e8=Q+');
  assert.equal(moveText(mkEl('span', {}, [txt('1... '), fig('B'), txt('c5')])), '1...Bc5');
  assert.equal(moveText(mkEl('span', {}, [fig('N', '♘'), txt('f3')])), 'Nf3');
  assert.equal(moveText(mkEl('span', {}, [fig('N', 'N'), txt('f3')])), 'Nf3');
});
test('readState builds FEN, turn and flipped orientation', () => {
  const pieces = [];
  const back = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];
  back.forEach((p, i) => { pieces.push({ className: `piece w${p} square-${i + 1}1` }, { className: `piece b${p} square-${i + 1}8` }); });
  for (let i = 1; i <= 8; i++) pieces.push({ className: `piece wp square-${i}2` }, { className: `piece bp square-${i}7` });
  const board = { className: 'board', querySelectorAll: () => pieces };
  const doc = { querySelectorAll: () => [node('e4')] };
  const s = readState(board, doc);
  assert.equal(s.moves.length, 1);
  assert.equal(s.userTurn, false); // white to... black to move, board bottom is white
  board.className = 'board flipped';
  assert.equal(readState(board, doc).userTurn, true);
  assert.match(s.fen, /^rnbqkbnr\/pppppppp\/8\/8\/8\/8\/PPPPPPPP\/RNBQKBNR b /);
});
test('watchBoard handles board replacement', () => {
  let cb; let found = null;
  class Obs { constructor(f) { cb = f; } observe() {} disconnect() {} }
  const doc = { documentElement: {}, querySelector: () => found };
  const ev = [];
  const b1 = { id: 1 }, b2 = { id: 2 };
  const w = watchBoard({ doc, ObserverCtor: Obs, attach: (b) => ev.push(['a', b.id]), detach: (b) => ev.push(['d', b.id]), notify: (b) => ev.push(['n', b.id]) });
  assert.deepEqual(ev, []); // no board yet
  found = b1; cb();
  found = b2; cb();
  found = null; cb();
  assert.deepEqual(ev, [['a', 1], ['n', 1], ['d', 1], ['a', 2], ['n', 2], ['d', 2]]);
  found = b1; cb(); w.stop();
  assert.deepEqual(ev.slice(-3), [['a', 1], ['n', 1], ['d', 1]]);
});

test('moveText ignores HTML comment nodes, avoids doubling figurine letters, and strips glyphs without data-figurine', () => {
  const mkEl = (tag, attrs = {}, kids = []) => ({
    nodeType: 1, tag, childNodes: kids,
    getAttribute: (k) => attrs[k] ?? null,
    get textContent() { return kids.map((c) => c.textContent ?? c.data ?? '').join(''); },
  });
  const txt = (s) => ({ nodeType: 3, data: s, textContent: s });
  const comment = (s) => ({ nodeType: 8, data: s, textContent: s, childNodes: [] });
  const fig = (letter, inner = []) => mkEl('span', { 'data-figurine': letter }, inner);

  // Comment nodes (e.g., Vue <!--v-if-->) must not leak comment text into SAN
  assert.equal(moveText(mkEl('div', {}, [comment('v-if'), fig('N'), txt('f3')])), 'Nf3');
  assert.equal(moveText(mkEl('div', {}, [comment('v-if')])), '');
  assert.equal(moveText(comment('v-if')), '');

  // [data-figurine] must not double the piece letter on child or root elements
  assert.equal(moveText(mkEl('div', {}, [fig('N', [txt('Nf3')])])), 'Nf3');
  assert.equal(moveText(mkEl('div', { 'data-figurine': 'N' }, [mkEl('span', {}, [txt('Nf3')])])), 'Nf3');
  assert.equal(moveText(mkEl('div', { 'data-figurine': 'N' }, [txt('Nf3')])), 'Nf3');
  assert.equal(moveText(node('Nf3', 'N')), 'Nf3');
  assert.equal(moveText(mkEl('div', { 'data-figurine': 'B' }, [mkEl('span', {}, [txt('1...Bc5')])])), '1...Bc5');
  assert.equal(moveText(mkEl('div', {}, [fig('Q', [txt('e8Q+')])])), 'e8Q+');

  // Unicode & PUA glyphs stripped consistently when [data-figurine] is absent
  assert.equal(moveText(mkEl('div', {}, [txt('♘f3')])), 'f3');
  assert.equal(moveText(mkEl('div', {}, [txt('\uE005f3')])), 'f3');
  assert.equal(moveText(node('♘f3')), 'f3');

  // Back-rank piece moves (target rank 1 or 8) must NOT be rewritten as promotions
  assert.equal(moveText(node('d1+', 'Q')), 'Qd1+');
  assert.equal(moveText(node('a8', 'B')), 'Ba8');
  assert.equal(moveText(node('h1#', 'R')), 'Rh1#');
  assert.equal(moveText(node('b8', 'N')), 'Nb8');
  assert.equal(moveText(node('e1', 'K')), 'Ke1');
  assert.equal(moveText(node('1...d8+', 'Q')), '1...Qd8+');
  assert.equal(moveText(node('1...Qd8+', 'Q')), '1...Qd8+');
  assert.equal(moveText(mkEl('div', { 'data-figurine': 'Q' }, [txt('d1+')])), 'Qd1+');
  assert.equal(moveText(mkEl('div', {}, [fig('B', [txt('a8')])])), 'Ba8');
  assert.equal(moveText(mkEl('div', {}, [fig('R', [txt('axb8')])])), 'Raxb8');
  assert.equal(moveText(mkEl('div', {}, [txt('e8='), fig('Q'), txt('+')])), 'e8=Q+');
});

test('createTurnController renders immediately via peek without scheduling timer or calling analyze', () => {
  let state = { fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', userTurn: true };
  let analyzeCalls = 0;
  let scheduledTimers = 0;
  const shown = [];
  let clears = 0;
  const cachedRes = { best: { from: 'e7', to: 'e5' }, evalCp: 20, lines: [{ best: { from: 'e7', to: 'e5' }, evalCp: 20 }] };

  const ctrl = createTurnController({
    getState: () => state,
    peek: (fen) => (fen === state.fen ? cachedRes : null),
    analyze: async () => { analyzeCalls++; return cachedRes; },
    onArrow: (best, res, fen) => shown.push({ best, res, fen }),
    onClear: () => clears++,
    setTimer: () => { scheduledTimers++; return 1; },
    clearTimer: () => {},
  });

  ctrl.notify();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].best.to, 'e5');
  assert.equal(scheduledTimers, 0);
  assert.equal(analyzeCalls, 0);
  assert.equal(clears, 0);
});

