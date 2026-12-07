// Comprehensive tests for M7.10 ('mastermind' Coaching Mode + Superhuman Vision branching future paths, issue #84 & #92).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVisionBranches, VISION_TIERS, VISION_OUTCOMES, VISION_MAX_BRANCHES, VISION_MAX_PLIES,
} from '../src/vision.js';
import { COACHING_MODE_KEY, DEFAULT_COACHING_MODE } from '../src/feedback.js';
import { DEFAULT_MODE, MODE_KEY } from '../src/modes.js';
import { HINT_LEVEL_KEY } from '../src/hints.js';
import { LANG_KEY } from '../src/i18n.js';
import { applyMove } from '../src/san.js';
import { findOverlay } from '../src/overlay.js';
import { findPanel } from '../src/panel.js';
import { realEngine } from './sf-helper.js';
import { createDom, createClock, tick } from './fakedom.js';

const AFTER_E4_BLACK_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
const AFTER_D4_NF6_WHITE_FEN = 'rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 1 2';
const STALEMATE_FEN = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';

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

// ---- 1. Pure unit tests for buildVisionBranches ----
test('buildVisionBranches: 2-ply default, strict opp-POV best-first sort, userReply/paired chips, explicit maxPlies overrides, phase metadata, likelihood/outcome tiers, and EN/KO labels', () => {
  assert.equal(VISION_MAX_BRANCHES, 3);
  assert.equal(VISION_MAX_PLIES, 2);
  assert.equal(VISION_TIERS[1].opacityStart, 0.80);
  assert.equal(VISION_TIERS[1].opacityEnd, 0.55);
  assert.equal(VISION_TIERS[2].opacityStart, 0.50);
  assert.equal(VISION_TIERS[2].opacityEnd, 0.32);
  assert.equal(VISION_TIERS[3].opacityStart, 0.30);
  assert.equal(VISION_TIERS[3].opacityEnd, 0.20);

  // Opponent is Black; engine scores are from Black's (side-to-move) POV:
  // Intentionally out-of-order multipv ranks so strict opp-POV descending sort is verified:
  //   e7e5: opp +30 cp  -> Branch #1 (user -30 cp, 'counterplay')
  //   b8c6: opp -80 cp  -> Branch #2 (user +80 cp, 'steady')
  //   d7d5: opp -190 cp -> Branch #3 (user +190 cp, 'winning')
  const res = {
    lines: [
      { multipv: 2, best: 'd7d5', evalCp: -190, mate: null, pv: ['d7d5', 'e4d5', 'd8d5'] },
      { multipv: 1, best: 'b8c6', evalCp: -80, mate: null, pv: ['b8c6', 'f1b5', 'a7a6'] },
      { multipv: 3, best: 'e7e5', evalCp: 30, mate: null, pv: ['e7e5', 'g1f3', 'b8c6'] },
    ],
  };

  // Default 2-ply branches (M7.11: oppMove -> userReply) sorted best-first by opp POV
  const defaultTwoPly = buildVisionBranches(AFTER_E4_BLACK_FEN, res, { lang: 'en' });
  assert.equal(defaultTwoPly.length, 3);

  const b1 = defaultTwoPly[0];
  assert.equal(b1.branch, 1);
  assert.equal(b1.tier, 1);
  assert.equal(b1.phase, 'vision');
  assert.equal(b1.oppColor, 'b');
  assert.equal(b1.userColor, 'w');
  assert.equal(b1.oppSan, 'e5');
  assert.equal(b1.userReplySan, 'Nf3');
  assert.equal(b1.userReply?.san, 'Nf3');
  assert.equal(b1.userReply?.side, 'user');
  assert.equal(b1.evalCp, -30);
  assert.equal(b1.evalLabel, '-0.3');
  assert.equal(b1.outcomeTier, 'counterplay');
  assert.equal(b1.outcomeLabel, 'Sharp counterplay');
  assert.equal(b1.color, VISION_OUTCOMES.counterplay.stroke);
  assert.equal(b1.chipLabel, '1. …e5 → Nf3 (-0.3)');
  assert.equal(b1.lineText, '1... e5 2. Nf3');
  assert.deepEqual(b1.steps.map((s) => [s.ply, s.side, s.san, s.opacity]), [
    [1, 'opp', 'e5', 0.8],
    [2, 'user', 'Nf3', 0.55],
  ]);

  const b2 = defaultTwoPly[1];
  assert.equal(b2.branch, 2);
  assert.equal(b2.tier, 2);
  assert.equal(b2.oppSan, 'Nc6');
  assert.equal(b2.userReplySan, 'Bb5');
  assert.equal(b2.evalCp, 80);
  assert.equal(b2.evalLabel, '+0.8');
  assert.equal(b2.outcomeTier, 'steady');
  assert.equal(b2.outcomeLabel, 'Steady advantage');
  assert.equal(b2.color, VISION_OUTCOMES.steady.stroke);
  assert.equal(b2.chipLabel, '2. …Nc6 → Bb5 (+0.8)');
  assert.equal(b2.lineText, '1... Nc6 2. Bb5');
  assert.deepEqual(b2.steps.map((s) => [s.ply, s.side, s.san, s.opacity]), [
    [1, 'opp', 'Nc6', 0.5],
    [2, 'user', 'Bb5', 0.32],
  ]);
  assert.ok(b1.steps[0].strokeWidth > b2.steps[0].strokeWidth);

  const b3 = defaultTwoPly[2];
  assert.equal(b3.branch, 3);
  assert.equal(b3.tier, 3);
  assert.equal(b3.oppSan, 'd5');
  assert.equal(b3.userReplySan, 'exd5');
  assert.equal(b3.evalCp, 190);
  assert.equal(b3.evalLabel, '+1.9');
  assert.equal(b3.outcomeTier, 'winning');
  assert.equal(b3.outcomeLabel, 'Winning edge');
  assert.equal(b3.color, VISION_OUTCOMES.winning.stroke);
  assert.equal(b3.chipLabel, '3. …d5 → exd5 (+1.9)');
  assert.equal(b3.lineText, '1... d5 2. exd5');
  assert.deepEqual(b3.steps.map((s) => [s.ply, s.side, s.san, s.opacity]), [
    [1, 'opp', 'd5', 0.3],
    [2, 'user', 'exd5', 0.2],
  ]);
  assert.ok(b2.steps[0].strokeWidth > b3.steps[0].strokeWidth);

  // Plan phase also defaults to 2-ply
  const planTwoPly = buildVisionBranches(AFTER_E4_BLACK_FEN, res, { lang: 'en', phase: 'plan' });
  assert.equal(planTwoPly[0].phase, 'plan');
  assert.equal(planTwoPly[1].phase, 'plan');
  assert.equal(planTwoPly[0].steps.length, 2);
  assert.equal(planTwoPly[0].chipLabel, '1. …e5 → Nf3 (-0.3)');

  // Explicit maxPlies: 1 override (clean 1-ply)
  const explicitOnePly = buildVisionBranches(AFTER_E4_BLACK_FEN, res, { lang: 'en', maxPlies: 1 });
  assert.equal(explicitOnePly[0].steps.length, 1);
  assert.equal(explicitOnePly[0].userReply, null);
  assert.equal(explicitOnePly[0].userReplySan, null);
  assert.equal(explicitOnePly[0].chipLabel, '1. …e5 (-0.3)');

  // Explicit maxPlies: 3 multi-ply override still works cleanly
  const enBranches3 = buildVisionBranches(AFTER_E4_BLACK_FEN, res, { lang: 'en', maxPlies: 3 });
  assert.equal(enBranches3.length, 3);
  assert.equal(enBranches3[0].userReplySan, 'Nf3');
  assert.equal(enBranches3[0].chipLabel, '1. …e5 → Nf3 (-0.3)');
  assert.equal(enBranches3[0].lineText, '1... e5 2. Nf3 Nc6');
  assert.deepEqual(enBranches3[0].steps.map((s) => [s.ply, s.side, s.san, s.opacity]), [
    [1, 'opp', 'e5', 0.8],
    [2, 'user', 'Nf3', 0.68],
    [3, 'opp', 'Nc6', 0.55],
  ]);
  assert.deepEqual(enBranches3[1].steps.map((s) => s.opacity), [0.5, 0.41, 0.32]);
  assert.deepEqual(enBranches3[2].steps.map((s) => s.opacity), [0.3, 0.25, 0.2]);

  // Korean localization
  const koBranches = buildVisionBranches(AFTER_E4_BLACK_FEN, res, { lang: 'ko', maxPlies: 3 });
  assert.equal(koBranches[0].outcomeLabel, '상대 반격 주의');
  assert.equal(koBranches[1].outcomeLabel, '안정적 우위');
  assert.equal(koBranches[2].outcomeLabel, '우세 국면');
  assert.equal(koBranches[1].chipLabel, '2. …Nc6 → Bb5 (+0.8)');

  // White opponent turn (user plays Black): no '…' prefix, tie-breaking by multipv, mate ordering, dedupe duplicate root move
  const whiteOppRes = {
    lines: [
      { multipv: 2, best: 'g1f3', evalCp: 0, mate: null, pv: ['g1f3', 'd7d5', 'c2c4'] }, // 0.0 tie, multipv 2 -> #2
      { multipv: 1, best: 'e2e4', evalCp: 0, mate: null, pv: ['e2e4', 'c7c5'] }, // 0.0 tie, multipv 1 -> #1
      { multipv: 3, best: 'c2c4', evalCp: null, mate: -2, pv: ['c2c4', 'f6e4', 'b1c3'] }, // opp mate -2 => user +M2 ('winning') -> #3
      { multipv: 4, best: 'c2c4', evalCp: null, mate: -1, pv: ['c2c4', 'e7e6'] }, // duplicate c2c4 (worse opp score)
    ],
  };
  const whiteOpp = buildVisionBranches(AFTER_D4_NF6_WHITE_FEN, whiteOppRes, { lang: 'en' });
  assert.equal(whiteOpp.length, 3, 'sorts equal scores by multipv ascending and puts worse opp mate after 0.0');
  assert.equal(whiteOpp[0].oppColor, 'w');
  assert.equal(whiteOpp[0].userColor, 'b');
  assert.equal(whiteOpp[0].oppSan, 'e4');
  assert.equal(whiteOpp[0].userReplySan, 'c5');
  assert.equal(whiteOpp[0].evalLabel, '0.0');
  assert.equal(whiteOpp[0].chipLabel, '1. e4 → c5 (0.0)');
  assert.equal(whiteOpp[1].chipLabel, '2. Nf3 → d5 (0.0)');
  assert.equal(whiteOpp[2].evalLabel, '+M2');
  assert.equal(whiteOpp[2].outcomeTier, 'winning');
  assert.equal(whiteOpp[2].chipLabel, '3. c4 → Ne4 (+M2)');
  assert.equal(whiteOpp[2].lineText, '2. c4 Ne4');
});

