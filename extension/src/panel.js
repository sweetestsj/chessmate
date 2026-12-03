// Side panel (M3). All text goes through textContent, never innerHTML.
import { moveFacts } from './san.js';
import { prefersReducedMotion } from './overlay.js';
import { explainMove } from './explainer.js';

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
  if (source === 'engine' && !reason) return { text: 'Source: Engine', link: null };
  if (!reason || reason === 'no key') return { text: 'Source: Engine · no API key · ', link: 'add an API key in options' };
  return { text: `Source: Engine · AI error: ${String(reason).slice(0, 80)} · `, link: 'check options' };
}

// Idempotent DOM writes (issue #20): setAttribute()/textContent= always queue a MutationRecord, even with an identical
// value. Re-writing the same value on every observer tick made the page observer re-trigger itself forever.
const getAttr = (el, k) => (el.getAttribute ? el.getAttribute(k) : el.attrs ? el.attrs[k] : undefined);
export const setAttrIfChanged = (el, k, v) => { v = String(v); if (getAttr(el, k) !== v) el.setAttribute(k, v); };
export const setTextIfChanged = (el, t) => { if (el.textContent !== t) el.textContent = t; };

export function createPanel({ doc = document, getBoard = () => null, openOptions = () => {}, modes = [], getMode = () => null, onModeChange = () => {} } = {}) {
  const win = doc.defaultView;
  let root = null, els = null, collapsed = false, activeMode = null, hasSuggestion = false, bannerSpec = null, warningText = null, animKey = null;
  const sticky = () => !!(bannerSpec || warningText);
  const idleDisplay = () => (sticky() ? 'flex' : 'none');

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
    els.note = add(els.body, 'div', { marginTop: '4px', fontSize: '11px', fontStyle: 'italic', color: '#ffd479' });
    els.hint = add(els.body, 'div', { marginTop: '6px', fontSize: '11px', opacity: '0.75' });
    els.link = doc.createElement('a');
    Object.assign(els.link.style, { pointerEvents: 'auto', color: '#9ccc65', cursor: 'pointer', textDecoration: 'underline' });
    els.link.setAttribute('role', 'button');
    els.link.addEventListener('click', (e) => { e.preventDefault(); openOptions(); });
    // compact segmented mode control: in the header block (outside the collapsible body) so it is always visible (footer row)
    els.modes = add(root, 'div', { display: modes.length ? 'flex' : 'none', pointerEvents: 'auto', margin: '8px 0 0', borderRadius: '6px', overflow: 'hidden',
      border: '1px solid rgba(255,255,255,0.18)' });
    els.modes.setAttribute('role', 'radiogroup');
    els.modes.setAttribute('aria-label', 'Suggestion mode');
    els.modeBtns = {};
    for (const m of modes) {
      const b = add(els.modes, 'div', { flex: '1 1 0', textAlign: 'center', cursor: 'pointer', userSelect: 'none', padding: '3px 6px', fontSize: '12px', fontWeight: '600' });
      b.textContent = m.label;
      b.setAttribute('role', 'radio');
      b.setAttribute('tabindex', '0');
      if (m.title) b.setAttribute('title', m.title);
      const pick = (e) => { e.preventDefault?.(); e.stopPropagation?.(); onModeChange(m.id); };
      b.addEventListener('click', pick);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') pick(e); });
      els.modeBtns[m.id] = b;
    }
    // fair-play warning (live games vs a person): always visible, not part of the collapsible body, no dismiss control
    els.warn = add(root, 'div', { display: 'none', margin: '6px 0 2px', padding: '6px 8px', borderRadius: '6px', fontWeight: '700', fontSize: '13px', lineHeight: '1.35',
      color: '#ffffff', background: '#b3261e', border: '2px solid #ffb4ab', pointerEvents: 'none' });
    els.warn.setAttribute('role', 'alert');
    els.warn.setAttribute('data-chessmate-warning', 'live-game');
    applyWarning();
    applyMode(activeMode ?? getMode());
    applyBanner();
    applyCollapsed();
    (doc.body || doc.documentElement).appendChild(root);
  }

  function applyWarning() {
    if (!els || !els.warn) return;
    if (warningText) { setTextIfChanged(els.warn, `⛔ ${warningText}`); els.warn.style.display = 'block'; } else { els.warn.style.display = 'none'; setTextIfChanged(els.warn, ''); }
  }

  function applyMode(id) {
    activeMode = id;
    if (!els || !els.modeBtns) return;
    for (const [mid, b] of Object.entries(els.modeBtns)) {
      const on = mid === id;
      b.setAttribute('aria-checked', String(on));
      b.style.background = on ? '#81b64c' : 'rgba(255,255,255,0.06)';
      b.style.color = on ? '#1b1b1b' : '#f4f4f4';
    }
  }

  function applyCollapsed() {
    els.body.style.display = collapsed || !hasSuggestion ? 'none' : 'block';
    els.move.style.display = hasSuggestion ? 'block' : 'none';
    setTextIfChanged(els.toggle, collapsed ? '+' : '–');
    setAttrIfChanged(els.toggle, 'aria-expanded', !collapsed);
    setAttrIfChanged(els.toggle, 'aria-label', collapsed ? 'Expand ChessMate panel' : 'Collapse ChessMate panel');
  }
  // Blunder banner. User blunder: red/orange + warning icon (shakes); opponent blunder: green/gold + target icon (glows).
  const BANNERS = {
    user: { icon: '⚠', bg: '#8a1111', border: '#ff4d00', role: 'alert', label: 'Your blunder' },
    opp: { icon: '🎯', bg: '#12562a', border: '#ffd43b', role: 'status', label: 'Opponent blunder' },
  };
  // The banner element is created lazily and appended last (so the panel's child layout is unchanged when unused);
  // while it is active the panel is a flex column and CSS `order` puts the banner right under the header.
  // While the banner or the fair-play warning is shown the panel is a flex column and CSS `order` puts them under the header.
  function applyLayout() {
    if (!els) return;
    const flex = sticky();
    root.style.flexDirection = flex ? 'column' : '';
    if (root.style.display !== 'none') root.style.display = flex ? 'flex' : 'block';
    els.head.style.order = flex ? '-1' : '';
    for (const e of [els.move, els.body, els.modes]) e.style.order = flex ? '1' : '';
  }
  function applyBanner() {
    if (!els) return;
    const b = bannerSpec && BANNERS[bannerSpec.kind];
    if (!els.banner) {
      if (!b) { applyLayout(); return; }
      els.banner = doc.createElement('div');
      Object.assign(els.banner.style, { margin: '6px 0 2px', padding: '6px 8px', borderRadius: '6px', fontWeight: '700', fontSize: '13px', lineHeight: '1.35', color: '#ffffff', order: '0' });
      root.appendChild(els.banner);
    }
    applyLayout();
    if (!b) { els.banner.style.display = 'none'; setTextIfChanged(els.banner, ''); animKey = null; return; }
    setTextIfChanged(els.banner, `${b.icon} ${bannerSpec.text}`);
    els.banner.style.display = 'block';
    els.banner.style.background = b.bg;
    els.banner.style.border = `2px ${bannerSpec.kind === 'user' ? 'solid' : 'dashed'} ${b.border}`;
    setAttrIfChanged(els.banner, 'role', b.role);
    setAttrIfChanged(els.banner, 'aria-label', b.label);
    setAttrIfChanged(els.banner, 'data-chessmate-banner', bannerSpec.kind);
    const key = `${bannerSpec.kind}|${bannerSpec.text}`;
    if (key === animKey) return; // same banner re-applied: do not restart the animation
    animKey = key;
    if (typeof els.banner.animate === 'function' && !prefersReducedMotion(doc)) {
      try {
        els.banner.animate(bannerSpec.kind === 'user'
          ? [{ transform: 'translateX(0)' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(5px)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(0)' }]
          : [{ boxShadow: '0 0 0 rgba(255,212,59,0)' }, { boxShadow: '0 0 14px rgba(255,212,59,0.95)' }, { boxShadow: '0 0 0 rgba(255,212,59,0)' }],
        bannerSpec.kind === 'user' ? { duration: 500, iterations: 3 } : { duration: 1100, iterations: 4 });
      } catch { /* animation is decoration only */ }
    }
  }
  function setBanner(spec) {
    bannerSpec = spec && spec.text ? { kind: spec.kind, text: String(spec.text) } : null;
    if (bannerSpec && !root) build();
    if (!root) return;
    if (bannerSpec) show(); // the banner may need the panel while there is no suggestion (opponent's turn)
    applyBanner();
    applyCollapsed();
    if (!bannerSpec && !hasSuggestion) root.style.display = idleDisplay();
    else if (!bannerSpec) root.style.display = sticky() ? 'flex' : 'block';
  }

  /** Persistent, prominent warning (not collapsible/dismissable). Pass null to remove. */
  function setWarning(text) {
    const t = text ? String(text) : null;
    if (t === warningText) return;
    warningText = t;
    if (warningText && !root) build();
    if (!root) return;
    applyWarning();
    if (warningText) { place(); root.style.display = 'flex'; } else if (!sticky() && !hasSuggestion) root.style.display = 'none';
    applyLayout();
  }

  function setCollapsed(v) { collapsed = !!v; if (els) applyCollapsed(); }

  function place() {
    const b = getBoard();
    const rect = b?.getBoundingClientRect ? b.getBoundingClientRect() : null;
    const p = panelPosition(rect, win?.innerWidth || 1280, win?.innerHeight || 800, PANEL_WIDTH, findMoveListBottom(doc));
    root.style.left = `${p.left}px`; root.style.top = `${p.top}px`; root.style.width = `${p.width}px`;
  }

  function show() { if (!root) build(); place(); root.style.display = sticky() ? 'flex' : 'block'; }

  function setHint(source, reason) {
    els.hint.textContent = '';
    const { text, link } = reasonLine(source, reason);
    els.hint.append(doc.createTextNode(text));
    if (link) { els.link.textContent = link; els.hint.append(els.link); }
  }
  const heading = (best, san) => san || moveLabel(best);

  return {
    thinking(best, san, note) {
      hasSuggestion = true;
      show();
      applyCollapsed();
      els.move.textContent = heading(best, san);
      els.text.textContent = 'Thinking…';
      els.note.textContent = note || '';
      els.hint.textContent = '';
    },
    result(best, { text, source, reason, san, note } = {}) {
      hasSuggestion = true;
      show();
      applyCollapsed();
      els.move.textContent = heading(best, san);
      els.note.textContent = note || '';
      els.text.textContent = text || '';
      setHint(source, reason);
    },
    setMode(id) { applyMode(id); },
    setBanner,
    setWarning,
    getWarning: () => warningText,
    getBanner: () => bannerSpec,
    setCollapsed,
    isCollapsed: () => collapsed,
    reposition() { if (root && root.style.display !== 'none') place(); },
    clear() { hasSuggestion = false; if (root) { root.style.display = idleDisplay(); applyCollapsed(); for (const k of ['text', 'note', 'move', 'hint']) setTextIfChanged(els[k], ''); } },
    destroy() { if (root) { root.remove(); root = null; els = null; } },
  };
}

/**
 * Ask the background service worker for a rationale; local fallback if messaging fails.
 * `fallback` is rationale.js fallbackText / explainer.js explainMove. Never rejects.
 */
export async function requestRationale(input, { sendMessage, fallback = explainMove }) {
  const msg = { type: 'chessmate:explain', input: {
    fen: input.fen, best: input.best, pv: input.pv, eval: input.eval, evalCp: input.evalCp, mate: input.mate,
    lines: input.lines, mode: input.mode, idea: input.idea } };
  try {
    const r = await sendMessage(msg);
    if (r && typeof r.text === 'string' && r.text) {
      if (r.source === 'llm') return { text: r.text, source: 'llm' };
      const reason = typeof r.reason === 'string' ? r.reason.slice(0, 80) : undefined;
      if (r.source === 'engine') return { text: r.text, source: 'engine', ...(reason ? { reason } : {}) };
      return { text: r.text, source: 'fallback', reason };
    }
  } catch { /* fall through */ }
  return { text: fallback(input), source: 'fallback', reason: 'extension messaging failed' };
}

/** Panel state driver with instant engine explanation and stale-result protection. */
export function createPanelFlow({ panel, explain, instantExplain = explainMove, shouldUseAi = () => Boolean(explain) }) {
  let gen = 0;
  return {
    show(best, res, fen, { mode, idea, note } = {}) {
      const my = ++gen;
      let san = null;
      try { san = moveFacts(fen, best)?.san || null; } catch { /* heading falls back to coordinates */ }
      const input = { ...res, best, fen, mode, idea };
      let instantText = '';
      try { instantText = instantExplain(input); } catch { instantText = explainMove(input); }
      panel.result(best, { text: instantText, source: 'engine', san, note });
      let wantAi = false;
      try { wantAi = Boolean(shouldUseAi()); } catch { wantAi = false; }
      if (!wantAi || !explain) return Promise.resolve({ text: instantText, source: 'engine' });
      return Promise.resolve(explain(input)).then((r) => {
        if (my !== gen) return;
        if (r && r.source === 'llm' && r.text) {
          panel.result(best, { text: r.text, source: 'llm', san, note });
        } else if (r && r.source === 'engine' && !r.reason) {
          panel.result(best, { text: instantText, source: 'engine', san, note });
        } else {
          panel.result(best, { text: instantText, source: 'fallback', reason: r?.reason, san, note });
        }
      });
    },
    clear() { gen++; panel.clear(); },
  };
}
