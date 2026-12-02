import test from 'node:test';
import assert from 'node:assert/strict';
import { gimmickScore, selectGimmicky, applyMode, normalizeMode, MODES, MODE_KEY, DEFAULT_MODE, GIMMICKY, MAX_MULTIPV, modeList,
  loadMode, saveMode, createSuggestionController } from '../src/modes.js';
import { createEngine, collectLines } from '../src/engine.js';
import { createPanel, createPanelFlow } from '../src/panel.js';
import { buildPrompt, fallbackText, MAX_WORDS, MAX_CHARS } from '../src/rationale.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const mv = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || null });
const line = (u, evalCp, i, extra = {}) => ({ best: mv(u), evalCp, mate: null, pv: [u], depth: 12, multipv: i, ...extra });
const res = (lines, fen = START) => ({ best: lines[0].best, evalCp: lines[0].evalCp, mate: lines[0].mate, pv: lines[0].pv, lines });
const uci = (s) => s.move.from + s.move.to + (s.move.promotion || '');

// ---------- heuristic ----------
test('gimmickScore: flank pawn / rim knight beat central pawn / standard development / castling / captures', () => {
  const s = (fen, u) => gimmickScore(fen, u);
  assert.ok(s(START, 'a2a4').score > s(START, 'e2e4').score);
  assert.ok(s(START, 'b1a3').score > s(START, 'g1f3').score);
  assert.equal(s(START, 'a2a4').idea, 'flank-pawn');
  assert.equal(s(START, 'b1a3').idea, 'knight-rim');
  assert.ok(s(START, 'e2e4').score < 0 && s(START, 'g1f3').score < 0);
  const castle = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 20';
  assert.ok(s(castle, 'e1g1').score < 0);
  assert.equal(s(castle, 'e1d1').idea, 'king-walk');
  assert.equal(s(castle, 'a1a3').idea, 'rook-lift');
  assert.ok(s('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 30', 'e4d5').score < 0, 'capture is obvious');
  assert.ok(s('rnbqkbnr/pppppppp/8/8/8/1P6/P1PPPPPP/RNBQKBNR w KQkq - 0 2', 'c1b2').idea === 'fianchetto');
  assert.equal(s('rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 2', 'd1h5').idea, 'queen-manoeuvre');
  assert.ok(s('4k3/8/3p4/8/2P5/8/8/4K3 w - - 0 30', 'c4c5').tags.includes('pawn-lever')); // attacks the d6 pawn without capturing
});

test('gimmickScore: black is scored from its own side; invalid moves -> null', () => {
  const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  assert.ok(gimmickScore(afterE4, 'a7a5').score > gimmickScore(afterE4, 'e7e5').score);
  assert.equal(gimmickScore(afterE4, 'g1f3'), null); // white piece, black to move
  assert.equal(gimmickScore(START, 'zz'), null);
  assert.equal(gimmickScore('garbage', 'e2e4'), null);
});

// ---------- selection ----------
const opening = () => res([line('e2e4', 30, 1), line('d2d4', 28, 2), line('g1f3', 25, 3), line('a2a4', -10, 4), line('b1a3', -20, 5)]);

test('gimmicky picks the strangest sound candidate; unsound ones (too big a loss) are excluded', () => {
  const s = selectGimmicky(opening(), START);
  assert.equal(s.fallback, false);
  // a2a4 / b1a3 are stranger but 40/50 cp... a4 loses 40 -> allowed, Na3 loses 50 -> allowed (edge); Na3 scores 4 > a4 3
  assert.equal(uci(s), 'b1a3'); assert.equal(s.lossCp, 50); assert.equal(s.effectiveMode, 'gimmicky');
});

test('threshold edge: loss == maxLossCp allowed, +1 rejected', () => {
  const mk = (loss) => res([line('e2e4', 30, 1), line('b1a3', 30 - loss, 2)]);
  assert.equal(uci(selectGimmicky(mk(GIMMICKY.maxLossCp), START)), 'b1a3');
  const r = selectGimmicky(mk(GIMMICKY.maxLossCp + 1), START);
  assert.equal(r.fallback, true); assert.equal(uci(r), 'e2e4'); assert.match(r.note, /best move/);
});

