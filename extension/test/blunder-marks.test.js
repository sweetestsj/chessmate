import test from 'node:test';
import assert from 'node:assert/strict';
import { blunderMarkShapes, squareBox, showBlunderMarks, clearBlunderMarks, updateArrow, removeArrow, findOverlay, prefersReducedMotion } from '../src/overlay.js';
import { createPanel } from '../src/panel.js';

function mk(tag) {
  const n = { tag, attrs: {}, children: [], parentNode: null, style: {}, className: '',
    setAttribute(k, v) { n.attrs[k] = v; }, hasAttribute(k) { return k in n.attrs; },
    appendChild(c) { c.parentNode = n; n.children.push(c); return c; },
    removeChild(c) { n.children.splice(n.children.indexOf(c), 1); c.parentNode = null; return c; },
    get firstChild() { return n.children[0] || null; } };
  return n;
}
function setup(cls = 'board') {
  const doc = { createElementNS: (_, t) => mk(t), defaultView: { matchMedia: () => ({ matches: false }) } };
  const board = mk('board'); board.className = cls; board.ownerDocument = doc;
  board.querySelector = () => board.children.find((c) => 'data-chessmate-overlay' in c.attrs) || null;
  return { doc, board };
}
const walk = (n, f) => { f(n); n.children?.forEach((c) => walk(c, f)); };

test('squareBox is flip aware and inside the 0-100 viewBox', () => {
  const w = squareBox('h8', 'w'), b = squareBox('h8', 'b');
  assert.ok(w.cx > 90 && w.cy < 10); assert.ok(b.cx < 10 && b.cy > 90);
  assert.equal(squareBox('z9'), null);
});

test('user and opponent marks differ in colour AND shape/icon/animation', () => {
  const u = blunderMarkShapes('user', 'e4'), o = blunderMarkShapes('opp', 'e4');
  const tags = (m) => m.shapes.map((s) => s.tag).sort().join(',');
  const text = (m) => m.shapes.filter((s) => s.text).map((s) => s.text).join('');
  const fills = (m) => new Set(m.shapes.flatMap((s) => [s.attrs.fill, s.attrs.stroke]).filter((c) => c && c !== 'none' && c !== '#ffffff'));
  assert.equal(text(u), '??'); assert.equal(text(o), '!');
  assert.ok(u.shapes.some((s) => s.tag === 'circle') && !u.shapes.some((s) => s.tag === 'polygon'), 'user badge is a circle');
  assert.ok(o.shapes.some((s) => s.tag === 'polygon'), 'opponent badge is a diamond');
  assert.notEqual(tags(u), tags(o));
  assert.ok(![...fills(u)].some((c) => fills(o).has(c) && ['#1fbf4d', '#d6001c', '#ff4d00', '#e03131'].includes(c)), 'palettes differ');
  const anims = (m) => JSON.stringify(m.shapes.flatMap((s) => s.anims.map((a) => [a.tag, a.attrs.attributeName])));
  assert.notEqual(anims(u), anims(o)); // shake (transform) vs pulse (r)
});

test('reduced motion: no animation elements, shapes still differ', () => {
  const u = blunderMarkShapes('user', 'e4', 'w', { animate: false }), o = blunderMarkShapes('opp', 'e4', 'w', { animate: false });
  for (const m of [u, o]) { assert.equal(m.fade.length, 0); assert.ok(m.shapes.every((s) => s.anims.length === 0)); }
  assert.notEqual(JSON.stringify(u.shapes), JSON.stringify(o.shapes));
  const { doc, board } = setup();
  showBlunderMarks(board, { kind: 'user', square: 'e4' }, doc, { reducedMotion: true, setTimer: () => 1 });
  let animEls = 0; walk(board, (n) => { if (/^animate/.test(n.tag)) animEls++; });
  assert.equal(animEls, 0);
  assert.equal(prefersReducedMotion({ defaultView: { matchMedia: () => ({ matches: true }) } }), true);
  assert.equal(prefersReducedMotion({}), false);
});

