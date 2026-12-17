// Comprehensive tests for Issue #66: 'Hint next move' one-shot full guidance button in Point coaching mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { t, LANG_KEY } from '../src/i18n.js';
import { BLUNDER_KEY } from '../src/blunder.js';
import { createPanel, findPanel, COACHING_ROW_HEIGHT, POINT_HINT_ROW_HEIGHT } from '../src/panel.js';
import { findOverlay } from '../src/overlay.js';
import { COACHING_MODE_KEY, START_FEN } from '../src/feedback.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { HINT_LEVEL_KEY } from '../src/hints.js';
import { THREAT_ALERTS_KEY, THREAT_PLANNER_KEY } from '../src/threats.js';
import { LIVE_WARNING_KEY } from '../src/fairplay.js';
import { applyMove, positionKey, sanOf } from '../src/san.js';
import { createDom, createClock, tick } from './fakedom.js';

const SF_SCRIPT = fileURLToPath(new URL('../vendor/stockfish/stockfish-lite-single.js', import.meta.url));
const HANGUL_RE = /[\uAC00-\uD7A3]/;

async function settle(clock, ms = 1000, step = 40) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    clock.advance(step);
    await tick();
  }
}

async function waitUntil(pred, { clock = null, timeoutMs = 15000, stepMs = 40, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, stepMs));
    if (clock) {
      clock.advance(stepMs);
      await tick();
    }
  }
  assert.ok(pred(), `timed out waiting for ${label}`);
}

const el = (dom, tag, cls = '', text = '', attrs = {}) => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  return n;
};

const playMoves = (startFen, ucis) => {
  const fens = [startFen];
  const sans = [];
  let cur = startFen;
  for (const u of ucis) {
    sans.push(sanOf(cur, u));
    cur = applyMove(cur, u);
    fens.push(cur);
  }
  return { fens, sans };
};

// ---- 1. i18n keys ----
test('i18n: EN & KO point-hint button and loading strings', () => {
  assert.equal(t('panel.pointHintBtn', {}, 'en'), 'Hint next move');
  assert.equal(t('panel.pointHintBtn', {}, 'ko'), '다음 수 힌트');
  assert.equal(t('panel.pointHintLoading', {}, 'en'), 'Analyzing…');
  assert.equal(t('panel.pointHintLoading', {}, 'ko'), '분석 중…');
});

// ---- 2. panel.js unit tests ----
test('panel.js: [data-chessmate-point-hint] visibility, loading guard, EN/KO, place() height, full one-shot callouts, and MO idempotency', () => {
  assert.equal(POINT_HINT_ROW_HEIGHT, 32);

  const dom = createDom();
  dom.doc.defaultView.innerWidth = 500;
  dom.doc.defaultView.innerHeight = 680;
  const board = dom.makeBoard();
  dom.rect = () => ({ left: 20, right: 460, top: 60, bottom: 520, width: 440, height: 460 });
  dom.body.appendChild(board);

  let clicks = 0;
  const panel = createPanel({
    doc: dom.doc,
    getBoard: () => board,
    coachingModes: [
      { id: 'full', label: 'Full overlay' },
      { id: 'point', label: 'Point coaching' },
      { id: 'post_game', label: 'Post-game feedback' },
      { id: 'disabled', label: 'Disabled' },
    ],
    modes: [{ id: 'orthodox', label: 'Orthodox' }],
    openings: [{ id: 'any', label: 'Any (Engine)', group: null }],
    hintLevels: [{ id: 'piece', label: 'Piece' }, { id: 'principle', label: 'Idea' }, { id: 'full', label: 'Arrow' }],
    onPointHintRequest: () => { clicks++; },
  });

  panel.setCoachingMode('point');
  panel.setBarVisible(true, 'Point coaching');

  const root = findPanel(dom.doc);
  const btn = root.querySelector('[data-chessmate-point-hint]');
  assert.ok(btn, 'point hint button exists inside panel');
  assert.equal(btn.getAttribute('type'), 'button');
  assert.equal(btn.style.pointerEvents, 'auto');
  assert.equal(btn.style.width, '100%');
  assert.equal(btn.style.display, 'none', 'hidden until setPointHintButton({ visible: true })');

  // Measure place() height without button
  const topHidden = parseFloat(root.style.top);

  // Show button -> visible, enabled, localized EN, and shifts place() up by POINT_HINT_ROW_HEIGHT
  panel.setPointHintButton({ visible: true, loading: false });
  assert.equal(btn.style.display, 'block');
  assert.equal(btn.textContent, 'Hint next move');
  assert.equal(btn.disabled, false);
  assert.equal(btn.hasAttribute('disabled'), false);
  assert.equal(btn.getAttribute('aria-disabled'), 'false');
  const topShown = parseFloat(root.style.top);
  assert.equal(topHidden - topShown, POINT_HINT_ROW_HEIGHT, 'place() accounts for POINT_HINT_ROW_HEIGHT');

  // Click fires callback
  btn.click();
  assert.equal(clicks, 1);

  // Loading state disables button, sets Analyzing…, ignores duplicate clicks
  panel.setPointHintButton({ visible: true, loading: true });
  assert.equal(btn.style.display, 'block');
  assert.equal(btn.textContent, 'Analyzing…');
  assert.equal(btn.disabled, true);
  assert.equal(btn.hasAttribute('disabled'), true);
  assert.equal(btn.getAttribute('aria-disabled'), 'true');
  assert.equal(btn.getAttribute('aria-busy'), 'true');
  btn.click();
  assert.equal(clicks, 1, 'click ignored while loading === true');

  // Live KO translation updates loading and idle labels
  panel.setLang('ko');
  assert.equal(btn.textContent, '분석 중…');
  panel.setPointHintVisible(true, false);
  assert.equal(btn.textContent, '다음 수 힌트');
  assert.equal(btn.disabled, false);

  // Collapse hides button; expand restores it
  panel.setCollapsed(true);
  assert.equal(btn.style.display, 'none');
  assert.equal(parseFloat(root.style.top) > topShown, true);
  panel.setCollapsed(false);
  assert.equal(btn.style.display, 'block');
  assert.equal(parseFloat(root.style.top), topShown);

  // MO idempotency: repeated setPointHintButton + setLang emits 0 DOM mutations
  const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
  dom.observers.add(spy);
  for (let i = 0; i < 40; i++) {
    panel.setPointHintButton({ visible: true, loading: false });
    panel.setLang('ko');
  }
  assert.equal(spy.queue.length, 0, 'repeated visible+idle+lang emits 0 DOM mutations');

  panel.setPointHintButton({ visible: true, loading: true });
  spy.queue.length = 0;
  for (let i = 0; i < 40; i++) {
    panel.setPointHintButton({ visible: true, loading: true });
  }
  assert.equal(spy.queue.length, 0, 'repeated loading state emits 0 DOM mutations');

  panel.setPointHintButton({ visible: false, loading: false });
  assert.equal(btn.style.display, 'none');
  spy.queue.length = 0;
  for (let i = 0; i < 40; i++) {
    panel.setPointHintButton({ visible: false, loading: false });
  }
  assert.equal(spy.queue.length, 0, 'repeated hidden state emits 0 DOM mutations');
  assert.equal(dom.runaway, false);

  // One-shot full guidance in point mode renders SAN, WHY, threats, planned threats, and mate-seq while keeping Play mode/Opening/Hint hidden
  panel.setLang('en');
  panel.setThreats([{ kind: 'hanging', from: 'd8', to: 'b2', text: 'Queen attacks b2.' }]);
  panel.setPlannedThreats([{ kind: 'fork', from: 'c7', to: 'a8', text: 'Plants fork on a8 and e8.' }]);
  panel.setMateSequence({ mateIn: 2, lineText: '1. Qxf7+ Kd8 2. Qf8#', steps: [] });
  panel.result('d1h5', { san: 'Qh5', text: 'Threatens checkmate on f7.', source: 'engine' });
  assert.equal(root.querySelector('[data-chessmate-move]').style.display, 'flex');
  assert.equal(root.querySelector('[data-chessmate-body]').style.display, 'block');
  assert.equal(root.querySelector('[data-chessmate-threat]').style.display, 'flex');
  assert.equal(root.querySelector('[data-chessmate-planned]').style.display, 'flex');
  assert.equal(root.querySelector('[data-chessmate-mate]').style.display, 'flex');
  assert.equal(root.querySelector('[data-chessmate-mode-row]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-opening-row]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-hint-row]').style.display, 'none');

  // clear() returns cleanly to compact Point coaching bar
  panel.clear();
  panel.setThreats([]);
  assert.equal(root.querySelector('[data-chessmate-move]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-body]').style.display, 'none');
  assert.equal(root.querySelector('[data-chessmate-status]').textContent, 'Point coaching');

  // Button stays hidden in full, post_game, and disabled modes even if setPointHintButton(true) is called
  for (const m of ['full', 'post_game', 'disabled']) {
    panel.setCoachingMode(m);
    panel.setPointHintButton({ visible: true, loading: false });
    assert.equal(btn.style.display, 'none', `button stays hidden in ${m} mode`);
    assert.equal(panel.getPointHintState().shown, false);
  }
  assert.ok(COACHING_ROW_HEIGHT > 0);
});