test('decisive boundary: never trade a winning eval for a merely better one, or equal for losing', () => {
  const win = res([line('e2e4', 320, 1), line('b1a3', 290, 2)]); // loss 30 but crosses +300
  assert.equal(selectGimmicky(win, START).fallback, true);
  const stay = res([line('e2e4', 360, 1), line('b1a3', 330, 2)]);
  assert.equal(uci(selectGimmicky(stay, START)), 'b1a3');
  const lose = res([line('e2e4', -270, 1), line('b1a3', -305, 2)]);
  assert.equal(selectGimmicky(lose, START).fallback, true);
  const already = res([line('e2e4', -400, 1), line('b1a3', -420, 2)]); // already lost: small loss ok
  assert.equal(uci(selectGimmicky(already, START)), 'b1a3');
});

test('mate lines: best is mate -> fallback; mate candidates are skipped', () => {
  const m = res([line('e2e4', null, 1, { mate: 2 }), line('b1a3', 100, 2)]);
  const r = selectGimmicky(m, START);
  assert.equal(r.fallback, true); assert.match(r.note, /mate/i); assert.equal(r.mate, 2);
  const neg = res([line('e2e4', 20, 1), line('b1a3', null, 2, { mate: -3 }), line('a2a4', 0, 3)]);
  assert.equal(uci(selectGimmicky(neg, START)), 'a2a4');
});

test('degenerate engine output: <5 lines, 1 line, none, missing lines field', () => {
  assert.equal(uci(selectGimmicky(res([line('e2e4', 30, 1), line('a2a4', 20, 2)]), START)), 'a2a4');
  const one = selectGimmicky(res([line('e2e4', 30, 1)]), START);
  assert.equal(one.fallback, true); assert.match(one.note, /one reasonable|best move/i);
  const noLines = selectGimmicky({ best: mv('e2e4'), evalCp: 30, pv: ['e2e4'] }, START);
  assert.equal(noLines.fallback, true); assert.equal(uci(noLines), 'e2e4');
  assert.equal(selectGimmicky(null, START), null);
  assert.equal(selectGimmicky({ best: null }, START), null);
  const junk = selectGimmicky(res([line('e2e4', 30, 1), { best: null }, { best: mv('a2a4') }]), START); // no eval / no move
  assert.equal(junk.fallback, true);
});

test('only one legal move (single line) is honoured', () => {
  const fen = '7k/8/8/8/8/8/5q2/7K w - - 0 1'; // Kxf2? king has captures; one line analysed
  const r = selectGimmicky({ best: mv('h1g1'), evalCp: -900, pv: ['h1g1'], lines: [line('h1g1', -900, 1)] }, fen);
  assert.equal(r.fallback, true); assert.equal(uci(r), 'h1g1');
});

test('candidate illegal for the FEN (stale/foreign line) is ignored', () => {
  const r = selectGimmicky(res([line('e2e4', 30, 1), line('e7e5', 29, 2), line('a2a4', 28, 3)]), START);
  assert.equal(uci(r), 'a2a4');
});

test('deterministic: input order does not matter; ties broken by loss then UCI', () => {
  const ls = [line('e2e4', 30, 1), line('a2a4', 20, 2), line('h2h4', 20, 3), line('b1a3', 20, 4)];
  const a = selectGimmicky(res(ls), START), b = selectGimmicky(res([...ls].reverse().map((l) => ({ ...l }))), START);
  assert.equal(uci(a), uci(b)); assert.equal(uci(a), 'b1a3');
  const tie = res([line('e2e4', 30, 1), line('h2h4', 20, 2), line('a2a4', 20, 3)]); // same score, same loss -> lexicographic
  assert.equal(uci(selectGimmicky(tie, START)), 'a2a4');
  const tie2 = res([line('e2e4', 30, 1), line('h2h4', 25, 2), line('a2a4', 20, 3)]); // smaller loss wins
  assert.equal(uci(selectGimmicky(tie2, START)), 'h2h4');
  assert.equal(uci(selectGimmicky(res(ls), START)), uci(a));
});