test('buildVisionBranches: strict shortest-mate & opp-POV descending sort, 1-ply terminal/short-PV fallback, illegal moves, stalemate, malformed FEN', () => {
  // Shortest opponent mate first: mate: 1 > mate: 2 > evalCp: +120 > evalCp: -40 > mate: -3 > mate: -1
  const mateOrder = buildVisionBranches(AFTER_E4_BLACK_FEN, {
    lines: [
      { multipv: 1, best: 'd7d5', evalCp: -40, pv: ['d7d5', 'e4d5'] },
      { multipv: 2, best: 'e7e5', evalCp: null, mate: 2, pv: ['e7e5', 'g1f3'] },
      { multipv: 3, best: 'c7c5', evalCp: null, mate: 1, pv: ['c7c5', 'g1f3'] },
    ],
  });
  assert.deepEqual(mateOrder.map((b) => [b.branch, b.oppSan, b.evalLabel]), [
    [1, 'c5', '-M1'],
    [2, 'e5', '-M2'],
    [3, 'd5', '+0.4'],
  ]);

  // Stops cleanly on terminal mate move, sets userReply=null, and omits '→' in chipLabel
  const mateLeafFen = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'; // White opp to move: 1. Ra8#
  const mateLeaf = buildVisionBranches(mateLeafFen, {
    lines: [{ multipv: 1, best: 'a1a8', evalCp: null, mate: 1, pv: ['a1a8', 'g8h7'] }],
  });
  assert.equal(mateLeaf.length, 1);
  assert.equal(mateLeaf[0].steps.length, 1);
  assert.equal(mateLeaf[0].steps[0].san, 'Ra8#');
  assert.equal(mateLeaf[0].userReply, null);
  assert.equal(mateLeaf[0].userReplySan, null);
  assert.equal(mateLeaf[0].chipLabel, '1. Ra8# (-M1)');
  assert.equal(mateLeaf[0].evalLabel, '-M1');
  assert.equal(mateLeaf[0].outcomeTier, 'counterplay');

  // Single-move PV also falls back cleanly to 1-ply chip without '→'
  const oneMovePv = buildVisionBranches(AFTER_E4_BLACK_FEN, {
    lines: [{ multipv: 1, best: 'e7e5', evalCp: -30, pv: ['e7e5'] }],
  });
  assert.equal(oneMovePv[0].steps.length, 1);
  assert.equal(oneMovePv[0].userReply, null);
  assert.equal(oneMovePv[0].userReplySan, null);
  assert.equal(oneMovePv[0].chipLabel, '1. …e5 (+0.3)');

  // Corrupt / illegal / stalemate / prototype-polluting inputs never throw
  assert.deepEqual(buildVisionBranches(STALEMATE_FEN, { lines: [{ multipv: 1, best: 'h8g8', pv: ['h8g8'] }] }), []);
  assert.deepEqual(buildVisionBranches(AFTER_E4_BLACK_FEN, { lines: [{ multipv: 1, best: 'e1e8', pv: ['e1e8'] }] }), []);
  assert.deepEqual(buildVisionBranches('', { best: 'e7e5' }), []);
  assert.deepEqual(buildVisionBranches('invalid fen', { best: 'e7e5' }), []);
  assert.deepEqual(buildVisionBranches(AFTER_E4_BLACK_FEN, null), []);
  assert.deepEqual(buildVisionBranches(AFTER_E4_BLACK_FEN, { lines: [Object.create(null)] }), []);
  assert.deepEqual(buildVisionBranches('8/8/8/8/8/8/8/8 w - - 0 1', { best: 'a1a2' }), []);
});

