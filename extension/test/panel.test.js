import test from 'node:test';
import assert from 'node:assert/strict';
import {
  panelPosition, choosePanelPosition, moveLabel, reasonLine, createPanel, requestRationale, createPanelFlow, findPanel,
  PANEL_POS_KEY, PANEL_WIDTH, normalizePanelPos, clampPanelPos, loadPanelPos, savePanelPos, clearPanelPos, chessComAnalysisUrl,
  MODE_LABEL_HEIGHT, OPENING_ROW_HEIGHT, HINT_ROW_HEIGHT, COACHING_ROW_HEIGHT, BAR_HEIGHT, VISION_EST_HEIGHT, RECAP_BASE_HEIGHT, RECAP_ROW_HEIGHT, RECAP_ACTION_HEIGHT,
} from '../src/panel.js';
import { createDom, createClock, tick } from './fakedom.js';
import { handleMessage } from '../src/background.js';

function fakeDoc() {
  const mkEl = (tag) => ({ tag, style: {}, children: [], _text: '', attrs: {}, listeners: {},
    set textContent(v) { this._text = v; this.children = []; }, get textContent() { return this._text + this.children.map((c) => c.textContent ?? c.data).join(''); },
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; },
    append(...c) { this.children.push(...c); }, addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.removed = true; } });
  const body = mkEl('body');
  return { body, defaultView: { innerWidth: 1400, innerHeight: 900 },
    createElement: mkEl, createTextNode: (data) => ({ data }), querySelector: () => null };
}

test('panelPosition right of board, fallback when no room', () => {
  assert.deepEqual(panelPosition({ left: 100, right: 700, top: 50, width: 600, height: 600 }, 1400, 900),
    { left: 716, top: Math.round(50 + 600 * 0.47), width: 260 });
  const f = panelPosition({ left: 100, right: 1300, top: 50, width: 1200, height: 600 }, 1400, 900);
  assert.equal(f.left, 1400 - 260 - 16); assert.ok(f.top > 450, 'corner fallback is bottom, not over top-right site UI');
  assert.ok(panelPosition(null, 1400, 900).top > 450);
});

test('moveLabel', () => {
  assert.equal(moveLabel('e2e4'), 'e2 → e4');
  assert.equal(moveLabel({ from: 'e7', to: 'e8', promotion: 'q' }), 'e7 → e8=Q');
  assert.equal(moveLabel(null), '');
});

test('panel renders via textContent, markup not interpreted', () => {
  const doc = fakeDoc();
  const p = createPanel({ doc, getBoard: () => ({ getBoundingClientRect: () => ({ left: 0, right: 600, top: 40, width: 600, height: 600 }) }) });
  p.thinking('e2e4');
  const root = doc.body.children[0];
  assert.equal(root.style.pointerEvents, 'none');
  assert.equal(root.style.left, '616px');
  assert.ok(root.textContent.includes('Thinking…'));
  p.result('e2e4', { text: 'Engine explanation.', source: 'engine' });
  assert.ok(root.textContent.includes('Source: Engine'));
  assert.ok(!root.textContent.includes('API key'));
  assert.ok(!root.textContent.includes('check options'));
  p.result('e2e4', { text: '<img src=x onerror=alert(1)>', source: 'fallback' });
  assert.ok(root.textContent.includes('<img src=x onerror=alert(1)>'));
  assert.ok(root.textContent.includes('Source: Engine · no API key · '));
  assert.ok(root.textContent.includes('add an API key in options'));
  p.result('e2e4', { text: 'Good.', source: 'llm' });
  assert.ok(root.textContent.includes('Source: AI'));
  assert.ok(!root.textContent.includes('API key'));
  p.clear();
  assert.equal(root.style.display, 'none');
  p.destroy();
  assert.ok(root.removed);
});

test('reasonLine formats engine, llm, missing key, and AI error states cleanly', () => {
  assert.deepEqual(reasonLine('engine'), { text: 'Source: Engine', link: null });
  assert.deepEqual(reasonLine('llm'), { text: 'Source: AI', link: null });
  assert.deepEqual(reasonLine('fallback', 'no key'), { text: 'Source: Engine · no API key · ', link: 'add an API key in options' });
  assert.deepEqual(reasonLine('fallback', 'HTTP 429 rate limited'), { text: 'Source: Engine · AI error: HTTP 429 rate limited · ', link: 'check options' });
});

test('requestRationale: uses background reply, preserves engine source, falls back on failure', async () => {
  let sent;
  const ok = await requestRationale({ fen: 'f', best: 'e2e4', lines: [{ best: 'e2e4' }], junk: 1 }, { sendMessage: async (m) => { sent = m; return { text: 'hi', source: 'llm' }; }, fallback: () => 'FB' });
  assert.deepEqual(ok, { text: 'hi', source: 'llm' });
  assert.equal(sent.type, 'chessmate:explain'); assert.equal(sent.input.junk, undefined);
  assert.deepEqual(sent.input.lines, [{ best: 'e2e4' }]);
  const eng = await requestRationale({ best: 'e2e4' }, { sendMessage: async () => ({ text: 'eng', source: 'engine' }), fallback: () => 'FB' });
  assert.deepEqual(eng, { text: 'eng', source: 'engine' });
  for (const sendMessage of [async () => { throw new Error('x'); }, async () => undefined, () => { throw new Error('sync'); }]) {
    assert.deepEqual(await requestRationale({ best: 'e2e4' }, { sendMessage, fallback: () => 'FB' }), { text: 'FB', source: 'fallback', reason: 'extension messaging failed' });
  }
});

test('flow renders instant engine immediately (never thinking), discards stale AI results, and skips AI when shouldUseAi is false', async () => {
  const calls = []; const log = [];
  const panel = { thinking: (b) => log.push(['t', b]), result: (b, r) => log.push(['r', b, r.text, r.source, r.reason]), clear: () => log.push(['c']) };
  const flow = createPanelFlow({ panel, instantExplain: (i) => `instant:${i.best}`, explain: (i) => new Promise((res) => calls.push({ i, res })) });
  const a = flow.show('e2e4', { evalCp: 10 }, 'f1');
  const b = flow.show('d2d4', {}, 'f2');
  assert.deepEqual(log.filter((l) => l[0] === 't'), []);
  assert.deepEqual(log.slice(0, 2), [['r', 'e2e4', 'instant:e2e4', 'engine', undefined], ['r', 'd2d4', 'instant:d2d4', 'engine', undefined]]);
  calls[0].res({ text: 'old', source: 'llm' }); calls[1].res({ text: 'new', source: 'llm' });
  await Promise.all([a, b]);
  assert.deepEqual(log.filter((l) => l[0] === 'r'), [
    ['r', 'e2e4', 'instant:e2e4', 'engine', undefined],
    ['r', 'd2d4', 'instant:d2d4', 'engine', undefined],
    ['r', 'd2d4', 'new', 'llm', undefined],
  ]);
  assert.equal(calls[0].i.fen, 'f1');
  const c = flow.show('g1f3', {}, 'f3'); flow.clear(); calls[2].res({ text: 'late', source: 'llm' }); await c;
  assert.ok(!log.some((l) => l[2] === 'late'));

  // AI fallback keeps instantText with source: 'fallback' + reason
  const flowErr = createPanelFlow({ panel, instantExplain: () => 'Engine kept.', explain: async () => ({ text: 'ignored', source: 'fallback', reason: 'HTTP 500' }) });
  await flowErr.show('e2e4', {}, 'f4');
  assert.deepEqual(log.at(-1), ['r', 'e2e4', 'Engine kept.', 'fallback', 'HTTP 500']);

  // shouldUseAi: false triggers zero explain() calls and returns instant engine result
  let aiCalled = 0;
  const flowOff = createPanelFlow({ panel, instantExplain: () => 'Instant off.', shouldUseAi: () => false, explain: async () => { aiCalled++; return { text: 'ai', source: 'llm' }; } });
  const offRes = await flowOff.show('e2e4', {}, 'f5');
  assert.equal(aiCalled, 0);
  assert.deepEqual(offRes, { text: 'Instant off.', source: 'engine' });
  assert.deepEqual(log.at(-1), ['r', 'e2e4', 'Instant off.', 'engine', undefined]);
});

test('background handler', async () => {
  const service = { explain: async (i) => ({ text: `ok ${i.best}`, source: 'llm' }) };
  assert.deepEqual(await handleMessage({ type: 'chessmate:explain', input: { best: 'e2e4' } }, { service }), { text: 'ok e2e4', source: 'llm' });
  const bad = { explain: async () => { throw new Error('k'); } };
  assert.equal((await handleMessage({ type: 'chessmate:explain', input: {} }, { service: bad })).source, 'fallback');
  let opened = 0;
  await handleMessage({ type: 'chessmate:openOptions' }, { service, openOptions: () => opened++ });
  assert.equal(opened, 1);
  assert.equal(handleMessage({ type: 'other' }, { service }), undefined);
});

test('panel placement: below the chat/header band, beside board, narrow width, anchor push', () => {
  const rect = { left: 140, right: 580, top: 35, width: 440, height: 435 };
  const p = panelPosition(rect, 1024, 565);
  assert.ok(p.top >= rect.top + rect.height * 0.4, 'not over the bot chat bubble / header');
  assert.ok(p.left > rect.right, 'never over the board');
  assert.ok(p.left + p.width <= 1024 - 12);
  assert.equal(panelPosition(rect, 1024, 565, 260, rect.top + rect.height * 0.55).top, Math.round(rect.top + rect.height * 0.55 + 8));
  assert.equal(panelPosition(rect, 1024, 565, 260, 5).top, p.top, 'bogus anchor ignored');
  assert.ok(panelPosition({ ...rect, right: 900 }, 1024, 565).left > 600, 'too narrow beside board -> corner');
});

