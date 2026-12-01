// Side panel (M3). All text goes through textContent, never innerHTML.
import { moveFacts } from './san.js';

const PANEL_ATTR = 'data-chessmate-panel';
export const PANEL_WIDTH = 260;
const GAP = 16;
const EST_HEIGHT = 190; // rough panel height, used only for corner fallback

/**
 * Pure placement. chess.com's right column is: bot chat bubble + header (top), move list, then the
 * control buttons (bottom). The free band is roughly the middle/lower-middle of the column, so we sit
 * beside the board at ~47% of its height (never over the chat/header). `anchorTop` (optional, the bottom
 * of the move list) can push us lower. If there is no room beside the board, use the bottom-right
 * viewport corner (never top-right, which covers site UI).
 */
export function panelPosition(rect, vw, vh, width = PANEL_WIDTH, anchorTop = null) {
  const room = rect && rect.width > 0 && rect.height > 0 ? vw - (rect.right + GAP) - 12 : -1;
  if (room >= 200) {
    const w = Math.min(width, room);
    let top = rect.top + rect.height * 0.47;
    if (anchorTop != null && anchorTop > top && anchorTop < rect.top + rect.height * 0.62) top = anchorTop + 8;
    top = Math.max(8, Math.min(Math.round(top), vh - EST_HEIGHT - 8));
    return { left: Math.round(rect.right + GAP), top, width: w };
  }
  const w = Math.min(width, Math.max(120, vw - 16));
  return { left: Math.max(8, vw - w - 16), top: Math.max(8, vh - EST_HEIGHT - 16), width: w };
}

/** "e2e4" / {from,to,promotion} -> "e2 → e4" (promotion appended, e.g. "e7 → e8=Q"). */
export function moveLabel(best) {
  const s = !best ? '' : typeof best === 'string' ? best : `${best.from || ''}${best.to || ''}${best.promotion || ''}`;
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(s);
  if (!m) return s || '';
  return `${m[1]} → ${m[2]}${m[3] ? '=' + m[3].toUpperCase() : ''}`;
}

export function findPanel(doc) { return doc.querySelector(`[${PANEL_ATTR}]`); }

const MOVELIST_SELECTORS = ['wc-simple-move-list', 'wc-move-list', '.move-list-wrapper-component', '[class*="move-list"]'];

function findMoveListBottom(doc) {
  for (const sel of MOVELIST_SELECTORS) {
    try {
      const el = doc.querySelector?.(sel);
      const r = el?.getBoundingClientRect?.();
      if (r && r.height > 0) return r.bottom;
    } catch { /* ignore */ }
  }
  return null;
}

export function reasonLine(source, reason) {
  if (source === 'llm') return { text: 'Source: AI', link: null };
  if (!reason || reason === 'no key') return { text: 'Source: basic tip · no API key · ', link: 'add an API key in options' };
  return { text: `Source: basic tip · AI error: ${String(reason).slice(0, 80)} · `, link: 'check options' };
}

