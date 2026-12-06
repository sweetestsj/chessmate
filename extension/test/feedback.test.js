// Comprehensive tests for P10 "I'll play myself" (Feedback Mode, issue #29).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COACHING_MODE_KEY,
  FEEDBACK_MODE_KEY,
  DEFAULT_FEEDBACK_MODE,
  normalizeFeedbackMode,
  loadFeedbackMode,
  saveFeedbackMode,
  START_FEN,
  buildGamePositions,
  buildEngineTakeaway,
  analyzeCompletedGame,
} from '../src/feedback.js';
import {
  FEEDBACK_MODE_KEY as UI_KEY,
  DEFAULT_FEEDBACK_MODE as UI_DEF,
  normalizeFeedbackMode as uiNorm,
} from '../src/settings-ui.js';
import { buildPostGamePrompt, explainPostGame, sanitizePostGame, SETTINGS_KEY } from '../src/rationale.js';
import { handleMessage } from '../src/background.js';
import { createPanel, findPanel, BAR_HEIGHT, COACHING_ROW_HEIGHT, RECAP_BASE_HEIGHT, RECAP_ROW_HEIGHT } from '../src/panel.js';
import { findOverlay } from '../src/overlay.js';
import { findBanner, LIVE_WARNING_KEY } from '../src/fairplay.js';
import { applyMove, positionKey, sanOf } from '../src/san.js';
import { realEngine } from './sf-helper.js';
import { createDom, createClock, tick } from './fakedom.js';

const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
const sentences = (s) => String(s || '').trim().split(/[.!?]+/).map((x) => x.trim()).filter(Boolean).length;

async function settle(clock, ms = 1000, step = 40) {
  for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); }
}

const el = (dom, tag, cls = '', text = '', attrs = {}) => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  return n;
};

function playLine(ucis, start = START_FEN) {
  let fen = start;
  const fens = [start];
  const sans = [];
  for (const u of ucis) {
    sans.push(sanOf(fen, u));
    fen = applyMove(fen, u);
    fens.push(fen);
  }
  return { fens, sans };
}