test('panel: SAN heading, Why label, collapse toggle, error reason line', async () => {
  const doc = fakeDoc();
  const panel = createPanel({ doc, getBoard: () => null });
  const flow = createPanelFlow({ panel, explain: async () => ({ text: 'Develop your knight off its starting square to control central squares.', source: 'fallback', reason: 'HTTP 404 model not found' }) });
  await flow.show('g1f3', {}, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const root = doc.body.children[0];
  const t = root.textContent;
  assert.ok(t.includes('Nf3') && !t.includes('g1'), 'SAN heading, not coordinates');
  assert.ok(t.includes('Why') && t.includes('Develop your knight'));
  assert.ok(t.includes('AI error: HTTP 404 model not found'));
  assert.equal(root.style.pointerEvents, 'none');
  const toggle = root.children[0].children[1];
  toggle.listeners.click({});
  assert.equal(panel.isCollapsed(), true);
  assert.equal(root.children[3].style.display, 'none');
  toggle.listeners.click({});
  assert.equal(root.children[3].style.display, 'block');
});

test('requestRationale passes through bounded reason', async () => {
  const r = await requestRationale({ best: 'e2e4' }, { sendMessage: async () => ({ text: 'x', source: 'fallback', reason: 'q'.repeat(500) }), fallback: () => 'FB' });
  assert.equal(r.reason.length, 80);
});

test('setBarVisible keeps compact control bar reachable with Ready/Waiting status, toggles collapse, and hides when disabled', () => {
  const dom = createDom();
  const board = dom.makeBoard();
  dom.body.appendChild(board);
  let cur = 'orthodox';
  const modes = [
    { id: 'orthodox', label: 'Orthodox' }, { id: 'gimmicky', label: 'Gimmicky' },
    { id: 'aggressive', label: 'Aggressive' }, { id: 'defensive', label: 'Defensive' }, { id: 'solid', label: 'Solid' },
  ];
  const panel = createPanel({ doc: dom.doc, getBoard: () => board, modes, getMode: () => cur, onModeChange: (id) => { cur = id; panel.setMode(id); } });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  assert.ok(root && root.style.display !== 'none');
  assert.equal(root.getAttribute('data-chessmate-state'), 'bar');
  assert.equal(root.style.width, '260px');
  assert.equal(root.style.pointerEvents, 'none');
  const status = root.querySelector('[data-chessmate-status]');
  const group = root.querySelector('[role="radiogroup"]');
  const move = root.querySelector('[data-chessmate-move]');
  const body = root.querySelector('[data-chessmate-body]');
  assert.equal(status.textContent, 'Ready');
  assert.equal(group.style.display, 'flex');
  assert.equal(group.style.flexWrap, 'wrap');
  assert.equal(move.style.display, 'none');
  assert.equal(body.style.display, 'none');

  // Switch status to opponent turn
  panel.setBarVisible(true, 'Waiting for opponent…');
  assert.equal(status.textContent, 'Waiting for opponent…');

  // Collapse in bar-only mode hides pills and keeps compact mode label in status
  const toggle = root.children[0].children[1];
  toggle.click();
  assert.equal(panel.isCollapsed(), true);
  assert.equal(root.getAttribute('data-chessmate-state'), 'collapsed');
  assert.equal(group.style.display, 'none');
  assert.equal(status.textContent, 'Waiting for opponent… · Orthodox');

  // Expand again
  toggle.click();
  assert.equal(panel.isCollapsed(), false);
  assert.equal(root.getAttribute('data-chessmate-state'), 'bar');
  assert.equal(group.style.display, 'flex');

  // Hide bar completely
  panel.setBarVisible(false);
  assert.equal(root.style.display, 'none');
});

test('choosePanelPosition avoids overlapping lobby setup, Start Game button, bot picker, and game-over modals', () => {
  const boardRect = { left: 100, right: 660, top: 40, bottom: 600, width: 560, height: 560 };
  const overlap = (a, b) => a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;

  // 1. Setup panel / Start Game button occupying standard beside-board slot
  const setup = { left: 670, top: 80, right: 980, bottom: 520, width: 310, height: 440 };
  const p1 = choosePanelPosition({ boardRect, vw: 1360, vh: 800, width: 260, estHeight: 96, avoidRects: [setup] });
  assert.equal(overlap({ ...p1, height: 96 }, boardRect), false, 'clear of board');
  assert.equal(overlap({ ...p1, height: 96 }, setup), false, 'clear of setup sidebar');

  // 2. Narrow viewport where right-of-setup does not fit, places below setup or corner
  const startBtn = { left: 670, top: 280, right: 980, bottom: 340, width: 310, height: 60 };
  const p2 = choosePanelPosition({ boardRect, vw: 1024, vh: 768, width: 260, estHeight: 96, avoidRects: [startBtn] });
  assert.equal(overlap({ ...p2, height: 96 }, boardRect), false, 'clear of board on 1024px screen');
  assert.equal(overlap({ ...p2, height: 96 }, startBtn), false, 'clear of Start Game button on 1024px screen');

  // 3. Live DOM check with .new-game-index-component & button.cc-button-primary
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 1280;
  dom.doc.defaultView.innerHeight = 800;
  const board = dom.makeBoard();
  const lobby = dom.createElement('div');
  lobby.className = 'new-game-index-component';
  const btn = dom.createElement('button');
  btn.className = 'cc-button-primary';
  btn.textContent = 'Start Game';
  lobby.appendChild(btn);
  dom.body.append(board, lobby);
  const btnRect = { left: 690, top: 300, right: 960, bottom: 350, width: 270, height: 50 };
  const rects = new Map([[board, boardRect], [lobby, setup], [btn, btnRect]]);
  dom.rect = (el) => rects.get(el) || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

  const panel = createPanel({ doc: dom.doc, getBoard: () => board, modes: [{ id: 'orthodox', label: 'Orthodox' }] });
  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const placed = { left: parseFloat(root.style.left), top: parseFloat(root.style.top), width: parseFloat(root.style.width), height: 96 };
  assert.equal(overlap(placed, setup), false, 'DOM bar placement does not cover lobby setup');
  assert.equal(overlap(placed, btnRect), false, 'DOM bar placement does not cover Start Game');
});

test('regression: choosePanelPosition avoids narrow-viewport board overlap, handles {left,top,right,bottom} rects, and clears multiple obstacles regardless of order', () => {
  const overlap = (a, b) => a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;

  // 1. Narrow viewport with compact estHeight and room below the board
  const narrowBoard = { left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 };
  const pNarrow = choosePanelPosition({ boardRect: narrowBoard, vw: 500, vh: 700, width: 260, estHeight: 96, avoidRects: [] });
  assert.equal(overlap({ ...pNarrow, height: 96 }, narrowBoard), false, 'narrow viewport places bar clear of boardRect');
  assert.ok(pNarrow.top >= narrowBoard.bottom, `expected below board (${narrowBoard.bottom}), got top=${pNarrow.top}`);

  // 1b. Narrow viewport where bottom is tight but room exists above the board
  const tightBottomBoard = { left: 20, right: 460, top: 120, bottom: 590, width: 440, height: 470 };
  const pAbove = choosePanelPosition({ boardRect: tightBottomBoard, vw: 500, vh: 640, width: 260, estHeight: 96, avoidRects: [] });
  assert.equal(overlap({ ...pAbove, height: 96 }, tightBottomBoard), false, 'narrow viewport uses space above board when bottom is tight');

  // 2. Partial rect defined with {left,top,right,bottom} (no width/height)
  const stdBoard = { left: 100, right: 700, top: 50, bottom: 650, width: 600, height: 600 };
  const partialObstacle = { left: 716, top: 80, right: 1016, bottom: 520 };
  const pPartial = choosePanelPosition({ boardRect: stdBoard, vw: 1400, vh: 800, width: 260, estHeight: 96, avoidRects: [partialObstacle] });
  assert.equal(overlap({ ...pPartial, height: 96 }, { left: 716, top: 80, width: 300, height: 440 }), false, 'partial avoidRect without width/height is avoided');
  assert.equal(overlap({ ...pPartial, height: 96 }, stdBoard), false);

  // 3. Multi-obstacle order independence ([btn, setup] vs [setup, btn])
  const tallBoard = { left: 100, right: 700, top: 50, bottom: 750, width: 600, height: 700 };
  const btn = { left: 730, top: 380, right: 980, bottom: 430, width: 250, height: 50 };
  const setup = { left: 716, top: 80, right: 1150, bottom: 720, width: 434, height: 640 };
  const pOrderA = choosePanelPosition({ boardRect: tallBoard, vw: 1400, vh: 800, width: 260, estHeight: 96, avoidRects: [setup, btn] });
  const pOrderB = choosePanelPosition({ boardRect: tallBoard, vw: 1400, vh: 800, width: 260, estHeight: 96, avoidRects: [btn, setup] });
  for (const [label, pos] of [['[setup, btn]', pOrderA], ['[btn, setup]', pOrderB]]) {
    const box = { ...pos, height: 96 };
    assert.equal(overlap(box, tallBoard), false, `${label}: clear of board`);
    assert.equal(overlap(box, setup), false, `${label}: clear of enclosing setup`);
    assert.equal(overlap(box, btn), false, `${label}: clear of button`);
  }
});

test('panel: Opening <select> row, Book badge, reasonLine(book), and sticky bar placement height', () => {
  assert.deepEqual(reasonLine('book'), { text: 'Source: Opening Book', link: null });

  const dom = createDom();
  const board = dom.makeBoard();
  dom.body.appendChild(board);
  let curMode = 'orthodox';
  let curOpening = 'any';
  const picked = [];
  const modes = [
    { id: 'orthodox', label: 'Orthodox' }, { id: 'gimmicky', label: 'Gimmicky' },
    { id: 'aggressive', label: 'Aggressive' }, { id: 'defensive', label: 'Defensive' }, { id: 'solid', label: 'Solid' },
  ];
  const openings = [
    { id: 'any', label: 'Any (Engine)', group: null },
    { id: 'italian', label: 'Italian Game', group: 'White' },
    { id: 'sicilian', label: 'Sicilian Defense', group: 'Black' },
  ];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    modes,
    getMode: () => curMode,
    onModeChange: (id) => { curMode = id; panel.setMode(id); },
    openings,
    getOpening: () => curOpening,
    onOpeningChange: (id) => { curOpening = id; picked.push(id); panel.setOpening(id); },
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const row = root.querySelector('[data-chessmate-opening-row]');
  const sel = root.querySelector('[data-chessmate-opening]');
  const badge = root.querySelector('[data-chessmate-book-badge]');
  assert.ok(row && row.style.display === 'flex' && row.style.pointerEvents === 'auto');
  assert.ok(sel && sel.style.pointerEvents === 'auto');
  assert.equal(sel.value, 'any');
  assert.equal(sel.querySelectorAll('optgroup').length, 2);
  assert.equal(sel.querySelectorAll('option').length, 3);
  assert.equal(badge.style.display, 'none');

  // Change opening via select element
  sel.value = 'italian';
  sel.dispatchEvent({ type: 'change', stopPropagation() {} });
  assert.deepEqual(picked, ['italian']);

  // Collapse in bar mode hides opening row and includes opening label in status
  const toggle = root.children[0].children[1];
  toggle.click();
  assert.equal(row.style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-status]').textContent, 'Ready · Orthodox · Italian Game');
  toggle.click();
  assert.equal(row.style.display, 'flex');

  // Render book suggestion -> shows badge + Source: Opening Book
  panel.result('e2e4', {
    san: 'e4',
    badge: 'Book · Italian Game',
    text: 'Claim the centre and open lines for your bishop toward the Italian setup.',
    source: 'book',
  });
  assert.equal(badge.style.display, 'inline-block');
  assert.equal(badge.textContent, 'Book · Italian Game');
  assert.ok(root.textContent.includes('Source: Opening Book'));

  // Subsequent engine suggestion clears badge
  panel.result('d2d4', { san: 'd4', text: 'Stake out central space.', source: 'engine' });
  assert.equal(badge.style.display, 'none');
  assert.equal(badge.textContent, '');
  assert.ok(root.textContent.includes('Source: Engine'));

  // Sticky warning + blunder banner height accounted for in narrow-viewport placement (never clips bottom)
  panel.clear();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  panel.setWarning('Live game vs a person: engine help violates chess.com fair-play policy');
  panel.setBanner({ kind: 'user', text: 'Blunder: you lost ~3.0 pawns' });
  const top = parseFloat(root.style.top);
  // Est height = 146 (bar with mode label + opening row) + 56 (warning) + 48 (banner) = 250 -> placed cleanly within [8, vh - 250 - 8]
  assert.ok(top + 250 <= 680 - 8 + 1, `sticky bar top=${top} would clip bottom of 680px viewport`);
});

test('panel: compact THREAT callout renders 1-line warning (+1 more), survives result() & clear(), clears on setThreats([]), and stays plain text', () => {
  const dom = createDom();
  const board = dom.makeBoard();
  dom.body.appendChild(board);
  const panel = createPanel({ doc: dom.doc, getBoard: () => board });

  panel.setThreats([
    { kind: 'mate', from: 'h5', to: 'f7', text: 'Threat: mate on f7 with Qxf7#.' },
    { kind: 'hanging', from: 'b4', to: 'c3', text: 'Threat: bishop on b4 attacks your undefended knight on c3.' },
  ]);
  const root = findPanel(dom.doc);
  const threatEl = root.querySelector('[data-chessmate-threat]');
  assert.ok(root && root.style.display !== 'none');
  assert.ok(threatEl && threatEl.style.display === 'flex');
  assert.equal(threatEl.getAttribute('data-chessmate-threat'), 'mate');
  assert.ok(threatEl.textContent.includes('THREAT'));
  assert.ok(threatEl.textContent.includes('Threat: mate on f7 with Qxf7#.'));
  assert.ok(threatEl.textContent.includes('(+1 more)'));

  // Survives suggestion result
  panel.result('g7g6', { san: 'g6', text: 'Block the mate threat on f7.', source: 'engine' });
  assert.equal(threatEl.style.display, 'flex');

  // clear() clears move suggestion while preserving active threats (preventing overlay/panel desync on retries/null best)
  panel.clear();
  assert.equal(root.querySelector('[data-chessmate-move]').style.display, 'none');
  assert.equal(threatEl.style.display, 'flex');
  assert.equal(root.style.display, 'flex');
  assert.equal(panel.getThreats().length, 2);

  // Single threat drops (+1 more), XSS text stays literal
  panel.result('g7g6', { san: 'g6', text: 'Block.', source: 'engine' });
  panel.setThreats([{ kind: 'fork', from: 'c7', to: 'a8', text: '<img src=x> Threat: knight on c7 forks.' }]);
  assert.ok(!threatEl.textContent.includes('(+1 more)'));
  assert.ok(threatEl.textContent.includes('<img src=x>'));
  assert.equal(threatEl.querySelectorAll('img').length, 0);

  // Empty clears callout while keeping active suggestion
  panel.setThreats([]);
  assert.equal(threatEl.style.display, 'none');
  assert.ok(!root.textContent.includes('THREAT'));
  assert.notEqual(root.style.display, 'none');

  // setThreats([]) when idle hides panel completely after clear()
  panel.setThreats([{ kind: 'mate', from: 'h5', to: 'f7', text: 'Threat: mate on f7 with Qxf7#.' }]);
  panel.clear();
  assert.equal(threatEl.style.display, 'flex');
  panel.setThreats([]);
  assert.equal(threatEl.style.display, 'none');
  assert.equal(root.style.display, 'none');
});

test('panel: compact violet PLANTS callout renders 1-line note (+1 more), clears on panel.clear(), is MO-idempotent, and accounts for height in place()', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  dom.body.appendChild(board);
  const panel = createPanel({ doc: dom.doc, getBoard: () => board });

  panel.result('d1h5', { san: 'Qh5', text: 'Attack the kingside.', source: 'engine' });
  const planned = [
    { kind: 'mate', from: 'h5', to: 'f7', san: 'Qxf7#', text: 'Plants mate on f7 with Qxf7#.' },
    { kind: 'hanging', from: 'h5', to: 'e5', san: 'Qxe5', text: 'Threatens the undefended pawn on e5.' },
  ];
  panel.setPlannedThreats(planned);
  const root = findPanel(dom.doc);
  const plannedEl = root.querySelector('[data-chessmate-planned]');
  assert.ok(plannedEl && plannedEl.style.display === 'flex');
  assert.equal(plannedEl.getAttribute('data-chessmate-planned'), 'mate');
  assert.equal(plannedEl.style.borderLeft, '3px solid #a855f7');
  assert.ok(plannedEl.textContent.includes('PLANTS'));
  assert.ok(plannedEl.textContent.includes('Plants mate on f7 with Qxf7#.'));
  assert.ok(plannedEl.textContent.includes('(+1 more)'));
  assert.equal(panel.getPlannedThreats().length, 2);

  // Height accounted for in place() (EST_HEIGHT=190 + PLANNED_EST_HEIGHT=40 = 230)
  const top = parseFloat(root.style.top);
  assert.ok(top + 230 <= 680 - 8 + 1, `placed without clipping bottom (top=${top})`);

  // Subsequent result() (e.g. async AI upgrade) preserves PLANTS callout
  panel.result('d1h5', { san: 'Qh5', text: 'Develop the queen aggressively toward f7.', source: 'llm' });
  assert.equal(plannedEl.style.display, 'flex');

  // Collapse hides PLANTS callout, expand restores it
  panel.setCollapsed(true);
  assert.equal(plannedEl.style.display, 'none');
  panel.setCollapsed(false);
  assert.equal(plannedEl.style.display, 'flex');

  // MutationObserver idempotency
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 50; i++) panel.setPlannedThreats(planned);
  assert.equal(spy.queue.length, 0, 'repeated identical setPlannedThreats queues 0 DOM mutations');

  // clear() clears PLANTS callout while preserving active opponent THREAT callout
  panel.setThreats([{ kind: 'hanging', from: 'b4', to: 'c3', text: 'Threat: bishop on b4 attacks your undefended knight on c3.' }]);
  panel.clear();
  assert.equal(plannedEl.style.display, 'none');
  assert.deepEqual(panel.getPlannedThreats(), []);
  assert.equal(root.querySelector('[data-chessmate-threat]').style.display, 'flex');
  panel.setThreats([]);

  // Single planned threat drops (+1 more) and XSS stays plain text
  panel.result('b5c7', { san: 'Nc7', text: 'Jump to c7.', source: 'engine' });
  panel.setPlannedThreats([{ kind: 'fork', from: 'c7', to: 'd5', text: '<img src=x> Plants a fork on queen and rook.' }]);
  assert.ok(!plannedEl.textContent.includes('(+1 more)'));
  assert.ok(plannedEl.textContent.includes('<img src=x>'));
  assert.equal(plannedEl.querySelectorAll('img').length, 0);

  // Repeated empty setPlannedThreats queues 0 DOM mutations
  panel.setPlannedThreats([]);
  assert.equal(plannedEl.style.display, 'none');
  assert.notEqual(root.style.display, 'none', 'active suggestion stays visible');
  spy.queue.length = 0;
  for (let i = 0; i < 50; i++) panel.setPlannedThreats([]);
  assert.equal(spy.queue.length, 0, 'repeated empty setPlannedThreats queues 0 DOM mutations');
});

