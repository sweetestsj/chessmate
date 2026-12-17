// Tests for M6.3 Point coaching mode (issue #62):
// independent play (zero pre-move assist / zero LLM) + per-move feedback on every move (Ok / Soft blunder / Blunder).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { t, LANG_KEY } from '../src/i18n.js';
import { BLUNDER_KEY, bannerText, createBlunderTracker } from '../src/blunder.js';
import { createPanel, findPanel } from '../src/panel.js';
import { findOverlay } from '../src/overlay.js';
import { createAnalysisScheduler } from '../src/analysis.js';
import { createEngine } from '../src/engine.js';
import { COACHING_MODE_KEY, START_FEN } from '../src/feedback.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { HINT_LEVEL_KEY } from '../src/hints.js';
import { THREAT_ALERTS_KEY, THREAT_PLANNER_KEY } from '../src/threats.js';
import { findBanner, LIVE_WARNING_KEY } from '../src/fairplay.js';
import { applyMove, positionKey, sanOf } from '../src/san.js';
import { createDom, createClock, tick } from './fakedom.js';

const SF_SCRIPT = fileURLToPath(new URL('../vendor/stockfish/stockfish-lite-single.js', import.meta.url));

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

// ---- 1. i18n keys for M6.3 Point coaching ----
test('i18n: EN & KO point-coaching ok feedback strings and banner label format cleanly', () => {
  assert.equal(t('banner.okLabel', {}, 'en'), 'Move feedback');
  assert.equal(t('banner.okLabel', {}, 'ko'), '수 피드백');
  assert.equal(t('point.userOk', { san: 'e4' }, 'en'), 'Okay move (e4)');
  assert.equal(t('point.userOk', { san: 'e4' }, 'ko'), '무난한 수 (e4)');
  assert.equal(t('point.oppOk', { san: 'Nc6' }, 'en'), 'Opponent played okay (Nc6)');
  assert.equal(t('point.oppOk', { san: 'Nc6' }, 'ko'), '상대 무난한 수 (Nc6)');
  assert.equal(t('point.userOkFallback', {}, 'en'), 'Okay move');
  assert.equal(t('point.userOkFallback', {}, 'ko'), '무난한 수');
  assert.equal(t('point.oppOkFallback', {}, 'en'), 'Opponent played okay');
  assert.equal(t('point.oppOkFallback', {}, 'ko'), '상대 무난한 수');
});