export function createPanel({ doc = document, getBoard = () => null, openOptions = () => {} } = {}) {
  const win = doc.defaultView;
  let root = null, els = null, collapsed = false;

  function build() {
    root = doc.createElement('div');
    root.setAttribute(PANEL_ATTR, '');
    Object.assign(root.style, {
      position: 'fixed', zIndex: '2147483000', pointerEvents: 'none', display: 'none',
      boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px', maxHeight: '60vh', overflow: 'hidden',
      background: 'rgba(30,29,27,0.96)', color: '#f4f4f4', font: '14px/1.45 system-ui, sans-serif',
      border: '1px solid rgba(255,255,255,0.12)', boxShadow: '0 2px 10px rgba(0,0,0,0.45)',
    });
    const add = (parent, tag, css) => { const e = doc.createElement(tag); Object.assign(e.style, css || {}); parent.appendChild(e); return e; };
    const head = add(root, 'div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between' });
    els = { head };
    els.title = add(head, 'div', { fontWeight: '700', fontSize: '12px', letterSpacing: '0.04em', textTransform: 'uppercase', color: '#81b64c' });
    els.toggle = add(head, 'div', { pointerEvents: 'auto', cursor: 'pointer', width: '22px', height: '22px', lineHeight: '20px', textAlign: 'center',
      borderRadius: '4px', background: 'rgba(255,255,255,0.1)', userSelect: 'none', fontSize: '16px' });
    els.title.textContent = 'ChessMate';
    els.toggle.setAttribute('role', 'button');
    els.toggle.addEventListener('click', (e) => { e.preventDefault?.(); e.stopPropagation?.(); setCollapsed(!collapsed); });
    els.move = add(root, 'div', { fontSize: '22px', fontWeight: '700', margin: '4px 0 2px' });
    els.body = add(root, 'div', {});
    els.whyLabel = add(els.body, 'div', { fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.04em', opacity: '0.7' });
    els.whyLabel.textContent = 'Why';
    els.text = add(els.body, 'div', { color: '#ffffff' });
    els.hint = add(els.body, 'div', { marginTop: '6px', fontSize: '11px', opacity: '0.75' });
    els.link = doc.createElement('a');
    Object.assign(els.link.style, { pointerEvents: 'auto', color: '#9ccc65', cursor: 'pointer', textDecoration: 'underline' });
    els.link.setAttribute('role', 'button');
    els.link.addEventListener('click', (e) => { e.preventDefault(); openOptions(); });
    applyCollapsed();
    (doc.body || doc.documentElement).appendChild(root);
  }

  function applyCollapsed() {
    els.body.style.display = collapsed ? 'none' : 'block';
    els.toggle.textContent = collapsed ? '+' : '–';
    els.toggle.setAttribute('aria-expanded', String(!collapsed));
    els.toggle.setAttribute('aria-label', collapsed ? 'Expand ChessMate panel' : 'Collapse ChessMate panel');
  }
  function setCollapsed(v) { collapsed = !!v; if (els) applyCollapsed(); }

  function place() {
    const b = getBoard();
    const rect = b?.getBoundingClientRect ? b.getBoundingClientRect() : null;
    const p = panelPosition(rect, win?.innerWidth || 1280, win?.innerHeight || 800, PANEL_WIDTH, findMoveListBottom(doc));
    root.style.left = `${p.left}px`; root.style.top = `${p.top}px`; root.style.width = `${p.width}px`;
  }

  function show() { if (!root) build(); place(); root.style.display = 'block'; }

  function setHint(source, reason) {
    els.hint.textContent = '';
    const { text, link } = reasonLine(source, reason);
    els.hint.append(doc.createTextNode(text));
    if (link) { els.link.textContent = link; els.hint.append(els.link); }
  }
  const heading = (best, san) => san || moveLabel(best);

  return {
    thinking(best, san) {
      show();
      els.move.textContent = heading(best, san);
      els.text.textContent = 'Thinking…';
      els.hint.textContent = '';
    },
    result(best, { text, source, reason, san } = {}) {
      show();
      els.move.textContent = heading(best, san);
      els.text.textContent = text || '';
      setHint(source, reason);
    },
    setCollapsed,
    isCollapsed: () => collapsed,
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
    if (r && typeof r.text === 'string' && r.text) {
      const llm = r.source === 'llm';
      return llm ? { text: r.text, source: 'llm' } : { text: r.text, source: 'fallback', reason: typeof r.reason === 'string' ? r.reason.slice(0, 80) : undefined };
    }
  } catch { /* fall through */ }
  return { text: fallback(input), source: 'fallback', reason: 'extension messaging failed' };
}

/** Panel state driver with stale-result protection. */
export function createPanelFlow({ panel, explain }) {
  let gen = 0;
  return {
    show(best, res, fen) {
      const my = ++gen;
      let san = null;
      try { san = moveFacts(fen, best)?.san || null; } catch { /* heading falls back to coordinates */ }
      panel.thinking(best, san);
      return Promise.resolve(explain({ ...res, best, fen })).then((r) => { if (my === gen) panel.result(best, { ...r, san }); });
    },
    clear() { gen++; panel.clear(); },
  };
}