test('best move is never replaced by an alternative that is not stranger', () => {
  const r = selectGimmicky(res([line('a2a4', 30, 1), line('e2e4', 28, 2), line('d2d4', 27, 3)]), START);
  assert.equal(r.fallback, true); assert.equal(uci(r), 'a2a4');
});

test('selection reports the chosen line eval/pv for the rationale', () => {
  const r = selectGimmicky(res([line('e2e4', 30, 1), line('a2a4', 12, 2, { pv: ['a2a4', 'e7e5'] })]), START);
  assert.equal(r.evalCp, 12); assert.deepEqual(r.pv, ['a2a4', 'e7e5']); assert.equal(r.idea, 'flank-pawn');
});

// ---------- registry / persistence ----------
test('registry: orthodox = engine best (even with lines); unknown ids normalise; list is extensible', () => {
  const r = opening();
  r.best = mv('d2d4'); // bestmove differs from rank 1 (partial iteration): orthodox still shows bestmove
  const o = applyMode('orthodox', r, START);
  assert.equal(uci(o), 'd2d4'); assert.equal(o.fallback, false);
  assert.equal(normalizeMode('nope'), DEFAULT_MODE); assert.equal(normalizeMode(undefined), 'orthodox'); assert.equal(normalizeMode('__proto__'), 'orthodox');
  assert.deepEqual(modeList().map((m) => m.id), Object.keys(MODES));
  assert.ok(MAX_MULTIPV >= 5);
  assert.equal(applyMode('???', opening(), START).mode, 'orthodox');
  assert.equal(applyMode('gimmicky', null, START), null);
});

const memStorage = (init = {}) => { const d = { ...init }; return { d, get: async (k) => ({ [k]: d[k] }), set: async (o) => Object.assign(d, o) }; };
test('mode persistence: default orthodox, saved under chessmate.mode, invalid values ignored, storage errors safe', async () => {
  assert.equal(MODE_KEY, 'chessmate.mode');
  const st = memStorage();
  assert.equal(await loadMode(st), 'orthodox');
  assert.equal(await saveMode('gimmicky', st), 'gimmicky');
  assert.equal(st.d[MODE_KEY], 'gimmicky'); assert.equal(await loadMode(st), 'gimmicky');
  assert.equal(await loadMode(memStorage({ [MODE_KEY]: 'hax' })), 'orthodox');
  assert.equal(await saveMode('hax', st), 'orthodox'); assert.equal(st.d[MODE_KEY], 'orthodox');
  const bad = { get: async () => { throw new Error('x'); }, set: async () => { throw new Error('x'); } };
  assert.equal(await loadMode(bad), 'orthodox'); assert.equal(await saveMode('gimmicky', bad), 'gimmicky');
  assert.equal(await loadMode(null), 'orthodox');
});

// ---------- controller: cache, instant re-render, mid-analysis toggle ----------
test('controller: switching mode re-renders from the cache without a new analysis', () => {
  const seen = [];
  const c = createSuggestionController({ render: (s, r, fen) => seen.push([s.mode, uci(s), fen]) });
  c.setResult(opening(), START);
  c.setMode('gimmicky');
  c.setMode('orthodox');
  assert.deepEqual(seen.map((x) => x.slice(0, 2)), [['orthodox', 'e2e4'], ['gimmicky', 'b1a3'], ['orthodox', 'e2e4']]);
  assert.ok(seen.every((x) => x[2] === START));
  c.setMode('orthodox'); assert.equal(seen.length, 3, 'same mode: no redraw');
});

