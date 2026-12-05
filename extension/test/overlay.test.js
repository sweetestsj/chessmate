import test from 'node:test';
import assert from 'node:assert/strict';
import {
  squareCenter, arrowGeometry, createOverlay, updateArrow, removeArrow, findOverlay,
  drawThreats, clearThreats, drawPlannedThreats, clearPlannedThreats,
  drawMateSequence, clearMateSequence,
  drawTacticSequence, clearTacticSequence,
  drawPieceHint, clearPieceHint,
  drawBlunderMark, showBlunderMarks, clearBlunderMarks, createOverlayController,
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

test('overlay drawMateSequence/clearMateSequence: dimmed numbered arrows, green user vs slate dashed opp, flip-aware, reducedMotion, and 5-layer isolation', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;

  const seq = {
    mateIn: 3,
    steps: [
      { ply: 1, side: 'user', from: 'd1', to: 'd8', promotion: null, san: 'Qxd8+', uci: 'd1d8', opacity: 1 },
      { ply: 2, side: 'opp', from: 'b8', to: 'd8', promotion: null, san: 'Qxd8', uci: 'b8d8', opacity: 0.55 },
      { ply: 3, side: 'user', from: 'e2', to: 'e8', promotion: null, san: 'Re8+', uci: 'e2e8', opacity: 0.42 },
      { ply: 4, side: 'opp', from: 'd8', to: 'e8', promotion: null, san: 'Qxe8', uci: 'd8e8', opacity: 0.32 },
      { ply: 5, side: 'user', from: 'e1', to: 'e8', promotion: null, san: 'Rxe8#', uci: 'e1e8', opacity: 0.24 },
    ],
  };

  // Coexistence of all 5 independent layers inside one <svg data-chessmate-overlay>
  updateArrow(board, { from: 'd1', to: 'd8' }, doc);
  showBlunderMarks(board, { kind: 'opp', square: 'b8' }, doc, { setTimer: () => 1, clearTimer: () => {} });
  drawThreats(board, [{ kind: 'hanging', from: 'b4', to: 'c3' }], doc);
  drawPlannedThreats(board, [{ kind: 'fork', from: 'c7', to: 'd5' }], doc);
  const svg = drawMateSequence(board, seq, doc);

  assert.equal(svg.children.length, 5, 'all 5 layers live in separate <g> elements');
  const layer = svg.querySelector('[data-chessmate-mate-seq]');
  assert.ok(layer && layer.attrs['pointer-events'] === 'none');
  assert.equal(layer.children.length, 5);

  // Step 1 renders badge '1' (no duplicate arrow) and pulses when reducedMotion is false
  const step1 = layer.children[0];
  assert.equal(step1.attrs['data-chessmate-mate-step'], '1');
  assert.equal(step1.attrs['data-chessmate-mate-side'], 'user');
  assert.equal(step1.children[0].tag, 'circle');
  assert.equal(step1.children[0].attrs['data-chessmate-mate-circle'], '1');
  assert.ok(step1.children[0].children.some((c) => c.tag === 'animate'), 'step 1 badge pulses when motion allowed');
  assert.equal(step1.children[1].tag, 'text');
  assert.equal(step1.children[1].textContent, '1');

  // Step 2 (opp): dimmed slate dashed arrow + circle '2'
  const step2 = layer.children[1];
  assert.equal(step2.attrs['data-chessmate-mate-step'], '2');
  assert.equal(step2.attrs['data-chessmate-mate-side'], 'opp');
  assert.equal(step2.attrs.opacity, '0.55');
  assert.equal(step2.children[0].tag, 'line');
  assert.equal(step2.children[0].attrs.stroke, '#94a3b8');
  assert.ok(step2.children[0].attrs['stroke-dasharray'], 'opponent reply arrow is dashed');
  assert.equal(step2.children[1].tag, 'polygon');
  assert.equal(step2.children[2].tag, 'circle');
  assert.equal(step2.children[3].textContent, '2');

  // Step 3 (user): dimmed green solid arrow + circle '3', opacity strictly dimmer than step 2
  const step3 = layer.children[2];
  assert.equal(step3.attrs['data-chessmate-mate-step'], '3');
  assert.equal(step3.attrs['data-chessmate-mate-side'], 'user');
  assert.equal(step3.attrs.opacity, '0.42');
  assert.equal(step3.children[0].attrs.stroke, '#2f9e44');
  assert.equal(step3.children[0].attrs['stroke-dasharray'], undefined);
  assert.equal(step3.children[3].textContent, '3');

  // Progressive dimming across plies 2..5
  assert.ok(Number(layer.children[4].attrs.opacity) < Number(layer.children[3].attrs.opacity));
  assert.ok(Number(layer.children[3].attrs.opacity) < Number(layer.children[2].attrs.opacity));
  assert.ok(Number(layer.children[2].attrs.opacity) < Number(layer.children[1].attrs.opacity));

  // Clearing the other 4 layers preserves mate-seq
  removeArrow(board);
  clearBlunderMarks(board);
  clearThreats(board);
  clearPlannedThreats(board);
  assert.equal(findOverlay(board).children.length, 1);
  assert.ok(findOverlay(board).querySelector('[data-chessmate-mate-seq]'));

  // Flipped orientation & reducedMotion via createOverlayController
  const ctrl = createOverlayController(board, doc);
  const unflippedBadgeCy = Number(step1.children[0].attrs.cy);
  const unflippedStep2Y1 = Number(step2.children[0].attrs.y1);
  ctrl.drawMateSequence(seq, true, { reducedMotion: true });
  const flippedLayer = findOverlay(board).querySelector('[data-chessmate-mate-seq]');
  assert.notEqual(Number(flippedLayer.children[0].children[0].attrs.cy), unflippedBadgeCy);
  assert.notEqual(Number(flippedLayer.children[1].children[0].attrs.y1), unflippedStep2Y1);
  assert.equal(flippedLayer.children[0].children[0].children.length, 0, 'reducedMotion suppresses pulse animation');

  // Empty/null clears mate-seq and removes overlay svg when last layer
  ctrl.drawMateSequence(null);
  assert.equal(findOverlay(board), null);

  // controller.clear() wipes all 5 layers at once
  ctrl.updateArrow({ from: 'd1', to: 'd8' });
  ctrl.showBlunderMarks({ kind: 'opp', square: 'b8' }, { setTimer: () => 1, clearTimer: () => {} });
  ctrl.drawThreats([{ kind: 'hanging', from: 'b4', to: 'c3' }]);
  ctrl.drawPlannedThreats([{ kind: 'fork', from: 'c7', to: 'd5' }]);
  ctrl.drawMateSequence(seq);
  assert.equal(findOverlay(board).children.length, 5);
  ctrl.clear();
  assert.equal(findOverlay(board), null);
});