// ---- 3. content.js E2E tests ----
test('content.js E2E: one-shot Hint next move visibility, full guidance (arrow/SAN/WHY/threats/planned/mate/blunder reveal), reset, cancellation & EN/KO', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  // Position fixtures:
  // A) Active game line with opp threat, planned threat, opp soft slip, opp hard blunder, and forced mate!
  //    1. e4 e5 2. Bc4 Qh4?? (opp hard blunder -> Nxh4) -> 3. Nxh4 Nf6 -> ...
  //    Let's test:
  //    - Start (fen0): 0 pre-move assist, button visible on White move 0
  //    - After 1. e4 (fen1, Black turn): button hidden on opp turn
  //    - After 1... e5 (fen2): 2. Bc4 -> 2... Nc6 (fen4): click Hint -> Qh5 plants Qxf7# (planned threat!), opp threats if any
  //    - Let's also test Scholar's-threat / hanging piece opponent threat + Mate-in-2 + opp soft blunder + opp hard blunder!
  const line = playMoves(START_FEN, ['e2e4', 'e7e5', 'f1c4', 'b8c6']);
  const k = (f) => positionKey(f);

  // Mate-in-2 FEN (White to move: 1. Qxf7+ Kd8 2. Qf8# or 1. Qd8+ Rxd8 2. Rxd8#):
  // Let's use 6k1/5ppp/8/8/8/8/5PPP/3RR1K1 w - - 0 1 -> 1. Rd8+ Rxd8 2. Rxd8# (wait: Rook on e1 + d1 vs rook on a8? Put Black rook on a8? No, back rank mate in 2: 'r5k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1' -> Rd8+ Rxd8? No, White needs 2 rooks: 'r5k1/5ppp/8/8/8/8/5PPP/2RR2K1 w - - 0 1' -> 1. Rxc8+ Rxc8? No, Rd8+! Better: 'r5k1/5ppp/8/8/8/8/5PPP/3RR1K1 w - - 0 1' -> wait a8 rook guards d8? No, Rd8+ Rxd8 Re8+ Rxe8 is only 1 rook? Wait: 1. Re8+ Rxe8 2. Rxe8 is only 1 rook on e8! To be mate-in-2 cleanly: '3rk3/8/8/8/8/8/8/3RR1K1 w - - 0 1' -> wait kings need squares: '6k1/5ppp/8/8/8/8/4QPPP/6K1 w - - 0 1' -> Qa2 or Qe8? Let's use Scholar's mate-in-1 / or '5rk1/5ppp/8/8/8/8/4RPPP/4R1K1 w - - 0 1': 1. Re8! Rxe8 2. Rxe8#!)
  const MATE2_FEN = '5rk1/5ppp/8/8/8/8/4RPPP/4R1K1 w - - 0 1';
  // Opponent threat FEN: Black Qh4 threatens both e4 (undefended!) and f2? After 1. e4 e5 2. a3 Qh4 -> Black queen threatens e4!
  const threatLine = playMoves(START_FEN, ['e2e4', 'e7e5', 'a2a3', 'd8h4']);
  // Opp hard blunder line: 1. d4 e5 2. dxe5 Qg5?? -> best Bxg5
  const oppBlunderLine = playMoves(START_FEN, ['d2d4', 'e7e5', 'd4e5', 'd8g5']);
  // Opp soft slip line: 1. e4 e5 2. Nf3 f6?! (loss ~150cp, best Nxe5)
  const oppSlipLine = playMoves(START_FEN, ['e2e4', 'e7e5', 'g1f3', 'f7f6']);

  const workerEvals = {
    [k(line.fens[0])]: [
      'info depth 10 multipv 1 score cp 30 pv e2e4 e7e5 g1f3',
      'info depth 10 multipv 2 score cp 25 pv d2d4 d7d5',
      'bestmove e2e4',
    ],
    [k(line.fens[1])]: ['info depth 10 multipv 1 score cp -25 pv e7e5 g1f3', 'bestmove e7e5'],
    [k(line.fens[2])]: ['info depth 10 multipv 1 score cp 30 pv f1c4 b8c6', 'bestmove f1c4'],
    [k(line.fens[3])]: ['info depth 10 multipv 1 score cp -30 pv b8c6 g1f3', 'bestmove b8c6'],
    [k(line.fens[4])]: [
      'info depth 10 multipv 1 score cp 40 pv d1h5 g7g6 h5f3', // plants mate on f7!
      'info depth 10 multipv 2 score cp 25 pv g1f3 g8f6',
      'bestmove d1h5',
    ],
    [k(threatLine.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv e2e4 e7e5', 'bestmove e2e4'],
    [k(threatLine.fens[1])]: ['info depth 10 multipv 1 score cp -25 pv e7e5 a2a3', 'bestmove e7e5'],
    [k(threatLine.fens[2])]: ['info depth 10 multipv 1 score cp 15 pv a2a3 d8h4', 'bestmove a2a3'],
    [k(threatLine.fens[3])]: ['info depth 10 multipv 1 score cp -15 pv b8c6 g1f3', 'bestmove b8c6'],
    [k(threatLine.fens[4])]: [
      'info depth 10 multipv 1 score cp 120 pv b1c3 b8c6',
      'info depth 10 multipv 2 score cp 90 pv d1e2 b8c6',
      'bestmove b1c3',
    ],
    [k(MATE2_FEN)]: [
      'info depth 12 multipv 1 score mate 2 pv e2e8 f8e8 e1e8',
      'info depth 12 multipv 2 score cp 40 pv g2g3 f8d8',
      'bestmove e2e8',
    ],
    [k(oppBlunderLine.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv d2d4 e7e5', 'bestmove d2d4'],
    [k(oppBlunderLine.fens[1])]: ['info depth 10 multipv 1 score cp -25 pv e7e5 d4e5', 'bestmove e7e5'],
    [k(oppBlunderLine.fens[2])]: ['info depth 10 multipv 1 score cp 120 pv b8c6 g1f3', 'bestmove b8c6'],
    [k(oppBlunderLine.fens[3])]: ['info depth 10 multipv 1 score cp -120 pv b8c6 g1f3', 'bestmove b8c6'],
    [k(oppBlunderLine.fens[4])]: [
      'info depth 10 multipv 1 score cp 650 pv c1g5 f8e7',
      'info depth 10 multipv 2 score cp 110 pv g1f3 g5e7',
      'bestmove c1g5',
    ],
    [k(oppSlipLine.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv e2e4 e7e5', 'bestmove e2e4'],
    [k(oppSlipLine.fens[1])]: ['info depth 10 multipv 1 score cp -25 pv e7e5 g1f3', 'bestmove e7e5'],
    [k(oppSlipLine.fens[2])]: ['info depth 10 multipv 1 score cp 30 pv g1f3 b8c6', 'bestmove g1f3'],
    [k(oppSlipLine.fens[3])]: ['info depth 10 multipv 1 score cp -30 pv b8c6 f1c4', 'bestmove b8c6'],
    [k(oppSlipLine.fens[4])]: [
      'info depth 10 multipv 1 score cp 180 pv f3e5 d8e7',
      'info depth 10 multipv 2 score cp 50 pv d2d4 d7d6',
      'bestmove f3e5',
    ],
  };

  let workersCreated = 0;
  let goCalls = 0;
  let goMultiPvs = [];
  let stops = 0;
  let llmExplainCalls = 0;
  let holdGo = false;
  let heldGoResolve = null;
  let holdExplain = false;
  let heldExplainResolve = null;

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
          if (holdExplain) return new Promise((resolve) => { heldExplainResolve = resolve; });
          return { text: 'AI rationale: attacks key squares actively.', source: 'llm' };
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
    constructor() { workersCreated++; this.fen = START_FEN; this.multipv = 1; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('setoption name MultiPV value ')) {
        this.multipv = Number(s.slice('setoption name MultiPV value '.length)) || 1;
      } else if (s.startsWith('position fen ')) this.fen = s.slice('position fen '.length).split(' moves ')[0];
      else if (s === 'stop') {
        stops++;
        if (heldGoResolve) { const r = heldGoResolve; heldGoResolve = null; r(); }
        say('bestmove e2e4');
      } else if (s.startsWith('go')) {
        goCalls++;
        goMultiPvs.push(this.multipv);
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

  const btnOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-point-hint]') || null;
  const moveElOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-move]') || null;
  const bodyElOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-body]') || null;
  const bannerElOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-banner]') || null;
  const threatElOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-threat]') || null;
  const plannedElOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-planned]') || null;
  const mateElOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-mate]') || null;

  try {
    // ---- A. Visibility gating across lobby, full, post_game, disabled, user turn, opp turn, game-over, collapse ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; goMultiPvs = []; stops = 0; llmExplainCalls = 0;
    store[COACHING_MODE_KEY] = 'point';
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };
    store[LANG_KEY] = 'en';
    store[HINT_LEVEL_KEY] = 'piece'; // even with saved 'piece', one-shot point hint must render FULL guidance!
    store[THREAT_ALERTS_KEY] = true;
    store[THREAT_PLANNER_KEY] = true;
    store[LIVE_WARNING_KEY] = false;
    store[BLUNDER_KEY] = true;

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    const lobby = el(dom, 'div', 'new-game-index-component');
    lobby.appendChild(el(dom, 'button', 'cc-button-primary', 'Start Game'));
    dom.body.appendChild(lobby);

    const loc = { pathname: '/play/online' };
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc, chromeApi: api, storage,
    });
    await settle(clock, 400);

    // Pre-game lobby: button hidden, 0 Stockfish
    assert.equal(workersCreated, 0);
    assert.equal(btnOf(dom.doc)?.style.display || 'none', 'none', 'hidden in pre-game lobby');

    // Start active game on White move 0 -> button visible! Zero pre-move arrows/threats/LLM!
    lobby.remove();
    loc.pathname = '/game/live/6601';
    const abortBtn = el(dom, 'button', 'abort-button', 'Abort');
    dom.body.appendChild(abortBtn);
    await settle(clock, 450);

    assert.equal(btnOf(dom.doc)?.style.display, 'block', 'visible on White turn in point mode');
    assert.equal(btnOf(dom.doc)?.textContent, 'Hint next move');
    assert.equal(findOverlay(page.board), null, '0 pre-move overlay before click');
    assert.equal(moveElOf(dom.doc)?.style.display, 'none');
    assert.equal(bodyElOf(dom.doc)?.style.display, 'none');
    assert.ok(goMultiPvs.includes(5), `Issue #94 precomputes MultiPV=5 in background before click (got ${JSON.stringify(goMultiPvs)})`);

    // Collapse hides button; expand restores it
    const collapseBtn = findPanel(dom.doc).children[0].children[1];
    collapseBtn.click();
    await tick();
    assert.equal(btnOf(dom.doc)?.style.display, 'none', 'hidden when panel collapsed');
    collapseBtn.click();
    await tick();
    assert.equal(btnOf(dom.doc)?.style.display, 'block', 'restored when expanded');

    // Play 1. e4 -> opponent's turn -> button hides immediately!
    dom.movePiece('e2', 'e4');
    page.addMove('e4');
    await settle(clock, 350);
    assert.equal(btnOf(dom.doc)?.style.display, 'none', 'hidden on opponent turn');
    assert.equal(findOverlay(page.board), null);

    // Play 1... e5 -> 2. Bc4 -> 2... Nc6 with holdGo so user move 3 stays uncached for loading-state test
    dom.movePiece('e7', 'e5'); page.addMove('e5'); await settle(clock, 300);
    assert.equal(btnOf(dom.doc)?.style.display, 'block', 'visible again on White move 2');
    holdGo = true;
    dom.movePiece('f1', 'c4'); page.addMove('Bc4'); await settle(clock, 300);
    assert.equal(btnOf(dom.doc)?.style.display, 'none', 'hidden on Black move 2');
    dom.movePiece('b8', 'c6'); page.addMove('Nc6'); await settle(clock, 350);
    assert.equal(btnOf(dom.doc)?.style.display, 'block', 'visible on White move 3');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, '0 visible overlay before click');

    // ---- B. Click Hint next move while uncached -> loading guard (double-click ignored) -> full guidance (arrow + SAN + WHY + AI + PLANTS) ----
    const goBeforeClick = goCalls;
    const llmBeforeClick = llmExplainCalls;
    btnOf(dom.doc).click();
    await tick();
    assert.equal(btnOf(dom.doc)?.style.display, 'block');
    assert.equal(btnOf(dom.doc)?.disabled, true, 'disabled while analyzing');
    assert.equal(btnOf(dom.doc)?.textContent, 'Analyzing…');

    // Double-click while loading -> ignored!
    btnOf(dom.doc).click();
    await tick();
    assert.equal(goCalls - goBeforeClick, 1, 'double-click triggers at most 1 engine search');

    // Unrelated same-turn DOM mutation while loading does not wipe loading state
    dom.ticks.topT.textContent = '4:59';
    await settle(clock, 200);
    assert.equal(btnOf(dom.doc)?.disabled, true);

    // Resolve held Stockfish search (MultiPV=5)
    holdGo = false;
    assert.ok(heldGoResolve);
    heldGoResolve();
    heldGoResolve = null;
    await settle(clock, 300);

    assert.equal(goMultiPvs[goBeforeClick], 5, 'point hint requests MultiPV=5');
    assert.equal(btnOf(dom.doc)?.style.display, 'none', 'button hides once full guidance is revealed');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'green move arrow drawn');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]'), null, 'not piece-only even when saved hintLevel=piece');
    assert.ok(moveElOf(dom.doc)?.textContent.includes('Qh5'), 'SAN heading Qh5 displayed');
    assert.equal(bodyElOf(dom.doc)?.style.display, 'block', 'WHY body displayed');
    assert.equal(llmExplainCalls, llmBeforeClick + 1, 'optional AI runs when useAi=true after hint click');
    assert.ok(bodyElOf(dom.doc)?.textContent.includes('AI rationale:'), 'AI upgrade rendered');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]'), 'violet planned threats drawn on board');
    assert.equal(plannedElOf(dom.doc)?.style.display, 'flex', 'PLANTS callout shown');
    assert.ok(plannedElOf(dom.doc)?.textContent.includes('PLANTS'));

    // Unrelated same-turn mutation keeps revealed one-shot hint intact!
    dom.ticks.adT.textContent = 'ad2';
    await settle(clock, 200);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'same-turn tick preserves revealed hint');
    assert.equal(btnOf(dom.doc)?.style.display, 'none');

    // ---- C. Next move played -> automatic reset + button hidden on opp turn + reappears on next user turn ----
    dom.movePiece('d1', 'h5');
    page.addMove('Qh5');
    await settle(clock, 350);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]') ?? null, null, 'arrow cleared on next move');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]') ?? null, null, 'planned threats cleared');
    assert.equal(moveElOf(dom.doc)?.style.display, 'none', 'SAN cleared');
    assert.equal(bodyElOf(dom.doc)?.style.display, 'none', 'WHY cleared');
    assert.equal(plannedElOf(dom.doc)?.style.display || 'none', 'none');
    assert.equal(btnOf(dom.doc)?.style.display, 'none', 'button hidden on opp turn');

    // Opponent plays 3... g6 -> White's turn -> button reappears with 0 pre-move assist, and clicking hits cached MultiPV=5 with 0 extra SF calls!
    dom.movePiece('g7', 'g6');
    page.addMove('g6');
    await settle(clock, 350);
    assert.equal(btnOf(dom.doc)?.style.display, 'block', 'button reappears on next user turn');
    assert.equal(btnOf(dom.doc)?.textContent, 'Hint next move');
    assert.equal(btnOf(dom.doc)?.disabled, false);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]') ?? null, null, 'zero pre-move arrow on next turn');
    const goBeforeCachedHint = goCalls;
    btnOf(dom.doc).click();
    await tick();
    assert.equal(goCalls, goBeforeCachedHint, 'clicking Hint next move after background precompute triggers 0 extra Stockfish calls');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'cached hint arrow renders immediately on click');

    // Trigger game-over -> button hidden, recap shows
    dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clock, 400);
    assert.equal(btnOf(dom.doc)?.style.display, 'none', 'hidden on game over');
    assert.equal(findPanel(dom.doc).querySelector('[data-chessmate-recap]')?.style.display, 'flex');
    w.stop();

    // ---- D. Opponent threat (THREAT) + Mate-in-X (MATE IN 2) + live EN <-> KO toggle (0 extra Stockfish calls!) ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; goMultiPvs = []; llmExplainCalls = 0;
    store[SETTINGS_KEY] = { useAi: false };
    store[LANG_KEY] = 'en';

    const domT = createDom();
    const clockT = createClock();
    globalThis.MutationObserver = domT.MutationObserver;
    const pageT = domT.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'a3', 'Qh4'] });
    domT.movePiece('e2', 'e4'); domT.movePiece('e7', 'e5');
    domT.movePiece('a2', 'a3'); domT.movePiece('d8', 'h4');
    domT.body.appendChild(el(domT, 'button', 'abort-button', 'Abort'));
    const wT = content.start(domT.doc, {
      setTimer: clockT.setTimer, clearTimer: clockT.clearTimer, now: clockT.now,
      loc: { pathname: '/game/live/6602' }, chromeApi: api, storage,
    });
    await settle(clockT, 450);

    // Before click: 0 threats drawn/shown!
    assert.equal(btnOf(domT.doc)?.style.display, 'block');
    assert.equal(findOverlay(pageT.board)?.querySelector('[data-chessmate-threats]') ?? null, null, '0 pre-move threats before click');
    assert.equal(threatElOf(domT.doc)?.style.display || 'none', 'none');

    // Click Hint -> shows arrow, SAN, WHY, AND crimson opponent threat (Qh4 eyeing undefended e4!)
    btnOf(domT.doc).click();
    await settle(clockT, 300);
    assert.ok(findOverlay(pageT.board)?.querySelector('[data-chessmate-arrow]'));
    assert.ok(findOverlay(pageT.board)?.querySelector('[data-chessmate-threats]'), 'opponent threats drawn after click');
    assert.equal(threatElOf(domT.doc)?.style.display, 'flex');
    assert.ok(threatElOf(domT.doc)?.textContent.includes('THREAT'));
    assert.equal(btnOf(domT.doc)?.style.display, 'none');

    // Live EN <-> KO toggle -> re-renders SAN/WHY/THREAT with 0 extra Stockfish calls!
    const callsBeforeKo = goCalls;
    const langBtnT = findPanel(domT.doc).querySelector('[data-chessmate-lang-toggle]');
    langBtnT.click();
    await settle(clockT, 100);
    assert.equal(goCalls, callsBeforeKo, 'EN -> KO on active hint makes 0 extra Stockfish calls');
    assert.ok(threatElOf(domT.doc)?.textContent.includes('위협'));
    assert.match(bodyElOf(domT.doc)?.textContent || '', HANGUL_RE);
    assert.ok(bodyElOf(domT.doc)?.textContent.includes('출처: 엔진'));
    langBtnT.click();
    await settle(clockT, 100);
    assert.equal(goCalls, callsBeforeKo, 'KO -> EN makes 0 extra Stockfish calls');
    assert.ok(threatElOf(domT.doc)?.textContent.includes('THREAT'));
    assert.ok(bodyElOf(domT.doc)?.textContent.includes('Source: Engine'));
    wT.stop();

    // ---- E. Opponent hard blunder & soft slip ': <SAN>' reveal + Mate-in-2 ----
    // E1: Opp hard blunder -> banner withholds ': Bxg5' before click, reveals ': Bxg5' + gold arrow on click, hides again on full->point/next move
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; goMultiPvs = [];
    store[LANG_KEY] = 'en';
    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['d4', 'e5', 'dxe5'] });
    domB.movePiece('d2', 'd4'); domB.movePiece('e7', 'e5');
    domB.pieces.e5?.remove?.(); domB.movePiece('d4', 'e5');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));
    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/6603' }, chromeApi: api, storage,
    });
    await settle(clockB, 400);
    domB.movePiece('d8', 'g5'); pageB.addMove('Qg5');
    await settle(clockB, 400);
    assert.equal(bannerElOf(domB.doc)?.textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');
    assert.doesNotMatch(bannerElOf(domB.doc)?.textContent || '', /Bxg5|g5/);

    btnOf(domB.doc).click();
    await settle(clockB, 300);
    assert.equal(bannerElOf(domB.doc)?.textContent, '🎯 Opponent blundered — left their queen undefended! Play Bxg5');
    assert.ok(findOverlay(pageB.board)?.querySelector('[data-chessmate-arrow]'));
    assert.equal(moveElOf(domB.doc)?.textContent.includes('Bxg5'), true);
    // Live KO translation on revealed opp blunder keeps ': Bxg5' with 0 extra Stockfish calls
    const callsB = goCalls;
    findPanel(domB.doc).querySelector('[data-chessmate-lang-toggle]').click();
    await settle(clockB, 100);
    assert.equal(goCalls, callsB);
    assert.equal(bannerElOf(domB.doc)?.textContent, '🎯 상대 블런더 — 퀸을 무방비로 노출! 최선수: Bxg5');
    wB.stop();

    // E2: Opp soft slip -> banner withholds ': Nxe5' before click, reveals ': Nxe5' on click!
    content.__resetEngine();
    workersCreated = 0; goCalls = 0;
    store[LANG_KEY] = 'en';
    const domS = createDom();
    const clockS = createClock();
    globalThis.MutationObserver = domS.MutationObserver;
    const pageS = domS.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3'] });
    domS.movePiece('e2', 'e4'); domS.movePiece('e7', 'e5'); domS.movePiece('g1', 'f3');
    domS.body.appendChild(el(domS, 'button', 'abort-button', 'Abort'));
    const wS = content.start(domS.doc, {
      setTimer: clockS.setTimer, clearTimer: clockS.clearTimer, now: clockS.now,
      loc: { pathname: '/game/live/6604' }, chromeApi: api, storage,
    });
    await settle(clockS, 400);
    domS.movePiece('f7', 'f6'); pageS.addMove('f6');
    await settle(clockS, 400);
    assert.equal(bannerElOf(domS.doc)?.getAttribute('data-chessmate-banner'), 'opp_soft');
    assert.equal(bannerElOf(domS.doc)?.textContent, '⚡ Opponent slipped — gives you the initiative. Find the best reply!');
    assert.doesNotMatch(bannerElOf(domS.doc)?.textContent || '', /Nxe5|e5|pawns/i);

    btnOf(domS.doc).click();
    await settle(clockS, 300);
    assert.equal(bannerElOf(domS.doc)?.textContent, '⚡ Opponent slipped — gives you the initiative! Play Nxe5');
    wS.stop();

    // E3: Mate-in-2 position -> before click 0 mate-seq, after click renders MATE IN 2 + SAN line + SVG mate-seq!
    content.__resetEngine();
    store[LANG_KEY] = 'en';
    const domM = createDom();
    const clockM = createClock();
    globalThis.MutationObserver = domM.MutationObserver;
    const pageM = domM.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    for (const c of [...pageM.board.children]) c.remove();
    const putM = (pc, sq) => {
      const f = sq.charCodeAt(0) - 96, r = sq[1];
      const p = el(domM, 'div', `piece ${pc} square-${f}${r}`);
      domM.pieces[sq] = p;
      pageM.board.appendChild(p);
    };
    putM('br', 'f8'); putM('bk', 'g8'); putM('bp', 'f7'); putM('bp', 'g7'); putM('bp', 'h7');
    putM('wr', 'e2'); putM('wr', 'e1'); putM('wk', 'g1'); putM('wp', 'f2'); putM('wp', 'g2'); putM('wp', 'h2');
    domM.body.appendChild(el(domM, 'button', 'abort-button', 'Abort'));
    const wM = content.start(domM.doc, {
      setTimer: clockM.setTimer, clearTimer: clockM.clearTimer, now: clockM.now,
      loc: { pathname: '/game/live/6605' }, chromeApi: api, storage,
    });
    await settle(clockM, 400);
    assert.equal(findOverlay(pageM.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, '0 mate-seq before click');
    btnOf(domM.doc).click();
    await settle(clockM, 300);
    assert.ok(findOverlay(pageM.board)?.querySelector('[data-chessmate-mate-seq]'), 'mate-seq SVG rendered');
    assert.equal(mateElOf(domM.doc)?.getAttribute('data-chessmate-mate'), '2');
    assert.ok(mateElOf(domM.doc)?.textContent.includes('MATE IN 2'));
    assert.ok(mateElOf(domM.doc)?.textContent.includes('2. Re8 Rxe8 3. Rxe8#'));
    // Live EN -> KO on Mate-in-2
    const callsM = goCalls;
    findPanel(domM.doc).querySelector('[data-chessmate-lang-toggle]').click();
    await settle(clockM, 100);
    assert.equal(goCalls, callsM);
    assert.ok(mateElOf(domM.doc)?.textContent.includes('2수 메이트'));
    wM.stop();

    // ---- F. In-flight cancellation races (move played, mode switch point->disabled/post_game/full, game-over) ----
    // F1: Move played BEFORE 120ms notify debounce while Stockfish is held -> stale result discarded!
    content.__resetEngine();
    store[LANG_KEY] = 'en';
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };
    holdGo = false; heldGoResolve = null;
    const domR1 = createDom();
    const clockR1 = createClock();
    globalThis.MutationObserver = domR1.MutationObserver;
    const pageR1 = domR1.makeLivePage({ moveListEmpty: true });
    domR1.body.appendChild(el(domR1, 'button', 'abort-button', 'Abort'));
    const wR1 = content.start(domR1.doc, {
      setTimer: clockR1.setTimer, clearTimer: clockR1.clearTimer, now: clockR1.now,
      loc: { pathname: '/game/live/6606' }, chromeApi: api, storage,
    });
    await settle(clockR1, 400); // baseline START_FEN warmed
    // Hold Stockfish before 1. e4 e5 so fen2 isn't pondered before testing in-flight click race
    holdGo = true;
    domR1.movePiece('e2', 'e4'); pageR1.addMove('e4'); await settle(clockR1, 350);
    domR1.movePiece('e7', 'e5'); pageR1.addMove('e5'); await settle(clockR1, 350);

    btnOf(domR1.doc).click();
    await tick();
    assert.equal(btnOf(domR1.doc)?.disabled, true);
    assert.ok(heldGoResolve, 'hint search in flight');
    // User plays 2. Bc4 immediately (even before 120ms debounce fires!)
    domR1.movePiece('f1', 'c4');
    pageR1.addMove('Bc4');
    // Now resolve the stale search for fen2
    holdGo = false;
    heldGoResolve();
    heldGoResolve = null;
    await settle(clockR1, 300);
    assert.equal(findOverlay(pageR1.board)?.querySelector('[data-chessmate-arrow]') ?? null, null, 'stale hint arrow never leaks onto new position');
    assert.equal(moveElOf(domR1.doc)?.style.display, 'none', 'stale SAN never leaks');
    assert.equal(btnOf(domR1.doc)?.style.display, 'none', 'hidden on opponent turn');
    wR1.stop();

    // F2: Mode switch point -> disabled while Stockfish is held, and point -> full / point -> post_game -> zero leaks!
    for (const targetMode of ['disabled', 'post_game']) {
      content.__resetEngine();
      store[COACHING_MODE_KEY] = 'point';
      holdGo = true; heldGoResolve = null; llmExplainCalls = 0;
      const domR2 = createDom();
      const clockR2 = createClock();
      globalThis.MutationObserver = domR2.MutationObserver;
      const pageR2 = domR2.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
      domR2.movePiece('e2', 'e4'); domR2.movePiece('e7', 'e5');
      domR2.body.appendChild(el(domR2, 'button', 'abort-button', 'Abort'));
      const wR2 = content.start(domR2.doc, {
        setTimer: clockR2.setTimer, clearTimer: clockR2.clearTimer, now: clockR2.now,
        loc: { pathname: `/game/live/6607_${targetMode}` }, chromeApi: api, storage,
      });
      await settle(clockR2, 400);
      btnOf(domR2.doc).click();
      await tick();
      assert.ok(heldGoResolve);
      const selR2 = findPanel(domR2.doc).querySelector('[data-chessmate-coaching]');
      selR2.value = targetMode;
      selR2.dispatchEvent({ type: 'change', stopPropagation() {} });
      await settle(clockR2, 100);
      holdGo = false;
      if (heldGoResolve) { heldGoResolve(); heldGoResolve = null; }
      await settle(clockR2, 300);
      assert.equal(findOverlay(pageR2.board), null, `point -> ${targetMode} leaves 0 overlays`);
      assert.equal(btnOf(domR2.doc)?.style.display, 'none', `point -> ${targetMode} hides button`);
      assert.equal(moveElOf(domR2.doc)?.style.display, 'none');
      assert.equal(bodyElOf(domR2.doc)?.style.display, 'none');
      if (targetMode === 'disabled') {
        assert.equal(llmExplainCalls, 0, 'point -> disabled aborts before LLM');
      }
      wR2.stop();
    }

    // F3: Mid-LLM cancellation when user switches point -> disabled or plays move while AI rationale is pending
    content.__resetEngine();
    store[COACHING_MODE_KEY] = 'point';
    holdGo = false; holdExplain = true; heldExplainResolve = null; llmExplainCalls = 0;
    const domR3 = createDom();
    const clockR3 = createClock();
    globalThis.MutationObserver = domR3.MutationObserver;
    const pageR3 = domR3.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    domR3.movePiece('e2', 'e4'); domR3.movePiece('e7', 'e5'); domR3.movePiece('f1', 'c4'); domR3.movePiece('b8', 'c6');
    domR3.body.appendChild(el(domR3, 'button', 'abort-button', 'Abort'));
    const wR3 = content.start(domR3.doc, {
      setTimer: clockR3.setTimer, clearTimer: clockR3.clearTimer, now: clockR3.now,
      loc: { pathname: '/game/live/6608' }, chromeApi: api, storage,
    });
    await settle(clockR3, 400);
    btnOf(domR3.doc).click();
    await settle(clockR3, 300);
    assert.equal(llmExplainCalls, 1);
    assert.ok(heldExplainResolve);
    // User plays move Qh5 -> clears hint & cancels pending AI
    domR3.movePiece('d1', 'h5'); pageR3.addMove('Qh5');
    await settle(clockR3, 300);
    heldExplainResolve({ text: 'Stale AI text must not appear.', source: 'llm' });
    heldExplainResolve = null; holdExplain = false;
    await settle(clockR3, 200);
    assert.equal(bodyElOf(domR3.doc)?.style.display, 'none', 'late AI reply never re-opens WHY body');
    assert.equal(findOverlay(pageR3.board)?.querySelector('[data-chessmate-arrow]') ?? null, null);
    wR3.stop();

    // F4: Cached MultiPV=5 reuse when switching full -> point on same position & works with blunderAlerts=false!
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; goMultiPvs = [];
    store[COACHING_MODE_KEY] = 'full';
    store[BLUNDER_KEY] = false;
    store[SETTINGS_KEY] = { useAi: false };
    const domC = createDom();
    const clockC = createClock();
    globalThis.MutationObserver = domC.MutationObserver;
    const pageC = domC.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    domC.movePiece('e2', 'e4'); domC.movePiece('e7', 'e5'); domC.movePiece('f1', 'c4'); domC.movePiece('b8', 'c6');
    domC.body.appendChild(el(domC, 'button', 'abort-button', 'Abort'));
    const wC = content.start(domC.doc, {
      setTimer: clockC.setTimer, clearTimer: clockC.clearTimer, now: clockC.now,
      loc: { pathname: '/game/live/6609' }, chromeApi: api, storage,
    });
    await settle(clockC, 700);
    const callsInFull = goCalls;
    assert.ok(callsInFull >= 1 && goMultiPvs.includes(5));

    // Switch full -> point -> button appears, full overlay cleared
    const selC = findPanel(domC.doc).querySelector('[data-chessmate-coaching]');
    selC.value = 'point';
    selC.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockC, 200);
    assert.equal(btnOf(domC.doc)?.style.display, 'block');
    assert.equal(findOverlay(pageC.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null);

    // Click Hint next move -> reuses cached MultiPV=5 with 0 extra Stockfish calls, even with blunderAlerts=false!
    btnOf(domC.doc).click();
    await settle(clockC, 300);
    assert.equal(goCalls, callsInFull, 'reuses cached MultiPV=5 with 0 extra Stockfish calls');
    assert.ok(findOverlay(pageC.board)?.querySelector('[data-chessmate-arrow]'), 'works even when blunderAlerts=false');
    assert.ok(moveElOf(domC.doc)?.textContent.includes('Qh5'));
    wC.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 3b. QA regression tests: 120ms watchBoard debounce races ----
test('regression: 120ms-debounce races for Hint next move (move mid-analysis, game-over mid-analysis, click after game-over/move, search failure)', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  let goCalls = 0;
  let llmExplainCalls = 0;
  let holdGo = false;
  let heldGoResolve = null;
  let forceEmptyBest = false;

  const store = {
    [COACHING_MODE_KEY]: 'point',
    [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' },
    [LANG_KEY]: 'en',
    [BLUNDER_KEY]: false,
    [THREAT_ALERTS_KEY]: true,
    [THREAT_PLANNER_KEY]: true,
    [LIVE_WARNING_KEY]: false,
  };
  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (msg) => {
        if (msg?.type === 'chessmate:explain') { llmExplainCalls++; return { text: 'Stale AI', source: 'llm' }; }
        return { ok: true };
      },
    },
    storage: { local: storage, onChanged: { addListener: () => {} } },
  };
  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s === 'stop') {
        if (heldGoResolve) { const r = heldGoResolve; heldGoResolve = null; r(); }
        say('bestmove d1h5');
      } else if (s.startsWith('go')) {
        goCalls++;
        const emit = () => {
          if (forceEmptyBest) {
            say('bestmove (none)');
            return;
          }
          say('info depth 10 multipv 1 score cp 40 pv d1h5 g7g6');
          say('bestmove d1h5');
        };
        if (holdGo) heldGoResolve = emit;
        else emit();
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');
  const btnOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-point-hint]') || null;
  const moveElOf = (doc) => findPanel(doc)?.querySelector('[data-chessmate-move]') || null;

  try {
    // Repro A: user plays 3. Qh5 mid-analysis and Stockfish settles BEFORE 120ms watchBoard debounce fires
    content.__resetEngine();
    goCalls = 0; llmExplainCalls = 0; holdGo = true; heldGoResolve = null; forceEmptyBest = false;
    const domA = createDom();
    const clockA = createClock();
    globalThis.MutationObserver = domA.MutationObserver;
    const pageA = domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    domA.movePiece('e2', 'e4'); domA.movePiece('e7', 'e5');
    domA.movePiece('f1', 'c4'); domA.movePiece('b8', 'c6');
    domA.body.appendChild(el(domA, 'button', 'abort-button', 'Abort'));
    const wA = content.start(domA.doc, {
      setTimer: clockA.setTimer, clearTimer: clockA.clearTimer, now: clockA.now,
      loc: { pathname: '/game/live/6651' }, chromeApi: api, storage,
    });
    await settle(clockA, 350);
    assert.equal(btnOf(domA.doc)?.style.display, 'block');

    btnOf(domA.doc).click();
    await tick();
    assert.equal(btnOf(domA.doc)?.disabled, true);
    assert.ok(heldGoResolve, 'search in flight');

    // Play 3. Qh5 without advancing past 120ms debounce -> resolve held go -> advance only 40ms (< 120ms)
    domA.movePiece('d1', 'h5');
    pageA.addMove('Qh5');
    holdGo = false;
    heldGoResolve();
    heldGoResolve = null;
    clockA.advance(40);
    await tick();

    assert.equal(btnOf(domA.doc)?.style.display, 'none', 'Repro A: button hides immediately (<120ms) on opponent turn');
    assert.equal(btnOf(domA.doc)?.disabled, false, 'Repro A: loading cleared cleanly');
    assert.equal(findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'Repro A: zero overlay leaked');
    assert.equal(moveElOf(domA.doc)?.style.display, 'none', 'Repro A: zero SAN leaked');
    assert.equal(llmExplainCalls, 0, 'Repro A: zero LLM calls');
    await settle(clockA, 300);
    assert.equal(btnOf(domA.doc)?.style.display, 'none', 'Repro A: remains hidden after debounce settles');
    wA.stop();

    // Repro B: neg:game-over mounts mid-analysis and Stockfish settles BEFORE 120ms watchBoard debounce fires
    content.__resetEngine();
    goCalls = 0; llmExplainCalls = 0; holdGo = true; heldGoResolve = null; forceEmptyBest = false;
    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domB.movePiece('e2', 'e4'); domB.movePiece('e7', 'e5');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));
    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/6652' }, chromeApi: api, storage,
    });
    await settle(clockB, 350);

    btnOf(domB.doc).click();
    await tick();
    assert.equal(btnOf(domB.doc)?.disabled, true);
    assert.ok(heldGoResolve);

    // Mount neg:game-over modal -> resolve held go -> advance only 40ms (< 120ms)
    domB.body.appendChild(el(domB, 'div', 'game-over-modal-component', 'Checkmate'));
    holdGo = false;
    heldGoResolve();
    heldGoResolve = null;
    clockB.advance(40);
    await tick();

    assert.equal(btnOf(domB.doc)?.style.display, 'none', 'Repro B: button hides immediately (<120ms) after neg:game-over');
    assert.equal(btnOf(domB.doc)?.disabled, false);
    assert.equal(findOverlay(pageB.board), null);
    assert.equal(moveElOf(domB.doc)?.style.display, 'none');
    assert.equal(llmExplainCalls, 0);
    await settle(clockB, 300);
    assert.equal(btnOf(domB.doc)?.style.display, 'none', 'Repro B: remains hidden after debounce settles');
    wB.stop();

    // Repro C (Defect 2): clicking button right after neg:game-over mounts (BEFORE 120ms debounce) launches 0 Stockfish & hides button
    content.__resetEngine();
    goCalls = 0; llmExplainCalls = 0; holdGo = false; heldGoResolve = null; forceEmptyBest = false;
    const domC = createDom();
    const clockC = createClock();
    globalThis.MutationObserver = domC.MutationObserver;
    domC.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domC.movePiece('e2', 'e4'); domC.movePiece('e7', 'e5');
    domC.body.appendChild(el(domC, 'button', 'abort-button', 'Abort'));
    const wC = content.start(domC.doc, {
      setTimer: clockC.setTimer, clearTimer: clockC.clearTimer, now: clockC.now,
      loc: { pathname: '/game/live/6653' }, chromeApi: api, storage,
    });
    await settle(clockC, 350);
    assert.equal(btnOf(domC.doc)?.style.display, 'block');
    const goBeforeClickC = goCalls;

    domC.body.appendChild(el(domC, 'div', 'game-over-modal-component', 'Checkmate'));
    btnOf(domC.doc).click();
    clockC.advance(40);
    await tick();

    assert.equal(goCalls, goBeforeClickC, 'Repro C: 0 extra Stockfish calls when clicked after neg:game-over pre-debounce');
    assert.equal(btnOf(domC.doc)?.style.display, 'none', 'Repro C: button hides immediately after pre-debounce game-over click');
    assert.equal(btnOf(domC.doc)?.disabled, false);
    wC.stop();

    // Repro D: clicking right after playing move (pre-debounce) launches 0 Stockfish & bestmove(none) mid-analysis after move keeps button hidden
    content.__resetEngine();
    goCalls = 0; llmExplainCalls = 0; holdGo = false; heldGoResolve = null; forceEmptyBest = false;
    const domD = createDom();
    const clockD = createClock();
    globalThis.MutationObserver = domD.MutationObserver;
    const pageD = domD.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domD.movePiece('e2', 'e4'); domD.movePiece('e7', 'e5');
    domD.body.appendChild(el(domD, 'button', 'abort-button', 'Abort'));
    const wD = content.start(domD.doc, {
      setTimer: clockD.setTimer, clearTimer: clockD.clearTimer, now: clockD.now,
      loc: { pathname: '/game/live/6654' }, chromeApi: api, storage,
    });
    await settle(clockD, 350);

    // Pre-debounce move click
    const goBeforeClickD = goCalls;
    domD.movePiece('d1', 'h5'); pageD.addMove('Qh5');
    btnOf(domD.doc).click();
    clockD.advance(40);
    await tick();
    assert.equal(goCalls, goBeforeClickD, 'Repro D1: 0 extra Stockfish calls when clicked after move played pre-debounce');
    assert.equal(btnOf(domD.doc)?.style.display, 'none', 'Repro D1: button hides immediately');
    await settle(clockD, 300);

    // Opponent plays 2... g6 -> White's turn -> test bestmove (none) / failure mid-analysis when move played pre-debounce
    holdGo = true;
    forceEmptyBest = true;
    domD.movePiece('g7', 'g6'); pageD.addMove('g6');
    await settle(clockD, 300);
    assert.equal(btnOf(domD.doc)?.style.display, 'block');
    btnOf(domD.doc).click();
    await tick();
    assert.ok(heldGoResolve);
    domD.movePiece('h5', 'e5'); pageD.addMove('Qxe5');
    holdGo = false;
    heldGoResolve();
    heldGoResolve = null;
    clockD.advance(40);
    await tick();
    assert.equal(btnOf(domD.doc)?.style.display, 'none', 'Repro D2: failed/empty search after move pre-debounce hides button');
    assert.equal(btnOf(domD.doc)?.disabled, false);
    wD.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 4. Real Stockfish WASM probe in content.js ----
