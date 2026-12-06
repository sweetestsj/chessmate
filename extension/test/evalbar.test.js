// Comprehensive tests for M7.4 (issue #77): Thin vertical Eval Bar beside the board (0 extra engine calls).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EVAL_BAR_KEY, DEFAULT_EVAL_BAR, EVAL_BAR_ATTR, EVAL_BAR_WIDTH,
  normalizeEvalBar, loadEvalBar, saveEvalBar,
  extractStmScore, toWhitePovScore, whiteWinProbFromScore, evalToWhiteWinProb,
  formatCompactEval, evalStateFromResult, computeEvalBarPosition, createEvalBar, findEvalBar,
} from '../src/evalbar.js';
import {
  EVAL_BAR_KEY as UI_EVAL_BAR_KEY,
  DEFAULT_EVAL_BAR as UI_DEFAULT_EVAL_BAR,
  normalizeEvalBar as uiNormalizeEvalBar,
  loadEvalBar as uiLoadEvalBar,
  saveEvalBar as uiSaveEvalBar,
} from '../src/settings-ui.js';
import { COACHING_MODE_KEY } from '../src/feedback.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { isOwnNode, relevantRecords } from '../src/guard.js';
import { winProb } from '../src/blunder.js';
import { t, LANG_KEY } from '../src/i18n.js';
import { findOverlay } from '../src/overlay.js';
import { applyMove, positionKey } from '../src/san.js';
import { createDom, createClock, tick } from './fakedom.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BLACK_TURN_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

async function settle(clock, ms = 800, step = 40) {
  for (let i = 0; i < ms; i += step) {
    clock.advance(step);
    await tick();
  }
}

const el = (dom, tag, cls = '', text = '') => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
};

