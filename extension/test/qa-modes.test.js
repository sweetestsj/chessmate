// QA (issue #16): adversarial tests for the Orthodox/Gimmicky mode toggle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { gimmickScore, aggressiveScore, defensiveScore, chaoticScore, dominateScore, selectGimmicky, applyMode, normalizeMode, loadMode, saveMode, createSuggestionController,
  MODES, MODE_KEY, DEFAULT_MODE, GIMMICKY, AGGRESSIVE, DEFENSIVE, CHAOTIC, DOMINATE, MAX_MULTIPV, hasDominationTargets } from '../src/modes.js';
import { legalMoves } from '../src/san.js';
import { IDEAS } from '../src/explainer.js';
import { createEngine } from '../src/engine.js';
import { createTurnController } from '../src/turn.js';
import { createPanel, createPanelFlow, requestRationale } from '../src/panel.js';
import { createRationaleService, fallbackText, buildPrompt, sanitize, MAX_WORDS, MAX_CHARS } from '../src/rationale.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const mv = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || null });
const line = (u, evalCp, i, extra = {}) => ({ best: mv(u), evalCp, mate: null, pv: [u], depth: 12, multipv: i, ...extra });
const res = (lines) => ({ best: lines[0].best, evalCp: lines[0].evalCp, mate: lines[0].mate, pv: lines[0].pv, lines });
const uci = (s) => s.move.from + s.move.to + (s.move.promotion || '');
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;

function fakeDoc() {
  const mkEl = (tag) => ({ tag, style: {}, children: [], _text: '', attrs: {}, listeners: {},
    set textContent(v) { this._text = v; this.children = []; }, get textContent() { return this._text + this.children.map((c) => c.textContent ?? c.data).join(''); },
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; },
    append(...c) { this.children.push(...c); }, addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.removed = true; } });
  const body = mkEl('body');
  return { body, defaultView: { innerWidth: 1400, innerHeight: 900 }, createElement: mkEl, createTextNode: (data) => ({ data }), querySelector: () => null };
}

// ---------- selection edge cases ----------
test('QA: fewer than 5 lines (0,1,2) -> sound result or best-move fallback, never throws', () => {
  assert.equal(selectGimmicky(null, START), null);
  assert.equal(selectGimmicky({}, START), null);
  const none = selectGimmicky({ best: mv('e2e4'), evalCp: 20, lines: [] }, START);
  assert.equal(none.fallback, true); assert.equal(uci(none), 'e2e4');
  assert.equal(selectGimmicky({ best: mv('e2e4'), evalCp: 20 }, START).fallback, true); // lines undefined
  const one = selectGimmicky(res([line('e2e4', 20, 1)]), START);
  assert.equal(one.fallback, true); assert.equal(uci(one), 'e2e4');
  const two = selectGimmicky(res([line('e2e4', 20, 1), line('a2a4', 0, 2)]), START);
  assert.equal(uci(two), 'a2a4'); assert.equal(two.fallback, false);
  assert.equal(applyMode('gimmicky', { best: mv('e2e4'), evalCp: 1 }, START).effectiveMode, 'orthodox');
});

test('QA: mate scores -> fallback to best move; mate lines never chosen as alternatives', () => {
  const mate = res([line('d1h5', null, 1, { mate: 3 }), line('a2a4', 0, 2)]);
  const s = selectGimmicky(mate, START);
  assert.equal(s.fallback, true); assert.equal(uci(s), 'd1h5'); assert.equal(s.mate, 3);
  // mate for the opponent
  const lost = selectGimmicky(res([line('a2a4', null, 1, { mate: -2 }), line('b1a3', -10, 2)]), START);
  assert.equal(lost.fallback, true);
  // mate-in-N in a non-top line is skipped
  const sk = selectGimmicky(res([line('e2e4', 30, 1), line('b1a3', null, 2, { mate: 5 }), line('a2a4', 10, 3)]), START);
  assert.equal(uci(sk), 'a2a4');
  // res.mate set but top line without it (partial iteration) still falls back
  const r = res([line('e2e4', 30, 1), line('a2a4', 10, 2)]); r.mate = 4;
  assert.equal(selectGimmicky(r, START).fallback, true);
  // mate score arriving in the top line only as evalCp null
  assert.doesNotThrow(() => selectGimmicky(res([line('e2e4', null, 1), line('a2a4', 0, 2)]), START));
});

test('QA: only one legal move (single line) -> best move, stays sane', () => {
  const fen = '7k/8/8/8/8/8/5q2/7K w - - 0 1'; // Kxf2? K on h1, queen f2 attacks... legal moves exist; use single-line result
  const s = selectGimmicky(res([line('h1g1', -900, 1)]), fen);
  assert.equal(s.fallback, true); assert.match(s.note, /Only one reasonable move/); assert.equal(uci(s), 'h1g1');
  assert.ok(MODES.gimmicky.select(res([line('h1g1', -900, 1)]), fen).move);
});

