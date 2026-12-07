import test from 'node:test';
import assert from 'node:assert/strict';
import {
  squareCenter, arrowGeometry, createOverlay, updateArrow, removeArrow, findOverlay,
  drawThreats, clearThreats, drawPlannedThreats, clearPlannedThreats,
  drawMateSequence, clearMateSequence,
  drawTacticSequence, clearTacticSequence,
  drawPieceHint, clearPieceHint,
  drawVisionBranches, clearVisionBranches,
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

test('overlay drawVisionBranches/clearVisionBranches: likelihood tiers, outcome colors, opp dashed vs user solid, highlightBranch spotlight, flip-aware, reducedMotion, and 8-layer isolation', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;
  const branches = [
    {
      branch: 1,
      tier: 1,
      outcomeTier: 'winning',
      color: '#10b981',
      badgeFill: '#059669',
      badgeStroke: '#fbbf24',
      steps: [
        { ply: 1, side: 'opp', from: 'b8', to: 'c6', uci: 'b8c6', san: 'Nc6', opacity: 0.80, strokeWidth: 2.8 },
        { ply: 2, side: 'user', from: 'f1', to: 'b5', uci: 'f1b5', san: 'Bb5', opacity: 0.68, strokeWidth: 2.4 },
        { ply: 3, side: 'opp', from: 'a7', to: 'a6', uci: 'a7a6', san: 'a6', opacity: 0.55, strokeWidth: 2.8 },
      ],
    },
    {
      branch: 2,
      tier: 2,
      outcomeTier: 'steady',
      color: '#06b6d4',
      badgeFill: '#0284c7',
      badgeStroke: '#bae6fd',
      steps: [
        { ply: 1, side: 'opp', from: 'd7', to: 'd5', uci: 'd7d5', san: 'd5', opacity: 0.50, strokeWidth: 2.0 },
        { ply: 2, side: 'user', from: 'e4', to: 'd5', uci: 'e4d5', san: 'exd5', opacity: 0.41, strokeWidth: 1.7 },
        { ply: 3, side: 'opp', from: 'd8', to: 'd5', uci: 'd8d5', san: 'Qxd5', opacity: 0.32, strokeWidth: 2.0 },
      ],
    },
    {
      branch: 3,
      tier: 3,
      outcomeTier: 'counterplay',
      color: '#f43f5e',
      badgeFill: '#e11d48',
      badgeStroke: '#fb923c',
      steps: [
        { ply: 1, side: 'opp', from: 'f8', to: 'c5', uci: 'f8c5', san: 'Bc5', opacity: 0.30, strokeWidth: 1.35 },
        { ply: 2, side: 'user', from: 'c2', to: 'c3', uci: 'c2c3', san: 'c3', opacity: 0.25, strokeWidth: 1.2 },
        { ply: 3, side: 'opp', from: 'g8', to: 'f6', uci: 'g8f6', san: 'Nf6', opacity: 0.20, strokeWidth: 1.35 },
      ],
    },
  ];

  updateArrow(board, { from: 'e2', to: 'e4' }, doc);
  showBlunderMarks(board, { kind: 'opp', square: 'd7' }, doc, { setTimer: () => 1, clearTimer: () => {} });
  drawThreats(board, [{ kind: 'hanging', from: 'b4', to: 'c3' }], doc);
  drawPlannedThreats(board, [{ kind: 'fork', from: 'd5', to: 'c7' }], doc);
  drawMateSequence(board, { mateIn: 1, steps: [{ ply: 1, side: 'user', from: 'd1', to: 'h5', san: 'Qh5#', uci: 'd1h5', opacity: 1 }] }, doc);
  drawTacticSequence(board, { gain: 3, steps: [{ ply: 1, side: 'user', from: 'c3', to: 'd5', san: 'Nd5', uci: 'c3d5', opacity: 1 }] }, doc);
  drawPieceHint(board, 'e2', doc);
  const svg = drawVisionBranches(board, branches, doc);

  assert.equal(svg.children.length, 8, 'all 8 layers live in independent <g> elements');
  const layer = svg.querySelector('[data-chessmate-vision]');
  assert.ok(layer && layer.attrs['pointer-events'] === 'none');
  assert.equal(layer.children.length, 3);
  // Paint order without highlight: 3, 2, 1 so branch #1 sits on top
  assert.deepEqual(layer.children.map((g) => g.attrs['data-chessmate-vision-branch']), ['3', '2', '1']);

  const findBranch = (l, n) => l.children.find((g) => g.attrs['data-chessmate-vision-branch'] === String(n));
  const g1 = findBranch(layer, 1);
  const g2 = findBranch(layer, 2);
  const g3 = findBranch(layer, 3);
  assert.equal(g1.attrs['data-chessmate-vision-outcome'], 'winning');
  assert.equal(g2.attrs['data-chessmate-vision-outcome'], 'steady');
  assert.equal(g3.attrs['data-chessmate-vision-outcome'], 'counterplay');

  // Side styling & progressive opacity & tier stroke width
  const s1_1 = g1.children[0];
  const s1_2 = g1.children[1];
  const s1_3 = g1.children[2];
  assert.equal(s1_1.attrs['data-chessmate-vision-side'], 'opp');
  assert.equal(s1_2.attrs['data-chessmate-vision-side'], 'user');
  assert.equal(s1_3.attrs['data-chessmate-vision-side'], 'opp');
  assert.ok(s1_1.children[0].attrs['stroke-dasharray'], 'opp move is dashed');
  assert.equal(s1_2.children[0].attrs['stroke-dasharray'], undefined, 'user follow-up is solid');
  assert.ok(s1_3.children[0].attrs['stroke-dasharray'], 'opp followup is dashed');
  assert.equal(s1_1.attrs.opacity, '0.8');
  assert.equal(s1_3.attrs.opacity, '0.55');
  assert.equal(s1_1.children[0].attrs.stroke, '#10b981');
  assert.equal(g2.children[0].children[0].attrs.stroke, '#06b6d4');
  assert.equal(g3.children[0].children[0].attrs.stroke, '#f43f5e');
  assert.ok(Number(s1_1.children[0].attrs['stroke-width']) > Number(g2.children[0].children[0].attrs['stroke-width']));
  assert.ok(Number(g2.children[0].children[0].attrs['stroke-width']) > Number(g3.children[0].children[0].attrs['stroke-width']));

  // Branch badge circles + #1 pulse animation
  const b1 = g1.querySelector('[data-chessmate-vision-marker]');
  const b2 = g2.querySelector('[data-chessmate-vision-marker]');
  assert.ok(b1 && b2);
  assert.equal(b1.attrs['data-chessmate-vision-marker'], '1');
  assert.equal(b2.attrs['data-chessmate-vision-marker'], '2');
  assert.ok(b1.children.some((c) => c.tag === 'animate'), 'branch #1 badge gently pulses');
  assert.equal(b2.children.length, 0);

  // Removing all 7 other layers preserves vision
  removeArrow(board);
  clearBlunderMarks(board);
  clearThreats(board);
  clearPlannedThreats(board);
  clearMateSequence(board);
  clearTacticSequence(board);
  clearPieceHint(board);
  assert.equal(findOverlay(board).children.length, 1);
  assert.ok(findOverlay(board).querySelector('[data-chessmate-vision]'));

  // highlightBranch spotlights branch #2 and dims #1 & #3; reducedMotion drops animations; flip shifts geometry
  const ctrl = createOverlayController(board, doc);
  const unflippedX1 = Number(s1_1.children[0].attrs.x1);
  ctrl.drawVisionBranches(branches, true, { highlightBranch: 2, reducedMotion: true });
  const hlLayer = findOverlay(board).querySelector('[data-chessmate-vision]');
  assert.equal(hlLayer.attrs['data-chessmate-vision-highlight'], '2');
  assert.equal(hlLayer.children[hlLayer.children.length - 1].attrs['data-chessmate-vision-branch'], '2', 'highlighted branch painted on top');
  const hl2 = findBranch(hlLayer, 2);
  const dim1 = findBranch(hlLayer, 1);
  const dim3 = findBranch(hlLayer, 3);
  assert.equal(hl2.attrs['data-chessmate-vision-highlighted'], 'true');
  assert.equal(dim1.attrs['data-chessmate-vision-dimmed'], 'true');
  assert.equal(dim3.attrs['data-chessmate-vision-dimmed'], 'true');
  assert.ok(Number(hl2.children[0].attrs.opacity) >= 0.9);
  assert.ok(Number(dim1.children[0].attrs.opacity) < 0.3);
  assert.notEqual(Number(dim1.children[0].attrs.x1), unflippedX1, 'flipped board rotates coordinates');
  assert.equal(hl2.querySelector('[data-chessmate-vision-marker]').children.length, 0, 'reducedMotion drops animate on highlighted badge');

  // ctrl.clear() wipes all 8 layers
  ctrl.updateArrow({ from: 'e2', to: 'e4' });
  ctrl.drawVisionBranches(branches, false);
  assert.equal(findOverlay(board).children.length, 2);
  // Phase attribute: omitted when unspecified, 'vision' or 'plan' when provided
  assert.equal(findOverlay(board).querySelector('[data-chessmate-vision]').attrs['data-chessmate-vision-phase'], undefined);
  ctrl.drawVisionBranches(branches, false, { phase: 'plan' });
  assert.equal(findOverlay(board).querySelector('[data-chessmate-vision]').attrs['data-chessmate-vision-phase'], 'plan');
  ctrl.drawVisionBranches(branches, false, { phase: 'vision' });
  assert.equal(findOverlay(board).querySelector('[data-chessmate-vision]').attrs['data-chessmate-vision-phase'], 'vision');

  ctrl.clear();
  assert.equal(findOverlay(board), null);
});

