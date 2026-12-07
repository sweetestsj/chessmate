// E2E & unit tests for Issue #94: always-on background precomputation across active coaching modes,
// top-3 opponent prediction, sequential low-priority speculative pondering, instant 0ms mode switches,
// clean preemption/cancellation, AI rationale pre-warming, and strict disabled/#22 dormancy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COACHING_MODE_KEY } from '../src/feedback.js';
import { SETTINGS_KEY } from '../src/rationale.js';
import { LIVE_WARNING_KEY } from '../src/fairplay.js';
import { HINT_LEVEL_KEY } from '../src/hints.js';
import { MAX_MULTIPV } from '../src/modes.js';
import { applyMove, legalMoves, positionKey, sanOf } from '../src/san.js';
import { findOverlay } from '../src/overlay.js';
import { findPanel } from '../src/panel.js';
import { realEngine } from './sf-helper.js';
import { createDom, createClock, tick } from './fakedom.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4_FEN = applyMove(START_FEN, 'e2e4');
const FEN_AFTER_E5 = applyMove(AFTER_E4_FEN, 'e7e5');
const FEN_AFTER_C5 = applyMove(AFTER_E4_FEN, 'c7c5');
const FEN_AFTER_D5 = applyMove(AFTER_E4_FEN, 'd7d5');
const FEN_AFTER_E6 = applyMove(AFTER_E4_FEN, 'e7e6'); // unpredicted alternative
const MATE_AFTER_QHF7_FEN = applyMove(
  applyMove(
    applyMove(
      applyMove(applyMove(START_FEN, 'e2e4'), 'e7e5'),
      'f1c4',
    ),
    'b8c6',
  ),
  'd1h5',
); // Black to move; let's check real mate in 1 board below when testing terminal skip

async function settle(clock, ms = 600, step = 40) {
  for (let t = 0; t < ms; t += step) { clock.advance(step); await tick(); }
}

const el = (dom, tag, cls = '', text = '', attrs = {}) => {
  const n = dom.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  return n;
};

const uciStr = (b) => (!b ? '' : typeof b === 'string' ? b : `${b.from}${b.to}${b.promotion || ''}`);

function createTestEnv(initialStore = {}) {
  const store = { [LIVE_WARNING_KEY]: false, ...initialStore };
  const listeners = [];
  let llmExplainCalls = 0;
  let holdLlm = false;
  let heldLlmResolve = null;

  const storage = {
    get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (msg) => {
        if (msg?.type === 'chessmate:explain') {
          llmExplainCalls++;
          const fen = msg.input?.fen || '';
          const best = msg.input?.best;
          const fenKey = positionKey(fen) || fen;
          const label = `Prewarmed AI for ${uciStr(best)}@${fenKey.slice(0, 12)}`;
          if (holdLlm) {
            return new Promise((resolve) => {
              heldLlmResolve = (override) => resolve(override || { text: label, source: 'llm' });
            });
          }
          return { text: label, source: 'llm' };
        }
        return { ok: true };
      },
    },
    storage: {
      local: storage,
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
  };
  return {
    store,
    storage,
    api,
    listeners,
    get llmExplainCalls() { return llmExplainCalls; },
    setHoldLlm(v) { holdLlm = v; },
    resolveHeldLlm(override) {
      if (heldLlmResolve) { const r = heldLlmResolve; heldLlmResolve = null; r(override); }
    },
  };
}

function makeOppRes(bestMoves = ['e7e5', 'c7c5', 'd7d5']) {
  const lines = bestMoves.map((u, idx) => ({
    multipv: idx + 1,
    best: { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || null },
    evalCp: -20 - idx * 10,
    mate: null,
    pv: [u, idx === 0 ? 'g1f3' : 'd2d4'],
  }));
  return { best: lines[0].best, evalCp: lines[0].evalCp, mate: null, pv: lines[0].pv, lines };
}

function makeReplyRes(uci, cp = 35) {
  const lines = [uci, 'd2d4', 'b1c3', 'f1c4', 'a2a3'].slice(0, 5).map((u, idx) => ({
    multipv: idx + 1,
    best: { from: u.slice(0, 2), to: u.slice(2, 4), promotion: null },
    evalCp: cp - idx * 8,
    mate: null,
    pv: [u],
  }));
  return { best: lines[0].best, evalCp: cp, mate: null, pv: [uci], lines };
}