test('controller: toggle mid-analysis applies to the result that arrives later; clear drops the cache', () => {
  const seen = []; let cleared = 0;
  const c = createSuggestionController({ render: (s) => seen.push(s.mode), onClear: () => cleared++ });
  c.setMode('gimmicky'); assert.equal(seen.length, 0, 'nothing to show yet');
  c.setResult(opening(), START); assert.deepEqual(seen, ['gimmicky']);
  c.clear(); assert.equal(c.hasResult, false); assert.equal(cleared, 1);
  c.setMode('orthodox'); assert.equal(seen.length, 1, 'no stale redraw after clear');
  c.setMode('bogus'); assert.equal(c.getMode(), 'orthodox');
  // a newer position replaces the cached one
  c.setResult(opening(), START); c.setResult(res([line('d2d4', 10, 1)]), 'other'); c.setMode('gimmicky');
  assert.equal(seen.at(-1), 'gimmicky');
});

test('controller: render receives fallback note; unknown initial mode normalises', () => {
  let got;
  const c = createSuggestionController({ mode: 'zzz', render: (s) => { got = s; } });
  assert.equal(c.getMode(), 'orthodox');
  c.setResult(res([line('e2e4', 30, 1)]), START); c.setMode('gimmicky');
  assert.equal(got.fallback, true); assert.ok(got.note);
});

// ---------- engine MultiPV ----------
function mpvFactory(log, script) {
  return () => {
    const w = {
      emit(l) { queueMicrotask(() => w.onmessage({ data: l })); },
      postMessage(s) {
        log.push(s);
        if (s === 'uci') w.emit('uciok'); else if (s === 'isready') w.emit('readyok');
        else if (s.startsWith('go')) { for (const l of script) w.emit(l); }
      },
      terminate() {},
    };
    return w;
  };
}
test('engine: multipv option sent once, lines collected from the last complete iteration', async () => {
  const log = [];
  const script = [
    'info depth 10 multipv 1 score cp 30 pv e2e4 e7e5', 'info depth 10 multipv 2 score cp 20 pv d2d4 d7d5', 'info depth 10 multipv 3 score cp 10 pv g1f3',
    'info depth 11 multipv 1 score cp 33 pv e2e4 e7e5', // iteration 11 cut short: only 1 line
    'info string noise', 'bestmove e2e4 ponder e7e5'];
  const e = createEngine({ workerFactory: mpvFactory(log, script) });
  const r = await e.analyze(START, { movetime: 100, multipv: 5 });
  assert.ok(log.includes('setoption name MultiPV value 5'));
  assert.deepEqual(r.lines.map((l) => l.best.from + l.best.to), ['e2e4', 'd2d4', 'g1f3']); // fewer than 5 is fine
  assert.deepEqual(r.lines.map((l) => l.multipv), [1, 2, 3]);
  assert.equal(r.best.from + r.best.to, 'e2e4'); assert.equal(r.evalCp, 33); assert.equal(r.depth, 11);
  await e.analyze(START, { movetime: 100, multipv: 5 });
  assert.equal(log.filter((x) => x.startsWith('setoption name MultiPV')).length, 1);
  await e.analyze(START, { movetime: 100 });
  assert.equal(log.filter((x) => x === 'setoption name MultiPV value 1').length, 1, 'resets to 1 for single-line searches');
  e.dispose();
});

test('engine: single-line engines / mate scores / default call stay compatible', async () => {
  const log = [];
  const e = createEngine({ workerFactory: mpvFactory(log, ['info depth 5 score mate 1 pv d1d8', 'bestmove d1d8']) });
  const r = await e.analyze(START, { depth: 5 });
  assert.equal(r.mate, 1); assert.equal(r.lines.length, 1); assert.equal(r.lines[0].mate, 1);
  assert.ok(!log.some((x) => x.startsWith('setoption name MultiPV')), 'no MultiPV option for default analyze');
  assert.deepEqual(collectLines(new Map()), []);
  e.dispose();
});

