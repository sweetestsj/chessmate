import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDismissed, dismiss, createBanner, maybeShowBanner, findBanner, FAIRPLAY_KEY, FAIRPLAY_TEXT } from '../src/fairplay.js';
import { validateSettings, permissionOrigin, parseEndpoint } from '../src/settings-ui.js';

const memStorage = (init = {}) => { const d = { ...init }; return { d, get: async (k) => ({ [k]: d[k] }), set: async (o) => Object.assign(d, o) }; };
function fakeDoc() {
  const mk = (tag) => ({ tag, style: {}, children: [], attrs: {}, listeners: {}, removed: false,
    set textContent(v) { this._t = v; }, get textContent() { return this._t; },
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.removed = true; this.parent.children = this.parent.children.filter((c) => c !== this); } });
  const body = mk('body');
  const doc = { body, createElement: mk, createTextNode: (data) => ({ data }),
    querySelector: () => body.children.find((c) => 'data-chessmate-fairplay' in c.attrs) || null };
  const orig = body.appendChild.bind(body);
  body.appendChild = (c) => { c.parent = body; return orig(c); };
  return doc;
}

test('banner shows first time, dismissal persists, not shown again', async () => {
  const st = memStorage(); const doc = fakeDoc();
  const b = await maybeShowBanner({ doc, storage: st });
  assert.ok(b && findBanner(doc));
  assert.match(b.children[0].children[1].data, /fair-play policy/);
  b.children[1].listeners.click();
  assert.equal(findBanner(doc), null);
  await new Promise((r) => setImmediate(r));
  assert.equal(st.d[FAIRPLAY_KEY], true);
  assert.equal(await maybeShowBanner({ doc: fakeDoc(), storage: st }), null);
});
test('banner not duplicated; storage failure fails visible', async () => {
  const doc = fakeDoc(); const bad = { get: async () => { throw new Error('x'); }, set: async () => { throw new Error('x'); } };
  assert.equal(await isDismissed(bad), false);
  assert.equal(await dismiss(bad), false);
  assert.ok(await maybeShowBanner({ doc, storage: bad }));
  assert.equal(await maybeShowBanner({ doc, storage: bad }), null);
  assert.equal(await isDismissed(undefined), false);
  assert.ok(FAIRPLAY_TEXT.includes('Do not use it to cheat'));
});
test('createBanner is warning-only (no disable hook)', () => {
  let n = 0; const doc = fakeDoc(); const b = createBanner({ doc, onDismiss: () => n++ });
  b.children[1].listeners.click(); assert.equal(n, 1);
});

test('validateSettings', () => {
  assert.equal(validateSettings({ provider: 'openai' }).ok, true);
  assert.equal(validateSettings({ provider: 'openai' }).warnings.length, 0);
  assert.equal(validateSettings({ provider: 'openai', useAi: false }).warnings.length, 0);
  assert.equal(validateSettings({ provider: 'openai', useAi: true }).warnings.length, 1);
  assert.equal(validateSettings({ provider: 'openai', useAi: true, apiKey: 'k' }).warnings.length, 0);
  assert.ok(validateSettings({ provider: 'nope' }).errors.provider);
  assert.ok(validateSettings({ provider: 'openai', endpoint: 'http://evil.com/v1' }).errors.endpoint);
  assert.ok(validateSettings({ provider: 'openai', endpoint: 'not a url' }).errors.endpoint);
  assert.equal(validateSettings({ provider: 'openai', endpoint: 'http://localhost:11434/v1/chat' }).ok, true);
  assert.ok(validateSettings({ provider: 'openai', model: 'a b' }).errors.model);
  assert.ok(validateSettings({ provider: 'openai', apiKey: 'a\nb' }).errors.apiKey);
});
test('permissionOrigin', () => {
  assert.equal(permissionOrigin(''), null);
  assert.equal(permissionOrigin('https://api.openai.com/v1/x'), null);
  assert.equal(permissionOrigin('https://openrouter.ai/api/v1/chat'), 'https://openrouter.ai/*');
  assert.equal(permissionOrigin('http://localhost:11434/v1'), 'http://localhost/*');
  assert.equal(permissionOrigin('http://evil.com'), null);
  assert.equal(parseEndpoint('ftp://x'), null);
});

test('manifest: WAR covers the content-script import graph, optional hosts narrow', () => {
  const m = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  const war = new Set(m.web_accessible_resources.flatMap((r) => r.resources));
  assert.ok(![...war].some((r) => r.includes('*')), 'no wildcard WAR');
  const seen = new Set(); const q = ['src/content.js'];
  while (q.length) {
    const f = q.pop(); if (seen.has(f)) continue; seen.add(f);
    const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    for (const x of src.matchAll(/(?:from|import\()\s*'\.\/([\w-]+\.js)'/g)) q.push('src/' + x[1]);
  }
  for (const f of seen) assert.ok(war.has(f), `${f} must be web accessible`);
  for (const f of war) if (f.startsWith('src/')) assert.ok(seen.has(f), `${f} unnecessary in WAR`);
  assert.ok(!war.has('src/background.js') && !war.has('src/options.js'));
  assert.ok(war.has('src/openings.js'), 'src/openings.js must be web accessible');
  assert.ok(war.has('src/threats.js'), 'src/threats.js must be web accessible');
  assert.ok(war.has('src/mate.js'), 'src/mate.js must be web accessible');
  assert.ok(war.has('src/hints.js'), 'src/hints.js must be web accessible');
  assert.ok(war.has('src/recap.js'), 'src/recap.js must be web accessible');
  assert.ok(war.has('src/feedback.js'), 'src/feedback.js must be web accessible');
  assert.ok(war.has('src/i18n.js'), 'src/i18n.js must be web accessible');
  assert.ok(war.has('vendor/stockfish/stockfish-lite-single.js') && war.has('vendor/stockfish/stockfish-lite-single.wasm'));
  assert.deepEqual(m.optional_host_permissions.sort(), ['http://127.0.0.1/*', 'http://localhost/*', 'https://*/*']);
  assert.equal(m.permissions.length, 1);
});

test('options.html & options.js expose useAi opt-in toggle, threatAlerts toggle, feedbackMode toggle, lang selector, and gemini-flash-lite-latest hint', () => {
  const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
  assert.match(html, /id="useAi"/);
  assert.match(html, /id="threatAlerts"/);
  assert.match(html, /id="feedbackMode"/);
  assert.match(html, /id="lang"/);
  assert.match(html, /Opponent threat alerts/);
  assert.match(html, /Feedback Mode/);
  assert.match(html, /gemini-flash-lite-latest/);
  const js = readFileSync(new URL('../src/options.js', import.meta.url), 'utf8');
  assert.match(js, /useAi/);
  assert.match(js, /threatAlerts/);
  assert.match(js, /feedbackMode/);
  assert.match(js, /lang/);
});