// ---- 2. Real Stockfish WASM integration ----
test('real Stockfish WASM: MultiPV=3 produces 2-ply paired Superhuman Vision on opponent turn and 2-ply ENEMY PLAN on post-best FEN', async () => {
  const sf = await realEngine();
  try {
    // Black to move after 1. e4 e5 2. Nf3 (balanced rich position -> 3 distinct MultiPV lines)
    const oppTurnFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
    const res = await sf.analyze(oppTurnFen, { movetime: 250, multipv: 3 });
    assert.ok(Array.isArray(res.lines) && res.lines.length >= 2, 'Stockfish returns >= 2 MultiPV lines');

    // Default 2-ply opponent Vision (opp -> user)
    const branches2Ply = buildVisionBranches(oppTurnFen, res, { maxBranches: 3, lang: 'en' });
    assert.ok(branches2Ply.length >= 2 && branches2Ply.length <= 3, `expected 2-3 2-ply vision branches, got ${branches2Ply.length}`);
    for (let i = 0; i < branches2Ply.length; i++) {
      const b = branches2Ply[i];
      assert.equal(b.phase, 'vision');
      assert.equal(b.steps.length, 2, 'default builds 2-ply opp->user pair');
      assert.equal(b.steps[0].side, 'opp');
      assert.equal(b.steps[1].side, 'user');
      assert.ok(b.userReply && b.userReplySan === b.steps[1].san);
      assert.ok(b.chipLabel.includes(` → ${b.userReplySan}`), `chipLabel includes paired reply: ${b.chipLabel}`);
      if (i > 0 && branches2Ply[i - 1].evalCp != null && b.evalCp != null) {
        // User eval increases monotonically as opp POV score decreases
        assert.ok(branches2Ply[i - 1].evalCp <= b.evalCp, 'sorted best-first by opponent-POV score descending');
      }
    }

    // Explicit maxPlies: 1 override still returns 1-ply cleanly
    const branches1Ply = buildVisionBranches(oppTurnFen, res, { maxBranches: 3, maxPlies: 1, lang: 'en' });
    assert.equal(branches1Ply[0].steps.length, 1);
    assert.equal(branches1Ply[0].userReply, null);

    // Explicit maxPlies: 3 still works cleanly
    const branches = buildVisionBranches(oppTurnFen, res, { maxBranches: 3, maxPlies: 3, lang: 'en' });
    assert.ok(branches.length >= 2 && branches.length <= 3, `expected 2-3 vision branches, got ${branches.length}`);

    const seenFirst = new Set();
    for (let i = 0; i < branches.length; i++) {
      const b = branches[i];
      assert.equal(b.branch, i + 1);
      assert.equal(b.tier, i + 1);
      assert.equal(b.oppColor, 'b');
      assert.ok(b.steps.length >= 1 && b.steps.length <= 3);
      assert.equal(b.steps[0].side, 'opp');
      if (b.steps.length >= 2) assert.equal(b.steps[1].side, 'user');
      if (b.steps.length >= 3) assert.equal(b.steps[2].side, 'opp');
      assert.ok(!seenFirst.has(b.oppMove.uci), 'each branch explores a distinct opponent reply');
      seenFirst.add(b.oppMove.uci);
      assert.ok(Object.keys(VISION_OUTCOMES).includes(b.outcomeTier));
    }
    if (branches.length >= 2) {
      assert.ok(branches[0].strokeWidth > branches[1].strokeWidth);
      assert.ok(branches[0].opacityStart > branches[1].opacityStart);
    }

    // User turn -> applyMove(fen, best) -> MultiPV=3 ENEMY PLAN (2-ply default)
    const userTurnFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const fenAfterBest = applyMove(userTurnFen, 'f1b5');
    assert.ok(fenAfterBest, 'applyMove(userFen, 3. Bb5) returns post-move FEN');
    const planRes = await sf.analyze(fenAfterBest, { movetime: 250, multipv: 3 });
    const planBranches = buildVisionBranches(fenAfterBest, planRes, { maxBranches: 3, lang: 'en', phase: 'plan' });
    assert.ok(planBranches.length >= 2 && planBranches.length <= 3, `expected 2-3 ENEMY PLAN branches, got ${planBranches.length}`);
    for (const pb of planBranches) {
      assert.equal(pb.phase, 'plan');
      assert.equal(pb.oppColor, 'b');
      assert.equal(pb.steps.length, 2, 'ENEMY PLAN defaults to 2-ply opp->user');
      assert.equal(pb.steps[0].side, 'opp');
      assert.equal(pb.steps[1].side, 'user');
      assert.ok(pb.userReplySan && pb.chipLabel.includes(` → ${pb.userReplySan}`));
    }
  } finally {
    sf.dispose();
  }
});