test('overlay drawPieceHint/clearPieceHint: emerald origin ring only (no arrow/dest), flip-aware, reducedMotion, and 6-layer isolation', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;

  // Coexistence across all 6 independent SVG layers
  updateArrow(board, { from: 'g1', to: 'f3' }, doc);
  showBlunderMarks(board, { kind: 'opp', square: 'd5' }, doc, { setTimer: () => 1, clearTimer: () => {} });
  drawThreats(board, [{ kind: 'hanging', from: 'b4', to: 'c3' }], doc);
  drawPlannedThreats(board, [{ kind: 'fork', from: 'c7', to: 'd5' }], doc);
  drawMateSequence(board, {
    mateIn: 1,
    steps: [{ ply: 1, side: 'user', from: 'g1', to: 'f3', san: 'Nf3#', uci: 'g1f3', opacity: 1 }],
  }, doc);
  const svg = drawPieceHint(board, 'g1', doc);

  assert.equal(svg.children.length, 6, 'all 6 layers live in separate <g> elements');
  const layer = svg.querySelector('[data-chessmate-piece-hint]');
  assert.ok(layer && layer.attrs['pointer-events'] === 'none');
  assert.equal(layer.attrs['data-chessmate-piece-square'], 'g1');

  // Renders ONLY origin square rect + emerald highlight ring circle (zero line/polygon arrow elements!)
  assert.equal(layer.children.length, 2);
  const rect = layer.children[0];
  const ring = layer.children[1];
  assert.equal(rect.tag, 'rect');
  assert.equal(ring.tag, 'circle');
  assert.equal(ring.attrs.stroke, '#10b981');
  assert.equal(ring.attrs.fill, 'none');
  assert.ok(ring.children.some((c) => c.tag === 'animate'), 'ring pulses subtly when motion allowed');
  const g1Center = squareCenter('g1', 'w');
  assert.equal(Number(ring.attrs.cx), g1Center.x);
  assert.equal(Number(ring.attrs.cy), g1Center.y);

  // Removing other 5 layers leaves piece-hint intact
  removeArrow(board);
  clearBlunderMarks(board);
  clearThreats(board);
  clearPlannedThreats(board);
  clearMateSequence(board);
  assert.equal(findOverlay(board).children.length, 1);
  assert.ok(findOverlay(board).querySelector('[data-chessmate-piece-hint]'));

  // Flip-aware & reducedMotion via createOverlayController (also accepts { from: 'g1' } object)
  const ctrl = createOverlayController(board, doc);
  ctrl.drawPieceHint({ from: 'g1', to: 'f3' }, true, { reducedMotion: true });
  const flippedLayer = findOverlay(board).querySelector('[data-chessmate-piece-hint]');
  const g1Flipped = squareCenter('g1', 'b');
  assert.equal(Number(flippedLayer.children[1].attrs.cx), g1Flipped.x);
  assert.equal(Number(flippedLayer.children[1].attrs.cy), g1Flipped.y);
  assert.equal(flippedLayer.children[1].children.length, 0, 'reducedMotion suppresses pulse');

  // Invalid/null square clears cleanly and removes SVG when last layer
  assert.equal(ctrl.drawPieceHint('z9'), null);
  assert.equal(findOverlay(board), null);
  clearPieceHint(board); // safe repeatedly
  assert.equal(findOverlay(board), null);

  // controller.clear() wipes all 6 layers at once
  ctrl.updateArrow({ from: 'g1', to: 'f3' });
  ctrl.showBlunderMarks({ kind: 'user', square: 'e4' }, { setTimer: () => 1, clearTimer: () => {} });
  ctrl.drawThreats([{ kind: 'hanging', from: 'b4', to: 'c3' }]);
  ctrl.drawPlannedThreats([{ kind: 'fork', from: 'c7', to: 'd5' }]);
  ctrl.drawMateSequence({ mateIn: 1, steps: [{ ply: 1, side: 'user', from: 'g1', to: 'f3', san: 'Nf3#', uci: 'g1f3', opacity: 1 }] });
  ctrl.drawPieceHint('g1');
  assert.equal(findOverlay(board).children.length, 6);
  ctrl.clear();
  assert.equal(findOverlay(board), null);
});