test('QA: duplicate / identical lines, equal evals, missing evals, unsorted multipv', () => {
  const dup = res([line('e2e4', 30, 1), line('e2e4', 30, 2), line('e2e4', 30, 3)]);
  const d = selectGimmicky(dup, START); assert.equal(d.fallback, true); assert.equal(uci(d), 'e2e4');
  const same = res([line('e2e4', 30, 1), line('a2a4', 30, 2), line('a2a4', 30, 3), line('h2h4', 30, 4)]);
  const a = selectGimmicky(same, START), b = selectGimmicky(res([...same.lines].reverse().map((l) => l)), START);
  assert.equal(a.fallback, false);
  assert.ok(['a2a4', 'h2h4'].includes(uci(a)));
  // determinism across repeated calls
  for (let i = 0; i < 5; i++) assert.equal(uci(selectGimmicky(same, START)), uci(a));
  // missing evals: no throw, those lines ignored
  const miss = res([line('e2e4', 30, 1), { best: mv('a2a4'), pv: [], multipv: 2 }, line('b1a3', undefined, 3), line('h2h4', '12', 4), null, { multipv: 5 }]);
  const m = selectGimmicky(miss, START); assert.equal(m.fallback, true); assert.equal(uci(m), 'e2e4');
  // multipv missing on lines: ordering still by array order is not guaranteed but must not throw
  assert.doesNotThrow(() => selectGimmicky(res([line('e2e4', 30, undefined), line('a2a4', 25, undefined)]), START));
  void b;
});

test('QA: never selects the best move when the best move is itself the strangest', () => {
  const r = res([line('a2a4', 10, 1), line('e2e4', 5, 2), line('d2d4', 0, 3)]);
  const s = selectGimmicky(r, START); assert.equal(s.fallback, true); assert.equal(uci(s), 'a2a4');
});

test('QA: black to move scored from black side; ranks mirrored', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const r = res([line('e7e5', 20, 1), line('d7d5', 15, 2), line('b8a6', -20, 3), line('a7a5', -25, 4), line('g7g5', -80, 5)]);
  const s = selectGimmicky(r, fen);
  assert.equal(s.fallback, false); assert.ok(['b8a6', 'a7a5'].includes(uci(s)), uci(s));
  assert.ok(s.lossCp <= 50);
  assert.ok(gimmickScore(fen, 'b8a6').score > gimmickScore(fen, 'b8c6').score);
  assert.equal(gimmickScore(fen, 'e2e4'), null);
});

test('QA: promotion / en passant / castling candidates', () => {
  const promo = '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1';
  const g = (f, u) => gimmickScore(f, u);
  for (const p of ['e7e8q', 'e7e8n', 'e7e8r', 'e7e8b']) { const x = g(promo, p); assert.ok(x && Number.isFinite(x.score), p); }
  assert.doesNotThrow(() => g(promo, 'e7e8')); // missing promo piece must not throw
  const r = res([line('e7e8q', 900, 1), line('e7e8n', 880, 2), line('g2g3', 870, 3)]);
  const s = selectGimmicky(r, promo); assert.ok(s && s.move); assert.ok(s.lossCp <= 50);
  if (s.move.promotion) assert.match(s.move.promotion, /^[qrbn]$/);
  // en passant
  const ep = 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3';
  const e = g(ep, 'e5f6'); assert.ok(e && Number.isFinite(e.score));
  assert.ok(e.score <= 0, 'en passant is a capture: obvious, not gimmicky');
  const sel = selectGimmicky(res([line('e5f6', 100, 1), line('a2a4', 90, 2), line('b1a3', 80, 3)]), ep);
  assert.notEqual(uci(sel), 'e5f6'); assert.ok(!sel.fallback);
  // castling both sides, both colours, never preferred over an equal-eval non-castle offbeat move
  const cf = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 20';
  for (const u of ['e1g1', 'e1c1']) assert.ok(g(cf, u).score < 0, u);
  const cb = 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 20';
  for (const u of ['e8g8', 'e8c8']) assert.ok(g(cb, u).score < 0, u);
  const cs = selectGimmicky(res([line('e1g1', 30, 1), line('a1a3', 25, 2)]), cf);
  assert.equal(uci(cs), 'a1a3');
  const keep = selectGimmicky(res([line('a1a3', 30, 1), line('e1g1', 30, 2)]), cf);
  assert.equal(keep.fallback, true);
});

