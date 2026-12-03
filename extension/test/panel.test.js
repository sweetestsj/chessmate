import test from 'node:test';
import assert from 'node:assert/strict';
import { panelPosition, moveLabel, reasonLine, createPanel, requestRationale, createPanelFlow, findPanel } from '../src/panel.js';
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
  assert.equal(root.children[2].style.display, 'none');
  toggle.listeners.click({});
  assert.equal(root.children[2].style.display, 'block');
});

test('requestRationale passes through bounded reason', async () => {
  const r = await requestRationale({ best: 'e2e4' }, { sendMessage: async () => ({ text: 'x', source: 'fallback', reason: 'q'.repeat(500) }), fallback: () => 'FB' });
  assert.equal(r.reason.length, 80);
});
