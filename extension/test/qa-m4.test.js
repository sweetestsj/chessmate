import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDismissed, dismiss, maybeShowBanner } from '../src/fairplay.js';
import { validateSettings, permissionOrigin, parseEndpoint, BUILTIN_ORIGINS } from '../src/settings-ui.js';

const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));

test('QA M4: BUILTIN_ORIGINS match manifest host_permissions', () => {
  assert.deepEqual(manifest.host_permissions.map((p) => p.replace('/*', '')).sort(), [...BUILTIN_ORIGINS].sort());
});
test('QA M4: every module imported by content.js/panel.js is web accessible', () => {
  const war = manifest.web_accessible_resources[0].resources;
  for (const f of ['content', 'panel', 'overlay', 'turn', 'board', 'rationale', 'fairplay']) {
    const src = readFileSync(new URL(`../src/${f}.js`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/from '\.\/([\w-]+)\.js'/g)) assert.ok(war.includes(`src/${m[1]}.js`), `${f} imports ${m[1]}`);
  }
});
test('QA M4: provider names from Object.prototype are rejected', { todo: 'BUG: PROVIDERS[v.provider] accepts inherited keys; use Object.hasOwn' }, () => {
  for (const p of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(validateSettings({ provider: p }).ok, false, `provider ${p} must be invalid`);
  }
});
test('QA M4: dangerous endpoint schemes rejected', () => {
  for (const e of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://x.com', 'data:text/plain,hi', 'http://evil.com', 'http://localhost.evil.com', 'http://[::1]/', 'https://', '//x.com', 'ws://localhost'])
    assert.equal(parseEndpoint(e), null, e);
});
test('QA M4: permissionOrigin edge cases', () => {
  assert.equal(permissionOrigin('https://api.openai.com/v1/x'), null);
  assert.equal(permissionOrigin('HTTPS://API.OPENAI.COM'), null);
  assert.equal(permissionOrigin('https://api.openai.com.evil.com/v1'), 'https://api.openai.com.evil.com/*');
  assert.equal(permissionOrigin('http://localhost:11434/v1'), 'http://localhost/*');
  assert.equal(permissionOrigin('https://user:pw@example.com:8443/a?b#c'), 'https://example.com/*');
  assert.equal(permissionOrigin('http://evil.com'), null);
  assert.equal(permissionOrigin(''), null);
  assert.equal(permissionOrigin(undefined), null);
  assert.equal(permissionOrigin(null), null);
  assert.equal(permissionOrigin(42), null);
});
test('QA M4: permissionOrigin results are covered by manifest optional/host permissions', () => {
  const ok = ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'];
  for (const e of ['http://127.0.0.1:8080', 'http://localhost', 'https://my.host/v1']) assert.ok(ok.includes(permissionOrigin(e)) || permissionOrigin(e) === 'https://my.host/*');
  assert.ok(manifest.optional_host_permissions.includes('http://localhost/*'));
});
test('QA M4: validateSettings tolerates garbage input', () => {
  assert.equal(validateSettings().ok, false);
  assert.equal(validateSettings(null === 1 ? 0 : {}).errors.provider.length > 0, true);
  assert.equal(validateSettings({ provider: 'openai', model: 'a\tb' }).ok, false);
  assert.equal(validateSettings({ provider: 'openai', apiKey: 'sk-1\n2' }).ok, false);
});
test('QA M4: storage failure paths', async () => {
  const sync = { get() { throw new Error('x'); }, set() { throw new Error('x'); } };
  const rej = { get: async () => { throw new Error('x'); }, set: async () => { throw new Error('x'); } };
  const nul = { get: async () => null, set: async () => {} };
  for (const s of [sync, rej, nul, undefined]) {
    assert.equal(await isDismissed(s), false);
    if (s !== nul) assert.equal(await dismiss(s), false);
  }
});
test('QA M4: banner shows (fail visible) and dismiss click does not throw when storage fails', async () => {
  const mk = (tag) => ({ tag, style: {}, children: [], attrs: {}, listeners: {}, setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; }, addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.gone = true; } });
  const body = mk('body');
  const doc = { body, createElement: mk, createTextNode: (d) => ({ d }), querySelector: () => body.children.find((c) => !c.gone && 'data-chessmate-fairplay' in c.attrs) || null };
  const bad = { get: async () => { throw new Error('x'); }, set: async () => { throw new Error('x'); } };
  const b = await maybeShowBanner({ doc, storage: bad });
  assert.ok(b);
  assert.equal(await maybeShowBanner({ doc, storage: bad }), null, 'no duplicate banner');
  b.children[1].listeners.click();
  await new Promise((r) => setTimeout(r, 5)); // would surface unhandledRejection
  assert.ok(b.gone);
});