test('1. Opponent turn across all 4 active modes predicts top-3 and sequentially ponders fen1, fen2, fen3 with 0 Vision UI outside mastermind', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);

  const replyMap = new Map([
    [k1, makeReplyRes('g1f3', 30)],
    [k2, makeReplyRes('g1f3', 35)],
    [k3, makeReplyRes('e4d5', 45)],
  ]);

  try {
    for (const mode of ['full', 'point', 'post_game', 'mastermind']) {
      const env = createTestEnv({ [COACHING_MODE_KEY]: mode, [SETTINGS_KEY]: { useAi: false } });
      globalThis.chrome = env.api;
      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;

      const calls = [];
      let concurrent = 0;
      let maxConcurrent = 0;
      const pendingAnalyze = [];

      content.__resetEngine(Promise.resolve({
        analyze: (fen, opts) => {
          const key = positionKey(fen);
          concurrent++;
          if (concurrent > maxConcurrent) maxConcurrent = concurrent;
          calls.push({ key, multipv: opts?.multipv ?? 1, movetime: opts?.movetime ?? 1000 });
          if (key === oppKey) {
            concurrent--;
            return Promise.resolve(makeOppRes(['e7e5', 'c7c5', 'd7d5']));
          }
          return new Promise((resolve) => {
            pendingAnalyze.push(() => {
              concurrent--;
              resolve(replyMap.get(key) || makeReplyRes('a2a3', 10));
            });
          });
        },
        stop() {},
        dispose() {},
      }));

      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] }); // Black opponent turn
      dom.movePiece('e2', 'e4');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: `/game/live/9401_${mode}` }, chromeApi: env.api, storage: env.storage,
      });

      // Let observer + MultiPV=3 opp-turn resolve -> only ponder #1 (fen1) should be started so far (sequential!)
      await settle(clock, 300);
      assert.equal(calls.length, 2, `${mode}: opp MultiPV=3 + first ponder fen1 started`);
      assert.equal(calls[0].key, oppKey);
      assert.equal(calls[0].multipv, 3);
      assert.equal(calls[0].movetime, mode === 'mastermind' ? 350 : 700);
      assert.equal(calls[1].key, k1, `${mode}: fen1 pondered first`);
      assert.equal(calls[1].multipv, MAX_MULTIPV);
      assert.equal(calls[1].movetime, 800);
      assert.equal(pendingAnalyze.length, 1, `${mode}: sequential ponder holds fen2 until fen1 completes`);

      // Resolve fen1 -> fen2 starts (never fen3 concurrently)
      pendingAnalyze.shift()();
      await tick(); await tick();
      assert.equal(calls.length, 3, `${mode}: fen2 starts only after fen1 resolves`);
      assert.equal(calls[2].key, k2);
      assert.equal(calls[2].multipv, MAX_MULTIPV);
      assert.equal(calls[2].movetime, 800);

      // Resolve fen2 -> fen3 starts
      pendingAnalyze.shift()();
      await tick(); await tick();
      assert.equal(calls.length, 4, `${mode}: fen3 starts only after fen2 resolves`);
      assert.equal(calls[3].key, k3);
      assert.equal(calls[3].multipv, MAX_MULTIPV);
      assert.equal(calls[3].movetime, 800);

      // Resolve fen3 -> done
      pendingAnalyze.shift()();
      await settle(clock, 150);
      assert.equal(maxConcurrent, 1, `${mode}: strictly 1 engine search running at a time`);
      assert.equal(calls.length, 4, `${mode}: stops cleanly after all 3 predicted lines`);

      if (mode === 'mastermind') {
        assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-vision]'), 'mastermind renders Vision SVG on opp turn');
        assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'flex');
      } else {
        assert.equal(findOverlay(page.board), null, `${mode}: zero Vision/board overlays on opp turn`);
        assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]'), null, `${mode}: zero Vision panel outside mastermind`);
        assert.equal(dom.doc.querySelector('[data-chessmate-warning]')?.style.display || 'none', 'none');
      }
      w.stop();
    }

    // Edge guard: duplicate moves / terminal mate or stalemate targets are safely skipped
    // White Queen on f7 & King on g6 vs Black King on h8? Wait: Black King on h8 has 0 legal moves (stalemate!).
    // Better: White Pawn on a7 vs Black Rook on h8; White Queen at d1->h5 etc. Build opp pos where move #1 reaches stalemate and #2 is legal:
    // White King f6, Queen g4, Black King h8, Pawn a6 -> 1... Kg8? wait opp is Black? Let's put Black to move with 1 legal checkmate or stalemate:
    // K f6 vs k h8 & q b2 -> b2g7 gives stalemate? Use FEN: '7k/8/5K2/8/8/8/1q6/8 b - - 0 1' -> 1... Qb6+ (legal) vs 1... Qg7# (checkmate? no, White K f6 takes g7) vs 1... Qf2+?
    // Simpler: verify applyMove & terminal skip: White has only King h1, Black has King f3 & Queen d4 -> Qd4-g1# (mate) vs Qd4-d1+ (check -> 1 legal)
    const TERMINATE_OPP_FEN = '8/8/8/8/3q4/5k2/8/7K b - - 0 1';
    // qd4-g1 is checkmate (`legalMoves` for White is empty!); qd4-g4 is stalemate? No, White can play Kh2. qd4-f2 is stalemate (`legalMoves` empty? Kh1 has h2, g1? Wait: f3 attacks g2, e2; qf2 attacks g1, g2, h2! Yes! Qf2 leaves White King on h1 with 0 legal moves = stalemate!).
    const envSkip = createTestEnv({ [COACHING_MODE_KEY]: 'full', [SETTINGS_KEY]: { useAi: false } });
    globalThis.chrome = envSkip.api;
    const domSkip = createDom();
    const clockSkip = createClock();
    globalThis.MutationObserver = domSkip.MutationObserver;
    const skipCalls = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (fen, opts) => {
        const key = positionKey(fen);
        skipCalls.push({ key, multipv: opts?.multipv ?? 1 });
        if (key === positionKey(TERMINATE_OPP_FEN)) {
          return {
            best: { from: 'd4', to: 'f2', promotion: null },
            evalCp: 0,
            lines: [
              { multipv: 1, best: { from: 'd4', to: 'f2', promotion: null }, evalCp: 0, pv: ['d4f2'] }, // stalemate!
              { multipv: 2, best: { from: 'd4', to: 'f2', promotion: null }, evalCp: 0, pv: ['d4f2'] }, // duplicate!
              { multipv: 3, best: { from: 'd4', to: 'e4', promotion: null }, evalCp: -200, pv: ['d4e4'] }, // legal!
            ],
          };
        }
        return makeReplyRes('h1g1', -200);
      },
      stop() {},
      dispose() {},
    }));
    const pageSkip = domSkip.makeLivePage({ moveListEmpty: false, moves: ['Kh1'] });
    for (const c of [...pageSkip.board.children]) pageSkip.board.removeChild(c);
    for (const [pc, sq] of [['wk', 'h1'], ['bk', 'f3'], ['bq', 'd4']]) {
      const p = el(domSkip, 'div', `piece ${pc} square-${sq.charCodeAt(0) - 96}${sq[1]}`);
      pageSkip.board.appendChild(p);
      domSkip.pieces[sq] = p;
    }
    domSkip.body.appendChild(el(domSkip, 'button', 'abort-button', 'Abort'));
    const wSkip = content.start(domSkip.doc, {
      setTimer: clockSkip.setTimer, clearTimer: clockSkip.clearTimer, now: clockSkip.now,
      loc: { pathname: '/game/live/9402' }, chromeApi: envSkip.api, storage: envSkip.storage,
    });
    await settle(clockSkip, 500);
    const legalAfterE4 = positionKey(applyMove(TERMINATE_OPP_FEN, 'd4e4'));
    assert.equal(legalMoves(applyMove(TERMINATE_OPP_FEN, 'd4f2')).length, 0);
    assert.equal(skipCalls.length, 2, 'skips terminal stalemate/duplicate line and ponders only the legal target');
    assert.equal(skipCalls[1].key, legalAfterE4);
    wSkip.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('2. Playing predicted move #1, #2, or #3 gives instant 0ms cache hit (0 new Stockfish & 0 new AI calls when pre-warmed)', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);

  const scenarios = [
    { idx: 1, san: 'e5', from: 'e7', to: 'e5', expectedBest: 'g1f3', expectedSan: 'Nf3' },
    { idx: 2, san: 'c5', from: 'c7', to: 'c5', expectedBest: 'd2d4', expectedSan: 'd4' },
    { idx: 3, san: 'd5', from: 'd7', to: 'd5', expectedBest: 'e4d5', expectedSan: 'exd5' },
  ];

  const replyMap = new Map([
    [k1, makeReplyRes('g1f3', 30)],
    [k2, makeReplyRes('d2d4', 35)],
    [k3, makeReplyRes('e4d5', 45)],
  ]);

  try {
    // A. In 'full' mode with useAi: true across predicted #1, #2, #3
    for (const s of scenarios) {
      const env = createTestEnv({ [COACHING_MODE_KEY]: 'full', [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' } });
      globalThis.chrome = env.api;
      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;

      const calls = [];
      content.__resetEngine(Promise.resolve({
        analyze: async (fen, opts) => {
          const key = positionKey(fen);
          calls.push({ key, multipv: opts?.multipv ?? 1 });
          if (key === oppKey) return makeOppRes(['e7e5', 'c7c5', 'd7d5']);
          return replyMap.get(key) || makeReplyRes('a2a3', 10);
        },
        stop() {},
        dispose() {},
      }));

      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
      dom.movePiece('e2', 'e4');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: `/game/live/9410_${s.idx}` }, chromeApi: env.api, storage: env.storage,
      });
      await settle(clock, 600);
      assert.equal(calls.length, 4, `predicted #${s.idx}: opp MultiPV=3 + all 3 ponder lines cached`);
      assert.equal(env.llmExplainCalls, 3, `predicted #${s.idx}: pre-warmed aiCache for all 3 pondered lines`);

      const callsBeforeMove = calls.length;
      const llmBeforeMove = env.llmExplainCalls;
      dom.movePiece(s.from, s.to);
      page.addMove(s.san);
      // Wait just past the 120ms board watcher debounce (NO 300ms turn-controller delay needed!)
      await settle(clock, 160);

      assert.equal(calls.length, callsBeforeMove, `predicted #${s.idx}: 0 new Stockfish calls on user turn`);
      assert.equal(env.llmExplainCalls, llmBeforeMove, `predicted #${s.idx}: 0 new LLM calls (hits pre-warmed aiCache)`);
      assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), `predicted #${s.idx}: immediate arrow drawn`);
      assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, new RegExp(`^${s.expectedSan}`));
      assert.ok(dom.doc.querySelector('[data-chessmate-body]').textContent.includes('Source: AI'));
      assert.ok(dom.doc.querySelector('[data-chessmate-body]').textContent.includes(`Prewarmed AI for ${s.expectedBest}`));
      w.stop();
    }

    // B. In 'point' mode with useAi: true -> predicted #2 -> zero live UI -> clicking 'Hint next move' hits both Stockfish & aiCache in 0ms!
    const envPt = createTestEnv({ [COACHING_MODE_KEY]: 'point', [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' } });
    globalThis.chrome = envPt.api;
    const domPt = createDom();
    const clockPt = createClock();
    globalThis.MutationObserver = domPt.MutationObserver;
    const callsPt = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (fen, opts) => {
        const key = positionKey(fen);
        callsPt.push({ key, multipv: opts?.multipv ?? 1 });
        if (key === oppKey) return makeOppRes(['e7e5', 'c7c5', 'd7d5']);
        return replyMap.get(key) || makeReplyRes('a2a3', 10);
      },
      stop() {},
      dispose() {},
    }));
    const pagePt = domPt.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    domPt.movePiece('e2', 'e4');
    domPt.body.appendChild(el(domPt, 'button', 'abort-button', 'Abort'));
    const wPt = content.start(domPt.doc, {
      setTimer: clockPt.setTimer, clearTimer: clockPt.clearTimer, now: clockPt.now,
      loc: { pathname: '/game/live/9411' }, chromeApi: envPt.api, storage: envPt.storage,
    });
    await settle(clockPt, 600);
    assert.equal(envPt.llmExplainCalls, 3);
    assert.equal(findOverlay(pagePt.board), null);

    // Opp plays predicted #2 (1... c5)
    const callsBeforeC5 = callsPt.length;
    const llmBeforeC5 = envPt.llmExplainCalls;
    domPt.movePiece('c7', 'c5');
    pagePt.addMove('c5');
    await settle(clockPt, 160);
    assert.equal(callsPt.length, callsBeforeC5, 'point opp plays #2: 0 new Stockfish calls');
    assert.equal(envPt.llmExplainCalls, llmBeforeC5, 'point opp plays #2: 0 new LLM calls');
    assert.equal(findOverlay(pagePt.board), null, 'point mode keeps 0 live arrows until Hint next move click');

    // Click Hint next move -> instant 0ms full guidance + prewarmed AI!
    findPanel(domPt.doc).querySelector('[data-chessmate-point-hint]').click();
    await tick(); await tick();
    assert.equal(callsPt.length, callsBeforeC5, 'Hint next move: 0 extra Stockfish calls');
    assert.equal(envPt.llmExplainCalls, llmBeforeC5, 'Hint next move: 0 extra LLM calls (pre-warmed AI hit)');
    assert.ok(findOverlay(pagePt.board)?.querySelector('[data-chessmate-arrow]'));
    assert.match(domPt.doc.querySelector('[data-chessmate-move]').textContent, /^d4\b/);
    assert.ok(domPt.doc.querySelector('[data-chessmate-body]').textContent.includes('Prewarmed AI for d2d4'));
    wPt.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('3. Opponent plays UNPREDICTED move mid-ponder -> stale ponder jobs preempted/cancelled cleanly, user high search runs immediately with 0 stale cache poison or unhandled rejections', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);
  const kUnpred = positionKey(FEN_AFTER_E6);

  try {
    const env = createTestEnv({ [COACHING_MODE_KEY]: 'full', [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' } });
    globalThis.chrome = env.api;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;

    const calls = [];
    let resolvePendingPonder2 = null;
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        const key = positionKey(fen);
        calls.push({ key, multipv: opts?.multipv ?? 1 });
        if (key === oppKey) return Promise.resolve(makeOppRes(['e7e5', 'c7c5', 'd7d5']));
        if (key === k1) return Promise.resolve(makeReplyRes('g1f3', 30));
        if (key === k2) {
          // Hold ponder #2 mid-flight until unpredicted move arrives!
          return new Promise((resolve) => {
            resolvePendingPonder2 = () => resolve({
              best: { from: 'h2', to: 'h3', promotion: null },
              evalCp: -999,
              pv: ['h2h3'],
              lines: [{ multipv: 1, best: { from: 'h2', to: 'h3', promotion: null }, evalCp: -999, pv: ['h2h3'] }],
            });
          });
        }
        if (key === kUnpred) return Promise.resolve(makeReplyRes('d2d4', 40));
        return Promise.resolve(makeReplyRes('a2a3', 10));
      },
      stop() {},
      dispose() {},
    }));

    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    dom.movePiece('e2', 'e4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/9420' }, chromeApi: env.api, storage: env.storage,
    });
    await settle(clock, 300);

    // Ponder #1 finished, ponder #2 is currently running (held!), ponder #3 has NOT started
    assert.ok(calls.some((c) => c.key === k1));
    assert.ok(calls.some((c) => c.key === k2));
    assert.equal(calls.some((c) => c.key === k3), false, 'ponder #3 queued, not started yet');
    assert.ok(typeof resolvePendingPonder2 === 'function');

    // Opponent plays UNPREDICTED 1... e6 while ponder #2 is still running!
    dom.movePiece('e7', 'e6');
    page.addMove('e6');
    await settle(clock, 600);

    // Now late-resolve the cancelled ponder #2 engine promise -> must NOT overwrite UI or queue ponder #3!
    resolvePendingPonder2();
    await settle(clock, 200);

    assert.equal(calls.some((c) => c.key === k3), false, 'cancelled ponder #3 never starts after opp moves');
    assert.ok(calls.some((c) => c.key === kUnpred && c.multipv === MAX_MULTIPV), 'unpredicted user-turn runs MultiPV=5 high search');
    assert.match(dom.doc.querySelector('[data-chessmate-move]').textContent, /^d4\b/, 'panel reflects real user-turn move d4');
    assert.doesNotMatch(dom.doc.querySelector('[data-chessmate-move]').textContent, /h3/, 'stale ponder #2 never overwrites panel');
    assert.equal(unhandled.length, 0, 'zero unhandled rejections when cancelling/preempting ponder jobs');
    w.stop();
  } finally {
    process.off('unhandledRejection', onUnhandled);
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('4. Instant 0ms mode switches (0 extra Stockfish calls): point/post_game -> full/mastermind on user turn, Hint next move, and opp turn -> mastermind Vision', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const oppKey = positionKey(AFTER_E4_FEN);
  const userKey = positionKey(FEN_AFTER_E5);

  try {
    // A. User turn: start in 'post_game' (useAi: true), verify 0 UI, switch -> 'full' -> 'mastermind' -> 'point' (Hint) with 0 extra SF calls & 0 extra AI calls!
    const envA = createTestEnv({ [COACHING_MODE_KEY]: 'post_game', [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' } });
    globalThis.chrome = envA.api;
    const domA = createDom();
    const clockA = createClock();
    globalThis.MutationObserver = domA.MutationObserver;
    const callsA = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (fen, opts) => {
        callsA.push({ key: positionKey(fen), multipv: opts?.multipv ?? 1 });
        return makeReplyRes('g1f3', 35);
      },
      stop() {},
      dispose() {},
    }));
    const pageA = domA.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domA.movePiece('e2', 'e4'); domA.movePiece('e7', 'e5');
    domA.body.appendChild(el(domA, 'button', 'abort-button', 'Abort'));
    const wA = content.start(domA.doc, {
      setTimer: clockA.setTimer, clearTimer: clockA.clearTimer, now: clockA.now,
      loc: { pathname: '/game/live/9430' }, chromeApi: envA.api, storage: envA.storage,
    });
    await settle(clockA, 400);
    assert.equal(callsA.filter((c) => c.key === userKey && c.multipv === MAX_MULTIPV).length, 1);
    assert.equal(envA.llmExplainCalls, 1, 'pre-warmed AI in active post_game');
    assert.equal(findOverlay(pageA.board), null, '0 live UI in post_game');
    assert.equal(domA.doc.querySelector('[data-chessmate-move]').style.display, 'none');

    // Switch post_game -> full -> synchronous 0ms render, 0 extra Stockfish, 0 extra LLM!
    const callsBeforeFull = callsA.length;
    const llmBeforeFull = envA.llmExplainCalls;
    const selA = domA.doc.querySelector('[data-chessmate-coaching]');
    selA.value = 'full';
    selA.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick(); await tick();
    assert.equal(callsA.length, callsBeforeFull, 'post_game -> full: 0 extra Stockfish calls');
    assert.equal(envA.llmExplainCalls, llmBeforeFull, 'post_game -> full: 0 extra LLM calls');
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow]'), 'immediate arrow without waiting 300ms');
    assert.match(domA.doc.querySelector('[data-chessmate-move]').textContent, /^Nf3\b/);
    assert.ok(domA.doc.querySelector('[data-chessmate-body]').textContent.includes('Prewarmed AI for g1f3'));

    // Switch full -> point -> click Hint next move -> instant 0ms reveal, 0 extra calls!
    selA.value = 'point';
    selA.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick(); await tick();
    assert.equal(findOverlay(pageA.board), null, 'point clears overlays');
    const callsBeforeHint = callsA.length;
    const llmBeforeHint = envA.llmExplainCalls;
    findPanel(domA.doc).querySelector('[data-chessmate-point-hint]').click();
    await tick(); await tick();
    assert.equal(callsA.length, callsBeforeHint, 'Hint next move: 0 extra Stockfish calls');
    assert.equal(envA.llmExplainCalls, llmBeforeHint, 'Hint next move: 0 extra LLM calls');
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow]'));
    assert.match(domA.doc.querySelector('[data-chessmate-move]').textContent, /^Nf3\b/);

    // Switch point -> mastermind -> 0 extra calls on user turn
    selA.value = 'mastermind';
    selA.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick(); await tick();
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-arrow]'));
    assert.equal(callsA.filter((c) => c.key === userKey).length, 1, 'never re-analyzes cached user FEN');
    wA.stop();

    // B. Opponent turn: start in 'point' (and test 'full' / 'post_game') -> switch -> 'mastermind' renders Vision immediately (0 extra SF calls!)
    for (const startMode of ['point', 'post_game', 'full']) {
      const envB = createTestEnv({ [COACHING_MODE_KEY]: startMode, [SETTINGS_KEY]: { useAi: false } });
      globalThis.chrome = envB.api;
      const domB = createDom();
      const clockB = createClock();
      globalThis.MutationObserver = domB.MutationObserver;
      const callsB = [];
      content.__resetEngine(Promise.resolve({
        analyze: async (fen, opts) => {
          const key = positionKey(fen);
          callsB.push({ key, multipv: opts?.multipv ?? 1 });
          if (key === oppKey) return makeOppRes(['e7e5', 'c7c5', 'd7d5']);
          return makeReplyRes('g1f3', 30);
        },
        stop() {},
        dispose() {},
      }));
      const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
      domB.movePiece('e2', 'e4');
      domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));
      const wB = content.start(domB.doc, {
        setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
        loc: { pathname: `/game/live/9431_${startMode}` }, chromeApi: envB.api, storage: envB.storage,
      });
      await settle(clockB, 500);
      assert.equal(findOverlay(pageB.board), null, `${startMode}: no Vision SVG before switch`);
      assert.equal(callsB.filter((c) => c.key === oppKey && c.multipv === 3).length, 1);

      const callsBeforeVisionSwitch = callsB.length;
      const selB = domB.doc.querySelector('[data-chessmate-coaching]');
      selB.value = 'mastermind';
      selB.dispatchEvent({ type: 'change', stopPropagation() {} });
      await tick(); await tick();
      assert.equal(callsB.length, callsBeforeVisionSwitch, `${startMode} -> mastermind: 0 extra Stockfish calls on opp turn`);
      const visSvg = findOverlay(pageB.board)?.querySelector('[data-chessmate-vision]');
      assert.ok(visSvg, `${startMode} -> mastermind: Vision SVG rendered synchronously`);
      assert.equal(visSvg.children[0]?.children.length, 2, `${startMode} -> mastermind: renders 2-ply opp->user arrows synchronously`);
      assert.equal(domB.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'flex');
      assert.equal(domB.doc.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …e5 → Nf3 (+0.2)');
      wB.stop();
    }
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('5. Strictly 0 Stockfish / 0 LLM / 0 overlay in disabled & #22 lobby/game-over; mid-ponder -> disabled or game-over cancels cleanly', async () => {
  const prevChrome = globalThis.chrome;
  const prevWorker = globalThis.Worker;
  const prevFetch = globalThis.fetch;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);

  let workersCreated = 0;
  let workerGoCalls = 0;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    constructor() { workersCreated++; }
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('go')) { workerGoCalls++; say('bestmove e2e4'); }
    }
    terminate() {}
  };

  try {
    // A. Disabled mode + useAi:true -> 0 Workers, 0 go, 0 LLM, 0 overlays
    content.__resetEngine();
    workersCreated = 0; workerGoCalls = 0;
    const envDis = createTestEnv({ [COACHING_MODE_KEY]: 'disabled', [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-secret-key' } });
    globalThis.chrome = envDis.api;
    const domDis = createDom();
    const clockDis = createClock();
    globalThis.MutationObserver = domDis.MutationObserver;
    const pageDis = domDis.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    domDis.movePiece('e2', 'e4');
    domDis.body.appendChild(el(domDis, 'button', 'abort-button', 'Abort'));
    const wDis = content.start(domDis.doc, {
      setTimer: clockDis.setTimer, clearTimer: clockDis.clearTimer, now: clockDis.now,
      loc: { pathname: '/game/live/9440' }, chromeApi: envDis.api, storage: envDis.storage,
    });
    await settle(clockDis, 600);
    assert.equal(workersCreated, 0, 'disabled: 0 workers');
    assert.equal(workerGoCalls, 0, 'disabled: 0 go calls');
    assert.equal(envDis.llmExplainCalls, 0, 'disabled: 0 LLM calls');
    assert.equal(findOverlay(pageDis.board), null, 'disabled: 0 overlays');
    wDis.stop();

    // B. #22 lobby + game-over across all 4 active modes -> 0 Workers, 0 go, 0 LLM, 0 overlays
    for (const mode of ['full', 'mastermind', 'point', 'post_game']) {
      content.__resetEngine();
      workersCreated = 0; workerGoCalls = 0;
      const envLob = createTestEnv({ [COACHING_MODE_KEY]: mode, [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-secret-key' } });
      globalThis.chrome = envLob.api;
      const domLob = createDom();
      const clockLob = createClock();
      globalThis.MutationObserver = domLob.MutationObserver;
      const pageLob = domLob.makeLivePage({ moveListEmpty: true });
      const lobby = el(domLob, 'div', 'new-game-index-component');
      lobby.appendChild(el(domLob, 'button', 'cc-button-primary', 'Start Game'));
      domLob.body.appendChild(lobby);
      const wLob = content.start(domLob.doc, {
        setTimer: clockLob.setTimer, clearTimer: clockLob.clearTimer, now: clockLob.now,
        loc: { pathname: '/play/online' }, chromeApi: envLob.api, storage: envLob.storage,
      });
      await settle(clockLob, 500);
      assert.equal(workersCreated, 0, `#22 lobby (${mode}): 0 workers`);
      assert.equal(workerGoCalls, 0, `#22 lobby (${mode}): 0 go calls`);
      assert.equal(envLob.llmExplainCalls, 0, `#22 lobby (${mode}): 0 LLM calls`);
      assert.equal(findOverlay(pageLob.board), null, `#22 lobby (${mode}): 0 overlays`);
      wLob.stop();

      // Game-over screen at startup
      content.__resetEngine();
      workersCreated = 0; workerGoCalls = 0;
      const domEnd = createDom();
      const clockEnd = createClock();
      globalThis.MutationObserver = domEnd.MutationObserver;
      const pageEnd = domEnd.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
      domEnd.movePiece('e2', 'e4');
      domEnd.body.appendChild(el(domEnd, 'div', 'game-over-modal-component', 'Checkmate'));
      const wEnd = content.start(domEnd.doc, {
        setTimer: clockEnd.setTimer, clearTimer: clockEnd.clearTimer, now: clockEnd.now,
        loc: { pathname: `/game/live/9441_${mode}` }, chromeApi: envLob.api, storage: envLob.storage,
      });
      await settle(clockEnd, 500);
      assert.equal(workersCreated, 0, `#22 game-over (${mode}): 0 workers`);
      assert.equal(workerGoCalls, 0, `#22 game-over (${mode}): 0 go calls`);
      assert.equal(envLob.llmExplainCalls, 0, `#22 game-over (${mode}): 0 LLM calls`);
      assert.equal(findOverlay(pageEnd.board), null, `#22 game-over (${mode}): 0 overlays`);
      wEnd.stop();
    }

    // C. Mid-ponder switch to 'disabled' AND mid-ponder neg:game-over cancel cleanly!
    for (const trigger of ['disabled', 'game-over']) {
      const envMid = createTestEnv({ [COACHING_MODE_KEY]: 'full', [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-secret-key' } });
      envMid.setHoldLlm(true);
      globalThis.chrome = envMid.api;
      const domMid = createDom();
      const clockMid = createClock();
      globalThis.MutationObserver = domMid.MutationObserver;
      const midCalls = [];
      let stops = 0;
      let resolveHeldPonder = null;
      content.__resetEngine(Promise.resolve({
        analyze: (fen, opts) => {
          const key = positionKey(fen);
          midCalls.push({ key, multipv: opts?.multipv ?? 1 });
          if (key === oppKey) return Promise.resolve(makeOppRes(['e7e5', 'c7c5', 'd7d5']));
          if (key === k1) return Promise.resolve(makeReplyRes('g1f3', 30));
          return new Promise((resolve) => { resolveHeldPonder = () => resolve(makeReplyRes('d2d4', 35)); });
        },
        stop() { stops++; },
        dispose() {},
      }));
      const pageMid = domMid.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
      domMid.movePiece('e2', 'e4');
      domMid.body.appendChild(el(domMid, 'button', 'abort-button', 'Abort'));
      const wMid = content.start(domMid.doc, {
        setTimer: clockMid.setTimer, clearTimer: clockMid.clearTimer, now: clockMid.now,
        loc: { pathname: `/game/live/9442_${trigger}` }, chromeApi: envMid.api, storage: envMid.storage,
      });
      await settle(clockMid, 300);
      assert.ok(midCalls.some((c) => c.key === k2), `${trigger}: ponder #2 active`);
      assert.equal(midCalls.some((c) => c.key === k3), false, `${trigger}: ponder #3 not started yet`);

      if (trigger === 'disabled') {
        const sel = domMid.doc.querySelector('[data-chessmate-coaching]');
        sel.value = 'disabled';
        sel.dispatchEvent({ type: 'change', stopPropagation() {} });
      } else {
        domMid.body.appendChild(el(domMid, 'div', 'game-over-modal-component', 'Checkmate'));
      }
      await settle(clockMid, 200);
      assert.ok(stops >= 1, `${trigger}: stops engine cleanly mid-ponder`);

      // Late resolution of held ponder #2 & held AI reply must never trigger ponder #3 or render overlays
      if (resolveHeldPonder) resolveHeldPonder();
      envMid.resolveHeldLlm({ text: 'STALE LEAK', source: 'llm' });
      await settle(clockMid, 200);
      assert.equal(midCalls.some((c) => c.key === k3), false, `${trigger}: ponder #3 never starts after cancel`);
      assert.equal(findOverlay(pageMid.board), null, `${trigger}: 0 overlays remain`);
      assert.doesNotMatch(domMid.doc.body.textContent || '', /STALE LEAK|sk-secret-key/);
      wMid.stop();
    }
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.Worker = prevWorker;
    globalThis.fetch = prevFetch;
    globalThis.MutationObserver = prevMO;
  }
});

test('6. Real Stockfish WASM E2E: opponent turn predicts top-3 + ponders predicted reply -> opponent plays predicted move -> instant 0-call recommendation', { timeout: 45000 }, async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');
  const eng = realEngine();
  const sfCalls = [];
  const wrapped = {
    analyze: async (fen, opts) => {
      const res = await eng.analyze(fen, opts);
      sfCalls.push({ key: positionKey(fen), fen, multipv: opts?.multipv ?? 1, movetime: opts?.movetime ?? 1000, res });
      return res;
    },
    stop: () => eng.stop(),
    dispose: () => eng.dispose(),
  };

  try {
    content.__resetEngine(Promise.resolve(wrapped));
    const env = createTestEnv({ [COACHING_MODE_KEY]: 'full', [SETTINGS_KEY]: { useAi: false } });
    globalThis.chrome = env.api;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;

    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] }); // Black opponent turn
    dom.movePiece('e2', 'e4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/9450' }, chromeApi: env.api, storage: env.storage,
    });

    // Wait for MultiPV=3 opp prediction AND at least 1 MultiPV=5 speculative ponder completion
    const oppKey = positionKey(AFTER_E4_FEN);
    let oppCall = null;
    let predictedReply = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      clock.advance(100);
      await tick();
      oppCall = sfCalls.find((c) => c.key === oppKey && c.multipv === 3);
      if (oppCall && oppCall.res?.lines?.length) {
        const u1 = uciStr(oppCall.res.lines[0].best);
        const fen1 = u1 ? applyMove(AFTER_E4_FEN, u1) : null;
        const k1 = fen1 ? positionKey(fen1) : null;
        if (k1 && sfCalls.some((c) => c.key === k1 && c.multipv === MAX_MULTIPV)) {
          predictedReply = { uci: u1, fen: fen1, key: k1 };
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(oppCall && oppCall.res?.lines?.length >= 2, 'real Stockfish predicted top-3 opponent moves');
    assert.ok(predictedReply, 'real Stockfish pondered predicted reply #1 at MultiPV=5 during opponent turn');

    // Now play that predicted opponent move -> user's turn recommendation renders immediately with ZERO new Stockfish calls!
    const callsBeforeOppMove = sfCalls.length;
    const san1 = sanOf(AFTER_E4_FEN, predictedReply.uci);
    assert.ok(san1);
    dom.movePiece(predictedReply.uci.slice(0, 2), predictedReply.uci.slice(2, 4));
    page.addMove(san1);
    await settle(clock, 200);

    assert.equal(sfCalls.length, callsBeforeOppMove, 'real Stockfish: playing predicted opp move hits 0ms ponder cache with 0 new engine calls');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'recommendation arrow rendered immediately');
    assert.equal(dom.doc.querySelector('[data-chessmate-move]').style.display, 'flex');
    w.stop();
  } finally {
    content.__resetEngine(null);
    try { eng.dispose(); } catch { /* ignore */ }
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('7. QA Regression 1A: toggling point -> mastermind on opponent turn while fen2 ponder is in-flight preserves fen2 without abort or restart', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);

  try {
    const env = createTestEnv({ [COACHING_MODE_KEY]: 'point', [SETTINGS_KEY]: { useAi: false } });
    globalThis.chrome = env.api;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;

    const calls = [];
    let resolveFen2 = null;
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        const key = positionKey(fen);
        calls.push({ key, multipv: opts?.multipv ?? 1 });
        if (key === oppKey) return Promise.resolve(makeOppRes(['e7e5', 'c7c5', 'd7d5']));
        if (key === k1) return Promise.resolve(makeReplyRes('g1f3', 30));
        if (key === k2) {
          return new Promise((resolve) => {
            resolveFen2 = () => resolve(makeReplyRes('d2d4', 35));
          });
        }
        return Promise.resolve(makeReplyRes('e4d5', 45));
      },
      stop() {},
      dispose() {},
    }));

    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    dom.movePiece('e2', 'e4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/9501' }, chromeApi: env.api, storage: env.storage,
    });

    await settle(clock, 300);
    assert.equal(calls.filter((c) => c.key === k2).length, 1, 'fen2 ponder started once');
    assert.equal(calls.some((c) => c.key === k3), false, 'fen3 waiting behind fen2');
    assert.ok(typeof resolveFen2 === 'function');

    // Toggle point -> mastermind while fen2 is still in-flight!
    const sel = dom.doc.querySelector('[data-chessmate-coaching]');
    sel.value = 'mastermind';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await settle(clock, 200);

    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-vision]'), 'mastermind Vision SVG rendered immediately');
    assert.equal(calls.filter((c) => c.key === oppKey).length, 1, 'opp MultiPV=3 not re-run');
    assert.equal(calls.filter((c) => c.key === k2).length, 1, 'fen2 analyze count stays 1 (no abort/restart)');
    assert.equal(calls.some((c) => c.key === k3), false, 'fen3 waits for original fen2 completion');

    resolveFen2();
    await settle(clock, 200);
    assert.equal(calls.filter((c) => c.key === k2).length, 1, 'fen2 total analyze count === 1');
    assert.equal(calls.filter((c) => c.key === k3).length, 1, 'fen3 finishes cleanly afterwards');
    assert.equal(unhandled.length, 0);
    w.stop();
  } finally {
    process.off('unhandledRejection', onUnhandled);
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('8. QA Regression 1B: unrelated DOM highlight mutations inside wc-chess-board on same opp turn do NOT abort/restart in-flight ponder, while real oppKey/orient change DOES cancel', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);

  try {
    const env = createTestEnv({ [COACHING_MODE_KEY]: 'full', [SETTINGS_KEY]: { useAi: false } });
    globalThis.chrome = env.api;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;

    const calls = [];
    let resolveFen2 = null;
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        const key = positionKey(fen);
        calls.push({ key, multipv: opts?.multipv ?? 1 });
        if (key === oppKey) return Promise.resolve(makeOppRes(['e7e5', 'c7c5', 'd7d5']));
        if (key === k1) return Promise.resolve(makeReplyRes('g1f3', 30));
        if (key === k2) {
          return new Promise((resolve) => {
            resolveFen2 = () => resolve(makeReplyRes('d2d4', 35));
          });
        }
        return Promise.resolve(makeReplyRes('e4d5', 45));
      },
      stop() {},
      dispose() {},
    }));

    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    dom.movePiece('e2', 'e4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/9502' }, chromeApi: env.api, storage: env.storage,
    });

    await settle(clock, 300);
    assert.equal(calls.filter((c) => c.key === k2).length, 1, 'fen2 started once');

    // Append and remove chess.com highlight elements across multiple 120ms debounce cycles
    const hl1 = el(dom, 'div', 'highlight square-52');
    page.board.appendChild(hl1);
    await settle(clock, 200);
    page.board.removeChild(hl1);
    await settle(clock, 200);
    const hl2 = el(dom, 'div', 'highlight square-63');
    page.board.appendChild(hl2);
    await settle(clock, 200);

    assert.equal(calls.filter((c) => c.key === k2).length, 1, 'fen2 analyze count === 1 after multiple highlight mutations');
    assert.equal(calls.filter((c) => c.key === oppKey).length, 1, 'oppKey not re-analyzed');
    assert.equal(calls.some((c) => c.key === k3), false);

    resolveFen2();
    await settle(clock, 200);
    assert.equal(calls.filter((c) => c.key === k2).length, 1);
    assert.equal(calls.filter((c) => c.key === k3).length, 1);

    // Also verify actual oppKey change (undo + different move, staying !userTurn) cancels old ponder cleanly
    page.board.removeChild(hl2);
    dom.movePiece('e4', 'e2');
    // Set to 1. d4 instead -> completely different oppFEN!
    const d4Fen = applyMove(START_FEN, 'd2d4');
    const d4Key = positionKey(d4Fen);
    dom.movePiece('d2', 'd4');
    // Update move list to just 'd4'
    const moveNodes = [...dom.doc.querySelectorAll('.move .node-highlight-content')];
    if (moveNodes[0]) moveNodes[0].textContent = 'd4';
    await settle(clock, 200);
    assert.ok(calls.some((c) => c.key === d4Key && c.multipv === 3), 'real oppKey change triggers new opp prediction');
    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('9. QA Regression 2: mounting .game-over-modal-component inside 120ms debounce window while fen1 settles stops ponder & LLM prewarm immediately', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);

  try {
    const env = createTestEnv({ [COACHING_MODE_KEY]: 'full', [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' } });
    globalThis.chrome = env.api;
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;

    const calls = [];
    let resolveFen1 = null;
    content.__resetEngine(Promise.resolve({
      analyze: (fen, opts) => {
        const key = positionKey(fen);
        calls.push({ key, multipv: opts?.multipv ?? 1 });
        if (key === oppKey) return Promise.resolve(makeOppRes(['e7e5', 'c7c5', 'd7d5']));
        if (key === k1) {
          return new Promise((resolve) => {
            resolveFen1 = () => resolve(makeReplyRes('g1f3', 30));
          });
        }
        return Promise.resolve(makeReplyRes('d2d4', 35));
      },
      stop() {},
      dispose() {},
    }));

    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    dom.movePiece('e2', 'e4');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const w = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/9503' }, chromeApi: env.api, storage: env.storage,
    });

    await settle(clock, 200);
    assert.equal(calls.filter((c) => c.key === k1).length, 1, 'fen1 ponder in flight');
    assert.ok(typeof resolveFen1 === 'function');

    // Mount .game-over-modal-component BEFORE advancing 120ms (inside watchBoard debounce window!)
    // and settle fen1 immediately while watcher.notify() has NOT yet fired.
    dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Checkmate'));
    resolveFen1();
    await tick(); await tick();
    await settle(clock, 40); // still < 120ms debounce window

    assert.equal(calls.filter((c) => c.key === k2).length, 0, 'pre-debounce: fen2 must NOT start');
    assert.equal(calls.filter((c) => c.key === k3).length, 0, 'pre-debounce: fen3 must NOT start');
    assert.equal(env.llmExplainCalls, 0, 'pre-debounce: 0 LLM calls');

    // Advance past 120ms debounce as well
    await settle(clock, 250);
    assert.equal(calls.filter((c) => c.key === k2).length, 0, 'post-debounce: fen2 count === 0');
    assert.equal(calls.filter((c) => c.key === k3).length, 0, 'post-debounce: fen3 count === 0');
    assert.equal(env.llmExplainCalls, 0, 'post-debounce: llmCalls === 0');
    assert.equal(findOverlay(page.board), null);
    w.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('10. QA Minor Notes: hintLevel === piece skips AI prewarm calls, and preempted bg-opp resets bgOppKey cleanly', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const oppKey = positionKey(AFTER_E4_FEN);
  const k1 = positionKey(FEN_AFTER_E5);
  const k2 = positionKey(FEN_AFTER_C5);
  const k3 = positionKey(FEN_AFTER_D5);

  try {
    // A. hintLevel === 'piece' with useAi: true fires 0 LLM calls during ponder pre-warm and user-turn piece hint
    const envPiece = createTestEnv({
      [COACHING_MODE_KEY]: 'full',
      [HINT_LEVEL_KEY]: 'piece',
      [SETTINGS_KEY]: { useAi: true, apiKey: 'sk-test' },
    });
    globalThis.chrome = envPiece.api;
    const domPiece = createDom();
    const clockPiece = createClock();
    globalThis.MutationObserver = domPiece.MutationObserver;

    const callsPiece = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (fen, opts) => {
        const key = positionKey(fen);
        callsPiece.push({ key, multipv: opts?.multipv ?? 1 });
        if (key === oppKey) return makeOppRes(['e7e5', 'c7c5', 'd7d5']);
        return makeReplyRes('g1f3', 30);
      },
      stop() {},
      dispose() {},
    }));

    const pagePiece = domPiece.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    domPiece.movePiece('e2', 'e4');
    domPiece.body.appendChild(el(domPiece, 'button', 'abort-button', 'Abort'));

    const wPiece = content.start(domPiece.doc, {
      setTimer: clockPiece.setTimer, clearTimer: clockPiece.clearTimer, now: clockPiece.now,
      loc: { pathname: '/game/live/9504' }, chromeApi: envPiece.api, storage: envPiece.storage,
    });

    await settle(clockPiece, 600);
    assert.equal(callsPiece.length, 4, 'Stockfish still ponders all 3 branches');
    assert.equal(envPiece.llmExplainCalls, 0, 'hintLevel === piece: 0 LLM calls during ponder pre-warm');

    // Also test opp move -> user turn renders piece hint with 0 LLM calls & 0 extra SF calls
    domPiece.movePiece('e7', 'e5');
    pagePiece.addMove('e5');
    await settle(clockPiece, 200);
    assert.equal(callsPiece.length, 4, '0 extra Stockfish calls on predicted move');
    assert.equal(envPiece.llmExplainCalls, 0, '0 LLM calls on piece hint user turn');
    wPiece.stop();

    // B. External preemption / rejection of low-priority bg-opp resets bgOppKey so later notify can retry cleanly
    const envRetry = createTestEnv({ [COACHING_MODE_KEY]: 'point', [SETTINGS_KEY]: { useAi: false } });
    globalThis.chrome = envRetry.api;
    const domRetry = createDom();
    const clockRetry = createClock();
    globalThis.MutationObserver = domRetry.MutationObserver;

    let oppAttempts = 0;
    content.__resetEngine(Promise.resolve({
      analyze: async (fen, opts) => {
        const key = positionKey(fen);
        if (key === oppKey && (opts?.multipv ?? 1) === 3) {
          oppAttempts++;
          if (oppAttempts === 1) {
            throw Object.assign(new Error('preempted'), { name: 'DroppedError' });
          }
          return makeOppRes(['e7e5', 'c7c5', 'd7d5']);
        }
        return makeReplyRes('g1f3', 30);
      },
      stop() {},
      dispose() {},
    }));

    const pageRetry = domRetry.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    domRetry.movePiece('e2', 'e4');
    domRetry.body.appendChild(el(domRetry, 'button', 'abort-button', 'Abort'));

    const wRetry = content.start(domRetry.doc, {
      setTimer: clockRetry.setTimer, clearTimer: clockRetry.clearTimer, now: clockRetry.now,
      loc: { pathname: '/game/live/9505' }, chromeApi: envRetry.api, storage: envRetry.storage,
    });

    await settle(clockRetry, 250);
    assert.equal(oppAttempts, 1, 'initial bg-opp dropped');

    // Trigger same-turn watcher notify (e.g. DOM highlight) -> must NOT get stuck with stale bgOppKey!
    pageRetry.board.appendChild(el(domRetry, 'div', 'highlight square-52'));
    await settle(clockRetry, 300);
    assert.equal(oppAttempts, 2, 'bgOppKey was cleared on DroppedError so bg-opp retried cleanly');
    wRetry.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