test('overlay drawBlunderMark supports severity: soft_blunder for user & opp (flip-aware, pointer-events none, reducedMotion, 6-layer isolated)', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;
  const timers = [];
  const timerOpts = { setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} };

  // User soft blunder: amber square + dashed border + round ? badge
  drawBlunderMark(board, { kind: 'user', severity: 'soft_blunder', square: 'd3' }, doc, timerOpts);
  let layer = findOverlay(board).querySelector('[data-chessmate-marks]');
  assert.ok(layer && layer.attrs['pointer-events'] === 'none');
  assert.equal(layer.attrs['data-chessmate-marks'], 'user_soft');
  assert.equal(layer.attrs['data-chessmate-severity'], 'soft_blunder');
  assert.equal(layer.children[0].attrs.fill, '#f59f00');
  assert.ok(layer.children[0].attrs['stroke-dasharray']);
  assert.equal(layer.children[1].tag, 'circle');
  assert.equal(layer.children[2].textContent, '?');
  const unflippedX = Number(layer.children[0].attrs.x);

  // Flipped opponent soft blunder: soft teal tint + dashed teal ring + diamond ?! badge
  const ctrl = createOverlayController(board, doc);
  ctrl.drawBlunderMark({ kind: 'opp', severity: 'soft_blunder', square: 'd3' }, true, { ...timerOpts, reducedMotion: true });
  layer = findOverlay(board).querySelector('[data-chessmate-marks]');
  assert.equal(layer.attrs['data-chessmate-marks'], 'opp_soft');
  assert.equal(layer.attrs['data-chessmate-severity'], 'soft_blunder');
  assert.notEqual(Number(layer.children[0].attrs.x), unflippedX);
  assert.equal(layer.children[0].attrs.fill, '#20c997');
  assert.ok(layer.children[1].attrs['stroke-dasharray']);
  assert.equal(layer.children[2].tag, 'polygon');
  assert.equal(layer.children[3].textContent, '?!');
  const animCount = (n) => n.children.reduce((acc, c) => acc + (/^animate/.test(c.tag) ? 1 : 0) + animCount(c), 0);
  assert.equal(animCount(layer), 0, 'reducedMotion drops animations');

  clearBlunderMarks(board);
  assert.equal(findOverlay(board), null);
});