test('panel: MATE IN X badge + SAN preview line renders cleanly, survives result(), clears on panel.clear(), is MO-idempotent, and accounts for height in place()', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  dom.body.appendChild(board);
  const panel = createPanel({ doc: dom.doc, getBoard: () => board });

  panel.result('d1d8', { san: 'Qxd8+', text: 'Forces checkmate in 3 moves.', source: 'engine' });
  const seq = {
    mateIn: 3,
    summary: 'Mate in 3',
    lineText: '1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#',
    steps: [
      { ply: 1, side: 'user', from: 'd1', to: 'd8', promotion: null, san: 'Qxd8+', uci: 'd1d8', opacity: 1 },
      { ply: 2, side: 'opp', from: 'b8', to: 'd8', promotion: null, san: 'Qxd8', uci: 'b8d8', opacity: 0.55 },
      { ply: 3, side: 'user', from: 'e2', to: 'e8', promotion: null, san: 'Re8+', uci: 'e2e8', opacity: 0.42 },
    ],
  };
  panel.setMateSequence(seq);

  const root = findPanel(dom.doc);
  const mateEl = root.querySelector('[data-chessmate-mate]');
  const badgeEl = root.querySelector('[data-chessmate-mate-badge]');
  const lineEl = root.querySelector('[data-chessmate-mate-line]');
  assert.ok(mateEl && mateEl.style.display === 'flex');
  assert.equal(mateEl.getAttribute('data-chessmate-mate'), '3');
  assert.equal(badgeEl.textContent, 'MATE IN 3');
  assert.ok(lineEl.textContent.includes('1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#'));
  assert.equal(panel.getMateSequence().mateIn, 3);
  assert.equal(panel.getMateSequence().steps.length, 3);

  // Height accounted for in place() (EST_HEIGHT=190 + MATE_EST_HEIGHT=40 = 230)
  const top = parseFloat(root.style.top);
  assert.ok(top + 230 <= 680 - 8 + 1, `placed without clipping bottom (top=${top})`);

  // Subsequent result() (async AI upgrade) preserves MATE IN X callout
  panel.result('d1d8', { san: 'Qxd8+', text: 'Deflect the queen to force back-rank mate.', source: 'llm' });
  assert.equal(mateEl.style.display, 'flex');

  // Collapse hides mate callout, expand restores it
  panel.setCollapsed(true);
  assert.equal(mateEl.style.display, 'none');
  panel.setCollapsed(false);
  assert.equal(mateEl.style.display, 'flex');

  // MutationObserver idempotency
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 50; i++) panel.setMateSequence(seq);
  assert.equal(spy.queue.length, 0, 'repeated identical setMateSequence queues 0 DOM mutations');

  // clear() clears mate sequence while preserving sticky opponent THREAT callout
  panel.setThreats([{ kind: 'hanging', from: 'b4', to: 'c3', text: 'Threat: bishop on b4 attacks your undefended knight on c3.' }]);
  panel.clear();
  assert.equal(mateEl.style.display, 'none');
  assert.equal(panel.getMateSequence(), null);
  assert.equal(root.querySelector('[data-chessmate-threat]').style.display, 'flex');
  panel.setThreats([]);

  // XSS stays plain text & repeated null queues 0 DOM mutations
  panel.result('a1a8', { san: 'Ra8#', text: 'Checkmate.', source: 'engine' });
  panel.setMateSequence({ mateIn: 1, summary: 'Mate in 1', lineText: '<img src=x> 1. Ra8#', steps: [] });
  assert.ok(lineEl.textContent.includes('<img src=x>'));
  assert.equal(mateEl.querySelectorAll('img').length, 0);

  panel.setMateSequence(null);
  assert.equal(mateEl.style.display, 'none');
  assert.notEqual(root.style.display, 'none', 'active suggestion stays visible');
  spy.queue.length = 0;
  for (let i = 0; i < 50; i++) panel.setMateSequence(null);
  assert.equal(spy.queue.length, 0, 'repeated null setMateSequence queues 0 DOM mutations');
});

test('panel: Hint Ladder 3-pill radiogroup (Piece | Idea | Arrow), BAR_HEIGHT placement, hideBody/heading, and mate badge without SAN line', async () => {
  const { BAR_HEIGHT } = await import('../src/panel.js');
  assert.equal(BAR_HEIGHT, 208);

  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  dom.body.appendChild(board);

  let curHint = 'full';
  const picked = [];
  const hintLevels = [
    { id: 'piece', label: 'Piece' },
    { id: 'principle', label: 'Idea' },
    { id: 'full', label: 'Arrow' },
  ];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [{ id: 'full', label: 'Full overlay' }],
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    getMode: () => 'orthodox',
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
    hintLevels,
    getHintLevel: () => curHint,
    onHintLevelChange: (id) => { curHint = id; picked.push(id); panel.setHintLevel(id); },
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  assert.equal(root.style.width, '260px');

  const hintRow = root.querySelector('[data-chessmate-hint-row]');
  const hintGroup = root.querySelector('[data-chessmate-hint-levels]');
  const pills = hintGroup.querySelectorAll('[role="radio"]');
  assert.ok(hintRow && hintRow.style.display === 'flex' && hintRow.style.pointerEvents === 'auto');
  assert.equal(hintGroup.getAttribute('role'), 'radiogroup');
  assert.equal(hintGroup.style.pointerEvents, 'auto');
  assert.deepEqual(pills.map((p) => p.textContent), ['Piece', 'Idea', 'Arrow']);
  assert.deepEqual(pills.map((p) => p.getAttribute('aria-checked')), ['false', 'false', 'true']);

  // Click and keyboard selection
  pills[0].click();
  pills[1].dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(picked, ['piece', 'principle']);
  assert.equal(panel.getHintLevel(), 'principle');
  assert.deepEqual(pills.map((p) => p.getAttribute('aria-checked')), ['false', 'true', 'false']);

  // Sticky BAR_HEIGHT (208) + warning (56) + banner (48) = 312 accounted for in place()
  panel.setWarning('Live game vs a person: engine help violates chess.com fair-play policy');
  panel.setBanner({ kind: 'user', text: 'Blunder' });
  const barTop = parseFloat(root.style.top);
  assert.ok(barTop + BAR_HEIGHT + 56 + 48 <= 680 - 8 + 1, `bar top=${barTop} would clip bottom`);
  panel.setWarning(null);
  panel.setBanner(null);

  // Collapse hides hint row and includes non-default hint label in collapsed status
  panel.setCollapsed(true);
  assert.equal(hintRow.style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-status]').textContent, 'Ready · Orthodox · Idea');
  panel.setCollapsed(false);
  assert.equal(hintRow.style.display, 'flex');

  // Piece mode: custom heading + hideBody hides WHY body even when expanded (and stays hidden across collapse/expand)
  panel.result('g1f3', { heading: 'Move your knight', hideBody: true, hideBadge: true, badge: 'Book · Italian Game', text: 'Secret' });
  assert.equal(root.querySelector('[data-chessmate-move]').style.display, 'flex');
  assert.equal(root.querySelector('[data-chessmate-move]').textContent, 'Move your knight');
  assert.equal(root.querySelector('[data-chessmate-book-badge]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-body]').style.display, 'none');
  panel.setCollapsed(true);
  panel.setCollapsed(false);
  assert.equal(root.querySelector('[data-chessmate-body]').style.display, 'none', 'body stays hidden in piece mode after expand');

  // Idea (principle) mode: heading = Hint · Idea, spoiler-free text, MATE IN X badge WITHOUT SAN line
  panel.result('d1d8', { heading: 'Hint · Idea', text: 'Forces checkmate in 3 moves.', source: 'engine' });
  panel.setMateSequence({
    mateIn: 3,
    summary: 'Mate in 3',
    lineText: '1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#',
    steps: [{ ply: 1, side: 'user', from: 'd1', to: 'd8', san: 'Qxd8+', uci: 'd1d8' }],
  }, { hideLine: true });
  assert.equal(root.querySelector('[data-chessmate-body]').style.display, 'block');
  assert.ok(root.querySelector('[data-chessmate-move]').textContent.includes('Hint · Idea'));
  assert.equal(root.querySelector('[data-chessmate-mate]').style.display, 'flex');
  assert.equal(root.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 3');
  assert.equal(root.querySelector('[data-chessmate-mate-line]').textContent, '');
  assert.equal(root.querySelector('[data-chessmate-mate-line]').style.display, 'none');

  // MO idempotency for setHintLevel + hideLine setMateSequence
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 50; i++) {
    panel.setHintLevel('principle');
    panel.setMateSequence({
      mateIn: 3,
      summary: 'Mate in 3',
      lineText: '1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#',
      steps: [{ ply: 1, side: 'user', from: 'd1', to: 'd8', san: 'Qxd8+', uci: 'd1d8' }],
    }, { hideLine: true });
  }
  assert.equal(spy.queue.length, 0, 'repeated setHintLevel & setMateSequence(hideLine) queue 0 DOM mutations');
});

test('panel: setOpeningVisible/isOpeningVisible, place() height adjustment, collapse interaction, and MO idempotency (issue #44)', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 400;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  dom.body.appendChild(board);

  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    getMode: () => 'orthodox',
    openings: [
      { id: 'any', label: 'Any (Engine)', group: null },
      { id: 'italian', label: 'Italian Game', group: 'White' },
    ],
    getOpening: () => 'italian',
    hintLevels: [
      { id: 'piece', label: 'Piece' },
      { id: 'principle', label: 'Idea' },
      { id: 'full', label: 'Arrow' },
    ],
    getHintLevel: () => 'full',
  });

  // Default is true
  assert.equal(panel.isOpeningVisible(), true);

  // Bar mode visible -> check openingRow display & place() bottom-corner top
  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const openingRow = root.querySelector('[data-chessmate-opening-row]');
  assert.equal(openingRow.style.display, 'flex');
  const barTopVisible = parseFloat(root.style.top); // 400 - 176 - 16 = 208

  // Hide opening row in bar mode -> display becomes none and place() shifts down by OPENING_ROW_HEIGHT (32px)
  panel.setOpeningVisible(false);
  assert.equal(panel.isOpeningVisible(), false);
  assert.equal(openingRow.style.display, 'none');
  const barTopHidden = parseFloat(root.style.top); // 400 - (176 - 32) - 16 = 240
  assert.equal(barTopHidden - barTopVisible, OPENING_ROW_HEIGHT, 'bar mode place() subtracts OPENING_ROW_HEIGHT when opening hidden');

  // Collapse & expand preserves openingVisible === false
  panel.setCollapsed(true);
  assert.equal(openingRow.style.display, 'none');
  panel.setCollapsed(false);
  assert.equal(openingRow.style.display, 'none');
  assert.equal(panel.isOpeningVisible(), false);

  // Suggestion mode -> place() also accounts for OPENING_ROW_HEIGHT
  panel.result('e2e4', { san: 'e4', text: 'Control the center.', source: 'engine' });
  assert.equal(openingRow.style.display, 'none');
  const sugTopHidden = parseFloat(root.style.top); // 400 - (190 + 18 + 30 - 32) - 16 = 178
  panel.setOpeningVisible(true);
  assert.equal(panel.isOpeningVisible(), true);
  assert.equal(openingRow.style.display, 'flex');
  const sugTopVisible = parseFloat(root.style.top); // 400 - (190 + 18 + 30) - 16 = 146
  assert.equal(sugTopHidden - sugTopVisible, OPENING_ROW_HEIGHT, 'suggestion mode place() adjusts by OPENING_ROW_HEIGHT');

  // MutationObserver idempotency: repeated same-value calls queue 0 DOM mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 50; i++) panel.setOpeningVisible(true);
  assert.equal(spy.queue.length, 0, 'repeated setOpeningVisible(true) queues 0 DOM mutations');

  panel.setOpeningVisible(false);
  spy.queue.length = 0;
  for (let i = 0; i < 50; i++) panel.setOpeningVisible(false);
  assert.equal(spy.queue.length, 0, 'repeated setOpeningVisible(false) queues 0 DOM mutations');

  // Calling setOpeningVisible(false) before build() starts with openingRow hidden once built
  const dom2 = createDom();
  const b2 = dom2.makeBoard();
  dom2.body.appendChild(b2);
  const p2 = createPanel({
    doc: dom2.doc,
    getBoard: () => b2,
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
  });
  p2.setOpeningVisible(false);
  p2.setBarVisible(true, 'Ready');
  assert.equal(findPanel(dom2.doc).querySelector('[data-chessmate-opening-row]').style.display, 'none');

  // Empty openings array: setOpeningVisible(false) does not double-subtract OPENING_ROW_HEIGHT
  const dom3 = createDom();
  dom3.doc.defaultView.innerWidth = 500;
  dom3.doc.defaultView.innerHeight = 400;
  const b3 = dom3.makeBoard();
  dom3.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  dom3.body.appendChild(b3);
  const p3 = createPanel({ doc: dom3.doc, getBoard: () => b3 });
  p3.result('e2e4', { san: 'e4', text: 'Push center.', source: 'engine' });
  const emptyTopBefore = parseFloat(findPanel(dom3.doc).style.top);
  p3.setOpeningVisible(false);
  assert.equal(parseFloat(findPanel(dom3.doc).style.top), emptyTopBefore, 'empty openings does not alter EST_HEIGHT');
});

test('panel: setRecap/getRecap renders POST-GAME RECAP card, handles dismiss (pointer-events auto), collapse, place() height, XSS safety, and MO idempotency (issue #50)', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 40, bottom: 320, width: 440, height: 280 });
  dom.body.appendChild(board);

  let dismissedCalls = 0;
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [{ id: 'full', label: 'Full overlay' }],
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    getMode: () => 'orthodox',
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'principle', label: 'Idea' }, { id: 'full', label: 'Arrow' }],
    getHintLevel: () => 'full',
    onRecapDismiss: () => { dismissedCalls++; },
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const topBefore = parseFloat(root.style.top);
  assert.equal(panel.getRecap(), null);

  const recap = {
    accuracy: 82.4,
    estimatedRating: 1550,
    moveCount: 18,
    blunders: 1,
    mistakes: 1,
    moments: [
      { kind: 'blunder', title: 'Biggest blunder', moveLabel: 'Move 14: Qg5??', summary: 'Move 14: Qg5?? lost ~5.2 pawns; better was Nc6.' },
      { kind: 'missed', title: 'Missed opportunity', moveLabel: 'Move 18: h3 (missed Bxg5)', summary: 'Move 18: Missed Bxg5 to win material.' },
      { kind: 'best', title: 'Best move', moveLabel: 'Move 11: Nf6+', summary: 'Move 11: Nf6+ kept the initiative accurately.' },
    ],
  };

  panel.setRecap(recap);
  const recapEl = root.querySelector('[data-chessmate-recap]');
  const statsEl = root.querySelector('[data-chessmate-recap-stats]');
  const dismissBtn = root.querySelector('[data-chessmate-recap-dismiss]');
  const rows = root.querySelectorAll('[data-chessmate-recap-row]');
  assert.ok(recapEl && recapEl.style.display === 'flex');
  assert.ok(recapEl.textContent.includes('POST-GAME RECAP'));
  assert.equal(statsEl.textContent, '82% · ~1550');
  assert.equal(dismissBtn.style.pointerEvents, 'auto');
  assert.equal(dismissBtn.textContent, '×');
  assert.equal(rows.filter((r) => r.style.display === 'flex').length, 3);
  assert.equal(rows[0].getAttribute('data-chessmate-recap-kind'), 'blunder');
  assert.equal(rows[1].getAttribute('data-chessmate-recap-kind'), 'missed');
  assert.equal(rows[2].getAttribute('data-chessmate-recap-kind'), 'best');
  assert.ok(rows[0].textContent.includes('Move 14: Qg5?? lost ~5.2 pawns; better was Nc6.'));
  assert.deepEqual(panel.getRecap(), { ...recap, accuracy: 82.4 });

  // Height accounted for in place() (BAR_HEIGHT + RECAP_BASE_HEIGHT + 3 * RECAP_ROW_HEIGHT)
  const expectedRecapHeight = RECAP_BASE_HEIGHT + 3 * RECAP_ROW_HEIGHT;
  const topWithRecap = parseFloat(root.style.top);
  assert.ok(topWithRecap + BAR_HEIGHT + expectedRecapHeight <= 680 - 8 + 1, `recap panel top=${topWithRecap} must not clip 680px viewport`);
  assert.ok(topWithRecap < topBefore, 'panel shifts upward to fit recap height');

  // Collapse hides recap, expand restores it
  panel.setCollapsed(true);
  assert.equal(recapEl.style.display, 'none');
  panel.setCollapsed(false);
  assert.equal(recapEl.style.display, 'flex');

  // MutationObserver idempotency: repeated identical setRecap queues 0 DOM mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 50; i++) panel.setRecap(recap);
  assert.equal(spy.queue.length, 0, 'repeated identical setRecap queues 0 DOM mutations');

  // Dismiss button clears recap, fires onRecapDismiss, and keeps compact bar visible
  dismissBtn.click();
  assert.equal(dismissedCalls, 1);
  assert.equal(panel.getRecap(), null);
  assert.equal(recapEl.style.display, 'none');
  assert.equal(root.getAttribute('data-chessmate-state'), 'bar');
  assert.equal(root.style.display, 'block');

  // Repeated null setRecap queues 0 DOM mutations
  spy.queue.length = 0;
  for (let i = 0; i < 50; i++) panel.setRecap(null);
  assert.equal(spy.queue.length, 0, 'repeated null setRecap queues 0 DOM mutations');

  // XSS safety + 0-moments fallback message
  panel.setRecap({
    accuracy: 91,
    estimatedRating: 2050,
    moveCount: 4,
    blunders: 0,
    mistakes: 0,
    moments: [{ kind: 'best', title: 'Best move', moveLabel: 'Move 2: Nf3', summary: '<img src=x onerror=alert(1)> Move 2: Nf3 accurate.' }],
  });
  assert.equal(recapEl.querySelectorAll('img').length, 0);
  assert.ok(rows[0].textContent.includes('<img src=x onerror=alert(1)>'));

  panel.setRecap({ accuracy: 88, estimatedRating: 1850, moveCount: 5, blunders: 0, mistakes: 0, moments: [] });
  assert.equal(rows.filter((r) => r.style.display === 'flex').length, 0);
  assert.ok(recapEl.textContent.includes('Clean game'));
});