// ---- 1. Settings persistence, normalizer, settings-ui, and options wiring ----
test('feedbackMode persistence, normalization, settings-ui re-exports, and options.html/options.js wiring', async () => {
  assert.equal(FEEDBACK_MODE_KEY, 'chessmate.feedbackMode');
  assert.equal(DEFAULT_FEEDBACK_MODE, false);
  assert.equal(UI_KEY, FEEDBACK_MODE_KEY);
  assert.equal(UI_DEF, DEFAULT_FEEDBACK_MODE);
  assert.equal(uiNorm(true), true);
  assert.equal(uiNorm('nope'), false);

  for (const bad of [undefined, null, '', 0, 1, 'true', {}, []]) {
    assert.equal(normalizeFeedbackMode(bad), false);
  }
  assert.equal(normalizeFeedbackMode(true), true);

  const store = {};
  const storage = { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) };
  assert.equal(await loadFeedbackMode(storage), false);
  assert.equal(await saveFeedbackMode(true, storage), true);
  assert.equal(store[FEEDBACK_MODE_KEY], true);
  assert.equal(await loadFeedbackMode(storage), true);
  assert.equal(await saveFeedbackMode(false, storage), false);
  assert.equal(await loadFeedbackMode(storage), false);

  const failing = { get: async () => { throw new Error('err'); }, set: async () => { throw new Error('quota'); } };
  assert.equal(await loadFeedbackMode(failing), false);
  assert.equal(await saveFeedbackMode(true, failing), true);
  assert.equal(await loadFeedbackMode(null), false);

  const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
  assert.match(html, /id="coachingMode"/);
  assert.match(html, /Post-game feedback/);

  const elems = new Map();
  for (const id of [
    'fairplayTitle', 'fairplayText', 'learning', 'useAi', 'provider',
    'endpoint', 'model', 'apiKey', 'blunderAlerts', 'threatAlerts', 'threatPlanner',
    'coachingModeLabel', 'coachingMode', 'coachingModeDesc', 'save', 'status',
    'err-provider', 'err-endpoint', 'err-model', 'err-apiKey',
  ]) {
    const listeners = {};
    elems.set(id, { id, value: '', checked: false, textContent: '', className: '', listeners, addEventListener(t, f) { listeners[t] = f; } });
  }
  const optMem = {};
  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  globalThis.document = { getElementById: (id) => elems.get(id) };
  globalThis.chrome = {
    storage: { local: { get: async (k) => ({ [k]: optMem[k] }), set: async (o) => Object.assign(optMem, o) } },
    permissions: { request: async () => true },
  };
  try {
    await import(`../src/options.js?feedback=${Date.now()}`);
    await tick();
    assert.equal(elems.get('coachingMode').value, 'full', 'defaults to full');
    elems.get('coachingMode').value = 'post_game';
    elems.get('coachingMode').listeners.change();
    await tick();
    assert.equal(optMem[COACHING_MODE_KEY], 'post_game');
    assert.equal(optMem[FEEDBACK_MODE_KEY], true);
    assert.match(elems.get('status').textContent, /Coaching mode: Post-game feedback/i);
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

// ---- 2. buildGamePositions SAN replay ----
test('buildGamePositions replays SAN cleanly for both orientations, handles annotations/castling/promo, and stops safely on invalid SAN', () => {
  assert.deepEqual(buildGamePositions(null), []);
  assert.deepEqual(buildGamePositions([]), []);

  const line = ['1. e4!', 'e5?', '2. Nf3', 'Nc6', '3. Bc4', 'Bc5', '4. 0-0', '1-0'];
  const wPlies = buildGamePositions(line, 'w');
  assert.equal(wPlies.length, 7);
  assert.deepEqual(wPlies.map((p) => [p.ply, p.moveNumber, p.mover, p.san, p.uci]), [
    [1, 1, 'user', 'e4', 'e2e4'],
    [2, 1, 'opp', 'e5', 'e7e5'],
    [3, 2, 'user', 'Nf3', 'g1f3'],
    [4, 2, 'opp', 'Nc6', 'b8c6'],
    [5, 3, 'user', 'Bc4', 'f1c4'],
    [6, 3, 'opp', 'Bc5', 'f8c5'],
    [7, 4, 'user', 'O-O', 'e1g1'],
  ]);
  assert.equal(wPlies[0].fenBefore, START_FEN);
  for (let i = 1; i < wPlies.length; i++) {
    assert.equal(wPlies[i].fenBefore, wPlies[i - 1].fenAfter);
  }

  const bPlies = buildGamePositions(line, 'b');
  assert.deepEqual(bPlies.map((p) => p.mover), ['opp', 'user', 'opp', 'user', 'opp', 'user', 'opp']);

  // Stops safely on invalid SAN without throwing, keeping valid prefix
  const bad = buildGamePositions(['e4', 'e5', 'Qxh9', 'Nf3'], 'w');
  assert.equal(bad.length, 2);
  assert.deepEqual(bad.map((p) => p.san), ['e4', 'e5']);

  // Ambiguous knight move / illegal move stops cleanly
  const illegal = buildGamePositions(['e4', 'e5', 'Ke2', 'Ke3'], 'w');
  assert.equal(illegal.length, 3);
});

// ---- 3. buildEngineTakeaway ----
test('buildEngineTakeaway produces <= 25 word, 1-sentence actionable coaching tips across all recap profiles', () => {
  const cases = [
    null,
    { accuracy: 62, blunders: 3, mistakes: 1, moveCount: 14, moments: [{ kind: 'blunder', summary: 'Move 5: Qh5?? lost ~4.0 pawns.' }] },
    { accuracy: 74, blunders: 1, mistakes: 0, moveCount: 12, moments: [{ kind: 'blunder', summary: 'Move 4: g4?? allowed forced mate.' }, { kind: 'missed', summary: 'Move 6: Missed Bxg5.' }] },
    { accuracy: 78, blunders: 1, mistakes: 0, moveCount: 12, moments: [{ kind: 'blunder', summary: 'Move 4: g4?? allowed forced mate.' }] },
    { accuracy: 81, blunders: 1, mistakes: 0, moveCount: 12, moments: [{ kind: 'blunder', summary: 'Move 7: Qh5?? missed a forced mate.' }] },
    { accuracy: 80, blunders: 1, mistakes: 0, moveCount: 12, moments: [{ kind: 'blunder', summary: 'Move 8: Bc4?? lost ~3.2 pawns.' }] },
    { accuracy: 86, blunders: 0, mistakes: 0, moveCount: 15, moments: [{ kind: 'missed', summary: 'Move 9: Missed Nxe5.' }] },
    { accuracy: 84, blunders: 0, mistakes: 2, moveCount: 20, moments: [] },
    { accuracy: 89, blunders: 0, mistakes: 1, moveCount: 16, moments: [] },
    { accuracy: 96, blunders: 0, mistakes: 0, moveCount: 12, moments: [{ kind: 'best', summary: 'Move 5: Nf3 was accurate.' }] },
    { accuracy: 87, blunders: 0, mistakes: 0, moveCount: 10, moments: [] },
  ];
  for (const c of cases) {
    const t = buildEngineTakeaway(c);
    assert.ok(t && typeof t === 'string');
    assert.ok(words(t) >= 5 && words(t) <= 25, `word count <= 25: "${t}" (${words(t)})`);
    assert.equal(sentences(t), 1, `single sentence: "${t}"`);
  }
});

// ---- 4. analyzeCompletedGame (mocked analyzer + cancellation + real Stockfish WASM) ----
test('analyzeCompletedGame: <2 user moves guard, <= N+1 sequential FEN reuse, accuracy/rating/moments/takeaway, and cancellation', async () => {
  let calls = 0;
  assert.equal(await analyzeCompletedGame([], 'w', { analyze: async () => { calls++; return { evalCp: 20 }; } }), null);
  assert.equal(await analyzeCompletedGame(['e4'], 'w', { analyze: async () => { calls++; return { evalCp: 20 }; } }), null);
  assert.equal(await analyzeCompletedGame(['e4', 'e5'], 'w', { analyze: async () => { calls++; return { evalCp: 20 }; } }), null);
  assert.equal(await analyzeCompletedGame(['e4', 'e5'], 'b', { analyze: async () => { calls++; return { evalCp: 20 }; } }), null);
  assert.equal(calls, 0, 'zero analyze calls when < 2 user moves');

  // 4-ply game: 1. e4 e5 2. Qh5?? Nc6 (White blunders Qh5, Black plays Nc6)
  const g = playLine(['e2e4', 'e7e5', 'd1h5', 'b8c6']);
  const evalMap = new Map([
    [positionKey(g.fens[0]), { evalCp: 25, best: { from: 'e2', to: 'e4' } }],
    [positionKey(g.fens[1]), { evalCp: -25, best: { from: 'e7', to: 'e5' } }],
    [positionKey(g.fens[2]), { evalCp: 30, best: { from: 'g1', to: 'f3' } }],
    [positionKey(g.fens[3]), { evalCp: 480, best: { from: 'g7', to: 'g6' } }],
    [positionKey(g.fens[4]), { evalCp: -470, best: { from: 'g1', to: 'f3' } }],
  ]);

  const seenFens = [];
  const progressLog = [];
  const recap = await analyzeCompletedGame(g.sans, 'w', {
    analyze: async (fen, opts) => {
      assert.equal(opts.multipv, 1);
      assert.equal(opts.movetime, 120);
      seenFens.push(positionKey(fen));
      return evalMap.get(positionKey(fen)) || { evalCp: 0 };
    },
    onProgress: (p) => progressLog.push(p),
    movetime: 120,
  });

  assert.equal(seenFens.length, 5, 'N=4 plies needs at most N+1=5 sequential calls');
  assert.deepEqual(progressLog, [
    { completed: 0, total: 5 },
    { completed: 1, total: 5 },
    { completed: 2, total: 5 },
    { completed: 3, total: 5 },
    { completed: 4, total: 5 },
    { completed: 5, total: 5 },
  ]);
  assert.ok(recap);
  assert.equal(recap.moveCount, 2);
  assert.equal(recap.blunders, 1);
  assert.ok(recap.accuracy > 0 && recap.accuracy < 100);
  assert.ok(recap.estimatedRating >= 400 && recap.estimatedRating <= 2400);
  assert.equal(recap.estimatedRating % 50, 0);
  assert.ok(recap.moments.some((m) => m.kind === 'blunder' && /Move 2: Qh5\?\?/.test(m.summary)));
  assert.ok(recap.takeaway && words(recap.takeaway) <= 25);

  // Mid-analysis cancellation aborts cleanly before completing remaining FENs
  let cancelAfter = 0;
  let cancelledCalls = 0;
  const cancelledRecap = await analyzeCompletedGame(g.sans, 'w', {
    analyze: async (fen) => {
      cancelledCalls++;
      cancelAfter++;
      return evalMap.get(positionKey(fen)) || { evalCp: 0 };
    },
    isCancelled: () => cancelAfter >= 2,
  });
  assert.equal(cancelledRecap, null);
  assert.equal(cancelledCalls, 2, 'stops sequentially as soon as isCancelled() becomes true');
});

test('real Stockfish WASM: analyzeCompletedGame evaluates short 4-move games accurately (winning mate & blunder)', async () => {
  const eng = realEngine();
  try {
    // 1. Scholar's mate (White plays 4 good moves ending in Qxf7#)
    const scholars = ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'];
    const winRecap = await analyzeCompletedGame(scholars, 'w', {
      analyze: (fen, o) => eng.analyze(fen, o),
      movetime: 100,
    });
    assert.ok(winRecap);
    assert.equal(winRecap.moveCount, 4);
    assert.ok(winRecap.accuracy >= 70, `expected high accuracy for Scholar's win, got ${winRecap.accuracy}`);
    assert.ok(winRecap.estimatedRating >= 1200 && winRecap.estimatedRating <= 2400);
    assert.ok(winRecap.moments.some((m) => m.kind === 'best' && /Qxf7#/.test(m.summary)), 'recognizes Qxf7# checkmate');
    assert.ok(winRecap.takeaway && words(winRecap.takeaway) <= 25);

    // 2. Fool's mate (White blunders 1. f3 e5 2. g4?? Qh4#)
    const fools = ['f3', 'e5', 'g4', 'Qh4#'];
    const lossRecap = await analyzeCompletedGame(fools, 'w', {
      analyze: (fen, o) => eng.analyze(fen, o),
      movetime: 100,
    });
    assert.ok(lossRecap);
    assert.equal(lossRecap.moveCount, 2);
    assert.ok(lossRecap.blunders >= 1, 'Fool\'s mate flags blunder');
    assert.ok(lossRecap.estimatedRating < winRecap.estimatedRating, 'blunder game rates lower than winning game');
    assert.ok(lossRecap.moments.some((m) => m.kind === 'blunder'));
    assert.ok(lossRecap.takeaway && words(lossRecap.takeaway) <= 25);
  } finally {
    eng.dispose();
  }
});

// ---- 5. Hybrid Gemini Post-Game Coaching (rationale.js + background.js) ----
test('buildPostGamePrompt, explainPostGame, and background.js explainPostGame handler', async () => {
  const KEY = 'AIzaSECRET_GEMINI_KEY_999';
  const giantRecap = {
    accuracy: 79.4,
    estimatedRating: 1450,
    moveCount: 24,
    blunders: 1,
    mistakes: 2,
    pgn: '1. e4 e5 '.repeat(200) + 'GIANT_PGN_MUST_NOT_BE_SENT',
    moments: [
      { kind: 'blunder', title: 'Biggest blunder', moveLabel: 'Move 12: Qh5??', summary: 'Move 12: Qh5?? lost ~3.4 pawns; better was Nf3.' },
      { kind: 'best', title: 'Best move', moveLabel: 'Move 8: O-O', summary: 'Move 8: O-O secured king safety accurately.' },
    ],
  };

  const prompt = buildPostGamePrompt(giantRecap);
  assert.match(prompt.user, /79\.4%/);
  assert.match(prompt.user, /~1450/);
  assert.match(prompt.user, /Blunders: 1, Mistakes: 2/);
  assert.match(prompt.user, /Move 12: Qh5\?\?/);
  assert.ok(!prompt.user.includes('GIANT_PGN_MUST_NOT_BE_SENT'), 'raw giant PGN must never be included in prompt');

  // useAi: true + Gemini success -> concise <= 40w plain text, key in header only
  let seenReq = null;
  const okGem = await explainPostGame(
    giantRecap,
    { provider: 'gemini', apiKey: KEY, useAi: true },
    async (url, init) => {
      seenReq = { url, init };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [
                { thought: true, text: 'Internal thinking...' },
                { text: '**Focus:** Check queen safety before attacking. Avoid leaving pieces undefended on sharp turns! Extra third sentence should be dropped cleanly.' },
              ],
            },
          }],
        }),
      };
    },
  );
  assert.equal(okGem.source, 'llm');
  assert.ok(words(okGem.text) <= 40 && words(okGem.text) >= 5);
  assert.ok(!okGem.text.includes('**') && !okGem.text.includes('Extra third sentence'));
  assert.equal(okGem.text, 'Check queen safety before attacking. Avoid leaving pieces undefended on sharp turns!');
  assert.ok(!seenReq.url.includes(KEY) && !seenReq.init.body.includes(KEY));
  assert.equal(seenReq.init.headers['x-goog-api-key'], KEY);

  // useAi: false -> engine takeaway with ZERO fetch calls
  let fetched = false;
  const offRes = await explainPostGame(
    giantRecap,
    { provider: 'gemini', apiKey: KEY, useAi: false },
    async () => { fetched = true; },
  );
  assert.equal(fetched, false);
  assert.equal(offRes.source, 'engine');
  assert.equal(offRes.text, buildEngineTakeaway(giantRecap));

  // No key / error / timeout -> deterministic fallback with ZERO key leaks
  const noKey = await explainPostGame(giantRecap, { provider: 'gemini', apiKey: '', useAi: true }, async () => { fetched = true; });
  assert.equal(fetched, false);
  assert.equal(noKey.source, 'fallback');
  assert.equal(noKey.reason, 'no key');
  assert.equal(noKey.text, buildEngineTakeaway(giantRecap));

  const logs = [];
  const orig = { l: console.log, e: console.error, w: console.warn };
  console.log = console.error = console.warn = (...a) => logs.push(a.join(' '));
  try {
    const errRes = await explainPostGame(
      giantRecap,
      { provider: 'gemini', apiKey: KEY, useAi: true },
      async () => { throw new Error('network boom ' + KEY); },
    );
    assert.equal(errRes.source, 'fallback');
    assert.equal(errRes.text, buildEngineTakeaway(giantRecap));
    assert.ok(!JSON.stringify(errRes).includes(KEY));

    const httpErr = await explainPostGame(
      giantRecap,
      { provider: 'gemini', apiKey: KEY, useAi: true },
      async () => ({ ok: false, status: 401, json: async () => ({ error: { message: `Invalid key ${KEY}` } }) }),
    );
    assert.equal(httpErr.source, 'fallback');
    assert.ok(!JSON.stringify(httpErr).includes(KEY));
  } finally {
    console.log = orig.l; console.error = orig.e; console.warn = orig.w;
  }
  assert.ok(!logs.join('').includes(KEY));

  // background.js handleMessage supports both chessmate.explainPostGame and chessmate:explainPostGame
  const svc = { explainPostGame: async (r) => ({ text: `Coach for ${r.estimatedRating}`, source: 'llm' }) };
  assert.deepEqual(
    await handleMessage({ type: 'chessmate.explainPostGame', recap: { estimatedRating: 1500 } }, { service: svc }),
    { text: 'Coach for 1500', source: 'llm' },
  );
  assert.deepEqual(
    await handleMessage({ type: 'chessmate:explainPostGame', recap: { estimatedRating: 1500 } }, { service: svc }),
    { text: 'Coach for 1500', source: 'llm' },
  );
  const badSvc = { explainPostGame: async () => { throw new Error('boom'); } };
  const fbRes = await handleMessage({ type: 'chessmate.explainPostGame', recap: giantRecap }, { service: badSvc });
  assert.equal(fbRes.source, 'fallback');
  assert.equal(fbRes.text, buildEngineTakeaway(giantRecap));
});

