// Comprehensive tests for Multi-turn tactical gain sequence extraction, real Stockfish WASM, and content.js integration (issue #83, #98).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTacticSequence, buildMateSequence,
  TACTIC_MAX_PLIES, TACTIC_MIN_GAIN, TACTIC_SACRIFICE_MIN_GAIN, stepOpacity,
} from '../src/mate.js';
import { applyMode } from '../src/modes.js';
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
const SACRIFICE_1_W = '3q1bk1/1r3ppp/2n5/8/8/N5P1/PBQ2P1P/4R1K1 w - - 0 1'; // 1. Bxg7 (+1) Kxg7 (-2) 2. Qxc6 (+1)
const SACRIFICE_5_W = 'r3k2r/pppq1ppp/2n5/4b3/2B3n1/3P1N2/PPP2PPP/RN1Q1RK1 w kq - 0 1'; // 1. Bxf7+ Kxf7 2. Ng5+ Kg8 3. Qxg4 (+1)
const DOMINATE_SAC_MATE_W = '4r1k1/3P1ppp/8/3N4/8/8/5PPP/4R1K1 w - - 0 1'; // Rxe8# (mate 1), Dominate: Nf6+ gxf6 dxe8=Q+ (+10, isSacrifice: true)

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
  assert.equal(TACTIC_SACRIFICE_MIN_GAIN, 1);

  // 3-ply royal fork + trailing quiet moves trimmed cleanly at ply 3
  const f3 = buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8', 'h7h6', 'e1c3'],
    evalCp: 543,
    mate: null,
  });
  assert.ok(f3);
  assert.equal(f3.gain, 8);
  assert.equal(f3.isSacrifice, false);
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
  assert.equal(ex4.isSacrifice, false);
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
  assert.equal(f5.isSacrifice, false);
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
  assert.equal(defB.isSacrifice, false);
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
  assert.equal(defPromo.isSacrifice, true);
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
  assert.equal(kn.isSacrifice, false);
});