// ---- 3. End-to-end content.js Mastermind integration ----
test('content.js E2E: mastermind preserves DEFAULT_COACHING_MODE=full, delivers 2-ply opp->user Superhuman Vision & ENEMY PLAN sorted best-first, hits 0ms cache on best move, spotlights 2-ply pairs, enforces Hint Ladder spoiler safety, translates EN/KO with 0 SF calls, and gates cleanly', async () => {
  assert.equal(DEFAULT_COACHING_MODE, 'full', 'CRITICAL: default coaching mode remains full');
  assert.equal(DEFAULT_MODE, 'orthodox', 'CRITICAL: default play mode remains orthodox');

  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  const e4ResUserTurn = {
    best: { from: 'f1', to: 'c4', promotion: null },
    evalCp: 45,
    mate: null,
    pv: ['f1c4', 'g8f6', 'd2d3'],
    lines: [
      { best: { from: 'f1', to: 'c4', promotion: null }, evalCp: 45, mate: null, pv: ['f1c4', 'g8f6', 'd2d3'], multipv: 1 },
      { best: { from: 'f1', to: 'b5', promotion: null }, evalCp: 35, mate: null, pv: ['f1b5', 'a7a6'], multipv: 2 },
    ],
  };

  // Presumed enemy replies after 3. Bc4 on turn 1 (2-ply PVs)
  const bc4PlanRes = {
    best: { from: 'g8', to: 'f6', promotion: null },
    evalCp: -55,
    mate: null,
    pv: ['g8f6', 'd2d3'],
    lines: [
      { best: { from: 'g8', to: 'f6', promotion: null }, evalCp: -55, mate: null, pv: ['g8f6', 'd2d3'], multipv: 1 },
      { best: { from: 'f8', to: 'c5', promotion: null }, evalCp: -70, mate: null, pv: ['f8c5', 'c2c3'], multipv: 2 },
      { best: { from: 'f7', to: 'f5', promotion: null }, evalCp: -10, mate: null, pv: ['f7f5', 'd2d4'], multipv: 3 },
    ],
  };

  // After White plays alternative 3. Bb5, opponent (Black) to move: MultiPV=3 opponent continuations (out-of-order scores to verify best-first sorting)
  const oppTurnVisionRes = {
    best: { from: 'a7', to: 'a6', promotion: null },
    evalCp: -80, // user +0.8 ('steady')
    mate: null,
    pv: ['a7a6', 'b5a4', 'g8f6'],
    lines: [
      { best: { from: 'a7', to: 'a6', promotion: null }, evalCp: -80, mate: null, pv: ['a7a6', 'b5a4', 'g8f6'], multipv: 1 },
      { best: { from: 'g8', to: 'f6', promotion: null }, evalCp: -190, mate: null, pv: ['g8f6', 'e1g1', 'f8e7'], multipv: 2 },
      { best: { from: 'f7', to: 'f5', promotion: null }, evalCp: -10, mate: null, pv: ['f7f5', 'b1c3', 'f5e4'], multipv: 3 },
    ],
  };

  // Next user turn after 3... g5 -> White best 4. Ba4
  const userTurnBackRes = {
    best: { from: 'b5', to: 'a4', promotion: null },
    evalCp: 90,
    mate: null,
    pv: ['b5a4', 'g8f6', 'e1g1'],
    lines: [
      { best: { from: 'b5', to: 'a4', promotion: null }, evalCp: 90, mate: null, pv: ['b5a4', 'g8f6', 'e1g1'], multipv: 1 },
    ],
  };

  // Enemy presumed replies after 4. Ba4 (also exact opponent turn board if White plays 4. Ba4!)
  const ba4PlanRes = {
    best: { from: 'g8', to: 'f6', promotion: null },
    evalCp: -95,
    mate: null,
    pv: ['g8f6', 'e1g1', 'f8e7'],
    lines: [
      { best: { from: 'g8', to: 'f6', promotion: null }, evalCp: -95, mate: null, pv: ['g8f6', 'e1g1', 'f8e7'], multipv: 1 },
      { best: { from: 'd7', to: 'd6', promotion: null }, evalCp: -160, mate: null, pv: ['d7d6', 'c2c3'], multipv: 2 },
      { best: { from: 'b7', to: 'b5', promotion: null }, evalCp: -15, mate: null, pv: ['b7b5', 'a4b3'], multipv: 3 },
    ],
  };

  try {
    const store = {
      [COACHING_MODE_KEY]: 'mastermind',
      [HINT_LEVEL_KEY]: 'full',
      'chessmate.settings': { useAi: false },
      'chessmate.blunderAlerts': true,
      'chessmate.threatAlerts': true,
      'chessmate.threatPlanner': true,
    };
    const listeners = [];
    const storage = {
      get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }),
      set: async (o) => { Object.assign(store, o); },
    };
    const api = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage, onChanged: { addListener: (fn) => listeners.push(fn) } },
    };
    globalThis.chrome = api;

    let phase = 'user_start';
    let resolveDeferredUser = null;
    const analyzeCalls = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (fen, opts) => {
        analyzeCalls.push({ fen, multipv: opts?.multipv, movetime: opts?.movetime });
        if (phase === 'user_start') return opts?.multipv === 3 ? bc4PlanRes : e4ResUserTurn;
        if (phase === 'opp_vision') return oppTurnVisionRes;
        if (phase === 'user_back_deferred') {
          if (opts?.multipv === 5) return new Promise((r) => { resolveDeferredUser = r; });
          if (opts?.multipv === 3) return ba4PlanRes;
          return { best: { from: 'b5', to: 'a4', promotion: null }, evalCp: 20, mate: null, pv: ['b5a4'], lines: [{ best: { from: 'b5', to: 'a4', promotion: null }, evalCp: 20, mate: null, pv: ['b5a4'], multipv: 1 }] };
        }
        if (phase === 'user_back') return opts?.multipv === 3 ? ba4PlanRes : userTurnBackRes;
        return ba4PlanRes;
      },
      stop() {},
      dispose() {},
    }));

    // Mount Ruy Lopez / Italian setup after 1. e4 e5 2. Nf3 Nc6 -> White's turn (ply 4)
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3', 'Nc6'] });
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('g1', 'f3');
    dom.movePiece('b8', 'c6');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));

    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/8401' }, chromeApi: api, storage,
    });

    await settle(clock, 700);
    // 1. User's turn in Mastermind ('full' hint level): Full overlay + 2-ply ENEMY PLAN on fenAfterBest (3. Bc4)
    const root = findPanel(dom.doc);
    assert.ok(root, 'panel mounted');
    assert.equal(dom.doc.querySelector('[data-chessmate-coaching]')?.value, 'mastermind');
    assert.equal(root.getAttribute('data-chessmate-coaching-mode'), 'mastermind');
    assert.equal(dom.doc.querySelector('[data-chessmate-move]').style.display, 'flex', 'Full overlay suggestion visible on user turn');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'best move arrow drawn on user turn');
    const planLayer1 = findOverlay(page.board)?.querySelector('[data-chessmate-vision]');
    assert.equal(planLayer1?.getAttribute('data-chessmate-vision-phase'), 'plan', 'user turn draws ENEMY PLAN SVG');
    assert.equal(planLayer1?.children.length, 3);
    assert.equal(planLayer1?.children[0]?.children.length, 2, 'ENEMY PLAN draws 2-ply opp->user arrows');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'flex', 'ENEMY PLAN panel shown on user turn');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'ENEMY PLAN');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …f5 → d4 (+0.1)');

    // Play an alternative move 3. Bb5 (!== recommended 3. Bc4): misses fenAfterBc4 cache -> fast opp turn search
    phase = 'opp_vision';
    const callsBeforeOpp = analyzeCalls.length;
    dom.movePiece('f1', 'b5');
    page.addMove('Bb5');
    await tick();
    await settle(clock, 700);

    // 2. Opponent's turn in Mastermind: MultiPV=3 movetime=350 search for Vision, followed by speculative ponder (MultiPV=5)
    const oppCalls = analyzeCalls.slice(callsBeforeOpp);
    const visionCall = oppCalls.find((c) => c.multipv === 3 && c.movetime === 350);
    assert.ok(visionCall, `expected MultiPV=3 movetime=350 search on opp turn, got ${JSON.stringify(oppCalls)}`);
    assert.equal(oppCalls.filter((c) => c.multipv === 3).length, 1, 'single shared MultiPV=3 opponent prediction on opp turn');

    const svg = findOverlay(page.board);
    assert.ok(svg, 'board SVG present on opponent turn');
    assert.equal(svg.querySelector('[data-chessmate-arrow]') ?? null, null, 'pre-move user arrow cleared on opp turn');
    const visionLayer = svg.querySelector('[data-chessmate-vision]');
    assert.ok(visionLayer, '<g data-chessmate-vision> layer drawn');
    assert.equal(visionLayer.getAttribute('data-chessmate-vision-phase'), 'vision');
    assert.equal(visionLayer.children.length, 3, 'all 3 branching opponent paths rendered');
    for (const branchG of visionLayer.children) {
      assert.equal(branchG.children.length, 2, 'opponent turn renders 2-ply opp(dashed)->user(solid) arrows per branch');
      assert.equal(branchG.children[0].getAttribute('data-chessmate-vision-side'), 'opp');
      assert.ok(branchG.children[0].children[0].getAttribute('stroke-dasharray'), 'opp step is dashed');
      assert.equal(branchG.children[1].getAttribute('data-chessmate-vision-side'), 'user');
      assert.equal(branchG.children[1].children[0].getAttribute('stroke-dasharray'), null, 'user reply step is solid');
    }

    const visionPanel = dom.doc.querySelector('[data-chessmate-vision-panel]');
    assert.equal(visionPanel?.style.display, 'flex', 'SUPERHUMAN VISION panel rendered');
    assert.equal(visionPanel?.getAttribute('data-chessmate-vision-phase'), 'vision');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'SUPERHUMAN VISION');
    const chip1 = dom.doc.querySelector('[data-chessmate-vision-chip="1"]');
    const chip2 = dom.doc.querySelector('[data-chessmate-vision-chip="2"]');
    const chip3 = dom.doc.querySelector('[data-chessmate-vision-chip="3"]');
    // Sorted best-first from opponent's POV: f7f5 (-10) -> a7a6 (-80) -> g8f6 (-190)
    assert.equal(chip1?.textContent, '1. …f5 → Nc3 (+0.1)');
    assert.equal(chip2?.textContent, '2. …a6 → Ba4 (+0.8)');
    assert.equal(chip3?.textContent, '3. …Nf6 → O-O (+1.9)');

    // 3. Hovering chip #2 spotlights BOTH opp(dashed) + user(solid) arrows of branch 2 with 0 Stockfish calls; leaving restores all 3
    const callsBeforeHover = analyzeCalls.length;
    chip2.dispatchEvent({ type: 'mouseenter' });
    assert.equal(analyzeCalls.length, callsBeforeHover, 'hover spotlight triggers 0 Stockfish calls');
    const hlLayer = findOverlay(page.board)?.querySelector('[data-chessmate-vision]');
    assert.equal(hlLayer?.getAttribute('data-chessmate-vision-highlight'), '2');
    const hlBranch2 = hlLayer?.querySelector('[data-chessmate-vision-branch="2"]');
    assert.equal(hlBranch2?.getAttribute('data-chessmate-vision-highlighted'), 'true');
    assert.ok(Number(hlBranch2?.children[0]?.getAttribute('opacity')) >= 0.9, 'opp dashed step boosted on hover');
    assert.ok(Number(hlBranch2?.children[1]?.getAttribute('opacity')) >= 0.85, 'user solid reply step boosted on hover');
    assert.equal(hlLayer?.querySelector('[data-chessmate-vision-branch="1"]')?.getAttribute('data-chessmate-vision-dimmed'), 'true');
    chip2.dispatchEvent({ type: 'mouseleave' });
    const restoredLayer = findOverlay(page.board)?.querySelector('[data-chessmate-vision]');
    assert.equal(restoredLayer?.getAttribute('data-chessmate-vision-highlight'), null);
    assert.equal(restoredLayer?.querySelector('[data-chessmate-vision-dimmed="true"]'), null);

    // 4. Live EN <-> KO toggle updates vision UI with ZERO Stockfish calls
    const callsBeforeLang = analyzeCalls.length;
    for (const fn of listeners) fn({ [LANG_KEY]: { newValue: 'ko' } }, 'local');
    await tick();
    assert.equal(analyzeCalls.length, callsBeforeLang, 'EN -> KO triggers 0 Stockfish calls');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, '슈퍼휴먼 비전');
    assert.match(chip3.getAttribute('title'), /우세 국면/);
    for (const fn of listeners) fn({ [LANG_KEY]: { newValue: 'en' } }, 'local');
    await tick();
    assert.equal(analyzeCalls.length, callsBeforeLang, 'KO -> EN triggers 0 Stockfish calls');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'SUPERHUMAN VISION');

    // 5. Mode switching on opponent's turn: mastermind -> full immediately clears vision; full -> mastermind restores from cache (0 SF calls)
    const sel = dom.doc.querySelector('[data-chessmate-coaching]');
    const callsBeforeSwitch = analyzeCalls.length;
    sel.value = 'full';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'switching mastermind -> full clears vision SVG');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'none', 'switching mastermind -> full hides vision panel');

    sel.value = 'mastermind';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-vision]'), 'switching full -> mastermind restores vision SVG');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'flex', 'switching full -> mastermind restores vision panel');
    assert.equal(analyzeCalls.length, callsBeforeSwitch, 'mode switch reuses scheduler cache cleanly');

    // 6. Opponent moves (g7 -> g5, out of opening book): stale enemy-turn vision clears IMMEDIATELY before user's best resolves, then 2-ply ENEMY PLAN renders once 4. Ba4 resolves
    phase = 'user_back_deferred';
    dom.movePiece('g7', 'g5');
    page.addMove('g5');
    await settle(clock, 200);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'enemy-turn vision SVG clears immediately on opp->user transition');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'none', 'enemy-turn vision panel hides immediately while user move thinks');
    await settle(clock, 450);

    phase = 'user_back';
    assert.ok(resolveDeferredUser, 'user turn best-move search active');
    resolveDeferredUser(userTurnBackRes);
    await settle(clock, 400);

    assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.style.display, 'flex', 'user turn displays Full overlay move');
    const planLayer2 = findOverlay(page.board)?.querySelector('[data-chessmate-vision]');
    assert.ok(planLayer2, 'ENEMY PLAN SVG rendered after recommended move settles');
    assert.equal(planLayer2.getAttribute('data-chessmate-vision-phase'), 'plan');
    assert.equal(visionPanel?.style.display, 'flex');
    assert.equal(visionPanel?.getAttribute('data-chessmate-vision-phase'), 'plan');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'ENEMY PLAN');
    assert.equal(visionPanel?.getAttribute('aria-label'), "Enemy's presumed next moves");
    // Sorted best-first from opponent's POV: b7b5 (-15) -> g8f6 (-95) -> d7d6 (-160)
    assert.equal(chip1?.textContent, '1. …b5 → Bb3 (+0.2)');
    assert.equal(chip2?.textContent, '2. …Nf6 → O-O (+1.0)');
    assert.equal(chip3?.textContent, '3. …d6 → c3 (+1.6)');

    // Hovering + EN <-> KO on ENEMY PLAN triggers 0 extra Stockfish calls
    const callsBeforePlanInteract = analyzeCalls.length;
    chip2.dispatchEvent({ type: 'mouseenter' });
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]')?.getAttribute('data-chessmate-vision-highlight'), '2');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]')?.getAttribute('data-chessmate-vision-phase'), 'plan');
    chip2.dispatchEvent({ type: 'mouseleave' });
    for (const fn of listeners) fn({ [LANG_KEY]: { newValue: 'ko' } }, 'local');
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, '상대 예상 응수');
    assert.equal(visionPanel?.getAttribute('aria-label'), '최선수 이후 상대 예상 응수');
    for (const fn of listeners) fn({ [LANG_KEY]: { newValue: 'en' } }, 'local');
    await tick();
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'ENEMY PLAN');
    assert.equal(analyzeCalls.length, callsBeforePlanInteract, 'ENEMY PLAN hover + EN/KO toggle trigger 0 Stockfish calls');

    // Spoiler safety: Hint Ladder piece/principle clears ENEMY PLAN immediately; full restores from cache (0 SF calls)
    const callsBeforeHintToggle = analyzeCalls.length;
    dom.doc.querySelector('[data-chessmate-hint-level="piece"]').click();
    await tick();
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'piece hint hides ENEMY PLAN SVG (spoiler safety)');
    assert.equal(visionPanel?.style.display, 'none', 'piece hint hides ENEMY PLAN panel');
    dom.doc.querySelector('[data-chessmate-hint-level="principle"]').click();
    await tick();
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'principle hint hides ENEMY PLAN SVG (spoiler safety)');
    assert.equal(visionPanel?.style.display, 'none', 'principle hint hides ENEMY PLAN panel');
    dom.doc.querySelector('[data-chessmate-hint-level="full"]').click();
    await tick();
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]')?.getAttribute('data-chessmate-vision-phase'), 'plan', 'full hint restores ENEMY PLAN SVG from cache');
    assert.equal(visionPanel?.style.display, 'flex', 'full hint restores ENEMY PLAN panel');
    assert.equal(analyzeCalls.length, callsBeforeHintToggle, 'Hint Ladder toggle triggers 0 extra Stockfish calls');

    // Switching full <-> mastermind on user turn preserves panel suggestion & restores ENEMY PLAN from cache with 0 extra Stockfish calls
    const callsUserTurn = analyzeCalls.length;
    sel.value = 'full';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    await settle(clock, 350);
    assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.style.display, 'flex', 'mastermind -> full keeps user move suggestion');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'mastermind -> full clears ENEMY PLAN');
    sel.value = 'mastermind';
    sel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    await settle(clock, 350);
    assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.style.display, 'flex', 'full -> mastermind keeps user move suggestion');
    assert.equal(visionPanel?.style.display, 'flex', 'full -> mastermind restores ENEMY PLAN');
    assert.equal(analyzeCalls.length, callsUserTurn, 'toggling full <-> mastermind on user turn triggers 0 extra Stockfish calls');

    // 7. Cache hit synergy: playing recommended 4. Ba4 transitions ENEMY PLAN -> SUPERHUMAN VISION in 0ms with 0 extra Stockfish calls on Ba4!
    phase = 'opp_ba4_cached';
    const callsBeforePlayBest = analyzeCalls.length;
    dom.movePiece('b5', 'a4');
    page.addMove('Ba4');
    await tick();
    await settle(clock, 400);
    const callsAfterPlayBest = analyzeCalls.slice(callsBeforePlayBest);
    assert.equal(callsAfterPlayBest.filter((c) => c.multipv === 3).length, 0, 'playing recommended move reuses ENEMY PLAN cache with 0 extra MultiPV=3 calls');
    assert.ok(callsAfterPlayBest.every((c) => c.multipv === 5), `only speculative ponder (MultiPV=5) runs after ENEMY PLAN reuse, got ${JSON.stringify(callsAfterPlayBest)}`);
    const cachedOppLayer = findOverlay(page.board)?.querySelector('[data-chessmate-vision]');
    assert.ok(cachedOppLayer, 'SUPERHUMAN VISION renders on opponent turn from ENEMY PLAN cache');
    assert.equal(cachedOppLayer.getAttribute('data-chessmate-vision-phase'), 'vision');
    assert.equal(visionPanel?.getAttribute('data-chessmate-vision-phase'), 'vision');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'SUPERHUMAN VISION');

    // Game-over (#22 inactive gate) -> clears vision cleanly
    dom.body.appendChild(el(dom, 'div', 'game-over-modal-component', 'Draw'));
    await tick();
    await settle(clock, 200);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'game-over clears vision SVG');
    assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'none', 'game-over hides vision panel');

    assert.equal(dom.runaway, false, 'MO runaway never triggered');
    watcher.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('content.js E2E: mastermind delivers full-overlay tactic/mate/planned/alt-appraisal on user turn, discards stale opp vision searches, and does ZERO vision work in non-mastermind modes', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    // Part A: Full overlay features work identically in 'mastermind' mode (TACTIC +5 + Alt Move Appraisal)
    const storeA = {
      [COACHING_MODE_KEY]: 'mastermind',
      'chessmate.settings': { useAi: false },
      'chessmate.blunderAlerts': true,
      'chessmate.threatAlerts': true,
      'chessmate.threatPlanner': true,
    };
    const storageA = {
      get: async (k) => (typeof k === 'string' ? { [k]: storeA[k] } : { ...storeA }),
      set: async (o) => { Object.assign(storeA, o); },
    };
    const apiA = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storageA, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiA;

    const knightForkRes = {
      best: { from: 'd5', to: 'c7', promotion: null },
      evalCp: 320,
      mate: null,
      pv: ['d5c7', 'e8e7', 'c7a8'],
      lines: [
        { best: { from: 'd5', to: 'c7', promotion: null }, evalCp: 320, mate: null, pv: ['d5c7', 'e8e7', 'c7a8'], multipv: 1 },
        { best: { from: 'c2', to: 'c3', promotion: null }, evalCp: 305, mate: null, pv: ['c2c3'], multipv: 2 },
      ],
    };

    let sfPhase = 'fork';
    const callsA = [];
    content.__resetEngine(Promise.resolve({
      analyze: async (_fen, opts) => {
        callsA.push(opts?.multipv ?? 1);
        return (sfPhase === 'fork'
          ? knightForkRes
          : { best: 'e8e7', evalCp: -305, mate: null, pv: ['e8e7', 'd5c7', 'e7d6'], lines: [{ best: 'e8e7', evalCp: -305, mate: null, pv: ['e8e7', 'd5c7', 'e7d6'], multipv: 1 }] });
      },
      stop() {},
      dispose() {},
    }));

    const domA = createDom();
    const clockA = createClock();
    globalThis.MutationObserver = domA.MutationObserver;
    const pageA = mountFenBoard(domA, [
      ['br', 'a8'], ['bk', 'e8'], ['bp', 'a7'], ['bp', 'f7'], ['bp', 'g7'], ['bp', 'h7'],
      ['wn', 'd5'], ['wp', 'c2'], ['wp', 'f2'], ['wp', 'g2'], ['wp', 'h2'], ['wk', 'g1'],
    ], ['e4', 'e5']);

    const wA = content.start(domA.doc, {
      setTimer: clockA.setTimer, clearTimer: clockA.clearTimer, now: clockA.now,
      loc: { pathname: '/game/live/8402' }, chromeApi: apiA, storage: storageA,
    });
    await settle(clockA, 600);
    assert.equal(domA.doc.querySelector('[data-chessmate-tactic-badge]')?.textContent, 'TACTIC +5', 'Mastermind shows TACTIC +X on user turn');
    assert.ok(findOverlay(pageA.board)?.querySelector('[data-chessmate-tactic-seq]'), 'Mastermind draws tactic sequence SVG on user turn');
    assert.ok(!callsA.includes(3), 'TACTIC +X precedence suppresses ENEMY PLAN Stockfish search');
    assert.equal(findOverlay(pageA.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'no ENEMY PLAN SVG while TACTIC +X is active');
    assert.equal(domA.doc.querySelector('[data-chessmate-vision-panel]')?.style.display || 'none', 'none', 'no ENEMY PLAN panel while TACTIC +X is active');

    // Play strong alternative move c2c3 instead of d5c7 -> tracker onMoveJudged runs alt-move appraisal cleanly in mastermind!
    sfPhase = 'after_c3';
    domA.movePiece('c2', 'c3');
    pageA.addMove('c3');
    await tick();
    await settle(clockA, 700);
    const bannerA = domA.doc.querySelector('[data-chessmate-banner]');
    assert.equal(bannerA?.getAttribute('data-chessmate-banner'), 'alt_good', 'Mastermind keeps alt-move appraisal on user move');
    wA.stop();

    // Part B: Late-resolving opp vision search after switching mastermind -> full MUST NOT draw
    const domB = createDom();
    const clockB = createClock();
    globalThis.MutationObserver = domB.MutationObserver;
    const storeB = { [COACHING_MODE_KEY]: 'mastermind', 'chessmate.settings': { useAi: false } };
    const storageB = { get: async (k) => (typeof k === 'string' ? { [k]: storeB[k] } : { ...storeB }), set: async () => {} };
    const apiB = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storageB, onChanged: { addListener: () => {} } } };
    globalThis.chrome = apiB;

    let resolveLateVision;
    content.__resetEngine(Promise.resolve({
      analyze: async (_fen, opts) => {
        if (opts?.multipv === 3) {
          return new Promise((r) => { resolveLateVision = r; });
        }
        return { best: 'e2e4', evalCp: 20, mate: null, pv: ['e2e4'] };
      },
      stop() {},
      dispose() {},
    }));

    const pageB = domB.makeLivePage({ moveListEmpty: false, moves: ['e4'] });
    domB.movePiece('e2', 'e4');
    domB.body.appendChild(el(domB, 'button', 'abort-button', 'Abort'));
    const wB = content.start(domB.doc, {
      setTimer: clockB.setTimer, clearTimer: clockB.clearTimer, now: clockB.now,
      loc: { pathname: '/game/live/8403' }, chromeApi: apiB, storage: storageB,
    });
    await settle(clockB, 300);
    assert.ok(resolveLateVision, 'opp turn vision search started');
    // Switch mode before search resolves
    const selB = domB.doc.querySelector('[data-chessmate-coaching]');
    selB.value = 'full';
    selB.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    resolveLateVision({
      best: 'e7e5',
      evalCp: -30,
      pv: ['e7e5', 'g1f3', 'b8c6'],
      lines: [{ best: 'e7e5', evalCp: -30, pv: ['e7e5', 'g1f3', 'b8c6'], multipv: 1 }],
    });
    await tick();
    assert.equal(findOverlay(pageB.board)?.querySelector('[data-chessmate-vision]') ?? null, null, 'stale vision response after switching to full is dropped');
    assert.equal(domB.doc.querySelector('[data-chessmate-vision-panel]')?.style.display || 'none', 'none');
    wB.stop();

    // Part C: Background MultiPV=3 opp-turn prediction runs in full/point/post_game with ZERO Vision SVG/panel UI, and strictly 0 calls in disabled
    for (const mode of ['full', 'point', 'post_game', 'disabled']) {
      const domC = createDom();
      const clockC = createClock();
      globalThis.MutationObserver = domC.MutationObserver;
      const storeC = { [COACHING_MODE_KEY]: mode, 'chessmate.settings': { useAi: false } };
      const storageC = { get: async (k) => (typeof k === 'string' ? { [k]: storeC[k] } : { ...storeC }), set: async () => {} };
      const apiC = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storageC, onChanged: { addListener: () => {} } } };
      globalThis.chrome = apiC;

      const callsC = [];
      content.__resetEngine(Promise.resolve({
        analyze: async (_fen, opts) => {
          callsC.push(opts?.multipv ?? 1);
          return { best: 'e7e5', evalCp: -20, mate: null, pv: ['e7e5'] };
        },
        stop() {},
        dispose() {},
      }));
      const pageC = domC.makeLivePage({ moveListEmpty: false, moves: ['e4'] }); // Black opponent turn
      domC.movePiece('e2', 'e4');
      domC.body.appendChild(el(domC, 'button', 'abort-button', 'Abort'));
      const wC = content.start(domC.doc, {
        setTimer: clockC.setTimer, clearTimer: clockC.clearTimer, now: clockC.now,
        loc: { pathname: `/game/live/8404_${mode}` }, chromeApi: apiC, storage: storageC,
      });
      await settle(clockC, 800);
      if (mode === 'disabled') {
        assert.equal(callsC.length, 0, 'disabled: strictly 0 engine searches');
      } else {
        assert.ok(callsC.includes(3), `${mode}: runs background MultiPV=3 opp-turn prediction (calls=${JSON.stringify(callsC)})`);
      }
      assert.equal(findOverlay(pageC.board)?.querySelector('[data-chessmate-vision]') ?? null, null, `${mode}: zero vision SVG`);
      assert.equal(domC.doc.querySelector('[data-chessmate-vision-panel]'), null, `${mode}: zero vision panel DOM created`);
      wC.stop();
    }
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('content.js E2E: ENEMY PLAN enforces startup piece/principle spoiler safety, MATE IN X precedence, Vibe switch re-search, and terminal checkmate guard (issue #92)', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    // 1. Startup with Hint Ladder = 'piece' or 'principle' -> ZERO MultiPV=3 ENEMY PLAN search
    for (const lvl of ['piece', 'principle']) {
      const store = {
        [COACHING_MODE_KEY]: 'mastermind',
        [HINT_LEVEL_KEY]: lvl,
        'chessmate.settings': { useAi: false },
      };
      const storage = { get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }), set: async (o) => { Object.assign(store, o); } };
      const api = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storage, onChanged: { addListener: () => {} } } };
      globalThis.chrome = api;

      const calls = [];
      content.__resetEngine(Promise.resolve({
        analyze: async (_fen, opts) => {
          calls.push(opts?.multipv ?? 1);
          return {
            best: { from: 'g1', to: 'f3', promotion: null },
            evalCp: 40,
            pv: ['g1f3', 'b8c6'],
            lines: [{ best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 40, pv: ['g1f3', 'b8c6'], multipv: 1 }],
          };
        },
        stop() {},
        dispose() {},
      }));

      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;
      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
      dom.movePiece('e2', 'e4');
      dom.movePiece('e7', 'e5');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: `/game/live/9201_${lvl}` }, chromeApi: api, storage,
      });
      await settle(clock, 700);
      assert.ok(!calls.includes(3), `${lvl}: startup Hint Ladder skips MultiPV=3 ENEMY PLAN search (calls=${JSON.stringify(calls)})`);
      assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null, `${lvl}: no ENEMY PLAN SVG`);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display || 'none', 'none', `${lvl}: no ENEMY PLAN panel`);
      w.stop();
    }

    // 2. MATE IN X precedence -> ZERO MultiPV=3 ENEMY PLAN search on forced mate position
    {
      const store = {
        [COACHING_MODE_KEY]: 'mastermind',
        [HINT_LEVEL_KEY]: 'full',
        'chessmate.settings': { useAi: false },
      };
      const storage = { get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }), set: async () => {} };
      const api = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storage, onChanged: { addListener: () => {} } } };
      globalThis.chrome = api;

      const calls = [];
      content.__resetEngine(Promise.resolve({
        analyze: async (_fen, opts) => {
          calls.push(opts?.multipv ?? 1);
          return {
            best: { from: 'd1', to: 'f3', promotion: null },
            evalCp: null,
            mate: 2,
            pv: ['d1f3', 'b8c6', 'f3f7'],
            lines: [{ best: { from: 'd1', to: 'f3', promotion: null }, evalCp: null, mate: 2, pv: ['d1f3', 'b8c6', 'f3f7'], multipv: 1 }],
          };
        },
        stop() {},
        dispose() {},
      }));

      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;
      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
      dom.movePiece('e2', 'e4');
      dom.movePiece('e7', 'e5');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: '/game/live/9202' }, chromeApi: api, storage,
      });
      await settle(clock, 700);
      assert.equal(dom.doc.querySelector('[data-chessmate-mate-badge]')?.textContent, 'MATE IN 2', 'MATE IN 2 renders');
      assert.ok(!calls.includes(3), 'MATE IN X precedence skips ENEMY PLAN Stockfish search');
      assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display || 'none', 'none');
      w.stop();
    }

    // 3. Play Mode / Vibe switch updates ENEMY PLAN to match newly selected best move
    {
      const store = {
        [COACHING_MODE_KEY]: 'mastermind',
        [HINT_LEVEL_KEY]: 'full',
        [MODE_KEY]: 'orthodox',
        'chessmate.settings': { useAi: false },
      };
      const storage = { get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }), set: async (o) => { Object.assign(store, o); } };
      const api = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storage, onChanged: { addListener: () => {} } } };
      globalThis.chrome = api;

      // In position after 1. e4 e5, orthodox best is Nf3 (safe), while aggressive WIDE_MULTIPV offers sacrificial Nxe5 (-10cp) or f4!
      const orthoInitial = {
        best: { from: 'g1', to: 'f3', promotion: null },
        evalCp: 40,
        mate: null,
        pv: ['g1f3', 'b8c6'],
        lines: [
          { best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 40, mate: null, pv: ['g1f3', 'b8c6'], multipv: 1 },
        ],
      };
      // Under aggressive mode, f2f4 (King's Gambit advance) or d2d4 is chosen within tolerance:
      // aggressive picks sharpest among top lines within gap -> put Nf3 (+40) and sharp f4 (+30, pawn sacrifice/thrust)
      const wideModesRes = {
        best: { from: 'g1', to: 'f3', promotion: null },
        evalCp: 40,
        mate: null,
        pv: ['g1f3', 'b8c6'],
        lines: [
          { best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 40, mate: null, pv: ['g1f3', 'b8c6'], multipv: 1 },
          { best: { from: 'd1', to: 'h5', promotion: null }, evalCp: 20, mate: null, pv: ['d1h5', 'b8c6'], multipv: 2 },
        ],
      };
      const planCalls = [];
      content.__resetEngine(Promise.resolve({
        analyze: async (fen, opts) => {
          if (opts?.multipv === 3) {
            planCalls.push(fen);
            if (fen.includes('4p2Q')) { // FEN after 1. e4 e5 2. Qh5
              return { best: 'g7g6', evalCp: -25, lines: [{ best: 'g7g6', evalCp: -25, pv: ['g7g6'], multipv: 1 }] };
            }
            return { best: 'b8c6', evalCp: -40, lines: [{ best: 'b8c6', evalCp: -40, pv: ['b8c6'], multipv: 1 }] };
          }
          if ((opts?.multipv ?? 1) >= 10) return wideModesRes;
          return orthoInitial;
        },
        stop() {},
        dispose() {},
      }));

      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;
      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
      dom.movePiece('e2', 'e4');
      dom.movePiece('e7', 'e5');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: '/game/live/9203' }, chromeApi: api, storage,
      });
      await settle(clock, 700);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'ENEMY PLAN');
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …Nc6 (+0.4)');

      // Switch Vibe orthodox -> aggressive: triggers async WIDE_MULTIPV -> picks d1h5 -> re-runs ENEMY PLAN for fenAfterQh5!
      dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
      await settle(clock, 700);
      assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.children[0]?.textContent, 'Qh5');
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …g6 (+0.3)');
      assert.ok(planCalls.some((f) => f.includes('4p2Q')), 'ENEMY PLAN searched post-Qh5 FEN after Vibe switch');
      w.stop();
    }

    // 4. Terminal checkmate move (best leaves opponent with 0 legal moves) -> skips ENEMY PLAN cleanly
    {
      const store = {
        [COACHING_MODE_KEY]: 'mastermind',
        [HINT_LEVEL_KEY]: 'full',
        'chessmate.settings': { useAi: false },
      };
      const storage = { get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }), set: async () => {} };
      const api = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storage, onChanged: { addListener: () => {} } } };
      globalThis.chrome = api;

      const calls = [];
      content.__resetEngine(Promise.resolve({
        analyze: async (_fen, opts) => {
          calls.push(opts?.multipv ?? 1);
          return {
            best: { from: 'd8', to: 'h4', promotion: null }, // Fool's mate: 2... Qh4# (0 legal replies!)
            evalCp: null,
            mate: null,
            pv: ['d8h4'],
            lines: [{ best: { from: 'd8', to: 'h4', promotion: null }, evalCp: null, mate: null, pv: ['d8h4'], multipv: 1 }],
          };
        },
        stop() {},
        dispose() {},
      }));

      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;
      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['f3', 'e5', 'g4'], flipped: true });
      page.board.className = 'board flipped';
      dom.movePiece('f2', 'f3');
      dom.movePiece('e7', 'e5');
      dom.movePiece('g2', 'g4');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: '/game/live/9204' }, chromeApi: api, storage,
      });
      await settle(clock, 700);
      assert.ok(!calls.includes(3), 'terminal checkmate move skips MultiPV=3 ENEMY PLAN search');
      assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]') ?? null, null);
      w.stop();
    }
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});

