// M7.2 (issue #75): Alternative move appraisal — unit, content.js integration, and real Stockfish WASM tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../src/i18n.js';
import { bannerText, appraiseAlternativeMove, createBlunderTracker, BLUNDER_KEY } from '../src/blunder.js';
import { createPanel } from '../src/panel.js';
import { COACHING_MODE_KEY, DEFAULT_COACHING_MODE } from '../src/feedback.js';
import { MODE_KEY, DEFAULT_MODE } from '../src/modes.js';
import { OPENING_KEY } from '../src/openings.js';
import { applyMove, legalMoves, positionKey, sanOf } from '../src/san.js';
import { findOverlay } from '../src/overlay.js';
import { createDom, createClock, tick } from './fakedom.js';
import { realEngine } from './sf-helper.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

async function settle(clock, ms = 800, step = 40) {
  for (let i = 0; i < ms; i += step) {
    clock.advance(step);
    await tick();
  }
}

async function waitUntil(clock, pred, { timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    clock.advance(50);
    await new Promise((r) => setTimeout(r, 25));
    await tick();
    if (pred()) return;
  }
  throw new Error('waitUntil timed out');
}

const el = (dom, tag, cls = '', text = '') => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
};

const setupActivePage = (dom, { pathname = '/game/live/7501', flipped = false } = {}) => {
  const page = dom.makeLivePage({ moveListEmpty: true });
  if (flipped) page.board.className = 'board flipped';
  dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
  const playMove = (from, to, san, { capture = false } = {}) => {
    if (capture && dom.pieces[to]) {
      dom.pieces[to].remove();
      delete dom.pieces[to];
    }
    dom.movePiece(from, to);
    page.addMove(san);
  };
  return { ...page, pathname, playMove };
};

const makeStorage = (initial = {}) => {
  const store = { ...initial };
  const listeners = [];
  const storage = {
    get: async (k) => (k in store ? { [k]: store[k] } : {}),
    set: async (o) => { Object.assign(store, o); },
  };
  const api = {
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: { local: storage, onChanged: { addListener: (fn) => listeners.push(fn) } },
  };
  const emit = (changes) => {
    for (const [k, v] of Object.entries(changes)) store[k] = v.newValue;
    for (const fn of listeners) fn(changes, 'local');
  };
  return { store, storage, api, emit };
};