test('QA: gimmickScore never throws on garbage', () => {
  const junk = [undefined, null, 0, 1, NaN, '', ' ', 'e2e4', {}, [], { from: 'z9', to: 'a0' }, { from: 'e2' }, { from: null, to: null }, 'e2e4qq', 'e2e9', '\u0000', {}.toString, Symbol.iterator.toString(), '💥', 'a'.repeat(10000)];
  const fens = [...junk, START, `${START} extra junk`, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w', '8/8/8/8/8/8/8/8 w - - 0 1', '9/9/9/9/9/9/9/9 w - - 0 1',
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1', START.replace(' 0 1', ' abc xyz')];
  for (const f of fens) for (const m of junk) {
    let r; assert.doesNotThrow(() => { r = gimmickScore(f, m); }, `${String(f).slice(0, 20)} / ${String(m).slice(0, 10)}`);
    assert.ok(r === null || (Number.isFinite(r.score) && Array.isArray(r.tags)));
  }
  for (const m of junk) for (const mode of [...junk, 'gimmicky', 'orthodox']) {
    assert.doesNotThrow(() => applyMode(mode, m, START));
    assert.doesNotThrow(() => applyMode(mode, { best: m, lines: [m, m, { best: m, evalCp: 1 }], evalCp: 1 }, START));
    assert.doesNotThrow(() => applyMode('gimmicky', res([line('e2e4', 10, 1), { best: m, evalCp: 5, multipv: 2 }]), mode));
  }
  assert.equal(gimmickScore(START, { from: 'e2', to: 'e4', promotion: null }).idea === null, true);
});

// ---------- persistence ----------
test('QA: unknown / corrupt stored mode -> Orthodox; storage failures never throw', async () => {
  const mk = (v) => ({ get: async () => ({ [MODE_KEY]: v }) });
  for (const v of [undefined, null, '', 'GIMMICKY', ' gimmicky', 'nonsense', 7, {}, [], ['gimmicky'], true, 'constructor', '__proto__', 'toString', 'hasOwnProperty'])
    assert.equal(await loadMode(mk(v)), DEFAULT_MODE, String(v));
  assert.equal(await loadMode({ get: async () => { throw new Error('x'); } }), DEFAULT_MODE);
  assert.equal(await loadMode({ get: async () => null }), DEFAULT_MODE);
  assert.equal(await loadMode({ get: () => { throw new Error('sync'); } }), DEFAULT_MODE);
  assert.equal(await loadMode(null), DEFAULT_MODE);
  assert.equal(await loadMode({ get: async () => ({ [MODE_KEY]: 'gimmicky' }) }), 'gimmicky');
  const saved = []; assert.equal(await saveMode('bogus', { set: async (o) => saved.push(o) }), 'orthodox');
  assert.deepEqual(saved, [{ [MODE_KEY]: 'orthodox' }]);
  assert.equal(await saveMode('gimmicky', { set: async () => { throw new Error('quota'); } }), 'gimmicky');
  assert.equal(await saveMode('gimmicky', null), 'gimmicky');
  for (const id of ['__proto__', 'constructor', 'toString']) assert.equal(normalizeMode(id), DEFAULT_MODE);
  assert.doesNotThrow(() => createSuggestionController({ mode: '__proto__', render() {} }));
  assert.equal(createSuggestionController({ mode: {}, render() {} }).getMode(), DEFAULT_MODE);
});

// ---------- controller / flow integration ----------
function harness({ explain } = {}) {
  const doc = fakeDoc(); const arrows = []; let cleared = 0;
  const panel = createPanel({ doc, modes: Object.values(MODES), getMode: () => sug.getMode() });
  const flow = createPanelFlow({ panel, explain: explain || (async (i) => ({ text: `why ${i.mode} ${i.best}`, source: 'llm' })) });
  const sug = createSuggestionController({
    render: (sel, r, fen) => { arrows.push(uci(sel)); flow.show(sel.move, { ...r, evalCp: sel.evalCp, mate: sel.mate, pv: sel.pv }, fen, { mode: sel.effectiveMode, idea: sel.idea, note: sel.note }); },
    onClear: () => { cleared++; flow.clear(); }, onMode: (m) => panel.setMode(m),
  });
  return { doc, panel, flow, sug, arrows, get cleared() { return cleared; }, text: () => doc.body.children[0]?.textContent || '' };
}
const tick = () => new Promise((r) => setImmediate(r));
const fen2 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

test('QA: mode toggled mid-analysis (before result arrives) renders the result in the new mode', async () => {
  const h = harness(); const timers = []; let release;
  const gate = new Promise((r) => { release = r; });
  const ctl = createTurnController({
    getState: () => ({ userTurn: true, fen: START }),
    analyze: async () => { await gate; return opening(); },
    onArrow: (best, r, fen) => h.sug.setResult(r, fen), onClear: () => h.sug.clear(),
    setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer: () => {},
  });
  ctl.notify(); timers.shift()();
  h.sug.setMode('gimmicky'); // while the engine is still thinking
  assert.equal(h.sug.hasResult, false); assert.equal(h.arrows.length, 0);
  release(); await tick(); await tick();
  assert.deepEqual(h.arrows, ['b1a3']); assert.equal(h.sug.getMode(), 'gimmicky');
  // and flip back repeatedly without a new analysis
  for (let i = 0; i < 10; i++) h.sug.setMode(i % 2 ? 'gimmicky' : 'orthodox');
  await tick();
  assert.equal(h.sug.getMode(), 'gimmicky');
  assert.equal(h.arrows.at(-1), 'b1a3'); assert.equal(h.arrows.at(-2), 'e2e4');
});
function opening() { return res([line('e2e4', 30, 1), line('d2d4', 28, 2), line('g1f3', 25, 3), line('a2a4', -10, 4), line('b1a3', -20, 5)]); }

test('QA: stale analysis result after position change is dropped (no cache poisoning, mode toggle shows new position)', async () => {
  const h = harness(); const timers = []; const pending = {}; let state = { userTurn: true, fen: START };
  const ctl = createTurnController({
    getState: () => state,
    analyze: (fen) => new Promise((r) => { pending[fen] = r; }),
    onArrow: (best, r, fen) => h.sug.setResult(r, fen), onClear: () => h.sug.clear(),
    setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer: () => {},
  });
  ctl.notify(); timers.shift()();
  state = { userTurn: true, fen: fen2 }; ctl.notify(); timers.shift()();
  pending[START](opening()); await tick(); // stale
  assert.equal(h.sug.hasResult, false); assert.equal(h.arrows.length, 0);
  h.sug.setMode('gimmicky'); assert.equal(h.arrows.length, 0, 'toggle must not resurrect the stale position');
  pending[fen2](res([line('e7e5', 20, 1), line('a7a5', 0, 2)])); await tick();
  assert.deepEqual(h.arrows, ['a7a5']);
  // opponent's turn clears the cache; toggle after that draws nothing
  state = { userTurn: false, fen: START }; ctl.notify();
  assert.equal(h.sug.hasResult, false); const n = h.arrows.length; h.sug.setMode('orthodox'); assert.equal(h.arrows.length, n);
});

test('QA: late rationale from the previous mode/position never overwrites the panel', async () => {
  const waiters = [];
  const h = harness({ explain: (i) => new Promise((r) => waiters.push(() => r({ text: `LATE-${i.mode}-${i.best.from}${i.best.to}`, source: 'llm' }))) });
  h.sug.setResult(opening(), START);          // orthodox e2e4 -> explain #0 pending
  h.sug.setMode('gimmicky');                  // gimmicky b1a3 -> explain #1 pending
  waiters[0](); await tick();                 // old one lands late
  assert.ok(!h.text().includes('LATE-orthodox')); 
  waiters[1](); await tick();
  assert.ok(h.text().includes('LATE-gimmicky-b1a3'));
  h.sug.clear(); waiters.forEach((w) => w()); await tick();
  assert.ok(!h.text().includes('LATE'), 'clear() drops in-flight rationales');
  h.sug.setResult(opening(), START); h.sug.setMode('orthodox'); h.sug.setMode('gimmicky'); // new generation each time
  assert.equal(waiters.length, 5);
});

test('QA: render that throws / explain that rejects does not wedge the controller', async () => {
  let n = 0;
  const sug = createSuggestionController({ render: () => { if (n++ === 0) throw new Error('boom'); }, mode: 'gimmicky' });
  assert.throws(() => sug.setResult(opening(), START)); // surfaced to caller (turn.js catches via onError)
  assert.doesNotThrow(() => sug.setMode('orthodox'));
  assert.equal(sug.getMode(), 'orthodox');
  const doc = fakeDoc(); const panel = createPanel({ doc });
  const flow = createPanelFlow({ panel, explain: async () => { throw new Error('x'); } });
  await assert.rejects(flow.show('e2e4', {}, START, {})); // documents current behaviour
  assert.doesNotThrow(() => flow.clear());
});

// ---------- rationale hard cap in gimmicky mode ----------
test('QA: gimmicky rationale <=25 words / MAX_CHARS even with huge / hostile LLM output', async () => {
  const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ') + '.';
  const bodies = {
    openai: { choices: [{ message: { content: long } }] },
    anthropic: { content: [{ text: long }, { text: long }] },
    gemini: { candidates: [{ content: { parts: [{ text: long }, { text: long }] } }] },
  };
  for (const provider of Object.keys(bodies)) {
    const svc = createRationaleService({
      getSettings: async () => ({ provider, endpoint: 'https://x.test/v1', model: 'm', apiKey: 'k', timeoutMs: 1000, useAi: true }),
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => bodies[provider] }),
    });
    const r = await svc.explain({ fen: START, best: 'b1a3', mode: 'gimmicky', idea: 'knight-rim', evalCp: -20 });
    assert.equal(r.source, 'llm'); assert.ok(words(r.text) <= MAX_WORDS && words(r.text) <= 25, `${provider}: ${words(r.text)}`);
    assert.ok(r.text.length <= MAX_CHARS);
  }
  const hostile = ['x'.repeat(5000), '漢字'.repeat(3000), '- a\n- b\n'.repeat(100), '```js\n' + long + '\n```' + 'short answer here.', `${long} ${long}`, 'One. Two. Three. '.repeat(50)];
  for (const t of hostile) {
    const svc = createRationaleService({
      getSettings: async () => ({ provider: 'openai', endpoint: 'https://x.test/v1', model: 'm', apiKey: 'k', useAi: true }),
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: t } }] }) }),
    });
    const r = await svc.explain({ fen: START, best: 'a2a4', mode: 'gimmicky', idea: 'flank-pawn' });
    assert.ok(words(r.text) <= MAX_WORDS && r.text.length <= MAX_CHARS, t.slice(0, 15));
  }
  // fallback text in every idea/mode is also capped, even for garbage input
  for (const idea of ['flank-pawn', 'pawn-lever', 'knight-rim', 'knight-hop', 'fianchetto', 'rook-lift', 'queen-manoeuvre', 'king-walk', 'retreat', 'edge', 'bogus', undefined, null, {}]) {
    for (const input of [{ fen: START, best: 'b1a3' }, { fen: 'garbage', best: 'zz' }, {}, undefined, { fen: START, best: 'e2e4', mate: 3 }, { fen: START, best: 'e2e4', mate: -3 }, { fen: START, best: 'e2e4', evalCp: -900 }]) {
      let t; assert.doesNotThrow(() => { t = fallbackText({ ...input, mode: 'gimmicky', idea }); });
      assert.ok(typeof t === 'string' && t && words(t) <= MAX_WORDS && t.length <= MAX_CHARS, String(t));
    }
  }
  // requestRationale: mode and idea reach the background message; rogue long text from messaging is passed through (panel renders via textContent)
  let sent; await requestRationale({ fen: START, best: 'b1a3', mode: 'gimmicky', idea: 'knight-rim' }, { sendMessage: async (m) => { sent = m; return { text: 'ok', source: 'llm' }; }, fallback: fallbackText });
  assert.equal(sent.input.mode, 'gimmicky'); assert.equal(sent.input.idea, 'knight-rim');
});

