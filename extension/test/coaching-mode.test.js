// Comprehensive tests for M6.2 Top-level Coaching Mode selector (issue #61).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COACHING_MODE_KEY,
  DEFAULT_COACHING_MODE,
  COACHING_MODES,
  normalizeCoachingMode,
  coachingModeList,
  loadCoachingMode,
  saveCoachingMode,
  FEEDBACK_MODE_KEY,
  loadFeedbackMode,
  saveFeedbackMode,
  START_FEN,
} from '../src/feedback.js';
import {
  COACHING_MODE_KEY as UI_KEY,
  DEFAULT_COACHING_MODE as UI_DEF,
  COACHING_MODES as UI_MODES,
  normalizeCoachingMode as uiNorm,
  coachingModeList as uiList,
  loadCoachingMode as uiLoad,
  saveCoachingMode as uiSave,
} from '../src/settings-ui.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { createPanel, findPanel, BAR_HEIGHT, COACHING_ROW_HEIGHT, RECAP_BASE_HEIGHT, RECAP_ROW_HEIGHT } from '../src/panel.js';
import { findOverlay } from '../src/overlay.js';
import { findBanner, LIVE_WARNING_KEY } from '../src/fairplay.js';
import { applyMove, positionKey, sanOf } from '../src/san.js';
import { createDom, createClock, tick } from './fakedom.js';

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

// ---- 1. Registry, prototype-safe normalization, legacy migration, and settings-ui re-exports ----
test('coachingMode persistence, prototype-safe normalizer, EN/KO list, legacy feedbackMode migration, and settings-ui re-exports', async () => {
  assert.equal(COACHING_MODE_KEY, 'chessmate.coachingMode');
  assert.equal(DEFAULT_COACHING_MODE, 'full');
  assert.deepEqual(Object.keys(COACHING_MODES), ['mastermind', 'full', 'point', 'post_game', 'disabled']);
  assert.equal(UI_KEY, COACHING_MODE_KEY);
  assert.equal(UI_DEF, DEFAULT_COACHING_MODE);
  assert.equal(UI_MODES, COACHING_MODES);
  assert.equal(uiNorm, normalizeCoachingMode);
  assert.equal(uiList, coachingModeList);
  assert.equal(uiLoad, loadCoachingMode);
  assert.equal(uiSave, saveCoachingMode);

  // Prototype-safe normalization
  for (const bad of [
    undefined, null, '', 0, 1, true, false, {}, [], 'FULL', 'unknown',
    '__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty',
  ]) {
    assert.equal(normalizeCoachingMode(bad), 'full', `invalid ${String(bad)} -> full`);
  }
  for (const valid of ['mastermind', 'full', 'point', 'post_game', 'disabled']) {
    assert.equal(normalizeCoachingMode(valid), valid);
  }

  // Localized mode lists (EN & KO)
  const enList = coachingModeList('en');
  assert.deepEqual(enList.map((m) => [m.id, m.label]), [
    ['mastermind', 'Mastermind'],
    ['full', 'Full overlay'],
    ['point', 'Point coaching'],
    ['post_game', 'Post-game feedback'],
    ['disabled', 'Disabled'],
  ]);
  for (const m of enList) assert.ok(m.title && m.title.length > 10);

  const koList = coachingModeList('ko');
  assert.deepEqual(koList.map((m) => [m.id, m.label]), [
    ['mastermind', '마스터마인드'],
    ['full', '전체 오버레이'],
    ['point', '포인트 코칭'],
    ['post_game', '경기 후 피드백'],
    ['disabled', '끄기'],
  ]);
  for (const m of koList) assert.ok(m.title && m.title.length > 5);

  // Single-key storage mock (matching test suites that reject array keys)
  const store = {};
  const storage = {
    get: async (k) => {
      assert.equal(typeof k, 'string', 'loadCoachingMode only calls single-key storage.get');
      return k in store ? { [k]: store[k] } : {};
    },
    set: async (o) => Object.assign(store, o),
  };

  // Empty storage defaults to 'full'
  assert.equal(await loadCoachingMode(storage), 'full');

  // Legacy migration: coachingMode unset, feedbackMode: true -> 'post_game'
  store[FEEDBACK_MODE_KEY] = true;
  assert.equal(await loadCoachingMode(storage), 'post_game');

  // Legacy feedbackMode: false -> 'full'
  store[FEEDBACK_MODE_KEY] = false;
  assert.equal(await loadCoachingMode(storage), 'full');

  // Explicit coachingMode overrides legacy feedbackMode
  store[COACHING_MODE_KEY] = 'disabled';
  store[FEEDBACK_MODE_KEY] = true;
  assert.equal(await loadCoachingMode(storage), 'disabled');

  store[COACHING_MODE_KEY] = 'point';
  store[FEEDBACK_MODE_KEY] = false;
  assert.equal(await loadCoachingMode(storage), 'point');

  // Corrupt stored coachingMode falls back cleanly to 'full'
  store[COACHING_MODE_KEY] = '__proto__';
  assert.equal(await loadCoachingMode(storage), 'full');

  // saveCoachingMode syncs BOTH coachingMode and legacy feedbackMode
  assert.equal(await saveCoachingMode('post_game', storage), 'post_game');
  assert.equal(store[COACHING_MODE_KEY], 'post_game');
  assert.equal(store[FEEDBACK_MODE_KEY], true);
  assert.equal(await loadFeedbackMode(storage), true);

  assert.equal(await saveCoachingMode('disabled', storage), 'disabled');
  assert.equal(store[COACHING_MODE_KEY], 'disabled');
  assert.equal(store[FEEDBACK_MODE_KEY], false);
  assert.equal(await loadFeedbackMode(storage), false);

  assert.equal(await saveCoachingMode('point', storage), 'point');
  assert.equal(store[COACHING_MODE_KEY], 'point');
  assert.equal(store[FEEDBACK_MODE_KEY], false);

  // saveFeedbackMode backwards compatibility updates coachingMode cleanly
  assert.equal(await saveFeedbackMode(true, storage), true);
  assert.equal(store[COACHING_MODE_KEY], 'post_game');
  assert.equal(store[FEEDBACK_MODE_KEY], true);
  assert.equal(await saveFeedbackMode(false, storage), false);
  assert.equal(store[COACHING_MODE_KEY], 'full');
  assert.equal(store[FEEDBACK_MODE_KEY], false);

  // Failing / null storage never throws
  const failing = { get: async () => { throw new Error('err'); }, set: async () => { throw new Error('quota'); } };
  assert.equal(await loadCoachingMode(failing), 'full');
  assert.equal(await saveCoachingMode('disabled', failing), 'disabled');
  assert.equal(await loadCoachingMode(null), 'full');
  assert.equal(await saveCoachingMode('point', null), 'point');
});