test('panel: Play mode title label ([data-chessmate-mode-label]) styling, aria-labelledby, live setLang, coachingMode hide, MO idempotency, and place() height (issue #55)', () => {
  assert.equal(MODE_LABEL_HEIGHT, 18);
  assert.equal(BAR_HEIGHT, 96 + COACHING_ROW_HEIGHT + MODE_LABEL_HEIGHT + OPENING_ROW_HEIGHT + HINT_ROW_HEIGHT);

  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 400;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  dom.body.appendChild(board);

  let fb = false;
  const modes = [
    { id: 'orthodox', label: 'Orthodox' },
    { id: 'gimmicky', label: 'Gimmicky' },
    { id: 'aggressive', label: 'Aggressive' },
    { id: 'defensive', label: 'Defensive' },
    { id: 'solid', label: 'Solid' },
  ];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [
      { id: 'full', label: 'Full overlay' },
      { id: 'point', label: 'Point coaching' },
      { id: 'post_game', label: 'Post-game feedback' },
      { id: 'disabled', label: 'Disabled' },
    ],
    getCoachingMode: () => (fb ? 'post_game' : 'full'),
    onCoachingModeChange: (m) => { fb = m === 'post_game'; panel.setCoachingMode(m); },
    modes,
    getMode: () => 'orthodox',
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'principle', label: 'Idea' }, { id: 'full', label: 'Arrow' }],
    getHintLevel: () => 'full',
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const modeRow = root.querySelector('[data-chessmate-mode-row]');
  const modeLabel = root.querySelector('[data-chessmate-mode-label]');
  const group = root.querySelector('[role="radiogroup"]');
  const openingLabel = root.querySelector('[data-chessmate-opening-row]').children[0];
  const hintLabel = root.querySelector('[data-chessmate-hint-row]').children[0];

  // Placed inside [data-chessmate-mode-row] right above the 5-Vibe radiogroup and wired via aria-labelledby
  assert.ok(modeRow && modeRow.style.display === 'flex' && modeRow.style.flexDirection === 'column');
  assert.ok(modeLabel && modeLabel.style.display !== 'none');
  assert.equal(modeRow.children[0], modeLabel);
  assert.equal(modeRow.children[1], group);
  assert.equal(modeLabel.textContent, 'Play mode');
  assert.ok(modeLabel.getAttribute('id'));
  assert.equal(group.getAttribute('aria-labelledby'), modeLabel.getAttribute('id'));

  // Typography, weight, color, and wrapping match Opening / Hint labels cleanly inside 260px
  assert.equal(root.style.width, '260px');
  assert.equal(modeLabel.style.fontSize, openingLabel.style.fontSize);
  assert.equal(modeLabel.style.fontWeight, openingLabel.style.fontWeight);
  assert.equal(modeLabel.style.color, openingLabel.style.color);
  assert.equal(modeLabel.style.fontSize, hintLabel.style.fontSize);
  assert.equal(modeLabel.style.fontWeight, hintLabel.style.fontWeight);
  assert.equal(modeLabel.style.color, hintLabel.style.color);
  assert.equal(modeLabel.style.whiteSpace, 'nowrap');

  // Live language switching updates [data-chessmate-mode-label] between 'Play mode' and '플레이 모드'
  panel.setLang('ko');
  assert.equal(modeLabel.textContent, '플레이 모드');
  assert.equal(group.getAttribute('aria-labelledby'), modeLabel.getAttribute('id'));
  panel.setLang('en');
  assert.equal(modeLabel.textContent, 'Play mode');

  // Hides cleanly when coachingMode !== 'full' alongside the mode pills, and restores on 'full'
  panel.setCoachingMode('post_game');
  assert.equal(modeRow.style.display, 'none');
  assert.equal(modeLabel.style.display, 'none');
  assert.equal(group.style.display, 'none');
  panel.setCoachingMode('full');
  assert.equal(modeRow.style.display, 'flex');
  assert.equal(modeLabel.style.display, 'block');
  assert.equal(group.style.display, 'flex');

  // Bar collapse hides modeRow & modeLabel; suggestion collapse keeps them outside collapsible body
  panel.setCollapsed(true);
  assert.equal(modeRow.style.display, 'none');
  assert.equal(modeLabel.style.display, 'none');
  panel.setCollapsed(false);
  assert.equal(modeRow.style.display, 'flex');
  assert.equal(modeLabel.style.display, 'block');

  panel.result('e2e4', { san: 'e4', text: 'Push central pawn.', source: 'engine' });
  panel.setCollapsed(true);
  assert.equal(root.querySelector('[data-chessmate-body]').style.display, 'none');
  assert.equal(modeRow.style.display, 'flex');
  assert.equal(modeLabel.style.display, 'block');
  panel.setCollapsed(false);
  panel.clear();

  // MO idempotency: repeated setLang / setBarVisible / setCoachingMode queue 0 DOM mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 40; i++) {
    panel.setLang('en');
    panel.setBarVisible(true, 'Ready');
    panel.setCoachingMode('full');
  }
  assert.equal(spy.queue.length, 0, 'repeated en / bar / coachingMode calls queue 0 DOM mutations');
  panel.setLang('ko');
  spy.queue.length = 0;
  for (let i = 0; i < 40; i++) panel.setLang('ko');
  assert.equal(spy.queue.length, 0, 'repeated setLang("ko") queues 0 DOM mutations');
  panel.setLang('en');

  // place() height delta: compare panel with modes vs empty modes in both bar & suggestion modes
  const domNoModes = createDom();
  domNoModes.doc.defaultView.innerWidth = 500;
  domNoModes.doc.defaultView.innerHeight = 400;
  const boardNoModes = domNoModes.makeBoard();
  domNoModes.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  domNoModes.body.appendChild(boardNoModes);
  const pNoModes = createPanel({
    doc: domNoModes.doc,
    getBoard: () => boardNoModes,
    coachingModes: [{ id: 'full', label: 'Full overlay' }],
    modes: [],
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'principle', label: 'Idea' }, { id: 'full', label: 'Arrow' }],
    getHintLevel: () => 'full',
  });
  pNoModes.setBarVisible(true, 'Ready');
  const rootNoModes = findPanel(domNoModes.doc);
  assert.equal(rootNoModes.querySelector('[data-chessmate-mode-row]').style.display, 'none');
  assert.equal(rootNoModes.querySelector('[data-chessmate-mode-label]').style.display, 'none');
  assert.equal(
    parseFloat(rootNoModes.style.top) - parseFloat(root.style.top),
    MODE_LABEL_HEIGHT,
    'bar mode place() adds MODE_LABEL_HEIGHT when modes present',
  );
  pNoModes.result('e2e4', { san: 'e4', text: 'Push central pawn.', source: 'engine' });
  panel.result('e2e4', { san: 'e4', text: 'Push central pawn.', source: 'engine' });
  assert.equal(
    parseFloat(rootNoModes.style.top) - parseFloat(root.style.top),
    MODE_LABEL_HEIGHT,
    'suggestion mode place() adds MODE_LABEL_HEIGHT when modes present',
  );

  // Narrow-viewport obstacle avoidance regression: height prevents placing below board where BAR_HEIGHT would clip vh=700
  const domTight = createDom();
  domTight.doc.defaultView.innerWidth = 500;
  domTight.doc.defaultView.innerHeight = 700;
  const boardTight = domTight.makeBoard();
  const tightBoardRect = { left: 20, right: 460, top: 230, bottom: 520, width: 440, height: 290 };
  domTight.rect = () => tightBoardRect;
  domTight.body.appendChild(boardTight);
  const pTight = createPanel({
    doc: domTight.doc,
    getBoard: () => boardTight,
    coachingModes: [{ id: 'full', label: 'Full overlay' }],
    modes,
    getMode: () => 'orthodox',
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'principle', label: 'Idea' }, { id: 'full', label: 'Arrow' }],
    getHintLevel: () => 'full',
  });
  pTight.setBarVisible(true, 'Ready');
  const tightTop = parseFloat(findPanel(domTight.doc).style.top);
  assert.ok(tightTop + BAR_HEIGHT <= tightBoardRect.top, `placed cleanly above board (${tightTop} + ${BAR_HEIGHT} <= ${tightBoardRect.top}) instead of clipping bottom`);

  // Initial lang === 'ko' renders Korean label immediately on build
  const domKo = createDom();
  const bKo = domKo.makeBoard();
  domKo.body.appendChild(bKo);
  const pKo = createPanel({ doc: domKo.doc, getBoard: () => bKo, modes, lang: 'ko' });
  pKo.setBarVisible(true, '준비됨');
  assert.equal(findPanel(domKo.doc).querySelector('[data-chessmate-mode-label]').textContent, '플레이 모드');
});

