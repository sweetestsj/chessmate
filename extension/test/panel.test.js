import test from 'node:test';
import assert from 'node:assert/strict';
import { panelPosition, moveLabel, createPanel, requestRationale, createPanelFlow, findPanel } from '../src/panel.js';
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
    { left: 716, top: 50, width: 260 });
  const f = panelPosition({ left: 100, right: 1300, top: 50, width: 1200, height: 600 }, 1400, 900);
  assert.equal(f.top, 72); assert.equal(f.left, 1400 - 260 - 16);
  assert.equal(panelPosition(null, 1400, 900).top, 72);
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
  p.result('e2e4', { text: '<img src=x onerror=alert(1)>', source: 'fallback' });
  assert.ok(root.textContent.includes('<img src=x onerror=alert(1)>'));
  assert.ok(root.textContent.includes('add an API key in options'));
  p.result('e2e4', { text: 'Good.', source: 'llm' });
  assert.ok(!root.textContent.includes('API key'));
  p.clear();
  assert.equal(root.style.display, 'none');
  p.destroy();
  assert.ok(root.removed);
});

test('requestRationale: uses background reply, falls back on failure', async () => {
  let sent;
  const ok = await requestRationale({ fen: 'f', best: 'e2e4', junk: 1 }, { sendMessage: async (m) => { sent = m; return { text: 'hi', source: 'llm' }; }, fallback: () => 'FB' });
  assert.deepEqual(ok, { text: 'hi', source: 'llm' });
  assert.equal(sent.type, 'chessmate:explain'); assert.equal(sent.input.junk, undefined);
  for (const sendMessage of [async () => { throw new Error('x'); }, async () => undefined, () => { throw new Error('sync'); }]) {
    assert.deepEqual(await requestRationale({ best: 'e2e4' }, { sendMessage, fallback: () => 'FB' }), { text: 'FB', source: 'fallback' });
  }
});

test('flow discards stale results and clear invalidates', async () => {
  const calls = []; const log = [];
  const panel = { thinking: (b) => log.push(['t', b]), result: (b, r) => log.push(['r', b, r.text]), clear: () => log.push(['c']) };
  const flow = createPanelFlow({ panel, explain: (i) => new Promise((res) => calls.push({ i, res })) });
  const a = flow.show('e2e4', { evalCp: 10 }, 'f1');
  const b = flow.show('d2d4', {}, 'f2');
  calls[0].res({ text: 'old', source: 'llm' }); calls[1].res({ text: 'new', source: 'llm' });
  await Promise.all([a, b]);
  assert.deepEqual(log.filter((l) => l[0] === 'r'), [['r', 'd2d4', 'new']]);
  assert.equal(calls[0].i.fen, 'f1');
  const c = flow.show('g1f3', {}, 'f3'); flow.clear(); calls[2].res({ text: 'late', source: 'llm' }); await c;
  assert.ok(!log.some((l) => l[2] === 'late'));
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
