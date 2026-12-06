import test from 'node:test';
import assert from 'node:assert/strict';
import { gimmickScore, aggressiveScore, defensiveScore, chaoticScore, dominateScore, selectGimmicky, selectAggressive, selectDefensive, selectChaotic, selectDominate,
  applyMode, normalizeMode, MODES, MODE_KEY, DEFAULT_MODE, GIMMICKY, AGGRESSIVE, DEFENSIVE, CHAOTIC, DOMINATE, MAX_MULTIPV, WIDE_MULTIPV, modeList,
  loadMode, saveMode, createSuggestionController, hasDominationTargets, seeOnSquare } from '../src/modes.js';
import { createEngine, collectLines } from '../src/engine.js';
import { createPanel, createPanelFlow } from '../src/panel.js';
import { buildPrompt, fallbackText, MAX_WORDS, MAX_CHARS } from '../src/rationale.js';
import { realEngine } from './sf-helper.js';
import { applyMove, legalMoves, moveFacts } from '../src/san.js';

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
  assert.deepEqual(radios.map((r) => r.textContent), ['Orthodox', 'Defensive', 'Aggressive', 'Chaotic', 'Gimmicky', 'Dominate']);
  assert.deepEqual(radios.map((r) => r.attrs['aria-checked']), ['true', 'false', 'false', 'false', 'false', 'false']);
  radios[1].listeners.click({});
  radios[3].listeners.click({});
  assert.deepEqual(picked, ['defensive', 'chaotic']);
  panel.setMode('chaotic');
  assert.deepEqual(radios.map((r) => r.attrs['aria-checked']), ['false', 'false', 'false', 'true', 'false', 'false']);
  assert.equal(radios[3].style.pointerEvents, undefined);
  const group = findAll(root, (e) => e.attrs.role === 'radiogroup')[0];
  assert.equal(group.style.pointerEvents, 'auto'); assert.ok(group.style.display === 'flex');
  panel.setCollapsed(true);
  const body = findAll(root, (e) => e.attrs['data-chessmate-body'] !== undefined)[0];
  assert.equal(body.style.display, 'none');
  assert.ok(!findAll(body, (e) => e === group).length, 'control is outside the collapsible body');
  radios[0].listeners.keydown({ key: 'Enter' });
  assert.deepEqual(picked, ['defensive', 'chaotic', 'orthodox']);
});