test('panel: secondary controls fold toggle ([data-chessmate-controls-toggle]), setControlsFolded/isControlsFolded, place() height without double-subtraction, coachingMode, EN/KO tooltips, and MO idempotency (issue #56)', () => {
  assert.equal(HINT_ROW_HEIGHT, 30);
  assert.equal(COACHING_ROW_HEIGHT, 32);

  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 460;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  dom.body.appendChild(board);

  let fb = false;
  const foldEvents = [];
  const modes = [
    { id: 'orthodox', label: 'Orthodox' },
    { id: 'gimmicky', label: 'Gimmicky' },
    { id: 'aggressive', label: 'Aggressive' },
    { id: 'defensive', label: 'Defensive' },
    { id: 'solid', label: 'Solid' },
  ];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [
      { id: 'full', label: 'Full overlay' },
      { id: 'point', label: 'Point coaching' },
      { id: 'post_game', label: 'Post-game feedback' },
      { id: 'disabled', label: 'Disabled' },
    ],
    getCoachingMode: () => (fb ? 'post_game' : 'full'),
    onCoachingModeChange: (m) => { fb = m === 'post_game'; panel.setCoachingMode(m); },
    modes,
    getMode: () => 'orthodox',
    openings: [
      { id: 'any', label: 'Any (Engine)', group: null },
      { id: 'italian', label: 'Italian Game', group: 'White' },
    ],
    getOpening: () => 'italian',
    hintLevels: [
      { id: 'piece', label: 'Piece' },
      { id: 'principle', label: 'Idea' },
      { id: 'full', label: 'Arrow' },
    ],
    getHintLevel: () => 'full',
    onControlsFoldChange: (folded) => { foldEvents.push(folded); },
  });

  // Default state is expanded (false)
  assert.equal(panel.isControlsFolded(), false);

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const coachingRow = root.querySelector('[data-chessmate-coaching-row]');
  const modeRow = root.querySelector('[data-chessmate-mode-row]');
  const modeLabel = root.querySelector('[data-chessmate-mode-label]');
  const vibesGroup = root.querySelector('[role="radiogroup"]');
  const foldBtn = root.querySelector('[data-chessmate-controls-toggle]');
  const openingRow = root.querySelector('[data-chessmate-opening-row]');
  const hintRow = root.querySelector('[data-chessmate-hint-row]');

  assert.ok(foldBtn, 'controls fold toggle button exists');
  assert.equal(foldBtn.parentNode, modeRow, 'sits inside modeRow header alongside Play mode');
  assert.equal(foldBtn.getAttribute('type'), 'button');
  assert.equal(foldBtn.style.pointerEvents, 'auto');
  assert.equal(foldBtn.style.width, '18px');
  assert.equal(foldBtn.style.height, '18px');
  assert.equal(foldBtn.textContent, '–');
  assert.equal(foldBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(foldBtn.getAttribute('aria-label'), 'Hide extra controls');
  assert.equal(foldBtn.getAttribute('title'), 'Hide extra controls');
  assert.equal(coachingRow.style.display, 'flex');
  assert.equal(openingRow.style.display, 'flex');
  assert.equal(hintRow.style.display, 'flex');

  const barTopUnfolded = parseFloat(root.style.top); // 460 - 208 - 16 = 236

  // Clicking controlsToggle folds secondary selectors while keeping Coaching and Play mode visible
  foldBtn.click();
  assert.deepEqual(foldEvents, [true]);
  assert.equal(panel.isControlsFolded(), true);
  assert.equal(foldBtn.textContent, '+');
  assert.equal(foldBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(foldBtn.getAttribute('aria-label'), 'Show extra controls');
  assert.equal(foldBtn.getAttribute('title'), 'Show extra controls');
  assert.equal(coachingRow.style.display, 'flex');
  assert.equal(modeRow.style.display, 'flex');
  assert.equal(modeLabel.style.display, 'block');
  assert.equal(vibesGroup.style.display, 'flex');
  assert.equal(openingRow.style.display, 'none');
  assert.equal(hintRow.style.display, 'none');

  // Bar mode place() height decreases by OPENING_ROW_HEIGHT + HINT_ROW_HEIGHT (62px)
  const barTopFolded = parseFloat(root.style.top);
  assert.equal(
    barTopFolded - barTopUnfolded,
    OPENING_ROW_HEIGHT + HINT_ROW_HEIGHT,
    'bar mode place() subtracts Opening + Hint heights when folded',
  );

  // Clicking again unfolds secondary selectors and fires callback
  foldBtn.click();
  assert.deepEqual(foldEvents, [true, false]);
  assert.equal(panel.isControlsFolded(), false);
  assert.equal(foldBtn.textContent, '–');
  assert.equal(foldBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(openingRow.style.display, 'flex');
  assert.equal(hintRow.style.display, 'flex');
  assert.equal(parseFloat(root.style.top), barTopUnfolded);

  // No double-subtraction of OPENING_ROW_HEIGHT when openingVisible is already false
  panel.setOpeningVisible(false);
  const barTopOpeningHidden = parseFloat(root.style.top); // barTopUnfolded + 32
  assert.equal(barTopOpeningHidden - barTopUnfolded, OPENING_ROW_HEIGHT);
  panel.setControlsFolded(true);
  assert.equal(
    parseFloat(root.style.top) - barTopOpeningHidden,
    HINT_ROW_HEIGHT,
    'bar mode place() does NOT double-subtract OPENING_ROW_HEIGHT when openingVisible === false',
  );
  assert.equal(parseFloat(root.style.top), barTopFolded);

  // Suggestion mode place() height math (with openingVisible true vs false, no double-subtraction)
  panel.setControlsFolded(false);
  panel.setOpeningVisible(true);
  panel.result('e2e4', { san: 'e4', text: 'Push center pawn.', source: 'engine' });
  const sugTopUnfolded = parseFloat(root.style.top);
  panel.setControlsFolded(true);
  const sugTopFolded = parseFloat(root.style.top);
  assert.equal(
    sugTopFolded - sugTopUnfolded,
    OPENING_ROW_HEIGHT + HINT_ROW_HEIGHT,
    'suggestion mode place() adjusts by Opening + Hint heights when folded',
  );
  panel.setOpeningVisible(false);
  assert.equal(parseFloat(root.style.top), sugTopFolded, 'toggling openingVisible while folded causes no double-subtraction');
  panel.setControlsFolded(false);
  const sugTopOpeningHiddenOnly = parseFloat(root.style.top);
  assert.equal(sugTopOpeningHiddenOnly - sugTopUnfolded, OPENING_ROW_HEIGHT);
  panel.setControlsFolded(true);
  assert.equal(
    parseFloat(root.style.top) - sugTopOpeningHiddenOnly,
    HINT_ROW_HEIGHT,
    'suggestion mode place() subtracts only Hint when openingVisible was already false',
  );

  // Top-level collapse / expand preserves controlsFolded === true
  panel.clear();
  panel.setCollapsed(true);
  assert.equal(coachingRow.style.display, 'none');
  assert.equal(modeRow.style.display, 'none');
  assert.equal(openingRow.style.display, 'none');
  assert.equal(hintRow.style.display, 'none');
  panel.setCollapsed(false);
  assert.equal(panel.isControlsFolded(), true);
  assert.equal(coachingRow.style.display, 'flex');
  assert.equal(modeRow.style.display, 'flex');
  assert.equal(openingRow.style.display, 'none');
  assert.equal(hintRow.style.display, 'none');

  // Non-full coaching modes always keep [data-chessmate-coaching-row] visible and hide Play mode/fold/secondary rows
  for (const cm of ['point', 'post_game', 'disabled']) {
    panel.setCoachingMode(cm);
    assert.equal(modeRow.style.display, 'none');
    assert.equal(foldBtn.style.display, 'none');
    assert.equal(openingRow.style.display, 'none');
    assert.equal(hintRow.style.display, 'none');
    assert.equal(coachingRow.style.display, 'flex', `coachingRow stays visible in ${cm} mode even when controlsFolded === true`);
  }
  panel.setControlsFolded(false);
  assert.equal(coachingRow.style.display, 'flex');
  panel.setControlsFolded(true);
  assert.equal(coachingRow.style.display, 'flex');
  panel.setCoachingMode('full');
  assert.equal(modeRow.style.display, 'flex');
  assert.equal(foldBtn.style.display, 'block');
  assert.equal(openingRow.style.display, 'none', 'Opening stays folded if controlsFolded is still true');
  assert.equal(hintRow.style.display, 'none', 'Hint stays folded if controlsFolded is still true');

  // Live EN / KO tooltip & aria-label updates on setLang
  panel.setLang('ko');
  assert.equal(foldBtn.getAttribute('title'), '추가 설정 펼치기');
  assert.equal(foldBtn.getAttribute('aria-label'), '추가 설정 펼치기');
  panel.setControlsFolded(false);
  assert.equal(foldBtn.getAttribute('title'), '추가 설정 접기');
  assert.equal(foldBtn.getAttribute('aria-label'), '추가 설정 접기');
  panel.setLang('en');
  assert.equal(foldBtn.getAttribute('title'), 'Hide extra controls');
  assert.equal(foldBtn.getAttribute('aria-label'), 'Hide extra controls');

  // MO idempotency: repeated setControlsFolded(false) and setControlsFolded(true) queue 0 DOM mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 50; i++) panel.setControlsFolded(false);
  assert.equal(spy.queue.length, 0, 'repeated setControlsFolded(false) queues 0 DOM mutations');
  panel.setControlsFolded(true);
  spy.queue.length = 0;
  for (let i = 0; i < 50; i++) panel.setControlsFolded(true);
  assert.equal(spy.queue.length, 0, 'repeated setControlsFolded(true) queues 0 DOM mutations');

  // Calling setControlsFolded(true) before build() starts folded once built, keeping Coaching row visible
  const domPre = createDom();
  const bPre = domPre.makeBoard();
  domPre.body.appendChild(bPre);
  const pPre = createPanel({
    doc: domPre.doc,
    getBoard: () => bPre,
    coachingModes: [{ id: 'full', label: 'Full overlay' }],
    modes,
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    hintLevels: [{ id: 'full', label: 'Arrow' }],
  });
  pPre.setControlsFolded(true);
  pPre.setBarVisible(true, 'Ready');
  const rootPre = findPanel(domPre.doc);
  assert.equal(rootPre.querySelector('[data-chessmate-coaching-row]').style.display, 'flex');
  assert.equal(rootPre.querySelector('[data-chessmate-controls-toggle]').textContent, '+');
  assert.equal(rootPre.querySelector('[data-chessmate-controls-toggle]').getAttribute('aria-expanded'), 'false');
  assert.equal(rootPre.querySelector('[data-chessmate-opening-row]').style.display, 'none');
  assert.equal(rootPre.querySelector('[data-chessmate-hint-row]').style.display, 'none');

  // Empty openings array: setControlsFolded(true) does not subtract OPENING_ROW_HEIGHT
  const domEmptyOp = createDom();
  domEmptyOp.doc.defaultView.innerWidth = 500;
  domEmptyOp.doc.defaultView.innerHeight = 460;
  const bEmptyOp = domEmptyOp.makeBoard();
  domEmptyOp.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  domEmptyOp.body.appendChild(bEmptyOp);
  const pEmptyOp = createPanel({
    doc: domEmptyOp.doc,
    getBoard: () => bEmptyOp,
    coachingModes: [{ id: 'full', label: 'Full overlay' }],
    modes,
    openings: [],
    hintLevels: [{ id: 'full', label: 'Arrow' }],
  });
  pEmptyOp.result('e2e4', { san: 'e4', text: 'Push.', source: 'engine' });
  const topEmptyBefore = parseFloat(findPanel(domEmptyOp.doc).style.top);
  pEmptyOp.setControlsFolded(true);
  assert.equal(
    parseFloat(findPanel(domEmptyOp.doc).style.top) - topEmptyBefore,
    HINT_ROW_HEIGHT,
    'empty openings does not subtract OPENING_ROW_HEIGHT when folded',
  );
});

test('panel: soft-blunder banners (user_soft amber dashed & opp_soft teal dashed) differ from hard blunders, stay MO-idempotent, and localize aria-label', () => {
  const dom = createDom();
  const board = dom.makeBoard();
  dom.body.appendChild(board);
  const panel = createPanel({ doc: dom.doc, getBoard: () => board });
  const root = findPanel(dom.doc) || (panel.setBarVisible(true, 'Ready'), findPanel(dom.doc));

  const animCalls = [];
  const origCreate = dom.doc.createElement.bind(dom.doc);
  // Spy on banner element animations if created lazily
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };

  // 1. User soft blunder (amber dashed border + ⚠ + gentle fade-in, no shake)
  panel.setBanner({ variant: 'user_soft', text: 'Soft blunder: lost ~1.5 pawns, better was Qc2' });
  const banner = root.querySelector('[data-chessmate-banner]');
  assert.ok(banner);
  banner.animate = (frames, opts) => animCalls.push({ frames, opts });
  assert.equal(banner.getAttribute('data-chessmate-banner'), 'user_soft');
  assert.equal(banner.getAttribute('data-chessmate-banner-severity'), 'soft_blunder');
  assert.equal(banner.getAttribute('role'), 'status');
  assert.equal(banner.getAttribute('aria-label'), 'Your soft blunder');
  assert.match(banner.textContent, /^⚠ Soft blunder:/);
  assert.equal(banner.style.border, '2px dashed #f59f00');
  const userSoftBg = banner.style.background;

  // 2. Opponent soft blunder (teal dashed border + ⚡ + subtle teal pulse)
  panel.setBanner({ kind: 'opp', severity: 'soft_blunder', text: 'Opponent slipped! Press the edge: Qxb2' });
  assert.equal(banner.getAttribute('data-chessmate-banner'), 'opp_soft');
  assert.equal(banner.getAttribute('data-chessmate-banner-severity'), 'soft_blunder');
  assert.equal(banner.getAttribute('aria-label'), 'Opponent slip');
  assert.match(banner.textContent, /^⚡ Opponent slipped!/);
  assert.equal(banner.style.border, '2px dashed #20c997');
  assert.notEqual(banner.style.background, userSoftBg);
  assert.equal(animCalls.length, 1);
  assert.ok(!JSON.stringify(animCalls[0].frames).includes('translateX'));

  // 3. Hard user blunder still uses red solid border + alert + shake
  panel.setBanner({ kind: 'user', text: 'Blunder: you lost ~4.0 pawns' });
  assert.equal(banner.getAttribute('data-chessmate-banner'), 'user');
  assert.equal(banner.style.border, '2px solid #ff4d00');
  assert.equal(banner.getAttribute('role'), 'alert');
  assert.ok(JSON.stringify(animCalls.at(-1).frames).includes('translateX'));

  // 4. Hard opp blunder still uses green dashed + gold border + 🎯
  panel.setBanner({ kind: 'opp', text: 'Opponent blundered! Take the gain: Bxg5' });
  assert.equal(banner.getAttribute('data-chessmate-banner'), 'opp');
  assert.equal(banner.style.border, '2px dashed #ffd43b');
  assert.match(banner.textContent, /^🎯 Opponent blundered!/);

  // 5. MO idempotency and live setLang on soft banners
  panel.setBanner({ variant: 'user_soft', text: 'Soft blunder: lost ~1.5 pawns' });
  dom.observers.add(spy);
  for (let i = 0; i < 30; i++) panel.setBanner({ variant: 'user_soft', text: 'Soft blunder: lost ~1.5 pawns' });
  assert.equal(spy.queue.length, 0, 'repeated identical soft banner queues 0 DOM mutations');
  panel.setLang('ko');
  assert.equal(banner.getAttribute('aria-label'), '내 경미한 실수');
  panel.setBanner({ variant: 'opp_soft', text: '상대 실수! 이점을 잡으세요: Qxb2' });
  assert.equal(banner.getAttribute('aria-label'), '상대 경미한 실수');
});

test('panel: 6-Vibe symmetric 3x2 grid (incl. Dominate / 압도) inside 260px with 0px extra vertical height, EN/KO live switching, and MO idempotency (issue #67)', async () => {
  const { PANEL_WIDTH } = await import('../src/panel.js');
  const { modeList } = await import('../src/modes.js');
  assert.equal(PANEL_WIDTH, 260);
  assert.equal(BAR_HEIGHT, 208);

  const dom6 = createDom();
  dom6.doc.defaultView.innerWidth = 500;
  dom6.doc.defaultView.innerHeight = 460;
  const b6 = dom6.makeBoard();
  dom6.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  dom6.body.appendChild(b6);

  const dom5 = createDom();
  dom5.doc.defaultView.innerWidth = 500;
  dom5.doc.defaultView.innerHeight = 460;
  const b5 = dom5.makeBoard();
  dom5.rect = () => ({ left: 20, right: 460, top: 10, bottom: 160, width: 440, height: 150 });
  dom5.body.appendChild(b5);

  const common = {
    coachingModes: [{ id: 'full', label: 'Full overlay' }],
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'principle', label: 'Idea' }, { id: 'full', label: 'Arrow' }],
  };

  let cur6 = 'dominate';
  const p6 = createPanel({
    doc: dom6.doc,
    getBoard: () => b6,
    ...common,
    modes: modeList('en'),
    getModes: modeList,
    getMode: () => cur6,
    onModeChange: (id) => { cur6 = id; p6.setMode(id); },
  });
  const p5 = createPanel({
    doc: dom5.doc,
    getBoard: () => b5,
    ...common,
    modes: modeList('en').slice(0, 5),
    getMode: () => 'orthodox',
  });

  p6.setBarVisible(true, 'Ready');
  p5.setBarVisible(true, 'Ready');
  const root6 = findPanel(dom6.doc);
  const root5 = findPanel(dom5.doc);
  assert.equal(root6.style.width, '260px');
  assert.equal(root6.style.top, root5.style.top, '6th pill in 3x2 grid adds 0px vertical height in place()');

  const group6 = root6.querySelector('[role="radiogroup"]');
  const pills6 = group6.querySelectorAll('[role="radio"]');
  assert.equal(group6.style.display, 'flex');
  assert.equal(group6.style.flexWrap, 'wrap');
  assert.equal(pills6.length, 6);
  assert.deepEqual(pills6.map((p) => p.textContent), ['Orthodox', 'Defensive', 'Aggressive', 'Chaotic', 'Gimmicky', 'Dominate']);
  assert.deepEqual(pills6.map((p) => p.getAttribute('aria-checked')), ['false', 'false', 'false', 'false', 'false', 'true']);
  for (const pill of pills6) {
    assert.equal(pill.style.flex, '1 0 30%', 'each pill uses 1 0 30% for symmetric 3x2 wrapping inside 260px');
    assert.equal(pill.style.whiteSpace, 'nowrap');
  }

  // Legacy 'solid' mode migrates seamlessly to checked 'defensive' pill
  p6.setMode('solid');
  assert.equal(pills6[1].getAttribute('aria-checked'), 'true', 'legacy solid selects merged defensive pill');
  assert.equal(pills6[5].getAttribute('aria-checked'), 'false');
  p6.setMode('dominate');

  // Collapsed status uses localized Dominate label
  p6.setCollapsed(true);
  assert.equal(root6.querySelector('[data-chessmate-status]').textContent, 'Ready · Dominate');
  p6.setLang('ko');
  assert.equal(root6.querySelector('[data-chessmate-status]').textContent, 'Ready · 압도');
  p6.setBarVisible(true, '준비됨');
  assert.equal(root6.querySelector('[data-chessmate-status]').textContent, '준비됨 · 압도');
  p6.setCollapsed(false);
  assert.deepEqual(pills6.map((p) => p.textContent), ['정석', '수비적', '공격적', '혼돈', '변칙', '압도']);
  assert.equal(pills6[3].getAttribute('title'), '혼돈: 동시 다발 위협, 포크, 핀, 체크 및 날카로운 긴장으로 상대를 흔듭니다');
  assert.equal(pills6[5].getAttribute('title'), '압도: 기물 차이를 극대화하고 폰을 퀸으로 승진시켜 완승을 노립니다');

  // MO idempotency for repeated setMode('dominate') and setLang('ko')
  const spy = { queue: [], cb() {}, root: dom6.html, opts: { attributes: true, childList: true, characterData: true } };
  dom6.observers.add(spy);
  for (let i = 0; i < 40; i++) {
    p6.setMode('dominate');
    p6.setLang('ko');
  }
  assert.equal(spy.queue.length, 0, 'repeated setMode("dominate") and setLang("ko") queue 0 DOM mutations');
});