test('marks drawn on destination square, flipped board mirrors, pointer-events none, replaced not stacked', () => {
  const { doc, board } = setup();
  const timers = [];
  const o = { setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimer: () => {} };
  const svg = showBlunderMarks(board, { kind: 'user', square: 'e4' }, doc, o);
  assert.match(svg.attrs.style, /pointer-events:none/);
  const rectW = svg.children[0].children[0].attrs.x;
  showBlunderMarks(board, { kind: 'opp', square: 'e4' }, doc, o);
  assert.equal(svg.children.length, 1);
  assert.equal(svg.children[0].attrs['data-chessmate-marks'], 'opp');
  board.className = 'board flipped';
  showBlunderMarks(board, { kind: 'user', square: 'e4' }, doc, o);
  assert.notEqual(svg.children[0].children[0].attrs.x, rectW);
  assert.equal(timers.at(-1).ms, 8000);
});

test('auto-fade removes marks; arrow and marks coexist and clear independently', () => {
  const { doc, board } = setup();
  let fire; const o = { setTimer: (f) => { fire = f; return 1; }, clearTimer: () => {} };
  updateArrow(board, { from: 'e2', to: 'e4' }, doc);
  showBlunderMarks(board, { kind: 'opp', square: 'e4' }, doc, o);
  const svg = findOverlay(board);
  assert.equal(svg.children.length, 2);
  updateArrow(board, { from: 'g1', to: 'f3' }, doc); // arrow replaced, marks kept
  assert.equal(svg.children.length, 2);
  removeArrow(board);
  assert.equal(findOverlay(board), svg, 'overlay stays while marks show');
  fire();
  assert.equal(findOverlay(board), null, 'faded: overlay removed');
  clearBlunderMarks(board); clearBlunderMarks(null); // idempotent
});

test('emphasised arrow: thicker, gold outline, pulse only without reduced motion', () => {
  const { doc, board } = setup();
  const norm = updateArrow(board, { from: 'e2', to: 'e4' }, doc).children[0];
  const nw = Number(norm.children[0].attrs['stroke-width']);
  const emph = updateArrow(board, { from: 'e2', to: 'e4' }, doc, { emphasis: true, reducedMotion: false }).children[0];
  assert.ok(Number(emph.children[0].attrs['stroke-width']) > nw);
  assert.ok(emph.children.some((c) => c.tag === 'animate'));
  const still = updateArrow(board, { from: 'e2', to: 'e4' }, doc, { emphasis: true, reducedMotion: true }).children[0];
  assert.ok(!still.children.some((c) => c.tag === 'animate'));
});

function pdoc() {
  const mkEl = (tag) => ({ tag, style: {}, children: [], _text: '', attrs: {}, listeners: {},
    set textContent(v) { this._text = v; this.children = []; }, get textContent() { return this._text + this.children.map((c) => c.textContent ?? c.data).join(''); },
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; },
    append(...c) { this.children.push(...c); }, addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.removed = true; } });
  const body = mkEl('body');
  return { body, defaultView: { innerWidth: 1400, innerHeight: 900 }, createElement: mkEl, createTextNode: (data) => ({ data }), querySelector: () => null };
}

test('panel banner: distinct user/opp styling, visible without a suggestion, survives clear(), hidden on null', () => {
  const doc = pdoc();
  const p = createPanel({ doc, getBoard: () => null });
  p.setBanner({ kind: 'user', text: 'Blunder: you lost ~4.5 pawns, better was Qxd5' });
  const root = doc.body.children[0];
  const banner = root.children.at(-1);
  assert.notEqual(root.style.display, 'none');
  assert.match(banner.textContent, /^⚠ Blunder: you lost/);
  assert.equal(banner.attrs.role, 'alert');
  const userStyle = { bg: banner.style.background, border: banner.style.border };
  p.setBanner({ kind: 'opp', text: 'Opponent blundered! Take the gain: Bxg5' });
  assert.match(banner.textContent, /^🎯 Opponent blundered/);
  assert.notEqual(banner.style.background, userStyle.bg);
  assert.notEqual(banner.style.border, userStyle.border); // solid vs dashed too
  p.thinking('e2e4'); p.clear();
  assert.notEqual(root.style.display, 'none', 'banner keeps the panel up');
  assert.match(banner.textContent, /Opponent blundered/);
  p.setBanner(null);
  assert.equal(root.style.display, 'none');
  p.thinking('e2e4'); p.setBanner({ kind: 'user', text: 'x' }); p.setBanner(null);
  assert.notEqual(root.style.display, 'none', 'suggestion still visible after banner removal');
  assert.equal(banner.style.display, 'none');
});