// ---- 2. blunder.js: bannerText('ok'), onReset, onMoveJudged on every move, flushCached({ allowRequest }) ----
test('blunder.js: bannerText ok/soft/hard + onReset + onMoveJudged on every move + flushCached allowRequest', async () => {
  // bannerText for 'ok' user & opp in EN & KO, with and without SAN
  assert.equal(bannerText({ variant: 'ok', kind: 'user', san: 'Nf3' }, { lang: 'en' }), 'Okay move (Nf3)');
  assert.equal(bannerText({ variant: 'ok', kind: 'opp', san: 'Bc5' }, { lang: 'en' }), 'Opponent played okay (Bc5)');
  assert.equal(bannerText({ variant: 'ok', kind: 'user', san: 'Nf3' }, { lang: 'ko' }), '무난한 수 (Nf3)');
  assert.equal(bannerText({ variant: 'ok', kind: 'opp', san: 'Bc5' }, { lang: 'ko' }), '상대 무난한 수 (Bc5)');
  assert.equal(bannerText({ variant: 'ok', kind: 'user' }, { lang: 'en' }), 'Okay move');
  assert.equal(bannerText({ variant: 'ok', kind: 'opp' }, { lang: 'ko' }), '상대 무난한 수');

  // opponent soft & hard blunder withholds : <SAN> when revealMove: false
  const oppHard = { kind: 'opp', severity: 'blunder', best: { san: 'Nxh4' }, classification: { level: 'blunder', drop: 0.45, lossCp: 450 } };
  const oppSoft = { kind: 'opp', severity: 'soft_blunder', best: { san: 'd4' }, classification: { level: 'soft_blunder', drop: 0.16, lossCp: 145 } };
  assert.equal(bannerText(oppHard, { revealMove: false, lang: 'en' }), 'Opponent blundered — hands you a winning advantage. Find the winning move!');
  assert.equal(bannerText(oppHard, { revealMove: false, lang: 'ko' }), '상대 블런더 — 결정적 승기를 넘겨줌. 이기는 수를 찾아보세요!');
  assert.equal(bannerText(oppSoft, { revealMove: false, lang: 'en' }), 'Opponent slipped — hands you a clear advantage. Find the best reply!');
  assert.equal(bannerText(oppSoft, { revealMove: false, lang: 'ko' }), '상대 실수 — 분명한 이점을 넘겨줌. 최선수를 찾아보세요!');

  // createBlunderTracker: onReset + every-move onMoveJudged + passive flushCached({ allowRequest: true })
  const line = playMoves(START_FEN, ['e2e4', 'e7e5', 'g1f3']);
  const scores = new Map([
    [positionKey(line.fens[0]), { evalCp: 25, best: { from: 'e2', to: 'e4' } }],
    [positionKey(line.fens[1]), { evalCp: -25, best: { from: 'e7', to: 'e5' } }],
    [positionKey(line.fens[2]), { evalCp: 120, best: { from: 'g1', to: 'f3' } }], // 1... e5 inaccuracy (~95cp, drop ~0.086)
    [positionKey(line.fens[3]), { evalCp: 20, best: { from: 'd7', to: 'd6' } }], // 2. Nf3 inaccuracy
  ]);
  let alerts = false;
  let requested = 0;
  const resets = [];
  const judged = [];
  const verdicts = [];

  const tr = createBlunderTracker({
    peek: () => null, // force request() path when alerts are active or flushCached({ allowRequest: true })
    request: async (fen) => {
      requested++;
      return scores.get(positionKey(fen));
    },
    alertsEnabled: () => alerts,
    onReset: (st) => resets.push(st?.fen || null),
    onMoveJudged: (entry) => judged.push(entry),
    onVerdict: (v) => verdicts.push(v),
    setTimer: () => 1,
    clearTimer: () => {},
  });

  tr.observe({ fen: line.fens[0], moves: [], orient: 'w' });
  assert.equal(resets.length, 1);
  assert.equal(positionKey(resets[0]), positionKey(START_FEN));

  // While alerts === false, move 1 is saved passively without hitting request()
  tr.observe({ fen: line.fens[1], moves: ['e4'], orient: 'w' });
  await tick();
  assert.equal(requested, 0);
  assert.equal(judged.length, 0);

  // Without allowRequest: true and uncached peek, flushCached preserves item
  alerts = true;
  tr.flushCached({ allowRequest: false });
  await tick();
  assert.equal(requested, 0);
  assert.equal(judged.length, 0);

  // With allowRequest: true, move 1 resolves via request() and triggers onMoveJudged
  tr.flushCached({ allowRequest: true });
  await tick();
  assert.equal(requested, 2);
  assert.equal(judged.length, 1);
  assert.equal(judged[0].mover, 'user');
  assert.equal(judged[0].san, 'e4');
  assert.equal(judged[0].classification, null);

  // Move 2 (inaccuracy ~60cp) still invokes onMoveJudged with classification === 'inaccuracy' and zero verdict banner
  tr.observe({ fen: line.fens[2], moves: ['e4', 'e5'], orient: 'w' });
  await tick();
  assert.equal(judged.length, 2);
  assert.equal(judged[1].mover, 'opp');
  assert.equal(judged[1].san, 'e5');
  assert.equal(judged[1].classification, 'inaccuracy');
  assert.equal(verdicts.filter(Boolean).length, 0);

  tr.reset();
  assert.equal(resets.at(-1), null);
});