test('panel: draggable header with viewport clamping, button exclusion, double-click reset, resize re-clamp, storage helpers, and MO idempotency (issue #78)', async () => {
  // 1. Pure position normalization, clamping & storage helpers
  assert.equal(PANEL_POS_KEY, 'chessmate.panelPos');
  assert.equal(normalizePanelPos(null), null);
  assert.equal(normalizePanelPos({ left: NaN, top: 10 }), null);
  assert.deepEqual(normalizePanelPos({ left: 100.6, top: 200.2 }), { left: 101, top: 200 });
  assert.deepEqual(clampPanelPos({ left: -200, top: 9999 }, { vw: 800, vh: 600, width: 260, height: 100 }), {
    left: 8,
    top: 600 - 100 - 8,
    width: 260,
  });

  const store = {};
  const storage = {
    get: async (k) => (k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
    remove: async (k) => { delete store[k]; },
  };
  assert.equal(await loadPanelPos(storage), null);
  await savePanelPos({ left: 320, top: 140 }, storage);
  assert.deepEqual(await loadPanelPos(storage), { left: 320, top: 140 });
  await clearPanelPos(storage);
  assert.equal(await loadPanelPos(storage), null);
  assert.equal(await loadPanelPos(null), null);

  // 2. Interactive pointer drag, button exclusion, clamping, double-click reset, window resize
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 1000;
  dom.doc.defaultView.innerHeight = 700;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 40, right: 540, top: 40, bottom: 540, width: 500, height: 500 });
  dom.body.appendChild(board);

  const posEvents = [];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    getMode: () => 'orthodox',
    onPositionChange: (pos) => { posEvents.push(pos); },
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const head = root.querySelector('[data-chessmate-header]');
  const toggleBtn = root.children[0].children[1];
  const langBtn = root.querySelector('[data-chessmate-lang-toggle]');
  assert.ok(head);
  assert.equal(root.style.pointerEvents, 'none');
  assert.equal(head.style.pointerEvents, 'auto');
  assert.equal(head.style.cursor, 'grab');
  assert.equal(head.getAttribute('title'), 'Drag to move · Double-click to reset position');

  const autoLeft = parseFloat(root.style.left);
  const autoTop = parseFloat(root.style.top);

  // Dragging starting on header buttons (toggle, langBtn or its inner span) does NOT drag
  head.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 600, clientY: 200, target: langBtn.children[0], preventDefault() {}, stopPropagation() {} });
  assert.equal(head.style.cursor, 'grab', 'click on EN|한국어 inner span does not start drag');
  head.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 600, clientY: 200, target: toggleBtn, preventDefault() {}, stopPropagation() {} });
  assert.equal(head.style.cursor, 'grab', 'click on collapse toggle does not start drag');
  head.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 600, clientY: 200, target: head, preventDefault() {}, stopPropagation() {} });
  assert.equal(head.style.cursor, 'grab', 'right click does not start drag');

  // Pointer drag moves smoothly, sets cursor=grabbing, clamps inside viewport, persists on pointerup
  head.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, clientX: 600, clientY: 250, target: head, preventDefault() {}, stopPropagation() {} });
  assert.equal(head.style.cursor, 'grabbing');
  dom.doc.defaultView.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 500, clientY: 180 });
  assert.equal(parseFloat(root.style.left), autoLeft - 100);
  assert.equal(parseFloat(root.style.top), autoTop - 70);
  assert.equal(root.getAttribute('data-chessmate-dragged'), 'true');
  // Dragging past viewport edges clamps safely
  dom.doc.defaultView.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 5000, clientY: -2000 });
  assert.equal(parseFloat(root.style.left), 1000 - PANEL_WIDTH - 8);
  assert.equal(parseFloat(root.style.top), 8);
  dom.doc.defaultView.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  assert.equal(head.style.cursor, 'grab');
  assert.deepEqual(posEvents, [{ left: 1000 - PANEL_WIDTH - 8, top: 8 }]);

  // Mouse drag fallback works too
  head.dispatchEvent({ type: 'mousedown', button: 0, clientX: 700, clientY: 100, target: root.querySelector('[data-chessmate-status]'), preventDefault() {}, stopPropagation() {} });
  assert.equal(head.style.cursor, 'grabbing');
  dom.doc.defaultView.dispatchEvent({ type: 'mousemove', clientX: 650, clientY: 160 });
  dom.doc.defaultView.dispatchEvent({ type: 'mouseup' });
  assert.equal(head.style.cursor, 'grab');
  assert.equal(parseFloat(root.style.top), 68);
  assert.equal(posEvents.length, 2);

  // Window resize re-clamps custom position inside smaller viewport
  panel.setCustomPosition({ left: 700, top: 550 });
  dom.doc.defaultView.innerWidth = 600;
  dom.doc.defaultView.innerHeight = 400;
  dom.doc.defaultView.dispatchEvent({ type: 'resize' });
  assert.ok(parseFloat(root.style.left) + PANEL_WIDTH <= 600 - 8);
  assert.ok(parseFloat(root.style.top) < 400 - 8);

  // Double-clicking a header button does NOT reset custom position
  head.dispatchEvent({ type: 'dblclick', target: langBtn, preventDefault() {}, stopPropagation() {} });
  assert.ok(panel.getCustomPosition() !== null);

  // Double-clicking header clears saved offset and snaps back to auto-placement
  dom.doc.defaultView.innerWidth = 1000;
  dom.doc.defaultView.innerHeight = 700;
  head.dispatchEvent({ type: 'dblclick', target: head, preventDefault() {}, stopPropagation() {} });
  assert.equal(panel.getCustomPosition(), null);
  assert.equal(root.getAttribute('data-chessmate-dragged'), null);
  assert.equal(parseFloat(root.style.left), autoLeft);
  assert.equal(parseFloat(root.style.top), autoTop);
  assert.equal(posEvents.at(-1), null);

  // EN/KO tooltip updates on header & MO idempotency
  panel.setLang('ko');
  assert.equal(head.getAttribute('title'), '드래그하여 이동 · 더블클릭하여 위치 초기화');
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 30; i++) {
    panel.setCustomPosition(null);
    dom.doc.defaultView.dispatchEvent({ type: 'resize' });
  }
  assert.equal(spy.queue.length, 0, 'repeated resize / setCustomPosition queues 0 DOM mutations');
  assert.equal(dom.runaway, false);
  panel.destroy();
});