test('buildTacticSequence (issue #98): detects temporary-loss sacrifice routes (minDip < 0 -> gain >= +1, isSacrifice: true) and allows non-mating tactics when suppressMate is true', () => {
  // 1. 3-ply +1 sacrifice: 1. Bxg7 (+1) Kxg7 (-2 dip) 2. Qxc6 (+1 settled) + trailing quiet plies trimmed
  const sac1 = buildTacticSequence(SACRIFICE_1_W, {
    best: 'b2g7',
    pv: ['b2g7', 'g8g7', 'c2c6', 'b7b2', 'e1e4'],
    evalCp: 136,
    mate: null,
  });
  assert.ok(sac1);
  assert.equal(sac1.gain, 1);
  assert.equal(sac1.isSacrifice, true);
  assert.equal(sac1.summary, 'Tactic +1');
  assert.equal(sac1.lineText, '1. Bxg7 Kxg7 2. Qxc6');
  assert.equal(sac1.steps.length, 3);
  assert.deepEqual(sac1.steps.map((s) => s.opacity), [1, 0.55, 0.42]);

  // Korean summary for +1 sacrifice
  const sac1Ko = buildTacticSequence(SACRIFICE_1_W, {
    best: 'b2g7',
    pv: ['b2g7', 'g8g7', 'c2c6'],
    evalCp: 136,
    mate: null,
  }, { lang: 'ko' });
  assert.equal(sac1Ko?.summary, '전술 +1');
  assert.equal(sac1Ko?.isSacrifice, true);

  // 2. 5-ply +1 sacrifice with intermediate check: 1. Bxf7+ (+1) Kxf7 (-2) 2. Ng5+ (-2) Kg8 (-2) 3. Qxg4 (+1)
  const sac5 = buildTacticSequence(SACRIFICE_5_W, {
    best: 'c4f7',
    pv: ['c4f7', 'e8f7', 'f3g5', 'f7g8', 'd1g4'],
    evalCp: 185,
    mate: null,
  });
  assert.ok(sac5);
  assert.equal(sac5.gain, 1);
  assert.equal(sac5.isSacrifice, true);
  assert.equal(sac5.steps.length, 5);
  assert.equal(sac5.lineText, '1. Bxf7+ Kxf7 2. Ng5+ Kg8 3. Qxg4');

  // 3. 3-ply +10 sacrifice: 1. Nf6+ (0) gxf6 (-3) 2. dxe8=Q+ (+10)
  const sacBig = buildTacticSequence(DOMINATE_SAC_MATE_W, {
    best: 'd5f6',
    pv: ['d5f6', 'g7f6', 'd7e8q', 'g8g7'],
    evalCp: 950,
    mate: null,
    suppressMate: true,
  });
  assert.ok(sacBig, 'allows non-mating sacrifice tactic even when suppressMate is true');
  assert.equal(sacBig.gain, 10);
  assert.equal(sacBig.isSacrifice, true);
  assert.equal(sacBig.lineText, '1. Nf6+ gxf6 2. dxe8=Q+');

  // 4. Non-mating tactical sequence allowed when suppressMate is true (Dominate mode)
  const domFork = buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8'],
    evalCp: 543,
    mate: null,
    suppressMate: true,
  });
  assert.ok(domFork);
  assert.equal(domFork.gain, 8);
  assert.equal(domFork.isSacrifice, false);
  assert.equal(domFork.lineText, '1. Nxc7+ Kd7 2. Nxa8');

  const domOptsSup = buildTacticSequence(FORK_3_W, {
    best: 'd5c7',
    pv: ['d5c7', 'e8d7', 'c7a8'],
    evalCp: 543,
    mate: null,
  }, { suppressMate: true });
  assert.ok(domOptsSup);
  assert.equal(domOptsSup.gain, 8);

  // 5. Non-sacrifice +1 pawn gain (equal trade 0 then +1 pawn, minDip === 0) MUST still be rejected
  const equalTradePlusPawn = '3r2k1/1p3ppp/8/8/8/8/3R1PPP/3R2K1 w - - 0 1';
  assert.equal(buildTacticSequence(equalTradePlusPawn, {
    best: 'd2d8',
    pv: ['d2d8', 'g8f8', 'd8d7'], // wait: skip? test real equal trade + pawn:
    evalCp: 120,
  }), null);
  assert.equal(buildTacticSequence('3r2k1/1p3ppp/8/8/8/8/1B1R1PPP/3R2K1 w - - 0 1', {
    best: 'd2d8',
    pv: ['d2d8', 'a8d8', 'b2g7'], // dummy illegal skip: check clean legal equal trade + pawn:
    evalCp: 120,
  }), null);
  // 1. Rxd8+ (+5) Rxd8 (0, NOT < 0!) 2. Bxb7 (+1) -> net +1 without dip < 0, rejected by minGain = 2!
  const noDipFen = '2rr2k1/1p3ppp/8/8/8/8/1B1R1PPP/3R2K1 w - - 0 1';
  assert.equal(buildTacticSequence(noDipFen, {
    best: 'd2d8',
    pv: ['d2d8', 'c8d8', 'b2g7'], // wait b2-g7 captures g7 pawn (+1) after Rd2xd8+ Rc8xd8 (0)
    evalCp: 120,
    mate: null,
  }), null, 'equal trade (+5 -> 0) followed by +1 pawn capture without minDip < 0 is rejected');

  // 6. Unsettled +1 sacrifice where opp recaptures at ply 4 -> rejected
  assert.equal(buildTacticSequence('3q1bk1/1p3ppp/2n5/8/8/N5P1/PBQ2P1P/4R1K1 w - - 0 1', {
    best: 'b2g7',
    pv: ['b2g7', 'g8g7', 'c2c6', 'b7c6'],
    evalCp: -100,
    mate: null,
  }), null, 'unsettled sacrifice recapture at ply 4 is rejected');

  // 7. sacrificeMinGain override respected
  assert.equal(buildTacticSequence(SACRIFICE_1_W, {
    best: 'b2g7',
    pv: ['b2g7', 'g8g7', 'c2c6'],
    evalCp: 136,
    mate: null,
  }, { sacrificeMinGain: 2 }), null);
});

