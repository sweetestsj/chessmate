// SVG best-move arrow overlay. Geometry is pure (0-100 viewBox); DOM helpers take an
// injectable document so they can be tested without a browser.
import { orientation } from './board.js';

const NS = 'http://www.w3.org/2000/svg';

/** Square name ('e2') + orientation ('w'|'b') -> centre {x,y} in a 0-100 viewBox (y down). */
export function squareCenter(square, orient = 'w') {
  const m = /^([a-h])([1-8])$/.exec(square || '');
  if (!m) return null;
  const file = m[1].charCodeAt(0) - 97;
  const rank = Number(m[2]) - 1;
  const col = orient === 'b' ? 7 - file : file;
  const row = orient === 'b' ? rank : 7 - rank;
  return { x: col * 12.5 + 6.25, y: row * 12.5 + 6.25 };
}

/**
 * Arrow geometry from one square to another: a shaft ending at the head base plus a
 * triangular head. Knight moves are drawn as a straight line. Returns null if invalid/same.
 */
export function arrowGeometry(from, to, orient = 'w', opts = {}) {
  const a = squareCenter(from, orient), b = squareCenter(to, orient);
  if (!a || !b) return null;
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  const { width = 2.6, headLength = 5, headWidth = 6.4, startInset = 2 } = opts;
  const ux = dx / len, uy = dy / len;
  const px = -uy, py = ux;
  const start = { x: a.x + ux * startInset, y: a.y + uy * startInset };
  const base = { x: b.x - ux * headLength, y: b.y - uy * headLength };
  const f = (n) => Math.round(n * 1000) / 1000;
  const pt = (p) => `${f(p.x)},${f(p.y)}`;
  return {
    from: a, to: b, start, base, strokeWidth: width,
    head: [
      { x: base.x + px * headWidth / 2, y: base.y + py * headWidth / 2 },
      { x: b.x, y: b.y },
      { x: base.x - px * headWidth / 2, y: base.y - py * headWidth / 2 },
    ],
    headPoints: [
      { x: base.x + px * headWidth / 2, y: base.y + py * headWidth / 2 },
      b,
      { x: base.x - px * headWidth / 2, y: base.y - py * headWidth / 2 },
    ].map(pt).join(' '),
    line: { x1: f(start.x), y1: f(start.y), x2: f(base.x), y2: f(base.y) },
  };
}

const OVERLAY_ATTR = 'data-chessmate-overlay';

/** Find an existing overlay belonging to this board. */
export function findOverlay(boardEl) {
  return boardEl.querySelector ? boardEl.querySelector(`[${OVERLAY_ATTR}]`) : null;
}

/** Create (or return existing) overlay svg appended inside the board element. */
export function createOverlay(boardEl, doc = boardEl.ownerDocument) {
  const existing = findOverlay(boardEl);
  if (existing) return existing;
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute(OVERLAY_ATTR, '1');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  // Absolute 100% box => resizes with the board; never intercepts clicks.
  svg.setAttribute('style',
    'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:100;overflow:visible;');
  boardEl.appendChild(svg);
  return svg;
}

const HEATMAP_ATTR = 'data-chessmate-heatmap';
const ARROW_ATTR = 'data-chessmate-arrow';
const MARKS_ATTR = 'data-chessmate-marks';
const THREATS_ATTR = 'data-chessmate-threats';
const PLANNED_ATTR = 'data-chessmate-planned-threats';
const MATE_SEQ_ATTR = 'data-chessmate-mate-seq';
const TACTIC_SEQ_ATTR = 'data-chessmate-tactic-seq';
const PIECE_HINT_ATTR = 'data-chessmate-piece-hint';
const VISION_ATTR = 'data-chessmate-vision';

const hasAttr = (c, attr) => (c.hasAttribute ? c.hasAttribute(attr) : !!c.attrs && attr in c.attrs);
const findChild = (svg, attr) => [...(svg.children || [])].find((c) => hasAttr(c, attr)) || null;
const dropChild = (svg, attr) => { const c = findChild(svg, attr); if (c && c.parentNode) c.parentNode.removeChild(c); };
const hasAnyLayer = (svg) => !!(
  findChild(svg, HEATMAP_ATTR) ||
  findChild(svg, ARROW_ATTR) ||
  findChild(svg, MARKS_ATTR) ||
  findChild(svg, THREATS_ATTR) ||
  findChild(svg, PLANNED_ATTR) ||
  findChild(svg, MATE_SEQ_ATTR) ||
  findChild(svg, TACTIC_SEQ_ATTR) ||
  findChild(svg, PIECE_HINT_ATTR) ||
  findChild(svg, VISION_ATTR)
);

function anim(doc, tag, attrs) {
  const a = doc.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, String(v));
  return a;
}

/**
 * Draw/replace the arrow for `move` ({from,to}). Orientation read from the board class. Leaves blunder marks alone.
 * opts.emphasis (opponent blundered: "take the gain"): thicker, gold-green, pulsing (pulse skipped when reduced motion).
 */
export function updateArrow(boardEl, move, doc = boardEl.ownerDocument, opts = {}) {
  if (!move) return removeArrow(boardEl);
  const emph = !!opts.emphasis;
  const geo = arrowGeometry(move.from, move.to, orientation(boardEl.className || ''), emph ? { width: 4, headLength: 6.5, headWidth: 9 } : {});
  if (!geo) return removeArrow(boardEl);
  const svg = createOverlay(boardEl, doc);
  dropChild(svg, ARROW_ATTR);
  const colour = emph ? '#1fbf4d' : '#2f9e44';
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(ARROW_ATTR, '1');
  g.setAttribute('opacity', emph ? '0.95' : '0.8');
  g.setAttribute('fill', colour);
  const line = doc.createElementNS(NS, 'line');
  for (const [k, v] of Object.entries(geo.line)) line.setAttribute(k, String(v));
  line.setAttribute('stroke', colour);
  line.setAttribute('stroke-width', String(geo.strokeWidth));
  line.setAttribute('stroke-linecap', 'round');
  const head = doc.createElementNS(NS, 'polygon');
  head.setAttribute('points', geo.headPoints);
  if (emph) { head.setAttribute('stroke', '#ffd43b'); head.setAttribute('stroke-width', '1'); line.setAttribute('stroke-opacity', '1'); }
  g.appendChild(line);
  g.appendChild(head);
  if (emph && !(opts.reducedMotion ?? prefersReducedMotion(doc))) {
    g.appendChild(anim(doc, 'animate', { attributeName: 'opacity', values: '0.95;0.55;0.95', dur: '1.1s', repeatCount: 'indefinite' }));
  }
  svg.appendChild(g);
  return svg;
}