test('content.js integration: loads saved chessmate.panelPos, syncs via storage.onChanged, and clears on header double-click (issue #78)', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const store = { [PANEL_POS_KEY]: { left: 180, top: 120 } };
  const listeners = [];
  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
    remove: async (k) => { delete store[k]; },
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: (fn) => listeners.push(fn) } },
  };
  globalThis.chrome = api;

  const content = await import('../src/content.js');
  const dom = createDom();
  const clock = createClock();
  globalThis.MutationObserver = dom.MutationObserver;

  try {
    const page = dom.makeLivePage({ moveListEmpty: true });
    dom.body.appendChild(Object.assign(dom.createElement('div'), { className: 'new-game-index-component', textContent: 'Start' }));
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      now: clock.now,
      loc: { pathname: '/play/online' },
      chromeApi: api,
      storage,
    });
    for (let t = 0; t < 400; t += 40) { clock.advance(40); await tick(); }

    const root = findPanel(dom.doc);
    assert.ok(root);
    assert.equal(root.style.left, '180px');
    assert.equal(root.style.top, '120px');
    assert.equal(root.getAttribute('data-chessmate-dragged'), 'true');

    // Cross-tab storage.onChanged updates position
    store[PANEL_POS_KEY] = { left: 420, top: 240 };
    for (const fn of listeners) fn({ [PANEL_POS_KEY]: { newValue: { left: 420, top: 240 } } }, 'local');
    await tick();
    assert.equal(root.style.left, '420px');
    assert.equal(root.style.top, '240px');

    // Double-click header resets position & removes key from storage
    const head = root.querySelector('[data-chessmate-header]');
    head.dispatchEvent({ type: 'dblclick', target: head, preventDefault() {}, stopPropagation() {} });
    await tick();
    assert.equal(store[PANEL_POS_KEY], undefined);
    assert.equal(root.getAttribute('data-chessmate-dragged'), null);
    assert.notEqual(root.style.left, '420px');
    assert.equal(dom.runaway, false);
    w.stop();
    void page;
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('panel: recap Review link, Copy FEN clipboard fallback, Copied! confirmation, EN/KO labels, place() height, and MO idempotency (issue #79)', async () => {
  const fen1 = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const fen2 = 'rnb1kbnr/pppp1ppp/8/4p1q1/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 3';
  assert.equal(chessComAnalysisUrl(''), null);
  assert.equal(chessComAnalysisUrl(fen1), `https://www.chess.com/analysis?fen=${encodeURIComponent(fen1)}`);

  const dom = createDom();
  const clock = createClock();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 40, bottom: 320, width: 440, height: 280 });
  dom.body.appendChild(board);

  // Mock execCommand fallback when navigator.clipboard is unavailable/fails
  const execCopied = [];
  dom.doc.execCommand = (cmd) => {
    if (cmd === 'copy') {
      const ta = dom.body.querySelector('textarea');
      execCopied.push(ta?.value || '');
      return true;
    }
    return false;
  };
  const prevNav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => { throw new Error('clipboard denied'); } } },
  });

  try {
    const panel = createPanel({
      doc: dom.doc,
      getBoard: () => board,
      coachingModes: [{ id: 'full', label: 'Full overlay' }],
      modes: [{ id: 'orthodox', label: 'Orthodox' }],
      openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
      hintLevels: [{ id: 'full', label: 'Arrow' }],
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    panel.setBarVisible(true, 'Ready');
    const root = findPanel(dom.doc);

    // Compare place() height with fenBefore vs without fenBefore
    const momentsNoFen = [
      { kind: 'blunder', title: 'Biggest blunder', moveLabel: 'Move 4: Qg5??', summary: 'Move 4: Qg5?? lost ~5.0 pawns.' },
      { kind: 'missed', title: 'Missed opportunity', moveLabel: 'Move 6: h3', summary: 'Move 6: Missed Bxg5.' },
    ];
    panel.setRecap({ accuracy: 80, estimatedRating: 1500, moveCount: 10, blunders: 1, mistakes: 0, moments: momentsNoFen });
    const topNoFen = parseFloat(root.style.top);

    const momentsWithFen = [
      { ...momentsNoFen[0], fenBefore: fen1 },
      { ...momentsNoFen[1], fenBefore: fen2 },
    ];
    panel.setRecap({ accuracy: 80, estimatedRating: 1500, moveCount: 10, blunders: 1, mistakes: 0, moments: momentsWithFen });
    const topWithFen = parseFloat(root.style.top);
    assert.equal(topNoFen - topWithFen, 2 * RECAP_ACTION_HEIGHT, 'place() accounts for RECAP_ACTION_HEIGHT per moment with fenBefore');

    const actions = root.querySelectorAll('[data-chessmate-recap-actions]');
    const reviewLinks = root.querySelectorAll('[data-chessmate-recap-review]');
    const copyBtns = root.querySelectorAll('[data-chessmate-recap-copy]');
    assert.equal(actions[0]?.children[0], copyBtns[0], 'Copy FEN appears first right before Analysis ↗');
    assert.equal(actions[0]?.children[1], reviewLinks[0], 'Analysis ↗ sits directly next to Copy FEN');
    assert.equal(reviewLinks[0].style.pointerEvents, 'auto');
    assert.equal(copyBtns[0].style.pointerEvents, 'auto');
    assert.equal(reviewLinks[0].getAttribute('href'), `https://www.chess.com/analysis?fen=${encodeURIComponent(fen1)}`);
    assert.equal(reviewLinks[0].getAttribute('target'), '_blank');
    assert.equal(reviewLinks[0].getAttribute('rel'), 'noopener noreferrer');
    assert.equal(reviewLinks[0].textContent, 'Analysis ↗');
    assert.equal(reviewLinks[0].getAttribute('title'), 'Open position on Chess.com Analysis Board (new tab)');
    assert.equal(copyBtns[0].textContent, 'Copy FEN');

    // Graceful execCommand fallback + Copied! confirmation + auto-reset + KO translation while copied
    copyBtns[0].click();
    await tick();
    assert.deepEqual(execCopied, [fen1]);
    assert.equal(copyBtns[0].textContent, 'Copied!');
    assert.equal(copyBtns[0].getAttribute('data-chessmate-copied'), 'true');
    panel.setLang('ko');
    assert.equal(reviewLinks[0].textContent, '분석 ↗');
    assert.equal(reviewLinks[0].getAttribute('title'), '새 탭에서 Chess.com 분석 보드 열기');
    assert.equal(copyBtns[0].textContent, '복사됨!');
    clock.advance(1600);
    await tick();
    assert.equal(copyBtns[0].textContent, 'FEN 복사');
    assert.equal(copyBtns[0].getAttribute('data-chessmate-copied'), null);

    // MO idempotency
    const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
    dom.observers.add(spy);
    for (let i = 0; i < 30; i++) {
      panel.setRecap({ accuracy: 80, estimatedRating: 1500, moveCount: 10, blunders: 1, mistakes: 0, moments: momentsWithFen });
      panel.setLang('ko');
    }
    assert.equal(spy.queue.length, 0, 'repeated setRecap with fenBefore and setLang queues 0 DOM mutations');
    panel.destroy();
  } finally {
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

test('panel: hover tooltips (title) cover all truncatable/hoverable text elements across EN/KO, clear when empty/hidden, have pointer-events auto, and stay MO-idempotent (issue #80)', () => {
  const dom = createDom();
  const board = dom.makeBoard();
  dom.body.appendChild(board);

  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [
      { id: 'full', label: 'Full overlay', title: 'Full guidance for every move' },
      { id: 'point', label: 'Point coaching', title: 'Per-move feedback' },
    ],
    getCoachingMode: () => 'full',
    modes: [
      { id: 'orthodox', label: 'Orthodox', title: 'Engine top move' },
      { id: 'dominate', label: 'Dominate', title: 'Maximize material advantage' },
    ],
    getMode: () => 'orthodox',
    openings: [
      { id: 'any', label: 'Any (Engine)', title: 'Engine chooses', group: null },
      { id: 'fried-liver', label: 'Fried Liver / Knight Attack', title: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5', group: 'White' },
    ],
    getOpening: () => 'fried-liver',
    hintLevels: [
      { id: 'piece', label: 'Piece', title: 'Step 1' },
      { id: 'full', label: 'Arrow', title: 'Step 3' },
    ],
    getHintLevel: () => 'full',
  });

  panel.setBarVisible(true, 'Waiting for opponent…');
  const root = findPanel(dom.doc);
  assert.equal(root.style.pointerEvents, 'none', 'outer root stays pointer-events: none for board pass-through');

  const statusEl = root.querySelector('[data-chessmate-status]');
  const openingSelect = root.querySelector('[data-chessmate-opening]');
  const coachingSelect = root.querySelector('[data-chessmate-coaching]');
  const modeLabel = root.querySelector('[data-chessmate-mode-label]');
  assert.equal(statusEl.style.pointerEvents, 'auto');
  assert.equal(statusEl.getAttribute('title'), 'Waiting for opponent…');
  assert.ok(openingSelect.getAttribute('title').includes('Fried Liver / Knight Attack'));
  assert.ok(coachingSelect.getAttribute('title').includes('Full overlay'));
  assert.equal(modeLabel.getAttribute('title'), 'Play mode');

  // Suggestion mode: status clears title, bookBadge/moveText/body/threat/planned/mate/banner/recap set full titles
  const badgeFull = 'Book · Fried Liver / Knight Attack';
  const explainTxt = 'Target f7 directly with knight and bishop to spark tactics.';
  const noteTxt = 'No sound offbeat alternative here — showing the best move.';
  panel.result('f3g5', { san: 'Ng5', badge: badgeFull, text: explainTxt, note: noteTxt, source: 'engine' });
  const moveText = root.querySelector('[data-chessmate-move]').children[0];
  const bookBadge = root.querySelector('[data-chessmate-book-badge]');
  const bodyEl = root.querySelector('[data-chessmate-body]');
  const whyText = bodyEl.children[1];
  const noteEl = bodyEl.children[2];
  const hintEl = bodyEl.children[3];

  assert.equal(statusEl.getAttribute('title'), null, 'hidden status clears title');
  assert.equal(moveText.style.pointerEvents, 'auto');
  assert.equal(moveText.getAttribute('title'), 'Ng5');
  assert.equal(bookBadge.style.pointerEvents, 'auto');
  assert.equal(bookBadge.getAttribute('title'), badgeFull);
  assert.equal(whyText.style.pointerEvents, 'auto');
  assert.equal(whyText.getAttribute('title'), explainTxt);
  assert.equal(noteEl.style.pointerEvents, 'auto');
  assert.equal(noteEl.getAttribute('title'), noteTxt);
  assert.equal(hintEl.style.pointerEvents, 'auto');
  assert.equal(hintEl.getAttribute('title'), 'Source: Engine');

  // Threats, planned threats, mate sequence, banner, warning, recap
  panel.setThreats([
    { kind: 'mate', from: 'h5', to: 'f7', text: 'Threat: mate on f7 with Qxf7#.' },
    { kind: 'hanging', from: 'b4', to: 'c3', text: 'Threat: bishop attacks knight on c3.' },
  ]);
  panel.setPlannedThreats([
    { kind: 'fork', from: 'g5', to: 'f7', text: 'Plants a fork on queen and rook.' },
    { kind: 'capture', from: 'g5', to: 'e4', text: 'Threatens pawn on e4.' },
  ]);
  panel.setMateSequence({
    mateIn: 3,
    summary: 'Mate in 3',
    lineText: '1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#',
    steps: [{ ply: 1, side: 'user', from: 'd1', to: 'd8', san: 'Qxd8+', uci: 'd1d8' }],
  });
  panel.setBanner({ variant: 'alt_good', text: 'Alternative (Nf3): strong choice — on par with e4!' });
  panel.setWarning('Live game vs a person');
  panel.setRecap({
    accuracy: 84,
    estimatedRating: 1600,
    moveCount: 12,
    blunders: 1,
    mistakes: 0,
    takeaway: 'Verify piece safety on sharp turns.',
    moments: [{ kind: 'blunder', title: 'Biggest blunder', moveLabel: 'Move 5: Qh5??', summary: 'Move 5: Qh5?? lost ~3.0 pawns.', fenBefore: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1' }],
  });

  const threatText = root.querySelector('[data-chessmate-threat]').children[1];
  const plannedText = root.querySelector('[data-chessmate-planned]').children[1];
  const mateLine = root.querySelector('[data-chessmate-mate-line]');
  const banner = root.querySelector('[data-chessmate-banner]');
  const warn = root.querySelector('[data-chessmate-warning]');
  const recapTakeaway = root.querySelector('[data-chessmate-recap-takeaway]');
  const recapRowText = root.querySelector('[data-chessmate-recap-row="0"]').children[0].children[1];

  assert.equal(threatText.style.pointerEvents, 'auto');
  assert.equal(threatText.getAttribute('title'), 'Threat: mate on f7 with Qxf7#. • Threat: bishop attacks knight on c3.');
  assert.equal(plannedText.style.pointerEvents, 'auto');
  assert.equal(plannedText.getAttribute('title'), 'Plants a fork on queen and rook. • Threatens pawn on e4.');
  assert.equal(mateLine.style.pointerEvents, 'auto');
  assert.equal(mateLine.getAttribute('title'), '1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#');
  assert.equal(banner.style.pointerEvents, 'auto');
  assert.equal(banner.getAttribute('title'), '✓ Alternative (Nf3): strong choice — on par with e4!');
  assert.equal(warn.style.pointerEvents, 'none');
  assert.equal(warn.getAttribute('title'), '⛔ Live game vs a person');
  assert.equal(recapTakeaway.style.pointerEvents, 'auto');
  assert.equal(recapTakeaway.getAttribute('title'), 'Verify piece safety on sharp turns.');
  assert.equal(recapRowText.style.pointerEvents, 'auto');
  assert.equal(recapRowText.getAttribute('title'), 'Move 5: Qh5?? lost ~3.0 pawns.');

  // Language switch updates all titles cleanly
  panel.setLang('ko');
  assert.equal(modeLabel.getAttribute('title'), '플레이 모드');
  assert.ok(openingSelect.getAttribute('title').includes('프라이드 리버'));
  assert.equal(hintEl.getAttribute('title'), '출처: 엔진');

  // MO idempotency on repeated updates
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 30; i++) {
    panel.setLang('ko');
    panel.result('f3g5', { san: 'Ng5', badge: badgeFull, text: explainTxt, note: noteTxt, source: 'engine' });
  }
  assert.equal(spy.queue.length, 0, 'repeated updates with hover tooltips queue 0 DOM mutations');

  // Clearing / hiding removes title attributes cleanly
  panel.clear();
  panel.setThreats([]);
  panel.setBanner(null);
  panel.setWarning(null);
  panel.setRecap(null);
  assert.equal(moveText.getAttribute('title'), null);
  assert.equal(bookBadge.getAttribute('title'), null);
  assert.equal(whyText.getAttribute('title'), null);
  assert.equal(noteEl.getAttribute('title'), null);
  assert.equal(hintEl.getAttribute('title'), null);
  assert.equal(threatText.getAttribute('title'), null);
  assert.equal(plannedText.getAttribute('title'), null);
  assert.equal(mateLine.getAttribute('title'), null);
  assert.equal(banner.getAttribute('title'), null);
  assert.equal(warn.getAttribute('title'), null);
  assert.equal(recapTakeaway.getAttribute('title'), null);
  assert.equal(recapRowText.getAttribute('title'), null);
  assert.equal(dom.runaway, false);
  panel.destroy();
});

test('panel: setTacticSequence/getTacticSequence amber TACTIC +X / 전술 +X badge, SAN line, tooltips (#80), place() height, hint-level & MATE IN X precedence, and MO idempotency (issue #83)', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 760;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  dom.body.appendChild(board);

  let activeHint = 'full';
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    getMode: () => 'orthodox',
    hintLevels: [
      { id: 'piece', label: 'Piece' },
      { id: 'principle', label: 'Idea' },
      { id: 'full', label: 'Arrow' },
    ],
    getHintLevel: () => activeHint,
    onHintLevelChange: (lvl) => { activeHint = lvl; panel.setHintLevel(lvl); },
  });

  const seq = {
    gain: 5,
    summary: 'Tactic +5',
    lineText: '1. Nc7+ Ke7 2. Nxa8',
    steps: [
      { ply: 1, side: 'user', from: 'd5', to: 'c7', san: 'Nc7+', uci: 'd5c7', opacity: 1 },
      { ply: 2, side: 'opp', from: 'e8', to: 'e7', san: 'Ke7', uci: 'e8e7', opacity: 0.55 },
      { ply: 3, side: 'user', from: 'c7', to: 'a8', san: 'Nxa8', uci: 'c7a8', opacity: 0.42 },
    ],
  };

  panel.result('d5c7', { san: 'Nc7+', text: 'Forks king and rook.', source: 'engine' });
  const root = findPanel(dom.doc);
  const topBeforeTactic = parseFloat(root.style.top);

  panel.setTacticSequence(seq);
  const topWithTactic = parseFloat(root.style.top);
  assert.equal(topBeforeTactic - topWithTactic, 40, 'place() accounts for TACTIC_EST_HEIGHT (40px)');

  const tacticEl = root.querySelector('[data-chessmate-tactic]');
  const tacticBadge = root.querySelector('[data-chessmate-tactic-badge]');
  const tacticLine = root.querySelector('[data-chessmate-tactic-line]');
  assert.equal(tacticEl.style.display, 'flex');
  assert.equal(tacticEl.getAttribute('data-chessmate-tactic'), '+5');
  assert.equal(tacticEl.getAttribute('role'), 'status');
  assert.equal(tacticEl.getAttribute('aria-label'), 'Tactic +5');
  assert.equal(tacticEl.style.borderLeft, '3px solid #f59e0b');
  assert.equal(tacticBadge.textContent, 'TACTIC +5');
  assert.equal(tacticBadge.style.pointerEvents, 'auto');
  assert.equal(tacticBadge.getAttribute('title'), 'Tactic +5');
  assert.equal(tacticLine.textContent, ' 1. Nc7+ Ke7 2. Nxa8');
  assert.equal(tacticLine.style.pointerEvents, 'auto');
  assert.equal(tacticLine.getAttribute('title'), '1. Nc7+ Ke7 2. Nxa8');
  assert.equal(panel.getTacticSequence().gain, 5);

  // Live EN <-> KO translation updates badge, aria-label, and tooltips cleanly
  panel.setLang('ko');
  assert.equal(tacticBadge.textContent, '전술 +5');
  assert.equal(tacticBadge.getAttribute('title'), '전술 +5');
  assert.equal(tacticEl.getAttribute('aria-label'), '전술 +5');
  panel.setLang('en');
  assert.equal(tacticBadge.textContent, 'TACTIC +5');
  assert.equal(tacticBadge.getAttribute('title'), 'Tactic +5');

  // Hint Ladder suppression: piece and principle hide TACTIC +X, full restores it
  panel.setHintLevel('piece');
  assert.equal(tacticEl.style.display, 'none');
  assert.equal(tacticBadge.getAttribute('title'), null);
  assert.equal(parseFloat(root.style.top), topBeforeTactic);
  panel.setHintLevel('principle');
  assert.equal(tacticEl.style.display, 'none');
  panel.setHintLevel('full');
  assert.equal(tacticEl.style.display, 'flex');
  assert.equal(tacticBadge.getAttribute('title'), 'Tactic +5');
  assert.equal(parseFloat(root.style.top), topWithTactic);

  // MATE IN X precedence hides TACTIC +X; clearing mate restores it
  panel.setMateSequence({
    mateIn: 2,
    summary: 'Mate in 2',
    lineText: '1. Re8+ Rxe8 2. Rxe8#',
    steps: [{ ply: 1, side: 'user', from: 'e2', to: 'e8', san: 'Re8+', uci: 'e2e8', opacity: 1 }],
  });
  assert.equal(root.querySelector('[data-chessmate-mate]').style.display, 'flex');
  assert.equal(tacticEl.style.display, 'none');
  panel.setMateSequence(null);
  assert.equal(tacticEl.style.display, 'flex');

  // Preserved across AI result upgrade; hidden when collapsed; MO-idempotent on repeat calls
  panel.result('d5c7', { san: 'Nc7+', text: 'Forks king and rook cleanly.', source: 'llm' });
  assert.equal(tacticEl.style.display, 'flex');

  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 30; i++) {
    panel.setTacticSequence(seq);
    panel.setLang('en');
  }
  assert.equal(spy.queue.length, 0, 'repeated setTacticSequence/setLang calls queue 0 DOM mutations');

  panel.setCollapsed(true);
  assert.equal(tacticEl.style.display, 'none');
  assert.equal(tacticBadge.getAttribute('title'), null);
  panel.setCollapsed(false);
  assert.equal(tacticEl.style.display, 'flex');

  // thinking(), clear(), and setCoachingMode() clear tactic sequence
  panel.thinking('d5c7', 'Nc7+');
  assert.equal(panel.getTacticSequence(), null);
  assert.equal(tacticEl.style.display, 'none');

  panel.setTacticSequence(seq);
  assert.equal(tacticEl.style.display, 'flex');
  panel.clear();
  assert.equal(panel.getTacticSequence(), null);
  assert.equal(tacticEl.style.display, 'none');
  assert.equal(tacticBadge.getAttribute('title'), null);
  assert.equal(tacticLine.getAttribute('title'), null);

  panel.setTacticSequence(seq);
  assert.equal(tacticEl.style.display, 'flex');
  panel.setCoachingMode('disabled');
  assert.equal(panel.getTacticSequence(), null);
  assert.equal(tacticEl.style.display, 'none');

  assert.equal(dom.runaway, false);
  panel.destroy();
});

