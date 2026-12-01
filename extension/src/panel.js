// Side panel (M3). All text goes through textContent, never innerHTML.
const PANEL_ATTR = 'data-chessmate-panel';
export const PANEL_WIDTH = 260;
const GAP = 16;

/** Pure placement: right of the board if it fits, else fixed top-right of the viewport. */
export function panelPosition(rect, vw, vh, width = PANEL_WIDTH) {
  if (rect && rect.width > 0 && rect.height > 0 && rect.right + GAP + width <= vw) {
    return { left: Math.round(rect.right + GAP), top: Math.max(8, Math.round(rect.top)), width };
  }
  return { left: Math.max(8, vw - width - 16), top: 72, width: Math.min(width, Math.max(120, vw - 16)) };
}

/** "e2e4" / {from,to,promotion} -> "e2 → e4" (promotion appended, e.g. "e7 → e8=Q"). */
export function moveLabel(best) {
  const s = !best ? '' : typeof best === 'string' ? best : `${best.from || ''}${best.to || ''}${best.promotion || ''}`;
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(s);
  if (!m) return s || '';
  return `${m[1]} → ${m[2]}${m[3] ? '=' + m[3].toUpperCase() : ''}`;
}

export function findPanel(doc) { return doc.querySelector(`[${PANEL_ATTR}]`); }

export function createPanel({ doc = document, getBoard = () => null, openOptions = () => {} } = {}) {
  const win = doc.defaultView;
  let root = null, els = null;

  function build() {
    root = doc.createElement('div');
    root.setAttribute(PANEL_ATTR, '');
    Object.assign(root.style, {
      position: 'fixed', zIndex: '2147483000', pointerEvents: 'none', display: 'none',
      boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px',
      background: 'rgba(38,36,33,0.94)', color: '#f2f2f2', font: '13px/1.4 system-ui, sans-serif',
      boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
    });
    const mk = (tag, css) => { const e = doc.createElement(tag); Object.assign(e.style, css || {}); root.appendChild(e); return e; };
    els = {
      title: mk('div', { fontWeight: '700', color: '#81b64c', marginBottom: '4px' }),
      move: mk('div', { fontSize: '16px', fontWeight: '600', marginBottom: '4px' }),
      text: mk('div', {}),
      hint: mk('div', { marginTop: '6px', fontSize: '11px', opacity: '0.75' }),
    };
    els.title.textContent = 'ChessMate';
    els.link = doc.createElement('a');
    Object.assign(els.link.style, { pointerEvents: 'auto', color: '#9ccc65', cursor: 'pointer', textDecoration: 'underline' });
    els.link.setAttribute('role', 'button');
    els.link.textContent = 'add an API key in options';
    els.link.addEventListener('click', (e) => { e.preventDefault(); openOptions(); });
    (doc.body || doc.documentElement).appendChild(root);
  }

  function place() {
    const b = getBoard();
    const rect = b?.getBoundingClientRect ? b.getBoundingClientRect() : null;
    const p = panelPosition(rect, win?.innerWidth || 1280, win?.innerHeight || 800);
    root.style.left = `${p.left}px`; root.style.top = `${p.top}px`; root.style.width = `${p.width}px`;
  }

  function show() { if (!root) build(); place(); root.style.display = 'block'; }

  function setHint(source) {
    els.hint.textContent = '';
    if (source === 'llm') { els.hint.textContent = 'Source: AI'; return; }
    els.hint.append(doc.createTextNode('Source: basic · '), els.link);
  }

  return {
    thinking(best) {
      show();
      els.move.textContent = moveLabel(best);
      els.text.textContent = 'Thinking…';
      els.hint.textContent = '';
    },
    result(best, { text, source } = {}) {
      show();
      els.move.textContent = moveLabel(best);
      els.text.textContent = text || '';
      setHint(source);
    },
    reposition() { if (root && root.style.display !== 'none') place(); },
    clear() { if (root) { root.style.display = 'none'; els.text.textContent = ''; els.move.textContent = ''; els.hint.textContent = ''; } },
    destroy() { if (root) { root.remove(); root = null; els = null; } },
  };
}

/**
 * Ask the background service worker for a rationale; local fallback if messaging fails.
 * `fallback` is rationale.js fallbackText. Never rejects.
 */
export async function requestRationale(input, { sendMessage, fallback }) {
  const msg = { type: 'chessmate:explain', input: {
    fen: input.fen, best: input.best, pv: input.pv, eval: input.eval, evalCp: input.evalCp, mate: input.mate } };
  try {
    const r = await sendMessage(msg);
    if (r && typeof r.text === 'string' && r.text) return { text: r.text, source: r.source === 'llm' ? 'llm' : 'fallback' };
  } catch { /* fall through */ }
  return { text: fallback(input), source: 'fallback' };
}

/** Panel state driver with stale-result protection. */
export function createPanelFlow({ panel, explain }) {
  let gen = 0;
  return {
    show(best, res, fen) {
      const my = ++gen;
      panel.thinking(best);
      return Promise.resolve(explain({ ...res, best, fen })).then((r) => { if (my === gen) panel.result(best, r); });
    },
    clear() { gen++; panel.clear(); },
  };
}