// ---------- content.js wiring sanity ----------
test('QA: content.js wiring (source-level sanity)', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/content.js', import.meta.url)), 'utf8');
  assert.match(src, new RegExp(`multipv:\\s*MAX_MULTIPV`), 'engine must run MultiPV=MAX_MULTIPV');
  assert.ok(MAX_MULTIPV >= 5);
  assert.match(src, /onModeChange:[^\n]*suggestions\.setMode\([^\n]*saveMode\(/);
  assert.match(src, /loadMode\(storage\)\.then/);
  assert.match(src, /onChanged[\s\S]*MODE_KEY[\s\S]*normalizeMode/);
  assert.match(src, /onClear:[^\n]*suggestions\.clear\(\)/);
  assert.match(src, /mode:\s*sel\.effectiveMode/);
  assert.match(src, /updateArrow\(board, sel\.move/);
  // flow.show must be passed the *selected* eval, not the engine best's
  assert.match(src, /evalCp:\s*sel\.evalCp/);
  assert.equal(DEFAULT_MODE, 'orthodox');
  const mf = JSON.parse(readFileSync(fileURLToPath(new URL('../manifest.json', import.meta.url)), 'utf8'));
  assert.ok(mf.permissions?.includes('storage'), 'mode persistence needs the storage permission');
});

test('QA: orthodox is untouched by mode machinery (same move, best eval, no note)', () => {
  const o = applyMode('orthodox', opening(), START);
  assert.equal(uci(o), 'e2e4'); assert.equal(o.fallback, false); assert.equal(o.note, ''); assert.equal(o.effectiveMode, 'orthodox');
  assert.equal(applyMode(undefined, opening(), START).mode, 'orthodox');
  assert.equal(applyMode('gimmicky', null, START), null);
  assert.equal(MODES.orthodox.select({ best: null }), null);
});

// ---------- real Stockfish ----------
const script = fileURLToPath(new URL('../vendor/stockfish/stockfish-lite-single.js', import.meta.url));
function realFactory() {
  return () => {
    const p = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    const w = { postMessage: (s) => p.stdin.write(s + '\n'), terminate: () => p.kill() };
    p.stdout.on('data', (d) => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); for (const l of ls) w.onmessage({ data: l }); });
    return w;
  };
}

