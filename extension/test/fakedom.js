// Minimal DOM + MutationObserver + clock for node tests (issue #20). Mutation semantics follow Blink/the DOM spec closely
// where it matters for feedback loops:
//  - setAttribute() ALWAYS queues an attributes record, even when the value is unchanged;
//  - textContent= on an element with a single text child queues characterData (always); otherwise childList;
//  - style property writes queue a `style` attributes record only when the value actually changes;
//  - records are delivered in a microtask; mutations made inside a callback queue a new delivery (=> a runaway loop
//    never yields to timers). The fake detects that: after `maxDeliveries` it stops delivering and sets dom.runaway.

export function createClock(start = 0) {
  let t = start, seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer(fn, ms = 0) { const id = ++seq; timers.set(id, { at: t + ms, fn, id }); return id; },
    clearTimer(id) { timers.delete(id); },
    advance(ms) { // run due timers in order, advancing time
      const end = t + ms;
      for (;;) {
        const due = [...timers.values()].filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        timers.delete(due.id); t = Math.max(t, due.at); due.fn();
      }
      t = end;
    },
    get pending() { return timers.size; },
  };
}

class TextNode {
  constructor(dom, data) { this.dom = dom; this.nodeType = 3; this._data = String(data); this.parentNode = null; }
  get data() { return this._data; }
  set data(v) { this._data = String(v); this.dom._record({ type: 'characterData', target: this }); }
  get textContent() { return this._data; }
}

function parseCompound(c) {
  const m = { tag: null, classes: [], attrs: [] };
  const re = /^([a-z][\w-]*)?((?:\.[\w-]+|\[[^\]]+\])*)$/i.exec(c);
  if (!re) throw new Error(`fake selector unsupported: ${c}`);
  m.tag = re[1] ? re[1].toLowerCase() : null;
  for (const p of re[2].match(/\.[\w-]+|\[[^\]]+\]/g) || []) {
    if (p[0] === '.') m.classes.push(p.slice(1));
    else { const a = /^\[([\w-]+)(?:(\*?)=["']?([^"'\]]*)["']?)?\]$/.exec(p); m.attrs.push({ name: a[1], op: a[2] === '*' ? '*=' : a[3] !== undefined ? '=' : null, val: a[3] }); }
  }
  return m;
}
const parseSelector = (sel) => sel.split(',').map((s) => s.trim().split(/\s+/).map(parseCompound));