test('overlay drawTacticSequence/clearTacticSequence: amber solid user arrows, slate dashed opp arrows, rounded-square badges, flip-aware, reducedMotion, and 7-layer isolation', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;
  const seq = {
    gain: 5,
    summary: 'Tactic +5',
    lineText: '1. Nc7+ Ke7 2. Nxa8',
    steps: [
      { ply: 1, side: 'user', from: 'd5', to: 'c7', promotion: null, san: 'Nc7+', uci: 'd5c7', opacity: 1 },
      { ply: 2, side: 'opp', from: 'e8', to: 'e7', promotion: null, san: 'Ke7', uci: 'e8e7', opacity: 0.55 },
      { ply: 3, side: 'user', from: 'c7', to: 'a8', promotion: null, san: 'Nxa8', uci: 'c7a8', opacity: 0.42 },
    ],
  };

  // Coexistence across all 7 independent SVG layers
  updateArrow(board, { from: 'd5', to: 'c7' }, doc);
  showBlunderMarks(board, { kind: 'opp', square: 'e8' }, doc, { setTimer: () => 1, clearTimer: () => {} });
  drawThreats(board, [{ kind: 'hanging', from: 'b4', to: 'c3' }], doc);
  drawPlannedThreats(board, [{ kind: 'fork', from: 'd5', to: 'c7' }], doc);
  drawMateSequence(board, { mateIn: 1, steps: [{ ply: 1, side: 'user', from: 'd1', to: 'h5', san: 'Qh5#', uci: 'd1h5', opacity: 1 }] }, doc);
  drawPieceHint(board, 'd5', doc);
  const svg = drawTacticSequence(board, seq, doc);

  assert.equal(svg.children.length, 7, 'all 7 layers live in separate <g> elements');
  const layer = svg.querySelector('[data-chessmate-tactic-seq]');
  assert.ok(layer && layer.attrs['pointer-events'] === 'none');
  assert.equal(layer.children.length, 3);

  // Step 1 renders rounded square <rect> badge '1' in amber (#d97706) (distinct from green circle mate badges)
  const step1 = layer.children[0];
  assert.equal(step1.attrs['data-chessmate-tactic-step'], '1');
  assert.equal(step1.attrs['data-chessmate-tactic-side'], 'user');
  assert.equal(step1.children[0].tag, 'rect');
  assert.equal(step1.children[0].attrs['data-chessmate-tactic-marker'], '1');
  assert.equal(step1.children[0].attrs.fill, '#d97706');
  assert.ok(step1.children[0].children.some((c) => c.tag === 'animate'), 'step 1 badge pulses gently when motion allowed');
  assert.equal(step1.children[1].textContent, '1');

  // Step 2 (opp): dimmed slate dashed arrow (#94a3b8) + slate rounded-square badge '2'
  const step2 = layer.children[1];
  assert.equal(step2.attrs['data-chessmate-tactic-step'], '2');
  assert.equal(step2.attrs['data-chessmate-tactic-side'], 'opp');
  assert.equal(step2.attrs.opacity, '0.55');
  assert.equal(step2.children[0].tag, 'line');
  assert.equal(step2.children[0].attrs.stroke, '#94a3b8');
  assert.ok(step2.children[0].attrs['stroke-dasharray']);
  assert.equal(step2.children[2].tag, 'rect');
  assert.equal(step2.children[2].attrs.fill, '#475569');
  assert.equal(step2.children[3].textContent, '2');

  // Step 3 (user): dimmed amber solid arrow (#f59e0b) + amber rounded-square badge '3', dimmer than step 2
  const step3 = layer.children[2];
  assert.equal(step3.attrs['data-chessmate-tactic-step'], '3');
  assert.equal(step3.attrs['data-chessmate-tactic-side'], 'user');
  assert.equal(step3.attrs.opacity, '0.42');
  assert.equal(step3.children[0].attrs.stroke, '#f59e0b');
  assert.equal(step3.children[0].attrs['stroke-dasharray'], undefined);
  assert.equal(step3.children[2].tag, 'rect');
  assert.equal(step3.children[2].attrs.fill, '#d97706');
  assert.equal(step3.children[3].textContent, '3');

  // Removing other 6 layers leaves tactic-seq intact
  removeArrow(board);
  clearBlunderMarks(board);
  clearThreats(board);
  clearPlannedThreats(board);
  clearMateSequence(board);
  clearPieceHint(board);
  assert.equal(findOverlay(board).children.length, 1);
  assert.ok(findOverlay(board).querySelector('[data-chessmate-tactic-seq]'));

  // Flipped orientation & reducedMotion via createOverlayController
  const ctrl = createOverlayController(board, doc);
  const unflippedBadgeY = Number(step1.children[0].attrs.y);
  const unflippedStep2Y1 = Number(step2.children[0].attrs.y1);
  ctrl.drawTacticSequence(seq, true, { reducedMotion: true });
  const flippedLayer = findOverlay(board).querySelector('[data-chessmate-tactic-seq]');
  assert.notEqual(Number(flippedLayer.children[0].children[0].attrs.y), unflippedBadgeY);
  assert.notEqual(Number(flippedLayer.children[1].children[0].attrs.y1), unflippedStep2Y1);
  assert.equal(flippedLayer.children[0].children[0].children.length, 0, 'reducedMotion suppresses pulse animation');

  // Null/empty clears tactic-seq and removes SVG when last layer
  ctrl.drawTacticSequence(null);
  assert.equal(findOverlay(board), null);

  // controller.clear() wipes all 7 layers at once
  ctrl.updateArrow({ from: 'd5', to: 'c7' });
  ctrl.showBlunderMarks({ kind: 'opp', square: 'e8' }, { setTimer: () => 1, clearTimer: () => {} });
  ctrl.drawThreats([{ kind: 'hanging', from: 'b4', to: 'c3' }]);
  ctrl.drawPlannedThreats([{ kind: 'fork', from: 'd5', to: 'c7' }]);
  ctrl.drawMateSequence({ mateIn: 1, steps: [{ ply: 1, side: 'user', from: 'd1', to: 'h5', san: 'Qh5#', uci: 'd1h5', opacity: 1 }] });
  ctrl.drawPieceHint('d5');
  ctrl.drawTacticSequence(seq);
  assert.equal(findOverlay(board).children.length, 7);
  ctrl.clear();
  assert.equal(findOverlay(board), null);
});