// ---- 2. options.html & options.js 5-mode select + EN/KO + live storage.onChanged ----
test('options.html & options.js #coachingMode select persists all 5 modes, migrates legacy, localizes EN/KO, and resists feedbackMode clobber', async () => {
  const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
  assert.match(html, /<select id="coachingMode">/);
  assert.match(html, /value="mastermind".*Mastermind/);
  assert.match(html, /value="full".*Full overlay/);
  assert.match(html, /value="point".*Point coaching/);
  assert.match(html, /value="post_game".*Post-game feedback/);
  assert.match(html, /value="disabled".*Disabled/);
  assert.doesNotMatch(html, /id="feedbackMode"/);

  const elems = new Map();
  const makeOpt = (value, textContent) => ({ value, textContent });
  for (const id of [
    'optionsHeading', 'fairplayTitle', 'fairplayText', 'learning', 'langLabel', 'lang',
    'introText', 'useAi', 'useAiText', 'providerLabel', 'provider', 'endpointLabel', 'endpoint',
    'modelLabel', 'model', 'apiKeyLabel', 'apiKey', 'blunderAlerts', 'blunderAlertsText',
    'threatAlerts', 'threatAlertsText', 'threatPlanner', 'threatPlannerText',
    'coachingModeLabel', 'coachingMode', 'coachingModeDesc', 'liveWarning', 'liveWarningText', 'save', 'status',
    'err-provider', 'err-endpoint', 'err-model', 'err-apiKey',
  ]) {
    const listeners = {};
    const node = {
      id, value: '', checked: false, textContent: '', placeholder: '', className: '', listeners,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    };
    if (id === 'coachingMode') {
      node.options = [
        makeOpt('mastermind', 'Mastermind'),
        makeOpt('full', 'Full overlay'),
        makeOpt('point', 'Point coaching'),
        makeOpt('post_game', 'Post-game feedback'),
        makeOpt('disabled', 'Disabled'),
      ];
    }
    if (id === 'lang') {
      node.options = [makeOpt('en', 'English (EN)'), makeOpt('ko', '한국어 (Korean)')];
    }
    if (id === 'provider') {
      node.options = [makeOpt('openai', 'OpenAI'), makeOpt('anthropic', 'Anthropic'), makeOpt('gemini', 'Gemini')];
    }
    elems.set(id, node);
  }

  // Legacy feedbackMode: true migrates into #coachingMode = 'post_game' on load
  const mem = { [FEEDBACK_MODE_KEY]: true };
  const onChangedListeners = [];
  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  globalThis.document = { getElementById: (id) => elems.get(id) };
  globalThis.chrome = {
    storage: {
      local: { get: async (k) => (k in mem ? { [k]: mem[k] } : {}), set: async (o) => Object.assign(mem, o) },
      onChanged: { addListener: (fn) => onChangedListeners.push(fn) },
    },
    permissions: { request: async () => true },
  };

  try {
    await import(`../src/options.js?coaching=${Date.now()}`);
    await tick();
    assert.equal(elems.get('coachingMode').value, 'post_game', 'legacy feedbackMode: true selects post_game');

    // Change through each mode in EN
    for (const [val, statusRe] of [
      ['mastermind', /Coaching mode: Mastermind\./],
      ['point', /Coaching mode: Point coaching\./],
      ['disabled', /Coaching mode: Disabled\./],
      ['full', /Coaching mode: Full overlay\./],
    ]) {
      elems.get('coachingMode').value = val;
      for (const fn of elems.get('coachingMode').listeners.change) await fn();
      await tick();
      assert.equal(mem[COACHING_MODE_KEY], val);
      assert.equal(mem[FEEDBACK_MODE_KEY], val === 'post_game');
      assert.match(elems.get('status').textContent, statusRe);
    }

    // Switch to Korean and verify option text + status messages
    elems.get('lang').value = 'ko';
    for (const fn of elems.get('lang').listeners.change) await fn();
    await tick();
    assert.equal(elems.get('coachingModeLabel').textContent, '코칭 모드');
    assert.deepEqual(elems.get('coachingMode').options.map((o) => o.textContent), ['마스터마인드', '전체 오버레이', '포인트 코칭', '경기 후 피드백', '끄기']);
    elems.get('coachingMode').value = 'disabled';
    for (const fn of elems.get('coachingMode').listeners.change) await fn();
    await tick();
    assert.equal(elems.get('status').textContent, '코칭 모드: 끄기.');

    // Simultaneous storage.onChanged with COACHING_MODE_KEY:'disabled' and FEEDBACK_MODE_KEY:false MUST NOT clobber to 'full'
    elems.get('coachingMode').value = 'full';
    for (const fn of onChangedListeners) {
      fn({ [COACHING_MODE_KEY]: { newValue: 'disabled' }, [FEEDBACK_MODE_KEY]: { newValue: false } }, 'local');
    }
    await tick();
    assert.equal(elems.get('coachingMode').value, 'disabled');

    // Legacy-only storage.onChanged still syncs
    for (const fn of onChangedListeners) fn({ [FEEDBACK_MODE_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.equal(elems.get('coachingMode').value, 'post_game');
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

// ---- 3. panel.js 4-mode visibility, placement height, EN/KO live switch, MO idempotency ----
test('panel: top-level Coaching Mode selector visibility per mode, disabled hides all chrome, place() heights, EN/KO & MO idempotency', () => {
  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 20, bottom: 260, width: 440, height: 240 });
  dom.body.appendChild(board);

  let mode = 'full';
  const picked = [];
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: coachingModeList('en'),
    getCoachingModes: (l) => coachingModeList(l),
    getCoachingMode: () => mode,
    onCoachingModeChange: (m) => { mode = m; picked.push(m); panel.setCoachingMode(m); },
    modes: [{ id: 'orthodox', label: 'Orthodox' }, { id: 'gimmicky', label: 'Gimmicky' }],
    getMode: () => 'orthodox',
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    getOpening: () => 'any',
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'principle', label: 'Idea' }, { id: 'full', label: 'Arrow' }],
    getHintLevel: () => 'full',
  });

  panel.setBarVisible(true, 'Ready');
  const root = findPanel(dom.doc);
  const head = root.children[0];
  const coachingRow = root.children[1];
  const coachingSelect = root.querySelector('[data-chessmate-coaching]');
  const moveEl = root.querySelector('[data-chessmate-move]');
  const bodyEl = root.querySelector('[data-chessmate-body]');
  const modeRow = root.querySelector('[data-chessmate-mode-row]');
  const openingRow = root.querySelector('[data-chessmate-opening-row]');
  const hintRow = root.querySelector('[data-chessmate-hint-row]');
  const foldBtn = root.querySelector('[data-chessmate-controls-toggle]');
  const statusEl = root.querySelector('[data-chessmate-status]');

  assert.equal(coachingRow.getAttribute('data-chessmate-coaching-row'), '', 'selector placed directly under header (index 1)');
  assert.equal(coachingRow.style.display, 'flex');
  assert.deepEqual(coachingSelect.children.map((o) => o.value), ['mastermind', 'full', 'point', 'post_game', 'disabled']);
  assert.equal(modeRow.style.display, 'flex');
  assert.equal(openingRow.style.display, 'flex');
  assert.equal(hintRow.style.display, 'flex');

  // Populate every callout/suggestion/recap/warning/banner in full mode
  panel.setWarning('Live game vs a person');
  panel.setBanner({ kind: 'opp', text: 'Opponent blundered! Take the gain: Qh4' });
  panel.setThreats([{ kind: 'fork', from: 'e5', to: 'f7', text: 'Fork on f7' }]);
  panel.setPlannedThreats([{ kind: 'pin', from: 'b5', to: 'e8', text: 'Pins knight' }]);
  panel.setMateSequence({ mateIn: 2, lineText: '1. Qxf7+ Kd8 2. Qf8#', steps: [] });
  panel.result('d1h5', { san: 'Qh5', text: 'Threatens f7.', source: 'engine' });
  panel.setRecap({ accuracy: 82, estimatedRating: 1500, moveCount: 8, blunders: 1, mistakes: 0, moments: [] });

  assert.equal(moveEl.style.display, 'flex');
  assert.equal(bodyEl.style.display, 'block');
  const warnEl = root.querySelector('[data-chessmate-warning]');
  const bannerEl = root.querySelector('[data-chessmate-banner]');
  const threatEl = root.querySelector('[data-chessmate-threat]');
  const plannedEl = root.querySelector('[data-chessmate-planned]');
  const mateEl = root.querySelector('[data-chessmate-mate]');
  const recapEl = root.querySelector('[data-chessmate-recap]');
  assert.equal(warnEl.style.display, 'block');
  assert.equal(bannerEl.style.display, 'block');
  assert.equal(threatEl.style.display, 'flex');
  assert.equal(plannedEl.style.display, 'flex');
  assert.equal(mateEl.style.display, 'flex');
  assert.equal(recapEl.style.display, 'flex');
  const topFullWithEverything = parseFloat(root.style.top);

  // Switch via UI <select> to 'disabled' -> strictly header + selector + 'Disabled' status; hides EVERYTHING else
  coachingSelect.value = 'disabled';
  coachingSelect.dispatchEvent({ type: 'change', stopPropagation() {} });
  assert.deepEqual(picked, ['disabled']);
  assert.equal(panel.getCoachingMode(), 'disabled');
  assert.equal(root.getAttribute('data-chessmate-coaching-mode'), 'disabled');
  assert.equal(head.style.display, 'flex');
  assert.equal(coachingRow.style.display, 'flex');
  assert.equal(statusEl.style.display, 'inline');
  assert.equal(statusEl.textContent, 'Disabled');
  assert.equal(moveEl.style.display, 'none');
  assert.equal(bodyEl.style.display, 'none');
  assert.equal(modeRow.style.display, 'none');
  assert.equal(openingRow.style.display, 'none');
  assert.equal(hintRow.style.display, 'none');
  assert.equal(foldBtn.style.display, 'none');
  assert.equal(warnEl.style.display, 'none');
  assert.equal(bannerEl.style.display, 'none');
  assert.equal(threatEl.style.display, 'none');
  assert.equal(plannedEl.style.display, 'none');
  assert.equal(mateEl.style.display, 'none');
  assert.equal(recapEl.style.display, 'none');
  const topDisabled = parseFloat(root.style.top);
  assert.ok(topDisabled > topFullWithEverything + 120, 'disabled panel shrinks drastically in place() height');
  assert.ok(topDisabled + 42 + COACHING_ROW_HEIGHT <= 680 - 8 + 1);

  // Switch via UI <select> to 'point' -> hides pre-move controls/threats/WHY/move while keeping banner/warning/recap & Point coaching status
  coachingSelect.value = 'point';
  coachingSelect.dispatchEvent({ type: 'change', stopPropagation() {} });
  assert.equal(panel.getCoachingMode(), 'point');
  assert.equal(statusEl.textContent, 'Point coaching');
  assert.equal(coachingRow.style.display, 'flex');
  assert.equal(moveEl.style.display, 'none');
  assert.equal(bodyEl.style.display, 'none');
  assert.equal(modeRow.style.display, 'none');
  assert.equal(openingRow.style.display, 'none');
  assert.equal(hintRow.style.display, 'none');
  assert.equal(foldBtn.style.display, 'none');
  assert.equal(threatEl.style.display, 'none');
  assert.equal(plannedEl.style.display, 'none');
  assert.equal(mateEl.style.display, 'none');
  assert.equal(warnEl.style.display, 'block');
  assert.equal(bannerEl.style.display, 'block');
  assert.equal(recapEl.style.display, 'flex');

  // Calling setWarning / setBanner / result while in 'disabled' keeps them strictly hidden
  panel.setCoachingMode('disabled');
  panel.setWarning('Should stay hidden');
  panel.setBanner({ kind: 'user', text: 'Should stay hidden' });
  panel.result('e2e4', { san: 'e4', text: 'Hidden', source: 'engine' });
  assert.equal(warnEl.style.display, 'none');
  assert.equal(bannerEl.style.display, 'none');
  assert.equal(moveEl.style.display, 'none');
  assert.equal(bodyEl.style.display, 'none');
  assert.equal(statusEl.textContent, 'Disabled');

  // Live EN -> KO -> EN localization in disabled, point, and full modes
  panel.setLang('ko');
  assert.equal(root.querySelector('[data-chessmate-coaching-label]').textContent, '코칭 모드');
  assert.deepEqual(coachingSelect.children.map((o) => o.textContent), ['마스터마인드', '전체 오버레이', '포인트 코칭', '경기 후 피드백', '끄기']);
  assert.equal(statusEl.textContent, '꺼짐');

  panel.setCoachingMode('point');
  assert.equal(statusEl.textContent, '포인트 코칭');

  panel.setCoachingMode('post_game');
  assert.equal(statusEl.textContent, '경기 후 피드백 · 준비됨');
  panel.setLang('en');
  panel.setBarVisible(true, 'Post-game · Ready');
  assert.equal(statusEl.textContent, 'Post-game · Ready');
  panel.setLang('ko');
  assert.equal(statusEl.textContent, '경기 후 피드백 · 준비됨');

  // MO idempotency: repeated setCoachingMode & setLang queue 0 DOM mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 40; i++) {
    panel.setCoachingMode('post_game');
    panel.setLang('ko');
  }
  assert.equal(spy.queue.length, 0, 'repeated setCoachingMode & setLang queue 0 DOM mutations');
});