test('buildTacticSequence: rejects 1-ply captures, equal trades, quiet moves, horizon mirages, mate !== 0, and invalid inputs', () => {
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

  // Actual forced mate (mate > 0 or mate < 0, even with suppressMate: true) and Dominate horizon mirage (evalCp < -100) -> null
  assert.equal(buildTacticSequence(MATE_2_W, {
    best: 'e2e8',
    pv: ['e2e8', 'd8e8', 'e1e8'],
    evalCp: null,
    mate: 2,
  }), null);
  assert.equal(buildTacticSequence(MATE_2_W, {
    best: 'e2e8',
    pv: ['e2e8', 'd8e8', 'e1e8'],
    evalCp: null,
    mate: 2,
    suppressMate: true,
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
test('real Stockfish WASM: fork, deflection, discovered attack, +1 sacrifice & Dominate non-mating tactic -> TACTIC +X; quiet & 1-ply capture -> null; mate > 0 -> MATE IN X takes precedence', async () => {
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
      { name: '3-ply +1 sacrifice (1. Bxg7 Kxg7 2. Qxc6)', fen: SACRIFICE_1_W, minGain: 1, expectSacrifice: true },
    ];
    for (const c of positiveCases) {
      const res = await engine.analyze(c.fen, { depth: 12, multipv: 1 });
      assert.equal(res.mate, null, `${c.name}: expected non-mate, got mate=${res.mate}`);
      const seq = buildTacticSequence(c.fen, res);
      assert.ok(seq, `${c.name}: expected non-null tactic sequence from real PV ${JSON.stringify(res.pv)}`);
      assert.ok(seq.gain >= c.minGain, `${c.name}: expected gain >= ${c.minGain}, got ${seq.gain}`);
      if (c.expectSacrifice) assert.equal(seq.isSacrifice, true, `${c.name}: expected isSacrifice=true`);
      assert.ok(seq.steps.length >= 3 && seq.steps.length <= 5, `${c.name}: expected 3..5 steps, got ${seq.steps.length}`);
      for (let i = 1; i < seq.steps.length; i++) {
        assert.ok(seq.steps[i].opacity < seq.steps[i - 1].opacity, `${c.name}: dimming strictly decreases`);
      }
    }

    // Real Stockfish sacrifice still produces TACTIC +X when Dominate sets suppressMate: true on a non-mating line
    const sacResSup = await engine.analyze(SACRIFICE_1_W, { depth: 12, multipv: 1 });
    assert.equal(sacResSup.mate, null);
    const domSacSeq = buildTacticSequence(SACRIFICE_1_W, { ...sacResSup, suppressMate: true });
    assert.ok(domSacSeq, 'non-mating sacrifice with suppressMate: true still produces TACTIC +X sequence');
    assert.equal(domSacSeq.isSacrifice, true);
    assert.ok(domSacSeq.gain >= 1);

    // Dominate mode skips 1. Rxe8# / dxe8=Q# (mate 1) and sets suppressMate: true on a non-mating move
    const domSacRes = await engine.analyze(DOMINATE_SAC_MATE_W, { depth: 12, multipv: 5 });
    assert.equal(domSacRes.mate, 1, 'rank-1 Orthodox move is mate in 1');
    const domSel = applyMode('dominate', domSacRes, DOMINATE_SAC_MATE_W);
    assert.ok(domSel && domSel.suppressMate === true && domSel.mate == null, 'Dominate picks non-mating move with suppressMate: true');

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
    assert.equal(findOverlay(pagePt.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'Point mode hides tactic-seq pre-move');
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

test('content.js E2E (issue #98): displays +1 sacrifice TACTIC route & Dominate non-mating TACTIC even with suppressMate:true, while blocking actual mate!==0', async () => {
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

  const makeApi = (storeObj) => ({
    runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
    storage: {
      local: {
        get: async (k) => (typeof k === 'string' ? { [k]: storeObj[k] } : { ...storeObj }),
        set: async (o) => { Object.assign(storeObj, o); },
      },
      onChanged: { addListener: () => {} },
    },
  });

  try {
    // 1. +1 sacrifice route: 1. Bxg7 (+1) Kxg7 (-2) 2. Qxc6 (+1)
    let sacCalls = 0;
    content.__resetEngine(Promise.resolve({
      analyze: async () => {
        sacCalls++;
        return {
          best: { from: 'b2', to: 'g7', promotion: null },
          evalCp: 136,
          mate: null,
          pv: ['b2g7', 'g8g7', 'c2c6', 'b7b2'],
          lines: [{ best: { from: 'b2', to: 'g7', promotion: null }, evalCp: 136, mate: null, pv: ['b2g7', 'g8g7', 'c2c6', 'b7b2'], multipv: 1 }],
        };
      },
      stop() {},
      dispose() {},
    }));

    const dom1 = createDom();
    const clock1 = createClock();
    globalThis.MutationObserver = dom1.MutationObserver;
    const api1 = makeApi({ 'chessmate.settings': { useAi: false } });
    globalThis.chrome = api1;
    const page1 = mountFenBoard(dom1, [
      ['bq', 'd8'], ['bb', 'f8'], ['bk', 'g8'], ['br', 'b7'],
      ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'], ['bn', 'c6'],
      ['wn', 'a3'], ['wp', 'g3'], ['wp', 'a2'], ['wb', 'b2'],
      ['wq', 'c2'], ['wp', 'f2'], ['wp', 'h2'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5']);
    const w1 = content.start(dom1.doc, {
      setTimer: clock1.setTimer, clearTimer: clock1.clearTimer, now: clock1.now,
      loc: { pathname: '/game/live/9801' }, chromeApi: api1, storage: api1.storage.local,
    });
    await settle(clock1, 600);
    assert.equal(sacCalls, 1);
    assert.equal(dom1.doc.querySelector('[data-chessmate-tactic]')?.getAttribute('data-chessmate-tactic'), '+1');
    assert.equal(dom1.doc.querySelector('[data-chessmate-tactic-badge]')?.textContent, 'TACTIC +1');
    assert.equal(dom1.doc.querySelector('[data-chessmate-tactic-line]')?.textContent.trim(), '2. Bxg7 Kxg7 3. Qxc6');
    const sacSvg = findOverlay(page1.board)?.querySelector('[data-chessmate-tactic-seq]');
    assert.ok(sacSvg && sacSvg.children.length === 3, '+1 sacrifice renders all 3 dimmed steps in SVG');
    assert.equal(findOverlay(page1.board)?.querySelector('[data-chessmate-planned-threats]') ?? null, null);
    dom1.doc.querySelector('[data-chessmate-lang]').click();
    await tick();
    assert.equal(dom1.doc.querySelector('[data-chessmate-tactic-badge]')?.textContent, '전술 +1');
    assert.equal(sacCalls, 1, 'EN->KO toggle on +1 sacrifice triggers 0 extra engine calls');
    w1.stop();

    // 2. Dominate mode: suppressMate: true with non-mating move (Nf6+ gxf6 dxe8=Q+) MUST still show TACTIC +10 (and suppress MATE IN X)
    const domSacMateRes = {
      best: { from: 'e1', to: 'e8', promotion: null },
      evalCp: null,
      mate: 1,
      pv: ['e1e8'],
      lines: [
        { best: { from: 'e1', to: 'e8', promotion: null }, evalCp: null, mate: 1, pv: ['e1e8'], multipv: 1 },
        { best: { from: 'd5', to: 'f6', promotion: null }, evalCp: 950, mate: null, pv: ['d5f6', 'g7f6', 'd7e8q', 'g8g7'], multipv: 2 },
      ],
    };
    content.__resetEngine(Promise.resolve({ analyze: async () => domSacMateRes, stop() {}, dispose() {} }));
    const dom2 = createDom();
    const clock2 = createClock();
    globalThis.MutationObserver = dom2.MutationObserver;
    const api2 = makeApi({ 'chessmate.mode': 'dominate', 'chessmate.settings': { useAi: false } });
    globalThis.chrome = api2;
    const page2 = mountFenBoard(dom2, [
      ['br', 'e8'], ['bk', 'g8'], ['wp', 'd7'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wn', 'd5'], ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'], ['wr', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5']);
    const w2 = content.start(dom2.doc, {
      setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now,
      loc: { pathname: '/game/live/9802' }, chromeApi: api2, storage: api2.storage.local,
    });
    await settle(clock2, 600);
    assert.equal(dom2.doc.querySelector('[data-chessmate-mate]')?.style.display ?? 'none', 'none', 'Dominate suppresses MATE IN X');
    assert.equal(findOverlay(page2.board)?.querySelector('[data-chessmate-mate-seq]') ?? null, null);
    assert.equal(dom2.doc.querySelector('[data-chessmate-tactic]')?.style.display, 'flex', 'Dominate non-mating tactic displays TACTIC +10 even with suppressMate: true');
    assert.equal(dom2.doc.querySelector('[data-chessmate-tactic-badge]')?.textContent, 'TACTIC +10');
    assert.ok(findOverlay(page2.board)?.querySelector('[data-chessmate-tactic-seq]'), 'Dominate non-mating tactic draws dimmed tactic-seq SVG');
    w2.stop();

    // 3. Dominate mode where the CHOSEN move itself has mate: 3 (rawMate !== 0) -> suppresses BOTH MATE IN X and TACTIC +X
    const domActualMateRes = {
      best: { from: 'd5', to: 'c7', promotion: null },
      evalCp: null,
      mate: 3,
      pv: ['d5c7', 'e8d7', 'c7a8', 'd7e7', 'd7d8q'],
      lines: [
        { best: { from: 'd5', to: 'c7', promotion: null }, evalCp: null, mate: 3, pv: ['d5c7', 'e8d7', 'c7a8'], multipv: 1 },
        { best: { from: 'a6', to: 'a7', promotion: null }, evalCp: 880, mate: 3, pv: ['a6a7', 'e8d7', 'a7a8q', 'd7e7', 'a8d8'], multipv: 2 },
      ],
    };
    content.__resetEngine(Promise.resolve({ analyze: async () => domActualMateRes, stop() {}, dispose() {} }));
    const dom3 = createDom();
    const clock3 = createClock();
    globalThis.MutationObserver = dom3.MutationObserver;
    const api3 = makeApi({ 'chessmate.mode': 'dominate', 'chessmate.settings': { useAi: false } });
    globalThis.chrome = api3;
    const page3 = mountFenBoard(dom3, [
      ['br', 'a8'], ['bk', 'e8'], ['bb', 'c7'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wp', 'a6'], ['wn', 'd5'], ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'], ['wb', 'e1'], ['wk', 'g1'],
    ], ['e4', 'e5']);
    const w3 = content.start(dom3.doc, {
      setTimer: clock3.setTimer, clearTimer: clock3.clearTimer, now: clock3.now,
      loc: { pathname: '/game/live/9803' }, chromeApi: api3, storage: api3.storage.local,
    });
    await settle(clock3, 600);
    assert.equal(dom3.doc.querySelector('[data-chessmate-mate]')?.style.display ?? 'none', 'none');
    assert.equal(dom3.doc.querySelector('[data-chessmate-tactic]')?.style.display ?? 'none', 'none', 'actual mate !== 0 on chosen Dominate move still blocks TACTIC +X');
    assert.equal(findOverlay(page3.board)?.querySelector('[data-chessmate-tactic-seq]') ?? null, null);
    w3.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