/** Remove the arrow; the overlay element goes too unless blunder marks or threats are still showing. Safe to call repeatedly. */
export function removeArrow(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, ARROW_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

// ---- blunder marks -------------------------------------------------------------------------------------------

/** True when the user asked the OS/browser for reduced motion. */
export function prefersReducedMotion(doc) {
  try { return !!doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch { return false; }
}

/** Square -> board-relative box in the 0-100 viewBox (flip aware) plus its centre and badge anchor (top-right corner). */
export function squareBox(square, orient = 'w') {
  const c = squareCenter(square, orient);
  if (!c) return null;
  const s = 12.5;
  return { x: c.x - s / 2, y: c.y - s / 2, size: s, cx: c.x, cy: c.y, bx: c.x + s / 2 - 2.6, by: c.y - s / 2 + 2.6 };
}

/**
 * Pure description of a blunder mark, so shape/colour differences are testable.
 *  kind 'user'      (blunder):      red/orange tinted square, solid red border, round red "??" badge; shakes + flashes.
 *  kind 'opp'       (blunder):      gold-tinted square, green target ring + dot, green diamond "!" badge; pulses (glow).
 *  kind 'user_soft' (soft_blunder): amber tinted square, dashed amber border, round amber "?" badge; gentle fade-in (no shake).
 *  kind 'opp_soft'  (soft_blunder): soft teal tinted square, dashed teal target ring, teal diamond "?!" badge; subtle pulse.
 * Accepts kind ('user'|'opp'|'user_soft'|'opp_soft') or { kind, severity, markKind }, and optional { severity }.
 * Returns { kind, severity, markKind, shapes: [{tag, attrs, text?, anims: [{tag, attrs}]}], fade } or null for an invalid square.
 * `animate:false` (reduced motion) drops every anim; the shapes themselves still differ, so the kinds stay distinguishable.
 */
export function blunderMarkShapes(kindOrSpec, square, orient = 'w', { animate = true, fadeMs = 8000, severity: optSeverity } = {}) {
  const b = squareBox(square, orient);
  if (!b) return null;
  let rawKind = kindOrSpec;
  let rawSeverity = optSeverity;
  if (kindOrSpec && typeof kindOrSpec === 'object') {
    rawKind = kindOrSpec.markKind || kindOrSpec.kind;
    rawSeverity = rawSeverity || kindOrSpec.severity;
  }
  const kind = rawKind === 'opp' || rawKind === 'opp_soft' ? 'opp' : 'user';
  const severity = rawSeverity === 'soft_blunder' || rawKind === 'user_soft' || rawKind === 'opp_soft' ? 'soft_blunder' : 'blunder';
  const markKind = severity === 'soft_blunder' ? `${kind}_soft` : kind;
  const f = (n) => Math.round(n * 100) / 100;
  const fade = (animate && fadeMs > 1500) ? [{ tag: 'animate', attrs: { attributeName: 'opacity', from: 1, to: 0, begin: `${(fadeMs - 1200) / 1000}s`, dur: '1.2s', fill: 'freeze' } }] : [];
  const shapes = [];
  if (kind === 'user' && severity === 'blunder') {
    shapes.push({ tag: 'rect', attrs: { x: f(b.x), y: f(b.y), width: b.size, height: b.size, fill: '#e03131', 'fill-opacity': 0.45, stroke: '#ff4d00', 'stroke-width': 1.3 },
      anims: animate ? [{ tag: 'animate', attrs: { attributeName: 'fill-opacity', values: '0.45;0.95;0.45', dur: '0.4s', repeatCount: 4 } }] : [] });
    shapes.push({ tag: 'circle', attrs: { cx: f(b.bx), cy: f(b.by), r: 4.2, fill: '#d6001c', stroke: '#ffffff', 'stroke-width': 0.7 },
      anims: animate ? [{ tag: 'animateTransform', attrs: { attributeName: 'transform', type: 'translate', values: '0 0;-1.4 0;1.4 0;-1.4 0;1.4 0;0 0', dur: '0.5s', repeatCount: 3 } }] : [] });
    shapes.push({ tag: 'text', text: '??', attrs: { x: f(b.bx), y: f(b.by + 1.5), 'text-anchor': 'middle', 'font-size': 4.6, 'font-weight': 800, fill: '#ffffff', 'font-family': 'system-ui, sans-serif' }, anims: [] });
  } else if (kind === 'opp' && severity === 'blunder') {
    shapes.push({ tag: 'rect', attrs: { x: f(b.x), y: f(b.y), width: b.size, height: b.size, fill: '#ffd43b', 'fill-opacity': 0.32 },
      anims: animate ? [{ tag: 'animate', attrs: { attributeName: 'fill-opacity', values: '0.15;0.55;0.15', dur: '1.2s', repeatCount: 4 } }] : [] });
    shapes.push({ tag: 'circle', attrs: { cx: f(b.cx), cy: f(b.cy), r: 5.2, fill: 'none', stroke: '#1fbf4d', 'stroke-width': 1.1 },
      anims: animate ? [{ tag: 'animate', attrs: { attributeName: 'r', values: '4.4;6.2;4.4', dur: '1.2s', repeatCount: 4 } }] : [] });
    shapes.push({ tag: 'circle', attrs: { cx: f(b.cx), cy: f(b.cy), r: 1.4, fill: '#1fbf4d' }, anims: [] });
    const d = 4.6;
    shapes.push({ tag: 'polygon', attrs: { points: `${f(b.bx)},${f(b.by - d)} ${f(b.bx + d)},${f(b.by)} ${f(b.bx)},${f(b.by + d)} ${f(b.bx - d)},${f(b.by)}`, fill: '#1fbf4d', stroke: '#ffd43b', 'stroke-width': 0.8 }, anims: [] });
    shapes.push({ tag: 'text', text: '!', attrs: { x: f(b.bx), y: f(b.by + 1.6), 'text-anchor': 'middle', 'font-size': 5, 'font-weight': 800, fill: '#ffffff', 'font-family': 'system-ui, sans-serif' }, anims: [] });
  } else if (kind === 'user') {
    shapes.push({
      tag: 'rect',
      attrs: { x: f(b.x), y: f(b.y), width: b.size, height: b.size, fill: '#f59f00', 'fill-opacity': 0.30, stroke: '#e67700', 'stroke-width': 1.15, 'stroke-dasharray': '2.4 1.6' },
      anims: animate ? [{ tag: 'animate', attrs: { attributeName: 'fill-opacity', from: 0, to: 0.30, dur: '0.45s', fill: 'freeze' } }] : [],
    });
    shapes.push({
      tag: 'circle',
      attrs: { cx: f(b.bx), cy: f(b.by), r: 4.0, fill: '#e67700', stroke: '#ffffff', 'stroke-width': 0.7 },
      anims: animate ? [{ tag: 'animate', attrs: { attributeName: 'opacity', from: 0, to: 1, dur: '0.45s', fill: 'freeze' } }] : [],
    });
    shapes.push({
      tag: 'text',
      text: '?',
      attrs: { x: f(b.bx), y: f(b.by + 1.5), 'text-anchor': 'middle', 'font-size': 4.8, 'font-weight': 800, fill: '#ffffff', 'font-family': 'system-ui, sans-serif' },
      anims: [],
    });
  } else {
    shapes.push({
      tag: 'rect',
      attrs: { x: f(b.x), y: f(b.y), width: b.size, height: b.size, fill: '#20c997', 'fill-opacity': 0.24 },
      anims: animate ? [{ tag: 'animate', attrs: { attributeName: 'fill-opacity', values: '0.14;0.34;0.14', dur: '1.5s', repeatCount: 3 } }] : [],
    });
    shapes.push({
      tag: 'circle',
      attrs: { cx: f(b.cx), cy: f(b.cy), r: 5.0, fill: 'none', stroke: '#0ca678', 'stroke-width': 1.05, 'stroke-dasharray': '2.5 1.8' },
      anims: animate ? [{ tag: 'animate', attrs: { attributeName: 'r', values: '4.6;5.5;4.6', dur: '1.5s', repeatCount: 3 } }] : [],
    });
    const d = 4.6;
    shapes.push({
      tag: 'polygon',
      attrs: { points: `${f(b.bx)},${f(b.by - d)} ${f(b.bx + d)},${f(b.by)} ${f(b.bx)},${f(b.by + d)} ${f(b.bx - d)},${f(b.by)}`, fill: '#0ca678', stroke: '#96f2d7', 'stroke-width': 0.8 },
      anims: [],
    });
    shapes.push({
      tag: 'text',
      text: '?!',
      attrs: { x: f(b.bx), y: f(b.by + 1.4), 'text-anchor': 'middle', 'font-size': 4.2, 'font-weight': 800, fill: '#ffffff', 'font-family': 'system-ui, sans-serif' },
      anims: [],
    });
  }
  return { kind, severity, markKind, shapes, fade };
}

const markTimers = new WeakMap();

/** Remove any blunder marks (and cancel their fade timer). Removes the overlay svg if nothing else is on it. */
export function clearBlunderMarks(boardEl, clearTimer = clearTimeout) {
  if (!boardEl) return;
  const t = markTimers.get(boardEl);
  if (t != null) { clearTimer(t); markTimers.delete(boardEl); }
  const svg = findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, MARKS_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Show a blunder mark ({kind:'user'|'opp'|'user_soft'|'opp_soft', severity?:'blunder'|'soft_blunder', square})
 * on the destination square. Replaces earlier marks, fades out after `fadeMs` and is then removed.
 * pointer-events stay none (inherited from the overlay svg).
 */
export function showBlunderMarks(boardEl, mark, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  let doc = boardEl?.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  const { fadeMs = 8000, setTimer = setTimeout, clearTimer = clearTimeout } = opts;
  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  if (!mark || !boardEl) return clearBlunderMarks(boardEl, clearTimer);
  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const spec = blunderMarkShapes(mark.markKind || mark.kind, mark.square, orient, { animate: !reduced, fadeMs, severity: mark.severity });
  if (!spec) return clearBlunderMarks(boardEl, clearTimer);
  const svg = createOverlay(boardEl, doc);
  const oldT = markTimers.get(boardEl);
  if (oldT != null) clearTimer(oldT);
  dropChild(svg, MARKS_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(MARKS_ATTR, spec.markKind);
  g.setAttribute('data-chessmate-severity', spec.severity);
  g.setAttribute('pointer-events', 'none');
  for (const sh of spec.shapes) {
    const e = doc.createElementNS(NS, sh.tag);
    for (const [k, v] of Object.entries(sh.attrs)) e.setAttribute(k, String(v));
    if (sh.text != null) e.textContent = sh.text;
    for (const a of sh.anims) e.appendChild(anim(doc, a.tag, a.attrs));
    g.appendChild(e);
  }
  for (const a of spec.fade) g.appendChild(anim(doc, a.tag, a.attrs));
  svg.appendChild(g);
  markTimers.set(boardEl, setTimer(() => { markTimers.delete(boardEl); clearBlunderMarks(boardEl, clearTimer); }, fadeMs));
  return svg;
}

export const drawBlunderMark = showBlunderMarks;

// ---- opponent threat layer -----------------------------------------------------------------------------------

/** Remove opponent threat arrows/rings. Removes the overlay svg if no other layer remains. Safe to call repeatedly. */
export function clearThreats(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, THREATS_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Draw/replace opponent threat arrows & target rings on a dedicated <g data-chessmate-threats> layer.
 * Distinct from the primary green move arrow: thinner, dashed crimson (#ef4444, dasharray 4 3, opacity ~0.78),
 * plus a dashed crimson target ring on `to` (stronger pulsing ring for `mate` threats unless reduced-motion).
 * Leaves primary move arrows and blunder marks untouched.
 */
export function drawThreats(boardEl, threats, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  if (!boardEl) return null;
  if (!Array.isArray(threats) || !threats.length) {
    clearThreats(boardEl);
    return null;
  }
  let doc = boardEl.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  if (!doc || typeof doc.createElementNS !== 'function') return null;

  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  const f = (n) => Math.round(n * 100) / 100;

  const items = [];
  for (const t of threats) {
    if (!t || typeof t.from !== 'string' || typeof t.to !== 'string') continue;
    const geo = arrowGeometry(t.from, t.to, orient, { width: 1.5, headLength: 4.2, headWidth: 4.8, startInset: 2 });
    const center = squareCenter(t.to, orient);
    if (!geo || !center) continue;
    items.push({ kind: t.kind || 'threat', geo, center });
  }
  if (!items.length) {
    clearThreats(boardEl);
    return null;
  }

  const svg = createOverlay(boardEl, doc);
  dropChild(svg, THREATS_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(THREATS_ATTR, '1');
  g.setAttribute('pointer-events', 'none');
  const hasMate = items.some((it) => it.kind === 'mate');
  g.setAttribute('opacity', hasMate ? '0.86' : '0.78');

  for (const it of items) {
    const isMate = it.kind === 'mate';
    const itemG = doc.createElementNS(NS, 'g');
    itemG.setAttribute('data-chessmate-threat-kind', it.kind);

    const line = doc.createElementNS(NS, 'line');
    for (const [k, v] of Object.entries(it.geo.line)) line.setAttribute(k, String(v));
    line.setAttribute('stroke', '#ef4444');
    line.setAttribute('stroke-width', String(it.geo.strokeWidth));
    line.setAttribute('stroke-dasharray', '4 3');
    line.setAttribute('stroke-linecap', 'round');

    const head = doc.createElementNS(NS, 'polygon');
    head.setAttribute('points', it.geo.headPoints);
    head.setAttribute('fill', '#ef4444');

    const ring = doc.createElementNS(NS, 'circle');
    ring.setAttribute('cx', String(f(it.center.x)));
    ring.setAttribute('cy', String(f(it.center.y)));
    ring.setAttribute('r', isMate ? '5.4' : '4.8');
    ring.setAttribute('fill', 'none');
    ring.setAttribute('stroke', '#ef4444');
    ring.setAttribute('stroke-width', isMate ? '1.35' : '1.05');
    ring.setAttribute('stroke-dasharray', '3 2');
    if (isMate && !reduced) {
      ring.appendChild(anim(doc, 'animate', { attributeName: 'r', values: '4.6;5.8;4.6', dur: '1.1s', repeatCount: 'indefinite' }));
      ring.appendChild(anim(doc, 'animate', { attributeName: 'stroke-opacity', values: '0.95;0.45;0.95', dur: '1.1s', repeatCount: 'indefinite' }));
    }

    itemG.appendChild(line);
    itemG.appendChild(head);
    itemG.appendChild(ring);
    g.appendChild(itemG);
  }

  svg.appendChild(g);
  return svg;
}

// ---- planted threat layer (issue #27) ------------------------------------------------------------------------

/** Remove planted threat arrows/diamonds. Removes the overlay svg if no other layer remains. Safe to call repeatedly. */
export function clearPlannedThreats(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, PLANNED_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Draw/replace planted follow-up threats on an isolated <g data-chessmate-planned-threats> layer.
 * Distinct from green primary arrow & crimson opponent threats: dashed violet (#a855f7, dasharray 3 3,
 * stroke-width 1.4, opacity 0.80) from `from` -> `to` plus a subtle violet dotted diamond indicator on `to`.
 * Flip-aware, pointer-events none, respects prefers-reduced-motion, and isolated from all other layers.
 */
export function drawPlannedThreats(boardEl, threats, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  if (!boardEl) return null;
  if (!Array.isArray(threats) || !threats.length) {
    clearPlannedThreats(boardEl);
    return null;
  }
  let doc = boardEl.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  if (!doc || typeof doc.createElementNS !== 'function') return null;

  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  const f = (n) => Math.round(n * 100) / 100;

  const items = [];
  for (const t of threats) {
    if (!t || typeof t.from !== 'string' || typeof t.to !== 'string') continue;
    const geo = arrowGeometry(t.from, t.to, orient, { width: 1.4, headLength: 4.0, headWidth: 4.5, startInset: 2 });
    const center = squareCenter(t.to, orient);
    if (!geo || !center) continue;
    items.push({ kind: t.kind || 'threat', geo, center });
  }
  if (!items.length) {
    clearPlannedThreats(boardEl);
    return null;
  }

  const svg = createOverlay(boardEl, doc);
  dropChild(svg, PLANNED_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(PLANNED_ATTR, '1');
  g.setAttribute('pointer-events', 'none');
  g.setAttribute('opacity', '0.80');

  for (const it of items) {
    const isMate = it.kind === 'mate';
    const itemG = doc.createElementNS(NS, 'g');
    itemG.setAttribute('data-chessmate-planned-kind', it.kind);

    const line = doc.createElementNS(NS, 'line');
    for (const [k, v] of Object.entries(it.geo.line)) line.setAttribute(k, String(v));
    line.setAttribute('stroke', '#a855f7');
    line.setAttribute('stroke-width', String(it.geo.strokeWidth));
    line.setAttribute('stroke-dasharray', '3 3');
    line.setAttribute('stroke-linecap', 'round');

    const head = doc.createElementNS(NS, 'polygon');
    head.setAttribute('points', it.geo.headPoints);
    head.setAttribute('fill', '#a855f7');

    const d = isMate ? 5.2 : 4.6;
    const cx = it.center.x, cy = it.center.y;
    const diamond = doc.createElementNS(NS, 'polygon');
    diamond.setAttribute('data-chessmate-planned-target', '1');
    diamond.setAttribute('points', `${f(cx)},${f(cy - d)} ${f(cx + d)},${f(cy)} ${f(cx)},${f(cy + d)} ${f(cx - d)},${f(cy)}`);
    diamond.setAttribute('fill', 'none');
    diamond.setAttribute('stroke', '#a855f7');
    diamond.setAttribute('stroke-width', isMate ? '1.25' : '1.0');
    diamond.setAttribute('stroke-dasharray', '2 2');
    if (isMate && !reduced) {
      diamond.appendChild(anim(doc, 'animate', {
        attributeName: 'stroke-opacity', values: '0.95;0.45;0.95', dur: '1.2s', repeatCount: 'indefinite',
      }));
    }

    itemG.appendChild(line);
    itemG.appendChild(head);
    itemG.appendChild(diamond);
    g.appendChild(itemG);
  }

  svg.appendChild(g);
  return svg;
}

// ---- forced mate sequence layer (issue #28) ------------------------------------------------------------------

/** Remove forced-mate sequence arrows/badges. Removes the overlay svg if no other layer remains. Safe to call repeatedly. */
export function clearMateSequence(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, MATE_SEQ_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Draw/replace a forced-mate continuation on an isolated <g data-chessmate-mate-seq> layer.
 * Step 1 renders an optional numbered '1' badge (pulsing lightly unless reduced motion) without duplicating
 * the primary green move arrow; follow-up steps (ply >= 2) render progressively dimmed numbered arrows
 * (dimmed green for user moves, dimmed slate dashed for opponent replies). Flip-aware, pointer-events none,
 * and completely isolated from arrow/marks/threats/planned-threats.
 */
export function drawMateSequence(boardEl, sequence, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  if (!boardEl) return null;
  const rawSteps = Array.isArray(sequence) ? sequence : sequence?.steps;
  if (!Array.isArray(rawSteps) || !rawSteps.length) {
    clearMateSequence(boardEl);
    return null;
  }

  let doc = boardEl.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  if (!doc || typeof doc.createElementNS !== 'function') return null;

  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  const f = (n) => Math.round(n * 100) / 100;
  const fallbackOpacity = (ply) => (ply <= 1 ? 1 : Math.max(0.17, Math.round(0.55 * (0.76 ** (ply - 2)) * 100) / 100));

  const items = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const s = rawSteps[i];
    if (!s || typeof s.from !== 'string' || typeof s.to !== 'string') continue;
    const ply = Number.isFinite(s.ply) && s.ply >= 1 ? Math.floor(s.ply) : i + 1;
    const side = s.side === 'opp' || s.side === 'user' ? s.side : (ply % 2 === 1 ? 'user' : 'opp');
    const isOpp = side === 'opp';
    const geo = arrowGeometry(
      s.from,
      s.to,
      orient,
      ply === 1
        ? { width: 2.6, headLength: 5, headWidth: 6.4, startInset: 2 }
        : (isOpp ? { width: 1.7, headLength: 4.2, headWidth: 4.8, startInset: 2 } : { width: 1.9, headLength: 4.4, headWidth: 5.2, startInset: 2 }),
    );
    if (!geo) continue;
    const rawOp = Number.isFinite(s.opacity) ? s.opacity : fallbackOpacity(ply);
    const opacity = Math.max(0.1, Math.min(1, Math.round(rawOp * 100) / 100));
    items.push({ ply, side, isOpp, geo, opacity });
  }
  if (!items.length) {
    clearMateSequence(boardEl);
    return null;
  }

  const svg = createOverlay(boardEl, doc);
  dropChild(svg, MATE_SEQ_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(MATE_SEQ_ATTR, '1');
  g.setAttribute('pointer-events', 'none');

  const placedBadges = [];
  const pickBadgePos = (geo, defaultT) => {
    const x1 = geo.line.x1, y1 = geo.line.y1, x2 = geo.line.x2, y2 = geo.line.y2;
    const shaftLen = Math.hypot(x2 - x1, y2 - y1);
    const pt = (t) => ({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
    const cands = shaftLen >= 16 ? [defaultT, 0.34, 0.66, 0.5] : [defaultT];
    let bestPt = pt(defaultT);
    let bestMinDist = -1;
    for (const t of cands) {
      const p = pt(t);
      const minDist = placedBadges.length
        ? Math.min(...placedBadges.map((b) => Math.hypot(b.x - p.x, b.y - p.y)))
        : Infinity;
      if (minDist >= 5.5) {
        placedBadges.push(p);
        return p;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        bestPt = p;
      }
    }
    placedBadges.push(bestPt);
    return bestPt;
  };

  for (const it of items) {
    const itemG = doc.createElementNS(NS, 'g');
    itemG.setAttribute('data-chessmate-mate-step', String(it.ply));
    itemG.setAttribute('data-chessmate-mate-side', it.side);
    itemG.setAttribute('opacity', String(it.opacity));

    if (it.ply === 1) {
      const bp = pickBadgePos(it.geo, 0.35);
      const badge = doc.createElementNS(NS, 'circle');
      badge.setAttribute('data-chessmate-mate-circle', '1');
      badge.setAttribute('cx', String(f(bp.x)));
      badge.setAttribute('cy', String(f(bp.y)));
      badge.setAttribute('r', '3.1');
      badge.setAttribute('fill', '#15803d');
      badge.setAttribute('stroke', '#ffffff');
      badge.setAttribute('stroke-width', '0.65');
      if (!reduced) {
        badge.appendChild(anim(doc, 'animate', {
          attributeName: 'r', values: '3.0;3.6;3.0', dur: '1.4s', repeatCount: 'indefinite',
        }));
      }
      const txt = doc.createElementNS(NS, 'text');
      txt.setAttribute('x', String(f(bp.x)));
      txt.setAttribute('y', String(f(bp.y + 1.35)));
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('font-size', '3.9');
      txt.setAttribute('font-weight', '800');
      txt.setAttribute('fill', '#ffffff');
      txt.setAttribute('font-family', 'system-ui, sans-serif');
      txt.textContent = '1';
      itemG.appendChild(badge);
      itemG.appendChild(txt);
      g.appendChild(itemG);
      continue;
    }

    const strokeColor = it.isOpp ? '#94a3b8' : '#2f9e44';
    const badgeFill = it.isOpp ? '#475569' : '#1f7a34';

    const line = doc.createElementNS(NS, 'line');
    for (const [k, v] of Object.entries(it.geo.line)) line.setAttribute(k, String(v));
    line.setAttribute('stroke', strokeColor);
    line.setAttribute('stroke-width', String(it.geo.strokeWidth));
    line.setAttribute('stroke-linecap', 'round');
    if (it.isOpp) line.setAttribute('stroke-dasharray', '3.2 2.4');

    const head = doc.createElementNS(NS, 'polygon');
    head.setAttribute('points', it.geo.headPoints);
    head.setAttribute('fill', strokeColor);

    const bp = pickBadgePos(it.geo, 0.5);
    const badge = doc.createElementNS(NS, 'circle');
    badge.setAttribute('data-chessmate-mate-circle', String(it.ply));
    badge.setAttribute('cx', String(f(bp.x)));
    badge.setAttribute('cy', String(f(bp.y)));
    badge.setAttribute('r', '3.1');
    badge.setAttribute('fill', badgeFill);
    badge.setAttribute('stroke', '#ffffff');
    badge.setAttribute('stroke-width', '0.6');

    const txt = doc.createElementNS(NS, 'text');
    txt.setAttribute('x', String(f(bp.x)));
    txt.setAttribute('y', String(f(bp.y + 1.35)));
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('font-size', '3.9');
    txt.setAttribute('font-weight', '800');
    txt.setAttribute('fill', '#ffffff');
    txt.setAttribute('font-family', 'system-ui, sans-serif');
    txt.textContent = String(it.ply);

    itemG.appendChild(line);
    itemG.appendChild(head);
    itemG.appendChild(badge);
    itemG.appendChild(txt);
    g.appendChild(itemG);
  }

  svg.appendChild(g);
  return svg;
}

// ---- tactical gain sequence layer (issue #83) --------------------------------------------------------------

/** Remove tactical gain sequence arrows/badges. Removes the overlay svg if no other layer remains. Safe to call repeatedly. */
export function clearTacticSequence(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, TACTIC_SEQ_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Draw/replace a multi-turn tactical material-gain continuation on an isolated <g data-chessmate-tactic-seq> layer.
 * Distinct visual scheme from Mate-in-X:
 *  - Step 1 renders an amber rounded-square '1' badge (pulsing gently unless reduced motion) without duplicating
 *    the primary move arrow.
 *  - Follow-up steps (ply >= 2) render progressively dimmed numbered arrows with rounded-square badges:
 *    amber/gold (#f59e0b / #d97706) solid arrows for user moves and dimmed slate dashed (#94a3b8 / #475569)
 *    arrows for opponent replies. Flip-aware, pointer-events none, and isolated from all other layers.
 */
export function drawTacticSequence(boardEl, sequence, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  if (!boardEl) return null;
  const rawSteps = Array.isArray(sequence) ? sequence : sequence?.steps;
  if (!Array.isArray(rawSteps) || !rawSteps.length) {
    clearTacticSequence(boardEl);
    return null;
  }

  let doc = boardEl.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  if (!doc || typeof doc.createElementNS !== 'function') return null;

  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  const f = (n) => Math.round(n * 100) / 100;
  const fallbackOpacity = (ply) => (ply <= 1 ? 1 : Math.max(0.17, Math.round(0.55 * (0.76 ** (ply - 2)) * 100) / 100));

  const items = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const s = rawSteps[i];
    if (!s || typeof s.from !== 'string' || typeof s.to !== 'string') continue;
    const ply = Number.isFinite(s.ply) && s.ply >= 1 ? Math.floor(s.ply) : i + 1;
    const side = s.side === 'opp' || s.side === 'user' ? s.side : (ply % 2 === 1 ? 'user' : 'opp');
    const isOpp = side === 'opp';
    const geo = arrowGeometry(
      s.from,
      s.to,
      orient,
      ply === 1
        ? { width: 2.6, headLength: 5, headWidth: 6.4, startInset: 2 }
        : (isOpp ? { width: 1.7, headLength: 4.2, headWidth: 4.8, startInset: 2 } : { width: 1.9, headLength: 4.4, headWidth: 5.2, startInset: 2 }),
    );
    if (!geo) continue;
    const rawOp = Number.isFinite(s.opacity) ? s.opacity : fallbackOpacity(ply);
    const opacity = Math.max(0.1, Math.min(1, Math.round(rawOp * 100) / 100));
    items.push({ ply, side, isOpp, geo, opacity });
  }
  if (!items.length) {
    clearTacticSequence(boardEl);
    return null;
  }

  const svg = createOverlay(boardEl, doc);
  dropChild(svg, TACTIC_SEQ_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(TACTIC_SEQ_ATTR, '1');
  g.setAttribute('pointer-events', 'none');

  const placedBadges = [];
  const pickBadgePos = (geo, defaultT) => {
    const x1 = geo.line.x1, y1 = geo.line.y1, x2 = geo.line.x2, y2 = geo.line.y2;
    const shaftLen = Math.hypot(x2 - x1, y2 - y1);
    const pt = (t) => ({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
    const cands = shaftLen >= 16 ? [defaultT, 0.34, 0.66, 0.5] : [defaultT];
    let bestPt = pt(defaultT);
    let bestMinDist = -1;
    for (const t of cands) {
      const p = pt(t);
      const minDist = placedBadges.length
        ? Math.min(...placedBadges.map((b) => Math.hypot(b.x - p.x, b.y - p.y)))
        : Infinity;
      if (minDist >= 5.5) {
        placedBadges.push(p);
        return p;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        bestPt = p;
      }
    }
    placedBadges.push(bestPt);
    return bestPt;
  };

  const badgeSize = 6.0;
  for (const it of items) {
    const itemG = doc.createElementNS(NS, 'g');
    itemG.setAttribute('data-chessmate-tactic-step', String(it.ply));
    itemG.setAttribute('data-chessmate-tactic-side', it.side);
    itemG.setAttribute('opacity', String(it.opacity));

    if (it.ply === 1) {
      const bp = pickBadgePos(it.geo, 0.35);
      const badge = doc.createElementNS(NS, 'rect');
      badge.setAttribute('data-chessmate-tactic-marker', '1');
      badge.setAttribute('x', String(f(bp.x - badgeSize / 2)));
      badge.setAttribute('y', String(f(bp.y - badgeSize / 2)));
      badge.setAttribute('width', String(badgeSize));
      badge.setAttribute('height', String(badgeSize));
      badge.setAttribute('rx', '1.6');
      badge.setAttribute('fill', '#d97706');
      badge.setAttribute('stroke', '#fef3c7');
      badge.setAttribute('stroke-width', '0.65');
      if (!reduced) {
        badge.appendChild(anim(doc, 'animate', {
          attributeName: 'opacity', values: '1;0.65;1', dur: '1.5s', repeatCount: 'indefinite',
        }));
      }
      const txt = doc.createElementNS(NS, 'text');
      txt.setAttribute('x', String(f(bp.x)));
      txt.setAttribute('y', String(f(bp.y + 1.35)));
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('font-size', '3.9');
      txt.setAttribute('font-weight', '800');
      txt.setAttribute('fill', '#ffffff');
      txt.setAttribute('font-family', 'system-ui, sans-serif');
      txt.textContent = '1';
      itemG.appendChild(badge);
      itemG.appendChild(txt);
      g.appendChild(itemG);
      continue;
    }

    const strokeColor = it.isOpp ? '#94a3b8' : '#f59e0b';
    const badgeFill = it.isOpp ? '#475569' : '#d97706';
    const badgeStroke = it.isOpp ? '#e2e8f0' : '#fef3c7';

    const line = doc.createElementNS(NS, 'line');
    for (const [k, v] of Object.entries(it.geo.line)) line.setAttribute(k, String(v));
    line.setAttribute('stroke', strokeColor);
    line.setAttribute('stroke-width', String(it.geo.strokeWidth));
    line.setAttribute('stroke-linecap', 'round');
    if (it.isOpp) line.setAttribute('stroke-dasharray', '3.2 2.4');

    const head = doc.createElementNS(NS, 'polygon');
    head.setAttribute('points', it.geo.headPoints);
    head.setAttribute('fill', strokeColor);

    const bp = pickBadgePos(it.geo, 0.5);
    const badge = doc.createElementNS(NS, 'rect');
    badge.setAttribute('data-chessmate-tactic-marker', String(it.ply));
    badge.setAttribute('x', String(f(bp.x - badgeSize / 2)));
    badge.setAttribute('y', String(f(bp.y - badgeSize / 2)));
    badge.setAttribute('width', String(badgeSize));
    badge.setAttribute('height', String(badgeSize));
    badge.setAttribute('rx', '1.6');
    badge.setAttribute('fill', badgeFill);
    badge.setAttribute('stroke', badgeStroke);
    badge.setAttribute('stroke-width', '0.6');

    const txt = doc.createElementNS(NS, 'text');
    txt.setAttribute('x', String(f(bp.x)));
    txt.setAttribute('y', String(f(bp.y + 1.35)));
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('font-size', '3.9');
    txt.setAttribute('font-weight', '800');
    txt.setAttribute('fill', '#ffffff');
    txt.setAttribute('font-family', 'system-ui, sans-serif');
    txt.textContent = String(it.ply);

    itemG.appendChild(line);
    itemG.appendChild(head);
    itemG.appendChild(badge);
    itemG.appendChild(txt);
    g.appendChild(itemG);
  }

  svg.appendChild(g);
  return svg;
}

// ---- piece-hint origin ring layer (issue #43) ---------------------------------------------------------------

/** Remove piece-hint origin highlight. Removes the overlay svg if no other layer remains. Safe to call repeatedly. */
export function clearPieceHint(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, PIECE_HINT_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Draw/replace an emerald/green highlight ring on ONLY the origin square `square` (`move.from`) on an isolated
 * <g data-chessmate-piece-hint> layer. No arrow and no destination square are drawn. Flip-aware, pointer-events none,
 * respects prefers-reduced-motion, and isolated from all other layers.
 */
export function drawPieceHint(boardEl, square, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  if (!boardEl) return null;
  const rawSq = typeof square === 'string'
    ? square.trim().toLowerCase()
    : (square && typeof square.from === 'string' ? square.from.trim().toLowerCase() : '');
  if (!rawSq) {
    clearPieceHint(boardEl);
    return null;
  }

  let doc = boardEl.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  if (!doc || typeof doc.createElementNS !== 'function') return null;

  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const box = squareBox(rawSq, orient);
  if (!box) {
    clearPieceHint(boardEl);
    return null;
  }

  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  const f = (n) => Math.round(n * 100) / 100;

  const svg = createOverlay(boardEl, doc);
  dropChild(svg, PIECE_HINT_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(PIECE_HINT_ATTR, '1');
  g.setAttribute('data-chessmate-piece-square', rawSq);
  g.setAttribute('pointer-events', 'none');

  const rect = doc.createElementNS(NS, 'rect');
  rect.setAttribute('x', String(f(box.x)));
  rect.setAttribute('y', String(f(box.y)));
  rect.setAttribute('width', String(box.size));
  rect.setAttribute('height', String(box.size));
  rect.setAttribute('rx', '1.5');
  rect.setAttribute('fill', '#10b981');
  rect.setAttribute('fill-opacity', '0.16');

  const ring = doc.createElementNS(NS, 'circle');
  ring.setAttribute('cx', String(f(box.cx)));
  ring.setAttribute('cy', String(f(box.cy)));
  ring.setAttribute('r', '5.1');
  ring.setAttribute('fill', 'none');
  ring.setAttribute('stroke', '#10b981');
  ring.setAttribute('stroke-width', '1.4');
  ring.setAttribute('stroke-opacity', '0.95');
  if (!reduced) {
    ring.appendChild(anim(doc, 'animate', {
      attributeName: 'r', values: '4.7;5.4;4.7', dur: '1.5s', repeatCount: 'indefinite',
    }));
  }

  g.appendChild(rect);
  g.appendChild(ring);
  svg.appendChild(g);
  return svg;
}

// ---- Superhuman Vision branching future paths layer (issue #84) ---------------------------------------------

/** Remove Superhuman Vision branching overlay. Removes the overlay svg if no other layer remains. Safe to call repeatedly. */
export function clearVisionBranches(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, VISION_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Draw/replace up to 3 Superhuman Vision branching future paths on an isolated <g data-chessmate-vision> layer.
 *  - Opponent moves (`side === 'opp'`): dashed arrow; user follow-ups (`side === 'user'`): solid arrow.
 *  - Likelihood tier (1/2/3): thickness & progressive opacity (#1 0.80->0.55, #2 0.50->0.32, #3 0.30->0.20).
 *  - Outcome tier (user POV): gold/emerald (`winning`), cyan/blue (`steady`), rose/amber (`counterplay`).
 *  - Optional `highlightBranch` (1-based branch number 1..3) spotlights one branch and dims others.
 * Flip-aware, pointer-events none, respects prefers-reduced-motion, and isolated from all other layers.
 */
export function drawVisionBranches(boardEl, branches, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  if (!boardEl) return null;
  const rawList = Array.isArray(branches) ? branches : branches?.branches;
  if (!Array.isArray(rawList) || !rawList.length) {
    clearVisionBranches(boardEl);
    return null;
  }

  let doc = boardEl.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  if (!doc || typeof doc.createElementNS !== 'function') return null;

  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  const f = (n) => Math.round(n * 100) / 100;
  const rawHighlight = opts.highlightBranch;
  const highlightBranch = Number.isFinite(rawHighlight) && rawHighlight >= 1 ? Math.floor(rawHighlight) : null;

  const tierDefaults = {
    1: { oppWidth: 2.8, userWidth: 2.4, opacityStart: 0.80, opacityEnd: 0.55, badgeRadius: 3.3 },
    2: { oppWidth: 2.0, userWidth: 1.7, opacityStart: 0.50, opacityEnd: 0.32, badgeRadius: 3.0 },
    3: { oppWidth: 1.35, userWidth: 1.2, opacityStart: 0.30, opacityEnd: 0.20, badgeRadius: 2.7 },
  };
  const outcomeDefaults = {
    winning: { stroke: '#10b981', badgeFill: '#059669', badgeStroke: '#fbbf24' },
    steady: { stroke: '#06b6d4', badgeFill: '#0284c7', badgeStroke: '#bae6fd' },
    counterplay: { stroke: '#f43f5e', badgeFill: '#e11d48', badgeStroke: '#fb923c' },
  };
  const headDimsFor = (tier, isOpp) => {
    if (tier === 1) return isOpp ? { headLength: 5.0, headWidth: 6.4 } : { headLength: 4.6, headWidth: 5.8 };
    if (tier === 2) return isOpp ? { headLength: 4.3, headWidth: 5.2 } : { headLength: 4.0, headWidth: 4.8 };
    return isOpp ? { headLength: 3.7, headWidth: 4.4 } : { headLength: 3.5, headWidth: 4.2 };
  };

  const prepared = [];
  for (let i = 0; i < rawList.length && prepared.length < 3; i++) {
    const b = rawList[i];
    if (!b || !Array.isArray(b.steps) || !b.steps.length) continue;
    const branchNum = Number.isFinite(b.branch) && b.branch >= 1 ? Math.floor(b.branch) : prepared.length + 1;
    const tier = Number.isFinite(b.tier) ? Math.min(3, Math.max(1, Math.floor(b.tier))) : Math.min(3, branchNum);
    const tierSpec = tierDefaults[tier];
    const outcomeTier = b.outcomeTier === 'winning' || b.outcomeTier === 'steady' ? b.outcomeTier : 'counterplay';
    const outSpec = outcomeDefaults[outcomeTier];
    const color = typeof b.color === 'string' && b.color ? b.color : outSpec.stroke;
    const badgeFill = typeof b.badgeFill === 'string' && b.badgeFill ? b.badgeFill : outSpec.badgeFill;
    const badgeStroke = typeof b.badgeStroke === 'string' && b.badgeStroke ? b.badgeStroke : outSpec.badgeStroke;
    const badgeRadius = Number.isFinite(b.badgeRadius) ? b.badgeRadius : tierSpec.badgeRadius;

    const isHighlighted = highlightBranch !== null && branchNum === highlightBranch;
    const isDimmed = highlightBranch !== null && branchNum !== highlightBranch;

    const steps = [];
    for (let j = 0; j < b.steps.length; j++) {
      const s = b.steps[j];
      if (!s || typeof s.from !== 'string' || typeof s.to !== 'string') continue;
      const ply = Number.isFinite(s.ply) && s.ply >= 1 ? Math.floor(s.ply) : j + 1;
      const side = s.side === 'user' || s.side === 'opp' ? s.side : (ply % 2 === 1 ? 'opp' : 'user');
      const isOpp = side === 'opp';
      const baseWidth = Number.isFinite(s.strokeWidth) ? s.strokeWidth : (isOpp ? tierSpec.oppWidth : tierSpec.userWidth);
      const width = isHighlighted ? f(baseWidth + 0.35) : baseWidth;
      const hd = headDimsFor(tier, isOpp);
      const geo = arrowGeometry(s.from, s.to, orient, { width, ...hd, startInset: 2 });
      if (!geo) continue;
      const tFrac = b.steps.length <= 1 ? 0 : j / (b.steps.length - 1);
      const baseOp = Number.isFinite(s.opacity)
        ? s.opacity
        : f(tierSpec.opacityStart + (tierSpec.opacityEnd - tierSpec.opacityStart) * tFrac);
      let opacity = Math.max(0.1, Math.min(1, f(baseOp)));
      if (isHighlighted) opacity = Math.min(1, f(Math.max(baseOp, 0.94 - j * 0.08)));
      else if (isDimmed) opacity = Math.max(0.1, f(baseOp * 0.28));
      steps.push({ ply, side, isOpp, geo, opacity });
    }
    if (!steps.length) continue;
    prepared.push({
      branchNum,
      tier,
      outcomeTier,
      color,
      badgeFill,
      badgeStroke,
      badgeRadius,
      isHighlighted,
      isDimmed,
      steps,
    });
  }

  if (!prepared.length) {
    clearVisionBranches(boardEl);
    return null;
  }

  // Paint lower-priority/dimmed branches first so branch #1 (or spotlighted branch) renders cleanly on top.
  const ordered = prepared.slice().sort((a, b) => {
    if (a.isHighlighted !== b.isHighlighted) return a.isHighlighted ? 1 : -1;
    return b.branchNum - a.branchNum;
  });

  const rawPhase = opts.phase ?? (!Array.isArray(branches) ? branches?.phase : undefined) ?? rawList[0]?.phase;
  const visionPhase = rawPhase === 'plan' ? 'plan' : (rawPhase === 'vision' ? 'vision' : null);

  const svg = createOverlay(boardEl, doc);
  dropChild(svg, VISION_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(VISION_ATTR, '1');
  g.setAttribute('pointer-events', 'none');
  if (visionPhase) g.setAttribute('data-chessmate-vision-phase', visionPhase);
  if (highlightBranch != null) g.setAttribute('data-chessmate-vision-highlight', String(highlightBranch));

  const placedBadges = [];
  const pickBadgePos = (geo, defaultT) => {
    const x1 = geo.line.x1, y1 = geo.line.y1, x2 = geo.line.x2, y2 = geo.line.y2;
    const shaftLen = Math.hypot(x2 - x1, y2 - y1);
    const pt = (t) => ({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
    const cands = shaftLen >= 14 ? [defaultT, 0.28, 0.56, 0.72, 0.42] : [defaultT, 0.25, 0.65];
    let bestPt = pt(defaultT);
    let bestMinDist = -1;
    for (const t of cands) {
      const p = pt(t);
      const minDist = placedBadges.length
        ? Math.min(...placedBadges.map((b) => Math.hypot(b.x - p.x, b.y - p.y)))
        : Infinity;
      if (minDist >= 5.5) {
        placedBadges.push(p);
        return p;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        bestPt = p;
      }
    }
    placedBadges.push(bestPt);
    return bestPt;
  };

  for (const br of ordered) {
    const branchG = doc.createElementNS(NS, 'g');
    branchG.setAttribute('data-chessmate-vision-branch', String(br.branchNum));
    branchG.setAttribute('data-chessmate-vision-tier', String(br.tier));
    branchG.setAttribute('data-chessmate-vision-outcome', br.outcomeTier);
    if (br.isHighlighted) branchG.setAttribute('data-chessmate-vision-highlighted', 'true');
    else if (br.isDimmed) branchG.setAttribute('data-chessmate-vision-dimmed', 'true');

    for (let si = 0; si < br.steps.length; si++) {
      const st = br.steps[si];
      const stepG = doc.createElementNS(NS, 'g');
      stepG.setAttribute('data-chessmate-vision-step', String(st.ply));
      stepG.setAttribute('data-chessmate-vision-side', st.side);
      stepG.setAttribute('opacity', String(st.opacity));

      const line = doc.createElementNS(NS, 'line');
      for (const [k, v] of Object.entries(st.geo.line)) line.setAttribute(k, String(v));
      line.setAttribute('stroke', br.color);
      line.setAttribute('stroke-width', String(st.geo.strokeWidth));
      line.setAttribute('stroke-linecap', 'round');
      if (st.isOpp) line.setAttribute('stroke-dasharray', '3.6 2.6');

      const head = doc.createElementNS(NS, 'polygon');
      head.setAttribute('points', st.geo.headPoints);
      head.setAttribute('fill', br.color);

      stepG.appendChild(line);
      stepG.appendChild(head);

      if (si === 0) {
        const bp = pickBadgePos(st.geo, 0.36);
        const badge = doc.createElementNS(NS, 'circle');
        badge.setAttribute('data-chessmate-vision-marker', String(br.branchNum));
        badge.setAttribute('cx', String(f(bp.x)));
        badge.setAttribute('cy', String(f(bp.y)));
        badge.setAttribute('r', String(br.badgeRadius));
        badge.setAttribute('fill', br.badgeFill);
        badge.setAttribute('stroke', br.badgeStroke);
        badge.setAttribute('stroke-width', '0.65');
        if (!reduced && (br.isHighlighted || (highlightBranch === null && br.branchNum === 1))) {
          badge.appendChild(anim(doc, 'animate', {
            attributeName: 'r',
            values: `${br.badgeRadius};${f(br.badgeRadius + 0.55)};${br.badgeRadius}`,
            dur: '1.4s',
            repeatCount: 'indefinite',
          }));
        }
        const txt = doc.createElementNS(NS, 'text');
        txt.setAttribute('x', String(f(bp.x)));
        txt.setAttribute('y', String(f(bp.y + 1.3)));
        txt.setAttribute('text-anchor', 'middle');
        txt.setAttribute('font-size', '3.8');
        txt.setAttribute('font-weight', '800');
        txt.setAttribute('fill', '#ffffff');
        txt.setAttribute('font-family', 'system-ui, sans-serif');
        txt.textContent = String(br.branchNum);
        stepG.appendChild(badge);
        stepG.appendChild(txt);
      }

      branchG.appendChild(stepG);
    }

    g.appendChild(branchG);
  }

  svg.appendChild(g);
  return svg;
}

// ---- Board Temperature heatmap layer (issue #101) -----------------------------------------------------------

/** Remove board temperature heatmap squares. Removes the overlay svg if no other layer remains. Safe to call repeatedly. */
export function clearBoardHeat(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (!svg) return;
  dropChild(svg, HEATMAP_ATTR);
  if (!hasAnyLayer(svg) && svg.parentNode) svg.parentNode.removeChild(svg);
}

/**
 * Draw/replace up to 4 subtle Board Temperature square glows on an isolated bottom-most
 * <g data-chessmate-heatmap> layer (always inserted as the first <g> inside the overlay SVG
 * so arrows, blunder marks, mate/tactic/vision layers stay 100% crisp on top).
 *  - Tier 1 ('protect'): warm crimson-orange (#ef4444 fill / #f97316 thin inner stroke, fill-opacity ~0.20..0.30)
 *  - Tier 2 ('occupy'):  warm amber-gold    (#f59e0b fill / #eab308 thin inner stroke, fill-opacity ~0.14..0.22)
 * Flip-aware, pointer-events none, respects prefers-reduced-motion.
 */
export function drawBoardHeat(boardEl, cells, docOrOpts = boardEl?.ownerDocument, maybeOpts = {}) {
  if (!boardEl) return null;
  if (!Array.isArray(cells) || !cells.length) {
    clearBoardHeat(boardEl);
    return null;
  }

  let doc = boardEl.ownerDocument;
  let opts = {};
  if (typeof docOrOpts === 'boolean') {
    opts = { ...(maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}), flipped: docOrOpts };
  } else if (docOrOpts && typeof docOrOpts.createElementNS === 'function') {
    doc = docOrOpts;
    opts = typeof maybeOpts === 'boolean' ? { flipped: maybeOpts } : (maybeOpts || {});
  } else if (docOrOpts && typeof docOrOpts === 'object') {
    opts = docOrOpts;
  }
  if (!doc || typeof doc.createElementNS !== 'function') return null;

  const orient = (opts.flipped === true || opts.flipped === 'b')
    ? 'b'
    : ((opts.flipped === false || opts.flipped === 'w') ? 'w' : orientation(boardEl.className || ''));
  const reduced = opts.reducedMotion ?? prefersReducedMotion(doc);
  const f = (n) => Math.round(n * 100) / 100;

  const items = [];
  for (const c of cells) {
    if (!c || typeof c !== 'object') continue;
    const rawSq = typeof c.square === 'string'
      ? c.square.trim().toLowerCase()
      : (typeof c.sq === 'string' ? c.sq.trim().toLowerCase() : '');
    const box = squareBox(rawSq, orient);
    if (!box) continue;
    const kind = c.kind === 'protect' ? 'protect' : 'occupy';
    const tier = kind === 'protect' ? 1 : 2;
    const rawInt = Number(c.intensity);
    const intensity = Number.isFinite(rawInt) ? Math.max(0.1, Math.min(1, rawInt)) : (tier === 1 ? 0.75 : 0.65);
    items.push({ sq: rawSq, box, kind, tier, intensity });
  }
  if (!items.length) {
    clearBoardHeat(boardEl);
    return null;
  }

  const svg = createOverlay(boardEl, doc);
  dropChild(svg, HEATMAP_ATTR);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute(HEATMAP_ATTR, '1');
  g.setAttribute('pointer-events', 'none');

  const inset = 0.55;
  for (const it of items) {
    const isProtect = it.tier === 1;
    const fill = isProtect ? '#ef4444' : '#f59e0b';
    const stroke = isProtect ? '#f97316' : '#eab308';
    const fillOp = isProtect
      ? f(0.20 + it.intensity * 0.10)
      : f(0.14 + it.intensity * 0.08);
    const strokeOp = isProtect ? '0.55' : '0.45';
    const strokeWidth = isProtect ? '0.75' : '0.65';

    const rect = doc.createElementNS(NS, 'rect');
    rect.setAttribute('data-chessmate-heat-sq', it.sq);
    rect.setAttribute('data-chessmate-heat-kind', it.kind);
    rect.setAttribute('data-chessmate-heat-tier', String(it.tier));
    rect.setAttribute('x', String(f(it.box.x + inset)));
    rect.setAttribute('y', String(f(it.box.y + inset)));
    rect.setAttribute('width', String(f(it.box.size - inset * 2)));
    rect.setAttribute('height', String(f(it.box.size - inset * 2)));
    rect.setAttribute('rx', '1.2');
    rect.setAttribute('fill', fill);
    rect.setAttribute('fill-opacity', String(fillOp));
    rect.setAttribute('stroke', stroke);
    rect.setAttribute('stroke-width', strokeWidth);
    rect.setAttribute('stroke-opacity', strokeOp);
    rect.setAttribute('pointer-events', 'none');
    if (isProtect && !reduced) {
      const hiOp = f(Math.min(0.32, fillOp + 0.05));
      rect.appendChild(anim(doc, 'animate', {
        attributeName: 'fill-opacity',
        values: `${fillOp};${hiOp};${fillOp}`,
        dur: '2.2s',
        repeatCount: 'indefinite',
      }));
    }
    g.appendChild(rect);
  }

  // Always insert as the first (bottom-most) child <g> inside the overlay SVG
  const first = svg.firstChild || svg.children?.[0] || null;
  if (first && typeof svg.insertBefore === 'function') {
    svg.insertBefore(g, first);
  } else {
    svg.appendChild(g);
    if (first && Array.isArray(svg.childNodes) && svg.childNodes.length > 1) {
      const idx = svg.childNodes.indexOf(g);
      if (idx > 0) {
        svg.childNodes.splice(idx, 1);
        svg.childNodes.unshift(g);
      }
    } else if (first && Array.isArray(svg.children) && svg.children.length > 1) {
      const idx = svg.children.indexOf(g);
      if (idx > 0) {
        svg.children.splice(idx, 1);
        svg.children.unshift(g);
      }
    }
  }
  return svg;
}

/** Stateful overlay controller wrapping all nine independent SVG layers (heatmap, arrow, blunder marks, threats, planned threats, mate sequence, tactic sequence, piece hint, vision branches). */
export function createOverlayController(boardEl, doc = boardEl?.ownerDocument) {
  return {
    drawBoardHeat: (cells, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return drawBoardHeat(boardEl, cells, doc, o);
    },
    clearBoardHeat: () => clearBoardHeat(boardEl),
    updateArrow: (move, opts = {}) => updateArrow(boardEl, move, doc, opts),
    removeArrow: () => removeArrow(boardEl),
    showBlunderMarks: (mark, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return showBlunderMarks(boardEl, mark, doc, o);
    },
    drawBlunderMark: (mark, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return showBlunderMarks(boardEl, mark, doc, o);
    },
    clearBlunderMarks: (clearTimer) => clearBlunderMarks(boardEl, clearTimer),
    drawThreats: (threats, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return drawThreats(boardEl, threats, doc, o);
    },
    clearThreats: () => clearThreats(boardEl),
    drawPlannedThreats: (threats, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return drawPlannedThreats(boardEl, threats, doc, o);
    },
    clearPlannedThreats: () => clearPlannedThreats(boardEl),
    drawMateSequence: (sequence, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return drawMateSequence(boardEl, sequence, doc, o);
    },
    clearMateSequence: () => clearMateSequence(boardEl),
    drawTacticSequence: (sequence, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return drawTacticSequence(boardEl, sequence, doc, o);
    },
    clearTacticSequence: () => clearTacticSequence(boardEl),
    drawPieceHint: (square, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return drawPieceHint(boardEl, square, doc, o);
    },
    clearPieceHint: () => clearPieceHint(boardEl),
    drawVisionBranches: (branches, flipped, opts = {}) => {
      const o = typeof flipped === 'boolean'
        ? { ...opts, flipped }
        : (flipped && typeof flipped === 'object' ? { ...flipped, ...opts } : opts);
      return drawVisionBranches(boardEl, branches, doc, o);
    },
    clearVisionBranches: () => clearVisionBranches(boardEl),
    clear: () => {
      clearBoardHeat(boardEl);
      removeArrow(boardEl);
      clearBlunderMarks(boardEl);
      clearThreats(boardEl);
      clearPlannedThreats(boardEl);
      clearMateSequence(boardEl);
      clearTacticSequence(boardEl);
      clearPieceHint(boardEl);
      clearVisionBranches(boardEl);
    },
  };
}