test('content.js regression: stale in-flight syncVision promise cannot wipe out cached SUPERHUMAN VISION or cached ENEMY PLAN (PR #93 QA)', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  try {
    // Race 1: Alt move into cached opponent position while ENEMY PLAN is in flight
    {
      const store = {
        [COACHING_MODE_KEY]: 'mastermind',
        [HINT_LEVEL_KEY]: 'full',
        'chessmate.settings': { useAi: false },
      };
      const storage = { get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }), set: async () => {} };
      const api = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storage, onChanged: { addListener: () => {} } } };
      globalThis.chrome = api;

      let deferBc4Plan = false;
      let resolveStalePlan = null;
      content.__resetEngine(Promise.resolve({
        analyze: async (fen, opts) => {
          if (opts?.multipv === 3) {
            if (deferBc4Plan && fen.includes('2B1P3')) {
              return new Promise((r) => { resolveStalePlan = r; });
            }
            return {
              best: 'a7a6',
              evalCp: -80,
              pv: ['a7a6'],
              lines: [
                { best: 'a7a6', evalCp: -80, pv: ['a7a6'], multipv: 1 },
                { best: 'g8f6', evalCp: -120, pv: ['g8f6'], multipv: 2 },
              ],
            };
          }
          // On user turn 5 (with Bf1 on f1 -> rank 1 RNBQKB1R), recommend 5. Bc4 while alternative 5. Bb5 repeats cached P0!
          if (fen.includes('RNBQKB1R')) {
            return {
              best: { from: 'f1', to: 'c4', promotion: null },
              evalCp: 45,
              pv: ['f1c4', 'g8f6'],
              lines: [{ best: { from: 'f1', to: 'c4', promotion: null }, evalCp: 45, pv: ['f1c4', 'g8f6'], multipv: 1 }],
            };
          }
          return {
            best: { from: 'f1', to: 'b5', promotion: null },
            evalCp: 40,
            pv: ['f1b5'],
            lines: [{ best: { from: 'f1', to: 'b5', promotion: null }, evalCp: 40, pv: ['f1b5'], multipv: 1 }],
          };
        },
        stop() {},
        dispose() {},
      }));

      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;
      // 1. e4 e5 2. Nf3 Nc6 3. Bb5 (opponent turn P0) -> caches SUPERHUMAN VISION for P0
      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'] });
      dom.movePiece('e2', 'e4');
      dom.movePiece('e7', 'e5');
      dom.movePiece('g1', 'f3');
      dom.movePiece('b8', 'c6');
      dom.movePiece('f1', 'b5');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: '/game/live/9301' }, chromeApi: api, storage,
      });
      await settle(clock, 600);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'SUPERHUMAN VISION');

      // 3... Rb8 -> 4. Bf1 -> 4... Ra8 -> now user turn U_user with 5. Bc4 recommended
      dom.movePiece('a8', 'b8');
      page.addMove('Rb8');
      await settle(clock, 600);
      dom.movePiece('b5', 'f1');
      page.addMove('Bf1');
      await settle(clock, 600);

      deferBc4Plan = true;
      dom.movePiece('b8', 'a8');
      page.addMove('Ra8');
      await settle(clock, 700);
      assert.ok(resolveStalePlan, 'ENEMY PLAN search for 5. Bc4 started in flight');

      // Play alternative 5. Bb5 (into cached P0!) BEFORE 5. Bc4 ENEMY PLAN resolves
      dom.movePiece('f1', 'b5');
      page.addMove('Bb5');
      await settle(clock, 500);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'SUPERHUMAN VISION', 'cached SUPERHUMAN VISION renders immediately');
      assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]')?.getAttribute('data-chessmate-vision-phase'), 'vision');

      // Late resolution of stale 5. Bc4 ENEMY PLAN MUST NOT wipe out cached SUPERHUMAN VISION!
      resolveStalePlan({ best: 'g8f6', evalCp: -40, lines: [{ best: 'g8f6', evalCp: -40, pv: ['g8f6'], multipv: 1 }] });
      await tick();
      await settle(clock, 200);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'flex', 'late ENEMY PLAN resolution did not hide cached SUPERHUMAN VISION panel');
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'SUPERHUMAN VISION');
      assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]')?.getAttribute('data-chessmate-vision-phase'), 'vision', 'late ENEMY PLAN resolution did not clear cached SUPERHUMAN VISION SVG');
      w.stop();
    }

    // Race 2: Vibe A -> B (B ENEMY PLAN in flight) -> A (cached) -> B late resolution MUST NOT wipe A
    {
      const store = {
        [COACHING_MODE_KEY]: 'mastermind',
        [HINT_LEVEL_KEY]: 'full',
        [MODE_KEY]: 'orthodox',
        'chessmate.settings': { useAi: false },
      };
      const storage = { get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }), set: async (o) => { Object.assign(store, o); } };
      const api = { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) }, storage: { local: storage, onChanged: { addListener: () => {} } } };
      globalThis.chrome = api;

      const orthoRes = {
        best: { from: 'g1', to: 'f3', promotion: null },
        evalCp: 40,
        pv: ['g1f3', 'b8c6'],
        lines: [{ best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 40, pv: ['g1f3', 'b8c6'], multipv: 1 }],
      };
      const wideRes = {
        best: { from: 'g1', to: 'f3', promotion: null },
        evalCp: 40,
        pv: ['g1f3', 'b8c6'],
        lines: [
          { best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 40, pv: ['g1f3', 'b8c6'], multipv: 1 },
          { best: { from: 'd1', to: 'h5', promotion: null }, evalCp: 20, pv: ['d1h5', 'b8c6'], multipv: 2 },
        ],
      };

      let resolveStaleVibeBPlan = null;
      content.__resetEngine(Promise.resolve({
        analyze: async (fen, opts) => {
          if (opts?.multipv === 3) {
            if (fen.includes('4p2Q')) { // Vibe B (Qh5) ENEMY PLAN held in flight
              return new Promise((r) => { resolveStaleVibeBPlan = r; });
            }
            return {
              best: 'b8c6',
              evalCp: -40,
              pv: ['b8c6'],
              lines: [{ best: 'b8c6', evalCp: -40, pv: ['b8c6'], multipv: 1 }],
            };
          }
          if ((opts?.multipv ?? 1) >= 10) return wideRes;
          return orthoRes;
        },
        stop() {},
        dispose() {},
      }));

      const dom = createDom();
      const clock = createClock();
      globalThis.MutationObserver = dom.MutationObserver;
      const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
      dom.movePiece('e2', 'e4');
      dom.movePiece('e7', 'e5');
      dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
      const w = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: '/game/live/9302' }, chromeApi: api, storage,
      });
      await settle(clock, 700);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …Nc6 (+0.4)', 'Vibe A (orthodox) ENEMY PLAN cached & shown');

      // Switch Vibe A (orthodox) -> B (aggressive): starts in-flight ENEMY PLAN for Qh5
      dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
      await settle(clock, 300);
      assert.ok(resolveStaleVibeBPlan, 'Vibe B (aggressive) ENEMY PLAN search started in flight');

      // Switch immediately back Vibe B -> A (cached in scheduler!)
      dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
      await tick();
      await settle(clock, 200);
      assert.equal(dom.doc.querySelector('[data-chessmate-move]')?.children[0]?.textContent, 'Nf3');
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'flex');
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …Nc6 (+0.4)', 'Vibe A ENEMY PLAN restored from cache');

      // Now Vibe B's stale ENEMY PLAN promise resolves late -> MUST NOT wipe out Vibe A's cached ENEMY PLAN!
      resolveStaleVibeBPlan({ best: 'g7g6', evalCp: -25, lines: [{ best: 'g7g6', evalCp: -25, pv: ['g7g6'], multipv: 1 }] });
      await tick();
      await settle(clock, 200);
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-panel]')?.style.display, 'flex', 'late Vibe B resolution did not wipe Vibe A ENEMY PLAN panel');
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-badge]')?.textContent, 'ENEMY PLAN');
      assert.equal(dom.doc.querySelector('[data-chessmate-vision-chip="1"]')?.textContent, '1. …Nc6 (+0.4)');
      assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-vision]')?.getAttribute('data-chessmate-vision-phase'), 'plan', 'late Vibe B resolution did not clear Vibe A SVG');
      w.stop();
    }
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