test('panel banner text is plain text, never markup', () => {
  const doc = pdoc(); const p = createPanel({ doc, getBoard: () => null });
  p.setBanner({ kind: 'user', text: '<img src=x onerror=alert(1)>' });
  assert.ok(doc.body.children[0].children.at(-1).textContent.includes('<img src=x'));
});

test('soft_blunder marks (user_soft & opp_soft) differ from hard blunders and each other in color, badge, border/ring, and animation', () => {
  const uHard = blunderMarkShapes('user', 'e4');
  const oHard = blunderMarkShapes('opp', 'e4');
  const uSoft = blunderMarkShapes('user', 'e4', 'w', { severity: 'soft_blunder' });
  const oSoft = blunderMarkShapes('opp', 'e4', 'w', { severity: 'soft_blunder' });
  const uSoftByKey = blunderMarkShapes('user_soft', 'e4');
  const oSoftByKey = blunderMarkShapes('opp_soft', 'e4');
  assert.deepEqual(uSoft.shapes, uSoftByKey.shapes);
  assert.deepEqual(oSoft.shapes, oSoftByKey.shapes);
  assert.equal(uSoft.severity, 'soft_blunder');
  assert.equal(uSoft.markKind, 'user_soft');
  assert.equal(oSoft.severity, 'soft_blunder');
  assert.equal(oSoft.markKind, 'opp_soft');

  const textOf = (m) => m.shapes.filter((s) => s.text).map((s) => s.text).join('');
  assert.equal(textOf(uHard), '??');
  assert.equal(textOf(uSoft), '?');
  assert.equal(textOf(oHard), '!');
  assert.equal(textOf(oSoft), '?!');

  // User soft blunder: amber square + dashed border + round ? badge, gentle fade-in (no shake animateTransform)
  const uSoftRect = uSoft.shapes.find((s) => s.tag === 'rect');
  const uSoftBadge = uSoft.shapes.find((s) => s.tag === 'circle');
  assert.equal(uSoftRect.attrs.fill, '#f59f00');
  assert.equal(uSoftRect.attrs.stroke, '#e67700');
  assert.ok(uSoftRect.attrs['stroke-dasharray'], 'user soft border is dashed');
  assert.ok(uSoftBadge && uSoftBadge.attrs.fill === '#e67700');
  assert.ok(!uSoft.shapes.some((s) => s.tag === 'polygon'));
  assert.ok(uSoft.shapes.every((s) => s.anims.every((a) => a.tag !== 'animateTransform')), 'user soft has no aggressive shake');

  // Opponent soft blunder: soft teal tint + dashed teal ring + diamond ?! badge, subtle pulse
  const oSoftRect = oSoft.shapes.find((s) => s.tag === 'rect');
  const oSoftRing = oSoft.shapes.find((s) => s.tag === 'circle');
  const oSoftDiamond = oSoft.shapes.find((s) => s.tag === 'polygon');
  assert.equal(oSoftRect.attrs.fill, '#20c997');
  assert.equal(oSoftRing.attrs.stroke, '#0ca678');
  assert.ok(oSoftRing.attrs['stroke-dasharray'], 'opp soft ring is dashed');
  assert.equal(oSoftDiamond.attrs.fill, '#0ca678');
  assert.ok(oSoftRing.anims.some((a) => a.tag === 'animate' && a.attrs.attributeName === 'r'));

  // Reduced motion drops all animations while keeping all 4 specs distinguishable
  const staticSpecs = [
    blunderMarkShapes('user', 'd5', 'b', { animate: false }),
    blunderMarkShapes('opp', 'd5', 'b', { animate: false }),
    blunderMarkShapes('user_soft', 'd5', 'b', { animate: false }),
    blunderMarkShapes('opp_soft', 'd5', 'b', { animate: false }),
  ];
  for (const m of staticSpecs) {
    assert.equal(m.fade.length, 0);
    assert.ok(m.shapes.every((s) => s.anims.length === 0));
  }
  assert.equal(new Set(staticSpecs.map((m) => JSON.stringify(m.shapes))).size, 4);
});