test('sanitizePostGame & explainPostGame preserve decimals, move numbers, and abbreviations across sentence boundaries', async () => {
  // Decimals (accuracy 79.4%, pawn loss 3.4)
  assert.equal(
    sanitizePostGame('Your 79.4% accuracy shows solid opening prep, though losing 3.4 pawns hurt. Always verify piece safety first. Drop this third sentence.'),
    'Your 79.4% accuracy shows solid opening prep, though losing 3.4 pawns hurt. Always verify piece safety first.',
  );

  // Move numbers (Move 12. Qh5, leading 12. Qh5, and 12... Nc6)
  assert.equal(
    sanitizePostGame('Move 12. Qh5 lost material in one move. Always verify piece safety first. Ignore extra sentence.'),
    'Move 12. Qh5 lost material in one move. Always verify piece safety first.',
  );
  assert.equal(
    sanitizePostGame('12. Qh5 lost ~3.4 pawns quickly. Check tactics first. Ignore extra sentence.'),
    '12. Qh5 lost 3.4 pawns quickly. Check tactics first.',
  );
  assert.equal(
    sanitizePostGame('After 12... Nc6 you missed a tactical pin. Scan checks first. Ignore extra sentence.'),
    'After 12... Nc6 you missed a tactical pin. Scan checks first.',
  );

  // Abbreviations (e.g.)
  assert.equal(
    sanitizePostGame('Avoid early queen sorties, e.g. 4. Qh5 before castling. Develop minor pieces first. Ignore extra sentence.'),
    'Avoid early queen sorties, e.g. 4. Qh5 before castling. Develop minor pieces first.',
  );

  // End-to-end explainPostGame flow preserves decimals & move numbers
  const endToEnd = await explainPostGame(
    { accuracy: 79.4, estimatedRating: 1450, moveCount: 20, blunders: 1, mistakes: 0, moments: [] },
    { provider: 'gemini', apiKey: 'AIzaTestKey123456', useAi: true },
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: 'Your 79.4% accuracy is solid, though Move 12. Qh5 lost 3.4 pawns e.g. to a fork. Always check piece safety first. Extra third sentence.',
            }],
          },
        }],
      }),
    }),
  );
  assert.equal(endToEnd.source, 'llm');
  assert.equal(
    endToEnd.text,
    'Your 79.4% accuracy is solid, though Move 12. Qh5 lost 3.4 pawns e.g. to a fork. Always check piece safety first.',
  );
});