const REAL_FENS = {
  startpos: START,
  'italian middlegame': 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 0 5',
  'black to move': 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  'castling available (w)': 'r3k2r/pppq1ppp/2n1bn2/3pp3/3PP3/2N1BN2/PPPQ1PPP/R3K2R w KQkq - 4 9',
  'castling available (b)': 'r3k2r/pppq1ppp/2n1bn2/3pp3/3PP3/2N1BN2/PPPQ1PPP/R3K2R b KQkq - 4 9',
  'en passant': 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3',
  'promotion race': '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1',
  'promotion black': '8/6k1/8/8/8/8/p5K1/8 b - - 0 1',
  'endgame': '8/5pk1/6p1/7p/7P/6P1/5PK1/8 w - - 0 40',
  'mate in 2': '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
  'single legal move': '7k/8/8/8/8/8/5q2/6K1 w - - 0 1',
  'down material': 'rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 2',
  'queen sac area': 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2PBPN2/PP1N1PPP/R2QK2R w KQ - 0 8',
};

test('QA real Stockfish: Gimmicky is always sound (<=50cp loss vs rank 1) and always from MultiPV', { timeout: 240000 }, async () => {
  const e = createEngine({ workerFactory: realFactory() });
  const report = [];
  try {
    for (const [name, fen] of Object.entries(REAL_FENS)) {
      const r = await e.analyze(fen, { depth: 10, multipv: MAX_MULTIPV });
      assert.ok(r.best, name); assert.ok(Array.isArray(r.lines) && r.lines.length >= 1, `${name}: lines`);
      assert.ok(r.lines.length <= MAX_MULTIPV);
      const top = r.lines[0];
      const s = applyMode('gimmicky', r, fen);
      assert.ok(s && s.move, name);
      const inPv = r.lines.some((l) => l.best.from === s.move.from && l.best.to === s.move.to && (l.best.promotion || null) === (s.move.promotion || null));
      assert.ok(inPv, `${name}: ${uci(s)} not among MultiPV ${r.lines.map((l) => uci({ move: l.best })).join(',')}`);
      if (!s.fallback) {
        assert.equal(typeof top.evalCp, 'number', `${name}: gimmicky chose offbeat with a mate top line`);
        assert.ok(top.evalCp - s.evalCp <= GIMMICKY.maxLossCp, `${name}: loss ${top.evalCp - s.evalCp}`);
        assert.ok(s.lossCp <= 50);
        assert.equal(s.mate, null);
      } else {
        assert.equal(uci(s), uci({ move: r.best }), `${name}: fallback must show the engine best move`);
      }
      // the orthodox answer is exactly the engine best
      const o = applyMode('orthodox', r, fen); assert.equal(uci(o), uci({ move: r.best }));
      // legality through the app's own move parser
      assert.ok(gimmickScore(fen, uci(s)) !== null || s.fallback, `${name}: selected move rejected by parser ${uci(s)}`);
      report.push(`${name}: best=${uci({ move: r.best })} gimmicky=${uci(s)}${s.fallback ? ' (fallback)' : ` loss=${s.lossCp}`} lines=${r.lines.length}`);
    }
  } finally { e.dispose(); }
  console.log(report.join('\n'));
});