// ---- 1. Unit tests: i18n.js & blunder.js (bannerText, appraiseAlternativeMove, trackerPly) ----
test('i18n.js + blunder.js: EN/KO copy, bannerText, appraiseAlternativeMove & trackerPly', async () => {
  assert.equal(t('banner.altGoodLabel', {}, 'en'), 'Alternative move appraisal');
  assert.equal(t('banner.altInaccuracyLabel', {}, 'en'), 'Alternative move appraisal');
  assert.equal(t('banner.altGoodLabel', {}, 'ko'), '대안 수 평가');
  assert.equal(t('banner.altInaccuracyLabel', {}, 'ko'), '대안 수 평가');

  assert.equal(
    bannerText({ variant: 'alt_good', san: 'd4', bestSan: 'e4' }, { lang: 'en' }),
    'Alternative (d4): strong choice — on par with e4!',
  );
  assert.equal(
    bannerText({ variant: 'alt_good', san: 'd4', bestSan: 'e4' }, { lang: 'ko' }),
    '대안 수 (d4): 좋은 선택 — e4에 버금가는 수입니다!',
  );
  assert.equal(
    bannerText({ variant: 'alt_inaccuracy', san: 'c3', bestSan: 'Bc4' }, { lang: 'en' }),
    'Alternative (c3): playable, slightly less accurate than Bc4.',
  );
  assert.equal(
    bannerText({ variant: 'alt_inaccuracy', san: 'c3', bestSan: 'Bc4' }, { lang: 'ko' }),
    '대안 수 (c3): 둘 만한 수이지만 Bc4보다 정확도가 약간 떨어집니다.',
  );

  // Severity aliases and missing SAN/bestSAN fallbacks
  assert.equal(bannerText({ severity: 'good', san: 'd4' }, { lang: 'en' }), 'Alternative (d4): strong choice!');
  assert.equal(bannerText({ severity: 'good' }, { lang: 'en' }), 'Alternative move: strong choice!');
  assert.equal(bannerText({ severity: 'inaccuracy', san: 'c3' }, { lang: 'ko' }), '대안 수 (c3): 둘 만한 수이지만 정확도가 약간 떨어집니다.');
  assert.equal(bannerText({ severity: 'inaccuracy' }, { lang: 'ko' }), '대안 수: 둘 만한 수이지만 정확도가 약간 떨어집니다.');

  // appraiseAlternativeMove unit cases
  const rec = { uci: 'e2e4', san: 'e4', fen: START_FEN, key: positionKey(START_FEN) };
  const afterD4 = applyMove(START_FEN, 'd2d4');

  // Exact recommended match -> null
  assert.equal(appraiseAlternativeMove({
    mover: 'user', fenBefore: START_FEN, fenAfter: applyMove(START_FEN, 'e2e4'),
    uci: 'e2e4', san: 'e4', classification: null, ply: 1, trackerPly: 1,
  }, rec), null);

  // Opponent move -> null
  assert.equal(appraiseAlternativeMove({
    mover: 'opp', fenBefore: START_FEN, fenAfter: afterD4,
    uci: 'd2d4', san: 'd4', classification: null, ply: 1, trackerPly: 1,
  }, rec), null);

  // Position mismatch -> null
  assert.equal(appraiseAlternativeMove({
    mover: 'user', fenBefore: afterD4, fenAfter: afterD4,
    uci: 'd7d5', san: 'd5', classification: null, ply: 2, trackerPly: 2,
  }, rec), null);

  // Blunder & soft blunder -> null (handled by blunder alerts)
  assert.equal(appraiseAlternativeMove({
    mover: 'user', fenBefore: START_FEN, fenAfter: afterD4,
    uci: 'f2f3', san: 'f3', classification: 'blunder', ply: 1, trackerPly: 1,
  }, rec), null);
  assert.equal(appraiseAlternativeMove({
    mover: 'user', fenBefore: START_FEN, fenAfter: afterD4,
    uci: 'g2g4', san: 'g4', classification: 'soft_blunder', ply: 1, trackerPly: 1,
  }, rec), null);

  // Equal / strong alternative (null)
  const goodApp = appraiseAlternativeMove({
    mover: 'user', fenBefore: START_FEN, fenAfter: afterD4,
    uci: 'd2d4', san: 'd4', bestSan: 'e4', bestUci: 'e2e4',
    classification: null, ply: 1, trackerPly: 1,
  }, rec, { lang: 'en' });
  assert.deepEqual({
    kind: goodApp.kind,
    variant: goodApp.variant,
    severity: goodApp.severity,
    san: goodApp.san,
    bestSan: goodApp.bestSan,
    uci: goodApp.uci,
    bestUci: goodApp.bestUci,
    text: goodApp.text,
  }, {
    kind: 'user',
    variant: 'alt_good',
    severity: 'good',
    san: 'd4',
    bestSan: 'e4',
    uci: 'd2d4',
    bestUci: 'e2e4',
    text: 'Alternative (d4): strong choice — on par with e4!',
  });

  // Non-Orthodox / Opening Book recommendation: compares against recommended.san (e.g. Bc4), NOT entry.bestSan
  const bookRec = { uci: 'f1c4', san: 'Bc4', fen: START_FEN, key: positionKey(START_FEN) };
  const inaccApp = appraiseAlternativeMove({
    mover: 'user', fenBefore: START_FEN, fenAfter: afterD4,
    uci: 'c2c3', san: 'c3', bestSan: 'Nf3', bestUci: 'g1f3',
    classification: 'inaccuracy', ply: 1, trackerPly: 1,
  }, bookRec, { lang: 'ko' });
  assert.equal(inaccApp.variant, 'alt_inaccuracy');
  assert.equal(inaccApp.severity, 'inaccuracy');
  assert.equal(inaccApp.bestSan, 'Bc4');
  assert.equal(inaccApp.text, '대안 수 (c3): 둘 만한 수이지만 Bc4보다 정확도가 약간 떨어집니다.');

  // createBlunderTracker emits trackerPly while preserving gamePly
  const fen1 = applyMove(START_FEN, 'd2d4');
  const fen2 = applyMove(fen1, 'd7d5');
  const evals = new Map([
    [positionKey(START_FEN), { best: 'e2e4', evalCp: 30, lines: [{ best: 'e2e4', evalCp: 30 }, { best: 'd2d4', evalCp: 20 }] }],
    [positionKey(fen1), { best: 'd7d5', evalCp: -20, lines: [{ best: 'd7d5', evalCp: -20 }] }],
    [positionKey(fen2), { best: 'c2c4', evalCp: 25 }],
  ]);
  const judged = [];
  const tracker = createBlunderTracker({
    peek: (f) => evals.get(positionKey(f)) || null,
    request: async (f) => evals.get(positionKey(f)) || null,
    enabled: () => true,
    alertsEnabled: () => true,
    onVerdict: () => {},
    onMoveJudged: (e) => judged.push(e),
  });
  tracker.observe({ fen: START_FEN, moves: [], orient: 'w' });
  tracker.observe({ fen: fen1, moves: ['d4'], orient: 'w' });
  await tick();
  tracker.observe({ fen: fen2, moves: ['d4', 'd5'], orient: 'w' });
  await tick();
  assert.equal(judged.length, 2);
  assert.equal(judged[0].trackerPly, 1);
  assert.equal(judged[0].ply, 1);
  assert.equal(judged[1].trackerPly, 2);
  assert.equal(judged[1].ply, 2);
});

