// Comprehensive tests for Multi-turn tactical gain sequence extraction, real Stockfish WASM, and content.js integration (issue #83).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTacticSequence, buildMateSequence,
  TACTIC_MAX_PLIES, TACTIC_MIN_GAIN, stepOpacity,
} from '../src/mate.js';
import { findOverlay } from '../src/overlay.js';
import { realEngine } from './sf-helper.js';
import { createDom, createClock, tick } from './fakedom.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FORK_3_W = 'r3k3/2b2ppp/8/3N4/8/8/5PPP/4B1K1 w - - 0 1'; // 1. Nc7+ Kd7 2. Nxa8 (+8: B+R)
const EXCHANGE_4_W = 'r3k3/1b3ppp/8/3N4/8/8/5PPP/3R2K1 w - - 0 1'; // 1. Nc7+ Ke7 2. Nxa8 Bxa8 (+2)
const FORK_5_W = 'r3k3/5ppp/6n1/3N4/8/8/5PPP/2R3K1 w - - 0 1'; // 1. Nc7+ Ke7 2. Re1+ Kf8 3. Nxa8 (+5)
const DEFLECT_3_W = '4r2k/r2q1ppp/8/2Q5/8/7P/R4PP1/4R1K1 w - - 0 1'; // 1. Rxe8+ Qxe8 2. Rxa7 (+5)
const DEFLECT_3_B = '4r2k/r4pp1/7p/8/2q5/7P/R2Q1PP1/4R1K1 b - - 0 1'; // 1... Rxe1+ 2. Qxe1 Rxa2 (+5, Black has h7 luft)
const DISCOVER_3_W = '2b1k2r/pppp1ppp/8/7q/4N3/8/PPP2PPP/1Q2R1K1 w - - 0 1'; // 1. Nf6+ ... wins Q (+9) or Ng3+ ...
const DISCOVER_ATT_W = 'q1b2rk1/1pp2ppp/8/8/8/8/B1Q2PPP/R5K1 w - - 0 1'; // 1. Bxf7+ Rxf7 2. Rxa8 ...
const PROMO_TACTIC_NONMATE_W = '3r2k1/4P2p/6p1/8/8/8/5PPP/3R2K1 w - - 0 1'; // 1. exd8=Q+ Rxd8 2. Rxd8+ Kg7 (+5)
const FREE_CAP_1_W = '6k1/r4ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'; // 1. Rxa7 (1-ply capture, no multi-ply gain)
const KN_DRAW_FORK = 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1'; // 1. Nc7+ Kd7 2. Nxa8 (K+N vs K evalCp ~ -5)
const MATE_2_W = '3r2k1/5ppp/8/8/8/8/4R3/4R1K1 w - - 0 1'; // 1. Re8+ Rxe8 2. Rxe8#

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