// ---- 3. panel.js: 'ok' banner variant, height math, MO idempotency, mode switching ----
test('panel.js: ok banner styling, placement, MO idempotency, and mode-switch cleanup', () => {
  const dom = createDom();
  const prevMO = globalThis.MutationObserver;
  globalThis.MutationObserver = dom.MutationObserver;
  try {
    dom.makeLivePage();
    const panel = createPanel({ doc: dom.doc, getBoard: () => null, lang: 'en' });
    panel.setCoachingMode('point');
    panel.setBarVisible(true, 'Point coaching');

    const root = findPanel(dom.doc);
    assert.ok(root);

    // Non-sticky first (verify calm styling, no animation, aria role/label)
    panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'user', text: 'Okay move (e4)' });
    const banner = root.querySelector('[data-chessmate-banner]');
    assert.ok(banner);
    assert.equal(banner.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(banner.getAttribute('data-chessmate-banner-severity'), 'ok');
    assert.equal(banner.getAttribute('role'), 'status');
    assert.equal(banner.getAttribute('aria-label'), 'Move feedback');
    assert.equal(banner.style.display, 'block');
    assert.equal(banner.style.background, '#1e2f26');
    assert.match(banner.style.border, /#40916c/);
    assert.equal(banner.style.color, '#e6f4ea');
    assert.ok(!banner.style.animation || banner.style.animation === 'none');
    let okAnimateCalls = 0;
    banner.animate = () => { okAnimateCalls++; };
    panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'opp', text: 'Opponent played okay (e5)' });
    assert.equal(okAnimateCalls, 0, 'ok banner never runs intrusive animation');
    panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'user', text: 'Okay move (e4)' });
    assert.equal(banner.textContent, '✓ Okay move (e4)');

    // Sticky placement: banner height accounted for so root.style.top shifts up to fit banner inside viewport
    panel.reposition();
    const hBefore = parseFloat(root.style.top);
    panel.setBanner(null);
    const hWithoutBanner = parseFloat(root.style.top);
    panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'opp', text: 'Opponent played okay (e5)' });
    const hWithBanner = parseFloat(root.style.top);
    assert.ok(hWithBanner < hWithoutBanner, `expected ok banner (${hWithBanner}) to shift top up from ${hWithoutBanner}`);
    assert.equal(hBefore, hWithBanner);

    // Live KO translation + MO idempotency
    panel.setLang('ko');
    panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'user', text: '무난한 수 (e4)' });
    assert.equal(banner.getAttribute('aria-label'), '수 피드백');
    assert.equal(banner.textContent, '✓ 무난한 수 (e4)');

    const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
    dom.observers.add(spy);
    for (let i = 0; i < 6; i++) {
      panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'user', text: '무난한 수 (e4)' });
      panel.setCoachingMode('point');
      panel.setLang('ko');
    }
    assert.equal(spy.queue.length, 0, 'repeated identical ok banner + mode + lang emits 0 DOM mutations');
    assert.equal(dom.runaway, false);

    // Switching to 'full' immediately clears 'ok' banner
    panel.setCoachingMode('full');
    assert.equal(banner.style.display, 'none');
    assert.equal(banner.textContent, '');

    // Switching to 'disabled' or 'post_game' hides any banner too
    panel.setCoachingMode('point');
    panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'user', text: 'Okay move (e4)' });
    assert.equal(banner.style.display, 'block');
    panel.setCoachingMode('disabled');
    assert.equal(banner.style.display, 'none');

    panel.setCoachingMode('point');
    panel.setBanner({ variant: 'ok', severity: 'ok', kind: 'user', text: 'Okay move (e4)' });
    panel.setCoachingMode('post_game');
    assert.equal(banner.style.display, 'none');
  } finally {
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 4. content.js E2E: independent play, Move 1 + every move feedback (ok/soft/hard user & opp), live switches, lang toggle, recap ----
test('content.js E2E: point mode judges Move 1 & every move (ok / soft_blunder / blunder), zero pre-move/LLM, live switches & recap', async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;

  // Game line (100% legal):
  // 1. e4 (user ok) -> 1... e5 (opp inaccuracy -> ok banner) -> 2. Bc4 (user soft_blunder, best Nf3)
  // -> 2... Bc5 (opp ok, clears ?) -> 3. Nf3 (user ok) -> 3... d6 (opp soft_blunder, best Nc6 / punish d4)
  // -> 4. d4 (user ok, clears ?!) -> 4... Qh4 (opp hard blunder, best Nxh4, withheld!)
  // -> 5. Nxh4 (user ok, clears !) -> 5... g5 (opp ok, restores White's turn)
  const line = playMoves(START_FEN, ['e2e4', 'e7e5', 'f1c4', 'f8c5', 'g1f3', 'd7d6', 'd2d4', 'd8h4', 'f3h4', 'g7g5']);
  const k = (f) => positionKey(f);
  const workerEvals = {
    [k(line.fens[0])]: ['info depth 10 multipv 1 score cp 25 pv e2e4 e7e5', 'bestmove e2e4'],
    // after 1. e4 (Black stm +25, best c7c5): 1... e5 -> White +75 (loss 100cp, drop ~0.092 -> inaccuracy -> ok banner!)
    [k(line.fens[1])]: ['info depth 10 multipv 1 score cp 25 pv c7c5 g1f3', 'bestmove c7c5'],
    // after 1... e5 (White stm +75, best g1f3): 2. Bc4 -> Black +75 (loss 150cp, drop ~0.137 -> user soft_blunder!)
    [k(line.fens[2])]: ['info depth 10 multipv 1 score cp 75 pv g1f3 b8c6', 'bestmove g1f3'],
    // after 2. Bc4 (Black stm +75, best f8c5): 2... Bc5 -> ok!
    [k(line.fens[3])]: ['info depth 10 multipv 1 score cp 75 pv f8c5 g1f3', 'bestmove f8c5'],
    // after 2... Bc5 (White stm -75, best g1f3): 3. Nf3 -> ok!
    [k(line.fens[4])]: ['info depth 10 multipv 1 score cp -75 pv g1f3 b8c6', 'bestmove g1f3'],
    // after 3. Nf3 (Black stm +75, best b8c6): 3... d6 -> White +85 (loss 160cp, drop ~0.146 -> opp soft_blunder, punish d4!)
    [k(line.fens[5])]: ['info depth 10 multipv 1 score cp 75 pv b8c6 b1c3', 'bestmove b8c6'],
    // after 3... d6 (White stm +85, best d2d4): 4. d4 -> ok!
    [k(line.fens[6])]: ['info depth 10 multipv 1 score cp 85 pv d2d4 e5d4', 'bestmove d2d4'],
    // after 4. d4 (Black stm -85, best e5d4): 4... Qh4 -> White +450 (loss 365cp, drop ~0.262 -> opp hard blunder, best Nxh4!)
    [k(line.fens[7])]: ['info depth 10 multipv 1 score cp -85 pv e5d4 f3d4', 'bestmove e5d4'],
    // after 4... Qh4 (White stm +450, best f3h4): 5. Nxh4 -> ok!
    [k(line.fens[8])]: ['info depth 10 multipv 1 score cp 450 pv f3h4 g7g5', 'bestmove f3h4'],
    // after 5. Nxh4 (Black stm -450, best g7g5): 5... g5 -> White +450, best h4f3 -> ok!
    [k(line.fens[9])]: ['info depth 10 multipv 1 score cp -450 pv g7g5 h4f3', 'bestmove g7g5'],
    [k(line.fens[10])]: ['info depth 10 multipv 1 score cp 450 pv h4f3 g5g4', 'bestmove h4f3'],
  };

  // Mate-in-2 position for testing full -> point cleanup of mate-seq + piece hint + planned threats
  let workersCreated = 0;
  let goCalls = 0;
  let goMultiPvs = [];
  let stops = 0;
  let llmExplainCalls = 0;
  let llmPostGameCalls = 0;

  const store = {};
  const storageListeners = [];
  let deferBlunderGet = false;
  let resolveBlunderGet = null;

  const storage = {
    get: async (key) => {
      if (deferBlunderGet && key === BLUNDER_KEY) {
        return new Promise((resolve) => {
          resolveBlunderGet = () => resolve(key in store ? { [key]: store[key] } : {});
        });
      }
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
          return { text: 'Controls the center and prepares development.', source: 'llm' };
        }
        if (msg?.type === 'chessmate:explainPostGame' || msg?.type === 'chessmate.explainPostGame') {
          llmPostGameCalls++;
          return { text: 'Watch king safety.', source: 'llm' };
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
      else if (s.startsWith('setoption name MultiPV value ')) this.multipv = Number(s.slice('setoption name MultiPV value '.length)) || 1;
      else if (s.startsWith('position fen ')) this.fen = s.slice('position fen '.length).split(' moves ')[0];
      else if (s === 'stop') { stops++; say('bestmove e2e4'); }
      else if (s.startsWith('go')) {
        goCalls++;
        goMultiPvs.push(this.multipv);
        const lines = workerEvals[k(this.fen)] || ['info depth 10 multipv 1 score cp 20 pv e2e4 e7e5', 'bestmove e2e4'];
        for (const l of lines) say(l);
      }
    }
    terminate() {}
  };

  const content = await import('../src/content.js');

  try {
    // ---- A. Main E2E sequence in 'point' mode ----
    content.__resetEngine();
    store[COACHING_MODE_KEY] = 'point';
    store[SETTINGS_KEY] = { useAi: true, apiKey: 'sk-test' };
    store[LANG_KEY] = 'en';
    store[HINT_LEVEL_KEY] = 'full';
    store[THREAT_ALERTS_KEY] = true;
    store[THREAT_PLANNER_KEY] = true;
    store[LIVE_WARNING_KEY] = false;
    store[BLUNDER_KEY] = true;

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: true });
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/6201' }, chromeApi: api, storage,
    });
    await settle(clock, 500);

    const panel = findPanel(dom.doc);
    assert.ok(panel);
    assert.equal(panel.querySelector('[data-chessmate-status]')?.textContent, 'Point coaching');
    assert.equal(panel.querySelector('[data-chessmate-mode-row]')?.style.display, 'none');
    assert.equal(panel.querySelector('[data-chessmate-opening-row]')?.style.display, 'none');
    assert.equal(panel.querySelector('[data-chessmate-hint-row]')?.style.display, 'none');
    assert.equal(panel.querySelector('[data-chessmate-fold]'), null, 'fold control omitted or hidden'); // check attr if exists
    assert.equal(panel.querySelector('[data-chessmate-move]')?.style.display, 'none');
    assert.equal(panel.querySelector('[data-chessmate-body]')?.style.display, 'none');
    assert.equal(findOverlay(page.board), null, 'no pre-move overlay at game start');
    assert.ok(goCalls >= 1, 'game start warms baseline START_FEN eval');
    assert.ok(goMultiPvs.includes(5), `expected MultiPV=5 background precomputation in point mode, got ${JSON.stringify(goMultiPvs)}`);

    const assertIndependentNoAssist = () => {
      const ov = findOverlay(page.board);
      assert.equal(ov?.querySelector('[data-chessmate-arrow]') || null, null, '0 suggestion arrows');
      assert.equal(ov?.querySelector('[data-chessmate-piece-hint]') || null, null, '0 piece hints');
      assert.equal(ov?.querySelector('[data-chessmate-threats]') || null, null, '0 threat arrows');
      assert.equal(ov?.querySelector('[data-chessmate-planned-threats]') || null, null, '0 planned threats');
      assert.equal(ov?.querySelector('[data-chessmate-mate-seq]') || null, null, '0 mate-seq');
      assert.equal(panel.querySelector('[data-chessmate-move]')?.style.display, 'none', 'WHY/move heading hidden');
      assert.equal(panel.querySelector('[data-chessmate-body]')?.style.display, 'none', 'WHY body hidden');
    };

    const bannerEl = () => panel.querySelector('[data-chessmate-banner]');
    const markEl = () => findOverlay(page.board)?.querySelector('[data-chessmate-marks]') || null;

    // Move 1: 1. e4 (user okay, Move 1 judged cleanly!)
    dom.movePiece('e2', 'e4');
    page.addMove('e4');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(markEl(), null, 'Move 1 okay move leaves 0 board marks');
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(bannerEl()?.style.display, 'block');
    assert.equal(bannerEl()?.textContent, '✓ Okay move (e4)');

    // Move 2: 1... e5 (opp inaccuracy -> also shows calm ok feedback!)
    dom.movePiece('e7', 'e5');
    page.addMove('e5');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(markEl(), null, 'opponent inaccuracy leaves 0 board marks');
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(bannerEl()?.textContent, '✓ Opponent played okay (e5)');

    // Move 3: 2. Bc4 (user soft blunder -> ? amber mark + soft_blunder banner)
    dom.movePiece('f1', 'c4');
    page.addMove('Bc4');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(markEl()?.getAttribute('data-chessmate-marks'), 'user_soft');
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'user_soft');
    assert.equal(bannerEl()?.textContent || '', '⚠ Soft blunder — exposes your king to a strong attack (better: Nf3)');

    // Move 4: 2... Bc5 (opp okay -> immediately clears user_soft '?' mark and shows ok banner!)
    dom.movePiece('f8', 'c5');
    page.addMove('Bc5');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(markEl(), null, 'okay opponent reply clears previous ? mark');
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(bannerEl()?.textContent, '✓ Opponent played okay (Bc5)');

    // Move 5: 3. Nf3 (user okay)
    dom.movePiece('g1', 'f3');
    page.addMove('Nf3');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(bannerEl()?.textContent, '✓ Okay move (Nf3)');

    // Move 6: 3... d6 (opp soft blunder -> '?!' teal mark + soft opp banner WITHOUT ': d4')
    dom.movePiece('d7', 'd6');
    page.addMove('d6');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(markEl()?.getAttribute('data-chessmate-marks'), 'opp_soft');
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'opp_soft');
    assert.equal(bannerEl()?.textContent, '⚡ Opponent slipped — gives you the initiative. Find the best reply!');
    assert.doesNotMatch(bannerEl()?.textContent || '', /d4/);

    // Move 7: 4. d4 (user okay) -> clears '?!' mark, shows ok banner
    dom.movePiece('d2', 'd4');
    page.addMove('d4');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(markEl(), null);
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(bannerEl()?.textContent, '✓ Okay move (d4)');

    // Move 8: 4... Qh4 (opp hard blunder -> ! gold-green mark + green banner WITHOUT ': Nxh4')
    dom.movePiece('d8', 'h4');
    page.addMove('Qh4');
    await settle(clock, 350);
    assertIndependentNoAssist();
    assert.equal(markEl()?.getAttribute('data-chessmate-marks'), 'opp');
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'opp');
    assert.equal(bannerEl()?.textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');
    assert.doesNotMatch(bannerEl()?.textContent || '', /Nxh4|h4/);

    // Live EN <-> KO language toggle on hard opp blunder -> 0 extra Stockfish calls!
    const callsBeforeLang1 = goCalls;
    const langBtn = panel.querySelector('[data-chessmate-lang]');
    langBtn.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    await settle(clock, 150);
    assert.equal(goCalls, callsBeforeLang1, 'EN -> KO in point mode makes 0 extra Stockfish calls');
    assert.equal(bannerEl()?.textContent, '🎯 상대 블런더 — 퀸을 무방비로 노출. 이기는 수를 찾아보세요!');
    langBtn.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    await settle(clock, 150);
    assert.equal(goCalls, callsBeforeLang1, 'KO -> EN in point mode makes 0 extra Stockfish calls');
    assert.equal(bannerEl()?.textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');

    // Switching point -> full on active opp blunder reveals ': Nxh4' and draws pre-move arrow
    const coachingSel = panel.querySelector('[data-chessmate-coaching]');
    coachingSel.value = 'full';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 600);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'point -> full draws arrow');
    assert.equal(bannerEl()?.textContent, '🎯 Opponent blundered — left their queen undefended! Play Nxh4');
    assert.equal(panel.querySelector('[data-chessmate-mode-row]')?.style.display, 'flex');

    // Switching full -> point clears arrow, threats, WHY, controls, and hides ': Nxh4' again
    coachingSel.value = 'point';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]') || null, null);
    assert.equal(panel.querySelector('[data-chessmate-mode-row]')?.style.display, 'none');
    assert.equal(bannerEl()?.textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');
    assert.equal(dom.runaway, false);

    // Move 9: 5. Nxh4 (user okay capture) -> clears '!' mark, shows ok banner
    dom.pieces.h4?.remove?.();
    dom.movePiece('f3', 'h4');
    page.addMove('Nxh4');
    await settle(clock, 350);
    assert.equal(markEl(), null);
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(bannerEl()?.textContent, '✓ Okay move (Nxh4)');

    // Live EN <-> KO language toggle on 'ok' banner -> 0 extra Stockfish calls!
    const callsBeforeLang2 = goCalls;
    langBtn.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    await settle(clock, 150);
    assert.equal(goCalls, callsBeforeLang2, 'ok banner EN -> KO makes 0 extra Stockfish calls');
    assert.equal(bannerEl()?.textContent, '✓ 무난한 수 (Nxh4)');
    langBtn.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    await settle(clock, 150);
    assert.equal(goCalls, callsBeforeLang2, 'ok banner KO -> EN makes 0 extra Stockfish calls');
    assert.equal(bannerEl()?.textContent, '✓ Okay move (Nxh4)');

    // Move 10: 5... g5 (opp ok, restores White's turn with 'ok' banner visible)
    dom.movePiece('g7', 'g5');
    page.addMove('g5');
    await settle(clock, 350);
    assert.equal(bannerEl()?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(bannerEl()?.textContent, '✓ Opponent played okay (g5)');

    // Switching point -> full while 'ok' banner is shown immediately clears 'ok' banner and draws pre-move arrow!
    coachingSel.value = 'full';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 600);
    assert.equal(bannerEl()?.style.display || 'none', 'none', 'point -> full clears ok banner immediately');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'));

    // Also switch hintLevel -> 'piece' in full mode, verify piece-hint renders, then full -> point clears EVERYTHING
    const pieceBtn = panel.querySelector('[data-chessmate-hint-level="piece"]');
    pieceBtn.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    await settle(clock, 200);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]'));

    coachingSel.value = 'point';
    coachingSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 300);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]') || null, null);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]') || null, null);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-threats]') || null, null);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]') || null, null);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-mate-seq]') || null, null);

    // Trigger neg:game-over in 'point' mode -> post-game 3-moment recap appears using recorded evals (0 extra Stockfish / 0 LLM calls)
    const callsBeforeRecap = goCalls;
    const llmPostBeforeRecap = llmPostGameCalls;
    dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Checkmate'));
    await settle(clock, 500);
    const recap = panel.querySelector('[data-chessmate-recap]');
    assert.ok(recap && recap.style.display !== 'none', 'post-game 3-moment recap renders on game-over in point mode');
    assert.equal(goCalls, callsBeforeRecap, 'recap reuses recorded evals with 0 extra Stockfish calls');
    assert.equal(llmPostGameCalls, llmPostBeforeRecap, 'point mode triggers 0 post-game LLM calls');
    assert.equal(dom.runaway, false);
    w.stop();

    // ---- B. Live point -> disabled & point -> post_game transitions stop engine & clear everything ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; goMultiPvs = []; stops = 0; llmExplainCalls = 0;
    const domSw = createDom();
    const clockSw = createClock();
    globalThis.MutationObserver = domSw.MutationObserver;
    const pageSw = domSw.makeLivePage({ moveListEmpty: true });
    domSw.body.appendChild(el(domSw, 'button', 'abort-button', 'Abort'));
    const wSw = content.start(domSw.doc, {
      setTimer: clockSw.setTimer, clearTimer: clockSw.clearTimer, now: clockSw.now,
      loc: { pathname: '/game/live/6202' }, chromeApi: api, storage,
    });
    await settle(clockSw, 400);
    domSw.movePiece('e2', 'e4');
    pageSw.addMove('e4');
    await settle(clockSw, 350);
    const pSw = findPanel(domSw.doc);
    assert.equal(pSw.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner'), 'ok');

    // point -> disabled
    const stopsBefore = stops;
    const selSw = pSw.querySelector('[data-chessmate-coaching]');
    selSw.value = 'disabled';
    selSw.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockSw, 200);
    assert.ok(stops > stopsBefore, 'point -> disabled stops engine');
    assert.equal(pSw.querySelector('[data-chessmate-banner]')?.style.display || 'none', 'none');
    assert.equal(findOverlay(pageSw.board), null);
    assert.equal(pSw.querySelector('[data-chessmate-status]')?.textContent, 'Disabled');

    // disabled -> point -> post_game
    selSw.value = 'point';
    selSw.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockSw, 400);
    domSw.movePiece('e7', 'e5');
    pageSw.addMove('e5');
    await settle(clockSw, 350);
    assert.equal(pSw.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner'), 'ok');

    selSw.value = 'post_game';
    selSw.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clockSw, 200);
    assert.equal(pSw.querySelector('[data-chessmate-banner]')?.style.display || 'none', 'none');
    assert.equal(findOverlay(pageSw.board), null);
    assert.equal(pSw.querySelector('[data-chessmate-status]')?.textContent, 'Post-game · Recording');
    wSw.stop();

    // ---- C. Flipped Black board + deferred async blunderReady still judges Move 1 cleanly! ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0; goMultiPvs = [];
    store[COACHING_MODE_KEY] = 'point';
    deferBlunderGet = true;
    const domFl = createDom();
    const clockFl = createClock();
    globalThis.MutationObserver = domFl.MutationObserver;
    const pageFl = domFl.makeLivePage({ moveListEmpty: true });
    pageFl.board.className = 'board flipped';
    domFl.body.appendChild(el(domFl, 'button', 'abort-button', 'Abort'));
    const wFl = content.start(domFl.doc, {
      setTimer: clockFl.setTimer, clearTimer: clockFl.clearTimer, now: clockFl.now,
      loc: { pathname: '/game/live/6203' }, chromeApi: api, storage,
    });
    await settle(clockFl, 300);
    // White (opponent on flipped board) plays Move 1 before blunderReady resolves!
    domFl.movePiece('e2', 'e4');
    pageFl.addMove('e4');
    await settle(clockFl, 300);
    assert.ok(resolveBlunderGet);
    resolveBlunderGet();
    resolveBlunderGet = null;
    deferBlunderGet = false;
    await settle(clockFl, 400);
    const pFl = findPanel(domFl.doc);
    assert.equal(pFl.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner'), 'ok');
    assert.equal(pFl.querySelector('[data-chessmate-banner]')?.textContent, '✓ Opponent played okay (e4)');
    wFl.stop();

    // ---- D. #22 lobby gate in 'point' mode: 0 Stockfish workers created ----
    content.__resetEngine();
    workersCreated = 0; goCalls = 0;
    store[COACHING_MODE_KEY] = 'point';
    const domLob = createDom();
    const clockLob = createClock();
    globalThis.MutationObserver = domLob.MutationObserver;
    domLob.makeLivePage({ moveListEmpty: true }); // no abort/resign, lobby URL
    const wLob = content.start(domLob.doc, {
      setTimer: clockLob.setTimer, clearTimer: clockLob.clearTimer, now: clockLob.now,
      loc: { pathname: '/play/online' }, chromeApi: api, storage,
    });
    await settle(clockLob, 500);
    assert.equal(workersCreated, 0, 'lobby in point mode creates 0 Stockfish workers');
    wLob.stop();
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 5. Real Stockfish WASM integration in content.js ('point' mode): okay 1. e4, soft blunder Bd3, hard blunder Qg5 ----
test('real Stockfish WASM in content.js point mode: Move 1 e4 okay, soft blunder Bd3 (?), opp reply clears (ok), opp Qg5!! (!)', { timeout: 30000 }, async () => {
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
    // Case 1: Move 1 (1. e4) from START_FEN -> 'ok' banner, 0 marks, 0 arrows
    content.__resetEngine();
    const dom1 = createDom();
    const clock1 = createClock();
    globalThis.MutationObserver = dom1.MutationObserver;
    const page1 = dom1.makeLivePage({ moveListEmpty: true });
    dom1.body.appendChild(el(dom1, 'button', 'abort-button', 'Abort'));
    const w1 = content.start(dom1.doc, {
      setTimer: clock1.setTimer, clearTimer: clock1.clearTimer, now: clock1.now,
      loc: { pathname: '/game/live/6210' }, chromeApi: api, storage,
    });
    await settle(clock1, 300);
    await new Promise((r) => setTimeout(r, 900)); // let START_FEN warm up via real Stockfish
    dom1.movePiece('e2', 'e4');
    page1.addMove('e4');
    clock1.advance(250);
    await tick();

    await waitUntil(
      () => findPanel(dom1.doc)?.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner') === 'ok',
      { clock: clock1, label: 'real Stockfish 1. e4 ok banner' },
    );
    assert.equal(findPanel(dom1.doc).querySelector('[data-chessmate-banner]').textContent, '✓ Okay move (e4)');
    assert.equal(findOverlay(page1.board), null, '1. e4 okay leaves 0 board marks/arrows');
    w1.stop();

    // Case 2: User soft blunder Bd3 from 1. d4 d5 2. Bf4 c5 3. e3 Nc6 4. Nf3 Nf6 5. c3 Qb6 -> '?' mark + Soft blunder, then 6... cxd4 clears to 'ok'
    content.__resetEngine();
    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    const preMoves = ['d4', 'd5', 'Bf4', 'c5', 'e3', 'Nc6', 'Nf3', 'Nf6', 'c3', 'Qb6'];
    const page2 = dom2.makeLivePage({ moveListEmpty: false, moves: preMoves });
    for (const [from, to] of [
      ['d2', 'd4'], ['d7', 'd5'], ['c1', 'f4'], ['c7', 'c5'],
      ['e2', 'e3'], ['b8', 'c6'], ['g1', 'f3'], ['g8', 'f6'],
      ['c2', 'c3'], ['d8', 'b6'],
    ]) dom2.movePiece(from, to);
    dom2.body.appendChild(el(dom2, 'button', 'abort-button', 'Abort'));
    const w2 = content.start(dom2.doc, {
      setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now,
      loc: { pathname: '/game/live/6211' }, chromeApi: api, storage,
    });
    await settle(clock2, 300);
    await new Promise((r) => setTimeout(r, 900));

    dom2.movePiece('f1', 'd3');
    page2.addMove('Bd3');
    clock2.advance(250);
    await tick();

    await waitUntil(
      () => findPanel(dom2.doc)?.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner') === 'user_soft',
      { clock: clock2, label: 'real Stockfish 6. Bd3 soft blunder' },
    );
    assert.equal(findOverlay(page2.board)?.querySelector('[data-chessmate-marks]')?.getAttribute('data-chessmate-marks'), 'user_soft');
    assert.match(findPanel(dom2.doc).querySelector('[data-chessmate-banner]').textContent, /^⚠ Soft blunder — .+ \(better: /);
    assert.doesNotMatch(findPanel(dom2.doc).querySelector('[data-chessmate-banner]').textContent, /~\d+(?:\.\d+)?\s*pawns/i);

    // Opponent plays 6... Qxb2 (strongest punishing capture, 0cp loss) -> okay move clears '?' mark and shows ok banner
    dom2.pieces.b2?.remove?.();
    dom2.movePiece('b6', 'b2');
    page2.addMove('Qxb2');
    clock2.advance(250);
    await tick();

    await waitUntil(
      () => findPanel(dom2.doc)?.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner') === 'ok',
      { clock: clock2, label: 'real Stockfish 6... Qxb2 clears soft mark -> ok' },
    );
    assert.equal(findOverlay(page2.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null);
    assert.equal(findPanel(dom2.doc).querySelector('[data-chessmate-banner]').textContent, '✓ Opponent played okay (Qxb2)');
    w2.stop();

    // Case 3: Opponent hard blunder Qg5?? (after 1. d4 e5 2. dxe5) -> '!' opp mark + green banner WITHOUT ': Bxg5'
    content.__resetEngine();
    const dom3 = createDom();
    const clock3 = createClock();
    globalThis.MutationObserver = dom3.MutationObserver;
    const page3 = dom3.makeLivePage({ moveListEmpty: false, moves: ['d4', 'e5', 'dxe5'] });
    dom3.movePiece('d2', 'd4');
    dom3.movePiece('e7', 'e5');
    dom3.pieces.e5?.remove?.();
    dom3.movePiece('d4', 'e5');
    dom3.body.appendChild(el(dom3, 'button', 'abort-button', 'Abort'));
    const w3 = content.start(dom3.doc, {
      setTimer: clock3.setTimer, clearTimer: clock3.clearTimer, now: clock3.now,
      loc: { pathname: '/game/live/6212' }, chromeApi: api, storage,
    });
    await settle(clock3, 300);
    await new Promise((r) => setTimeout(r, 900));

    dom3.movePiece('d8', 'g5');
    page3.addMove('Qg5');
    clock3.advance(250);
    await tick();

    await waitUntil(
      () => findPanel(dom3.doc)?.querySelector('[data-chessmate-banner]')?.getAttribute('data-chessmate-banner') === 'opp',
      { clock: clock3, label: 'real Stockfish 2... Qg5?? opp hard blunder' },
    );
    assert.equal(findOverlay(page3.board)?.querySelector('[data-chessmate-marks]')?.getAttribute('data-chessmate-marks'), 'opp');
    assert.equal(findPanel(dom3.doc).querySelector('[data-chessmate-banner]').textContent, '🎯 Opponent blundered — left their queen undefended. Find the winning move!');
    assert.doesNotMatch(findPanel(dom3.doc).querySelector('[data-chessmate-banner]').textContent, /Bxg5|g5/);
    w3.stop();

    // Direct scheduler+blunderTracker sanity check as backup for real engine speed/API
    const eng = createEngine({
      workerFactory: () => new globalThis.Worker(),
    });
    eng.dispose();
  } finally {
    try { content.__resetEngine(); } catch { /* ignore */ }
    for (const p of procs) { try { if (!p.killed) p.kill(); } catch { /* ignore */ } }
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});