// ---- 2. Panel tests: alt_good / alt_inaccuracy visuals, place(), MO idempotency & mode gating ----
test('panel.js: alt_good / alt_inaccuracy styling, aria, place(), EN/KO, MO idempotency & mode isolation', () => {
  const prevMO = globalThis.MutationObserver;
  const dom = createDom();
  globalThis.MutationObserver = dom.MutationObserver;
  try {
    const panel = createPanel({ doc: dom.doc, getBoard: () => null, lang: 'en' });
    panel.setCoachingMode('full');
    panel.setBarVisible(true, 'Ready');
    const root = dom.doc.querySelector('[data-chessmate-panel]');
    assert.ok(root);

    // Initially no banner
    panel.reposition();
    const topWithoutBanner = parseFloat(root.style.top);

    // alt_good variant
    let animCount = 0;
    panel.setBanner({ variant: 'alt_good', san: 'd4', bestSan: 'e4', text: 'Alternative (d4): strong choice — on par with e4!' });
    const banner = root.querySelector('[data-chessmate-banner]');
    assert.ok(banner);
    assert.equal(banner.getAttribute('data-chessmate-banner'), 'alt_good');
    assert.equal(banner.getAttribute('data-chessmate-banner-severity'), 'good');
    assert.equal(banner.getAttribute('role'), 'status');
    assert.equal(banner.getAttribute('aria-label'), 'Alternative move appraisal');
    assert.equal(banner.style.display, 'block');
    assert.equal(banner.style.background, '#193529');
    assert.match(banner.style.border, /#52b788/);
    assert.equal(banner.style.color, '#e6f4ea');
    assert.equal(banner.textContent, '✓ Alternative (d4): strong choice — on par with e4!');
    const topWithGood = parseFloat(root.style.top);
    assert.ok(topWithGood < topWithoutBanner, `expected alt_good banner (${topWithGood}) to shift top up from ${topWithoutBanner}`);

    // MO idempotency & zero re-animation on identical apply
    banner.animate = () => { animCount++; };
    const spy = { queue: [], cb() {}, root: dom.html, opts: { attributes: true, childList: true, characterData: true } };
    dom.observers.add(spy);
    for (let i = 0; i < 6; i++) {
      panel.setBanner({ variant: 'alt_good', text: 'Alternative (d4): strong choice — on par with e4!' });
      panel.setCoachingMode('full');
      panel.setLang('en');
    }
    assert.equal(spy.queue.length, 0, 'repeated identical alt_good banner emits 0 DOM mutations');
    assert.equal(animCount, 0, 'identical alt_good does not re-trigger animation');
    assert.equal(dom.runaway, false);
    dom.observers.delete(spy);

    // alt_inaccuracy variant + live KO
    panel.setLang('ko');
    panel.setBanner({ variant: 'alt_inaccuracy', text: '대안 수 (c3): 둘 만한 수이지만 Bc4보다 정확도가 약간 떨어집니다.' });
    assert.equal(banner.getAttribute('data-chessmate-banner'), 'alt_inaccuracy');
    assert.equal(banner.getAttribute('data-chessmate-banner-severity'), 'inaccuracy');
    assert.equal(banner.getAttribute('aria-label'), '대안 수 평가');
    assert.equal(banner.style.background, '#2c303a');
    assert.match(banner.style.border, /#60a5fa/);
    assert.equal(banner.style.color, '#e2e8f0');
    assert.equal(banner.textContent, '💡 대안 수 (c3): 둘 만한 수이지만 Bc4보다 정확도가 약간 떨어집니다.');
    assert.equal(animCount, 1, 'changing to alt_inaccuracy fades in once');

    // Coaching mode isolation: leaving 'full' clears alt_* immediately; setting alt_* in 'point' stays hidden
    panel.setCoachingMode('point');
    assert.equal(banner.style.display, 'none');
    assert.equal(banner.textContent, '');

    panel.setBanner({ variant: 'alt_good', text: 'Should stay hidden in point mode' });
    assert.equal(banner.style.display, 'none', 'alt_good is not displayed outside full mode');

    panel.setCoachingMode('full');
    panel.setBanner({ variant: 'alt_good', text: 'Alternative (d4): strong choice — on par with e4!' });
    assert.equal(banner.style.display, 'block');
    panel.setCoachingMode('post_game');
    assert.equal(banner.style.display, 'none');

    panel.setCoachingMode('full');
    panel.setBanner({ variant: 'alt_inaccuracy', text: 'Alternative (c3): playable, slightly less accurate than Bc4.' });
    assert.equal(banner.style.display, 'block');
    panel.setCoachingMode('disabled');
    assert.equal(banner.style.display, 'none');
  } finally {
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 3. content.js E2E: cached MultiPV reuse, exact match, low-priority backfill & races, blunders, vibes/book, EN/KO & modes ----
test('content.js E2E: cached MultiPV reuse, exact match suppression, low-priority races, blunders, Vibes/Book & EN/KO', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const fenAfterD4 = applyMove(START_FEN, 'd2d4');
  const fenAfterD4D5 = applyMove(fenAfterD4, 'd7d5');
  const fenAfterC4Exact = applyMove(fenAfterD4D5, 'c2c4');
  const fenAfterE6 = applyMove(fenAfterC4Exact, 'e7e6');
  const fenAfterNc3Inacc = applyMove(fenAfterE6, 'b1c3'); // cached inaccuracy vs Nf3
  const fenAfterNf6 = applyMove(fenAfterNc3Inacc, 'g8f6');
  const fenAfterA3OutOfTop = applyMove(START_FEN, 'a2a3');
  const fenAfterH3Slow = applyMove(START_FEN, 'h2h3');
  const fenAfterH3E5 = applyMove(fenAfterH3Slow, 'e7e5');
  const fenAfterH3E5A3 = applyMove(fenAfterH3E5, 'a2a3');
  const fenAfterSoft = applyMove(fenAfterNf6, 'd1d3');
  const fenAfterBb4 = applyMove(fenAfterSoft, 'f8b4');
  const fenAfterBlunder = applyMove(fenAfterBb4, 'd3g6');

  const analyzeCalls = [];
  let pendingResolvers = [];

  try {
    const evalMap = new Map([
      [positionKey(START_FEN), {
        best: { from: 'e2', to: 'e4', promotion: null },
        evalCp: 30,
        pv: ['e2e4', 'e7e5'],
        lines: [
          { best: { from: 'e2', to: 'e4', promotion: null }, evalCp: 30, pv: ['e2e4', 'e7e5'], multipv: 1 },
          { best: { from: 'd2', to: 'd4', promotion: null }, evalCp: 25, pv: ['d2d4', 'd7d5'], multipv: 2 },
        ],
      }],
      [positionKey(fenAfterD4), {
        best: { from: 'd7', to: 'd5', promotion: null },
        evalCp: -25,
        pv: ['d7d5'],
        lines: [{ best: { from: 'd7', to: 'd5', promotion: null }, evalCp: -25, pv: ['d7d5'], multipv: 1 }],
      }],
      [positionKey(fenAfterD4D5), {
        best: { from: 'c2', to: 'c4', promotion: null },
        evalCp: 30,
        pv: ['c2c4', 'e7e6'],
        lines: [{ best: { from: 'c2', to: 'c4', promotion: null }, evalCp: 30, pv: ['c2c4', 'e7e6'], multipv: 1 }],
      }],
      [positionKey(fenAfterC4Exact), {
        best: { from: 'e7', to: 'e6', promotion: null },
        evalCp: -30,
        pv: ['e7e6'],
        lines: [{ best: { from: 'e7', to: 'e6', promotion: null }, evalCp: -30, pv: ['e7e6'], multipv: 1 }],
      }],
      [positionKey(fenAfterE6), {
        best: { from: 'g1', to: 'f3', promotion: null },
        evalCp: 30,
        pv: ['g1f3', 'g8f6'],
        lines: [
          { best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 30, pv: ['g1f3', 'g8f6'], multipv: 1 },
          // After e6 (30cp), playing Nc3 gives White -65cp -> drop ~0.087, lossCp 95 => 'inaccuracy'
          { best: { from: 'b1', to: 'c3', promotion: null }, evalCp: -65, pv: ['b1c3', 'g8f6'], multipv: 2 },
        ],
      }],
      [positionKey(fenAfterNf6), {
        best: { from: 'c1', to: 'g5', promotion: null },
        evalCp: 30,
        pv: ['c1g5', 'f8b4'],
        lines: [
          { best: { from: 'c1', to: 'g5', promotion: null }, evalCp: 30, pv: ['c1g5', 'f8b4'], multipv: 1 },
          // -120cp vs +30cp => lossCp 150 >= 110, drop ~0.137 >= 0.08 => soft_blunder
          { best: { from: 'd1', to: 'd3', promotion: null }, evalCp: -120, pv: ['d1d3', 'f8b4'], multipv: 2 },
        ],
      }],
      [positionKey(fenAfterBb4), {
        best: { from: 'd3', to: 'd1', promotion: null },
        evalCp: 30,
        pv: ['d3d1'],
        lines: [
          { best: { from: 'd3', to: 'd1', promotion: null }, evalCp: 30, pv: ['d3d1'], multipv: 1 },
          // -320cp vs +30cp => lossCp 350 >= 200, drop ~0.31 >= 0.20 => blunder
          { best: { from: 'd3', to: 'g6', promotion: null }, evalCp: -320, pv: ['d3g6'], multipv: 2 },
        ],
      }],
      [positionKey(fenAfterA3OutOfTop), {
        best: { from: 'e7', to: 'e5', promotion: null },
        evalCp: 65, // Black +65 => White -65 => inaccuracy vs +30cp
        pv: ['e7e5'],
        lines: [{ best: { from: 'e7', to: 'e5', promotion: null }, evalCp: 65, pv: ['e7e5'], multipv: 1 }],
      }],
    ]);

    content.__resetEngine(Promise.resolve({
      analyze: (fen, o) => {
        const key = positionKey(fen);
        analyzeCalls.push({ key, fen, multipv: o?.multipv, movetime: o?.movetime });
        if (key === positionKey(fenAfterH3Slow)) {
          return new Promise((resolve) => pendingResolvers.push(() => resolve({
            best: { from: 'e7', to: 'e5', promotion: null },
            evalCp: -20, // White +20 => good alternative
            pv: ['e7e5'],
            lines: [{ best: { from: 'e7', to: 'e5', promotion: null }, evalCp: -20, pv: ['e7e5'], multipv: 1 }],
          })));
        }
        return Promise.resolve(evalMap.get(key) || { best: { from: 'a7', to: 'a6', promotion: null }, evalCp: 0, pv: [] });
      },
      stop() {},
      dispose() {},
    }));

    assert.equal(DEFAULT_COACHING_MODE, 'full', 'Full overlay remains default Coaching Mode');
    assert.equal(DEFAULT_MODE, 'orthodox', 'Orthodox remains default Play Mode');

    // Part A: Cached MultiPV reuse + opp reply + exact match silence + inaccuracy + soft_blunder + blunder + KO toggle
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const { api, storage, emit } = makeStorage({
      [COACHING_MODE_KEY]: 'full',
      [MODE_KEY]: 'orthodox',
      [BLUNDER_KEY]: true,
    });
    globalThis.chrome = api;
    const page = setupActivePage(dom, { pathname: '/game/live/7501' });
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: page.pathname }, chromeApi: api, storage,
    });

    await settle(clock, 600);
    assert.equal(analyzeCalls.length, 1, 'initial MultiPV turn analysis ran once');
    assert.ok(dom.doc.querySelector('[data-chessmate-move]')?.textContent.includes('e4'), 'Orthodox recommends e4');

    // 1. User plays d4 (in cached MultiPV lines -> 0 multipv=1 blunder backfill calls; opp turn runs bg-opp + ponder)
    const callsBeforeD4 = analyzeCalls.length;
    page.playMove('d2', 'd4', 'd4');
    await settle(clock, 400);
    assert.ok(!analyzeCalls.slice(callsBeforeD4).some((c) => (c.multipv ?? 1) === 1), 'cached MultiPV alt runs 0 blunder backfill calls');
    const b1 = dom.doc.querySelector('[data-chessmate-banner]');
    assert.ok(b1, 'alt_good banner rendered');
    assert.equal(b1.getAttribute('data-chessmate-banner'), 'alt_good');
    assert.equal(b1.getAttribute('data-chessmate-banner-severity'), 'good');
    assert.equal(b1.style.display, 'block');
    assert.equal(b1.textContent, '✓ Alternative (d4): strong choice — on par with e4!');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-marks]') || null, null, 'alt_good draws 0 blunder marks');

    // Live EN -> KO -> EN toggle updates active alt_good banner with 0 engine calls
    const callsBeforeLangAlt = analyzeCalls.length;
    dom.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.equal(b1.textContent, '대안 수 (d4): 좋은 선택 — e4에 버금가는 수입니다!'.replace(/^/, '✓ '));
    assert.equal(b1.getAttribute('aria-label'), '대안 수 평가');
    assert.equal(analyzeCalls.length, callsBeforeLangAlt, 'EN->KO toggle runs 0 Stockfish calls');
    dom.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.equal(b1.textContent, '✓ Alternative (d4): strong choice — on par with e4!');

    // 1... d5 normal opp reply: alt_good stays visible on user turn
    page.playMove('d7', 'd5', 'd5');
    await settle(clock, 500);
    assert.equal(b1.getAttribute('data-chessmate-banner'), 'alt_good');
    assert.equal(b1.style.display, 'block');
    assert.ok(dom.doc.querySelector('[data-chessmate-move]')?.textContent.includes('c4'), 'Move 2 recommends c4');

    // 2. User plays EXACT recommended c4 -> prior alt_good clears immediately, no new appraisal banner!
    page.playMove('c2', 'c4', 'c4');
    await settle(clock, 400);
    assert.equal(b1.style.display, 'none', 'exact recommended move clears prior appraisal and never emits alt banner');
    assert.equal(b1.textContent, '');

    // 2... e6
    page.playMove('e7', 'e6', 'e6');
    await settle(clock, 500);
    assert.ok(dom.doc.querySelector('[data-chessmate-move]')?.textContent.includes('Nf3'), 'Move 3 recommends Nf3');

    // 3. User plays Nc3 (cached inaccuracy in MultiPV=5 -> 0 multipv=1 blunder backfill calls, opp turn runs bg-opp + ponder!)
    const callsBeforeNc3 = analyzeCalls.length;
    page.playMove('b1', 'c3', 'Nc3');
    await settle(clock, 400);
    assert.ok(!analyzeCalls.slice(callsBeforeNc3).some((c) => (c.multipv ?? 1) === 1), 'cached inaccuracy alt runs 0 blunder backfill calls');
    assert.equal(b1.getAttribute('data-chessmate-banner'), 'alt_inaccuracy');
    assert.equal(b1.getAttribute('data-chessmate-banner-severity'), 'inaccuracy');
    assert.equal(b1.style.display, 'block');
    assert.equal(b1.textContent, '💡 Alternative (Nc3): playable, slightly less accurate than Nf3.');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-marks]') || null, null, 'alt_inaccuracy draws 0 blunder marks');

    // Live KO toggle on alt_inaccuracy
    dom.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.equal(b1.textContent, '💡 대안 수 (Nc3): 둘 만한 수이지만 Nf3보다 정확도가 약간 떨어집니다.');
    dom.doc.querySelector('[data-chessmate-lang]').click();
    await tick();

    // 3... Nf6 then 4. Qd3 (soft_blunder in MultiPV) -> amber user_soft banner + ? mark
    page.playMove('g8', 'f6', 'Nf6');
    await settle(clock, 500);
    page.playMove('d1', 'd3', 'Qd3');
    await settle(clock, 400);
    assert.equal(b1.getAttribute('data-chessmate-banner'), 'user_soft', 'soft blunder shows user_soft amber banner');
    assert.ok(b1.textContent.includes('Soft blunder'), 'soft blunder text preserved');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-marks]')?.textContent?.includes('?'), true, '? mark drawn');

    // 4... Bb4 then 5. Qg6 (blunder in MultiPV) -> red user banner + ?? mark
    page.playMove('f8', 'b4', 'Bb4');
    await settle(clock, 500);
    page.playMove('d3', 'g6', 'Qg6');
    await settle(clock, 400);
    assert.equal(b1.getAttribute('data-chessmate-banner'), 'user', 'hard blunder shows red user banner');
    assert.ok(b1.textContent.includes('Blunder —'), 'hard blunder text preserved');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-marks]')?.textContent?.includes('??'), true, '?? mark drawn');

    assert.equal(dom.runaway, false);
    w.stop();

    // Part B: Outside top-5 low-priority eval + fast opponent reply race + next user move staleness
    analyzeCalls.length = 0;
    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const sB = makeStorage({ [COACHING_MODE_KEY]: 'full', [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: true });
    globalThis.chrome = sB.api;
    const pageB = setupActivePage(domB, { pathname: '/game/live/7502' });
    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: pageB.pathname }, chromeApi: sB.api, storage: sB.storage,
    });
    await settle(clockB, 600);
    const beforeA3 = analyzeCalls.length;
    pageB.playMove('a2', 'a3', 'a3');
    await settle(clockB, 500);
    const a3Key = positionKey(fenAfterA3OutOfTop);
    const lowCalls = analyzeCalls.slice(beforeA3).filter((c) => c.key === a3Key);
    assert.equal(lowCalls.length, 1, 'outside-top-5 move runs 1 shared low-priority Stockfish eval on played position');
    assert.ok(lowCalls[0].multipv === 1 || lowCalls[0].multipv === 3);
    assert.equal(lowCalls[0].movetime, 700);
    assert.equal(lowCalls[0].key, a3Key);
    const bB = domB.doc.querySelector('[data-chessmate-banner]');
    assert.equal(bB?.getAttribute('data-chessmate-banner'), 'alt_inaccuracy');
    assert.equal(bB?.textContent, '💡 Alternative (a3): playable, slightly less accurate than e4.');
    assert.equal(domB.runaway, false);
    wB.stop();

    // Part B2: Slow outside-top-5 eval + fast normal opp reply (still shows) vs superseded by Move 2 (discarded)
    pendingResolvers = [];
    const domRace = createDom();
    const clockRace = createClock();
    globalThis.MutationObserver = domRace.MutationObserver;
    const sR = makeStorage({ [COACHING_MODE_KEY]: 'full', [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: true });
    globalThis.chrome = sR.api;
    const pageR = setupActivePage(domRace, { pathname: '/game/live/7503' });
    const wR = content.start(domRace.doc, {
      setTimer: clockRace.setTimer, clearTimer: clockRace.clearTimer, now: clockRace.now,
      loc: { pathname: pageR.pathname }, chromeApi: sR.api, storage: sR.storage,
    });
    await settle(clockRace, 600);
    pageR.playMove('h2', 'h3', 'h3'); // pending slow low-priority eval
    await settle(clockRace, 300);
    assert.equal(pendingResolvers.length, 1, 'slow low-priority eval pending for h3');

    // Opponent plays normal 1... e5 before slow h3 finishes
    pageR.playMove('e7', 'e5', 'e5');
    await settle(clockRace, 400);
    assert.equal(pendingResolvers.length, 1);
    // Slow h3 now resolves: tracker.ply is 2, entry.trackerPly was 1 (diff 1 < 2), no opp blunder occurred -> displays!
    pendingResolvers.shift()();
    await settle(clockRace, 100);
    const bR = domRace.doc.querySelector('[data-chessmate-banner]');
    assert.equal(bR?.getAttribute('data-chessmate-banner'), 'alt_good', 'slow ply-1 alt shows across normal opp ply-2 reply');
    assert.equal(bR?.textContent, '✓ Alternative (h3): strong choice — on par with e4!');

    // Now test superseded by user Move 2: user plays h3 (slow), opp plays e5, user plays a3 before h3 resolves
    wR.stop();
    while (pendingResolvers.length) pendingResolvers.shift()();
    pendingResolvers = [];
    const domRace2 = createDom();
    const clockRace2 = createClock();
    globalThis.MutationObserver = domRace2.MutationObserver;
    const sR2 = makeStorage({ [COACHING_MODE_KEY]: 'full', [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: true });
    globalThis.chrome = sR2.api;
    const pageR2 = setupActivePage(domRace2, { pathname: '/game/live/7504' });
    const wR2 = content.start(domRace2.doc, {
      setTimer: clockRace2.setTimer, clearTimer: clockRace2.clearTimer, now: clockRace2.now,
      loc: { pathname: pageR2.pathname }, chromeApi: sR2.api, storage: sR2.storage,
    });
    await settle(clockRace2, 600);
    pageR2.playMove('h2', 'h3', 'h3');
    await settle(clockRace2, 300);
    pageR2.playMove('e7', 'e5', 'e5');
    await settle(clockRace2, 300);
    pageR2.playMove('a2', 'a3', 'a3');
    await settle(clockRace2, 300);
    // tracker.ply is now 3; slow ply-1 h3 now resolves: diff = 2 >= 2 so it must NOT emit Alternative (h3)!
    pendingResolvers.shift()();
    await settle(clockRace2, 400);
    const bR2 = domRace2.doc.querySelector('[data-chessmate-banner]');
    assert.ok(!bR2 || bR2.style.display === 'none' || !bR2.textContent.includes('Alternative (h3)'), 'stale ply-1 alt (diff >= 2) never emits Alternative (h3)');
    wR2.stop();

    // Part C: Non-Orthodox Vibe / Opening Book bestSAN + Mode isolation + blunderAlerts:false
    const scholarsFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    // Position after 1. e4 e5 2. Nf3 Nc6:
    // - Orthodox engine best = Bb5 (f1b5) (+35cp)
    // - Italian Game Opening Book recommends Bc4 (f1c4) (+30cp)
    evalMap.set(positionKey(scholarsFen), {
      best: { from: 'f1', to: 'b5', promotion: null },
      evalCp: 35,
      pv: ['f1b5', 'a7a6'],
      lines: [
        { best: { from: 'f1', to: 'b5', promotion: null }, evalCp: 35, pv: ['f1b5', 'a7a6'], multipv: 1 },
        { best: { from: 'f1', to: 'c4', promotion: null }, evalCp: 30, pv: ['f1c4', 'f8c5'], multipv: 2 },
      ],
    });
    const domBook = createDom();
    const clockBook = createClock();
    globalThis.MutationObserver = domBook.MutationObserver;
    const sBook = makeStorage({ [COACHING_MODE_KEY]: 'full', [MODE_KEY]: 'orthodox', [OPENING_KEY]: 'italian', [BLUNDER_KEY]: true });
    globalThis.chrome = sBook.api;
    const pageBook = domBook.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3', 'Nc6'] });
    domBook.movePiece('e2', 'e4');
    domBook.movePiece('e7', 'e5');
    domBook.movePiece('g1', 'f3');
    domBook.movePiece('b8', 'c6');
    domBook.body.appendChild(el(domBook, 'button', 'abort-button', 'Abort'));
    const wBook = content.start(domBook.doc, {
      setTimer: clockBook.setTimer, clearTimer: clockBook.clearTimer, now: clockBook.now,
      loc: { pathname: '/game/live/7505' }, chromeApi: sBook.api, storage: sBook.storage,
    });
    await settle(clockBook, 600);
    assert.ok(domBook.doc.querySelector('[data-chessmate-move]')?.textContent.includes('Bc4'), 'Italian Book recommends Bc4');
    // User plays engine rank-1 Bb5 instead of Book-recommended Bc4 -> compares Bb5 against recommended Bc4!
    domBook.movePiece('f1', 'b5');
    pageBook.addMove('Bb5');
    await settle(clockBook, 400);
    const bBook = domBook.doc.querySelector('[data-chessmate-banner]');
    assert.equal(bBook?.getAttribute('data-chessmate-banner'), 'alt_good');
    assert.equal(bBook?.textContent, '✓ Alternative (Bb5): strong choice — on par with Bc4!');

    // Live switch full -> point clears alt_good immediately
    domBook.doc.querySelector('[data-chessmate-coaching]').value = 'point';
    domBook.doc.querySelector('[data-chessmate-coaching]').dispatchEvent({ type: 'change' });
    await settle(clockBook, 200);
    assert.equal(bBook?.style.display, 'none', 'switching full -> point clears alt_good immediately');

    // Verify blunderAlerts: false suppresses alt banners in full mode
    domBook.doc.querySelector('[data-chessmate-coaching]').value = 'full';
    domBook.doc.querySelector('[data-chessmate-coaching]').dispatchEvent({ type: 'change' });
    await settle(clockBook, 200);
    sBook.emit({ [BLUNDER_KEY]: { newValue: false } });
    await settle(clockBook, 100);
    domBook.movePiece('a7', 'a6');
    pageBook.addMove('a6');
    await settle(clockBook, 500);
    const afterA6 = applyMove(applyMove(scholarsFen, 'f1b5'), 'a7a6');
    // Even playing alternative with blunderAlerts: false shows 0 banner
    domBook.movePiece('b5', 'a4');
    pageBook.addMove('Ba4');
    await settle(clockBook, 400);
    assert.equal(bBook?.style.display, 'none', 'blunderAlerts: false suppresses alt appraisal');
    wBook.stop();
  } finally {
    while (pendingResolvers.length) pendingResolvers.shift()();
    content.__resetEngine(null);
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

// ---- 4. Real Stockfish WASM E2E test in content.js ----
test('Real Stockfish WASM E2E: MultiPV=5 cache reuse, exact match silence, low-priority backfill & EN/KO', { timeout: 60000 }, async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');
  const eng = realEngine();
  const sfCalls = [];
  const wrapped = {
    analyze: async (fen, opts) => {
      const res = await eng.analyze(fen, opts);
      sfCalls.push({ key: positionKey(fen), fen, multipv: opts?.multipv, movetime: opts?.movetime, res });
      return res;
    },
    stop: () => eng.stop(),
    dispose: () => eng.dispose(),
  };

  try {
    content.__resetEngine(Promise.resolve(wrapped));

    // Scenario A: START_FEN in Full overlay mode -> top-5 alternative reuses MultiPV=5 cache (0 extra Stockfish calls)
    const domA = createDom();
    const clockA = createClock();
    globalThis.MutationObserver = domA.MutationObserver;
    const sA = makeStorage({ [COACHING_MODE_KEY]: 'full', [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: true });
    globalThis.chrome = sA.api;
    const pageA = setupActivePage(domA, { pathname: '/game/live/7591' });
    const wA = content.start(domA.doc, {
      setTimer: clockA.setTimer, clearTimer: clockA.clearTimer, now: clockA.now,
      loc: { pathname: pageA.pathname }, chromeApi: sA.api, storage: sA.storage,
    });

    await waitUntil(clockA, () => sfCalls.length >= 1 && !!findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow]'));
    const startResult = sfCalls[0].res;
    const displayedMoveHeading = domA.doc.querySelector('[data-chessmate-move]')?.textContent || '';
    const uciStr = (b) => (!b ? '' : typeof b === 'string' ? b : `${b.from}${b.to}${b.promotion || ''}`);
    const shownRecUci = uciStr(startResult.best);
    const shownRecSan = sanOf(START_FEN, shownRecUci);
    assert.ok(displayedMoveHeading.includes(shownRecSan), `heading "${displayedMoveHeading}" matches Stockfish best "${shownRecSan}"`);

    // Pick another top-5 line distinct from shownRecUci so it hits MultiPV cache cleanly (0 extra calls)
    const cachedAlt = (startResult.lines || []).find((l) => {
      const u = uciStr(l.best);
      return u && u !== shownRecUci;
    });
    assert.ok(cachedAlt, 'Stockfish MultiPV=5 returned an alternative line');
    const altUci = uciStr(cachedAlt.best);
    const altSan = sanOf(START_FEN, altUci);

    const callsBeforeAlt = sfCalls.length;
    pageA.playMove(altUci.slice(0, 2), altUci.slice(2, 4), altSan);
    await waitUntil(clockA, () => domA.doc.querySelector('[data-chessmate-banner]')?.style?.display === 'block', { timeoutMs: 8000 });
    const bA = domA.doc.querySelector('[data-chessmate-banner]');
    assert.ok(
      bA.getAttribute('data-chessmate-banner') === 'alt_good' || bA.getAttribute('data-chessmate-banner') === 'alt_inaccuracy',
      `expected alt appraisal banner, got ${bA.getAttribute('data-chessmate-banner')} ("${bA.textContent}")`,
    );
    assert.ok(bA.textContent.includes(altSan), `banner includes played alt ${altSan}`);
    assert.ok(bA.textContent.includes(shownRecSan), `banner "${bA.textContent}" compares against recommended ${shownRecSan}`);
    assert.equal(findOverlay(pageA.board)?.querySelector('[data-chessmate-marks]') || null, null);
    assert.equal(sfCalls.length, callsBeforeAlt, 'real Stockfish top-5 alternative triggers 0 extra Stockfish calls');

    // Live KO toggle with 0 extra Stockfish calls
    domA.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.ok(bA.textContent.includes('대안 수'));
    assert.equal(sfCalls.length, callsBeforeAlt);
    domA.doc.querySelector('[data-chessmate-lang]').click();
    await tick();

    // Opponent plays natural reply, then White plays EXACT Stockfish recommended move -> clears alt banner & emits no new alt banner
    const afterAltFen = applyMove(START_FEN, altUci);
    const oppReplyUci = altUci === 'd2d4' ? 'd7d5' : 'e7e5';
    const oppReplySan = sanOf(afterAltFen, oppReplyUci);
    pageA.playMove(oppReplyUci.slice(0, 2), oppReplyUci.slice(2, 4), oppReplySan);
    const callsBeforeMove2 = sfCalls.length;
    await waitUntil(clockA, () => sfCalls.length > callsBeforeMove2 && !!findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow]'));
    const move2Res = sfCalls[sfCalls.length - 1].res;
    const afterOppFen = applyMove(afterAltFen, oppReplyUci);
    const exact2Uci = uciStr(move2Res.best);
    assert.ok(legalMoves(afterOppFen).includes(exact2Uci), `Move 2 exact recommended move legal: ${exact2Uci}`);
    const exact2San = sanOf(afterOppFen, exact2Uci);
    pageA.playMove(exact2Uci.slice(0, 2), exact2Uci.slice(2, 4), exact2San, { capture: Boolean(exact2San?.includes('x')) });
    await settle(clockA, 300);
    assert.equal(bA.style.display, 'none', 'playing exact Stockfish recommended move clears prior appraisal and emits no alt banner');
    assert.equal(domA.runaway, false);
    wA.stop();

    // Scenario B: Fresh position (1. e4 e5) -> move outside MultiPV=5 runs low-priority Stockfish eval -> produces appraisal
    sfCalls.length = 0;
    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const sB = makeStorage({ [COACHING_MODE_KEY]: 'full', [MODE_KEY]: 'orthodox', [BLUNDER_KEY]: true });
    globalThis.chrome = sB.api;
    const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domB.movePiece('e2', 'e4');
    domB.movePiece('e7', 'e5');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));
    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/7592' }, chromeApi: sB.api, storage: sB.storage,
    });
    await waitUntil(clockB, () => sfCalls.length >= 1 && !!findOverlay(pageB.board)?.querySelector('[data-chessmate-arrow]'));
    const e4e5Fen = applyMove(applyMove(START_FEN, 'e2e4'), 'e7e5');
    const e4e5Res = sfCalls[0].res;
    const topUcis = new Set((e4e5Res.lines || []).map((l) => uciStr(l.best)));
    const outUci = ['h2h3', 'a2a3', 'b2b3', 'd1h5'].find((u) => !topUcis.has(u))
      || legalMoves(e4e5Fen).find((u) => !topUcis.has(u));
    const outSan = sanOf(e4e5Fen, outUci);
    const beforeOutCalls = sfCalls.length;
    domB.movePiece(outUci.slice(0, 2), outUci.slice(2, 4));
    pageB.addMove(outSan);
    await waitUntil(clockB, () => sfCalls.length > beforeOutCalls && domB.doc.querySelector('[data-chessmate-banner]')?.style?.display === 'block', { timeoutMs: 15000 });
    const outKey = positionKey(applyMove(e4e5Fen, outUci));
    const lowBackfill = sfCalls.slice(beforeOutCalls).filter((c) => c.key === outKey);
    assert.equal(lowBackfill.length, 1, 'outside top-5 triggers 1 shared low-priority Stockfish call on the played position');
    assert.equal(lowBackfill[0].movetime, 700);
    assert.ok(lowBackfill[0].multipv === 1 || lowBackfill[0].multipv === 3);
    const bB = domB.doc.querySelector('[data-chessmate-banner]');
    assert.ok(['alt_good', 'alt_inaccuracy', 'user_soft', 'user'].includes(bB.getAttribute('data-chessmate-banner')));
    assert.equal(domB.runaway, false);
    wB.stop();
  } finally {
    content.__resetEngine(null);
    try { eng.dispose(); } catch { /* ignore */ }
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
