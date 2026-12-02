import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, sanitize, fallbackText, createRationaleService, getSettings, saveSettings, buildRequest, MAX_WORDS, MAX_CHARS } from '../src/rationale.js';

const KEY = 'sk-SECRET-123';
const pos = { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', best: { from: 'e2', to: 'e4', promotion: null }, pv: ['e2e4', 'e7e5'], evalCp: 35 };
const ok = (content) => async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
const svc = (fetchImpl, extra = {}) => createRationaleService({ getSettings: async () => ({ provider: 'openai', apiKey: KEY, ...extra }), fetchImpl });

test('prompt contains fen/best/pv/eval, anti-filler rules, few-shot examples, and forbids other moves', () => {
  const { system, user } = buildPrompt(pos);
  assert.match(user, /rnbqkbnr/); assert.match(user, /e2e4/); assert.match(user, /e7e5/); assert.match(user, /\+0\.35/);
  assert.match(system, /Do NOT mention/); assert.match(system, /ONE crisp, scannable sentence/); assert.match(system, /<= 25 words/);
  assert.match(system, /This move\.\.\./); assert.match(system, /prepare for action/);
  assert.match(system, /Bring your knights and bishops off their starting squares early/);
});
test('sanitizer strips markdown/html/newlines and caps', () => {
  assert.equal(sanitize('**Great** <b>move</b>!\n\n- It controls the center.'), 'Great move! It controls the center.');
  assert.equal(sanitize('One. Two. Three. Four.'), 'One. Two.');
  const capped = sanitize('word '.repeat(200));
  assert.ok(capped.length <= MAX_CHARS);
  assert.ok(capped.trim().split(/\s+/).length <= MAX_WORDS);
  assert.equal(sanitize('  \n <i></i> '), '');
  assert.equal(sanitize(null), '');
});
test('fallback text', () => {
  assert.match(fallbackText(pos), /central space/i);
  assert.doesNotMatch(fallbackText(pos), /^Centre control:/);
  assert.match(fallbackText({ best: 'a1a2', mate: 2 }), /checkmate in 2/);
  assert.match(fallbackText({ best: 'a1a2', evalCp: -500 }), /under pressure/);
});
test('llm success', async () => {
  const r = await svc(ok('**It** controls the centre.')).explain(pos);
  assert.deepEqual(r, { text: 'It controls the centre.', source: 'llm' });
});
test('no key -> fallback, no fetch', async () => {
  let called = false;
  const r = await createRationaleService({ getSettings: async () => ({ apiKey: '' }), fetchImpl: async () => { called = true; } }).explain(pos);
  assert.equal(r.source, 'fallback'); assert.equal(called, false);
});
test('http error, throw, empty, timeout -> fallback', async () => {
  const bad = [async () => ({ ok: false, status: 500, json: async () => ({}) }), async () => { throw new Error('boom ' + KEY); }, ok('   ')];
  for (const f of bad) assert.equal((await svc(f).explain(pos)).source, 'fallback');
  const hang = (_u, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('abort'))));
  assert.equal((await svc(hang, { timeoutMs: 20 }).explain(pos)).source, 'fallback');
});
test('key never leaks into output or console', async () => {
  const logs = []; const orig = { l: console.log, e: console.error, w: console.warn };
  console.log = console.error = console.warn = (...a) => logs.push(a.join(' '));
  try {
    const r = await svc(async () => { throw new Error('fail ' + KEY); }).explain(pos);
    assert.ok(!JSON.stringify(r).includes(KEY));
  } finally { console.log = orig.l; console.error = orig.e; console.warn = orig.w; }
  assert.ok(!logs.join('').includes(KEY));
});
test('provider requests: key in headers only', () => {
  for (const provider of ['openai', 'anthropic', 'gemini']) {
    const r = buildRequest({ provider, apiKey: KEY }, buildPrompt(pos));
    assert.ok(!r.endpoint.includes(KEY)); assert.ok(!r.init.body.includes(KEY));
    assert.ok(Object.values(r.init.headers).some((v) => v.includes(KEY)));
  }
});
test('anthropic/gemini response parsing', async () => {
  const a = await svc(async () => ({ ok: true, json: async () => ({ content: [{ text: 'Anth ok.' }] }) }), { provider: 'anthropic' }).explain(pos);
  const g = await svc(async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Gem ok.' }] } }] }) }), { provider: 'gemini' }).explain(pos);
  assert.equal(a.text, 'Anth ok.'); assert.equal(g.text, 'Gem ok.');
});
test('settings with injectable storage', async () => {
  const mem = {}; const storage = { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) };
  assert.equal((await getSettings(storage)).apiKey, '');
  await saveSettings({ provider: 'gemini', apiKey: 'x', bogus: 1 }, storage);
  const s = await getSettings(storage);
  assert.equal(s.provider, 'gemini'); assert.equal(s.apiKey, 'x'); assert.equal(s.bogus, undefined);
});