// ---- 1. Pure math, White-POV conversion, compact formatting & placement ----
test('evalbar.js pure math: stm -> White POV conversion, logistic winProb, compact eval labels & flip-aware state', () => {
  assert.ok(EVAL_BAR_WIDTH >= 8 && EVAL_BAR_WIDTH <= 10, `bar width ${EVAL_BAR_WIDTH}px is 8-10px`);

  // Unscored inputs -> null
  assert.equal(extractStmScore(null), null);
  assert.equal(extractStmScore({}), null);
  assert.equal(toWhitePovScore({}, START_FEN), null);
  assert.equal(evalToWhiteWinProb({}, START_FEN), null);
  assert.equal(evalStateFromResult({}, START_FEN), null);

  // Equal position (0 cp)
  assert.deepEqual(toWhitePovScore({ evalCp: 0 }, START_FEN), { cp: 0, mate: null });
  assert.equal(evalToWhiteWinProb({ evalCp: 0 }, START_FEN), 0.5);
  assert.equal(formatCompactEval({ cp: 0, mate: null }), '0.0');
  assert.equal(formatCompactEval({ cp: -3, mate: null }), '0.0'); // never '-0.0'

  // White to move +140 cp -> White ahead +1.4
  const wPlus = evalStateFromResult({ evalCp: 140 }, START_FEN, 'w');
  assert.equal(wPlus.label, '+1.4');
  assert.equal(wPlus.winningSide, 'w');
  assert.ok(Math.abs(wPlus.whiteProb - winProb(140)) < 1e-12);
  assert.ok(wPlus.whitePct > 60 && wPlus.whitePct < 70);
  assert.equal(Math.round((wPlus.whitePct + wPlus.blackPct) * 10) / 10, 100);

  // Black to move +140 cp (from Black's stm view) -> White POV is -140 cp -> -1.4, Black winning!
  const bAhead = evalStateFromResult({ evalCp: 140 }, BLACK_TURN_FEN, 'w');
  assert.equal(bAhead.label, '-1.4');
  assert.equal(bAhead.winningSide, 'b');
  assert.ok(Math.abs(bAhead.whiteProb - winProb(-140)) < 1e-12);
  assert.ok(Math.abs(bAhead.whiteProb + wPlus.whiteProb - 1) < 1e-12, 'logistic curve symmetric');

  // Black to move -210 cp (Black is losing) -> White POV is +210 cp -> +2.1, White winning!
  const bLosing = evalStateFromResult({ evalCp: -210 }, BLACK_TURN_FEN, 'b');
  assert.equal(bLosing.label, '+2.1');
  assert.equal(bLosing.winningSide, 'w');
  assert.equal(bLosing.orient, 'b');
  assert.ok(bLosing.whitePct > 65);

  // Falls back to lines[0] when top-level evalCp/mate missing
  const fromLine = evalStateFromResult({ lines: [{ evalCp: 90, best: 'e7e5' }] }, BLACK_TURN_FEN, 'w');
  assert.equal(fromLine.label, '-0.9');
  assert.equal(fromLine.winningSide, 'b');

  // Forced mate: White stm mate 3 -> M3 (100% White); Black stm mate 2 -> -M2 (0% White)
  const wMate = evalStateFromResult({ mate: 3 }, START_FEN, 'w');
  assert.equal(wMate.label, 'M3');
  assert.equal(wMate.winningSide, 'w');
  assert.equal(wMate.whiteProb, 1);
  assert.equal(wMate.whitePct, 100);
  assert.equal(wMate.blackPct, 0);

  const bMate = evalStateFromResult({ mate: 2 }, BLACK_TURN_FEN, 'b');
  assert.equal(bMate.label, '-M2');
  assert.equal(bMate.winningSide, 'b');
  assert.equal(bMate.whiteProb, 0);
  assert.equal(bMate.whitePct, 0);
  assert.equal(bMate.blackPct, 100);

  // Black stm getting mated in 2 (mate: -2) -> White mates in 2 -> M2 (100% White)
  const bMated = evalStateFromResult({ mate: -2 }, BLACK_TURN_FEN, 'w');
  assert.equal(bMated.label, 'M2');
  assert.equal(bMated.winningSide, 'w');
  assert.equal(bMated.whiteProb, 1);

  // Checkmate terminal (mate: 0)
  const wMated = evalStateFromResult({ mate: 0 }, START_FEN, 'w');
  assert.equal(wMated.label, '#');
  assert.equal(wMated.winningSide, 'b');
  assert.equal(wMated.whiteProb, 0);

  // Extreme non-mate clamping keeps a thin sliver visible (4%..96%)
  const huge = evalStateFromResult({ evalCp: 2500 }, START_FEN, 'w');
  assert.equal(huge.whitePct, 96);
  assert.equal(huge.blackPct, 4);

  // Outer-edge placement (left preferred, right fallback when board flush left, inner-left when cramped)
  assert.deepEqual(
    computeEvalBarPosition({ left: 100, right: 700, top: 50, bottom: 650, width: 600, height: 600 }, 1400, 900),
    { left: 87, top: 50, width: 9, height: 600, side: 'left' },
  );
  assert.deepEqual(
    computeEvalBarPosition({ left: 4, right: 604, top: 50, bottom: 650, width: 600, height: 600 }, 1400, 900),
    { left: 608, top: 50, width: 9, height: 600, side: 'right' },
  );
  assert.deepEqual(
    computeEvalBarPosition({ left: 2, right: 398, top: 20, bottom: 416, width: 396, height: 396 }, 400, 600),
    { left: 2, top: 20, width: 9, height: 396, side: 'inner-left' },
  );
  assert.equal(computeEvalBarPosition({ left: 0, top: 0, width: 0, height: 0 }, 1400, 900), null);
});

