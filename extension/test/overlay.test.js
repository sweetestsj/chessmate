import test from 'node:test';
import assert from 'node:assert/strict';
import {
  squareCenter, arrowGeometry, createOverlay, updateArrow, removeArrow, findOverlay,
  drawThreats, clearThreats, drawPlannedThreats, clearPlannedThreats,
  showBlunderMarks, clearBlunderMarks, createOverlayController,
} from '../src/overlay.js';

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
    hasAttribute(k) { return k in attrs; },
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
const doc = { createElementNS: (_ns, tag) => el(tag), defaultView: { matchMedia: () => ({ matches: false }) } };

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

test('overlay drawThreats/clearThreats: dashed crimson style, mate pulse, flip-aware, and isolated from arrow/marks', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;

  updateArrow(board, { from: 'e2', to: 'e4' }, doc);
  showBlunderMarks(board, { kind: 'user', square: 'd4' }, doc, { setTimer: () => 1, clearTimer: () => {} });
  const svg = drawThreats(board, [
    { kind: 'mate', from: 'h5', to: 'f7', text: 'Threat: mate on f7 with Qxf7#.' },
    { kind: 'hanging', from: 'b4', to: 'c3', text: 'Threat: bishop on b4 attacks your undefended knight on c3.' },
  ], doc);

  assert.equal(svg.children.length, 3, 'arrow, marks, and threats live in separate <g> layers');
  const layer = svg.querySelector('[data-chessmate-threats]');
  assert.ok(layer && layer.attrs['pointer-events'] === 'none');
  assert.equal(layer.children.length, 2);
  const mateItem = layer.children[0];
  const mateLine = mateItem.children[0];
  const mateRing = mateItem.children[2];
  assert.equal(mateLine.attrs.stroke, '#ef4444');
  assert.equal(mateLine.attrs['stroke-dasharray'], '4 3');
  assert.ok(Number(mateLine.attrs['stroke-width']) < 2.6, 'thinner than primary move arrow');
  assert.equal(mateRing.tag, 'circle');
  assert.equal(mateRing.attrs.stroke, '#ef4444');
  assert.ok(mateRing.children.some((c) => c.tag === 'animate'), 'mate threat pulses when motion allowed');

  // Removing primary arrow or blunder marks keeps threats intact
  removeArrow(board);
  assert.ok(findOverlay(board).querySelector('[data-chessmate-threats]'));
  clearBlunderMarks(board);
  assert.ok(findOverlay(board).querySelector('[data-chessmate-threats]'));

  // Flipped controller redraws flipped coordinates & reducedMotion drops <animate>
  const ctrl = createOverlayController(board, doc);
  const unflippedY = Number(mateLine.attrs.y1);
  ctrl.drawThreats([{ kind: 'mate', from: 'h5', to: 'f7' }], true, { reducedMotion: true });
  const flippedLayer = findOverlay(board).querySelector('[data-chessmate-threats]');
  assert.notEqual(Number(flippedLayer.children[0].children[0].attrs.y1), unflippedY);
  assert.equal(flippedLayer.children[0].children[2].children.length, 0, 'reducedMotion suppresses pulse');

  ctrl.clearThreats();
  assert.equal(findOverlay(board), null, 'overlay svg removed when all layers clear');
});

test('overlay drawPlannedThreats/clearPlannedThreats: dashed violet style, diamond indicator, flip-aware, reducedMotion, and 4-layer isolation', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;

  updateArrow(board, { from: 'd1', to: 'h5' }, doc);
  showBlunderMarks(board, { kind: 'opp', square: 'c6' }, doc, { setTimer: () => 1, clearTimer: () => {} });
  drawThreats(board, [{ kind: 'hanging', from: 'b4', to: 'c3' }], doc);
  const svg = drawPlannedThreats(board, [
    { kind: 'mate', from: 'h5', to: 'f7', san: 'Qxf7#', text: 'Plants mate on f7 with Qxf7#.' },
    { kind: 'hanging', from: 'h5', to: 'e5', san: 'Qxe5', text: 'Threatens the undefended pawn on e5.' },
  ], doc);

  assert.equal(svg.children.length, 4, 'arrow, marks, threats, and planned threats live in 4 separate <g> layers');
  const layer = svg.querySelector('[data-chessmate-planned-threats]');
  assert.ok(layer && layer.attrs['pointer-events'] === 'none');
  assert.equal(layer.attrs.opacity, '0.80');
  assert.equal(layer.children.length, 2);

  const mateItem = layer.children[0];
  const mateLine = mateItem.children[0];
  const mateHead = mateItem.children[1];
  const mateDiamond = mateItem.children[2];
  assert.equal(mateLine.attrs.stroke, '#a855f7');
  assert.equal(mateLine.attrs['stroke-dasharray'], '3 3');
  assert.equal(mateLine.attrs['stroke-width'], '1.4');
  assert.equal(mateHead.tag, 'polygon');
  assert.equal(mateHead.attrs.fill, '#a855f7');
  assert.equal(mateDiamond.tag, 'polygon');
  assert.equal(mateDiamond.attrs['data-chessmate-planned-target'], '1');
  assert.equal(mateDiamond.attrs.fill, 'none');
  assert.equal(mateDiamond.attrs.stroke, '#a855f7');
  assert.equal(mateDiamond.attrs['stroke-dasharray'], '2 2');
  assert.ok(mateDiamond.children.some((c) => c.tag === 'animate'), 'mate diamond pulses when motion allowed');

  // Non-mate item does not pulse
  assert.equal(layer.children[1].children[2].children.length, 0);

  // Clearing other layers never clears planned threats, and clearing planned threats preserves others
  removeArrow(board);
  clearBlunderMarks(board);
  clearThreats(board);
  assert.ok(findOverlay(board).querySelector('[data-chessmate-planned-threats]'));

  // Flipped coordinates & reducedMotion via createOverlayController
  const ctrl = createOverlayController(board, doc);
  const unflippedY1 = Number(mateLine.attrs.y1);
  ctrl.drawPlannedThreats([{ kind: 'mate', from: 'h5', to: 'f7' }], true, { reducedMotion: true });
  const flippedLayer = findOverlay(board).querySelector('[data-chessmate-planned-threats]');
  assert.notEqual(Number(flippedLayer.children[0].children[0].attrs.y1), unflippedY1);
  assert.equal(flippedLayer.children[0].children[2].children.length, 0, 'reducedMotion suppresses pulse');

  // Empty/invalid threats clear planned layer cleanly
  ctrl.drawPlannedThreats([]);
  assert.equal(findOverlay(board), null, 'overlay svg removed when last layer clears');

  // controller.clear() wipes all 4 layers at once
  ctrl.updateArrow({ from: 'e2', to: 'e4' });
  ctrl.drawThreats([{ kind: 'hanging', from: 'd5', to: 'e4' }]);
  ctrl.drawPlannedThreats([{ kind: 'fork', from: 'c7', to: 'd5' }]);
  assert.equal(findOverlay(board).children.length, 3);
  ctrl.clear();
  assert.equal(findOverlay(board), null);
});