// ---------- UI wiring ----------
function fakeDoc() {
  const mkEl = (tag) => ({ tag, style: {}, children: [], _text: '', attrs: {}, listeners: {},
    set textContent(v) { this._text = v; this.children = []; }, get textContent() { return this._text + this.children.map((c) => c.textContent ?? c.data).join(''); },
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; },
    append(...c) { this.children.push(...c); }, addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.removed = true; } });
  const body = mkEl('body');
  return { body, defaultView: { innerWidth: 1400, innerHeight: 900 }, createElement: mkEl, createTextNode: (data) => ({ data }), querySelector: () => null };
}
const findAll = (el, pred, out = []) => { if (pred(el)) out.push(el); (el.children || []).forEach((c) => c.children && findAll(c, pred, out)); return out; };

test('panel: segmented control lists every mode, reflects selection, stays visible when collapsed, notifies on click', () => {
  const doc = fakeDoc(); const picked = [];
  const panel = createPanel({ doc, modes: modeList(), getMode: () => 'orthodox', onModeChange: (id) => picked.push(id) });
  panel.thinking('e2e4', 'e4');
  const root = doc.body.children[0];
  const radios = findAll(root, (e) => e.attrs.role === 'radio');
  assert.deepEqual(radios.map((r) => r.textContent), ['Orthodox', 'Gimmicky']);
  assert.deepEqual(radios.map((r) => r.attrs['aria-checked']), ['true', 'false']);
  radios[1].listeners.click({});
  assert.deepEqual(picked, ['gimmicky']);
  panel.setMode('gimmicky');
  assert.deepEqual(radios.map((r) => r.attrs['aria-checked']), ['false', 'true']);
  assert.equal(radios[1].style.pointerEvents, undefined);
  const group = findAll(root, (e) => e.attrs.role === 'radiogroup')[0];
  assert.equal(group.style.pointerEvents, 'auto'); assert.ok(group.style.display === 'flex');
  panel.setCollapsed(true);
  const body = root.children[2];
  assert.equal(body.style.display, 'none');
  assert.ok(!findAll(body, (e) => e === group).length, 'control is outside the collapsible body');
  radios[0].listeners.keydown({ key: 'Enter' });
  assert.deepEqual(picked, ['gimmicky', 'orthodox']);
});

test('panel: no modes -> control hidden (backwards compatible); setMode before build is remembered', () => {
  const doc = fakeDoc();
  const p = createPanel({ doc });
  p.setMode('gimmicky'); p.thinking('e2e4');
  assert.equal(findAll(doc.body.children[0], (e) => e.attrs.role === 'radiogroup')[0].style.display, 'none');
  const doc2 = fakeDoc(); const p2 = createPanel({ doc: doc2, modes: modeList(), getMode: () => 'orthodox' });
  p2.setMode('gimmicky'); p2.thinking('e2e4');
  assert.deepEqual(findAll(doc2.body.children[0], (e) => e.attrs.role === 'radio').map((r) => r.attrs['aria-checked']), ['false', 'true']);
});

test('panelFlow: heading is the selected move, note shown, mode/idea go to the explainer, stale result dropped', async () => {
  const doc = fakeDoc(); const asked = [];
  const panel = createPanel({ doc, modes: modeList(), getMode: () => 'gimmicky' });
  const flow = createPanelFlow({ panel, explain: async (i) => { asked.push(i); return { text: 'ok', source: 'fallback' }; } });
  await flow.show('b1a3', { evalCp: -20 }, START, { mode: 'gimmicky', idea: 'knight-rim', note: '' });
  const root = doc.body.children[0];
  assert.ok(root.textContent.includes('Na3'));
  assert.equal(asked[0].mode, 'gimmicky'); assert.equal(asked[0].idea, 'knight-rim'); assert.equal(asked[0].best, 'b1a3');
  await flow.show('e2e4', {}, START, { mode: 'orthodox', note: 'No sound offbeat alternative here — showing the best move.' });
  assert.ok(root.textContent.includes('e4') && root.textContent.includes('No sound offbeat alternative'));
  // toggle mid-explain: slow explainer for gimmicky, then orthodox result arrives first
  let release; const slow = new Promise((r) => { release = r; });
  const flow2 = createPanelFlow({ panel, explain: (i) => (i.mode === 'gimmicky' ? slow.then(() => ({ text: 'STALE', source: 'llm' })) : Promise.resolve({ text: 'FRESH', source: 'llm' })) });
  const a = flow2.show('b1a3', {}, START, { mode: 'gimmicky' });
  await flow2.show('e2e4', {}, START, { mode: 'orthodox' });
  release(); await a;
  assert.ok(root.textContent.includes('FRESH') && !root.textContent.includes('STALE'));
});