// ---- 2. DOM component: flip-aware, reduced-motion, pointer-events: none, MO-idempotent, guard.js ----
test('evalbar.js DOM: pointer-events: none, flip-aware orientation, reduced-motion, guard.js isolation, and MO idempotency', () => {
  const dom = createDom();
  let reduced = false;
  dom.doc.defaultView.matchMedia = () => ({ matches: reduced });

  const board = dom.makeBoard();
  dom.body.appendChild(board);

  const bar = createEvalBar({ doc: dom.doc, getBoard: () => board, lang: 'en' });
  assert.equal(findEvalBar(dom.doc), null, 'lazy build: nothing in DOM until shown');

  // Unflipped (White at bottom), White +1.4 -> White at bottom, Black at top, label '+1.4' at bottom
  bar.update({ evalCp: 140 }, START_FEN, { board });
  const root = findEvalBar(dom.doc);
  assert.ok(root);
  assert.equal(root.style.pointerEvents, 'none');
  assert.equal(root.style.width, '9px');
  assert.equal(root.style.left, '87px');
  assert.equal(root.style.top, '50px');
  assert.equal(root.style.height, '600px');
  assert.equal(root.style.display, 'block');
  assert.equal(root.getAttribute('role'), 'meter');

  const whiteFill = root.querySelector('[data-chessmate-evalbar-white]');
  const blackFill = root.querySelector('[data-chessmate-evalbar-black]');
  const label = root.querySelector('[data-chessmate-evalbar-label]');
  assert.equal(whiteFill.style.pointerEvents, 'none');
  assert.equal(blackFill.style.pointerEvents, 'none');
  assert.equal(label.style.pointerEvents, 'none');
  assert.equal(whiteFill.style.bottom, '0');
  assert.equal(blackFill.style.top, '0');
  assert.equal(label.textContent, '+1.4');
  assert.equal(label.style.bottom, '2px');
  assert.equal(label.style.transition || '', '');
  assert.match(whiteFill.style.transition, /height/);

  // Flipped board (Black at bottom), White still +1.4 -> White moves to TOP, Black moves to BOTTOM, label '+1.4' moves to TOP
  board.className = 'board flipped';
  bar.update({ evalCp: 140 }, START_FEN, { board });
  assert.equal(whiteFill.style.top, '0');
  assert.equal(whiteFill.style.bottom, '');
  assert.equal(blackFill.style.bottom, '0');
  assert.equal(blackFill.style.top, '');
  assert.equal(label.style.top, '2px');
  assert.equal(label.style.bottom, '');

  // Black winning (-M3) on flipped board -> label '-M3' moves to BOTTOM (player's winning side)
  bar.update({ mate: -3 }, START_FEN, { board });
  assert.equal(label.textContent, '-M3');
  assert.equal(label.style.bottom, '2px');
  assert.equal(whiteFill.style.height, '0%');
  assert.equal(blackFill.style.height, '100%');

  // prefers-reduced-motion disables CSS height transition
  reduced = true;
  bar.update({ evalCp: 200 }, START_FEN, { board });
  assert.equal(whiteFill.style.transition, 'none');
  assert.equal(blackFill.style.transition, 'none');

  // guard.js ignores evalbar mutations
  assert.equal(isOwnNode(root), true);
  assert.equal(isOwnNode(label), true);
  assert.equal(relevantRecords([
    { type: 'attributes', target: root, addedNodes: [], removedNodes: [] },
    { type: 'characterData', target: label, addedNodes: [], removedNodes: [] },
  ], { board }), false);

  // MO idempotency: repeated identical updates queue 0 DOM mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 20; i++) {
    bar.update({ evalCp: 200 }, START_FEN, { board });
    bar.reposition(board);
    bar.setLang('en');
  }
  assert.equal(spy.queue.length, 0, 'repeated evalBar updates emit 0 DOM mutations');

  // setLang updates aria-label
  bar.setLang('ko');
  assert.equal(root.getAttribute('aria-label'), t('evalbar.aria', {}, 'ko'));

  // hide & destroy
  bar.hide();
  assert.equal(root.style.display, 'none');
  assert.equal(bar.isVisible(), false);
  bar.destroy();
  assert.equal(findEvalBar(dom.doc), null);
});