test('overlay drawVisionBranches (issue #98): 2-ply opp(dashed)->user(solid) arrows, single branch badge, and 2-ply hover-spotlight', () => {
  const board = el('wc-chess-board');
  board.ownerDocument = doc;
  const twoPlyBranches = [
    {
      branch: 1,
      tier: 1,
      outcomeTier: 'steady',
      color: '#06b6d4',
      badgeFill: '#0284c7',
      badgeStroke: '#bae6fd',
      steps: [
        { ply: 1, side: 'opp', from: 'b8', to: 'c6', uci: 'b8c6', san: 'Nc6', opacity: 0.80, strokeWidth: 2.8 },
        { ply: 2, side: 'user', from: 'f1', to: 'b5', uci: 'f1b5', san: 'Bb5', opacity: 0.55, strokeWidth: 2.4 },
      ],
    },
    {
      branch: 2,
      tier: 2,
      outcomeTier: 'winning',
      color: '#10b981',
      badgeFill: '#059669',
      badgeStroke: '#fbbf24',
      steps: [
        { ply: 1, side: 'opp', from: 'd7', to: 'd5', uci: 'd7d5', san: 'd5', opacity: 0.50, strokeWidth: 2.0 },
        { ply: 2, side: 'user', from: 'e4', to: 'd5', uci: 'e4d5', san: 'exd5', opacity: 0.32, strokeWidth: 1.7 },
      ],
    },
  ];

  const svg = drawVisionBranches(board, twoPlyBranches, doc, { phase: 'vision' });
  const layer = svg.querySelector('[data-chessmate-vision]');
  assert.equal(layer.attrs['pointer-events'], 'none');
  assert.equal(layer.children.length, 2);

  const b1 = layer.children.find((g) => g.attrs['data-chessmate-vision-branch'] === '1');
  const b2 = layer.children.find((g) => g.attrs['data-chessmate-vision-branch'] === '2');
  assert.equal(b1.children.length, 2);
  assert.equal(b2.children.length, 2);
  assert.equal(b1.children[0].attrs['data-chessmate-vision-side'], 'opp');
  assert.ok(b1.children[0].children[0].attrs['stroke-dasharray'], 'opp move rendered dashed');
  assert.equal(b1.children[0].attrs.opacity, '0.8');
  assert.ok(b1.children[0].querySelector('[data-chessmate-vision-marker]'), 'branch badge placed on ply 1');
  assert.equal(b1.children[1].attrs['data-chessmate-vision-side'], 'user');
  assert.equal(b1.children[1].children[0].attrs['stroke-dasharray'], undefined, 'user reply rendered solid');
  assert.equal(b1.children[1].attrs.opacity, '0.55');
  assert.equal(b1.children[1].querySelector('[data-chessmate-vision-marker]'), null, 'no duplicate badge on ply 2');

  // Spotlight branch #2 illuminates both its opp dashed and user solid arrows while dimming branch #1
  drawVisionBranches(board, twoPlyBranches, doc, { highlightBranch: 2, flipped: true, reducedMotion: true, phase: 'plan' });
  const hl = findOverlay(board).querySelector('[data-chessmate-vision]');
  assert.equal(hl.attrs['data-chessmate-vision-phase'], 'plan');
  assert.equal(hl.attrs['data-chessmate-vision-highlight'], '2');
  const hlB2 = hl.children.find((g) => g.attrs['data-chessmate-vision-branch'] === '2');
  const dimB1 = hl.children.find((g) => g.attrs['data-chessmate-vision-branch'] === '1');
  assert.equal(hl.children[hl.children.length - 1], hlB2, 'spotlighted 2-ply pair painted on top');
  assert.ok(Number(hlB2.children[0].attrs.opacity) >= 0.9, 'spotlight opp dashed arrow boosted');
  assert.ok(Number(hlB2.children[1].attrs.opacity) >= 0.85, 'spotlight user solid arrow boosted');
  assert.ok(Number(dimB1.children[0].attrs.opacity) < 0.3 && Number(dimB1.children[1].attrs.opacity) < 0.2);
  assert.equal(hlB2.querySelector('[data-chessmate-vision-marker]').children.length, 0, 'reducedMotion drops badge animation');
  clearVisionBranches(board);
  assert.equal(findOverlay(board), null);
});



