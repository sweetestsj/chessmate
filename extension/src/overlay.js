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

/** Draw/replace the arrow for `move` ({from,to}). Orientation read from the board class. */
export function updateArrow(boardEl, move, doc = boardEl.ownerDocument) {
  if (!move) return removeArrow(boardEl);
  const geo = arrowGeometry(move.from, move.to, orientation(boardEl.className || ''));
  if (!geo) return removeArrow(boardEl);
  const svg = createOverlay(boardEl, doc);
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute('opacity', '0.8');
  g.setAttribute('fill', '#2f9e44');
  const line = doc.createElementNS(NS, 'line');
  for (const [k, v] of Object.entries(geo.line)) line.setAttribute(k, String(v));
  line.setAttribute('stroke', '#2f9e44');
  line.setAttribute('stroke-width', String(geo.strokeWidth));
  line.setAttribute('stroke-linecap', 'round');
  const head = doc.createElementNS(NS, 'polygon');
  head.setAttribute('points', geo.headPoints);
  g.appendChild(line);
  g.appendChild(head);
  svg.appendChild(g);
  return svg;
}

/** Remove the arrow (and the overlay element). Safe to call repeatedly. */
export function removeArrow(boardEl) {
  const svg = boardEl && findOverlay(boardEl);
  if (svg && svg.parentNode) svg.parentNode.removeChild(svg);
}