// ---- 1. Pure unit tests for buildTacticSequence ----
test('buildTacticSequence: 3-5 ply fork, deflection, discovered attack, promotion, Black symmetry, KO & trailing-ply trimming', () => {
  assert.equal(TACTIC_MAX_PLIES, 5);
  assert.equal(TACTIC_MIN_GAIN, 2);

  // 3-ply royal fork + trailing quiet moves trimmed cleanly at ply 3
  const f3 = buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8', 'h7h6', 'e1c3'],
    evalCp: 543,
    mate: null,
  });
  assert.ok(f3);
  assert.equal(f3.gain, 8);
  assert.equal(f3.summary, 'Tactic +8');
  assert.equal(f3.steps.length, 3, 'trims trailing quiet plies after gain settles');
  assert.equal(f3.lineText, '1. Nxc7+ Kd7 2. Nxa8');
  assert.deepEqual(f3.steps.map((s) => [s.ply, s.side, s.san, s.opacity]), [
    [1, 'user', 'Nxc7+', 1],
    [2, 'opp', 'Kd7', stepOpacity(2)],
    [3, 'user', 'Nxa8', stepOpacity(3)],
  ]);

  // 4-ply exchange-win fork (+5 rook captured at ply 3, -3 knight recaptured at ply 4 -> net +2)
  const ex4 = buildTacticSequence(EXCHANGE_4_W, {
    best: { from: 'd5', to: 'c7', promotion: null },
    pv: ['d5c7', 'e8e7', 'c7a8', 'b7a8', 'f2f3'],
    evalCp: 422,
    mate: null,
  });
  assert.ok(ex4);
  assert.equal(ex4.gain, 2);
  assert.equal(ex4.steps.length, 4);
  assert.equal(ex4.lineText, '1. Nc7+ Ke7 2. Nxa8 Bxa8');

  // 5-ply fork with intermediate check
  const f5 = buildTacticSequence(FORK_5_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8e7', 'c1e1', 'e7f8', 'c7a8'],
    evalCp: 526,
    mate: null,
  });
  assert.ok(f5);
  assert.equal(f5.gain, 5);
  assert.equal(f5.steps.length, 5);
  assert.equal(f5.lineText, '1. Nc7+ Ke7 2. Re1+ Kf8 3. Nxa8');
  assert.deepEqual(f5.steps.map((s) => s.opacity), [1, 0.55, 0.42, 0.32, 0.24]);

  // Black-to-move deflection with non-1 move number + Korean localization
  const defB = buildTacticSequence(DEFLECT_3_B.replace(' 0 1', ' 0 24'), {
    best: 'e8e1',
    pv: ['e8e1', 'd2e1', 'a7a2'],
    evalCp: 576,
    mate: null,
  }, { lang: 'ko' });
  assert.ok(defB);
  assert.equal(defB.gain, 5);
  assert.equal(defB.summary, '전술 +5');
  assert.equal(defB.lineText, '24... Rxe1+ 25. Qxe1 Rxa2');
  assert.equal(defB.steps[0].side, 'user');
  assert.equal(defB.steps[1].side, 'opp');
  assert.equal(defB.steps[2].side, 'user');

  // Illegal PV step stops cleanly and returns null when < 3 legal plies
  const illegalStop = buildTacticSequence(PROMO_TACTIC_NONMATE_W, {
    best: { from: 'e7', to: 'd8', promotion: 'q' },
    pv: ['e7d8q', 'd1d8', 'h2h3'],
    evalCp: 0,
  });
  assert.equal(illegalStop, null, 'illegal opponent move stops PV cleanly and returns null when < 3 plies');

  // 1-ply promotion capture followed only by quiet moves is rejected as a 1-ply gain
  const promoGain1Ply = buildTacticSequence(PROMO_TACTIC_NONMATE_W, {
    best: 'e7d8q',
    pv: ['e7d8q', 'g8f7', 'd8a5'],
    evalCp: 1200,
    mate: null,
  });
  assert.equal(promoGain1Ply, null, '1-ply promotion capture without later multi-ply capture is rejected as 1-ply gain');

  // Real 3-ply deflection-into-promotion tactic: 1. Re8+ Qxe8 2. dxe8=Q+ (+12 net gain)
  const defPromoFen = '3q2k1/3P1pp1/7p/8/8/8/4RPPP/6K1 w - - 0 1';
  const defPromo = buildTacticSequence(defPromoFen, {
    best: 'e2e8',
    pv: ['e2e8', 'd8e8', 'd7e8q'],
    evalCp: 1250,
    mate: null,
  });
  assert.ok(defPromo);
  assert.equal(defPromo.gain, 12);
  assert.equal(defPromo.steps.length, 3);
  assert.equal(defPromo.steps[2].promotion, 'q');
  assert.equal(defPromo.steps[2].san, 'dxe8=Q+');

  // K+N vs K fork where Stockfish root evalCp is slightly negative due to draw rule still builds cleanly
  const kn = buildTacticSequence(KN_DRAW_FORK, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8'],
    evalCp: -5,
    mate: null,
  });
  assert.ok(kn);
  assert.equal(kn.gain, 5);
});