// ---- 6. panel.js Coaching Mode selector (post_game), loading/feedback card, MO-idempotency & placement height ----
test('panel: Coaching Mode post_game selector, loading state, POST-GAME FEEDBACK card, MO idempotency, and height math', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 40, bottom: 320, width: 440, height: 280 });
  dom.body.appendChild(board);

  let mode = 'full';
  const changes = [];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [
      { id: 'full', label: 'Full overlay' },
      { id: 'point', label: 'Point coaching' },
      { id: 'post_game', label: 'Post-game feedback' },
      { id: 'disabled', label: 'Disabled' },
    ],
    getCoachingMode: () => mode,
    onCoachingModeChange: (m) => { mode = m; changes.push(m); panel.setCoachingMode(m); },
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    getMode: () => 'orthodox',
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'full', label: 'Arrow' }],
    getHintLevel: () => 'full',
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const selectEl = root.querySelector('[data-chessmate-coaching]');
  assert.ok(selectEl, 'top-level Coaching Mode selector rendered');
  assert.equal(selectEl.value, 'full');
  assert.equal(selectEl.style.pointerEvents, 'auto');
  assert.equal(root.querySelector('[data-chessmate-coaching-label]')?.textContent, 'Coaching');

  // Height includes COACHING_ROW_HEIGHT inside BAR_HEIGHT
  const topNormal = parseFloat(root.style.top);
  assert.ok(topNormal + BAR_HEIGHT <= 680 - 8 + 1);

  // Selecting post_game hides Vibe/Opening/Hint rows cleanly while keeping top-level selector visible
  selectEl.value = 'post_game';
  selectEl.dispatchEvent({ type: 'change', stopPropagation() {} });
  assert.deepEqual(changes, ['post_game']);
  assert.equal(panel.getCoachingMode(), 'post_game');
  assert.equal(panel.getFeedbackMode(), true);
  assert.equal(root.querySelector('[role="radiogroup"]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-opening-row]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-hint-row]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-coaching-row]').style.display, 'flex');

  // Loading progress state
  panel.setRecap({ loading: true, progressText: 'Analyzing game… (2/5)' });
  const recapEl = root.querySelector('[data-chessmate-recap]');
  assert.equal(recapEl.style.display, 'flex');
  assert.equal(recapEl.getAttribute('data-chessmate-recap-loading'), 'true');
  assert.ok(recapEl.textContent.includes('POST-GAME FEEDBACK'));
  assert.ok(recapEl.textContent.includes('Analyzing game… (2/5)'));

  // Completed feedback card with accuracy, ~rating, takeaway, and moments
  const feedbackCard = {
    title: 'POST-GAME FEEDBACK',
    accuracy: 85.2,
    estimatedRating: 1650,
    moveCount: 14,
    blunders: 1,
    mistakes: 0,
    takeaway: 'Slow down in sharp moments to verify piece safety before moving.',
    moments: [
      { kind: 'blunder', title: 'Biggest blunder', moveLabel: 'Move 9: Qh5??', summary: 'Move 9: Qh5?? lost ~3.0 pawns; better was Nf3.' },
    ],
  };
  panel.setRecap(feedbackCard);
  assert.equal(recapEl.getAttribute('data-chessmate-recap-loading'), '');
  assert.equal(root.querySelector('[data-chessmate-recap-stats]').textContent, '85% · ~1650');
  assert.equal(root.querySelector('[data-chessmate-recap-takeaway]').textContent, feedbackCard.takeaway);
  assert.ok(parseFloat(root.style.top) + 42 + COACHING_ROW_HEIGHT + RECAP_BASE_HEIGHT + RECAP_ROW_HEIGHT + 34 <= 680 - 8 + 1);

  // MO idempotency
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 40; i++) {
    panel.setCoachingMode('post_game');
    panel.setRecap(feedbackCard);
  }
  assert.equal(spy.queue.length, 0, 'repeated setCoachingMode & setRecap queue 0 DOM mutations');
});

