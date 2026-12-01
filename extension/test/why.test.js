import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, sanitize, fallbackText, createRationaleService, buildRequest, extractText, MAX_WORDS } from '../src/rationale.js';
import { moveFacts, sanOf } from '../src/san.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const KEY = 'AIzaSECRETKEY1234567890';
const gem = (res) => createRationaleService({ getSettings: async () => ({ provider: 'gemini', apiKey: KEY }), fetchImpl: async () => res });
const resp = (status, json) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
const pos = { fen: START, best: 'g1f3', pv: ['g1f3', 'g8f6', 'd2d4'], evalCp: 20 };

test('san: basics, capture, check, mate, castle, promotion, disambiguation, en passant', () => {
  assert.equal(sanOf(START, 'g1f3'), 'Nf3');
  assert.equal(sanOf(START, 'e2e4'), 'e4');
  assert.equal(sanOf('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 0 1', 'f3f7'), 'Qxf7#');
  assert.equal(sanOf('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1g1'), 'O-O');
  assert.equal(sanOf('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1c1'), 'O-O-O');
  assert.equal(sanOf('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7a8q'), 'a8=Q+');
  assert.equal(sanOf('4k3/8/8/8/8/8/4K3/R6R w - - 0 1', 'a1d1'), 'Rad1');
  assert.equal(sanOf('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6'), 'exd6');
  assert.equal(sanOf('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2', 'b8c6'), 'Nc6');
});
test('san: invalid input returns null, never throws', () => {
  for (const [f, b] of [[null, 'e2e4'], [START, null], [START, 'zz'], [START, 'e7e5'], [START, 'a1a2'], ['garbage', 'e2e4'], [START, { from: 'e2' }], [START, 123]]) {
    assert.doesNotThrow(() => moveFacts(f, b)); assert.equal(moveFacts(f, b), null);
  }
});
test('prompt: SAN + facts, teaching ask, word cap, no other moves, PV not as long list', () => {
  const { system, user } = buildPrompt(pos);
  assert.match(user, /Recommended move: Nf3/); assert.match(user, /Piece moved: knight/); assert.match(user, /Develops/);
  assert.match(system, /ONE or TWO sentences/); assert.match(system, /under 50 words/); assert.match(system, /principle/);
  assert.match(system, /Do NOT mention, list or recommend any other move/);
  assert.doesNotMatch(user, /g1f3 g8f6/); // no raw main line starting with the move itself
  const cap = buildPrompt({ fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 0 1', best: 'f3f7', evalCp: 9999, mate: 1 });
  assert.match(cap.user, /Captures a pawn/); assert.match(cap.user, /Delivers checkmate/);
});
test('prompt: robust with missing fen / bad best', () => {
  assert.doesNotThrow(() => buildPrompt()); assert.doesNotThrow(() => buildPrompt({ best: 'e2e4' }));
});

test('sanitize: HARD cap (never more than 49 words) across adversarial outputs', () => {
  const long = 'Controlling the centre helps your pieces. '.repeat(40);
  const cases = [
    long, 'word '.repeat(500), 'a'.repeat(5000), ('这是一个很长的句子' ).repeat(300), '这是中文。'.repeat(100), 'Ünï çödé wörds '.repeat(100),
    '# Heading\n\n**Bold** point one.\n\n- bullet a\n- bullet b\n\nParagraph three is here and goes on.', '1. First\n2. Second\n3. Third',
    '```js\nconsole.log(1)\n```\n' + 'x '.repeat(100), 'It is ' + 'very '.repeat(60) + 'good.', 'Sentence one is short. ' + 'long '.repeat(80) + 'end.',
    '<script>alert(1)</script>' + 'hi '.repeat(100), '😀 '.repeat(200), 'a\n'.repeat(300), 'one. '.repeat(100),
  ];
  for (const c of cases) {
    const s = sanitize(c);
    assert.ok(words(s) <= MAX_WORDS, `words ${words(s)} for ${c.slice(0, 20)}`);
    assert.ok(s.length <= 280);
    assert.doesNotMatch(s, /[<>*#`]|\n/);
  }
  assert.equal(MAX_WORDS, 49);
});
test('sanitize: prefers whole sentence under cap, truncates at word boundary with ellipsis', () => {
  const s1 = 'Short first sentence here. ' + 'long '.repeat(80) + 'end.';
  assert.ok(sanitize(s1).startsWith('Short first sentence here.'));
  const t = sanitize('word '.repeat(300));
  assert.ok(t.endsWith('…')); assert.ok(!/\s…$/.test(t)); assert.equal(words(t.replace('…', '')), words(t));
  assert.equal(sanitize('Two sentences stay. Both of them.'), 'Two sentences stay. Both of them.');
  assert.equal(sanitize('One. Two. Three.'), 'One. Two.');
});
test('sanitize: empty / nullish / non-string / markup-only -> empty', () => {
  for (const v of ['', '   \n\t', null, undefined, 42, {}, [], '<br>', '***', '```code```']) assert.equal(sanitize(v), '');
});
test('sanitize: non-English short text preserved', () => {
  assert.equal(sanitize('Desarrolla el caballo hacia el centro.'), 'Desarrolla el caballo hacia el centro.');
  assert.equal(sanitize('Развивайте коня к центру.'), 'Развивайте коня к центру.');
});

test('fallback: principle-based, < 50 words, SAN-free of coordinates, never throws', () => {
  const cases = [
    [pos, /Development/],
    [{ fen: START, best: 'e2e4', evalCp: 30 }, /Centre control/],
    [{ fen: 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', best: 'e1g1' }, /King safety/],
    [{ fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', best: 'e4d5' }, /Winning material/],
    [{ fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 0 1', best: 'f3f7' }, /checkmate/],
    [{ fen: '4k3/P7/8/8/8/8/8/4K3 w - - 0 1', best: 'a7a8q' }, /./],
    [{ best: 'a1a2', mate: 3 }, /checkmate in 3/], [{ best: 'a1a2', mate: -2 }, /mated/], [{}, /./], [undefined, /./],
  ];
  for (const [i, re] of cases) {
    const t = fallbackText(i);
    assert.match(t, re); assert.ok(words(t) < 50); assert.doesNotMatch(t, /Stockfish likes/);
  }
});

test('gemini request: model substituted, key in header not URL, thinking off for 2.5-flash, generous tokens (2.5 legacy)', () => {
  const r = buildRequest({ provider: 'gemini', apiKey: KEY, model: 'gemini-2.5-flash' }, { system: 's', user: 'u' });
  assert.match(r.endpoint, /models\/gemini-2\.5-flash:generateContent$/);
  assert.ok(!r.endpoint.includes(KEY)); assert.equal(r.init.headers['x-goog-api-key'], KEY);
  const b = JSON.parse(r.init.body);
  assert.equal(b.generationConfig.thinkingConfig.thinkingBudget, 0); assert.ok(b.generationConfig.maxOutputTokens >= 256);
  const pro = JSON.parse(buildRequest({ provider: 'gemini', apiKey: KEY, model: 'gemini-2.5-pro' }, { system: 's', user: 'u' }).init.body);
  assert.equal(pro.generationConfig.thinkingConfig, undefined);
});
test('gemini 3.x request: thinkingLevel low (never budget/minimal), no temperature, default is gemini-flash-latest', () => {
  const body = (model) => JSON.parse(buildRequest({ provider: 'gemini', apiKey: KEY, model }, { system: 's', user: 'u' }).init.body);
  for (const m of [undefined, 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']) {
    const g = body(m).generationConfig;
    assert.deepEqual(g.thinkingConfig, { thinkingLevel: 'low' }, String(m));
    assert.equal(g.temperature, undefined); assert.ok(g.maxOutputTokens >= 512);
  }
  assert.match(buildRequest({ provider: 'gemini', apiKey: KEY }, { system: 's', user: 'u' }).endpoint, /models\/gemini-flash-latest:generateContent$/);
});
test('gemini parsing: thought parts skipped, multi-part joined', async () => {
  assert.equal(extractText('gemini', { candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text: 'Control the ' }, { text: 'centre.' }] } }] }), 'Control the centre.');
  const r = await gem(resp(200, { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: 'Develop pieces early.' }] } }] })).explain(pos);
  assert.deepEqual(r, { text: 'Develop pieces early.', source: 'llm' });
});
test('gemini failure shapes -> fallback with short, key-free reason', async () => {
  const shapes = [
    [resp(200, { candidates: [{ content: { parts: [{ text: 'only thought', thought: true }] }, finishReason: 'MAX_TOKENS' }] }), /empty response \(MAX_TOKENS\)/],
    [resp(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { role: 'model' } }] }), /empty response/],
    [resp(200, { candidates: [{ content: { parts: [{ text: '' }] } }] }), /empty response/],
    [resp(200, { promptFeedback: { blockReason: 'SAFETY' } }), /empty response \(SAFETY\)/],
    [resp(200, {}), /empty response/],
    [{ ok: true, status: 200, json: async () => { throw new Error('bad json ' + KEY); } }, /bad response/],
    [resp(404, { error: { message: `models/gemini-1.5-flash is not found ${KEY}` } }), /HTTP 404 models\/gemini-1\.5-flash is not found \*\*\* - set Model in options/],
    [resp(400, { error: { message: `API key not valid ${KEY}` } }), /HTTP 400/],
    [resp(403, { error: { message: 'denied' } }), /HTTP 403/], [resp(429, {}), /HTTP 429 rate limited/],
    [resp(500, { error: { message: `Internal ${KEY}` } }), /HTTP 500/], [resp(503, 'not-json'), /HTTP 503/],
  ];
  for (const [res, re] of shapes) {
    const r = await gem(res).explain(pos);
    assert.equal(r.source, 'fallback'); assert.match(r.reason, re); assert.ok(r.text);
    assert.ok(!JSON.stringify(r).includes(KEY), 'key never leaks'); assert.ok(r.reason.length <= (/HTTP 404/.test(r.reason) ? 160 : 80));
    assert.ok(words(r.text) < 50);
  }
});
test('gemini 404: provider message snippet (<=120, key redacted) + hint', async () => {
  const msg = `This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash. ${KEY} We recommend the Interactions API`;
  const r = await gem(resp(404, { error: { message: msg } })).explain(pos);
  assert.match(r.reason, /^HTTP 404 This model models\/gemini-2\.5-flash is no longer available/);
  assert.match(r.reason, / - set Model in options$/);
  assert.ok(!r.reason.includes(KEY)); assert.ok(r.reason.length <= 160);
  assert.match((await gem(resp(404, {})).explain(pos)).reason, /^HTTP 404 model not found - set Model in options$/);
});
test('reasons: no key, timeout, network error, no leak of fetch error text', async () => {
  const svc = (fetchImpl, s = {}) => createRationaleService({ getSettings: async () => ({ provider: 'gemini', apiKey: KEY, timeoutMs: 20, ...s }), fetchImpl });
  assert.equal((await svc(async () => {}, { apiKey: '   ' }).explain(pos)).reason, 'no key');
  assert.equal((await svc(() => new Promise(() => {})).explain(pos)).reason, 'timeout');
  const net = await svc(async () => { throw new TypeError('Failed to fetch ' + KEY); }).explain(pos);
  assert.equal(net.reason, 'network error'); assert.ok(!JSON.stringify(net).includes(KEY));
});
test('llm over-long output is capped end to end', async () => {
  const r = await gem(resp(200, { candidates: [{ content: { parts: [{ text: '**Principle:** ' + 'centre control matters '.repeat(60) }] } }] })).explain(pos);
  assert.equal(r.source, 'llm'); assert.ok(words(r.text) <= 49);
});