test('buildTacticSequence: rejects 1-ply captures, equal trades, quiet moves, horizon mirages, mate > 0, suppressMate, and invalid inputs', () => {
  // Quiet opening PV -> null
  assert.equal(buildTacticSequence(START_FEN, {
    best: 'e2e4',
    pv: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'],
    evalCp: 35,
    mate: null,
  }), null);

  // 1-ply free capture followed by quiet moves -> null
  assert.equal(buildTacticSequence(FREE_CAP_1_W, {
    best: 'a1a7',
    pv: ['a1a7', 'g8f8', 'h2h3', 'f8e8'],
    evalCp: 637,
    mate: null,
  }), null);

  // 1-ply rook grab (+5) plus minor pawn grab (+1) without >= +2 follow-up gain -> null
  assert.equal(buildTacticSequence(FREE_CAP_1_W, {
    best: 'a1a7',
    pv: ['a1a7', 'g8f8', 'a7f7'],
    evalCp: 680,
    mate: null,
  }), null);

  // Equal trade (Ply 1 wins +5 rook, Ply 2 opponent recaptures -5 rook, Ply 3 quiet) -> null
  const equalTradeFen = '3r2k1/5ppp/8/8/8/8/3R1PPP/3R2K1 w - - 0 1';
  assert.equal(buildTacticSequence(equalTradeFen, {
    best: 'd2d8',
    pv: ['d2d8', 'a7a6', 'd8d7'], // wrong opp
    evalCp: 0,
  }), null);
  assert.equal(buildTacticSequence(equalTradeFen, {
    best: 'd2d8',
    pv: ['d2d8', 'g8f8', 'd8d7'],
    evalCp: 500,
  }, { minGain: 1 }), null); // f7 pawn is +1, let's check equal trade explicitly:
  assert.equal(buildTacticSequence('4r2k/r4ppp/8/8/8/7P/4RPP1/4R1K1 w - - 0 1', {
    best: 'e2e8',
    pv: ['e2e8', 'a7a8', 'e8e7'],
    evalCp: 0,
  }), null);

  // Immediate recapture on ply 4 rejects unfinished ply 3 sacrifice/capture if unsettled (e.g. maxPlies = 3 on QxR where opp recaptures at ply 4!)
  assert.equal(buildTacticSequence(EXCHANGE_4_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8e7', 'c7a8', 'b7a8'],
    evalCp: 422,
  }, { maxPlies: 3 }), null, 'ply 3 +5 unsettled because ply 4 recaptures -3');

  // Mate > 0, mate < 0, suppressMate, Dominate horizon mirage (evalCp < -100)
  assert.equal(buildTacticSequence(MATE_2_W, {
    best: 'e2e8',
    pv: ['e2e8', 'd8e8', 'e1e8'],
    evalCp: null,
    mate: 2,
  }), null);
  assert.equal(buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8'],
    evalCp: 543,
    mate: -3,
  }), null);
  assert.equal(buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8'],
    evalCp: 543,
    mate: null,
    suppressMate: true,
  }), null);
  assert.equal(buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8'],
    evalCp: 543,
    mate: null,
  }, { suppressMate: true }), null);
  assert.equal(buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8'],
    evalCp: -250,
    mate: null,
  }), null);

  // Bad FEN / mismatched best / short PV / maxPlies < 3 / null inputs
  for (const args of [
    [FORK_3_W, null],
    [null, { pv: ['d5c7', 'e8d7', 'c7a8'] }],
    ['bad-fen', { pv: ['d5c7', 'e8d7', 'c7a8'] }],
    ['8/8/8/8/8/8/8/8 w - - 0 1', { pv: ['d5c7', 'e8d7', 'c7a8'] }],
    [FORK_3_W, { best: 'g1h1', pv: ['d5c7', 'e8d7', 'c7a8'], evalCp: 543 }],
    [FORK_3_W, { best: 'd5c7', pv: ['d5c7', 'e8d7'], evalCp: 543 }],
    [FORK_3_W, { best: 'd5c7', pv: ['d5c7', 'e8d7', 'c7a8'], evalCp: 543 }, { maxPlies: 2 }],
  ]) {
    assert.doesNotThrow(() => buildTacticSequence(...args));
    assert.equal(buildTacticSequence(...args), null);
  }
});