// ---- 4. content.js End-to-End: disabled strict zero-work, point M6.3 shell, mid-game/post-game cancellation, startup anti-flash & race guards ----
test('content.js E2E: disabled strictly zero engine/overlay/LLM/recap (startup & mid-game/post-game), point suppresses pre-move while keeping blunders, touched guard & cross-tab sync', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const blunderLine = playLine(['e2e4', 'e7e5', 'g1f3', 'd8h4']);
  const k = (f) => positionKey(f);
  const workerEvals = {
    [k(blunderLine.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv e2e4 e7e5', 'bestmove e2e4'],
    [k(blunderLine.fens[1])]: ['info depth 10 multipv 1 score cp -20 pv e7e5 g1f3', 'bestmove e7e5'],
    [k(blunderLine.fens[2])]: ['info depth 10 multipv 1 score cp 25 pv g1f3 b8c6', 'bestmove g1f3'],
    [k(blunderLine.fens[3])]: ['info depth 10 multipv 1 score cp -25 pv b8c6 f1c4', 'bestmove b8c6'],
    [k(blunderLine.fens[4])]: ['info depth 10 multipv 1 score cp 460 pv f3h4', 'info depth 10 multipv 2 score cp 300 pv f1e2', 'bestmove f3h4'],
  };

  let workersCreated = 0;
  let goCalls = 0;
  let stops = 0;
  let llmExplainCalls = 0;
  let llmPostGameCalls = 0;
  let holdGo = false;
  let heldGoResolve = null;
  let holdExplain = false;
  let heldExplainResolve = null;
  let holdPostGameLlm = false;
  let heldPostGameLlmResolve = null;

  const store = {};
  const storageListeners = [];
  const storage = {
    get: async (key) => {
      assert.equal(typeof key, 'string', 'content.js storage reads are single-key strings');
      return key in store ? { [key]: store[key] } : {};
    },
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (msg) => {
        if (msg?.type === 'chessmate:explain') {
          llmExplainCalls++;
          if (holdExplain) return new Promise((resolve) => { heldExplainResolve = resolve; });
          return { text: 'Controls central squares and attacks.', source: 'llm' };
        }
        if (msg?.type === 'chessmate:explainPostGame' || msg?.type === 'chessmate.explainPostGame') {
          llmPostGameCalls++;
          if (holdPostGameLlm) return new Promise((resolve) => { heldPostGameLlmResolve = resolve; });
          return { text: 'Verify piece safety on tactical turns.', source: 'llm' };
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
          const lines = workerEvals[k(this.fen)] || ['info depth 10 multipv 1 score cp 20 pv e2e4 e7e5', 'bestmove e2e4'];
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
    // ---- A. 'disabled' mode: STRICT ZERO workers/go/overlays/hints/threats/blunders/LLM/warnings/banner/recap ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmExplainCalls = 0; llmPostGameCalls = 0;
    Object.keys(store).forEach((x) => delete store[x]);
    store[COACHING_MODE_KEY] = 'disabled';
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };
    store[LIVE_WARNING_KEY] = true;

    const domDis = createDom();
    const clockDis = createClock();
    globalThis.MutationObserver = domDis.MutationObserver;
    const pageDis = domDis.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    domDis.movePiece('e2', 'e4'); domDis.movePiece('e7', 'e5');
    domDis.movePiece('f1', 'c4'); domDis.movePiece('b8', 'c6');
    domDis.body.appendChild(el(domDis, 'button', 'abort-button', 'Abort'));

    const wDis = content.start(domDis.doc, {
      setTimer: clockDis.setTimer, clearTimer: clockDis.clearTimer, now: clockDis.now,
      loc: { pathname: '/game/live/6101' }, chromeApi: api, storage,
    });
    await settle(clockDis, 1000);

    assert.equal(workersCreated, 0, 'disabled: 0 Stockfish workers');
    assert.equal(goCalls, 0, 'disabled: 0 Stockfish go calls');
    assert.equal(llmExplainCalls, 0, 'disabled: 0 live LLM calls');
    assert.equal(llmPostGameCalls, 0, 'disabled: 0 post-game LLM calls');
    assert.equal(findOverlay(pageDis.board), null, 'disabled: 0 board overlays');
    assert.equal(findBanner(domDis.doc), null, 'disabled: 0 fair-play banner');

    const pDis = findPanel(domDis.doc);
    assert.ok(pDis, 'panel bar remains visible so user can re-enable');
    assert.equal(pDis.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');
    assert.equal(pDis.querySelector('[data-chessmate-coaching]')?.value, 'disabled');
    assert.equal(pDis.querySelector('[data-chessmate-coaching-row]')?.style.display, 'flex');
    assert.equal(pDis.querySelector('[data-chessmate-mode-row]')?.style.display, 'none');
    assert.equal(pDis.querySelector('[data-chessmate-opening-row]')?.style.display, 'none');
    assert.equal(pDis.querySelector('[data-chessmate-hint-row]')?.style.display, 'none');
    assert.equal(pDis.querySelector('[data-chessmate-move]')?.style.display, 'none');
    assert.equal(pDis.querySelector('[data-chessmate-body]')?.style.display, 'none');
    assert.equal(pDis.querySelector('[data-chessmate-warning]')?.style.display, 'none');
    assert.equal(pDis.querySelector('[data-chessmate-banner]')?.style.display || 'none', 'none');

    // End game in disabled mode -> still 0 engine / 0 LLM / 0 recap
    domDis.body.appendChild(el(domDis, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clockDis, 600);
    assert.equal(workersCreated, 0, 'disabled game-over: still 0 Stockfish workers');
    assert.equal(goCalls, 0, 'disabled game-over: still 0 goCalls');
    assert.equal(llmPostGameCalls, 0, 'disabled game-over: 0 post-game LLM calls');
    assert.equal(pDis.querySelector('[data-chessmate-recap]'), null, 'disabled game-over: 0 recap');

    // Re-enable to 'full' on a live position (remove game-over modal) -> live analysis starts immediately!
    domDis.doc.querySelector('.game-over-modal-component').remove();
    await settle(clockDis, 250);
    assert.equal(workersCreated, 0, 'still 0 until re-enabled');
    const selDis = pDis.querySelector('[data-chessmate-coaching]');
    selDis.value = 'full';
    selDis.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockDis, 600);
    assert.equal(store[COACHING_MODE_KEY], 'full');
    assert.ok(workersCreated >= 1 && goCalls >= 1, 're-enabling full starts Stockfish');
    assert.ok(findOverlay(pageDis.board)?.querySelector('[data-chessmate-arrow]'), 're-enabling full draws arrow');
    assert.equal(pDis.querySelector('[data-chessmate-warning]')?.style.display, 'block', 're-enabling full restores opted-in warning');
    wDis.stop();

    // ---- B. Mid-game switch 'full' -> 'disabled' aborts in-flight LLM & stops engine & strips all UI ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmExplainCalls = 0; holdExplain = true; heldExplainResolve = null;
    storageListeners.length = 0;
    store[COACHING_MODE_KEY] = 'full';
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };
    store[LIVE_WARNING_KEY] = true;

    const domMid = createDom();
    const clockMid = createClock();
    globalThis.MutationObserver = domMid.MutationObserver;
    const pageMid = domMid.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    domMid.movePiece('e2', 'e4'); domMid.movePiece('e7', 'e5');
    domMid.movePiece('f1', 'c4'); domMid.movePiece('b8', 'c6');
    domMid.body.appendChild(el(domMid, 'button', 'abort-button', 'Abort'));

    const wMid = content.start(domMid.doc, {
      setTimer: clockMid.setTimer, clearTimer: clockMid.clearTimer, now: clockMid.now,
      loc: { pathname: '/game/live/6102' }, chromeApi: api, storage,
    });
    await settle(clockMid, 700);
    assert.ok(goCalls >= 1 && llmExplainCalls === 1 && heldExplainResolve, 'full mode running with pending LLM');
    assert.ok(findOverlay(pageMid.board)?.querySelector('[data-chessmate-arrow]'));

    // Switch panel selector to 'disabled' mid-game
    const selMid = domMid.doc.querySelector('[data-chessmate-coaching]');
    selMid.value = 'disabled';
    selMid.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockMid, 200);
    assert.ok(stops >= 1, 'switching full -> disabled sends stop to loaded engine');
    assert.equal(findOverlay(pageMid.board), null, 'switching full -> disabled immediately clears all board overlays');
    assert.equal(findBanner(domMid.doc), null, 'switching full -> disabled removes M4 banner');
    assert.equal(domMid.doc.querySelector('[data-chessmate-warning]')?.style.display, 'none');
    assert.equal(domMid.doc.querySelector('[data-chessmate-move]')?.style.display, 'none');
    assert.equal(domMid.doc.querySelector('[data-chessmate-body]')?.style.display, 'none');
    assert.equal(domMid.doc.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');

    // Late pending LLM reply arriving AFTER switch to 'disabled' must NOT reveal move/body
    heldExplainResolve({ text: 'Stale AI text that must never show.', source: 'llm' });
    heldExplainResolve = null; holdExplain = false;
    await settle(clockMid, 200);
    assert.equal(domMid.doc.querySelector('[data-chessmate-body]')?.style.display, 'none');
    assert.equal(findOverlay(pageMid.board), null);
    wMid.stop();

    // ---- C. Mid-post-game switch 'post_game' -> 'disabled' (mid-Stockfish AND mid-LLM) ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmPostGameCalls = 0;
    holdGo = true; heldGoResolve = null; holdPostGameLlm = false;
    store[COACHING_MODE_KEY] = 'post_game';
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };

    const domPg1 = createDom();
    const clockPg1 = createClock();
    globalThis.MutationObserver = domPg1.MutationObserver;
    domPg1.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Qh5', 'Nc6'] });
    domPg1.movePiece('e2', 'e4'); domPg1.movePiece('e7', 'e5'); domPg1.movePiece('d1', 'h5'); domPg1.movePiece('b8', 'c6');
    domPg1.body.appendChild(el(domPg1, 'button', 'abort-button', 'Abort'));
    const wPg1 = content.start(domPg1.doc, {
      setTimer: clockPg1.setTimer, clearTimer: clockPg1.clearTimer, now: clockPg1.now,
      loc: { pathname: '/game/live/6103' }, chromeApi: api, storage,
    });
    await settle(clockPg1, 300);
    const goBeforeGameOverPg1 = goCalls;
    domPg1.body.appendChild(el(domPg1, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clockPg1, 200);
    assert.equal(goCalls, goBeforeGameOverPg1 + 1);

    const selPg1 = domPg1.doc.querySelector('[data-chessmate-coaching]');
    selPg1.value = 'disabled';
    selPg1.dispatchEvent({ type: 'change', stopPropagation() {} });
    holdGo = false;
    for (let i = 0; i < 6 && heldGoResolve; i++) { const r = heldGoResolve; heldGoResolve = null; r(); await settle(clockPg1, 40); }
    await settle(clockPg1, 300);
    assert.ok(stops >= 1, 'post_game -> disabled mid-Stockfish stops worker');
    assert.equal(goCalls, goBeforeGameOverPg1 + 1, 'post_game -> disabled aborts queued FENs');
    assert.equal(llmPostGameCalls, 0, 'post_game -> disabled skips post-game LLM');
    assert.equal(domPg1.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none');
    assert.equal(domPg1.doc.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');
    wPg1.stop();

    // Also mid-LLM via storage.onChanged: post_game -> disabled clears card and ignores late LLM response
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; stops = 0; llmPostGameCalls = 0;
    holdGo = false; holdPostGameLlm = true; heldPostGameLlmResolve = null;
    storageListeners.length = 0;
    store[COACHING_MODE_KEY] = 'post_game';

    const domPg2 = createDom();
    const clockPg2 = createClock();
    globalThis.MutationObserver = domPg2.MutationObserver;
    domPg2.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Qh5', 'Nc6'] });
    domPg2.movePiece('e2', 'e4'); domPg2.movePiece('e7', 'e5'); domPg2.movePiece('d1', 'h5'); domPg2.movePiece('b8', 'c6');
    domPg2.body.appendChild(el(domPg2, 'button', 'abort-button', 'Abort'));
    const wPg2 = content.start(domPg2.doc, {
      setTimer: clockPg2.setTimer, clearTimer: clockPg2.clearTimer, now: clockPg2.now,
      loc: { pathname: '/game/live/6104' }, chromeApi: api, storage,
    });
    await settle(clockPg2, 300);
    domPg2.body.appendChild(el(domPg2, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clockPg2, 400);
    assert.equal(llmPostGameCalls, 1);

    for (const fn of storageListeners) {
      fn({ [COACHING_MODE_KEY]: { newValue: 'disabled' }, [FEEDBACK_MODE_KEY]: { newValue: false } }, 'local');
    }
    await settle(clockPg2, 100);
    assert.equal(domPg2.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none');
    assert.equal(domPg2.doc.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');

    heldPostGameLlmResolve({ text: 'Late post-game AI.', source: 'llm' });
    heldPostGameLlmResolve = null; holdPostGameLlm = false;
    await settle(clockPg2, 200);
    assert.equal(domPg2.doc.querySelector('[data-chessmate-recap]')?.style.display, 'none');
    assert.equal(domPg2.doc.querySelector('[data-chessmate-recap-takeaway]')?.textContent, '');
    wPg2.stop();

    // ---- D. 'point' mode M6.3 shell: suppresses pre-move suggestions/arrows/hints/threats UI (while precomputing cleanly), keeps blunderTracker & recap ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; llmExplainCalls = 0; llmPostGameCalls = 0;
    store[COACHING_MODE_KEY] = 'point';
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };
    store[LIVE_WARNING_KEY] = false;

    const domPt = createDom();
    const clockPt = createClock();
    globalThis.MutationObserver = domPt.MutationObserver;
    const pagePt = domPt.makeLivePage({ moveListEmpty: true });
    domPt.body.appendChild(el(domPt, 'button', 'abort-button', 'Abort'));

    const wPt = content.start(domPt.doc, {
      setTimer: clockPt.setTimer, clearTimer: clockPt.clearTimer, now: clockPt.now,
      loc: { pathname: '/game/live/6105' }, chromeApi: api, storage,
    });
    await settle(clockPt, 500);
    const pPt = findPanel(domPt.doc);
    assert.equal(pPt.querySelector('[data-chessmate-status]')?.textContent, 'Point coaching');
    assert.equal(pPt.querySelector('[data-chessmate-mode-row]')?.style.display, 'none');
    assert.equal(pPt.querySelector('[data-chessmate-opening-row]')?.style.display, 'none');
    assert.equal(pPt.querySelector('[data-chessmate-hint-row]')?.style.display, 'none');
    assert.equal(findOverlay(pagePt.board), null, 'point mode: no initial pre-move arrow or threats');

    // Play 1. e4 e5 2. Nf3 Qh4?? -> blunderTracker judges moves; opponent blunder shows banner & mark WITHOUT revealing counter-move ': Qxh4'
    domPt.movePiece('e2', 'e4'); pagePt.addMove('e4'); await settle(clockPt, 350);
    domPt.movePiece('e7', 'e5'); pagePt.addMove('e5'); await settle(clockPt, 350);
    domPt.movePiece('g1', 'f3'); pagePt.addMove('Nf3'); await settle(clockPt, 350);
    domPt.movePiece('d8', 'h4'); pagePt.addMove('Qh4'); await settle(clockPt, 500);

    assert.equal(pPt.querySelector('[data-chessmate-move]')?.style.display, 'none', 'point mode suppresses move suggestion heading');
    assert.equal(pPt.querySelector('[data-chessmate-body]')?.style.display, 'none', 'point mode suppresses WHY body');
    assert.equal(findOverlay(pagePt.board)?.querySelector('[data-chessmate-arrow]'), null, 'point mode draws 0 pre-move suggestion arrows');
    assert.equal(findOverlay(pagePt.board)?.querySelector('[data-chessmate-threats]'), null, 'point mode draws 0 pre-move threat arrows');
    assert.equal(findOverlay(pagePt.board)?.querySelector('[data-chessmate-planned-threats]'), null, 'point mode draws 0 planned threat arrows');
    assert.ok(findOverlay(pagePt.board)?.querySelector('[data-chessmate-marks]'), 'point mode keeps blunderTracker board mark active');
    const ptBanner = pPt.querySelector('[data-chessmate-banner]');
    assert.equal(ptBanner?.style.display, 'block', 'point mode shows blunder banner');
    assert.doesNotMatch(ptBanner.textContent, /Nxh4/, 'point mode withholds counter-move SAN from opp blunder banner');

    // Switching 'point' -> 'full' mid-game hits 0ms precomputed cache, starts pre-move arrow immediately with 0 extra Stockfish calls, reveals ': Nxh4', and switching back 'full' -> 'point' clears arrow cleanly!
    const goBeforeSwitchPt = goCalls;
    const selPt = pPt.querySelector('[data-chessmate-coaching]');
    selPt.value = 'full';
    selPt.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockPt, 100);
    assert.equal(goCalls, goBeforeSwitchPt, 'point -> full renders immediately from cache with 0 extra Stockfish calls');
    assert.ok(findOverlay(pagePt.board)?.querySelector('[data-chessmate-arrow]'), 'point -> full immediately renders suggestion arrow');
    assert.equal(pPt.querySelector('[data-chessmate-mode-row]')?.style.display, 'flex');

    selPt.value = 'point';
    selPt.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockPt, 300);
    assert.equal(findOverlay(pagePt.board)?.querySelector('[data-chessmate-arrow]'), null, 'full -> point immediately clears suggestion arrow');
    assert.equal(pPt.querySelector('[data-chessmate-move]')?.style.display, 'none');
    assert.equal(pPt.querySelector('[data-chessmate-status]')?.textContent, 'Point coaching');

    // Switching 'point' -> 'disabled' immediately clears blunder marks, M4 banner & recorder (0 recap on game over)
    selPt.value = 'disabled';
    selPt.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockPt, 200);
    assert.equal(findOverlay(pagePt.board), null, 'point -> disabled clears blunder marks');
    assert.equal(pPt.querySelector('[data-chessmate-banner]')?.style.display || 'none', 'none');
    domPt.body.appendChild(el(domPt, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clockPt, 300);
    assert.equal(pPt.querySelector('[data-chessmate-recap]')?.style.display || 'none', 'none', 'disabled produces 0 post-game recap');
    wPt.stop();

    // ---- E. Startup anti-flash + coachingModeTouched race guard + legacy migration + #22 lobby gate ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0;
    let resolveDeferredCoaching;
    const dStore = { [SETTINGS_KEY]: { useAi: false }, [LIVE_WARNING_KEY]: true };
    const dStorage = {
      get: (key) => (key === COACHING_MODE_KEY
        ? new Promise((r) => { resolveDeferredCoaching = r; })
        : Promise.resolve(key in dStore ? { [key]: dStore[key] } : {})),
      set: async (o) => Object.assign(dStore, o),
    };
    const dListeners = [];
    const dApi = {
      runtime: api.runtime,
      storage: { local: dStorage, onChanged: { addListener: (fn) => dListeners.push(fn) } },
    };
    globalThis.chrome = dApi;

    const domRace = createDom();
    const clockRace = createClock();
    globalThis.MutationObserver = domRace.MutationObserver;
    const pageRace = domRace.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domRace.movePiece('e2', 'e4'); domRace.movePiece('e7', 'e5');
    domRace.body.appendChild(el(domRace, 'button', 'abort-button', 'Abort'));

    const wRace = content.start(domRace.doc, {
      setTimer: clockRace.setTimer, clearTimer: clockRace.clearTimer, now: clockRace.now,
      loc: { pathname: '/game/live/6106' }, chromeApi: dApi, storage: dStorage,
    });
    await settle(clockRace, 500);

    // While coachingMode storage is pending: 0 Stockfish, 0 overlays, 0 warning, status 'Ready'
    assert.equal(workersCreated, 0, 'anti-flash: 0 Stockfish while coachingMode pending');
    assert.equal(findOverlay(pageRace.board), null, 'anti-flash: 0 overlays while coachingMode pending');
    assert.equal(domRace.doc.querySelector('[data-chessmate-warning]')?.style.display || 'none', 'none');

    // User manually picks 'disabled' BEFORE slow storage finishes resolving with 'full'
    const selRace = domRace.doc.querySelector('[data-chessmate-coaching]');
    selRace.value = 'disabled';
    selRace.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockRace, 150);
    assert.equal(domRace.doc.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');

    // Now stale storage resolves with 'full' -> coachingModeTouched prevents overwriting user's 'disabled' choice!
    resolveDeferredCoaching({ [COACHING_MODE_KEY]: 'full' });
    await settle(clockRace, 400);
    assert.equal(workersCreated, 0, 'coachingModeTouched guard keeps disabled & 0 engine workers');
    assert.equal(selRace.value, 'disabled');
    assert.equal(domRace.doc.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');
    wRace.stop();

    // #22 lobby gate in 'point' & 'disabled': 0 Stockfish workers
    globalThis.chrome = api;
    content.__resetEngine();
    workersCreated = 0; goCalls = 0;
    for (const [m, expectedStatus] of [['disabled', 'Disabled'], ['point', 'Point coaching']]) {
      delete store[COACHING_MODE_KEY];
      delete store[FEEDBACK_MODE_KEY];
      store[COACHING_MODE_KEY] = m;
      const domL = createDom();
      const clockL = createClock();
      globalThis.MutationObserver = domL.MutationObserver;
      domL.makeLivePage({ moveListEmpty: true });
      const lobby = el(domL, 'div', 'new-game-index-component');
      lobby.appendChild(el(domL, 'button', 'cc-button-primary', 'Start Game'));
      domL.body.appendChild(lobby);
      const wL = content.start(domL.doc, {
        setTimer: clockL.setTimer, clearTimer: clockL.clearTimer, now: clockL.now,
        loc: { pathname: '/play/online' }, chromeApi: api, storage,
      });
      await settle(clockL, 400);
      assert.equal(workersCreated, 0, `#22 lobby in ${m} loads 0 workers`);
      assert.equal(domL.doc.querySelector('[data-chessmate-status]')?.textContent, expectedStatus);
      wL.stop();
    }
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 5. Regression: deferred getEngine()/prepareBlobWorkerFactory() fetch race when switching to 'disabled' ----
test('regression: switching full -> disabled or post_game -> disabled while getEngine() fetch is pending spawns 0 Workers and 0 uci calls, and cleanly recovers on re-enable', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let workersCreated = 0;
  let uciCalls = 0;
  let goCalls = 0;
  let holdFetch = true;
  const pendingFetches = [];
  const store = {};
  const storage = {
    get: async (key) => (typeof key === 'string' && key in store ? { [key]: store[key] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: () => {} } },
  };

  globalThis.chrome = api;
  globalThis.fetch = () => {
    const resp = { blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) };
    if (!holdFetch) return Promise.resolve(resp);
    return new Promise((resolve) => pendingFetches.push(() => resolve(resp)));
  };
  globalThis.Worker = class {
    constructor() { workersCreated++; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') { uciCalls++; say('uciok'); }
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('go')) {
        goCalls++;
        say('info depth 10 multipv 1 score cp 25 pv g1f3 e7e5');
        say('bestmove g1f3');
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');

  try {
    // Repro A: 'full' -> 'disabled' while getEngine() JS/WASM fetches are pending
    content.__resetEngine();
    workersCreated = 0; uciCalls = 0; goCalls = 0; holdFetch = true; pendingFetches.length = 0;
    store[COACHING_MODE_KEY] = 'full';
    store[SETTINGS_KEY] = { useAi: false };

    const domA = createDom();
    const clockA = createClock();
    globalThis.MutationObserver = domA.MutationObserver;
    const pageA = domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domA.movePiece('e2', 'e4'); domA.movePiece('e7', 'e5');
    domA.body.appendChild(el(domA, 'button', 'abort-button', 'Abort'));

    const wA = content.start(domA.doc, {
      setTimer: clockA.setTimer, clearTimer: clockA.clearTimer, now: clockA.now,
      loc: { pathname: '/game/live/9002' }, chromeApi: api, storage,
    });
    await settle(clockA, 400);
    assert.equal(pendingFetches.length, 2, 'Repro A: getEngine() fetches pending');
    assert.equal(workersCreated, 0);

    const selA = domA.doc.querySelector('[data-chessmate-coaching]');
    selA.value = 'disabled';
    selA.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockA, 100);

    while (pendingFetches.length) pendingFetches.shift()();
    await settle(clockA, 500);

    assert.equal(workersCreated, 0, 'Repro A: 0 Workers spawned after deferred fetch settles while disabled');
    assert.equal(uciCalls, 0, 'Repro A: 0 uci messages sent');
    assert.equal(goCalls, 0, 'Repro A: 0 go calls');
    assert.equal(findOverlay(pageA.board), null, 'Repro A: 0 overlays');

    // Re-enabling 'disabled' -> 'full' must recover cleanly (no engineFail cooldown from abort!)
    holdFetch = false;
    selA.value = 'full';
    selA.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockA, 500);
    assert.equal(workersCreated, 1, 'Repro A recovery: Worker spawns cleanly once re-enabled');
    assert.ok(uciCalls >= 1 && goCalls >= 1, 'Repro A recovery: engine analyzes normally');
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow]'), 'Repro A recovery: arrow drawn');
    wA.stop();

    // Repro B: 'post_game' -> 'disabled' while post-game getEngine() JS/WASM fetches are pending
    content.__resetEngine();
    workersCreated = 0; uciCalls = 0; goCalls = 0; holdFetch = true; pendingFetches.length = 0;
    store[COACHING_MODE_KEY] = 'post_game';
    store[SETTINGS_KEY] = { useAi: false };

    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    domB.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Qh5', 'Nc6'] });
    domB.movePiece('e2', 'e4'); domB.movePiece('e7', 'e5');
    domB.movePiece('d1', 'h5'); domB.movePiece('b8', 'c6');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));

    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/9002b' }, chromeApi: api, storage,
    });
    await settle(clockB, 300);

    domB.body.appendChild(el(domB, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clockB, 200);
    assert.equal(pendingFetches.length, 2, 'Repro B: post-game getEngine() fetches pending');
    assert.equal(workersCreated, 0);

    const selB = domB.doc.querySelector('[data-chessmate-coaching]');
    selB.value = 'disabled';
    selB.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockB, 100);

    while (pendingFetches.length) pendingFetches.shift()();
    await settle(clockB, 500);

    assert.equal(workersCreated, 0, 'Repro B: 0 Workers spawned after deferred fetch settles while disabled');
    assert.equal(uciCalls, 0, 'Repro B: 0 uci messages sent');
    assert.equal(goCalls, 0, 'Repro B: 0 go calls');
    assert.equal(domB.doc.querySelector('[data-chessmate-recap]')?.style.display || 'none', 'none');
    assert.equal(domB.doc.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');
    wB.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});