test('QA (issue #24): gimmicky prompt few-shot examples & real gimmickScore IDEAS produce concise 1-sentence copy', () => {
  const { system, user } = buildPrompt({ fen: START, best: 'b1a3', mode: 'gimmicky', idea: 'knight-rim', evalCp: -20 });
  assert.match(system, /ONE crisp, scannable sentence \(10-20 words, strictly <= 25 words\)/);
  assert.match(system, /"This move\.\.\.", "This follows the principle of\.\.\.", "Playing X\.\.\.", "It is important to\.\.\."/);
  assert.match(system, /"prepare for action", "improve your position", "set up future play"/);
  assert.match(user, /ONE crisp sentence \(10-20 words, <= 25 words, no generic intro\)/);
  const examples = system.split('Examples (match this direct tone):\n')[1].split('\n').filter(Boolean);
  assert.equal(examples.length, 3);
  for (const ex of examples) {
    assert.equal(sanitize(ex), ex);
    assert.ok(words(ex) >= 10 && words(ex) <= 20 && words(ex) <= MAX_WORDS && ex.length <= MAX_CHARS, ex);
  }

  // Real moves scored via gimmickScore -> fallbackText produces 1 crisp sentence well under 25w
  const castleFen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 20';
  const fianchettoFen = 'rnbqkbnr/pppppppp/8/8/8/1P6/P1PPPPPP/RNBQKBNR w KQkq - 0 2';
  const leverFen = '4k3/8/3p4/8/2P5/8/8/4K3 w - - 0 30';
  const gimMoves = [
    [START, 'a2a4'],
    [leverFen, 'c4c5'],
    [START, 'b1a3'],
    ['r1bqkbnr/pppppppp/2n5/8/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 0 3', 'c3b5'], // knight-hop
    [fianchettoFen, 'c1b2'],
    [castleFen, 'a1a3'],
    ['rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 2', 'd1h5'],
    [castleFen, 'e1d1'],
    ['r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4', 'c4b3'], // retreat
    ['4k3/8/8/8/8/8/8/4K2R w - - 0 30', 'h1h2'], // rook edge / lift
  ];
  for (const [fen, u] of gimMoves) {
    const g = gimmickScore(fen, u);
    assert.ok(g && g.idea, `expected idea for ${u}`);
    const t = fallbackText({ fen, best: u, mode: 'gimmicky', idea: g.idea, evalCp: 0 });
    assert.ok(words(t) >= 10 && words(t) <= 20 && words(t) <= MAX_WORDS && t.length <= MAX_CHARS, `${g.idea}: ${t}`);
    assert.equal(t.split(/[.!?]+/).filter(Boolean).length, 1, t);
    assert.doesNotMatch(t, /Offbeat but sound:|prepare for action|improve your position|set up future play/);
  }
  // Mate and severe disadvantage override gimmicky tip cleanly
  assert.match(fallbackText({ fen: START, best: 'a2a4', mode: 'gimmicky', idea: 'flank-pawn', mate: 2 }), /checkmate in 2/);
  assert.match(fallbackText({ fen: START, best: 'a2a4', mode: 'gimmicky', idea: 'flank-pawn', mate: -2 }), /mated/);
  assert.match(fallbackText({ fen: START, best: 'a2a4', mode: 'gimmicky', idea: 'flank-pawn', evalCp: -350 }), /under pressure/);
});

