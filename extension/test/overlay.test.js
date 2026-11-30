import test from 'node:test';
import assert from 'node:assert/strict';
import { squareCenter, arrowGeometry, createOverlay, updateArrow, removeArrow, findOverlay } from '../src/overlay.js';

test('squareCenter unflipped', () => {
  assert.deepEqual(squareCenter('a1'), { x: 6.25, y: 93.75 });
  assert.deepEqual(squareCenter('h8'), { x: 93.75, y: 6.25 });
  assert.deepEqual(squareCenter('e2', 'w'), { x: 56.25, y: 81.25 });
});
test('squareCenter flipped', () => {
  assert.deepEqual(squareCenter('a1', 'b'), { x: 93.75, y: 6.25 });
  assert.deepEqual(squareCenter('h8', 'b'), { x: 6.25, y: 93.75 });
  assert.deepEqual(squareCenter('e2', 'b'), { x: 43.75, y: 18.75 });
});
test('squareCenter invalid', () => {
  assert.equal(squareCenter('z9'), null);
  assert.equal(squareCenter(undefined), null);
});
test('arrowGeometry e2e4', () => {
  const g = arrowGeometry('e2', 'e4');
  assert.equal(g.line.x1, g.line.x2);
  assert.ok(g.line.y1 > g.line.y2); // points upward
  assert.deepEqual(g.to, { x: 56.25, y: 56.25 });
  assert.equal(g.head.length, 3);
  assert.ok(Math.abs(g.base.y - (56.25 + 5)) < 1e-9);
});
test('arrowGeometry flipped reverses direction', () => {
  const g = arrowGeometry('e2', 'e4', 'b');
  assert.ok(g.line.y1 < g.line.y2); // points downward on flipped board
});
test('arrowGeometry knight move is straight; same/invalid squares null', () => {
  const g = arrowGeometry('g1', 'f3');
  assert.ok(g.line.x1 !== g.line.x2 && g.line.y1 !== g.line.y2);
  assert.equal(arrowGeometry('e2', 'e2'), null);
  assert.equal(arrowGeometry('e2', 'xx'), null);
});

// minimal fake DOM
function el(tag) {
  const attrs = {};
  const n = {
    tag, attrs, children: [], parentNode: null, className: '',
    setAttribute(k, v) { attrs[k] = v; },
    appendChild(c) { c.parentNode = n; n.children.push(c); return c; },
    removeChild(c) { n.children.splice(n.children.indexOf(c), 1); c.parentNode = null; },
    get firstChild() { return n.children[0] || null; },
    querySelector(sel) {
      const key = /\[(.+)\]/.exec(sel)[1];
      const walk = (x) => { for (const c of x.children) { if (key in c.attrs) return c; const r = walk(c); if (r) return r; } return null; };
      return walk(n);
    },
  };
  return n;
}
const doc = { createElementNS: (_ns, tag) => el(tag) };

test('overlay create/update/remove', () => {
  const board = el('chess-board');
  board.ownerDocument = doc;
  const svg = createOverlay(board);
  assert.match(svg.attrs.style, /pointer-events:none/);
  assert.equal(svg.attrs.viewBox, '0 0 100 100');
  assert.equal(createOverlay(board), svg); // idempotent
  updateArrow(board, { from: 'e2', to: 'e4' });
  assert.equal(svg.children[0].children.length, 2);
  updateArrow(board, { from: 'g1', to: 'f3' });
  assert.equal(findOverlay(board).children.length, 1); // replaced, not stacked
  board.className = 'board flipped';
  updateArrow(board, { from: 'e2', to: 'e4' });
  const line = findOverlay(board).children[0].children[0];
  assert.ok(Number(line.attrs.y1) < Number(line.attrs.y2));
  removeArrow(board);
  assert.equal(findOverlay(board), null);
  removeArrow(board); // safe twice
  updateArrow(board, null);
  assert.equal(findOverlay(board), null);
});