test('panel: setVisionBranches/getVisionBranches SUPERHUMAN VISION / 슈퍼휴먼 비전 chips, hover spotlight, #80 tooltips, VISION_EST_HEIGHT, MO idempotency, and coaching-mode gating (issue #84)', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 760;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  dom.body.appendChild(board);

  let mode = 'mastermind';
  const hovered = [];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [
      { id: 'mastermind', label: 'Mastermind' },
      { id: 'full', label: 'Full overlay' },
      { id: 'point', label: 'Point coaching' },
      { id: 'disabled', label: 'Disabled' },
    ],
    getCoachingMode: () => mode,
    onVisionBranchHover: (b) => hovered.push(b),
  });

  const branches = [
    {
      branch: 1,
      tier: 1,
      oppColor: 'b',
      oppSan: 'Nc6',
      evalLabel: '+0.8',
      outcomeTier: 'steady',
      chipLabel: '1. …Nc6 (+0.8)',
      lineText: '1... Nc6 2. Bb5 a6',
      chipBg: 'rgba(6,182,212,0.16)',
      chipBorder: 'rgba(56,189,248,0.55)',
      chipText: '#bae6fd',
      steps: [{ ply: 1, side: 'opp', from: 'b8', to: 'c6', san: 'Nc6', uci: 'b8c6' }],
    },
    {
      branch: 2,
      tier: 2,
      oppColor: 'b',
      oppSan: 'd5',
      evalLabel: '+1.9',
      outcomeTier: 'winning',
      chipLabel: '2. …d5 (+1.9)',
      lineText: '1... d5 2. exd5 Qxd5',
      chipBg: 'rgba(16,185,129,0.16)',
      chipBorder: 'rgba(251,191,36,0.60)',
      chipText: '#fde68a',
      steps: [{ ply: 1, side: 'opp', from: 'd7', to: 'd5', san: 'd5', uci: 'd7d5' }],
    },
    {
      branch: 3,
      tier: 3,
      oppColor: 'b',
      oppSan: 'Bc5',
      evalLabel: '+0.4',
      outcomeTier: 'steady',
      chipLabel: '3. …Bc5 (+0.4)',
      lineText: '1... Bc5 2. c3 Nf6',
      chipBg: 'rgba(6,182,212,0.16)',
      chipBorder: 'rgba(56,189,248,0.55)',
      chipText: '#bae6fd',
      steps: [{ ply: 1, side: 'opp', from: 'f8', to: 'c5', san: 'Bc5', uci: 'f8c5' }],
    },
  ];

  panel.setBarVisible(true, 'Waiting for opponent…');
  const root = findPanel(dom.doc);
  const topIdle = parseFloat(root.style.top);

  panel.setVisionBranches(branches);
  const topWithVision = parseFloat(root.style.top);
  assert.equal(topIdle - topWithVision, VISION_EST_HEIGHT, 'place() accounts for VISION_EST_HEIGHT (58px)');
  assert.equal(panel.getVisionBranches().length, 3);

  const visionEl = root.querySelector('[data-chessmate-vision-panel]');
  const badgeEl = root.querySelector('[data-chessmate-vision-badge]');
  const chip1 = root.querySelector('[data-chessmate-vision-chip="1"]');
  const chip2 = root.querySelector('[data-chessmate-vision-chip="2"]');
  const chip3 = root.querySelector('[data-chessmate-vision-chip="3"]');
  assert.equal(visionEl.style.display, 'flex');
  assert.equal(badgeEl.textContent, 'SUPERHUMAN VISION');
  assert.equal(badgeEl.getAttribute('title'), 'Superhuman Vision future paths');
  assert.equal(chip1.textContent, '1. …Nc6 (+0.8)');
  assert.equal(chip2.textContent, '2. …d5 (+1.9)');
  assert.equal(chip3.textContent, '3. …Bc5 (+0.4)');
  assert.equal(chip2.getAttribute('data-chessmate-vision-outcome'), 'winning');
  assert.match(chip2.getAttribute('title'), /Winning edge/);
  assert.match(chip2.getAttribute('title'), /1\.\.\. d5 2\. exd5 Qxd5/);

  // Hovering chip 2 spotlights branch 2 and dims siblings; leaving restores all 3
  chip2.dispatchEvent({ type: 'mouseenter' });
  assert.deepEqual(hovered, [2]);
  assert.equal(chip2.getAttribute('data-chessmate-vision-active'), 'true');
  assert.equal(chip1.style.opacity, '0.52');
  assert.equal(chip2.style.opacity, '1');
  chip2.dispatchEvent({ type: 'mouseleave' });
  assert.deepEqual(hovered, [2, null]);
  assert.equal(chip2.getAttribute('data-chessmate-vision-active'), null);
  assert.equal(chip1.style.opacity, '1');

  // Live EN <-> KO localization updates badge and outcome tooltips without losing branches
  panel.setLang('ko');
  assert.equal(badgeEl.textContent, '슈퍼휴먼 비전');
  assert.equal(badgeEl.getAttribute('title'), '슈퍼휴먼 비전 예상 변화 수순');
  assert.match(chip2.getAttribute('title'), /우세 국면/);
  panel.setLang('en');
  assert.equal(badgeEl.textContent, 'SUPERHUMAN VISION');

  // MO idempotency: repeated setVisionBranches / setLang calls queue 0 mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 30; i++) {
    panel.setVisionBranches(branches);
    panel.setLang('en');
  }
  assert.equal(spy.queue.length, 0, 'repeated setVisionBranches/setLang calls queue 0 DOM mutations');

  // Collapsed panel hides vision & clears tooltips; expanding restores
  panel.setCollapsed(true);
  assert.equal(visionEl.style.display, 'none');
  assert.equal(badgeEl.getAttribute('title'), null);
  assert.equal(chip1.getAttribute('title'), null);
  panel.setCollapsed(false);
  assert.equal(visionEl.style.display, 'flex');
  assert.ok(chip1.getAttribute('title'));

  // panel.clear() preserves visionBranches (turn.js calls clear() on transition to opponent turn!)
  panel.clear();
  assert.equal(panel.getVisionBranches().length, 3);
  assert.equal(visionEl.style.display, 'flex');

  // Switching coachingMode away from mastermind clears vision completely
  mode = 'full';
  panel.setCoachingMode('full');
  assert.equal(panel.getVisionBranches().length, 0);
  assert.equal(visionEl.style.display, 'none');
  assert.equal(badgeEl.getAttribute('title'), null);
  assert.equal(chip1.getAttribute('title'), null);

  // Calling setVisionBranches while in 'full' ignores and stays hidden
  panel.setVisionBranches(branches);
  assert.equal(panel.getVisionBranches().length, 0);
  assert.equal(visionEl.style.display, 'none');

  assert.equal(dom.runaway, false);
  panel.destroy();
});

test('panel: ENEMY PLAN phase switches badge/ARIA, respects Hint Ladder & Mate/Tactic precedence, and survives result/clear without eval bar (issue #92)', () => {
  const dom = createDom();
  const clock = createClock();
  const board = dom.makeBoard();
  dom.body.appendChild(board);

  let hintLvl = 'full';
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [
      { id: 'full', label: 'Full overlay' },
      { id: 'mastermind', label: 'Mastermind (Full + Vision)' },
    ],
    getCoachingMode: () => 'mastermind',
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    hintLevels: [
      { id: 'piece', label: 'Piece' },
      { id: 'principle', label: 'Idea' },
      { id: 'full', label: 'Arrow' },
    ],
    getHintLevel: () => hintLvl,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  const planBranches = [
    {
      branch: 1, tier: 1, phase: 'plan', outcomeTier: 'steady',
      chipLabel: '1. …Nf6 (+0.8)', lineText: '1... Nf6',
      chipBg: 'rgba(6,182,212,0.16)', chipBorder: 'rgba(56,189,248,0.55)', chipText: '#bae6fd',
      steps: [{ ply: 1, side: 'opp', from: 'g8', to: 'f6', san: 'Nf6', uci: 'g8f6' }],
    },
    {
      branch: 2, tier: 2, phase: 'plan', outcomeTier: 'winning',
      chipLabel: '2. …d5 (+1.7)', lineText: '1... d5',
      chipBg: 'rgba(16,185,129,0.16)', chipBorder: 'rgba(52,211,153,0.55)', chipText: '#a7f3d0',
      steps: [{ ply: 1, side: 'opp', from: 'd7', to: 'd5', san: 'd5', uci: 'd7d5' }],
    },
  ];

  // Eval bar hidden: ENEMY PLAN must still keep root visible across panel.result and panel.clear
  panel.setBarVisible(false, '');
  panel.setVisionBranches(planBranches, { phase: 'plan' });
  const root = findPanel(dom.doc);
  const visionEl = root.querySelector('[data-chessmate-vision-panel]');
  const badgeEl = root.querySelector('[data-chessmate-vision-badge]');
  assert.equal(panel.getVisionPhase(), 'plan');
  assert.equal(root.style.display, 'flex');
  assert.equal(visionEl.style.display, 'flex');
  assert.equal(visionEl.getAttribute('data-chessmate-vision-phase'), 'plan');
  assert.equal(badgeEl.textContent, 'ENEMY PLAN');
  assert.equal(visionEl.getAttribute('aria-label'), "Enemy's presumed next moves");
  assert.equal(badgeEl.getAttribute('title'), "Enemy's presumed next moves");

  panel.result('g1f3', { best: 'g1f3', evalCp: 45, pv: ['g1f3', 'g8f6'] }, 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', { mode: 'orthodox', lang: 'en' });
  assert.equal(visionEl.style.display, 'flex', 'panel.result preserves active ENEMY PLAN');
  assert.equal(root.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …Nf6 (+0.8)');

  panel.clear();
  assert.equal(root.style.display, 'flex', 'panel.clear preserves active ENEMY PLAN root visibility');
  assert.equal(visionEl.style.display, 'flex', 'panel.clear preserves active ENEMY PLAN chips');

  // KO localization switches badge & aria cleanly
  panel.setLang('ko');
  assert.equal(badgeEl.textContent, '상대 예상 응수');
  assert.equal(visionEl.getAttribute('aria-label'), '최선수 이후 상대 예상 응수');
  panel.setLang('en');

  // Hint Ladder spoiler safety: piece/principle hide ENEMY PLAN, full restores it
  hintLvl = 'piece';
  panel.setHintLevel('piece');
  assert.equal(visionEl.style.display, 'none', 'piece hint hides ENEMY PLAN');
  hintLvl = 'principle';
  panel.setHintLevel('principle');
  assert.equal(visionEl.style.display, 'none', 'principle hint hides ENEMY PLAN');
  hintLvl = 'full';
  panel.setHintLevel('full');
  assert.equal(visionEl.style.display, 'flex', 'full hint restores ENEMY PLAN');

  // Mate and Tactic sequences take precedence over ENEMY PLAN and hide it cleanly
  panel.setMateSequence({ mateIn: 2, summary: 'Forced mate in 2', lineText: '1. Qxf7+ Kh8 2. Qxg7#', steps: [] });
  assert.equal(visionEl.style.display, 'none', 'MATE IN X hides ENEMY PLAN');
  panel.setMateSequence(null);
  assert.equal(visionEl.style.display, 'flex', 'clearing mate restores ENEMY PLAN');

  panel.setTacticSequence({
    gain: 3,
    summary: 'Wins a Knight (+3)',
    lineText: '1. Nxe5 Nxe5 2. Qh5+',
    steps: [
      { ply: 1, side: 'user', from: 'f3', to: 'e5', san: 'Nxe5' },
      { ply: 2, side: 'opp', from: 'c6', to: 'e5', san: 'Nxe5' },
      { ply: 3, side: 'user', from: 'd1', to: 'h5', san: 'Qh5+' },
    ],
  });
  assert.equal(visionEl.style.display, 'none', 'TACTIC +X hides ENEMY PLAN');
  panel.setTacticSequence(null);
  assert.equal(visionEl.style.display, 'flex', 'clearing tactic restores ENEMY PLAN');

  // Switching back to opponent 'vision' phase restores SUPERHUMAN VISION badge
  panel.setVisionBranches(planBranches, { phase: 'vision' });
  assert.equal(panel.getVisionPhase(), 'vision');
  assert.equal(visionEl.getAttribute('data-chessmate-vision-phase'), 'vision');
  assert.equal(badgeEl.textContent, 'SUPERHUMAN VISION');

  // MO idempotency for ENEMY PLAN
  panel.setVisionBranches(planBranches, { phase: 'plan' });
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 20; i++) {
    panel.setVisionBranches(planBranches, { phase: 'plan' });
    panel.setLang('en');
  }
  assert.equal(spy.queue.length, 0, 'repeated plan setVisionBranches queues 0 mutations');

  assert.equal(dom.runaway, false);
  panel.destroy();
});

test('panel (issue #98): +1 sacrifice tactic badge/EN-KO and 2-ply paired Vision chips (with fallback synthesis & 1-ply terminal fallback)', () => {
  const dom = createDom();
  const board = dom.makeBoard();
  dom.body.appendChild(board);

  const hovered = [];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [{ id: 'mastermind', label: 'Mastermind' }],
    getCoachingMode: () => 'mastermind',
    hintLevels: [{ id: 'full', label: 'Arrow' }],
    getHintLevel: () => 'full',
    onVisionBranchHover: (b) => hovered.push(b),
  });

  // 1. +1 sacrifice tactic sequence preserves isSacrifice and displays TACTIC +1 / 전술 +1
  panel.result('b2g7', { san: 'Bxg7', text: 'Sacrifices bishop to win knight.', source: 'engine' });
  panel.setTacticSequence({
    gain: 1,
    isSacrifice: true,
    summary: 'Tactic +1',
    lineText: '1. Bxg7 Kxg7 2. Qxc6',
    steps: [
      { ply: 1, side: 'user', from: 'b2', to: 'g7', san: 'Bxg7', uci: 'b2g7', opacity: 1 },
      { ply: 2, side: 'opp', from: 'g8', to: 'g7', san: 'Kxg7', uci: 'g8g7', opacity: 0.55 },
      { ply: 3, side: 'user', from: 'c2', to: 'c6', san: 'Qxc6', uci: 'c2c6', opacity: 0.42 },
    ],
  });
  const root = findPanel(dom.doc);
  assert.equal(root.querySelector('[data-chessmate-tactic]')?.getAttribute('data-chessmate-tactic'), '+1');
  assert.equal(root.querySelector('[data-chessmate-tactic-badge]')?.textContent, 'TACTIC +1');
  assert.equal(panel.getTacticSequence()?.isSacrifice, true);
  panel.setLang('ko');
  assert.equal(root.querySelector('[data-chessmate-tactic-badge]')?.textContent, '전술 +1');
  panel.setLang('en');
  panel.setTacticSequence(null);

  // 2. 2-ply paired Vision chips (synthesized fallbackChip without explicit chipLabel + explicit chipLabel + 1-ply terminal fallback)
  panel.setVisionBranches([
    {
      branch: 1,
      tier: 1,
      oppColor: 'b',
      oppSan: 'Nc6',
      evalLabel: '+0.8',
      outcomeTier: 'steady',
      lineText: '1... Nc6 2. Bb5',
      steps: [
        { ply: 1, side: 'opp', from: 'b8', to: 'c6', san: 'Nc6', uci: 'b8c6' },
        { ply: 2, side: 'user', from: 'f1', to: 'b5', san: 'Bb5', uci: 'f1b5' },
      ],
    },
    {
      branch: 2,
      tier: 2,
      oppColor: 'w',
      oppSan: 'e4',
      userReplySan: 'c5',
      evalLabel: '+0.3',
      outcomeTier: 'steady',
      lineText: '1. e4 c5',
      steps: [
        { ply: 1, side: 'opp', from: 'e2', to: 'e4', san: 'e4', uci: 'e2e4' },
        { ply: 2, side: 'user', from: 'c7', to: 'c5', san: 'c5', uci: 'c7c5' },
      ],
    },
    {
      branch: 3,
      tier: 3,
      oppColor: 'b',
      oppSan: 'Qh4#',
      evalLabel: '-M1',
      outcomeTier: 'counterplay',
      lineText: '2... Qh4#',
      steps: [
        { ply: 1, side: 'opp', from: 'd8', to: 'h4', san: 'Qh4#', uci: 'd8h4' },
      ],
    },
  ], { phase: 'vision' });

  const chip1 = root.querySelector('[data-chessmate-vision-chip="1"]');
  const chip2 = root.querySelector('[data-chessmate-vision-chip="2"]');
  const chip3 = root.querySelector('[data-chessmate-vision-chip="3"]');
  assert.equal(chip1?.textContent, '1. …Nc6 → Bb5 (+0.8)');
  assert.equal(chip2?.textContent, '2. e4 → c5 (+0.3)');
  assert.equal(chip3?.textContent, '3. …Qh4# (-M1)');
  assert.equal(chip1?.style.textOverflow, 'ellipsis');
  assert.equal(panel.getVisionBranches()[0].userReplySan, 'Bb5');
  assert.equal(panel.getVisionBranches()[0].userReply?.san, 'Bb5');
  assert.equal(panel.getVisionBranches()[2].userReply, null);

  chip1.dispatchEvent({ type: 'mouseenter' });
  assert.deepEqual(hovered, [1]);
  chip1.dispatchEvent({ type: 'mouseleave' });
  assert.deepEqual(hovered, [1, null]);

  // MO idempotency with paired 2-ply chips
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 15; i++) {
    panel.setVisionBranches(panel.getVisionBranches(), { phase: 'vision' });
  }
  assert.equal(spy.queue.length, 0);
  assert.equal(dom.runaway, false);
  panel.destroy();
});