// ---- 3. Persistence, settings-ui, manifest WAR, Options page & EN/KO i18n ----
test('evalBar settings persistence, settings-ui re-exports, manifest WAR, options.html & options.js sync', async () => {
  assert.equal(EVAL_BAR_KEY, 'chessmate.evalBar');
  assert.equal(DEFAULT_EVAL_BAR, true);
  assert.equal(UI_EVAL_BAR_KEY, EVAL_BAR_KEY);
  assert.equal(UI_DEFAULT_EVAL_BAR, DEFAULT_EVAL_BAR);
  assert.equal(uiNormalizeEvalBar, normalizeEvalBar);
  assert.equal(uiLoadEvalBar, loadEvalBar);
  assert.equal(uiSaveEvalBar, saveEvalBar);

  for (const bad of [undefined, null, '', 'false', 0, 1, {}, 'constructor']) {
    assert.equal(normalizeEvalBar(bad), true);
  }
  assert.equal(normalizeEvalBar(false), false);
  assert.equal(normalizeEvalBar(true), true);

  const mem = {};
  const store = {
    get: async (k) => (k in mem ? { [k]: mem[k] } : {}),
    set: async (o) => Object.assign(mem, o),
  };
  assert.equal(await loadEvalBar(store), true);
  assert.equal(await saveEvalBar(false, store), false);
  assert.equal(mem[EVAL_BAR_KEY], false);
  assert.equal(await loadEvalBar(store), false);
  assert.equal(await loadEvalBar({ get: async () => { throw new Error('err'); } }), true);
  assert.equal(await saveEvalBar(false, null), false);

  const mf = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(mf.web_accessible_resources?.[0]?.resources?.includes('src/evalbar.js'), 'src/evalbar.js listed in manifest WAR');

  const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
  assert.match(html, /id="evalBar"/);
  assert.match(html, /id="evalBarText"/);

  // Options page wiring
  const elems = new Map();
  const makeOpt = (value, textContent) => ({ value, textContent });
  for (const id of [
    'optionsHeading', 'fairplayTitle', 'fairplayText', 'learning', 'langLabel', 'lang',
    'introText', 'useAi', 'useAiText', 'providerLabel', 'provider', 'endpointLabel', 'endpoint',
    'modelLabel', 'model', 'apiKeyLabel', 'apiKey', 'blunderAlerts', 'blunderAlertsText',
    'threatAlerts', 'threatAlertsText', 'threatPlanner', 'threatPlannerText',
    'evalBar', 'evalBarText',
    'coachingModeLabel', 'coachingMode', 'coachingModeDesc', 'liveWarning', 'liveWarningText', 'save', 'status',
    'err-provider', 'err-endpoint', 'err-model', 'err-apiKey',
  ]) {
    const listeners = {};
    const node = {
      id, value: '', checked: false, textContent: '', placeholder: '', className: '', listeners,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    };
    if (id === 'provider') node.options = [makeOpt('openai', 'OpenAI'), makeOpt('anthropic', 'Anthropic'), makeOpt('gemini', 'Gemini')];
    if (id === 'coachingMode') node.options = [makeOpt('mastermind', 'Mastermind'), makeOpt('full', 'Full overlay'), makeOpt('point', 'Point coaching'), makeOpt('post_game', 'Post-game feedback'), makeOpt('disabled', 'Disabled')];
    if (id === 'lang') node.options = [makeOpt('en', 'English (EN)'), makeOpt('ko', '한국어 (Korean)')];
    elems.set(id, node);
  }

  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  const onChangedListeners = [];
  const optStore = {};
  globalThis.document = { getElementById: (id) => elems.get(id) };
  globalThis.chrome = {
    storage: {
      local: { get: async (k) => (k in optStore ? { [k]: optStore[k] } : {}), set: async (o) => Object.assign(optStore, o) },
      onChanged: { addListener: (fn) => onChangedListeners.push(fn) },
    },
    permissions: { request: async () => true },
  };

  try {
    await import(`../src/options.js?evalbar=${Date.now()}`);
    await tick();
    assert.equal(elems.get('evalBar').checked, true, 'evalBar defaults ON in Options');
    assert.match(elems.get('evalBarText').textContent, /Show eval bar/);

    // Uncheck in EN -> persists false + shows status
    elems.get('evalBar').checked = false;
    for (const fn of elems.get('evalBar').listeners.change) await fn();
    await tick();
    assert.equal(optStore[EVAL_BAR_KEY], false);
    assert.equal(elems.get('status').textContent, 'Eval bar off.');

    // Switch Options to KO
    elems.get('lang').value = 'ko';
    for (const fn of elems.get('lang').listeners.change) await fn();
    await tick();
    assert.match(elems.get('evalBarText').textContent, /평가 막대 표시/);
    elems.get('evalBar').checked = true;
    for (const fn of elems.get('evalBar').listeners.change) await fn();
    await tick();
    assert.equal(optStore[EVAL_BAR_KEY], true);
    assert.equal(elems.get('status').textContent, '평가 막대 켜짐.');

    // External storage.onChanged syncs #evalBar checkbox
    for (const fn of onChangedListeners) fn({ [EVAL_BAR_KEY]: { newValue: false } }, 'local');
    await tick();
    assert.equal(elems.get('evalBar').checked, false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

// ---- 4. content.js E2E: 0 extra engine calls, #22 gate, disabled/post_game/point/full, flip, anti-flash ----
test('content.js E2E: evalBar uses cached Stockfish evals (0 extra calls), flip-aware, respects #22 & coaching modes, live toggle & anti-flash', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const f0 = START_FEN;
  const f1 = applyMove(f0, 'e2e4');
  const f2 = applyMove(f1, 'e7e5');
  const k = (f) => positionKey(f);
  const evalMap = {
    [k(f0)]: ['info depth 10 multipv 1 score cp 140 pv e2e4 e7e5', 'bestmove e2e4'],
    [k(f1)]: ['info depth 10 multipv 1 score cp -140 pv e7e5 g1f3', 'bestmove e7e5'],
    [k(f2)]: ['info depth 10 multipv 1 score mate 3 pv d1h5 g7g6 h5f7', 'bestmove d1h5'],
  };

  let workersCreated = 0;
  let goCalls = 0;
  const store = {};
  const storageListeners = [];
  const storage = {
    get: async (key) => (typeof key === 'string' && key in store ? { [key]: store[key] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: (fn) => storageListeners.push(fn) } },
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
      else if (s.startsWith('go')) {
        goCalls++;
        const lines = evalMap[k(this.fen)] || ['info depth 10 multipv 1 score cp 25 pv e2e4', 'bestmove e2e4'];
        for (const l of lines) say(l);
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');

  try {
    // A. #22 inactive lobby gate: 0 workers, eval bar NOT shown
    content.__resetEngine();
    workersCreated = 0; goCalls = 0;
    store[SETTINGS_KEY] = { useAi: false };
    store[COACHING_MODE_KEY] = 'full';
    store[EVAL_BAR_KEY] = true;

    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    domLobby.makeLivePage({ moveListEmpty: true });
    const lobby = el(domLobby, 'div', 'new-game-index-component');
    lobby.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobby);
    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage,
    });
    await settle(clockLobby, 500);
    assert.equal(workersCreated, 0);
    assert.equal(goCalls, 0);
    assert.equal(findEvalBar(domLobby.doc), null, '#22 lobby: eval bar not created/shown');
    wLobby.stop();

    // B. Active game in 'full' mode: shows +1.4 from cached Stockfish, flips with 0 extra engine calls, updates to M3, hides on disabled/post_game/game-over
    content.__resetEngine();
    workersCreated = 0; goCalls = 0;
    storageListeners.length = 0;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/7701' }, chromeApi: api, storage,
    });
    await settle(clock, 600);
    assert.equal(goCalls, 1, 'exactly 1 Stockfish call for initial turn (0 extra for evalBar)');

    const barEl = findEvalBar(dom.doc);
    assert.ok(barEl && barEl.style.display === 'block', 'eval bar visible after cached Stockfish result');
    assert.equal(barEl.style.pointerEvents, 'none');
    assert.equal(barEl.querySelector('[data-chessmate-evalbar-label]').textContent, '+1.4');
    assert.equal(barEl.querySelector('[data-chessmate-evalbar-white]').style.bottom, '0');

    // Flip board mid-game -> bar flips immediately; note move-0 flip makes orientation Black (opp turn), so unflipping back to userTurn hits cache with 0 extra calls
    page.board.className = 'board flipped';
    await settle(clock, 250);
    assert.equal(barEl.querySelector('[data-chessmate-evalbar-white]').style.top, '0');
    assert.equal(barEl.querySelector('[data-chessmate-evalbar-black]').style.bottom, '0');
    const goBeforeUnflip = goCalls;
    page.board.className = 'board';
    await settle(clock, 250);
    assert.equal(goCalls, goBeforeUnflip, 'restoring board flip on cached position triggers 0 extra Stockfish calls');

    // Live toggle OFF via storage.onChanged -> hides immediately with 0 extra calls; toggle ON -> shows immediately with 0 extra calls
    for (const fn of storageListeners) fn({ [EVAL_BAR_KEY]: { newValue: false } }, 'local');
    await tick();
    assert.equal(barEl.style.display, 'none', 'evalBar:false immediately hides bar');
    assert.equal(goCalls, goBeforeUnflip);
    for (const fn of storageListeners) fn({ [EVAL_BAR_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.equal(barEl.style.display, 'block', 'evalBar:true immediately restores bar from cached eval');
    assert.equal(goCalls, goBeforeUnflip);

    // Play 1. e4 e5 -> position f2 has mate: 3 -> eval bar updates to M3 (100% White)
    dom.movePiece('e2', 'e4'); page.addMove('e4');
    await settle(clock, 250);
    dom.movePiece('e7', 'e5'); page.addMove('e5');
    await settle(clock, 600);
    assert.equal(barEl.querySelector('[data-chessmate-evalbar-label]').textContent, 'M3');
    assert.equal(barEl.querySelector('[data-chessmate-evalbar-white]').style.height, '100%');

    // Switch to 'post_game' -> eval bar hides immediately!
    const coachingSel = dom.doc.querySelector('[data-chessmate-coaching]');
    coachingSel.value = 'post_game';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 200);
    assert.equal(barEl.style.display, 'none', 'post_game hides eval bar');

    // Switch to 'point' -> warms baseline eval & shows eval bar without pre-move arrows!
    coachingSel.value = 'point';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 400);
    assert.equal(barEl.style.display, 'block', 'point mode shows eval bar from cached baseline');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]') || null, null, 'point mode keeps 0 suggestion arrows');

    // Switch to 'disabled' -> hides eval bar immediately!
    coachingSel.value = 'disabled';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 200);
    assert.equal(barEl.style.display, 'none', 'disabled hides eval bar');

    // Re-enable 'full', then trigger game-over (#22 inactive gate) -> hides eval bar!
    coachingSel.value = 'full';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 600);
    assert.equal(barEl.style.display, 'block');
    dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clock, 300);
    assert.equal(barEl.style.display, 'none', '#22 game-over hides eval bar');
    assert.equal(dom.runaway, false);
    w.stop();

    // C. Startup anti-flash guard: stored evalBar:false never flashes before async storage resolves
    content.__resetEngine();
    workersCreated = 0; goCalls = 0;
    let resolveEvalBarGet;
    let flashedVisible = false;
    const slowStorage = {
      get: (key) => {
        if (key === EVAL_BAR_KEY) return new Promise((r) => { resolveEvalBarGet = r; });
        return Promise.resolve(key === COACHING_MODE_KEY ? { [COACHING_MODE_KEY]: 'full' } : {});
      },
      set: async () => {},
    };
    const domAnti = createDom();
    const clockAnti = createClock();
    globalThis.MutationObserver = domAnti.MutationObserver;
    domAnti.makeLivePage({ moveListEmpty: true });
    domAnti.body.appendChild(el(domAnti, 'button', 'abort-button', 'Abort'));
    const wAnti = content.start(domAnti.doc, {
      setTimer: clockAnti.setTimer, clearTimer: clockAnti.clearTimer, now: clockAnti.now,
      loc: { pathname: '/game/live/7702' }, chromeApi: api, storage: slowStorage,
    });
    await settle(clockAnti, 600);
    assert.ok(goCalls >= 1, 'Stockfish ran while evalBar storage pending');
    const barPending = findEvalBar(domAnti.doc);
    if (barPending && barPending.style.display !== 'none') flashedVisible = true;
    assert.equal(flashedVisible, false, 'anti-flash: eval bar never shows while stored evalBar is pending');
    resolveEvalBarGet({ [EVAL_BAR_KEY]: false });
    await settle(clockAnti, 200);
    const barAfter = findEvalBar(domAnti.doc);
    assert.equal(barAfter ? barAfter.style.display : 'none', 'none', 'eval bar stays hidden when stored false resolves');
    wAnti.stop();

    // D. evalBarTouched race guard + startup disabled / post_game strict hidden
    content.__resetEngine();
    let resolveTouchedGet;
    const touchedListeners = [];
    const touchedApi = {
      runtime: api.runtime,
      storage: {
        local: {
          get: (key) => {
            if (key === EVAL_BAR_KEY) return new Promise((r) => { resolveTouchedGet = r; });
            return Promise.resolve(key === COACHING_MODE_KEY ? { [COACHING_MODE_KEY]: 'full' } : {});
          },
          set: async () => {},
        },
        onChanged: { addListener: (fn) => touchedListeners.push(fn) },
      },
    };
    const domRace = createDom();
    const clockRace = createClock();
    globalThis.MutationObserver = domRace.MutationObserver;
    domRace.makeLivePage({ moveListEmpty: true });
    domRace.body.appendChild(el(domRace, 'button', 'abort-button', 'Abort'));
    const wRace = content.start(domRace.doc, {
      setTimer: clockRace.setTimer, clearTimer: clockRace.clearTimer, now: clockRace.now,
      loc: { pathname: '/game/live/7703' }, chromeApi: touchedApi, storage: touchedApi.storage.local,
    });
    await settle(clockRace, 500);
    for (const fn of touchedListeners) fn({ [EVAL_BAR_KEY]: { newValue: false } }, 'local');
    await tick();
    resolveTouchedGet({ [EVAL_BAR_KEY]: true });
    await settle(clockRace, 200);
    const raceBar = findEvalBar(domRace.doc);
    assert.equal(raceBar ? raceBar.style.display : 'none', 'none', 'evalBarTouched preserves live off toggle over stale initial get');
    wRace.stop();

    for (const mode of ['disabled', 'post_game']) {
      content.__resetEngine();
      store[COACHING_MODE_KEY] = mode;
      store[EVAL_BAR_KEY] = true;
      const domMode = createDom();
      const clockMode = createClock();
      globalThis.MutationObserver = domMode.MutationObserver;
      domMode.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
      domMode.movePiece('e2', 'e4');
      domMode.movePiece('e7', 'e5');
      domMode.body.appendChild(el(domMode, 'button', 'abort-button', 'Abort'));
      const wMode = content.start(domMode.doc, {
        setTimer: clockMode.setTimer, clearTimer: clockMode.clearTimer, now: clockMode.now,
        loc: { pathname: `/game/live/7704_${mode}` }, chromeApi: api, storage,
      });
      await settle(clockMode, 600);
      assert.equal(findEvalBar(domMode.doc), null, `startup ${mode} never renders eval bar`);
      wMode.stop();
    }
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});