test('QA (#35/#67/#76): aggressive, defensive (merged), chaotic, and dominate prompt examples & real scored IDEAS produce concise <=25w copy', () => {
  const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const castlePos = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5';
  const attackedQ = 'r1bqkbnr/pppp1ppp/2n5/8/3QP3/8/PPPP1PPP/RNB1KBNR w KQkq - 0 4';
  const defendN = '4k3/8/8/4r3/4N3/8/3P4/4K3 w - - 0 20';
  const forkFen = 'r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1';
  const pinFen = '4k3/4n3/8/8/8/8/3R4/4K3 w - - 0 1';
  const promoFen = '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1';
  const passed7Fen = '4k3/8/P7/8/8/8/8/4K3 w - - 0 1';
  const capFree = '4k3/8/8/3b4/8/8/3R4/4K3 w - - 0 1';

  for (const [mode, fen, best, idea] of [
    ['aggressive', italian, 'f3g5', 'king-attack'],
    ['defensive', castlePos, 'e1g1', 'castle-safety'],
    ['defensive', italian, 'b1c3', 'safe-development'],
    ['chaotic', forkFen, 'b5c7', 'chaotic-fork'],
    ['dominate', promoFen, 'e7e8q', 'queen-promotion'],
  ]) {
    const { system, user } = buildPrompt({ fen, best, mode, idea, evalCp: 20 });
    assert.match(system, /ONE crisp, scannable sentence \(10-20 words, strictly <= 25 words\)/);
    assert.match(system, /Do NOT mention, list or recommend any other move/);
    assert.match(user, new RegExp(mode, 'i'));
    const examples = system.split('Examples (match this direct tone):\n')[1].split('\n').filter(Boolean);
    assert.equal(examples.length, 3);
    for (const ex of examples) {
      assert.equal(sanitize(ex), ex);
      assert.ok(words(ex) >= 10 && words(ex) <= 20 && words(ex) <= MAX_WORDS && ex.length <= MAX_CHARS, `${mode}: ${ex}`);
    }
  }

  // Defensive + Chaotic garbage/prototype-pollution resilience & legacy solid->defensive normalization
  assert.equal(normalizeMode('solid'), 'defensive');
  assert.equal(chaoticScore(null, 'e2e4'), null);
  assert.equal(chaoticScore('garbage', 'e2e4'), null);
  assert.equal(chaoticScore(italian, { toString: () => 'e2e4' }), null);
  assert.equal(chaoticScore('__proto__', 'e2e4'), null);
  assert.equal(chaoticScore(START, 'e1g1'), null); // illegal castling when f1/g1 occupied
  assert.ok(chaoticScore(italian, 'e1g1').score < 0); // quiet castling penalized in Chaotic
  assert.ok(chaoticScore(italian, 'f3g5').score <= 0); // undefended Ng5 hangs to Qxg5 -> no chaotic bonus
  assert.ok(chaoticScore('r1bqk3/5ppp/8/8/8/8/5PPP/3QK3 w - - 0 1', 'd1d8').score < 0); // doomed equal Q trade
  assert.ok(chaoticScore('r2rk3/5ppp/8/8/8/8/5PPP/R2R2K1 w - - 0 1', 'd1d8').score < 0); // doomed checking R trade

  const scoredMoves = [
    ['aggressive', aggressiveScore(italian, 'c4f7'), italian, 'c4f7'],
    ['aggressive', aggressiveScore(italian, 'f3g5'), italian, 'f3g5'],
    ['defensive', defensiveScore(castlePos, 'e1g1'), castlePos, 'e1g1'],
    ['defensive', defensiveScore(attackedQ, 'd4d1'), attackedQ, 'd4d1'],
    ['defensive', defensiveScore(defendN, 'd2d3'), defendN, 'd2d3'],
    ['defensive', defensiveScore(castlePos, 'a2a3'), castlePos, 'a2a3'],
    ['defensive', defensiveScore(italian, 'b1c3'), italian, 'b1c3'],
    ['defensive', defensiveScore(italian, 'd2d3'), italian, 'd2d3'],
    ['chaotic', chaoticScore(forkFen, 'b5c7'), forkFen, 'b5c7'],
    ['chaotic', chaoticScore(pinFen, 'd2e2'), pinFen, 'd2e2'],
    ['chaotic', chaoticScore(castlePos, 'f3g5'), castlePos, 'f3g5'],
    ['chaotic', chaoticScore(italian, 'd2d4'), italian, 'd2d4'],
    ['chaotic', chaoticScore('2q5/8/2k5/8/1P6/8/2R5/4K3 w - - 0 1', 'c2c5'), '2q5/8/2k5/8/1P6/8/2R5/4K3 w - - 0 1', 'c2c5'],
    ['dominate', dominateScore(promoFen, 'e7e8q'), promoFen, 'e7e8q'],
    ['dominate', dominateScore(passed7Fen, 'a6a7'), passed7Fen, 'a6a7'],
    ['dominate', dominateScore('4k3/8/8/3P4/8/8/8/4K3 w - - 0 1', 'd5d6'), '4k3/8/8/3P4/8/8/8/4K3 w - - 0 1', 'd5d6'],
    ['dominate', dominateScore(capFree, 'd2d5'), capFree, 'd2d5'],
  ];
  for (const [mode, sc, fen, u] of scoredMoves) {
    assert.ok(sc && sc.idea, `${mode} ${u} missing idea`);
    assert.ok(IDEAS[sc.idea], `${sc.idea} missing in IDEAS`);
    const t = fallbackText({ fen, best: u, mode, idea: sc.idea, evalCp: 15 });
    const w = words(t);
    assert.ok(w >= 6 && w <= MAX_WORDS && t.length <= MAX_CHARS, `${mode}/${sc.idea} (${w}w): ${t}`);
    assert.equal(t.split(/[.!?]+/).filter(Boolean).length, 1, t);
  }
});