test('panel: no modes -> control hidden (backwards compatible); setMode before build is remembered', () => {
  const doc = fakeDoc();
  const p = createPanel({ doc });
  p.setMode('gimmicky'); p.thinking('e2e4');
  assert.equal(findAll(doc.body.children[0], (e) => e.attrs.role === 'radiogroup')[0].style.display, 'none');
  const doc2 = fakeDoc(); const p2 = createPanel({ doc: doc2, modes: modeList(), getMode: () => 'orthodox' });
  p2.setMode('gimmicky'); p2.thinking('e2e4');
  assert.deepEqual(findAll(doc2.body.children[0], (e) => e.attrs.role === 'radio').map((r) => r.attrs['aria-checked']), ['false', 'false', 'false', 'false', 'true', 'false']);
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

// ---------- 6-Vibe registry, scoring, guardrails, fallbacks, tie-breaks ----------
test('mode registry lists all 6 vibes in clean 3x2 order and migrates legacy "solid" to "defensive"', async () => {
  assert.deepEqual(modeList().map((m) => m.id), ['orthodox', 'defensive', 'aggressive', 'chaotic', 'gimmicky', 'dominate']);
  assert.deepEqual(modeList().map((m) => m.label), ['Orthodox', 'Defensive', 'Aggressive', 'Chaotic', 'Gimmicky', 'Dominate']);
  for (const id of ['orthodox', 'defensive', 'aggressive', 'chaotic', 'gimmicky', 'dominate']) {
    assert.equal(normalizeMode(id), id);
  }
  assert.equal(normalizeMode('solid'), 'defensive');
  assert.equal(normalizeMode('unknown'), DEFAULT_MODE);
  assert.equal(AGGRESSIVE.maxLossCp, 50);
  assert.equal(DEFENSIVE.maxLossCp, 50);
  assert.equal(CHAOTIC.maxLossCp, 65);
  assert.equal(DOMINATE.maxLossCp, 50);
  assert.equal(DOMINATE.dominateWinFloorCp, 350);
  assert.equal(DOMINATE.dominateCandFloorCp, 300);

  // Storage & controller backwards-compatible migration: 'solid' -> 'defensive'
  assert.equal(await loadMode({ get: async () => ({ [MODE_KEY]: 'solid' }) }), 'defensive');
  const ctrl = createSuggestionController({ mode: 'solid' });
  assert.equal(ctrl.getMode(), 'defensive');
  ctrl.setMode('chaotic');
  assert.equal(ctrl.getMode(), 'chaotic');
  ctrl.setMode('solid');
  assert.equal(ctrl.getMode(), 'defensive');
});

test('aggressiveScore, merged defensiveScore, and chaoticScore reward their respective themes and penalize antitheses', () => {
  const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const italianBlk = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 4 4';
  const castlePos = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5';
  const attackedQ = 'r1bqkbnr/pppp1ppp/2n5/8/3QP3/8/PPPP1PPP/RNB1KBNR w KQkq - 0 4';
  const defendN = '4k3/8/8/4r3/4N3/8/3P4/4K3 w - - 0 20';
  const tradePos = '4k3/8/8/3n4/2B5/8/8/4K3 w - - 0 30';

  // Aggressive: checks/captures/king-zone attacks beat quiet moves; works for Black; null on invalid
  assert.ok(aggressiveScore(italian, 'c4f7').score > aggressiveScore(italian, 'd2d3').score);
  assert.ok(aggressiveScore(italian, 'f3g5').score > aggressiveScore(italian, 'a2a3').score);
  assert.ok(aggressiveScore(italianBlk, 'c5f2').score > aggressiveScore(italianBlk, 'h7h6').score);
  assert.equal(aggressiveScore(italian, 'zz'), null);

  // Merged Defensive (king safety + Solid safe development, simplification when ahead, avoiding rim/weak lunges)
  assert.equal(defensiveScore(italian, 'e1g1').idea, 'castle-safety');
  assert.ok(defensiveScore(italian, 'e1g1').score > defensiveScore(italian, 'f3g5').score);
  assert.ok(defensiveScore(attackedQ, 'd4d1').tags.includes('save-piece'));
  assert.ok(defensiveScore(attackedQ, 'd4d1').score > defensiveScore(attackedQ, 'a2a3').score);
  assert.ok(defensiveScore(defendN, 'd2d3').tags.includes('defend-piece'));
  assert.ok(defensiveScore(castlePos, 'a2a3').tags.includes('prophylaxis'));
  assert.ok(defensiveScore(castlePos, 'f2f4').score < defensiveScore(castlePos, 'e1g1').score);
  assert.ok(defensiveScore(italian, 'b1c3').tags.includes('safe-development'));
  assert.ok(defensiveScore(italian, 'b1c3').score > defensiveScore(italian, 'b1a3').score);
  const simpAhead = defensiveScore(tradePos, 'c4d5', { topEvalCp: 150 });
  const simpBehind = defensiveScore(tradePos, 'c4d5', { topEvalCp: -150 });
  assert.ok(simpAhead.tags.includes('simplify'));
  assert.ok(!simpBehind.tags.includes('simplify'));
  assert.ok(simpAhead.score > simpBehind.score);
  assert.equal(defensiveScore(italian, 'zz'), null);

  // Chaotic: multi-threats, forks, pins, discovered checks, planted mate, tension, White/Black symmetry; penalize dull equal queen trade
  const forkW = 'r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1';
  const forkB = '4k3/8/8/8/1n6/8/8/R3K3 b - - 0 1';
  const pinPos = '4k3/4n3/8/8/8/8/3R4/4K3 w - - 0 1';
  const discCheckPos = '4k3/8/8/8/4B3/4R3/8/4K3 w - - 0 1';
  const scholarMateThreatPos = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3';
  const dullQTradePos = '3qk3/8/8/8/8/8/8/3QK3 w - - 0 1';
  const freeQPos = '3q2k1/8/8/8/8/8/8/3QK3 w - - 0 1';

  const sForkW = chaoticScore(forkW, 'b5c7');
  const sForkB = chaoticScore(forkB, 'b4c2');
  assert.ok(sForkW.tags.includes('chaotic-fork') && sForkW.tags.includes('multi-threat'));
  assert.equal(sForkB.score, sForkW.score, 'Chaotic maintains exact White/Black symmetry');
  assert.ok(sForkW.score > chaoticScore(forkW, 'b5a3').score);

  const sPin = chaoticScore(pinPos, 'd2e2');
  assert.ok(sPin.tags.includes('chaotic-pin') && sPin.score > chaoticScore(pinPos, 'e1d1').score);

  const sDisc = chaoticScore(discCheckPos, 'e4d5');
  assert.ok(sDisc.tags.includes('king-chaos') && sDisc.score >= 5);

  const sMateThreat = chaoticScore(scholarMateThreatPos, 'd1h5');
  assert.ok(sMateThreat.tags.includes('king-chaos') && sMateThreat.score >= 4);

  const sDullQ = chaoticScore(dullQTradePos, 'd1d8');
  const sFreeQ = chaoticScore(freeQPos, 'd1d8');
  assert.ok(sDullQ.score < 0, `dull equal queen trade penalized (${sDullQ.score})`);
  assert.ok(sFreeQ.score > 0 && sFreeQ.score > sDullQ.score);

  // QA repro 1: immediately recapturable dull Q trade (d1d8) must not score forks/pins from doomed d8
  const dullQMultiFen = 'r1bqk3/5ppp/8/8/8/8/5PPP/3QK3 w - - 0 1';
  const sDullQMulti = chaoticScore(dullQMultiFen, 'd1d8');
  assert.ok(sDullQMulti.score < 0 && sDullQMulti.tags.length === 0, `doomed d1d8 scored ${JSON.stringify(sDullQMulti)}`);
  assert.equal(uci(selectChaotic(res([line('e1d2', 40, 1), line('d1d8', 20, 2)], dullQMultiFen), dullQMultiFen)), 'e1d2');

  // QA repro 2: equal rook trade with check (Rd1xd8+) must not score phantom check/fork/king-ring chaos
  const dullRookCheckFen = 'r2rk3/5ppp/8/8/8/8/5PPP/R2R2K1 w - - 0 1';
  const sDullRCheck = chaoticScore(dullRookCheckFen, 'd1d8');
  assert.ok(sDullRCheck.score < 0, `doomed Rd1xd8+ must be penalized, got ${JSON.stringify(sDullRCheck)}`);
  assert.equal(uci(selectChaotic(res([line('h2h4', 79, 1), line('d1d8', 65, 2)], dullRookCheckFen), dullRookCheckFen)), 'h2h4');

  // QA repro 3: defended adjacent checking slider skewering K -> Q emits chaotic-pin; undefended does not
  const defKingSkewerFen = '2q5/8/2k5/8/1P6/8/2R5/4K3 w - - 0 1';
  const undefKingSkewerFen = '2q5/8/2k5/8/8/8/2R5/4K3 w - - 0 1';
  const sDefSkewer = chaoticScore(defKingSkewerFen, 'c2c5');
  const sUndefSkewer = chaoticScore(undefKingSkewerFen, 'c2c5');
  assert.ok(sDefSkewer.tags.includes('chaotic-pin') && sDefSkewer.tags.includes('king-chaos'),
    `defended Rc2-c5+ skewer missed chaotic-pin: ${JSON.stringify(sDefSkewer)}`);
  assert.ok(!sUndefSkewer.tags.includes('chaotic-pin') && sUndefSkewer.score <= 0);

  assert.equal(chaoticScore('badfen', 'e2e4'), null);
  assert.equal(chaoticScore(START, 'e1g1'), null); // illegal move -> null
  assert.ok(chaoticScore(italian, 'e1g1').score < 0);
});

test('6-vibe selection guardrails: 65cp Chaotic / 50cp budgets, +-300 cp decisive boundary, mate & single-move fallbacks, tie-breaks', () => {
  const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const forkW = 'r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1';

  // 60cp loss rejected by aggressive/defensive/gimmicky (<=50) & accepted by chaotic (<=65); 66cp rejected by chaotic
  const r60 = res([line('e1d1', 60, 1), line('b5c7', 0, 2)], forkW);
  const ch60 = selectChaotic(r60, forkW);
  assert.equal(ch60.fallback, false);
  assert.equal(ch60.effectiveMode, 'chaotic');
  assert.equal(uci(ch60), 'b5c7');
  assert.equal(ch60.lossCp, 60);

  assert.equal(uci(selectChaotic(res([line('e1d1', 65, 1), line('b5c7', 0, 2)], forkW), forkW)), 'b5c7');
  const ch66 = selectChaotic(res([line('e1d1', 66, 1), line('b5c7', 0, 2)], forkW), forkW);
  assert.equal(ch66.fallback, true);
  assert.equal(ch66.fallbackReason, 'no-sound-alternative');
  assert.equal(ch66.effectiveMode, 'orthodox');
  assert.equal(uci(ch66), 'e1d1');

  // 45cp loss allowed by aggressive/defensive/gimmicky (<=50)
  const r45 = res([
    line('d2d3', 30, 1),
    line('f3g5', -15, 2), // loss 45 (aggressive & chaotic)
    line('e1g1', -15, 3), // loss 45 (defensive)
    line('a2a4', -15, 4), // loss 45 (gimmicky)
  ], italian);
  assert.equal(uci(selectAggressive(r45, italian)), 'f3g5');
  assert.equal(uci(selectDefensive(r45, italian)), 'e1g1');
  assert.equal(uci(selectGimmicky(r45, italian)), 'a2a4');

  // Merged Defensive picks solid/castle within budget over edge push
  const r35 = res([line('h2h3', 35, 1), line('e1g1', 5, 2)], italian);
  const defPick = selectDefensive(r35, italian);
  assert.equal(defPick.fallback, false);
  assert.equal(defPick.effectiveMode, 'defensive');
  assert.equal(uci(defPick), 'e1g1');

  // Never cross +300cp winning or -300cp losing decisive boundaries (incl. Chaotic!)
  const rWin = res([line('d2d3', 320, 1), line('f3g5', 285, 2), line('e1g1', 285, 3)], italian);
  assert.equal(selectAggressive(rWin, italian).fallback, true);
  assert.equal(selectDefensive(rWin, italian).fallbackReason, 'no-sound-alternative');
  assert.equal(selectChaotic(rWin, italian).fallbackReason, 'no-sound-alternative');

  const rHold = res([line('d2d3', -280, 1), line('f3g5', -310, 2), line('e1g1', -310, 3)], italian);
  assert.equal(selectDefensive(rHold, italian).fallback, true);
  assert.equal(selectChaotic(rHold, italian).fallbackReason, 'no-sound-alternative');

  // Forced mate (with no queen-promo/passed-pawn candidate) -> fallbackReason 'forced-mate' for all non-orthodox vibes
  const rMate = res([{ best: mv('c4f7'), evalCp: null, mate: 2, pv: ['c4f7'], multipv: 1 }, line('d2d3', 50, 2)], italian);
  for (const mode of ['defensive', 'aggressive', 'chaotic', 'gimmicky', 'dominate']) {
    const s = applyMode(mode, rMate, italian);
    assert.equal(s.fallback, true);
    assert.equal(s.fallbackReason, 'forced-mate');
    assert.equal(s.effectiveMode, 'orthodox');
    assert.equal(uci(s), 'c4f7');
  }

  // Single legal move -> fallbackReason 'single-move'
  const oneLegal = 'k7/8/1K6/2R5/8/8/8/8 b - - 0 1';
  const rOne = res([line('a8a7', -900, 1)], oneLegal);
  for (const mode of ['defensive', 'aggressive', 'chaotic', 'gimmicky', 'dominate']) {
    const s = applyMode(mode, rOne, oneLegal);
    assert.equal(s.fallback, true);
    assert.equal(s.fallbackReason, 'single-move');
    assert.equal(uci(s), 'a8a7');
  }

  // Deterministic tie-breaks: smaller lossCp beats larger lossCp; equal score & equal lossCp -> lexicographic uci
  const sym = '4k3/8/8/8/8/8/P6P/4K3 w - - 0 30';
  assert.equal(defensiveScore(sym, 'a2a3').score, defensiveScore(sym, 'h2h3').score);
  assert.ok(defensiveScore(sym, 'a2a3').score >= DEFENSIVE.minScore);
  const rTieLoss = res([line('e1d1', 10, 1), line('a2a3', -10, 2), line('h2h3', -5, 3)], sym);
  assert.equal(uci(selectDefensive(rTieLoss, sym)), 'h2h3', 'smaller lossCp breaks score tie');
  const rTieLex = res([line('e1d1', 10, 1), line('h2h3', -5, 2), line('a2a3', -5, 3)], sym);
  assert.equal(uci(selectDefensive(rTieLex, sym)), 'a2a3', 'lexicographic UCI breaks equal score+loss tie');
});

test('regression: non-finite evalCp (NaN/Infinity/-Infinity) never bypasses guardrails and defensiveScore/chaoticScore/dominateScore handle invalid opts', () => {
  const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  assert.doesNotThrow(() => defensiveScore(italian, 'b1c3', null));
  assert.ok(defensiveScore(italian, 'b1c3', null).score > 0);
  assert.doesNotThrow(() => defensiveScore(italian, 'b1c3', { topEvalCp: NaN }));
  assert.doesNotThrow(() => chaoticScore(italian, null));
  assert.equal(chaoticScore(italian, null), null);
  assert.doesNotThrow(() => dominateScore(italian, 'b1c3', null));
  assert.doesNotThrow(() => dominateScore(null, 'e2e4'));
  assert.equal(dominateScore(null, 'e2e4'), null);
  assert.equal(dominateScore('garbage', 'e2e4'), null);

  // 1) Candidate with NaN evalCp is skipped, never selected
  const candNan = res([line('d2d3', 30, 1), line('f3g5', NaN, 2), line('a2a4', NaN, 3)], italian);
  const s1 = applyMode('gimmicky', candNan, italian);
  assert.equal(s1.fallback, true);
  assert.equal(s1.effectiveMode, 'orthodox');
  assert.equal(uci(s1), 'd2d3');
  assert.equal(applyMode('chaotic', candNan, italian).fallback, true);
  assert.equal(applyMode('dominate', res([line('d2d3', 600, 1), line('e7e8q', NaN, 2)], '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1'), '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1').fallback, true);

  // 2) Top line with NaN evalCp must not promote a -900cp blunder line
  const topNan = res([line('d2d3', NaN, 1), line('f3g5', -900, 2)], italian);
  const s2 = applyMode('chaotic', topNan, italian);
  assert.equal(s2.fallback, true);
  assert.equal(s2.fallbackReason, 'no-alternatives');
  assert.equal(s2.effectiveMode, 'orthodox');
  assert.equal(uci(s2), 'd2d3');
  assert.equal(applyMode('dominate', topNan, italian).fallbackReason, 'no-alternatives');

  // 3) Candidate with Infinity / -Infinity is skipped
  const candInf = res([line('d2d3', 30, 1), line('f3g5', Infinity, 2), line('e1g1', -Infinity, 3)], italian);
  assert.equal(applyMode('aggressive', candInf, italian).fallback, true);
  assert.equal(applyMode('defensive', candInf, italian).fallback, true);
  assert.equal(applyMode('chaotic', candInf, italian).fallback, true);
  assert.equal(applyMode('dominate', candInf, italian).fallback, true);
});

// ---------- Dominate mode unit tests ----------
test('dominateScore: Queen promotion, passed/7th-rank pawns, material captures, blocker clearing, and Black symmetry', () => {
  // Queen promotion >> underpromotion and non-promotion
  const promoW = '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1';
  const qW = dominateScore(promoW, 'e7e8q');
  const rW = dominateScore(promoW, 'e7e8r');
  const bW = dominateScore(promoW, 'e7e8b');
  const nW = dominateScore(promoW, 'e7e8n');
  assert.equal(qW.idea, 'queen-promotion');
  assert.ok(qW.score >= 10);
  assert.ok(qW.score > rW.score && qW.score > bW.score && qW.score > nW.score);

  // Black mirror symmetry for promotion
  const promoB = '8/6k1/8/8/8/8/4p1K1/8 b - - 0 1';
  const qB = dominateScore(promoB, 'e2e1q');
  const nB = dominateScore(promoB, 'e2e1n');
  assert.equal(qB.idea, 'queen-promotion');
  assert.equal(qB.score, qW.score);
  assert.ok(qB.score > nB.score);

  // Passed pawn reaching 7th rank (+8) > non-passed 7th rank (+6) > passed 6th (+5) > passed 4th/5th (+4)
  const w7Passed = '4k3/8/P7/8/8/8/8/4K3 w - - 0 1';
  const w7BlockedSide = '4k3/1p6/P7/8/8/8/8/4K3 w - - 0 1';
  const b7Passed = '4k3/8/8/8/8/p7/8/4K3 b - - 0 1';
  const s7p = dominateScore(w7Passed, 'a6a7');
  const s7np = dominateScore(w7BlockedSide, 'a6a7');
  const s7b = dominateScore(b7Passed, 'a3a2');
  assert.equal(s7p.idea, 'pawn-queening');
  assert.equal(s7np.idea, 'pawn-queening');
  assert.equal(s7b.idea, 'pawn-queening');
  assert.ok(s7p.score > s7np.score);
  assert.equal(s7p.score, s7b.score);

  const passed6 = '4k3/8/8/P7/8/8/8/4K3 w - - 0 1';
  const passed4 = '4k3/8/8/8/8/8/P7/4K3 w - - 0 1';
  assert.equal(dominateScore(passed6, 'a5a6').idea, 'passed-pawn-push');
  assert.equal(dominateScore(passed4, 'a2a4').idea, 'passed-pawn-push');
  assert.ok(s7p.score > dominateScore(passed6, 'a5a6').score);
  assert.ok(dominateScore(passed6, 'a5a6').score > dominateScore(passed4, 'a2a4').score);

  // Material-winning capture and clearing blocker in front of passed pawn
  const capFree = '4k3/8/8/3b4/8/8/3R4/4K3 w - - 0 1';
  const sCap = dominateScore(capFree, 'd2d5');
  assert.equal(sCap.idea, 'material-crush');
  assert.ok(sCap.score >= 4);

  const clearBlocker = 'k7/4n2R/4P3/8/8/8/8/4K3 w - - 0 1';
  const clearNoPawn = 'k7/4n2R/8/8/8/8/8/4K3 w - - 0 1';
  assert.ok(dominateScore(clearBlocker, 'h7e7').score >= dominateScore(clearNoPawn, 'h7e7').score);
  assert.equal(dominateScore(clearBlocker, 'h7e7').idea, 'material-crush');

  // Moving friendly piece out of a passed pawn's path (+2) / attacking a blocker (+2)
  const moveOutOfWay = '4k3/4N3/4P3/8/8/8/8/4K3 w - - 0 1';
  assert.ok(dominateScore(moveOutOfWay, 'e7g6').score >= 2);
  const atkBlocker = '6k1/4n3/4P3/8/8/8/R7/4K3 w - - 0 1';
  assert.equal(dominateScore(atkBlocker, 'a2a7').idea, 'material-crush');
  assert.ok(dominateScore(atkBlocker, 'a2a7').score >= 2);

  // Prototype keys & invalid moves
  assert.equal(dominateScore(START, '__proto__'), null);
  assert.equal(dominateScore(START, 'e7e5'), null);
});

test('selectDominate: close-position soundness, winning queen-promo/passed-pawn override, stalemate & counter-mate rejection, Black symmetry', () => {
  // 1. Close/equal position (< +500 cp): enforces maxLossCp=50 and decisiveCp=300
  const closePos = '4k3/8/8/3p4/4P3/8/P7/4K3 w - - 0 1';
  // Quiet rank-1 Ke1-d2 (+30 cp), passed/capture e4d5 (+10 cp, loss 20 <= 50) -> picks e4d5
  const rCloseOk = res([line('e1d2', 30, 1), line('e4d5', 10, 2)], closePos);
  const pickClose = selectDominate(rCloseOk, closePos);
  assert.equal(pickClose.fallback, false);
  assert.equal(pickClose.effectiveMode, 'dominate');
  assert.equal(uci(pickClose), 'e4d5');

  // Loss 51 cp rejected in close position
  const rCloseTooMuch = res([line('e1d2', 30, 1), line('e4d5', -21, 2)], closePos);
  const fbClose = selectDominate(rCloseTooMuch, closePos);
  assert.equal(fbClose.fallback, true);
  assert.equal(fbClose.fallbackReason, 'no-sound-alternative');
  assert.equal(uci(fbClose), 'e1d2');

  // Decisive 300 cp boundary enforced when top < 500
  const rDecisive = res([line('e1d2', 320, 1), line('e4d5', 290, 2)], closePos);
  assert.equal(selectDominate(rDecisive, closePos).fallback, true);

  // 2. Decisively winning (>= +500 cp or forced mate): prefers Queen promotion over mate-in-1 / +850 cp top line when still >= +500 / mate > 0
  const winPromoFen = '2b3k1/P1p2ppp/8/8/8/8/4QPPP/6K1 w - - 0 1';
  const rMateVsPromo = res([
    line('e2e8', null, 1, { mate: 1 }),
    line('a7a8q', 1200, 2),
  ], winPromoFen);
  const pickPromo = selectDominate(rMateVsPromo, winPromoFen);
  assert.equal(pickPromo.fallback, false);
  assert.equal(pickPromo.effectiveMode, 'dominate');
  assert.equal(uci(pickPromo), 'a7a8q');
  assert.equal(pickPromo.idea, 'queen-promotion');
  assert.equal(pickPromo.suppressMate, true);

  // Also preserves mate > 0 when Queen promotion gives forced mate (> 1) while suppressing mate UI while targets remain
  const rMateVsPromoMate = res([
    line('e2e8', null, 1, { mate: 1 }),
    line('a7a8q', null, 2, { mate: 3 }),
  ], winPromoFen);
  const pickPromoMate = selectDominate(rMateVsPromoMate, winPromoFen);
  assert.equal(pickPromoMate.fallback, false);
  assert.equal(uci(pickPromoMate), 'a7a8q');
  assert.equal(pickPromoMate.mate, 3);
  assert.equal(pickPromoMate.suppressMate, true);

  // Passed 7th-rank pawn push allowed when >= 500 cp even with >50 cp gap from top
  const passed7Fen = '6k1/5p2/P7/8/8/8/1Q4K1/8 w - - 0 1';
  const rPassedWin = res([
    line('b2b7', 950, 1),
    line('a6a7', 650, 2), // loss 300 > 50, but top >= 500 and cand >= 500
  ], passed7Fen);
  const pickPassed = selectDominate(rPassedWin, passed7Fen);
  assert.equal(pickPassed.fallback, false);
  assert.equal(uci(pickPassed), 'a6a7');
  assert.equal(pickPassed.idea, 'pawn-queening');
  assert.equal(pickPassed.suppressMate, true);

  // 450 cp candidate (>= 300 cp floor) accepted, while dropping below 300 cp (< dominateCandFloorCp) -> REJECTED!
  const rAccept450 = res([
    line('b2b7', 950, 1),
    line('a6a7', 450, 2),
  ], passed7Fen);
  const pick450 = selectDominate(rAccept450, passed7Fen);
  assert.equal(pick450.fallback, false);
  assert.equal(uci(pick450), 'a6a7');

  const rDropBelow300 = res([
    line('b2b7', 950, 1),
    line('a6a7', 250, 2),
  ], passed7Fen);
  assert.equal(selectDominate(rDropBelow300, passed7Fen).fallback, true);

  // 3. Stalemate & counter-mate rejections (both evalCp === 0, mate <= 0, AND actual board stalemate!)
  const stalemateTrapFen = '8/P4K1k/4Q3/8/8/8/8/8 w - - 0 1';
  // a7a8q on stalemateTrapFen is ACTUAL stalemate on board! Rejected even if mocked with evalCp: 900 or evalCp: 0!
  const rStalemateZero = res([
    line('e6g6', null, 1, { mate: 1 }),
    line('a7a8q', 0, 2),
  ], stalemateTrapFen);
  const fbStale1 = selectDominate(rStalemateZero, stalemateTrapFen);
  assert.equal(fbStale1.fallback, true);
  assert.equal(fbStale1.fallbackReason, 'forced-mate');
  assert.equal(uci(fbStale1), 'e6g6');

  const rStalemateMisScored = res([
    line('e6g6', null, 1, { mate: 1 }),
    line('a7a8q', 900, 2), // board check still catches stalemate!
  ], stalemateTrapFen);
  const noStaleOrMatePick = selectDominate(rStalemateMisScored, stalemateTrapFen);
  assert.notEqual(uci(noStaleOrMatePick), 'a7a8q');
  assert.notEqual(uci(noStaleOrMatePick), 'e6g6');
  assert.equal(noStaleOrMatePick.fallback, false);
  assert.equal(noStaleOrMatePick.suppressMate, true);
  assert.ok(legalMoves(applyMove(stalemateTrapFen, uci(noStaleOrMatePick))).length > 0);

  // Counter-mate (mate <= 0) rejected
  const rCounterMate = res([
    line('e2e8', null, 1, { mate: 1 }),
    line('a7a8q', null, 2, { mate: -1 }),
    line('a7a8r', null, 3, { mate: 0 }),
  ], winPromoFen);
  assert.equal(selectDominate(rCounterMate, winPromoFen).fallback, true);

  // Deterministic tie-breaks in winning position (score desc -> lossCp asc -> uci asc)
  const twoPromosFen = '6k1/P6P/8/8/8/8/4Q1K1/8 w - - 0 1';
  const rTiePromo = res([
    line('e2e8', 1500, 1),
    line('h7h8q', 1350, 2),
    line('a7a8q', 1400, 3), // smaller loss
  ], twoPromosFen);
  assert.equal(uci(selectDominate(rTiePromo, twoPromosFen)), 'a7a8q');
  const rTieLexPromo = res([
    line('e2e8', 1500, 1),
    line('h7h8q', 1400, 2),
    line('a7a8q', 1400, 3), // equal score + equal loss -> lexicographic 'a7a8q'
  ], twoPromosFen);
  assert.equal(uci(selectDominate(rTieLexPromo, twoPromosFen)), 'a7a8q');

  // Black-to-move mirror symmetry in Dominate selection + KO fallback note
  const blackWinFen = '6k1/4qppp/8/8/8/8/p1P2PPP/2B3K1 b - - 0 1';
  const rBlack = res([line('e7e1', null, 1, { mate: 1 }), line('a2a1q', 1200, 2)], blackWinFen);
  const pickBlack = selectDominate(rBlack, blackWinFen);
  assert.equal(pickBlack.fallback, false);
  assert.equal(uci(pickBlack), 'a2a1q');
  assert.equal(pickBlack.idea, 'queen-promotion');
  assert.equal(pickBlack.suppressMate, true);

  const rKoFb = applyMode('dominate', res([line('e1d2', 30, 1), line('a1b1', 20, 2)], closePos), closePos, { lang: 'ko' });
  assert.equal(rKoFb.fallback, true);
  assert.match(rKoFb.note, /압도/);
});

test('hasDominationTargets detects remaining enemy non-king pieces or friendly pawns', () => {
  // Remaining enemy pawns or minor/major pieces -> true
  assert.equal(hasDominationTargets('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'), true);
  assert.equal(hasDominationTargets('6k1/4n3/8/8/8/8/8/4Q2K w - - 0 1'), true);
  // Lone enemy king, but friendly side still has a pawn to promote -> true
  assert.equal(hasDominationTargets('6k1/8/8/8/8/8/P7/4Q2K w - - 0 1'), true);
  // Lone enemy king + 0 friendly pawns (White to move) -> false
  assert.equal(hasDominationTargets('6k1/8/6K1/8/8/8/8/R7 w - - 0 1'), false);
  // Black-to-move symmetry
  assert.equal(hasDominationTargets('6k1/p7/8/8/8/8/8/4q2K b - - 0 1'), true);
  assert.equal(hasDominationTargets('6k1/8/8/8/8/8/P7/4q2K b - - 0 1'), true);
  assert.equal(hasDominationTargets('6k1/8/8/8/8/8/8/4q2K b - - 0 1'), false);
  // Invalid FENs -> false
  assert.equal(hasDominationTargets(''), false);
  assert.equal(hasDominationTargets(null), false);
  assert.equal(hasDominationTargets(undefined), false);
  assert.equal(hasDominationTargets('not-a-valid-fen'), false);
});

test('selectDominate avoids mate-in-1 when targets remain, falls back across legal moves if all MultiPV mate-in-1, and mates on cleared board', () => {
  // 1. Even if both rank-1 AND Queen promo deliver immediate mate-in-1 (e.g. a7a8q#), avoids mate-in-1 while targets remain
  const bothMateFen = '6k1/P1p2ppp/8/8/8/8/4QPPP/6K1 w - - 0 1';
  const rBothMate = res([
    line('e2e8', null, 1, { mate: 1 }),
    line('a7a8q', null, 2, { mate: 1 }),
  ], bothMateFen);
  const pickNoMatePromo = selectDominate(rBothMate, bothMateFen);
  assert.equal(pickNoMatePromo.fallback, false);
  assert.equal(pickNoMatePromo.suppressMate, true);
  assert.equal(pickNoMatePromo.mate, null);
  assert.notEqual(uci(pickNoMatePromo), 'e2e8');
  assert.notEqual(uci(pickNoMatePromo), 'a7a8q');
  assert.match(uci(pickNoMatePromo), /^[fgh]2[fgh][34]$/);
  assert.ok(pickNoMatePromo.evalCp >= 500);

  // 2. Winning MultiPV priority: Queen promo > safe enemy capture > friendly pawn push > other non-mate move > mate-in-1
  const prefFen = '2b3k1/Pp3ppp/8/3n4/8/8/3RQPPP/6K1 w - - 0 1';
  const pickPrefPromo = selectDominate(res([
    line('e2e8', null, 1, { mate: 1 }),
    line('a7a8q', 1500, 2),
    line('d2d5', 1300, 3),
    line('f2f4', 1000, 4),
    line('g1f1', 950, 5),
  ], prefFen), prefFen);
  assert.equal(uci(pickPrefPromo), 'a7a8q');
  assert.equal(pickPrefPromo.suppressMate, true);

  const pickPrefCap = selectDominate(res([
    line('e2e8', null, 1, { mate: 1 }),
    line('d2d5', 1300, 2),
    line('f2f4', 1000, 3),
    line('g1f1', 950, 4),
  ], prefFen), prefFen);
  assert.equal(uci(pickPrefCap), 'd2d5');
  assert.equal(pickPrefCap.suppressMate, true);

  const pickPrefPawn = selectDominate(res([
    line('e2e8', null, 1, { mate: 1 }),
    line('f2f4', 1000, 2),
    line('g1f1', 950, 3),
  ], prefFen), prefFen);
  assert.equal(uci(pickPrefPawn), 'f2f4');
  assert.equal(pickPrefPawn.suppressMate, true);

  const pickPrefStrictPromo = selectDominate(res([
    line('e2e8', null, 1, { mate: 1 }),
    line('g1f1', 950, 2),
  ], prefFen), prefFen);
  assert.equal(uci(pickPrefStrictPromo), 'a7a8q');
  assert.equal(pickPrefStrictPromo.fallback, false);
  assert.equal(pickPrefStrictPromo.suppressMate, true);

  // When no promotion, safe capture, or pawn push exists, Dominate still prefers quiet non-mate over mate-in-1
  const quietPrefFen = '2b3k1/8/8/8/8/8/3RQ3/6K1 w - - 0 1';
  const pickPrefQuiet = selectDominate(res([
    line('e2e8', null, 1, { mate: 1 }),
    line('g1f1', 950, 2),
  ], quietPrefFen), quietPrefFen);
  assert.equal(uci(pickPrefQuiet), 'g1f1');
  assert.equal(pickPrefQuiet.suppressMate, true);

  // 3. All MultiPV lines are mate-in-1 -> legalMoves scan picks safe Queen promo / safe capture / safe pawn push without stalemate or blunders
  const allMateCapFen = '6k1/1p3ppp/4Q3/8/8/8/PQQQ2K1/Q7 w - - 0 1';
  const rAllMateCap = res([
    line('b2g7', null, 1, { mate: 1 }),
    line('e6c8', null, 2, { mate: 1 }),
    line('e6e8', null, 3, { mate: 1 }),
    line('c2c8', null, 4, { mate: 1 }),
    line('d2d8', null, 5, { mate: 1 }),
  ], allMateCapFen);
  const pickAllCap = selectDominate(rAllMateCap, allMateCapFen);
  assert.equal(pickAllCap.fallback, false);
  assert.equal(pickAllCap.suppressMate, true);
  assert.equal(pickAllCap.mate, null);
  assert.ok(pickAllCap.evalCp >= 500);
  assert.equal(uci(pickAllCap), 'b2b7');

  const allMatePromoFen = '2b3k1/P4ppp/4Q3/8/8/8/1QQQ2K1/Q7 w - - 0 1';
  const pickAllPromo = selectDominate(res([
    line('e6e8', null, 1, { mate: 1 }),
    line('b2g7', null, 2, { mate: 1 }),
    line('d2d8', null, 3, { mate: 1 }),
  ], allMatePromoFen), allMatePromoFen);
  assert.equal(pickAllPromo.fallback, false);
  assert.equal(pickAllPromo.suppressMate, true);
  assert.equal(uci(pickAllPromo), 'a7a8q');
  assert.equal(pickAllPromo.idea, 'queen-promotion');

  const allMatePawnFen = '6k1/p4ppp/4Q3/8/8/8/PQQQ2K1/8 w - - 0 1';
  const pickAllPawn = selectDominate(res([
    line('e6e8', null, 1, { mate: 1 }),
    line('e6c8', null, 2, { mate: 1 }),
    line('c2c8', null, 3, { mate: 1 }),
    line('d2d8', null, 4, { mate: 1 }),
    line('b2b8', null, 5, { mate: 1 }),
  ], allMatePawnFen), allMatePawnFen);
  assert.equal(pickAllPawn.fallback, false);
  assert.equal(pickAllPawn.suppressMate, true);
  assert.equal(uci(pickAllPawn), 'a2a4');

  // Safety checks inside all-mate-in-1 fallback:
  // (a) Never plays stalemating a7a8q or immediate M1 e6g6 when safe non-mating piece moves exist; still picks b2b4 if safe pawn exists
  const stalemateOnlyPromoFen = '8/P4K1k/4Q3/8/8/8/8/8 w - - 0 1';
  const pickQuietOverStaleAndMate = selectDominate(res([line('e6g6', null, 1, { mate: 1 })], stalemateOnlyPromoFen), stalemateOnlyPromoFen);
  assert.notEqual(uci(pickQuietOverStaleAndMate), 'a7a8q');
  assert.notEqual(uci(pickQuietOverStaleAndMate), 'e6g6');
  assert.equal(pickQuietOverStaleAndMate.fallback, false);
  assert.equal(pickQuietOverStaleAndMate.suppressMate, true);
  assert.equal(pickQuietOverStaleAndMate.mate, null);
  assert.ok(!moveFacts(stalemateOnlyPromoFen, uci(pickQuietOverStaleAndMate))?.mate);
  assert.ok(legalMoves(applyMove(stalemateOnlyPromoFen, uci(pickQuietOverStaleAndMate))).length > 0);

  const stalemateWithPawnFen = '8/P4K1k/4Q3/8/8/8/1P6/8 w - - 0 1';
  const pickNoStale = selectDominate(res([
    line('e6g6', null, 1, { mate: 1 }),
    line('e6f5', null, 2, { mate: 2 }),
  ], stalemateWithPawnFen), stalemateWithPawnFen);
  assert.equal(pickNoStale.fallback, false);
  assert.equal(pickNoStale.suppressMate, true);
  assert.notEqual(uci(pickNoStale), 'a7a8q');
  assert.equal(uci(pickNoStale), 'b2b4');

  // (b) Never hangs Q to capture guarded pawn (Rb8 guards b7), picks safe pawn push instead
  const hangingCapFen = '1r4k1/1p3ppp/4Q3/8/8/8/PQQQ2K1/8 w - - 0 1';
  const pickSafeOverHang = selectDominate(res([
    line('e6e8', null, 1, { mate: 1 }),
    line('e6c8', null, 2, { mate: 1 }),
    line('c2c8', null, 3, { mate: 1 }),
    line('d2d8', null, 4, { mate: 1 }),
  ], hangingCapFen), hangingCapFen);
  assert.equal(pickSafeOverHang.fallback, false);
  assert.equal(pickSafeOverHang.suppressMate, true);
  assert.notEqual(uci(pickSafeOverHang), 'b2b7');

  // (c) Never plays passed pawn push (e2) that opens Qa6-f1# opponent mate-in-1; picks non-passed safe pawn (b2b4) instead
  const oppMateTrapFen = '6k1/1p4pp/q1p5/8/8/6RQ/1P1nP1NR/2B4K w - - 0 1';
  const pickAvoidOppMate = selectDominate(res([
    line('h3h7', null, 1, { mate: 1 }),
    line('h3c8', null, 2, { mate: 1 }),
  ], oppMateTrapFen), oppMateTrapFen);
  assert.equal(pickAvoidOppMate.fallback, false);
  assert.equal(pickAvoidOppMate.suppressMate, true);
  assert.equal(pickAvoidOppMate.move.from, 'b2');
  assert.equal(uci(pickAvoidOppMate), 'b2b4');

  // (d) Falls back cleanly to rank-1 mate-in-1 when ONLY mate-in-1 is legal (Qf1xc1# only legal move)
  const onlyMateLegalFen = '2k4p/1R1R4/P7/8/6B1/8/PP6/K1r2Q2 w - - 0 1';
  const pickOnlyMate = selectDominate(res([line('f1c1', null, 1, { mate: 1 })], onlyMateLegalFen), onlyMateLegalFen);
  assert.equal(pickOnlyMate.fallback, true);
  assert.equal(pickOnlyMate.fallbackReason, 'single-move');
  assert.equal(pickOnlyMate.suppressMate, false);
  assert.equal(uci(pickOnlyMate), 'f1c1');
  assert.equal(pickOnlyMate.mate, 1);

  // 4. Lone enemy king + 0 friendly pawns (board cleared): delivers checkmate normally with suppressMate: false
  const clearedFen = '6k1/8/6K1/8/8/8/8/R7 w - - 0 1';
  const pickCleared = selectDominate(res([line('a1a8', null, 1, { mate: 1 })], clearedFen), clearedFen);
  assert.equal(pickCleared.fallback, true);
  assert.equal(pickCleared.fallbackReason, 'forced-mate');
  assert.equal(pickCleared.suppressMate, false);
  assert.equal(uci(pickCleared), 'a1a8');
  assert.equal(pickCleared.mate, 1);

  // 5. PR #71 regressions:
  // (a) suppressMate must be FALSE when getting mated (mate <= 0) or on close/non-winning evaluations
  const matedFen = '6k1/5ppp/8/8/8/8/4rPPP/4R1K1 w - - 0 1';
  const pickMated = selectDominate(res([line('g1f1', null, 1, { mate: -2 })], matedFen), matedFen);
  assert.equal(pickMated.fallback, true);
  assert.equal(pickMated.fallbackReason, 'forced-mate');
  assert.equal(pickMated.mate, -2);
  assert.equal(pickMated.suppressMate, false);
  assert.match(pickMated.note, /Forced mate/i);

  const nonWinClose = '4k3/8/8/3p4/4P3/8/P7/4K3 w - - 0 1';
  const pickCloseNonWin = selectDominate(res([line('e1d2', 30, 1), line('e4d5', 10, 2)], nonWinClose), nonWinClose);
  assert.equal(pickCloseNonWin.suppressMate, false);
  const pickCloseFb = selectDominate(res([line('e1d2', 30, 1), line('e4d5', -25, 2)], nonWinClose), nonWinClose);
  assert.equal(pickCloseFb.fallback, true);
  assert.equal(pickCloseFb.suppressMate, false);

  // (b) Queen promotion strictly outscores any non-promoting pawn capture (ranks 4-7)
  const promoVsCapFen = '6k1/P7/8/3p4/4P3/8/6K1/8 w - - 0 1';
  const sPromo = dominateScore(promoVsCapFen, 'a7a8q', { topEvalCp: 1500, winning: true });
  const sPawnCap = dominateScore(promoVsCapFen, 'e4d5', { topEvalCp: 1500, winning: true });
  assert.ok(sPromo.score >= 30 && sPromo.score > sPawnCap.score, `expected promo (${sPromo.score}) > capture (${sPawnCap.score})`);
  const pickPromoOverPawnCap = selectDominate(res([
    line('a7a8q', 1500, 1),
    line('e4d5', 1200, 2),
  ], promoVsCapFen), promoVsCapFen);
  assert.equal(uci(pickPromoOverPawnCap), 'a7a8q');

  const promoVsEqualTradeFen = '2b3k1/Ppp2ppp/3P4/8/8/8/4Q3/6K1 w - - 0 1';
  const sPromo2 = dominateScore(promoVsEqualTradeFen, 'a7a8q', { winning: true });
  const sEqualTrade = dominateScore(promoVsEqualTradeFen, 'd6c7', { winning: true });
  assert.ok(sPromo2.score > sEqualTrade.score, `expected a7a8q (${sPromo2.score}) > d6c7 (${sEqualTrade.score})`);
  const pickPromoOverEqual = selectDominate(res([
    line('e2e8', null, 1, { mate: 1 }),
    line('d6d7', 1547, 2),
    line('a7a8q', 1334, 3),
    line('d6c7', 985, 4),
  ], promoVsEqualTradeFen), promoVsEqualTradeFen);
  assert.equal(uci(pickPromoOverEqual), 'a7a8q');

  // (c) allLinesMateIn1 rejects moves that abandon defender / hang stationary valuable piece (Q/R/B/N)
  const abandonDefenderFen = '6rk/p4ppp/1b6/8/3N4/Q3P3/7P/R5K1 w - - 0 1';
  const pickKeepDefender = selectDominate(res([
    line('a3a4', null, 1, { mate: 1 }),
    line('a3a5', null, 2, { mate: 1 }),
  ], abandonDefenderFen), abandonDefenderFen);
  assert.equal(pickKeepDefender.fallback, false);
  assert.equal(pickKeepDefender.suppressMate, true);
  assert.notEqual(uci(pickKeepDefender), 'e3e4');
  assert.equal(uci(pickKeepDefender), 'h2h4');

  const qaHangQueenFen = 'n5kr/5ppp/1p2Q3/2p5/3Q4/1QQ1P3/2Q4P/6K1 w - - 0 1';
  const pickQaSafe = selectDominate(res([
    line('d4g7', null, 1, { mate: 1 }),
    line('e6f7', null, 2, { mate: 1 }),
    line('d4d8', null, 3, { mate: 1 }),
    line('e6e8', null, 4, { mate: 1 }),
    line('e6c8', null, 5, { mate: 1 }),
  ], qaHangQueenFen), qaHangQueenFen);
  assert.equal(pickQaSafe.fallback, false);
  assert.equal(pickQaSafe.suppressMate, true);
  assert.notEqual(uci(pickQaSafe), 'e3e4');
  assert.equal(uci(pickQaSafe), 'h2h4');

  // (d) Mate-in-2/3 forced-mate fallback while targets remain suppresses 'Forced mate' note
  const mate3FallbackFen = '1q1r2k1/5ppp/8/8/8/8/4R3/3QR1K1 w - - 0 1';
  const pickMate3Fb = selectDominate(res([
    line('d1d8', null, 1, { mate: 3 }),
    line('d1b3', 275, 2),
    line('d1d2', 243, 3),
  ], mate3FallbackFen), mate3FallbackFen);
  assert.equal(pickMate3Fb.fallback, true);
  assert.equal(pickMate3Fb.fallbackReason, 'forced-mate');
  assert.equal(pickMate3Fb.suppressMate, true);
  assert.equal(pickMate3Fb.note, '');
});

test('Issue #74: Dominate strictly prioritizes Queen promotions, safe captures, and pawn pushes over mate-in-X and activates at >= 350 cp', () => {
  // 1. Mate-in-2/3 where all 5 MultiPV lines are mating checks/king-hunts -> finds Queen promotion via legalMoves
  const m2PromoFen = '2b3k1/P4ppp/8/8/8/8/1P2Q3/6K1 w - - 0 1';
  const m2PromoPick = selectDominate(res([
    line('e2e7', null, 1, { mate: 2 }),
    line('e2e6', null, 2, { mate: 2 }),
    line('e2e5', null, 3, { mate: 2 }),
    line('e2e4', null, 4, { mate: 3 }),
    line('e2d3', null, 5, { mate: 3 }),
  ], m2PromoFen), m2PromoFen);
  assert.equal(uci(m2PromoPick), 'a7a8q');
  assert.equal(m2PromoPick.fallback, false);
  assert.equal(m2PromoPick.suppressMate, true);

  // 2. Top line is a mating capture (mate: 3) while MultiPV omits safe Queen promotion (and a7a8q hangs to Qb8) -> picks safe a7b8q
  const m3PromoCapFen = '1q1r2k1/P4ppp/8/8/8/8/4RPPP/3QR1K1 w - - 0 1';
  const m3PromoCapPick = selectDominate(res([
    line('d1d8', null, 1, { mate: 3 }),
    line('e2e8', null, 2, { mate: 2 }),
    line('d1d7', null, 3, { mate: 3 }),
    line('d1a4', null, 4, { mate: 3 }),
    line('d1c1', null, 5, { mate: 3 }),
  ], m3PromoCapFen), m3PromoCapFen);
  assert.equal(uci(m3PromoCapPick), 'a7b8q');
  assert.equal(m3PromoCapPick.fallback, false);
  assert.equal(m3PromoCapPick.suppressMate, true);
  assert.equal(m3PromoCapPick.idea, 'queen-promotion');

  // 3. Mate-in-2/3 where all 5 MultiPV lines are mate >= 2 (no promotion) -> picks safe enemy capture b2b7 via legalMoves
  const m2CapFen = '6k1/1p3pp1/6p1/8/8/4Q3/1R2Q1K1/8 w - - 0 1';
  const m2CapPick = selectDominate(res([
    line('e3h3', null, 1, { mate: 2 }),
    line('e3g5', null, 2, { mate: 2 }),
    line('e3g3', null, 3, { mate: 2 }),
    line('b2b4', null, 4, { mate: 3 }),
    line('b2c2', null, 5, { mate: 3 }),
  ], m2CapFen), m2CapFen);
  assert.equal(uci(m2CapPick), 'b2b7');
  assert.equal(m2CapPick.fallback, false);
  assert.equal(m2CapPick.suppressMate, true);
  assert.equal(m2CapPick.idea, 'material-crush');

  // 4. Mate-in-2/3 where all 5 MultiPV lines are mate >= 2 (no promo/safe capture) -> picks safe friendly pawn push a2a4
  const m2PawnFen = '6k1/5pp1/6p1/8/8/3Q4/P3Q1K1/8 w - - 0 1';
  const m2PawnPick = selectDominate(res([
    line('e2e8', null, 1, { mate: 2 }),
    line('d3h3', null, 2, { mate: 2 }),
    line('d3f3', null, 3, { mate: 2 }),
    line('d3b1', null, 4, { mate: 3 }),
    line('d3a3', null, 5, { mate: 3 }),
  ], m2PawnFen), m2PawnFen);
  assert.equal(uci(m2PawnPick), 'a2a4');
  assert.equal(m2PawnPick.fallback, false);
  assert.equal(m2PawnPick.suppressMate, true);

  // 5. Equal-exchange SEE=0 capture (e4c5 defended by Rd5) and en-passant double-push trap (a2a4 into b4xa3) are rejected in legalMoves scan
  const seeTrapFen = '4k3/8/8/2nr4/1p2N3/6Q1/P6P/5R1K w - - 0 1';
  const seeTrapPick = selectDominate(res([
    line('f1f8', null, 1, { mate: 2 }),
    line('g3g8', null, 2, { mate: 2 }),
    line('f1f7', null, 3, { mate: 3 }),
  ], seeTrapFen), seeTrapFen);
  // e4c5 is even trade (see=0); a2a3/a2a4 lose to b4xa3 (incl. ep); only safe pawn push is h2h4
  assert.equal(uci(seeTrapPick), 'h2h4');
  assert.equal(seeTrapPick.fallback, false);
  assert.equal(seeTrapPick.suppressMate, true);

  // En passant double-push trap alone: when a2a4 allows b4a3 ep (and a2a3 is attacked by b4), neither is chosen
  const epOnlyFen = '4k3/8/8/8/1p6/8/P4Q2/5RK1 w - - 0 1';
  const epOnlyPick = selectDominate(res([
    line('f2f7', null, 1, { mate: 2 }),
    line('f2f8', null, 2, { mate: 2 }),
  ], epOnlyFen), epOnlyFen);
  assert.notEqual(uci(epOnlyPick), 'a2a4');
  assert.notEqual(uci(epOnlyPick), 'a2a3');
  assert.equal(epOnlyPick.fallback, true);
  assert.equal(epOnlyPick.suppressMate, true);

  // 6. +400 cp threshold (>= 350 win floor, >= 300 candidate floor): minor piece up activates domination even outside maxLossCp=50
  const plus400Fen = '4k3/1p3ppp/8/8/8/4N3/P3P1PP/4K3 w - - 0 1';
  const pickAt400 = selectDominate(res([
    line('e3f5', 400, 1),
    line('e3c4', 395, 2),
    line('a2a4', 315, 3),
  ], plus400Fen), plus400Fen);
  assert.equal(uci(pickAt400), 'a2a4');
  assert.equal(pickAt400.fallback, false);
  assert.equal(pickAt400.suppressMate, true);

  // Candidate below 300 cp candidate floor is rejected and prevents blind legalMoves override when MultiPV tail drops < 300 cp
  const pickRejectSub300 = selectDominate(res([
    line('e3f5', 400, 1),
    line('a2a3', 280, 2),
  ], plus400Fen), plus400Fen);
  assert.notEqual(uci(pickRejectSub300), 'a2a3');
  assert.equal(uci(pickRejectSub300), 'e3f5');
  assert.equal(pickRejectSub300.fallback, true);
  assert.equal(pickRejectSub300.suppressMate, true);

  // With only +3 material (< 5 pawns), quiet MultiPV does NOT blindly scan legalMoves; with +5 material (Rook up), non-mate MultiPV still keeps Stockfish lines while forced-mate MultiPV scans legalMoves to find a2a4
  const pickNoScanUnder5 = selectDominate(res([
    line('e3f5', 400, 1),
    line('e3c4', 395, 2),
  ], plus400Fen), plus400Fen);
  assert.equal(uci(pickNoScanUnder5), 'e3f5');
  assert.equal(pickNoScanUnder5.fallback, true);

  const plus500RookFen = '4k3/1p3ppp/8/8/8/4R3/P3P1PP/4K3 w - - 0 1';
  const pickNoScanNonMate = selectDominate(res([
    line('e3e5', 450, 1),
    line('e3c3', 440, 2),
  ], plus500RookFen), plus500RookFen);
  assert.equal(uci(pickNoScanNonMate), 'e3e5');
  assert.equal(pickNoScanNonMate.fallback, true);

  const pickScanAtPlus5 = selectDominate(res([
    line('e3e7', null, 1, { mate: 3 }),
    line('e3c3', 440, 2),
  ], plus500RookFen), plus500RookFen);
  assert.equal(uci(pickScanAtPlus5), 'a2a4');
  assert.equal(pickScanAtPlus5.fallback, false);
  assert.equal(pickScanAtPlus5.suppressMate, true);

  // Top +320 cp (< 350 win floor) uses close-game guardrails (maxLossCp: 50) and keeps suppressMate: false
  const close320Pick = selectDominate(res([
    line('e3f5', 320, 1),
    line('a2a4', 250, 2),
  ], plus400Fen), plus400Fen);
  assert.equal(close320Pick.suppressMate, false);
  assert.equal(close320Pick.fallback, true);

  // 7. Black-to-move symmetry: mate-in-2 lines omit Black's safe non-mating promotion a2a1q
  const blackM2Fen = '6k1/8/8/8/8/2q5/p3r2N/6K1 b - - 0 1';
  const blackM2Pick = selectDominate(res([
    line('e2e1', null, 1, { mate: 2 }),
    line('c3e1', null, 2, { mate: 2 }),
    line('c3g3', null, 3, { mate: 2 }),
  ], blackM2Fen), blackM2Fen);
  assert.equal(uci(blackM2Pick), 'a2a1q');
  assert.equal(blackM2Pick.fallback, false);
  assert.equal(blackM2Pick.suppressMate, true);

  // 8. hasDominationTargets === false (lone enemy king + 0 friendly pawns) delivers checkmate with suppressMate: false
  const loneKingFen = '6k1/8/6K1/8/8/8/8/R7 w - - 0 1';
  const lonePick = selectDominate(res([
    line('a1a8', null, 1, { mate: 1 }),
    line('a1a2', 9900, 2),
  ], loneKingFen), loneKingFen);
  assert.equal(uci(lonePick), 'a1a8');
  assert.equal(lonePick.suppressMate, false);

  // 9. Getting mated (mate < 0) never sets suppressMate
  const gettingMated = selectDominate(res([
    line('e3f5', null, 1, { mate: -2 }),
    line('a2a4', null, 2, { mate: -1 }),
  ], plus400Fen), plus400Fen);
  assert.equal(gettingMated.suppressMate, false);
});

test('Real Stockfish WASM: Dominate mode promotes pawns / captures enemy pieces without premature mate or stalemate and mates when cleared', { timeout: 120000 }, async () => {
  const e = realEngine();
  try {
    // 1. Mate-in-1 available vs non-mating Queen promotion (Bc8 blocks a8-g8): Dominate picks a7a8q and suppresses mate UI
    const promoNoMateFen = '2b3k1/P1p2ppp/8/8/8/8/4QPPP/6K1 w - - 0 1';
    const rPM = await e.analyze(promoNoMateFen, { depth: 10, multipv: MAX_MULTIPV });
    const sPM = applyMode('dominate', rPM, promoNoMateFen);
    assert.ok(sPM && sPM.move);
    assert.equal(uci(sPM), 'a7a8q', `expected non-mating Queen promotion over e2e8#, got ${uci(sPM)}`);
    assert.equal(sPM.suppressMate, true);
    assert.ok((sPM.evalCp != null && sPM.evalCp >= 500) || (sPM.mate != null && sPM.mate > 0));

    // 2. Mate-in-1 available vs safe capture (Ra1xa7): Dominate picks a1a7 over e2e8#
    const capOverMateFen = '6k1/p4ppp/8/8/8/8/4QPPP/R5K1 w - - 0 1';
    const rCap = await e.analyze(capOverMateFen, { depth: 10, multipv: MAX_MULTIPV });
    const sCap = applyMode('dominate', rCap, capOverMateFen);
    assert.ok(sCap && sCap.move);
    assert.notEqual(uci(sCap), 'e2e8', 'Dominate must avoid e2e8# while enemy pieces remain');
    assert.equal(uci(sCap), 'a1a7', `expected safe capture a1a7 over e2e8#, got ${uci(sCap)}`);
    assert.equal(sCap.suppressMate, true);

    // 3. All 5 Stockfish MultiPV lines are mate-in-1 with enemy pawns remaining -> safe legalMoves fallback capture (b2b7)
    const allM1CapFen = '6k1/1p3ppp/4Q3/8/8/8/PQQQ2K1/Q7 w - - 0 1';
    const rAllM1Cap = await e.analyze(allM1CapFen, { depth: 8, multipv: MAX_MULTIPV });
    assert.equal(rAllM1Cap.lines.every((l) => l.mate === 1), true, 'fixture expects all MultiPV lines to be mate-in-1');
    const sAllM1Cap = applyMode('dominate', rAllM1Cap, allM1CapFen);
    assert.equal(sAllM1Cap.fallback, false);
    assert.equal(sAllM1Cap.suppressMate, true);
    assert.equal(uci(sAllM1Cap), 'b2b7');

    // 4. All 5 Stockfish MultiPV lines are mate-in-1 with friendly pawn left -> safe pawn push (a2a4)
    const allM1PawnFen = '6k1/p4ppp/4Q3/8/8/8/PQQQ2K1/8 w - - 0 1';
    const rAllM1Pawn = await e.analyze(allM1PawnFen, { depth: 8, multipv: MAX_MULTIPV });
    assert.equal(rAllM1Pawn.lines.every((l) => l.mate === 1), true, 'fixture expects all MultiPV lines to be mate-in-1');
    const sAllM1Pawn = applyMode('dominate', rAllM1Pawn, allM1PawnFen);
    assert.equal(sAllM1Pawn.fallback, false);
    assert.equal(sAllM1Pawn.suppressMate, true);
    assert.equal(uci(sAllM1Pawn), 'a2a4');

    // 5. Passed pawn race while ahead: stays decisively winning without stalemate and suppresses mate UI
    const passedRaceFen = '6k1/5p2/P7/8/8/8/1Q4K1/8 w - - 0 1';
    const rPR = await e.analyze(passedRaceFen, { depth: 10, multipv: MAX_MULTIPV });
    const sPR = applyMode('dominate', rPR, passedRaceFen);
    assert.ok(sPR && sPR.move);
    assert.equal(sPR.suppressMate, true);
    assert.ok((sPR.evalCp != null && sPR.evalCp >= 500) || (sPR.mate != null && sPR.mate > 0));

    // 6. Stalemate trap position: a7a8q stalemates Kh7; Dominate must NEVER pick a7a8q
    const stalemateTrapFen = '8/P4K1k/4Q3/8/8/8/8/8 w - - 0 1';
    const rSt = await e.analyze(stalemateTrapFen, { depth: 8, multipv: MAX_MULTIPV });
    const sSt = applyMode('dominate', rSt, stalemateTrapFen);
    assert.ok(sSt && sSt.move);
    assert.notEqual(uci(sSt), 'a7a8q', 'Dominate must never play stalemating Queen promotion');
    assert.ok((sSt.evalCp != null && sSt.evalCp >= 500) || (sSt.mate != null && sSt.mate > 0));

    // 7. Board cleared (lone enemy king + 0 friendly pawns): Dominate delivers checkmate a1a8# with suppressMate: false
    const clearedFen = '6k1/8/6K1/8/8/8/8/R7 w - - 0 1';
    const rCleared = await e.analyze(clearedFen, { depth: 8, multipv: MAX_MULTIPV });
    const sCleared = applyMode('dominate', rCleared, clearedFen);
    assert.equal(uci(sCleared), 'a1a8');
    assert.equal(sCleared.suppressMate, false);
    assert.equal(sCleared.mate, 1);

    // 8. Close/equal position: Dominate stays within 50 cp of rank 1 and suppressMate is false
    const equalFen = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const rEq = await e.analyze(equalFen, { depth: 10, multipv: MAX_MULTIPV });
    const sEq = applyMode('dominate', rEq, equalFen);
    assert.ok(sEq && sEq.move);
    assert.equal(sEq.suppressMate, false);
    if (!sEq.fallback) {
      assert.ok(sEq.lossCp <= DOMINATE.maxLossCp);
    }

    // 9. PR #71 WASM regressions:
    // (a) Queen promo strictly beats 0-net rank-7 pawn capture d6c7
    const promoOverCapFen = '2b3k1/Ppp2ppp/3P4/8/8/8/4Q3/6K1 w - - 0 1';
    const rPromoOverCap = await e.analyze(promoOverCapFen, { depth: 8, multipv: MAX_MULTIPV });
    const sPromoOverCap = applyMode('dominate', rPromoOverCap, promoOverCapFen);
    assert.equal(uci(sPromoOverCap), 'a7a8q');
    assert.equal(sPromoOverCap.suppressMate, true);

    // (b) 5-line mate-in-1 fallback rejects defender-dropping e3e4 and picks safe h2h4
    const hangQueenFen = 'n5kr/5ppp/1p2Q3/2p5/3Q4/1QQ1P3/2Q4P/6K1 w - - 0 1';
    const rHangQueen = await e.analyze(hangQueenFen, { depth: 8, multipv: MAX_MULTIPV });
    assert.equal(rHangQueen.lines.every((l) => l.mate === 1), true);
    const sHangQueen = applyMode('dominate', rHangQueen, hangQueenFen);
    assert.equal(sHangQueen.fallback, false);
    assert.equal(sHangQueen.suppressMate, true);
    assert.equal(uci(sHangQueen), 'h2h4');

    // (c) Mate-in-3 fallback suppresses 'Forced mate' note while targets remain
    const mate3FbFen = '1q1r2k1/5ppp/8/8/8/8/4R3/3QR1K1 w - - 0 1';
    const rM3 = await e.analyze(mate3FbFen, { depth: 10, multipv: MAX_MULTIPV });
    const sM3 = applyMode('dominate', rM3, mate3FbFen);
    assert.equal(sM3.fallback, true);
    assert.equal(sM3.fallbackReason, 'forced-mate');
    assert.equal(sM3.suppressMate, true);
    assert.equal(sM3.note, '');

    // (d) Mate-in-3 with promotable pawn: strict priority picks safe Queen promotion a7b8q over mate-in-3 d1d8
    const promoM3Fen = '1q1r2k1/P4ppp/8/8/8/8/4R3/3QR1K1 w - - 0 1';
    const rPM3 = await e.analyze(promoM3Fen, { depth: 10, multipv: MAX_MULTIPV });
    const sPM3 = applyMode('dominate', rPM3, promoM3Fen);
    assert.equal(uci(sPM3), 'a7b8q');
    assert.equal(sPM3.fallback, false);
    assert.equal(sPM3.suppressMate, true);
    assert.equal(sPM3.idea, 'queen-promotion');

    // (e) Mate-in-2/3 where Stockfish MultiPV=5 returns only mate >= 2 lines -> legalMoves picks safe enemy capture b2b7
    const hiddenCapM2Fen = '6k1/1p3pp1/6p1/8/8/4Q3/1R2Q1K1/8 w - - 0 1';
    const rCapM2 = await e.analyze(hiddenCapM2Fen, { depth: 10, multipv: 5 });
    assert.ok(rCapM2.lines.every((l) => l.mate > 0 && l.mate >= 2), `expected all lines mate >= 2, got ${JSON.stringify(rCapM2.lines.map((l) => l.mate))}`);
    const sCapM2 = applyMode('dominate', rCapM2, hiddenCapM2Fen);
    assert.equal(uci(sCapM2), 'b2b7');
    assert.equal(sCapM2.fallback, false);
    assert.equal(sCapM2.suppressMate, true);
    assert.equal(sCapM2.idea, 'material-crush');

    // (f) Mate-in-2/3 where Stockfish MultiPV=5 returns only mate >= 2 lines -> legalMoves picks safe pawn push a2a4
    const hiddenPawnM2Fen = '6k1/5pp1/6p1/8/8/3Q4/P3Q1K1/8 w - - 0 1';
    const rPawnM2 = await e.analyze(hiddenPawnM2Fen, { depth: 10, multipv: 5 });
    assert.ok(rPawnM2.lines.every((l) => l.mate > 0 && l.mate >= 2), `expected all lines mate >= 2, got ${JSON.stringify(rPawnM2.lines.map((l) => l.mate))}`);
    const sPawnM2 = applyMode('dominate', rPawnM2, hiddenPawnM2Fen);
    assert.equal(uci(sPawnM2), 'a2a4');
    assert.equal(sPawnM2.fallback, false);
    assert.equal(sPawnM2.suppressMate, true);

    // (g) ~+400 cp (350 <= evalCp < 500) activates Dominate (dominateWinFloorCp: 350)
    for (const sub500Fen of [
      '4k3/ppp2ppp/8/8/8/4B3/1PP2PPP/4K3 w - - 0 1',
      '4k3/ppp2ppp/8/8/8/4B3/PPP2PPP/4K3 w - - 0 1',
    ]) {
      const rSub = await e.analyze(sub500Fen, { depth: 10, multipv: MAX_MULTIPV });
      const topEval = rSub.lines[0].evalCp;
      assert.ok(topEval >= 350 && topEval < 500, `expected +350..+499 cp on ${sub500Fen}, got ${topEval}`);
      const sSub = applyMode('dominate', rSub, sub500Fen);
      assert.equal(sSub.effectiveMode, 'dominate');
      assert.equal(sSub.fallback, false);
      assert.equal(sSub.suppressMate, true);
    }
  } finally {
    e.dispose();
  }
});

test('WIDE_MULTIPV === 10 (with MAX_MULTIPV === 5); non-orthodox selectors inspect lines 6-10 without slicing at 5', () => {
  assert.equal(MAX_MULTIPV, 5);
  assert.equal(WIDE_MULTIPV, 10);

  // 1. Gimmicky finds flank-pawn a2a3 at rank 8 when lines 1-5 are central/standard moves
  const gimRes = res([
    line('e2e4', 30, 1), line('d2d4', 28, 2), line('e2e3', 25, 3), line('d2d3', 24, 4), line('g1f3', 20, 5),
    line('b1c3', 15, 6), line('d1e2', 14, 7), line('a2a3', 10, 8), line('c2c3', 5, 9), line('f2f4', -80, 10),
  ], START);
  assert.equal(applyMode('gimmicky', res(gimRes.lines.slice(0, 5)), START).fallback, true);
  const gim10 = applyMode('gimmicky', gimRes, START);
  assert.equal(gim10.fallback, false);
  assert.equal(uci(gim10), 'a2a3');

  // 2. Aggressive finds rank-8 Bc1-g5 pin/threat when lines 1-5 lack sound aggressive options
  const italianFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5';
  const aggRes = res([
    line('c2c3', 28, 1), line('b1c3', 24, 2), line('b1d2', 20, 3), line('c1d2', 18, 4), line('d1e2', 15, 5),
    line('h2h3', 14, 6), line('e1g1', 12, 7), line('c1g5', 10, 8), line('a2a3', 5, 9), line('b2b4', -90, 10),
  ], italianFen);
  assert.equal(applyMode('aggressive', res(aggRes.lines.slice(0, 5), italianFen), italianFen).fallback, true);
  const agg10 = applyMode('aggressive', aggRes, italianFen);
  assert.equal(agg10.fallback, false);
  assert.equal(uci(agg10), 'c1g5');

  // 3. Defensive finds rank-9 O-O castling safety when lines 1-5 are non-castling/non-defensive moves
  const defRes = res([
    line('c2c3', 30, 1), line('a2a4', 26, 2), line('h2h4', 22, 3), line('b1a3', 18, 4), line('d3d4', 16, 5),
    line('d1d2', 15, 6), line('f1b5', 12, 7), line('c1e3', 11, 8), line('e1g1', 10, 9), line('f3g5', -70, 10),
  ], italianFen);
  assert.equal(applyMode('defensive', res(defRes.lines.slice(0, 5), italianFen), italianFen).fallback, true);
  const def10 = applyMode('defensive', defRes, italianFen);
  assert.equal(def10.fallback, false);
  assert.equal(uci(def10), 'e1g1');

  // 4. Chaotic finds rank-8 Bg5 pin/tension in MultiPV=10 when lines 1-5 lack sharp threats (and legacy 'solid' routes to 'defensive')
  const chRes = res([
    line('a2a4', 30, 1), line('h2h3', 26, 2), line('a2a3', 22, 3), line('b2b3', 18, 4), line('c2c3', 16, 5),
    line('g2g3', 14, 6), line('e1g1', 12, 7), line('c1g5', -25, 8), line('b1a3', 5, 9), line('g2g4', -90, 10),
  ], italianFen);
  assert.equal(applyMode('chaotic', res(chRes.lines.slice(0, 5), italianFen), italianFen).fallback, true);
  const ch10 = applyMode('chaotic', chRes, italianFen);
  assert.equal(ch10.fallback, false);
  assert.equal(ch10.effectiveMode, 'chaotic');
  assert.equal(uci(ch10), 'c1g5');
  assert.equal(applyMode('solid', chRes, italianFen).mode, 'defensive');
  assert.equal(uci(applyMode('solid', chRes, italianFen)), 'e1g1');

  // 5. Dominate finds rank-8 queen promotion in < 350 cp evals when lines 1-5 are non-promoting moves
  const promoFen = '2b3k1/Ppp2ppp/3P4/8/8/8/4Q3/6K1 w - - 0 1';
  const domRes = res([
    line('g1f2', 250, 1), line('g1h2', 245, 2), line('g1f1', 240, 3), line('e2e3', 235, 4), line('e2d3', 230, 5),
    line('e2c4', 225, 6), line('e2b5', 220, 7), line('a7a8q', 230, 8), line('g1h1', 215, 9), line('e2a6', 210, 10),
  ], promoFen);
  assert.equal(applyMode('dominate', res(domRes.lines.slice(0, 5), promoFen), promoFen).fallback, true);
  const dom10 = applyMode('dominate', domRes, promoFen);
  assert.equal(dom10.fallback, false);
  assert.equal(uci(dom10), 'a7a8q');
});

test('real Stockfish WASM (#72/#76): MultiPV=10 surfaces sound non-orthodox move in ranks 6-10 where MultiPV=5 falls back', async () => {
  const e = await realEngine();
  try {
    const italian5 = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5';
    const r5 = await e.analyze(italian5, { depth: 10, multipv: MAX_MULTIPV });
    assert.equal(r5.lines.length, 5);
    const s5 = applyMode('aggressive', r5, italian5);
    assert.equal(s5.fallback, true, 'Italian move 5 MultiPV=5 has no sound Aggressive line in top 5');

    const r10 = await e.analyze(italian5, { depth: 10, multipv: WIDE_MULTIPV });
    assert.equal(r10.lines.length, 10, 'Stockfish returns all 10 MultiPV lines when requested');
    const s10 = applyMode('aggressive', r10, italian5);
    assert.equal(s10.fallback, false, 'MultiPV=10 discovers a sound Aggressive move beyond rank 5');
    const top5Moves = new Set(r10.lines.slice(0, 5).map((l) => l.best.from + l.best.to + (l.best.promotion || '')));
    assert.equal(top5Moves.has(uci(s10)), false, `selected ${uci(s10)} must come from ranks 6-10`);
    assert.ok(s10.lossCp <= AGGRESSIVE.maxLossCp, `loss ${s10.lossCp}cp stays within soundness cap`);

    const sCh10 = applyMode('chaotic', r10, italian5);
    assert.ok(sCh10 && sCh10.move);
    if (!sCh10.fallback) assert.ok(sCh10.lossCp <= CHAOTIC.maxLossCp, `chaotic loss ${sCh10.lossCp}cp stays <= ${CHAOTIC.maxLossCp}`);

    // Also verify movetime: 1000 wide search on START explores 10 lines cleanly
    const rStart10 = await e.analyze(START, { depth: 10, multipv: WIDE_MULTIPV });
    assert.equal(rStart10.lines.length, 10);
    const sGim10 = applyMode('gimmicky', rStart10, START);
    assert.ok(sGim10 && sGim10.move);
    if (!sGim10.fallback) assert.ok(sGim10.lossCp <= GIMMICKY.maxLossCp);
  } finally {
    e.dispose();
  }
});

test('PR #82 regressions: linear LVA SEE (<10ms 6v6, root promoDelta), safe pawn pushes, and strict legalMoves safety', async () => {
  // 1. 4v4 and 6v6 crowded squares complete well under 10 ms (linear-time LVA SEE)
  const fen4v4 = '3rq2k/2p1p3/1b3n2/1n1r4/3p4/2N1BN2/1PPQ1P2/3RR1K1 w - - 0 1';
  const fen6v6 = '6k1/6B1/2n1nb2/2pr4/q2pQ3/2PRP3/2N2N2/6K1 w - - 0 1';
  // Warm up JIT once, then verify bounded runtime
  seeOnSquare(fen4v4, 'f3d4');
  seeOnSquare(fen6v6, 'e3d4');
  const t4 = performance.now();
  const s4 = dominateScore(fen4v4, 'f3d4', { winning: true });
  const dt4 = performance.now() - t4;
  assert.ok(s4 && Number.isFinite(s4.score));
  assert.ok(dt4 < 10, `4v4 dominateScore took ${dt4.toFixed(2)}ms (expected < 10ms)`);

  const t6 = performance.now();
  const see6 = seeOnSquare(fen6v6, 'e3d4');
  const dt6 = performance.now() - t6;
  assert.equal(see6, 0);
  assert.ok(dt6 < 10, `6v6 seeOnSquare took ${dt6.toFixed(2)}ms (expected < 10ms)`);

  // 2. Root promoDelta: a7b8q winning B+R has positive SEE (+7, not -1); a7a8q backed by Ra1 vs Rb8 has +4
  const promoCapFen = '1b1r2k1/P4ppp/8/8/8/8/1R2Q3/6K1 w - - 0 1';
  assert.equal(seeOnSquare(promoCapFen, 'a7b8q'), 7);
  const sPromoCap = dominateScore(promoCapFen, 'a7b8q', { winning: true });
  assert.ok(sPromoCap.tags.includes('queen-promotion') && sPromoCap.tags.includes('material-crush'));
  assert.ok(sPromoCap.score >= 44);
  assert.equal(seeOnSquare('1r4k1/P4ppp/8/8/8/8/6K1/R7 w - - 0 1', 'a7a8q'), 4);

  // 3. Defended pawn push attacked by higher-value attacker (Qa4 defends a3 vs Rc3) is NOT falsely rejected
  const defPawnFen = '6k1/3R4/6p1/7p/Q7/2r5/P6R/4R2K w - - 0 1';
  assert.equal(seeOnSquare(defPawnFen, 'a2a3'), 0);
  const pickDefPawn = selectDominate(res([
    line('e1e8', null, 1, { mate: 2 }),
    line('d7d8', null, 2, { mate: 2 }),
  ], defPawnFen), defPawnFen);
  assert.equal(uci(pickDefPawn), 'a2a3');
  assert.equal(pickDefPawn.fallback, false);

  // 4. Mixed MultiPV (mate >= 2 + pawn push) still discovers missing Queen promotion
  const mixedFen = '2b3k1/P4ppp/8/8/8/8/P3Q3/6K1 w - - 0 1';
  const pickMixed = selectDominate(res([
    line('e2e7', null, 1, { mate: 2 }),
    line('e2e6', null, 2, { mate: 2 }),
    line('a2a4', 900, 3),
    line('e2e5', null, 4, { mate: 3 }),
    line('e2e4', null, 5, { mate: 3 }),
  ], mixedFen), mixedFen);
  assert.equal(uci(pickMixed), 'a7a8q');
  assert.equal(pickMixed.idea, 'queen-promotion');

  // 5. Scholar's Mate with multipv: 1 -> keeps Qxf7# (never swaps for Bxf7+)
  const scholarsFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  const pickScholar = selectDominate(res([line('h5f7', null, 1, { mate: 1 })], scholarsFen), scholarsFen);
  assert.equal(uci(pickScholar), 'h5f7');
  assert.equal(pickScholar.fallback, true);
  assert.equal(pickScholar.fallbackReason, 'forced-mate');
  assert.equal(pickScholar.suppressMate, false);

  // 6. Material-down mate-in-1/2 -> keeps forced mate (never triggers blind legalMoves scan)
  const matDownM1Fen = '2r2rk1/5p1p/5BpQ/8/8/q7/Pr4PP/3RR1K1 w - - 0 1';
  const pickDownM1 = selectDominate(res([
    line('h6g7', null, 1, { mate: 1 }),
    line('g1h1', null, 2, { mate: 2 }),
    line('e1e3', 485, 3),
    line('d1d3', 376, 4),
    line('e1e8', 314, 5),
  ], matDownM1Fen), matDownM1Fen);
  assert.notEqual(uci(pickDownM1), 'f6b2');

  const matDownM2Fen = 'rnb2r1k/ppp2p1p/6p1/q4NB1/8/6Q1/P3R3/6K1 w - - 0 1';
  const pickDownM2_1 = selectDominate(res([line('g5f6', null, 1, { mate: 2 })], matDownM2Fen), matDownM2Fen);
  assert.equal(uci(pickDownM2_1), 'g5f6');
  assert.equal(pickDownM2_1.mate, 2);

  // 7. Opponent -M2 / perpetual-check / checking fork Nf3+ repros -> never blunder via legalMoves
  const counterMate1Fen = '5rk1/pp1R2pp/8/8/8/8/P1Q2qPP/3R3K w - - 0 1';
  const pickCM1 = selectDominate(res([
    line('c2c4', 729, 1),
    line('c2b3', 692, 2),
    line('c2f2', 674, 3),
    line('c2c1', 602, 4),
    line('c2d3', 543, 5),
  ], counterMate1Fen), counterMate1Fen);
  assert.notEqual(uci(pickCM1), 'd7b7');
  assert.equal(uci(pickCM1), 'c2f2');

  const counterMate2Fen = '5rk1/2R3p1/2Q4p/8/8/5q2/P5NR/3R3K w - - 0 1';
  const pickCM2 = selectDominate(res([
    line('c7g7', null, 1, { mate: 4 }),
    line('c6e6', 1711, 2),
    line('c6f3', 966, 3),
    line('c6c2', 838, 4),
    line('c6c4', 755, 5),
  ], counterMate2Fen), counterMate2Fen);
  assert.notEqual(uci(pickCM2), 'a2a4');

  const perpCheckFen = '5rk1/2R3p1/1Q5p/8/8/5q2/P5NR/3R3K w - - 0 1';
  const pickPerp = selectDominate(res([
    line('b6e6', 1877, 1),
    line('c7g7', 1200, 2),
    line('b6b3', 915, 3),
  ], perpCheckFen), perpCheckFen);
  assert.notEqual(uci(pickPerp), 'a2a4');

  const forkNf3Fen = '2r4k/1p4pp/8/4Q3/2b5/6P1/P2n1P1P/4R1K1 w - - 0 1';
  const pickFork = selectDominate(res([
    line('e5c3', 482, 1),
    line('e5f5', 456, 2),
    line('e5h5', 450, 3),
    line('g1g2', 436, 4),
    line('e1e3', 436, 5),
  ], forkNf3Fen), forkNf3Fen);
  assert.notEqual(uci(pickFork), 'a2a4');

  const forkNf3UpMatFen = '2r4k/1p4pp/8/4Q3/8/6P1/P2n1P1P/4R1K1 w - - 0 1';
  const pickForkUpMat = selectDominate(res([
    line('e5e8', null, 1, { mate: 2 }),
    line('e5c3', 482, 2),
    line('e5f5', 456, 3),
    line('e5h5', 450, 4),
    line('g1g2', 436, 5),
  ], forkNf3UpMatFen), forkNf3UpMatFen);
  assert.notEqual(uci(pickForkUpMat), 'a2a4');

  // 8. Opponent promotion trap & non-mate legalMoves scan regressions (4 QA b2b1q repros)
  const promoTrapFens = [
    '6rk/6bp/2n5/8/7N/5Q2/Pp3PPP/5B1K w - - 0 1',
    'r5k1/6pp/2n5/8/5Q2/5N2/Pp6/5B1K w - - 0 1',
    'r6k/6pp/2n5/6N1/8/4Q3/Pp4PP/5B1K w - - 0 1',
    '4r1k1/6pp/2n5/8/5Q2/5N2/Pp4PP/5B1K w - - 0 1',
  ];
  const pickPromoTrapMate = selectDominate(res([
    line('h4g6', null, 1, { mate: 3 }),
    line('f3f5', 399, 2),
    line('f3d3', 392, 3),
    line('f3e4', 364, 4),
    line('f3d1', 314, 5),
  ], promoTrapFens[0]), promoTrapFens[0]);
  assert.ok(['h4g6', 'f3f5', 'f3d3', 'f3e4', 'f3d1'].includes(uci(pickPromoTrapMate)));
  assert.notEqual(uci(pickPromoTrapMate), 'f3c6');
  assert.notEqual(uci(pickPromoTrapMate), 'a2a4');

  const pickPromoTrapNonMate = selectDominate(res([
    line('f4c4', 594, 1),
    line('f4d2', 580, 2),
  ], promoTrapFens[1]), promoTrapFens[1]);
  assert.equal(uci(pickPromoTrapNonMate), 'f4c4');
  assert.notEqual(uci(pickPromoTrapNonMate), 'a2a4');

  // 9. Real Stockfish WASM verification of Scholar's Mate, material-down M2, -M2, Nf3+ fork, and 4 b2b1q repros
  const e = realEngine();
  try {
    const rSch = await e.analyze(scholarsFen, { depth: 8, multipv: 1 });
    const sSch = applyMode('dominate', rSch, scholarsFen);
    assert.equal(uci(sSch), 'h5f7');
    assert.equal(sSch.suppressMate, false);

    const rDownM2 = await e.analyze(matDownM2Fen, { depth: 10, multipv: 5 });
    const sDownM2 = applyMode('dominate', rDownM2, matDownM2Fen);
    assert.equal(uci(sDownM2), 'g5f6');
    assert.equal(sDownM2.mate, 2);

    const rCM1 = await e.analyze(counterMate1Fen, { depth: 10, multipv: 5 });
    const sCM1 = applyMode('dominate', rCM1, counterMate1Fen);
    assert.notEqual(uci(sCM1), 'd7b7');
    assert.ok(sCM1.evalCp >= 500 || (sCM1.mate != null && sCM1.mate > 0));

    const rFork = await e.analyze(forkNf3Fen, { depth: 10, multipv: 5 });
    const sFork = applyMode('dominate', rFork, forkNf3Fen);
    assert.notEqual(uci(sFork), 'a2a4');
    assert.ok(sFork.evalCp >= 350);

    for (const fen of promoTrapFens) {
      const rPromo = await e.analyze(fen, { depth: 10, multipv: 5 });
      const sPromo = applyMode('dominate', rPromo, fen);
      assert.ok(sPromo.evalCp >= 300 || (sPromo.mate != null && sPromo.mate > 0), `dominate lost winning advantage on ${fen}: ${uci(sPromo)}`);
      const afterFen = applyMove(fen, uci(sPromo));
      assert.ok(afterFen);
      const rAfter = await e.analyze(afterFen, { depth: 8, multipv: 1 });
      assert.ok((rAfter.mate != null && rAfter.mate < 0) || (rAfter.evalCp != null && rAfter.evalCp <= -300),
        `post-move eval collapsed on ${fen} after ${uci(sPromo)}: evalCp=${rAfter.evalCp} mate=${rAfter.mate}`);
    }
  } finally {
    e.dispose();
  }
});

test('real Stockfish WASM (#76): Chaotic and merged Defensive stay sound and legacy "solid" resolves to "defensive"', { timeout: 120000 }, async () => {
  const e = realEngine();
  try {
    const attackKside = 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 2 7';
    const rAtk = await e.analyze(attackKside, { depth: 10, multipv: WIDE_MULTIPV });
    const sCha = applyMode('chaotic', rAtk, attackKside);
    assert.ok(sCha && sCha.move);
    assert.equal(sCha.mode, 'chaotic');
    if (!sCha.fallback) {
      assert.ok(sCha.lossCp <= CHAOTIC.maxLossCp, `chaotic lossCp ${sCha.lossCp} <= ${CHAOTIC.maxLossCp}`);
      assert.ok(chaoticScore(attackKside, uci(sCha)).score >= CHAOTIC.minScore);
    }

    const rIt = await e.analyze('r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4', { depth: 10, multipv: MAX_MULTIPV });
    const sDef = applyMode('defensive', rIt, 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
    const sSolCompat = applyMode('solid', rIt, 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
    assert.equal(sSolCompat.mode, 'defensive');
    assert.equal(uci(sSolCompat), uci(sDef), 'legacy "solid" produces identical selection to merged "defensive"');
    if (!sDef.fallback) assert.ok(sDef.lossCp <= DEFENSIVE.maxLossCp);

    const balancedMiddlegame = '3qk3/5ppp/2n2b2/8/8/2N2B2/5PPP/3QK3 w - - 0 1';
    const rMid = await e.analyze(balancedMiddlegame, { depth: 10, multipv: WIDE_MULTIPV });
    const sMidCha = applyMode('chaotic', rMid, balancedMiddlegame);
    assert.ok(sMidCha && sMidCha.move);
    assert.notEqual(uci(sMidCha), 'd1d8', 'Chaotic avoids dull equal queen trade when sharp play is within 65cp');
    if (!sMidCha.fallback) assert.ok(sMidCha.lossCp <= CHAOTIC.maxLossCp);

    const rookTradeFen = 'r2rk3/5ppp/8/8/8/8/5PPP/R2R2K1 w - - 0 1';
    const rRk = await e.analyze(rookTradeFen, { depth: 10, multipv: WIDE_MULTIPV });
    const sRkCha = applyMode('chaotic', rRk, rookTradeFen);
    assert.ok(sRkCha && sRkCha.move);
    assert.notEqual(uci(sRkCha), 'd1d8', 'Chaotic skips simplifying Rd1xd8+ trade in favor of sharp counterplay');
    if (!sRkCha.fallback) assert.ok(sRkCha.lossCp <= CHAOTIC.maxLossCp);
  } finally {
    e.dispose();
  }
});

test('selectDominate (#96): never recommends M1 when < +5 material or 1 PV line with targets remaining, preserves priority, 50-move guard, and true mate fallbacks', () => {
  // 1. myMaterialDiff = +3 (< 5), M1 (d1d8) available, safe pawn push (a2a4) exists, even with only 1 MultiPV line
  const up3PawnFen = '6k1/5ppp/8/r7/8/8/P3BPP1/3R2K1 w - - 0 1';
  const up3PawnRes = res([line('d1d8', null, 1, { mate: 1 })], up3PawnFen);
  const pickUp3Pawn = selectDominate(up3PawnRes, up3PawnFen);
  assert.notEqual(uci(pickUp3Pawn), 'd1d8');
  assert.equal(pickUp3Pawn.fallback, false);
  assert.equal(pickUp3Pawn.suppressMate, true);
  assert.equal(pickUp3Pawn.mate, null);
  assert.equal(moveFacts(up3PawnFen, uci(pickUp3Pawn))?.type, 'p', `picked safe pawn push instead of M1: ${uci(pickUp3Pawn)}`);

  // 2. myMaterialDiff = +3 (< 5), 0 friendly pawns and 0 captures, M1 (d1d8) available -> picks safe non-mating piece move
  const up3QuietFen = '6k1/5ppp/8/r7/8/2N5/4B3/3R2K1 w - - 0 1';
  const up3QuietRes = res([line('d1d8', null, 1, { mate: 1 })], up3QuietFen);
  const pickUp3Quiet = selectDominate(up3QuietRes, up3QuietFen);
  assert.notEqual(uci(pickUp3Quiet), 'd1d8');
  assert.equal(pickUp3Quiet.fallback, false);
  assert.equal(pickUp3Quiet.suppressMate, true);
  assert.equal(pickUp3Quiet.mate, null);
  assert.ok(!moveFacts(up3QuietFen, uci(pickUp3Quiet))?.mate);
  assert.ok(legalMoves(applyMove(up3QuietFen, uci(pickUp3Quiet))).length > 0);

  // 3. Halfmove clock >= 99 guards against 50-move draw on quiet non-pawn non-capture moves (in both cands & legal scan)
  const halfmove99QuietFen = '6k1/5ppp/8/r7/8/2N5/4B3/3R2K1 w - - 99 70';
  const pickHalfmove99Quiet = selectDominate(res([
    line('d1d8', null, 1, { mate: 1 }),
    line('c3e4', 850, 2),
  ], halfmove99QuietFen), halfmove99QuietFen);
  assert.equal(uci(pickHalfmove99Quiet), 'd1d8', 'only non-mate moves would trigger 50-move draw, so M1 stays allowed');
  const halfmove99PawnFen = '6k1/5ppp/8/r7/8/8/P3BPP1/3R2K1 w - - 99 70';
  const pickHalfmove99Pawn = selectDominate(res([line('d1d8', null, 1, { mate: 1 })], halfmove99PawnFen), halfmove99PawnFen);
  assert.notEqual(uci(pickHalfmove99Pawn), 'd1d8');
  assert.equal(moveFacts(halfmove99PawnFen, uci(pickHalfmove99Pawn))?.type, 'p', 'pawn push resets halfmove clock cleanly');

  // 4. Priority ordering when M1 is available: Queen promotion > safe capture > pawn push > safe winning quiet move
  const prioFenExact = '6k1/P4ppp/8/4r3/8/8/1P2B3/3R2K1 w - - 0 1'; // d1d8 M1; a7a8q Queen promo; b2b4 pawn push; Re1/Bf3
  const rPrio1 = res([
    line('d1d8', null, 1, { mate: 1 }),
    line('e2g4', 900, 2),
    line('b2b4', 900, 3),
    line('a7a8q', 1200, 4),
  ], prioFenExact);
  assert.equal(uci(selectDominate(rPrio1, prioFenExact)), 'a7a8q');
  // Without Queen promotion, safe capture > pawn push > quiet move (Re1xh6? use safe capture FEN: White Be2 takes Black Re5? e5 vs e2 isn't aligned; use Be2 takes Ba6!)
  const prioCapFen = '6k1/5ppp/b7/8/8/8/1P2B3/3R2K1 w - - 0 1';
  const rPrio2 = res([
    line('d1d8', null, 1, { mate: 1 }),
    line('b2b4', 900, 2),
    line('e2a6', 1100, 3),
    line('g1f1', 700, 4),
  ], prioCapFen);
  assert.equal(uci(selectDominate(rPrio2, prioCapFen)), 'e2a6');
  // Without capture/promo: pawn push > quiet move
  const rPrio3 = res([
    line('d1d8', null, 1, { mate: 1 }),
    line('g1f1', 700, 2),
    line('b2b4', 650, 3),
  ], prioCapFen);
  assert.equal(uci(selectDominate(rPrio3, prioCapFen)), 'b2b4');
  // Without promo/capture/pawn push in MultiPV and when MultiPV tail < 300: non-mating MultiPV move > M2/M1
  const quietCapFen = '6k1/5ppp/8/r7/8/2N5/4B3/3R2K1 w - - 0 1';
  const rPrio4 = res([
    line('d1d8', null, 1, { mate: 1 }),
    line('e2f3', null, 2, { mate: 2 }),
    line('c3e4', 850, 3),
  ], quietCapFen);
  const pickPrio4 = selectDominate(rPrio4, quietCapFen);
  assert.equal(uci(pickPrio4), 'c3e4');
  assert.equal(pickPrio4.suppressMate, true);

  // 5. True forced-mate fallbacks still allow mate:
  // (a) single legal move that delivers M1 (Rxe1# is only legal move out of check)
  const singleMateFen = '3rkr2/3ppp2/8/8/8/8/4R1PP/4q2K w - - 0 1';
  assert.deepEqual(legalMoves(singleMateFen), ['e2e1']);
  const pickSingleMate = selectDominate(res([line('e2e1', null, 1, { mate: 1 })], singleMateFen), singleMateFen);
  assert.equal(uci(pickSingleMate), 'e2e1');
  assert.equal(pickSingleMate.fallbackReason, 'single-move');
  // (b) Cleared board (!hasTargets: lone enemy king + 0 friendly pawns) -> delivers mate cleanly
  const clearedFen = '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1';
  const pickCleared = selectDominate(res([line('f7g7', null, 1, { mate: 1 })], clearedFen), clearedFen);
  assert.equal(uci(pickCleared), 'f7g7');
  assert.equal(pickCleared.suppressMate, false);
});

test('real Stockfish WASM (#96): Dominate avoids immediate M1 when < +5 material and targets remain, while keeping defaults untouched', { timeout: 60000 }, async () => {
  const { DEFAULT_COACHING_MODE } = await import('../src/feedback.js');
  assert.equal(DEFAULT_MODE, 'orthodox');
  assert.equal(DEFAULT_COACHING_MODE, 'full');

  const e = realEngine();
  try {
    // 1. +1 material (1. e4 f5 2. exf5 g5) -> top engine move is Qh5# (M1), Dominate picks widening move >= +300cp
    const f5g5Fen = 'rnbqkbnr/ppppp2p/8/5Pp1/8/8/PPPP1PPP/RNBQKBNR w KQkq - 0 3';
    const r1 = await e.analyze(f5g5Fen, { depth: 10, multipv: 5 });
    assert.equal(r1.mate, 1);
    const s1 = applyMode('dominate', r1, f5g5Fen);
    assert.notEqual(uci(s1), 'd1h5');
    assert.ok(!moveFacts(f5g5Fen, uci(s1))?.mate, 'Dominate must not deliver immediate checkmate');
    assert.ok((s1.mate != null && s1.mate > 1) || (s1.evalCp != null && s1.evalCp >= 300),
      `Dominate keeps comfortable winning margin: evalCp=${s1.evalCp} mate=${s1.mate}`);
    assert.equal(s1.suppressMate, true);

    // 2. +3 material with 0 pawns and enemy targets -> top is Rd8# (M1), Dominate avoids M1 and stays >= +300cp
    const up3QuietFen = '6k1/5ppp/8/r7/8/2N5/4B3/3R2K1 w - - 0 1';
    const r2 = await e.analyze(up3QuietFen, { depth: 10, multipv: 5 });
    assert.equal(r2.mate, 1);
    const s2 = applyMode('dominate', r2, up3QuietFen);
    assert.notEqual(uci(s2), 'd1d8');
    assert.ok(!moveFacts(up3QuietFen, uci(s2))?.mate);
    assert.ok((s2.mate != null && s2.mate > 1) || (s2.evalCp != null && s2.evalCp >= 300));
    assert.equal(s2.suppressMate, true);
  } finally {
    e.dispose();
  }
});