// ---- 2. Real Stockfish WASM tests ----
test('real Stockfish WASM: fork, deflection, discovered attack -> TACTIC +X; quiet & 1-ply capture -> null; mate > 0 -> MATE IN X takes precedence', async () => {
  const engine = realEngine();
  try {
    const positiveCases = [
      { name: '3-ply royal fork (White)', fen: FORK_3_W, minGain: 5 },
      { name: '4-ply exchange-win fork (White)', fen: EXCHANGE_4_W, minGain: 2 },
      { name: '5-ply fork with check (White)', fen: FORK_5_W, minGain: 5 },
      { name: '3-ply deflection (White)', fen: DEFLECT_3_W, minGain: 5 },
      { name: '3-ply deflection (Black)', fen: DEFLECT_3_B, minGain: 5 },
      { name: '3-ply discovered check winning queen', fen: DISCOVER_3_W, minGain: 9 },
      { name: 'discovered attack tactic (White)', fen: DISCOVER_ATT_W, minGain: 2 },
    ];
    for (const c of positiveCases) {
      const res = await engine.analyze(c.fen, { depth: 10, multipv: 1 });
      assert.equal(res.mate, null, `${c.name}: expected non-mate, got mate=${res.mate}`);
      const seq = buildTacticSequence(c.fen, res);
      assert.ok(seq, `${c.name}: expected non-null tactic sequence from real PV ${JSON.stringify(res.pv)}`);
      assert.ok(seq.gain >= c.minGain, `${c.name}: expected gain >= ${c.minGain}, got ${seq.gain}`);
      assert.ok(seq.steps.length >= 3 && seq.steps.length <= 5, `${c.name}: expected 3..5 steps, got ${seq.steps.length}`);
      for (let i = 1; i < seq.steps.length; i++) {
        assert.ok(seq.steps[i].opacity < seq.steps[i - 1].opacity, `${c.name}: dimming strictly decreases`);
      }
    }

    // Quiet opening -> null
    const startRes = await engine.analyze(START_FEN, { depth: 8, multipv: 1 });
    assert.equal(buildTacticSequence(START_FEN, startRes), null, 'quiet start position yields null');

    // 1-ply free capture -> null
    const capRes = await engine.analyze(FREE_CAP_1_W, { depth: 10, multipv: 1 });
    assert.equal(buildTacticSequence(FREE_CAP_1_W, capRes), null, '1-ply simple capture yields null');

    // Forced mate > 0 -> MATE IN X wins over TACTIC +X
    const mateRes = await engine.analyze(MATE_2_W, { depth: 10, multipv: 1 });
    assert.equal(mateRes.mate, 2);
    assert.ok(buildMateSequence(MATE_2_W, mateRes), 'MATE IN 2 builds sequence');
    assert.equal(buildTacticSequence(MATE_2_W, mateRes), null, 'mate > 0 yields null tactic sequence');
  } finally {
    engine.dispose();
  }
});