// ---- 7. content.js End-to-End Integration ----
test('content.js integration: zero live help in feedbackMode, post-game analysis + Gemini upgrade, cancellation, anti-flash, live toggle, and #22 gate', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const g = playLine(['e2e4', 'e7e5', 'd1h5', 'b8c6', 'h5f7']);
  const k = (f) => positionKey(f);
  const workerEvals = {
    [k(g.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv e2e4 e7e5', 'bestmove e2e4'],
    [k(g.fens[1])]: ['info depth 10 multipv 1 score cp -25 pv e7e5 g1f3', 'bestmove e7e5'],
    [k(g.fens[2])]: ['info depth 10 multipv 1 score cp 30 pv g1f3 b8c6', 'bestmove g1f3'],
    [k(g.fens[3])]: ['info depth 10 multipv 1 score cp 460 pv b8c6 g2g3', 'bestmove b8c6'],
    [k(g.fens[4])]: ['info depth 10 multipv 1 score cp 200 pv h5f7 e8d8', 'bestmove h5f7'],
    [k(g.fens[5])]: ['info depth 10 multipv 1 score cp -220 pv e8d8', 'bestmove e8d8'],
  };

  let workersCreated = 0;
  let goCalls = 0;
  let stops = 0;
  let llmExplainCalls = 0;
  let llmPostGameCalls = 0;
  let holdGo = false;
  let heldGoResolve = null;
  let holdPostGameLlm = false;
  let heldPostGameLlmResolve = null;
  const store = {};
  const storageListeners = [];
  const storage = {
    get: async (key) => (typeof key === 'string' && key in store ? { [key]: store[key] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (msg) => {
        if (msg?.type === 'chessmate:explain') {
          llmExplainCalls++;
          return { text: 'Live AI rationale.', source: 'llm' };
        }
        if (msg?.type === 'chessmate:explainPostGame' || msg?.type === 'chessmate.explainPostGame') {
          llmPostGameCalls++;
          if (holdPostGameLlm) {
            return new Promise((resolve) => { heldPostGameLlmResolve = resolve; });
          }
          return { text: 'Double-check queen sorties early and verify piece safety before moving.', source: 'llm' };
        }
        return { ok: true };
      },
    },
    storage: {
      local: storage,
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
    },
  };

  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { workersCreated++; this.fen = START_FEN; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('position fen ')) this.fen = s.slice('position fen '.length).split(' moves ')[0];
      else if (s === 'stop') {
        stops++;
        if (heldGoResolve) { const r = heldGoResolve; heldGoResolve = null; r(); }
        say('bestmove e2e4');
      } else if (s.startsWith('go')) {
        goCalls++;
        const emit = () => {
          const lines = workerEvals[k(this.fen)] || ['info depth 10 multipv 1 score cp 0 pv e2e4', 'bestmove e2e4'];
          for (const l of lines) say(l);
        };
        if (holdGo) heldGoResolve = emit;
        else emit();
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');

  try {
    // Part A: feedbackMode: true + useAi: true on rated live game URL -> ZERO live assistance, post-game analysis + Gemini takeaway
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmExplainCalls = 0; llmPostGameCalls = 0; holdGo = false;
    store[FEEDBACK_MODE_KEY] = true;
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w1 = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/2901' }, chromeApi: api, storage,
    });
    await settle(clock, 1200);

    // Play 1. e4 e5 2. Qh5?? Nc6 3. Qxf7+ on live game URL
    dom.movePiece('e2', 'e4'); page.addMove('e4');
    await settle(clock, 600);
    dom.movePiece('e7', 'e5'); page.addMove('e5');
    await settle(clock, 800);
    dom.movePiece('d1', 'h5'); page.addMove('Qh5');
    await settle(clock, 600);
    dom.movePiece('b8', 'c6'); page.addMove('Nc6');
    await settle(clock, 800);
    dom.pieces.f7.remove();
    dom.movePiece('h5', 'f7'); page.addMove('Qxf7+');
    await settle(clock, 600);

    // STRICT ZERO LIVE ASSISTANCE checks (Issue #94 runs background precompute in active post_game with ZERO visible UI/warnings/recap)
    assert.ok(workersCreated >= 1, 'Issue #94 precomputes in background during active post_game');
    assert.ok(goCalls >= 1, 'Issue #94 runs background prediction/precomputation during active post_game');
    assert.equal(llmPostGameCalls, 0, 'ZERO post-game LLM calls before game over');
    assert.equal(findOverlay(page.board), null, 'ZERO board arrows/hints/threats/blunder marks');
    assert.equal(findBanner(dom.doc), null, 'ZERO fair-play banner during self-play');
    assert.equal(dom.doc.querySelector('[data-chessmate-warning]')?.style.display, 'none', 'ZERO red live-game warning in self-play');
    assert.equal(dom.doc.querySelector('[data-chessmate-banner]')?.style.display || 'none', 'none', 'ZERO blunder banner');
    assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.style.display, 'none', 'ZERO live SAN heading shown in post_game');
    assert.equal(dom.doc.querySelector('[data-chessmate-body]')?.style.display, 'none', 'ZERO live WHY body shown in post_game');
    assert.equal(dom.doc.querySelector('[data-chessmate-status]')?.textContent, 'Post-game · Recording');
    assert.equal(dom.doc.querySelector('[role="radiogroup"]')?.style.display, 'none', 'Vibe row hidden in self-play');
    assert.equal(dom.doc.querySelector('[data-chessmate-coaching-row]')?.style.display, 'flex', 'Coaching selector remains reachable');

    // Trigger neg:game-over -> shows loading, analyzes game with Stockfish, upgrades takeaway with Gemini
    holdGo = true;
    const goBeforeGameOver = goCalls;
    const modal = el(dom, 'div', 'game-over-modal-component', 'Checkmate');
    dom.body.appendChild(modal);
    await settle(clock, 200);

    const recapLoading = dom.doc.querySelector('[data-chessmate-recap]');
    assert.ok(recapLoading && recapLoading.style.display === 'flex');
    assert.equal(recapLoading.getAttribute('data-chessmate-recap-loading'), 'true');
    assert.match(recapLoading.textContent, /Analyzing game…/);
    assert.equal(workersCreated, 1, 'single shared Stockfish worker reused for post-game recap');

    // Release sequential searches cleanly
    holdGo = false;
    for (let i = 0; i < 10 && heldGoResolve; i++) {
      const r = heldGoResolve;
      heldGoResolve = null;
      r();
      await settle(clock, 60);
    }
    await settle(clock, 400);

    const postGameGoCalls = goCalls - goBeforeGameOver;
    assert.ok(postGameGoCalls >= 5 && postGameGoCalls <= 6, `analyzed unique FENs sequentially after game over (got ${postGameGoCalls})`);
    assert.equal(llmPostGameCalls, 1, 'enhanced takeaway via explainPostGame when useAi: true');
    assert.equal(findOverlay(page.board), null, 'still zero board overlays post-game');
    assert.equal(dom.doc.querySelector('[data-chessmate-warning]')?.style.display, 'none');

    const finalRecap = dom.doc.querySelector('[data-chessmate-recap]');
    assert.equal(finalRecap.getAttribute('data-chessmate-recap-loading'), '');
    assert.ok(finalRecap.textContent.includes('POST-GAME FEEDBACK'));
    assert.match(dom.doc.querySelector('[data-chessmate-recap-stats]')?.textContent || '', /\d+% · ~\d+/);
    assert.equal(
      dom.doc.querySelector('[data-chessmate-recap-takeaway]')?.textContent,
      'Double-check queen sorties early and verify piece safety before moving.',
    );
    assert.match(finalRecap.textContent, /Move 2: Qh5\?\?/);
    const fbActions = finalRecap.querySelector('[data-chessmate-recap-actions]');
    const fbReview = finalRecap.querySelector('[data-chessmate-recap-review]');
    const fbCopy = finalRecap.querySelector('[data-chessmate-recap-copy]');
    assert.equal(fbActions?.children[0], fbCopy);
    assert.equal(fbActions?.children[1], fbReview);
    assert.ok(fbReview && fbReview.getAttribute('href') === `https://www.chess.com/analysis?fen=${encodeURIComponent(g.fens[2])}`);
    assert.equal(fbReview.getAttribute('target'), '_blank');
    assert.equal(fbReview.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(fbReview.textContent, 'Analysis ↗');
    assert.equal(fbReview.getAttribute('title'), 'Open position on Chess.com Analysis Board (new tab)');
    assert.ok(fbCopy && fbCopy.textContent === 'Copy FEN');
    w1.stop();

    // Part B: useAi: false keeps deterministic buildEngineTakeaway and makes 0 LLM calls
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; llmExplainCalls = 0; llmPostGameCalls = 0; holdGo = false;
    store[FEEDBACK_MODE_KEY] = true;
    store[SETTINGS_KEY] = { useAi: false, apiKey: 'sk-ignored' };

    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Qh5', 'Nc6'] });
    domB.movePiece('e2', 'e4'); domB.movePiece('e7', 'e5'); domB.movePiece('d1', 'h5'); domB.movePiece('b8', 'c6');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));

    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/2902' }, chromeApi: api, storage,
    });
    await settle(clockB, 400);
    assert.ok(goCalls >= 1, 'Issue #94 background precompute runs during active post_game with useAi: false');
    assert.equal(llmExplainCalls, 0, 'zero live LLM calls when useAi: false');

    domB.body.appendChild(el(domB, 'div', 'game-over-modal-component', 'Black Won by Resignation'));
    await settle(clockB, 500);
    assert.equal(llmPostGameCalls, 0, 'zero LLM calls when useAi: false');
    assert.ok(domB.doc.querySelector('[data-chessmate-recap-takeaway]')?.textContent.length > 10);
    wB.stop();

    // Part C: Cancellation mid-analysis on dismiss × AND on new game start
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmPostGameCalls = 0; holdGo = true; heldGoResolve = null;
    store[FEEDBACK_MODE_KEY] = true;
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };

    const domC = createDom();
    const clockC = createClock();
    globalThis.MutationObserver = domC.MutationObserver;
    domC.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Qh5', 'Nc6'] });
    domC.movePiece('e2', 'e4'); domC.movePiece('e7', 'e5'); domC.movePiece('d1', 'h5'); domC.movePiece('b8', 'c6');
    domC.body.appendChild(el(domC, 'button', 'abort-button', 'Abort'));
    const wC = content.start(domC.doc, {
      setTimer: clockC.setTimer, clearTimer: clockC.clearTimer, now: clockC.now,
      loc: { pathname: '/game/live/2903' }, chromeApi: api, storage,
    });
    await settle(clockC, 300);

    const goBeforeModalC = goCalls;
    const modalC = el(domC, 'div', 'game-over-modal-component', 'Checkmate');
    domC.body.appendChild(modalC);
    await settle(clockC, 200);
    assert.equal(goCalls, goBeforeModalC + 1, 'started first post-game FEN analysis');
    assert.equal(domC.doc.querySelector('[data-chessmate-recap]')?.getAttribute('data-chessmate-recap-loading'), 'true');

    // Dismiss × mid-analysis -> cancels immediately, stops worker, never shows recap or calls LLM
    domC.doc.querySelector('[data-chessmate-recap-dismiss]').click();
    await settle(clockC, 300);
    assert.ok(stops >= 1, 'dismiss mid-analysis stops running Stockfish search');
    assert.equal(goCalls, goBeforeModalC + 1, 'no further FENs analyzed after dismiss');
    assert.equal(llmPostGameCalls, 0, 'no LLM call after dismiss');
    assert.equal(domC.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none');

    // Trigger another game over, start analysis, then start a new active game mid-analysis!
    modalC.remove();
    await settle(clockC, 250);
    const modalC2 = el(domC, 'div', 'game-over-modal-component', 'Checkmate');
    domC.body.appendChild(modalC2);
    await settle(clockC, 200);
    const goBeforeNewGame = goCalls;
    assert.equal(domC.doc.querySelector('[data-chessmate-recap]')?.getAttribute('data-chessmate-recap-loading'), 'true');
    // New game starts (modal removed -> ev.active becomes true)
    modalC2.remove();
    await settle(clockC, 300);
    assert.ok(goCalls <= goBeforeNewGame + 1, 'new game cancels post-game FEN queue (at most 1 active precompute)');
    assert.equal(llmPostGameCalls, 0, 'new game prevents stale post-game LLM call');
    assert.equal(domC.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none', 'loading card cleared on new game');
    wC.stop();

    // Part E (Regression #52): Toggling feedbackMode OFF mid-Stockfish (panel pill) AND mid-LLM coaching (storage.onChanged)
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmPostGameCalls = 0;
    holdGo = true; heldGoResolve = null;
    holdPostGameLlm = false; heldPostGameLlmResolve = null;
    storageListeners.length = 0;
    store[FEEDBACK_MODE_KEY] = true;
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };

    const domE = createDom();
    const clockE = createClock();
    globalThis.MutationObserver = domE.MutationObserver;
    domE.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Qh5', 'Nc6'] });
    domE.movePiece('e2', 'e4'); domE.movePiece('e7', 'e5'); domE.movePiece('d1', 'h5'); domE.movePiece('b8', 'c6');
    domE.body.appendChild(el(domE, 'button', 'abort-button', 'Abort'));
    const wE = content.start(domE.doc, {
      setTimer: clockE.setTimer, clearTimer: clockE.clearTimer, now: clockE.now,
      loc: { pathname: '/game/live/2906' }, chromeApi: api, storage,
    });
    await settle(clockE, 300);

    // E1: Hold Stockfish on post-game FEN #1, click panel toggle OFF -> must stop worker, abort remaining post-game FENs, prevent LLM, and clear card
    const goBeforeModalE1 = goCalls;
    const modalE1 = el(domE, 'div', 'game-over-modal-component', 'Checkmate');
    domE.body.appendChild(modalE1);
    await settle(clockE, 200);
    assert.equal(goCalls, goBeforeModalE1 + 1, 'E1: started Stockfish post-game FEN #1');
    assert.equal(domE.doc.querySelector('[data-chessmate-recap]')?.getAttribute('data-chessmate-recap-loading'), 'true');

    const selE1 = domE.doc.querySelector('[data-chessmate-coaching]');
    selE1.value = 'full';
    selE1.dispatchEvent({ type: 'change', stopPropagation() {} });
    holdGo = false;
    for (let i = 0; i < 6 && heldGoResolve; i++) {
      const r = heldGoResolve;
      heldGoResolve = null;
      r();
      await settle(clockE, 50);
    }
    await settle(clockE, 400);

    assert.ok(stops >= 1, 'E1: toggle-off mid-Stockfish sends stop to worker');
    assert.equal(goCalls, goBeforeModalE1 + 1, 'E1: toggle-off mid-Stockfish aborts queued post-game FENs');
    assert.equal(llmPostGameCalls, 0, 'E1: toggle-off mid-Stockfish skips post-game LLM');
    assert.equal(store[COACHING_MODE_KEY], 'full', 'E1: persists coachingMode full');
    assert.equal(store[FEEDBACK_MODE_KEY], false, 'E1: syncs legacy feedbackMode false');
    assert.equal(domE.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none', 'E1: loading recap cleared');
    assert.equal(domE.doc.querySelector('[data-chessmate-status]')?.textContent, 'Ready');
    wE.stop();

    // E2: Toggle back ON cleanly, complete Stockfish while post-game LLM is pending, toggle OFF via storage.onChanged -> ignores stale LLM reply
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmPostGameCalls = 0;
    holdGo = false; heldGoResolve = null;
    holdPostGameLlm = true; heldPostGameLlmResolve = null;
    storageListeners.length = 0;
    delete store[COACHING_MODE_KEY];
    store[FEEDBACK_MODE_KEY] = true;
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };

    const domE2 = createDom();
    const clockE2 = createClock();
    globalThis.MutationObserver = domE2.MutationObserver;
    domE2.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Qh5', 'Nc6'] });
    domE2.movePiece('e2', 'e4'); domE2.movePiece('e7', 'e5'); domE2.movePiece('d1', 'h5'); domE2.movePiece('b8', 'c6');
    domE2.body.appendChild(el(domE2, 'button', 'abort-button', 'Abort'));
    const wE2 = content.start(domE2.doc, {
      setTimer: clockE2.setTimer, clearTimer: clockE2.clearTimer, now: clockE2.now,
      loc: { pathname: '/game/live/2907' }, chromeApi: api, storage,
    });
    await settle(clockE2, 300);

    domE2.body.appendChild(el(domE2, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clockE2, 400);
    assert.equal(llmPostGameCalls, 1, 'E2: post-game LLM call started after Stockfish finished');
    assert.equal(domE2.doc.querySelector('[data-chessmate-recap]')?.style.display, 'flex');
    assert.ok(heldPostGameLlmResolve, 'E2: post-game LLM request is pending');

    // Emit storage.onChanged to toggle feedbackMode OFF mid-LLM, then resolve pending LLM reply
    for (const fn of storageListeners) fn({ [FEEDBACK_MODE_KEY]: { newValue: false } }, 'local');
    await settle(clockE2, 100);
    assert.equal(domE2.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none', 'E2: recap cleared immediately on storage toggle OFF');

    heldPostGameLlmResolve({ text: 'Stale Gemini coaching that must not appear.', source: 'llm' });
    heldPostGameLlmResolve = null;
    holdPostGameLlm = false;
    await settle(clockE2, 300);

    assert.equal(domE2.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none', 'E2: stale LLM reply ignored after toggle OFF');
    assert.equal(domE2.doc.querySelector('[data-chessmate-recap-takeaway]')?.textContent, '', 'E2: stale LLM text never rendered');
    wE2.stop();

    // Part D: Startup anti-flash when stored feedbackMode: true behind slow storage, live storage.onChanged toggle, and #22 lobby/abort gate
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; llmExplainCalls = 0; llmPostGameCalls = 0; holdGo = false;
    let resolveFeedbackGet;
    const deferredStore = { [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' } };
    const deferredStorage = {
      get: (key) => (key === FEEDBACK_MODE_KEY
        ? new Promise((r) => { resolveFeedbackGet = r; })
        : Promise.resolve(typeof key === 'string' && key in deferredStore ? { [key]: deferredStore[key] } : {})),
      set: async (o) => Object.assign(deferredStore, o),
    };
    const deferredListeners = [];
    const deferredApi = {
      runtime: api.runtime,
      storage: { local: deferredStorage, onChanged: { addListener: (fn) => deferredListeners.push(fn) } },
    };
    globalThis.chrome = deferredApi;

    const domD = createDom();
    const clockD = createClock();
    globalThis.MutationObserver = domD.MutationObserver;
    // Active Scholar's threat position on live URL
    const pageD = domD.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5'] });
    pageD.board.className = 'board flipped';
    domD.movePiece('e2', 'e4'); domD.movePiece('e7', 'e5'); domD.movePiece('f1', 'c4'); domD.movePiece('b8', 'c6'); domD.movePiece('d1', 'h5');
    domD.body.appendChild(el(domD, 'button', 'abort-button', 'Abort'));

    const wD = content.start(domD.doc, {
      setTimer: clockD.setTimer, clearTimer: clockD.clearTimer, now: clockD.now,
      loc: { pathname: '/game/live/2904' }, chromeApi: deferredApi, storage: deferredStorage,
    });
    await settle(clockD, 800);

    // While deferred storage is still pending: ZERO Stockfish, ZERO overlays, ZERO live warning, ZERO M4 banner!
    assert.equal(workersCreated, 0, 'anti-flash: 0 Stockfish workers while feedbackMode storage pending');
    assert.equal(goCalls, 0, 'anti-flash: 0 goCalls while feedbackMode storage pending');
    assert.equal(findOverlay(pageD.board), null, 'anti-flash: 0 arrows/threats while storage pending');
    assert.equal(findBanner(domD.doc), null, 'anti-flash: 0 fair-play banner while storage pending');
    assert.ok(!domD.doc.querySelector('[data-chessmate-warning]') || domD.doc.querySelector('[data-chessmate-warning]').style.display === 'none', 'anti-flash: 0 red warning while pending');

    resolveFeedbackGet({ [FEEDBACK_MODE_KEY]: true });
    await settle(clockD, 500);
    assert.ok(goCalls >= 1, 'settled feedbackMode: true precomputes silently in background');
    assert.equal(findOverlay(pageD.board), null, 'settled feedbackMode: true still 0 overlays');
    assert.equal(domD.doc.querySelector('[data-chessmate-warning]')?.style.display || 'none', 'none', 'settled feedbackMode: true still 0 live warning');
    assert.equal(domD.doc.querySelector('[data-chessmate-status]')?.textContent, 'Post-game · Recording');

    // Live storage.onChanged toggles feedbackMode OFF mid-game -> instant 0-call live assistance! (liveWarning remains off by default)
    const goBeforeToggleOff = goCalls;
    for (const fn of deferredListeners) fn({ [FEEDBACK_MODE_KEY]: { newValue: false } }, 'local');
    await settle(clockD, 600);
    assert.equal(goCalls, goBeforeToggleOff, 'toggling feedbackMode OFF mid-game renders immediately from cached precompute (0 extra Stockfish calls!)');
    assert.ok(findOverlay(pageD.board)?.querySelector('[data-chessmate-arrow]'), 'toggling OFF renders live arrow');
    assert.ok(findOverlay(pageD.board)?.querySelector('[data-chessmate-threats]'), 'toggling OFF renders live threats');
    assert.ok(!domD.doc.querySelector('[data-chessmate-warning]') || domD.doc.querySelector('[data-chessmate-warning]').style.display === 'none', 'live warning stays off by default when feedbackMode toggles OFF');

    // Opting in to liveWarning via storage.onChanged shows warning immediately while feedbackMode is OFF
    for (const fn of deferredListeners) fn({ [LIVE_WARNING_KEY]: { newValue: true } }, 'local');
    await settle(clockD, 100);
    assert.equal(domD.doc.querySelector('[data-chessmate-warning]')?.style.display, 'block', 'enabling liveWarning shows live warning on live URL');

    // Live storage.onChanged toggles feedbackMode back ON -> immediately strips all live overlays, warning & banner
    const goBeforeToggleOn = goCalls;
    for (const fn of deferredListeners) fn({ [FEEDBACK_MODE_KEY]: { newValue: true } }, 'local');
    await settle(clockD, 300);
    assert.equal(goCalls, goBeforeToggleOn, 'toggling ON reuses cached evaluation cleanly');
    assert.equal(findOverlay(pageD.board), null, 'toggling ON clears arrows/threats immediately');
    assert.equal(domD.doc.querySelector('[data-chessmate-warning]')?.style.display, 'none', 'toggling ON hides live warning immediately');
    assert.equal(domD.doc.querySelector('[data-chessmate-status]')?.textContent, 'Post-game · Recording');

    // Enabling liveWarning while feedbackMode is ON keeps warning strictly hidden
    for (const fn of deferredListeners) fn({ [LIVE_WARNING_KEY]: { newValue: true } }, 'local');
    await settle(clockD, 100);
    assert.equal(domD.doc.querySelector('[data-chessmate-warning]')?.style.display, 'none', 'liveWarning stays hidden in self-play');
    wD.stop();

    // #22 gate: <2-move abort (0 post-game analysis) & lobby in feedbackMode: true -> ZERO Stockfish/LLM/recap
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; llmPostGameCalls = 0;
    delete store[COACHING_MODE_KEY];
    store[FEEDBACK_MODE_KEY] = true;
    const domAbort = createDom();
    const clockAbort = createClock();
    globalThis.MutationObserver = domAbort.MutationObserver;
    domAbort.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    domAbort.movePiece('e2', 'e4');
    domAbort.body.appendChild(el(domAbort, 'button', 'abort-button', 'Abort'));
    const wAbort = content.start(domAbort.doc, {
      setTimer: clockAbort.setTimer, clearTimer: clockAbort.clearTimer, now: clockAbort.now,
      loc: { pathname: '/game/live/2905' }, chromeApi: api, storage,
    });
    await settle(clockAbort, 400);
    const goBeforeAbortModal = goCalls;
    domAbort.body.appendChild(el(domAbort, 'div', 'game-over-modal-component', 'Game Aborted'));
    await settle(clockAbort, 400);
    assert.equal(goCalls, goBeforeAbortModal, '<2 user moves abort triggers 0 post-game analysis goCalls');
    assert.equal(llmPostGameCalls, 0, '<2 user moves abort triggers 0 post-game LLM calls');
    assert.equal(domAbort.doc.querySelector('[data-chessmate-recap]'), null, 'no fake recap on abort');
    wAbort.stop();

    content.__resetEngine();
    workersCreated = 0; goCalls = 0; llmPostGameCalls = 0;
    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    domLobby.makeLivePage({ moveListEmpty: true });
    const lobbyBox = el(domLobby, 'div', 'new-game-index-component');
    lobbyBox.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobbyBox);
    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage,
    });
    await settle(clockLobby, 400);
    assert.equal(workersCreated, 0, 'lobby spawns 0 Stockfish workers');
    assert.equal(goCalls, 0, 'lobby triggers 0 Stockfish goCalls');
    assert.equal(domLobby.doc.querySelector('[data-chessmate-status]')?.textContent, 'Post-game · Ready');
    wLobby.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});