test('QA real Stockfish (#35/#67/#76): all 6 vibes respect soundness guardrails across fixtures and differentiate selections', { timeout: 240000 }, async () => {
  const VIBE_FIXTURES = {
    italian: 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    sicilian_open: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2',
    ruy_lopez: 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
    attack_kside: 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 2 7',
    castle_or_dev: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5',
    under_pressure: '3qr1k1/5ppp/2p5/3p4/4Q3/8/5PPP/5RK1 w - - 0 1',
    mate_in_2: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
    mate_cleared: '6k1/8/6K1/8/8/8/8/R7 w - - 0 1',
    single_legal_move: '8/8/8/8/8/Pk6/3n4/K7 w - - 0 1',
  };
  const cfgMap = { gimmicky: GIMMICKY, aggressive: AGGRESSIVE, defensive: DEFENSIVE, chaotic: CHAOTIC, dominate: DOMINATE };
  const e = createEngine({ workerFactory: realFactory() });
  const distinctModes = new Set();
  const report = [];

  try {
    for (const [name, fen] of Object.entries(VIBE_FIXTURES)) {
      const r = await e.analyze(fen, { depth: 10, multipv: MAX_MULTIPV });
      assert.ok(r.best, name);
      const top = r.lines[0];
      const bestUci = uci({ move: r.best });
      const row = [`${name} (top=${bestUci} ${top.mate != null ? `M${top.mate}` : `${top.evalCp}cp`})`];

      for (const mode of ['orthodox', 'defensive', 'aggressive', 'chaotic', 'gimmicky', 'dominate']) {
        const s = applyMode(mode, r, fen);
        assert.ok(s && s.move, `${name}/${mode}`);
        const chosen = uci(s);
        const inPv = r.lines.some((l) => uci({ move: l.best }) === chosen);
        const legalDominateFallback = mode === 'dominate' && s.suppressMate && hasDominationTargets(fen) && legalMoves(fen).includes(chosen);
        assert.ok(inPv || chosen === bestUci || legalDominateFallback, `${name}/${mode}: ${chosen} not in MultiPV`);

        if (mode !== 'orthodox') {
          const cfg = cfgMap[mode];
          if (name === 'mate_in_2' && mode === 'dominate') {
            assert.equal(s.fallback, false);
            assert.equal(s.suppressMate, true);
            assert.notEqual(chosen, bestUci);
            assert.ok((s.mate != null && s.mate > 0) || (typeof s.evalCp === 'number' && s.evalCp >= DOMINATE.dominateCandFloorCp));
          } else if (name === 'mate_in_2' || name === 'mate_cleared') {
            assert.equal(s.fallback, true);
            assert.equal(s.fallbackReason, 'forced-mate');
            assert.equal(Boolean(s.suppressMate), false);
          } else if (name === 'single_legal_move') {
            assert.equal(s.fallback, true);
            assert.equal(s.fallbackReason, 'single-move');
          } else if (!s.fallback) {
            if (mode === 'dominate' && ((top.mate != null && top.mate > 0) || (typeof top.evalCp === 'number' && top.evalCp >= DOMINATE.dominateWinFloorCp))) {
              assert.ok((s.mate != null && s.mate > 0) || (typeof s.evalCp === 'number' && s.evalCp >= DOMINATE.dominateCandFloorCp));
            } else {
              assert.equal(typeof top.evalCp, 'number');
              assert.equal(s.mate, null);
              assert.ok(s.lossCp <= cfg.maxLossCp, `${name}/${mode}: lossCp ${s.lossCp} > ${cfg.maxLossCp}`);
              if (top.evalCp >= cfg.decisiveCp) assert.ok(s.evalCp >= cfg.decisiveCp, `${name}/${mode}: crossed +decisive`);
              if (top.evalCp > -cfg.decisiveCp) assert.ok(s.evalCp > -cfg.decisiveCp, `${name}/${mode}: crossed -decisive`);
            }
            if (chosen !== bestUci) distinctModes.add(mode);
          }
        }

        const why = fallbackText({
          fen, best: s.move, evalCp: s.evalCp, mate: s.mate, pv: s.pv,
          mode: s.effectiveMode, idea: s.idea, suppressMate: s.suppressMate,
        });
        assert.ok(words(why) <= MAX_WORDS && why.length <= MAX_CHARS, `${name}/${mode} why too long: ${why}`);
        assert.equal(why.split(/[.!?]+/).filter(Boolean).length, 1, `${name}/${mode}: ${why}`);
        row.push(`  ${mode}: ${chosen}${s.fallback ? ` [fb:${s.fallbackReason}]` : ` [loss=${s.lossCp}cp idea=${s.idea}]`} — ${why}`);
      }
      report.push(row.join('\n'));
    }
  } finally {
    e.dispose();
  }
  assert.ok(distinctModes.size >= 2, `expected multiple non-orthodox vibes to make distinct sound picks, got: ${[...distinctModes]}`);
  console.log('QA real Stockfish 6-vibe report:\n' + report.join('\n'));
});