test('real Stockfish WASM in content.js point mode: Hint next move renders full guidance + reveals : <SAN> on Qg5??, then resets on 3. Bxg5', { timeout: 30000 }, async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  const procs = new Set();
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() {
      const p = spawn(process.execPath, [SF_SCRIPT], { stdio: ['pipe', 'pipe', 'inherit'] });
      procs.add(p);
      this.proc = p;
      let buf = '';
      p.stdout.on('data', (chunk) => {
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const l of lines) {
          if (this.onmessage) this.onmessage({ data: l });
        }
      });
    }
    postMessage(s) {
      if (!this.proc.killed) this.proc.stdin.write(`${s}\n`);
    }
    terminate() {
      if (!this.proc.killed) this.proc.kill();
      procs.delete(this.proc);
    }
  };

  const store = {
    [COACHING_MODE_KEY]: 'point',
    [SETTINGS_KEY]: { useAi: false, apiKey: '' },
    [LANG_KEY]: 'en',
    [BLUNDER_KEY]: true,
    [THREAT_ALERTS_KEY]: true,
    [THREAT_PLANNER_KEY]: true,
    [LIVE_WARNING_KEY]: false,
  };
  const storage = {
    get: async (k) => (k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: () => {} } },
  };
  globalThis.chrome = api;

  const content = await import('../src/content.js');

  try {
    content.__resetEngine();
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['d4', 'e5', 'dxe5'] });
    dom.movePiece('d2', 'd4');
    dom.movePiece('e7', 'e5');
    dom.pieces.e5?.remove?.();
    dom.movePiece('d4', 'e5');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/6690' }, chromeApi: api, storage,
    });
    await settle(clock, 300);
    await new Promise((r) => setTimeout(r, 900));

    // Opponent blunders 2... Qg5?? -> '!' mark + banner without ': Bxg5', button hidden while opp turn, then visible on White turn!
    dom.movePiece('d8', 'g5');
    page.addMove('Qg5');
    clock.advance(250);
    await tick();

    await waitUntil(
      () => findPanel(dom.doc)?.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner') === 'opp',
      { clock, label: 'real Stockfish 2... Qg5?? opp hard blunder' },
    );
    const panel = findPanel(dom.doc);
    const btn = panel.querySelector('[data-chessmate-point-hint]');
    assert.equal(btn.style.display, 'block');
    assert.equal(btn.textContent, 'Hint next move');
    assert.equal(panel.querySelector('[data-chessmate-banner]').textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), null, 'no arrow before click');

    // Click 'Hint next move' -> real Stockfish solves Bxg5, draws arrow + WHY + reveals ': Bxg5', hides button
    btn.click();
    await waitUntil(
      () => !!findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'),
      { clock, label: 'real Stockfish one-shot Hint next move full guidance' },
    );
    assert.equal(btn.style.display, 'none');
    assert.ok(panel.querySelector('[data-chessmate-move]').textContent.includes('Bxg5'));
    assert.equal(panel.querySelector('[data-chessmate-body]').style.display, 'block');
    assert.equal(panel.querySelector('[data-chessmate-banner]').textContent, '🎯 Opponent blundered — left their queen undefended! Play Bxg5');

    // Play 3. Bxg5 -> arrow & WHY clear cleanly, ok banner appears, button stays hidden on opp turn
    dom.pieces.g5?.remove?.();
    dom.movePiece('c1', 'g5');
    page.addMove('Bxg5');
    clock.advance(250);
    await tick();

    await waitUntil(
      () => findPanel(dom.doc)?.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner') === 'ok',
      { clock, label: 'real Stockfish 3. Bxg5 clears hint & shows ok banner' },
    );
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'arrow and marks cleared after 3. Bxg5');
    assert.equal(panel.querySelector('[data-chessmate-move]').style.display, 'none');
    assert.equal(panel.querySelector('[data-chessmate-body]').style.display, 'none');
    assert.equal(btn.style.display, 'none', 'hidden on opponent turn');

    // Opponent replies 3... d6 -> button reappears cleanly on White's next turn with 0 pre-move arrow!
    dom.movePiece('d7', 'd6');
    page.addMove('d6');
    clock.advance(250);
    await tick();
    await waitUntil(
      () => btn.style.display === 'block',
      { clock, label: 'button reappears on next user turn' },
    );
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]') || null, null);
    w.stop();
  } finally {
    try { content.__resetEngine(); } catch { /* ignore */ }
    for (const p of procs) { try { if (!p.killed) p.kill(); } catch { /* ignore */ } }
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

test('PR #71 regression: Point coaching Hint next move honors Dominate mode, suppresses MATE IN X when targets remain, and mates on cleared board', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const mountFenBoard = (dom, pieces, moves) => {
    const page = dom.makeLivePage({ moveListEmpty: false, moves });
    page.board.className = 'board';
    for (const c of [...page.board.children]) page.board.removeChild(c);
    dom.pieces = {};
    for (const [pc, sq] of pieces) {
      const f = sq.charCodeAt(0) - 96;
      const r = sq[1];
      const p = el(dom, 'div', `piece ${pc} square-${f}${r}`);
      page.board.appendChild(p);
      dom.pieces[sq] = p;
    }
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    return page;
  };

  try {
    let scenario = 'mate1';
    const mate1Res = {
      best: { from: 'e2', to: 'e8', promotion: null },
      evalCp: null,
      mate: 1,
      pv: ['e2e8'],
      lines: [
        { best: { from: 'e2', to: 'e8', promotion: null }, evalCp: null, mate: 1, pv: ['e2e8'], multipv: 1 },
        { best: { from: 'a7', to: 'a8', promotion: 'q' }, evalCp: null, mate: 8, pv: ['a7a8q', 'c8f5'], multipv: 2 },
      ],
    };
    const mate3Res = {
      best: { from: 'd1', to: 'd8', promotion: null },
      evalCp: null,
      mate: 3,
      pv: ['d1d8', 'b8d8', 'e2e8', 'd8e8', 'e1e8'],
      lines: [
        { best: { from: 'd1', to: 'd8', promotion: null }, evalCp: null, mate: 3, pv: ['d1d8', 'b8d8', 'e2e8', 'd8e8', 'e1e8'], multipv: 1 },
        { best: { from: 'a7', to: 'b8', promotion: 'q' }, evalCp: 2657, mate: null, pv: ['a7b8q'], multipv: 2 },
      ],
    };
    const clearedRes = {
      best: { from: 'a1', to: 'a8', promotion: null },
      evalCp: null,
      mate: 1,
      pv: ['a1a8'],
      lines: [
        { best: { from: 'a1', to: 'a8', promotion: null }, evalCp: null, mate: 1, pv: ['a1a8'], multipv: 1 },
      ],
    };

    const storageListeners = [];
    const store = {
      [COACHING_MODE_KEY]: 'point',
      'chessmate.mode': 'dominate',
      [SETTINGS_KEY]: { useAi: false },
      [LANG_KEY]: 'en',
      [THREAT_ALERTS_KEY]: false,
      [THREAT_PLANNER_KEY]: false,
      [LIVE_WARNING_KEY]: false,
      [BLUNDER_KEY]: false,
    };
    const storage = {
      get: async (k) => (typeof k === 'string' ? (k in store ? { [k]: store[k] } : {}) : { ...store }),
      set: async (o) => Object.assign(store, o),
    };
    const api = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage, onChanged: { addListener: (fn) => storageListeners.push(fn) } },
    };
    globalThis.chrome = api;
    content.__resetEngine(Promise.resolve({
      analyze: async () => (scenario === 'mate1' ? mate1Res : scenario === 'mate3' ? mate3Res : clearedRes),
      stop() {},
      dispose() {},
    }));

    // 1. Mate-in-1 with targets under Point coaching + Dominate -> Hint next move picks a8=Q and hides MATE IN 1
    const dom1 = createDom();
    const clock1 = createClock();
    globalThis.MutationObserver = dom1.MutationObserver;
    const page1 = mountFenBoard(dom1, [
      ['bb', 'c8'], ['bk', 'g8'],
      ['bp', 'c7'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wp', 'a7'], ['wq', 'e2'], ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'], ['wk', 'g1'],
    ], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']);

    const w1 = content.start(dom1.doc, {
      setTimer: clock1.setTimer, clearTimer: clock1.clearTimer, now: clock1.now,
      loc: { pathname: '/game/live/7103' }, chromeApi: api, storage,
    });
    await settle(clock1, 400);
    const panel1 = findPanel(dom1.doc);
    const btn1 = panel1.querySelector('[data-chessmate-point-hint]');
    assert.equal(btn1.style.display, 'block');

    btn1.click();
    await settle(clock1, 300);
    assert.match(panel1.querySelector('[data-chessmate-move]').textContent, /^a8=Q\b/);
    assert.equal(panel1.querySelector('[data-chessmate-mate]')?.style.display ?? 'none', 'none');
    assert.equal(findOverlay(page1.board)?.querySelector('[data-chessmate-mate-seq]') ?? null, null);
    assert.ok(findOverlay(page1.board)?.querySelector('[data-chessmate-arrow]'));
    assert.doesNotMatch(panel1.querySelector('[data-chessmate-body]').textContent, /checkmate/i);

    // Cross-tab change to orthodox reveals Qe8# + MATE IN 1; back to dominate restores a8=Q & suppresses mate UI
    for (const fn of storageListeners) fn({ 'chessmate.mode': { newValue: 'orthodox' } }, 'local');
    await tick();
    assert.match(panel1.querySelector('[data-chessmate-move]').textContent, /^Qe8#/);
    assert.equal(panel1.querySelector('[data-chessmate-mate]').style.display, 'flex');
    assert.equal(panel1.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 1');
    assert.ok(findOverlay(page1.board)?.querySelector('[data-chessmate-mate-seq]'));

    for (const fn of storageListeners) fn({ 'chessmate.mode': { newValue: 'dominate' } }, 'local');
    await tick();
    assert.match(panel1.querySelector('[data-chessmate-move]').textContent, /^a8=Q\b/);
    assert.equal(panel1.querySelector('[data-chessmate-mate]')?.style.display ?? 'none', 'none');
    assert.equal(findOverlay(page1.board)?.querySelector('[data-chessmate-mate-seq]') ?? null, null);
    w1.stop();

    // 2. Mate-in-3 with targets under Point coaching + Dominate -> Hint next move picks axb8=Q and hides MATE IN 3
    scenario = 'mate3';
    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    const page2 = mountFenBoard(dom2, [
      ['bq', 'b8'], ['br', 'd8'], ['bk', 'g8'],
      ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wp', 'a7'], ['wr', 'e2'], ['wq', 'd1'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']);

    const w2 = content.start(dom2.doc, {
      setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now,
      loc: { pathname: '/game/live/7104' }, chromeApi: api, storage,
    });
    await settle(clock2, 400);
    findPanel(dom2.doc).querySelector('[data-chessmate-point-hint]').click();
    await settle(clock2, 300);
    assert.match(dom2.doc.querySelector('[data-chessmate-move]').textContent, /^axb8=Q\b/);
    assert.equal(dom2.doc.querySelector('[data-chessmate-mate]')?.style.display ?? 'none', 'none');
    assert.equal(findOverlay(page2.board)?.querySelector('[data-chessmate-mate-seq]') ?? null, null);
    assert.doesNotMatch(dom2.doc.querySelector('[data-chessmate-body]').textContent, /checkmate/i);
    w2.stop();

    // 3. Cleared board under Point coaching + Dominate -> Hint next move delivers Ra8# and shows MATE IN 1
    scenario = 'cleared';
    const dom3 = createDom();
    const clock3 = createClock();
    globalThis.MutationObserver = dom3.MutationObserver;
    const page3 = mountFenBoard(dom3, [
      ['bk', 'g8'], ['wk', 'g6'], ['wr', 'a1'],
    ], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Be7', 'd3', 'O-O', 'c3', 'd6']);

    const w3 = content.start(dom3.doc, {
      setTimer: clock3.setTimer, clearTimer: clock3.clearTimer, now: clock3.now,
      loc: { pathname: '/game/live/7105' }, chromeApi: api, storage,
    });
    await settle(clock3, 400);
    findPanel(dom3.doc).querySelector('[data-chessmate-point-hint]').click();
    await settle(clock3, 300);
    assert.match(dom3.doc.querySelector('[data-chessmate-move]').textContent, /^Ra8#/);
    assert.equal(dom3.doc.querySelector('[data-chessmate-mate]').style.display, 'flex');
    assert.equal(dom3.doc.querySelector('[data-chessmate-mate-badge]').textContent, 'MATE IN 1');
    assert.ok(findOverlay(page3.board)?.querySelector('[data-chessmate-mate-seq]'));
    assert.equal(dom1.runaway, false);
    assert.equal(dom2.runaway, false);
    assert.equal(dom3.runaway, false);
    w3.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