export class Element {
  constructor(dom, tag, ns) {
    this.dom = dom; this.nodeType = 1; this.tagName = String(tag).toUpperCase(); this.tag = String(tag).toLowerCase(); this.namespaceURI = ns || null;
    this.parentNode = null; this.childNodes = []; this._attrs = new Map(); this._listeners = {};
    const css = new Map();
    this.style = new Proxy({}, {
      set: (_, k, v) => { v = String(v); if (css.get(k) !== v) { css.set(k, v); dom._record({ type: 'attributes', target: this, attributeName: 'style' }); } return true; },
      get: (_, k) => (css.has(k) ? css.get(k) : ''),
    });
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  hasAttribute(k) { return this._attrs.has(k); }
  setAttribute(k, v) { this._attrs.set(k, String(v)); this.dom._record({ type: 'attributes', target: this, attributeName: k }); } // always queues
  removeAttribute(k) { if (this._attrs.delete(k)) this.dom._record({ type: 'attributes', target: this, attributeName: k }); }
  get className() { return this._attrs.get('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get id() { return this._attrs.get('id') || ''; }
  appendChild(c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this; this.childNodes.push(c);
    this.dom._record({ type: 'childList', target: this, addedNodes: [c], removedNodes: [] });
    return c;
  }
  insertBefore(c, ref) {
    if (!ref) return this.appendChild(c);
    if (c === ref) return c;
    if (c.parentNode) c.parentNode.removeChild(c);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(c);
    c.parentNode = this; this.childNodes.splice(idx, 0, c);
    this.dom._record({ type: 'childList', target: this, addedNodes: [c], removedNodes: [] });
    return c;
  }
  append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? this.dom.createTextNode(c) : c); }
  removeChild(c) {
    const i = this.childNodes.indexOf(c); if (i < 0) return c;
    this.childNodes.splice(i, 1); c.parentNode = null;
    this.dom._record({ type: 'childList', target: this, addedNodes: [], removedNodes: [c] });
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) {
    v = String(v);
    if (this.childNodes.length === 1 && this.childNodes[0].nodeType === 3) { this.childNodes[0].data = v; return; } // Blink: setData => characterData record, even if equal
    const old = this.childNodes.splice(0); old.forEach((c) => { c.parentNode = null; });
    const added = v ? [this.dom.createTextNode(v)] : [];
    added.forEach((c) => { c.parentNode = this; this.childNodes.push(c); });
    if (old.length || added.length) this.dom._record({ type: 'childList', target: this, addedNodes: added, removedNodes: old });
  }
  addEventListener(t, fn) { if (typeof fn === 'function') (this._listeners[t] ||= []).push(fn); }
  removeEventListener(t, fn) {
    const arr = this._listeners[t];
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev) { for (const fn of [...(this._listeners[ev?.type] || [])]) fn(ev); }
  click() { this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} }); }
  getBoundingClientRect() { return this.dom.rect(this); }
  contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; }
  _matchCompound(m) {
    if (m.tag && this.tag !== m.tag) return false;
    const cls = this.className.split(/\s+/);
    if (!m.classes.every((c) => cls.includes(c))) return false;
    return m.attrs.every((a) => {
      const v = this.getAttribute(a.name);
      if (v === null) return false;
      if (!a.op) return true;
      return a.op === '=' ? v === a.val : v.includes(a.val);
    });
  }
  _matchesParsed(alts) {
    return alts.some((chain) => {
      let el = this; let i = chain.length - 1;
      if (!el._matchCompound(chain[i])) return false;
      for (i--; i >= 0; i--) { el = el.parentNode; while (el && !(el.nodeType === 1 && el._matchCompound(chain[i]))) el = el.parentNode; if (!el) return false; }
      return true;
    });
  }
  matches(sel) { return this._matchesParsed(parseSelector(sel)); }
  closest(sel) { const alts = parseSelector(sel); for (let e = this; e; e = e.parentNode) if (e.nodeType === 1 && e._matchesParsed(alts)) return e; return null; }
  querySelectorAll(sel) {
    this.dom.queries++; this.dom.onQuery(sel);
    const alts = parseSelector(sel), out = [];
    const walk = (n) => { for (const c of n.childNodes) if (c.nodeType === 1) { if (c._matchesParsed(alts)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get ownerDocument() { return this.dom.doc; }
}

function makeEmitter(extra = {}) {
  const listeners = {};
  return Object.assign(extra, {
    addEventListener(t, fn) { if (typeof fn === 'function') (listeners[t] ||= []).push(fn); },
    removeEventListener(t, fn) {
      const arr = listeners[t];
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev) { for (const fn of [...(listeners[ev?.type] || [])]) fn(ev); },
  });
}

export function createDom({ maxDeliveries = 5000, onQuery = () => {} } = {}) {
  const dom = {
    runaway: false, deliveries: 0, recordsSeen: 0, queries: 0, onQuery, observers: new Set(),
    rect: () => ({ left: 100, right: 700, top: 50, bottom: 650, width: 600, height: 600 }),
    createElement: (t) => new Element(dom, t), createElementNS: (ns, t) => new Element(dom, t, ns), createTextNode: (d) => new TextNode(dom, d),
  };
  const html = new Element(dom, 'html'), body = new Element(dom, 'body');
  html.childNodes.push(body); body.parentNode = html;
  const defaultView = makeEmitter({ innerWidth: 1400, innerHeight: 900 });
  const doc = Object.assign(Object.create(null), makeEmitter({
    documentElement: html, body, defaultView,
    createElement: dom.createElement, createElementNS: dom.createElementNS, createTextNode: dom.createTextNode,
    querySelector: (s) => html.querySelector(s), querySelectorAll: (s) => html.querySelectorAll(s),
  }));
  dom.doc = doc; dom.html = html; dom.body = body;
  let scheduled = false;
  const deliver = () => {
    scheduled = false;
    for (const o of [...dom.observers]) {
      const recs = o.queue.splice(0);
      if (!recs.length) continue;
      if (++dom.deliveries > maxDeliveries) { dom.runaway = true; dom.observers.clear(); return; }
      o.cb(recs, o);
    }
  };
  dom._record = (r) => {
    r.addedNodes = r.addedNodes || []; r.removedNodes = r.removedNodes || [];
    for (const o of dom.observers) {
      if (o.root && (o.root === r.target || o.root.contains(r.target)) && o.opts[r.type === 'attributes' ? 'attributes' : r.type]) { o.queue.push(r); dom.recordsSeen++; }
    }
    if (!scheduled && [...dom.observers].some((o) => o.queue.length)) { scheduled = true; queueMicrotask(deliver); }
  };
  class MutationObserver {
    constructor(cb) { this.cb = cb; this.queue = []; this.root = null; }
    observe(root, opts) { this.root = root; this.opts = opts; dom.observers.add(this); }
    disconnect() { dom.observers.delete(this); this.queue = []; }
    takeRecords() { return this.queue.splice(0); }
  }
  dom.MutationObserver = MutationObserver;

  // ---- chess.com-shaped fixtures ----
  const START = { a: 'r', b: 'n', c: 'b', d: 'q', e: 'k', f: 'b', g: 'n', h: 'r' };
  dom.makeBoard = ({ flipped = false, moves = [] } = {}) => {
    const b = dom.createElement('wc-chess-board');
    b.className = `board${flipped ? ' flipped' : ''}`;
    const put = (pc, sq) => { const p = dom.createElement('div'); p.className = `piece ${pc} square-${sq}`; b.appendChild(p); return p; };
    dom.pieces = {};
    'abcdefgh'.split('').forEach((f, i) => {
      const file = i + 1;
      dom.pieces[`${f}1`] = put(`w${START[f] === 'k' ? 'k' : START[f]}`, `${file}1`);
      dom.pieces[`${f}2`] = put('wp', `${file}2`);
      dom.pieces[`${f}7`] = put('bp', `${file}7`);
      dom.pieces[`${f}8`] = put(`b${START[f]}`, `${file}8`);
    });
    return b;
  };
  /** Live game page /game/<id>: board, ticking clocks, EMPTY move list (as in the owner's screenshot), ad churn area. */
  dom.makeLivePage = ({ moveListEmpty = true, moves = [] } = {}) => {
    const layout = dom.createElement('div'); layout.className = 'board-layout-main';
    const top = dom.createElement('div'); top.className = 'clock-component clock-top';
    const topT = dom.createElement('span'); topT.className = 'clock-time-monospace'; topT.textContent = '5:00'; top.appendChild(topT);
    const board = dom.makeBoard();
    const bottom = dom.createElement('div'); bottom.className = 'clock-component clock-bottom';
    const botT = dom.createElement('span'); botT.className = 'clock-time-monospace'; botT.textContent = '5:00'; bottom.appendChild(botT);
    layout.append(top, board, bottom);
    const side = dom.createElement('div'); side.className = 'sidebar-play-component';
    const ml = dom.createElement('wc-simple-move-list'); ml.className = 'move-list-wrapper-component';
    side.appendChild(ml);
    const ad = dom.createElement('div'); ad.className = 'ad-slot'; const adT = dom.createElement('div'); adT.textContent = 'ad'; ad.appendChild(adT);
    dom.body.append(layout, side, ad);
    dom.ticks = { topT, botT, adT, ad };
    const addMove = (san, i) => {
      const row = dom.createElement('div'); row.className = 'move';
      const node = dom.createElement('div'); node.className = 'node white node-highlight-content'; node.textContent = san; row.appendChild(node); ml.appendChild(row);
    };
    if (!moveListEmpty) moves.forEach(addMove);
    return { layout, board, ml, addMove, topT, botT };
  };
  /** chess.com style piece move: change the class square-XY of the piece element. */
  dom.movePiece = (from, to) => {
    const p = dom.pieces[from]; const [f, r] = [from.charCodeAt(0) - 96, from[1]]; const [tf, tr] = [to.charCodeAt(0) - 96, to[1]];
    p.className = p.className.replace(`square-${f}${r}`, `square-${tf}${tr}`); dom.pieces[to] = p; delete dom.pieces[from];
  };
  return dom;
}

export const tick = () => new Promise((r) => setImmediate(r));