// ---------- rationale ----------
test('rationale: gimmicky prompt asks for 1 crisp <=25w sentence with anti-filler rules, few-shot examples, and no-other-move rule', () => {
  const g = buildPrompt({ fen: START, best: 'b1a3', mode: 'gimmicky', idea: 'knight-rim', evalCp: -20 });
  assert.match(g.system, /UNUSUAL|offbeat/); assert.match(g.system, /stays sound|still sound/);
  assert.match(g.system, /ONE crisp, scannable sentence/); assert.match(g.system, /10-20 words/);
  assert.match(g.system, new RegExp(`<= ${MAX_WORDS} words`));
  assert.match(g.system, /This move\.\.\./); assert.match(g.system, /prepare for action/);
  assert.match(g.system, /Grab flank space/); assert.match(g.system, /Route the knight/); assert.match(g.system, /Fianchetto the bishop/);
  assert.match(g.system, /Do NOT mention, list or recommend any other move/);
  assert.match(g.user, /unusual but sound/); assert.match(g.user, /knight route/); assert.match(g.user, /ONE crisp sentence/);
  const o = buildPrompt({ fen: START, best: 'e2e4', evalCp: 30 });
  assert.ok(!/offbeat|UNUSUAL/.test(o.system + o.user), 'orthodox prompt does not mention offbeat/UNUSUAL');
  const o2 = buildPrompt({ fen: START, best: 'e2e4', mode: 'orthodox' });
  assert.equal(o2.system, o.system);
  assert.equal(buildPrompt({ fen: START, best: 'e2e4', mode: 'nonsense' }).system, o.system, 'unknown mode behaves like orthodox');
});

test('rationale: gimmicky fallback text is mode-aware, grammatical, prefix-free, and well under 25 words', () => {
  const ideas = ['flank-pawn', 'pawn-lever', 'knight-rim', 'knight-hop', 'fianchetto', 'rook-lift', 'queen-manoeuvre', 'king-walk', 'retreat', 'edge'];
  for (const idea of [undefined, ...ideas]) {
    const t = fallbackText({ fen: START, best: 'a2a4', mode: 'gimmicky', idea, evalCp: 10 });
    const w = t.trim().split(/\s+/).length;
    assert.ok(w >= 8 && w <= MAX_WORDS && w <= 20, `expected crisp 1-sentence tip for ${idea}, got ${w}w: ${t}`);
    assert.ok(t.length <= MAX_CHARS, t);
    assert.doesNotMatch(t, /Offbeat but sound:|costs almost nothing|prepare for action|improve your position/);
    assert.equal(t.split(/[.!?]+/).filter(Boolean).length, 1, `expected 1 sentence for ${idea}: ${t}`);
  }
  const orth = fallbackText({ fen: START, best: 'e2e4', evalCp: 20 });
  const gim = fallbackText({ fen: START, best: 'a2a4', mode: 'gimmicky', idea: 'flank-pawn', evalCp: 10 });
  assert.notEqual(orth, gim);
  assert.ok(!/offbeat/i.test(orth));
  assert.ok(!/offbeat/i.test(fallbackText({ fen: START, best: 'e2e4', mode: 'orthodox', evalCp: 20 })));
  assert.match(fallbackText({ fen: START, best: 'a2a4', mode: 'gimmicky', mate: -2 }), /mated/);
  assert.match(fallbackText({ fen: START, best: 'a2a4', mode: 'gimmicky' }), /offbeat/i);
});