// ---- 3. End-to-end content.js integration ----
test('content.js E2E: TACTIC +X amber badge & dimmed SVG sequence, planned-threats suppression/restoration, MATE precedence, Hint Ladder, Point coaching, EN/KO, flip, reducedMotion & #22 gate', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const mountFenBoard = (dom, pieces, moves, { flipped = false, abort = true } = {}) => {
    const page = dom.makeLivePage({ moveListEmpty: false, moves });
    page.board.className = `board${flipped ? ' flipped' : ''}`;
    for (const c of [...page.board.children]) page.board.removeChild(c);
    dom.pieces = {};
    for (const [pc, sq] of pieces) {
      const f = sq.charCodeAt(0) - 96;
      const r = sq[1];
      const p = el(dom, 'div', `piece ${pc} square-${f}${r}`);
      page.board.appendChild(p);
      dom.pieces[sq] = p;
    }
    if (abort) dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    return page;
  };

  // Board setup with BOTH a 3-ply Nc7+ Kf8 Nxa8 (+5) fork AND Qd2-c2 attacking undefended Nc5 (so planned-threats WOULD fire if not suppressed!)
  const tacticWithPlantedPieces = [
    ['br', 'a8'], ['bk', 'e8'], ['bn', 'c5'],
    ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
    ['wn', 'd5'], ['wb', 'e1'], ['wq', 'd2'],
    ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'], ['wk', 'g1'],
  ];
  const fork3Res = {
    best: { from: 'd5', to: 'c7', promotion: null },
    evalCp: 543,
    mate: null,
    pv: ['d5c7', 'e8f8', 'c7a8'],
    lines: [
      { best: { from: 'd5', to: 'c7', promotion: null }, evalCp: 543, mate: null, pv: ['d5c7', 'e8f8', 'c7a8'], multipv: 1 },
      { best: { from: 'd2', to: 'c2', promotion: null }, evalCp: 220, mate: null, pv: ['d2c2', 'c5d3', 'e1f2'], multipv: 2 },
    ],
  };
  const plantedNonTacticRes = {
    best: { from: 'd2', to: 'c2', promotion: null },
    evalCp: 90,
    mate: null,
    pv: ['d2c2', 'c5d3', 'e1f2'],
    lines: [{ best: { from: 'd2', to: 'c2', promotion: null }, evalCp: 90, mate: null, pv: ['d2c2', 'c5d3', 'e1f2'], multipv: 1 }],
  };

  let resolveAi;
  const makeApi = (storeObj) => ({
    runtime: {
      getURL: (p) => p,
      sendMessage: (msg) => (msg?.type === 'chessmate:explain'
        ? new Promise((r) => { resolveAi = r; })
        : Promise.resolve({ ok: true })),
    },
    storage: {
      local: {
        get: async (k) => (typeof k === 'string' ? { [k]: storeObj[k] } : { ...storeObj }),
        set: async (obj) => { Object.assign(storeObj, obj); },
      },
      onChanged: { addListener: () => {} },
    },
  });

  try {
    // A: #22 inactive lobby gate suppresses tactic sequence completely
    content.__resetEngine(Promise.resolve({ analyze: async () => fork3Res, stop() {}, dispose() {} }));
    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    const pageLobby = mountFenBoard(domLobby, tacticWithPlantedPieces, ['e4', 'e5']);
    const lobbyUi = el(domLobby, 'div', 'sidebar-play-component new-game-index-component');
    lobbyUi.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobbyUi);
    const apiA = makeApi({ 'chessmate.settings': { useAi: true } });
    globalThis.chrome = apiA;
    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: apiA, storage: apiA.storage.local,
    });
    await settle(clockLobby, 600);
    assert.equal(findOverlay(pageLobby.board), null, '#22 lobby draws zero tactic-seq');
    assert.equal(domLobby.doc.querySelector('[data-chessmate-tactic]'), null, '#22 lobby shows zero TACTIC +X');
    wLobby.stop();

    // B: Active game: TACTIC +5 + dimmed <g data-chessmate-tactic-seq>, suppresses planned-threats, AI upgrade preserves it, EN <-> KO 0 engine calls, Hint Ladder toggles, opp turn & game-over clear
    let analyzeCalls = 0;
    let phase = 'tactic';
    content.__resetEngine(Promise.resolve({
      analyze: async () => {
        analyzeCalls++;
        if (phase === 'mate') {
          return {
            best: { from: 'e1', to: 'e8', promotion: null },
            evalCp: null,
            mate: 2,
            pv: ['e1e8', 'a8e8', 'd1d8'],
            lines: [{ best: { from: 'e1', to: 'e8', promotion: null }, evalCp: null, mate: 2, pv: ['e1e8', 'a8e8', 'd1d8'], multipv: 1 }],
          };
        }
        return phase === 'planted' ? plantedNonTacticRes : fork3Res;
      },
      stop() {},
      dispose() {},
    }));

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = mountFenBoard(dom, tacticWithPlantedPieces, ['e4', 'e5']);
    const apiB = makeApi({ 'chessmate.settings': { useAi: true } });
    globalThis.chrome = apiB;
    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/8301' }, chromeApi: apiB, storage: apiB.storage.local,
    });
    await settle(clock, 600);
    const initialAnalyzeCalls = analyzeCalls;
    assert.equal(initialAnalyzeCalls, 1);

    const ov = findOverlay(page.board);
    assert.ok(ov?.querySelector('[data-chessmate-arrow]'), 'primary arrow rendered');
    const tacticLayer = ov?.querySelector('[data-chessmate-tactic-seq]');
    assert.ok(tacticLayer, 'tactic-seq SVG layer rendered');
    assert.equal(tacticLayer.children.length, 3, 'all 3 fork plies rendered');
    assert.equal(tacticLayer.children[0].children[0].tagName?.toLowerCase() || tacticLayer.children[0].children[0].tag, 'rect', 'rounded-square badge distinct from mate circles');
    assert.equal(ov.querySelector('[data-chessmate-planned-threats]'), null, 'planned-threats suppressed while tactic sequence active');

    const tacticBox = dom.doc.querySelector('[data-chessmate-tactic]');
    assert.ok(tacticBox && tacticBox.style.display === 'flex');
    assert.equal(tacticBox.getAttribute('data-chessmate-tactic'), '+5');
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic-badge]').textContent, 'TACTIC +5');
    assert.ok(dom.doc.querySelector('[data-chessmate-tactic-line]').textContent.includes('2. Nc7+ Kf8 3. Nxa8'));
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]'), null, 'PLANTS callout suppressed while tactic active');

    // Async AI upgrade preserves TACTIC +5 + SVG
    resolveAi({ text: 'Fork the king and rook to win the rook cleanly.', source: 'llm' });
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic]')?.style.display, 'flex');
    assert.ok(dom.doc.querySelector('[data-chessmate-panel]').textContent.includes('Source: AI'));

    // Live EN -> KO -> EN toggle updates TACTIC +5 <-> 전술 +5 with 0 extra engine calls
    dom.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic-badge]').textContent, '전술 +5');
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic-badge]').getAttribute('title'), '전술 +5');
    assert.equal(analyzeCalls, initialAnalyzeCalls, 'EN->KO live toggle makes 0 extra engine calls');
    dom.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic-badge]').textContent, 'TACTIC +5');
    assert.equal(analyzeCalls, initialAnalyzeCalls, 'KO->EN live toggle makes 0 extra engine calls');

    // Hint Ladder: piece and principle hide TACTIC +5 & tactic-seq, full restores them (0 extra engine calls)
    dom.doc.querySelector('[data-chessmate-hint-level="piece"]').click();
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic]')?.style.display, 'none');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-tactic-seq]') ?? null, null);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-piece-hint]'));

    dom.doc.querySelector('[data-chessmate-hint-level="principle"]').click();
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic]')?.style.display, 'none');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-tactic-seq]') ?? null, null);

    dom.doc.querySelector('[data-chessmate-hint-level="full"]').click();
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic]')?.style.display, 'flex');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-tactic-seq]'));
    assert.equal(analyzeCalls, initialAnalyzeCalls, 'Hint Ladder toggle makes 0 extra engine calls');

    // Transition to non-tactic planted-threat turn restores planned-threats & clears tactic UI
    phase = 'planted';
    dom.movePiece('h2', 'h3');
    page.addMove('h3');
    await tick();
    await settle(clock, 300);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-tactic-seq]') ?? null, null, 'opponent turn clears tactic-seq');
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic]')?.style.display, 'none');

    dom.movePiece('h7', 'h6');
    page.addMove('h6');
    await tick();
    await settle(clock, 600);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-tactic-seq]') ?? null, null, 'non-tactic turn keeps tactic-seq hidden');
    assert.equal(dom.doc.querySelector('[data-chessmate-tactic]')?.style.display ?? 'none', 'none');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]'), 'planned-threats re-enabled on non-tactic turn');
    assert.ok(dom.doc.querySelector('[data-chessmate-planned]')?.style.display === 'flex', 'PLANTS callout re-enabled on non-tactic turn');

    assert.equal(dom.runaway, false);
    watcher.stop();

    // C: mate > 0 takes precedence over TACTIC +X on live mate position
    phase = 'mate';
    const domMate = createDom();
    const clockMate = createClock();
    globalThis.MutationObserver = domMate.MutationObserver;
    const pageMate = mountFenBoard(domMate, [
      ['br', 'a8'], ['bk', 'g8'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wq', 'd1'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5']);
    const wMate = content.start(domMate.doc, {
      setTimer: clockMate.setTimer, clearTimer: clockMate.clearTimer, now: clockMate.now,
      loc: { pathname: '/game/live/8302' }, chromeApi: apiB, storage: apiB.storage.local,
    });
    await settle(clockMate, 600);
    assert.equal(domMate.doc.querySelector('[data-chessmate-mate]')?.style.display, 'flex');
    assert.equal(domMate.doc.querySelector('[data-chessmate-tactic]')?.style.display ?? 'none', 'none');
    assert.ok(findOverlay(pageMate.board)?.querySelector('[data-chessmate-mate-seq]'));
    assert.equal(findOverlay(pageMate.board)?.querySelector('[data-chessmate-tactic-seq]') ?? null, null);
    assert.equal(domMate.runaway, false);
    wMate.stop();

    // D: Flipped board (Black) + prefers-reduced-motion + game-over (#22)
    phase = 'tactic';
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'e8', to: 'e1', promotion: null },
        evalCp: 576,
        mate: null,
        pv: ['e8e1', 'd2e1', 'a7a2'],
        lines: [{ best: { from: 'e8', to: 'e1', promotion: null }, evalCp: 576, mate: null, pv: ['e8e1', 'd2e1', 'a7a2'], multipv: 1 }],
      }),
      stop() {},
      dispose() {},
    }));
    const domFlip = createDom();
    domFlip.doc.defaultView = { innerWidth: 1400, innerHeight: 900, matchMedia: () => ({ matches: true }) };
    const clockFlip = createClock();
    globalThis.MutationObserver = domFlip.MutationObserver;
    const pageFlip = mountFenBoard(domFlip, [
      ['br', 'e8'], ['bk', 'h8'], ['br', 'a7'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h6'], ['bq', 'c4'],
      ['wp', 'h3'], ['wr', 'a2'], ['wq', 'd2'], ['wp', 'f2'], ['wp', 'g2'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5', 'Nf3'], { flipped: true });
    const wFlip = content.start(domFlip.doc, {
      setTimer: clockFlip.setTimer, clearTimer: clockFlip.clearTimer, now: clockFlip.now,
      loc: { pathname: '/game/live/8303' }, chromeApi: apiB, storage: apiB.storage.local,
    });
    await settle(clockFlip, 600);
    const flipLayer = findOverlay(pageFlip.board)?.querySelector('[data-chessmate-tactic-seq]');
    assert.ok(flipLayer, 'flipped Black deflection renders tactic-seq layer');
    assert.equal(domFlip.doc.querySelector('[data-chessmate-tactic-badge]')?.textContent, 'TACTIC +5');
    assert.equal(flipLayer.querySelectorAll('animate').length, 0, 'reducedMotion suppresses pulse animation');
    const step2Line = flipLayer.children[1].children[0];
    assert.ok(Number(step2Line.getAttribute('y1')) < 25, 'flipped rank 2/1 near top of SVG');

    domFlip.body.appendChild(el(domFlip, 'div', 'game-over-modal-component', 'Game Over'));
    await tick();
    await settle(clockFlip, 200);
    assert.equal(findOverlay(pageFlip.board), null, 'game-over clears tactic-seq overlay');
    assert.equal(domFlip.doc.querySelector('[data-chessmate-tactic]')?.style.display, 'none', 'game-over hides TACTIC +X');
    assert.equal(domFlip.runaway, false);
    wFlip.stop();

    // E: Point coaching mode: hidden pre-move (0 MultiPV=5 suggestion searches), revealed on one-shot 'Hint next move' click
    const ptMultipvCalls = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (_fen, opts) => { ptMultipvCalls.push(opts?.multipv ?? 1); return fork3Res; },
      stop() {},
      dispose() {},
    }));
    const domPt = createDom();
    const clockPt = createClock();
    globalThis.MutationObserver = domPt.MutationObserver;
    const pagePt = mountFenBoard(domPt, tacticWithPlantedPieces, ['e4', 'e5']);
    const apiPt = makeApi({ 'chessmate.coachingMode': 'point', 'chessmate.settings': { useAi: false } });
    globalThis.chrome = apiPt;
    const wPt = content.start(domPt.doc, {
      setTimer: clockPt.setTimer, clearTimer: clockPt.clearTimer, now: clockPt.now,
      loc: { pathname: '/game/live/8304' }, chromeApi: apiPt, storage: apiPt.storage.local,
    });
    await settle(clockPt, 600);
    assert.ok(ptMultipvCalls.includes(5), `Point mode precomputes MultiPV=5 in background cleanly (got ${JSON.stringify(ptMultipvCalls)})`);
    assert.equal(findOverlay(pagePt.board), null, 'Point mode hides tactic-seq pre-move');
    assert.equal(domPt.doc.querySelector('[data-chessmate-tactic]'), null, 'Point mode hides TACTIC +X pre-move');

    const callsBeforeHintClick = ptMultipvCalls.length;
    const hintBtn = domPt.doc.querySelector('[data-chessmate-point-hint]');
    assert.ok(hintBtn && hintBtn.style.display === 'block', 'Hint next move button visible');
    hintBtn.click();
    await tick();
    await settle(clockPt, 50);
    assert.equal(ptMultipvCalls.length, callsBeforeHintClick, 'Hint next move renders immediately from cached MultiPV=5 with 0 extra engine calls');
    assert.equal(domPt.doc.querySelector('[data-chessmate-tactic-badge]')?.textContent, 'TACTIC +5');
    assert.ok(findOverlay(pagePt.board)?.querySelector('[data-chessmate-tactic-seq]'));
    const callsAtReveal = ptMultipvCalls.length;
    domPt.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.equal(domPt.doc.querySelector('[data-chessmate-tactic-badge]')?.textContent, '전술 +5');
    assert.equal(ptMultipvCalls.length, callsAtReveal, 'Point coaching live EN->KO toggle makes 0 extra engine calls');
    assert.equal(domPt.runaway, false);
    wPt.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
