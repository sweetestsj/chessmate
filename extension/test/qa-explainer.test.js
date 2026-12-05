// QA (issue #26 / issue #31): adversarial tests for engine explainer, zero-delay panel,
// opt-in AI races, options DOM wiring, Gemini defaults, and real Stockfish fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { explainMove, sanitize, IDEAS, MAX_WORDS, MAX_CHARS } from '../src/explainer.js';
import { moveFacts } from '../src/san.js';
import {
  PROVIDERS, DEFAULT_SETTINGS, SETTINGS_KEY,
  buildPrompt, buildRequest, createRationaleService, fallbackText, getSettings, saveSettings,
} from '../src/rationale.js';
import { createPanel, createPanelFlow, requestRationale, reasonLine } from '../src/panel.js';
import { createSuggestionController, applyMode, MODES } from '../src/modes.js';
import { evaluateGameState } from '../src/gamestate.js';
import { createDom, createClock, tick } from './fakedom.js';
import { realEngine } from './sf-helper.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

function assertCleanWhy(t, label = '') {
  assert.equal(typeof t, 'string', `${label}: string expected`);
  assert.ok(t.length > 0 && t.length <= MAX_CHARS, `${label}: len=${t.length}: ${t}`);
  assert.ok(words(t) <= MAX_WORDS, `${label}: words=${words(t)}: ${t}`);
  assert.equal(t.split(/[.!?]+/).filter(Boolean).length, 1, `${label}: 1 sentence expected: ${t}`);
  assert.doesNotMatch(t, /^(?:This move|Playing |It is important|Here(?:'s| is) why)/i, `${label}: ${t}`);
  assert.doesNotMatch(t, /prepare for action|improve your position|set up future play|Stockfish likes/i, `${label}: ${t}`);
  assert.doesNotMatch(t, /[<>*#`]|\n|\bundefined\b|\bnull\b/, `${label}: ${t}`);
}

// ============================================================================
// 1. Adversarial chess-logic & input-safety coverage for explainer.js
// ============================================================================

test('QA explainer: pins, blocked rays, pinned defenders, skewers, en passant, double check, castling+check, promotions', () => {
  // Absolute pin vs blocked ray (3 enemy pieces on ray must NOT claim pin)
  const absPin = explainMove({ fen: 'r1bqkbnr/ppp2ppp/2np4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 4', best: 'f1b5' });
  assertCleanWhy(absPin, 'absolute pin');
  assert.equal(absPin, 'Pin the knight to the king to restrict its movement.');

  const blockedRay = explainMove({ fen: '4k3/3n4/2p5/8/8/8/5B2/4K3 w - - 0 1', best: 'f2b6' });
  assertCleanWhy(blockedRay, 'blocked 3-piece ray');
  assert.doesNotMatch(blockedRay, /Pin|Skewer/i);

  // Relative pin to a HIGHER-value defended queen (Be3 -> Nf6 -> Qd8) is a real pin
  const relPinHigher = explainMove({ fen: 'rnbqkb1r/pppp1ppp/5n2/4p3/3PP3/2N5/PPP2PPP/R1BQKBNR w KQkq - 0 4', best: 'c1g5' });
  assertCleanWhy(relPinHigher, 'relative pin N to Q');
  assert.equal(relPinHigher, 'Pin the knight to the queen to restrict its movement.');

  // Relative pin by Queen to an UNDEFENDED Rook IS a real pin (Qxe8 wins free R if N moves)
  const relPinUndefHigherVal = explainMove({ fen: '4r1k1/8/3p4/4n3/8/8/8/Q5K1 w - - 0 1', best: 'a1e1' });
  assertCleanWhy(relPinUndefHigherVal, 'Q pins N to undefended R');
  assert.equal(relPinUndefHigherVal, 'Pin the knight to the rook to restrict its movement.');

  // Relative pin by Queen to a DEFENDED Rook (5 < 9) must NOT claim pin
  const relPinDefLowerVal = explainMove({ fen: '4rk2/8/3p4/4n3/8/8/8/Q5K1 w - - 0 1', best: 'a1e1' });
  assertCleanWhy(relPinDefLowerVal, 'Q vs N + defended R');
  assert.doesNotMatch(relPinDefLowerVal, /Pin/i);

  // Pinned defender: Nc6 pinned to Ke8 by Bb5 -> Qxd5 wins an undefended pawn
  const pinnedDef = explainMove({ fen: 'r1b1kbnr/ppp2ppp/2n5/1B1p4/8/8/PPP1PPPP/RNBQK1NR w KQkq - 0 1', best: 'd1d5' });
  assertCleanWhy(pinnedDef, 'pinned defender');
  assert.equal(pinnedDef, 'Win the undefended pawn on d5.');

  // En passant: undefended, equal trade, and discovered check
  const epFree = explainMove({ fen: '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', best: 'e5d6' });
  assertCleanWhy(epFree, 'ep undefended');
  assert.equal(epFree, 'Win the undefended pawn on d6.');

  const epTrade = explainMove({ fen: '4k3/4p3/8/3pP3/8/8/8/4K3 w - d6 0 1', best: 'e5d6', pv: ['e5d6', 'e7d6'] });
  assertCleanWhy(epTrade, 'ep equal trade');
  assert.equal(epTrade, 'Capture the pawn en passant to trade pawns and open lines.');

  const epDiscCheck = explainMove({ fen: '8/8/8/R2Pp2k/8/8/8/4K3 w - e6 0 1', best: 'd5e6' });
  assertCleanWhy(epDiscCheck, 'ep discovered check');
  assert.match(epDiscCheck, /discovered check/i);

  // Double check & castling with check (both kingside and queenside)
  const dblCheck = explainMove({ fen: '4k3/8/8/4N3/8/8/8/4R1K1 w - - 0 1', best: 'e5d6' });
  assertCleanWhy(dblCheck, 'double check');
  assert.match(dblCheck, /double check/i);

  const ooCheck = explainMove({ fen: '5k2/8/8/8/8/8/8/4K2R w K - 0 1', best: 'e1g1' });
  assertCleanWhy(ooCheck, 'O-O+');
  assert.match(ooCheck, /Castle kingside with check/i);

  const oooCheck = explainMove({ fen: '3k4/8/8/8/8/8/8/R3K3 w Q - 0 1', best: 'e1c1' });
  assertCleanWhy(oooCheck, 'O-O-O+');
  assert.match(oooCheck, /Castle queenside with check/i);

  // Promotions: underpromotion knight fork, underpromotion non-fork, queen promotion with check, promotion capture
  const knightPromoFork = explainMove({ fen: '8/2k1P3/5q2/8/8/8/8/4K3 w - - 0 1', best: 'e7e8n' });
  assertCleanWhy(knightPromoFork, 'underpromotion knight fork');
  assert.equal(knightPromoFork, 'Fork the enemy king and queen to win material.');

  const underPromoSimple = explainMove({ fen: '4k3/P7/8/8/8/8/8/4K3 w - - 0 1', best: 'a7a8r' });
  assertCleanWhy(underPromoSimple, 'underpromotion rook check');
  assert.equal(underPromoSimple, 'Promote the pawn to a rook with check for a decisive surge in material.');

  const promoCheck = explainMove({ fen: '4k3/P7/8/8/8/8/8/4K3 w - - 0 1', best: 'a7a8q' });
  assertCleanWhy(promoCheck, 'queen promo check');
  assert.equal(promoCheck, 'Promote the pawn to a queen with check for a decisive surge in material.');

  const promoCapFree = explainMove({ fen: '1r2k3/P7/8/8/8/8/5PPP/6K1 w - - 0 1', best: 'a7b8q' });
  assertCleanWhy(promoCapFree, 'promo capture undefended rook');
  assert.equal(promoCapFree, 'Win the undefended rook on b8.');

  const promoCapDef = explainMove({ fen: 'rr2k3/P7/8/8/8/8/5PPP/6K1 w - - 0 1', best: 'a7b8q', pv: ['a7b8q', 'a8b8'], evalCp: -317 });
  assertCleanWhy(promoCapDef, 'promo capture defended rook');
  assert.equal(promoCapDef, 'Capture the rook to win back material.');

  // Fork guards: king-defended pieces, hanging forker, lower-value defender captures forker
  const kingDefFork = explainMove({ fen: '8/8/8/1k6/2n2n2/8/3Q4/4K3 w - - 0 1', best: 'd2d4' });
  assertCleanWhy(kingDefFork, 'king-defended targets');
  assert.doesNotMatch(kingDefFork, /Fork/);

  const hangingForker = explainMove({ fen: '3qk3/8/8/4N3/8/8/8/4K3 w - - 0 1', best: 'e5f7' });
  assertCleanWhy(hangingForker, 'hanging forker');
  assert.doesNotMatch(hangingForker, /Fork/);

  const lowerDefTakesForker = explainMove({ fen: '4k3/1p6/n7/8/8/8/4B3/4K3 w - - 0 1', best: 'e2b5' });
  assertCleanWhy(lowerDefTakesForker, 'checking move w/ pawn-defended target');
  assert.doesNotMatch(lowerDefTakesForker, /Fork/);

  // King fork of two genuinely undefended minor/major pieces
  const realKingFork = explainMove({ fen: '4k3/8/8/2r5/4b3/3K4/8/8 w - - 0 1', best: 'd3d4' });
  assertCleanWhy(realKingFork, 'king fork c5+e4');
  assert.match(realKingFork, /^Fork the enemy (rook|bishop) and (rook|bishop) to win material\.$/);

  // Skewer: Q+R vs defended lower piece guard
  const skewerDef = explainMove({ fen: '4kbr1/8/8/8/8/8/R7/4K3 w - - 0 1', best: 'a2a8' });
  assertCleanWhy(skewerDef, 'skewer defended bishop guard');
  assert.doesNotMatch(skewerDef, /Skewer/i);

  // MultiPV only-move boundary: 150cp triggers, 149cp does not; non-top gimmicky move does not
  const only150 = explainMove({
    fen: '4k3/8/8/8/8/8/8/R3K3 w - - 0 1',
    best: 'e1e2',
    lines: [{ best: 'e1e2', evalCp: 150 }, { best: 'e1d1', evalCp: 0 }],
  });
  assertCleanWhy(only150, '150cp gap');
  assert.equal(only150, 'Only sound move—alternatives lose significant ground.');

  const notOnly149 = explainMove({
    fen: '4k3/8/8/8/8/8/8/R3K3 w - - 0 1',
    best: 'e1e2',
    lines: [{ best: 'e1e2', evalCp: 149 }, { best: 'e1d1', evalCp: 0 }],
  });
  assertCleanWhy(notOnly149, '149cp gap');
  assert.doesNotMatch(notOnly149, /Only sound move/);

  const gimmickyNonTop = explainMove({
    fen: START,
    best: 'a2a4',
    mode: 'gimmicky',
    idea: 'flank-pawn',
    lines: [{ best: 'e2e4', evalCp: 200 }, { best: 'a2a4', evalCp: 0 }],
  });
  assertCleanWhy(gimmickyNonTop, 'non-top gimmicky move');
  assert.equal(gimmickyNonTop, IDEAS['flank-pawn'].tip);
});

test('QA explainer: stalemate, empty/illegal/malformed/prototype-polluting FENs & moves never report checkmate or throw', () => {
  // Stalemated side to move (hasAnyLegal === false, not in check)
  for (const best of [null, undefined, '(none)', '']) {
    const smSide = explainMove({ fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', best, evalCp: 0 });
    assertCleanWhy(smSide, `stalemate side ${String(best)}`);
    assert.doesNotMatch(smSide, /checkmate/i);
  }

  // Delivering stalemate (both quiet move and capture) must NEVER report checkmate
  const smDeliver = explainMove({ fen: '7k/5Q2/8/6K1/8/8/8/8 w - - 0 1', best: 'g5g6', evalCp: 0 });
  assertCleanWhy(smDeliver, 'deliver stalemate quiet');
  assert.doesNotMatch(smDeliver, /checkmate/i);

  const smDeliverCap = explainMove({ fen: '7k/5p2/6K1/8/8/8/8/5Q2 w - - 0 1', best: 'f1f7', evalCp: 0 });
  assertCleanWhy(smDeliverCap, 'deliver stalemate capture');
  assert.doesNotMatch(smDeliverCap, /checkmate/i);

  // Hostile, empty, missing-king, illegal-move, non-string, and prototype-polluting inputs
  const hostile = [
    null, undefined, false, true, 0, -1, NaN, Infinity, '', 'garbage', {}, [],
    { fen: null, best: null },
    { fen: '8/8/8/8/8/8/8/8 w - - 0 1', best: 'e2e4' },
    { fen: '4k3/8/8/8/8/8/8/8 w - - 0 1', best: 'e2e4' }, // missing white king
    { fen: '8/8/8/8/8/8/8/4K3 w - - 0 1', best: 'e1e2' }, // missing black king
    { fen: START, best: 'e2e5' }, // illegal pawn jump
    { fen: START, best: 'e1g1' }, // illegal castle through pieces
    { fen: '4k3/8/8/8/8/8/8/4K3 w - - 0 1', best: 'e1e8' }, // illegal king jump
    { fen: START, best: '__proto__', mode: '__proto__', idea: '__proto__' },
    { fen: START, best: 'constructor', mode: 'gimmicky', idea: 'constructor' },
    { fen: START, best: { from: '__proto__', to: 'toString', promotion: 'valueOf' } },
    { fen: START, best: 'e2e4', pv: [null, undefined, 42, 'bad', '__proto__'], lines: [null, { best: null, evalCp: NaN, mate: NaN }] },
    { fen: START, best: 'e2e4', eval: NaN, evalCp: Infinity, mate: 0 },
    { fen: START, best: 'e2e4', eval: { cp: 'abc', mate: 'xyz' } },
    Object.assign(Object.create(null), { fen: START, best: 'e2e4' }),
  ];

  for (const inp of hostile) {
    let out;
    assert.doesNotThrow(() => { out = explainMove(inp); });
    assertCleanWhy(out, 'hostile');
  }
});

// ---- Confirmed bugs found in QA audit of PR #30 (fixed in issue #31) ----

test('Issue #31 fix 1 (explainer.js:376): equal-value relative pin to defended Rook/Queen must NOT claim Pin, while real pins/skewers still fire', () => {
  // Rae1 facing Ne5 (defended by d6) and Re8 (doubly defended by Qd8 and Kg8) — reproduced with real Stockfish
  const rookPin = explainMove({ fen: '3qr1k1/ppp2ppp/3p4/4n3/8/2NP4/PPP2PPP/R4RK1 w - - 0 1', best: 'a1e1', evalCp: -491 });
  assertCleanWhy(rookPin, 'Ae1 vs Ne5 + defended Re8');
  assert.doesNotMatch(rookPin, /Pin/i);

  // Qe1 facing Ne5 (defended by d6) and Qe8 (defended by Kf8)
  const queenPin = explainMove({ fen: '4qk2/8/3p4/4n3/8/8/8/Q5K1 w - - 0 1', best: 'a1e1', evalCp: 0 });
  assertCleanWhy(queenPin, 'Qe1 vs Ne5 + defended Qe8');
  assert.doesNotMatch(queenPin, /Pin/i);

  // Positive control: Rook pinning Knight to an UNDEFENDED Rook IS a real pin
  const pinUndefRook = explainMove({ fen: '4r1k1/8/3p4/4n3/8/8/8/R5K1 w - - 0 1', best: 'a1e1', evalCp: 200 });
  assertCleanWhy(pinUndefRook, 'Re1 pins N to undefended Re8');
  assert.equal(pinUndefRook, 'Pin the knight to the rook to restrict its movement.');

  // Positive control: Rook pinning Knight to a DEFENDED Queen (9 > 5) IS a real pin
  const pinDefQueen = explainMove({ fen: '4qk2/8/3p4/4n3/8/8/8/R5K1 w - - 0 1', best: 'a1e1', evalCp: 200 });
  assertCleanWhy(pinDefQueen, 'Re1 pins N to defended Qe8');
  assert.equal(pinDefQueen, 'Pin the knight to the queen to restrict its movement.');

  // Skewer boundary: Rook skewering King in front of defended Rook must NOT claim Skewer, vs undefended Rook DOES
  const skewerDefR = explainMove({ fen: '4k2r/6b1/8/8/8/8/R7/4K3 w - - 0 1', best: 'a2a8', evalCp: 0 });
  assertCleanWhy(skewerDefR, 'Ra8 vs Ke8 + defended Rh8');
  assert.doesNotMatch(skewerDefR, /Skewer/i);

  const skewerUndefR = explainMove({ fen: '4k2r/8/8/8/8/8/R7/4K3 w - - 0 1', best: 'a2a8', evalCp: 500 });
  assertCleanWhy(skewerUndefR, 'Ra8 vs Ke8 + undefended Rh8');
  assert.equal(skewerUndefR, 'Skewer the enemy king to win the rook behind it.');
});

test('Issue #31 fix 2 (explainer.js:485,561): equal-value recapture of pinner/forker must NOT trigger Pin/Fork', () => {
  // Rf1-e1 defended by Qd2, facing Ne5 + Ke8, while Black Ra1 immediately plays Rxe1+ Qxe1
  const pinCapturedEqual = explainMove({ fen: '4k3/8/3p4/4n3/8/8/3Q1P2/r4RK1 w - - 0 1', best: 'f1e1', evalCp: 0 });
  assertCleanWhy(pinCapturedEqual, 'pin immediately captured by Ra1');
  assert.doesNotMatch(pinCapturedEqual, /Pin/i);

  // Up a rook (cp=400), Nd2-e4+ (defended by Pd3) attacks Kd6 & Qc5 while Nf6 immediately plays Nxe4 dxe4
  const forkCapturedEqual = explainMove({ fen: '8/8/3k1n2/2q5/8/3P4/3N4/R3K3 w - - 0 1', best: 'd2e4', evalCp: 400 });
  assertCleanWhy(forkCapturedEqual, 'fork immediately captured by Nf6 with cp>=300');
  assert.doesNotMatch(forkCapturedEqual, /Fork/i);
  assert.equal(forkCapturedEqual, 'Give check to force a reply while attacking the queen.');
});

test('Issue #31 fix 3 (explainer.js:495-496, san.js:141): promotion with discovered/double check mentions promoted piece & uses promoted value for threatens', () => {
  assert.equal(moveFacts('8/RP5k/3n4/8/8/8/8/4K3 w - - 0 1', 'b7b8q')?.threatens, null);
  assert.equal(moveFacts('8/1P1q3k/8/8/8/8/8/4K3 w - - 0 1', 'b7b8n')?.threatens, 'queen');

  const promoDisc = explainMove({ fen: '8/RP5k/3n4/8/8/8/8/4K3 w - - 0 1', best: 'b7b8q', evalCp: 798 });
  assertCleanWhy(promoDisc, 'b7b8q discovered check');
  assert.doesNotMatch(promoDisc, /\byour pawn\b/i);
  assert.match(promoDisc, /promot|queen/i);
  assert.match(promoDisc, /discovered check/i);

  // Underpromotion discovered check threatening enemy queen (b7-b8=N+ uncovering Ra7 on Kh7 while attacking Qc6)
  const underPromoThreatDisc = explainMove({ fen: '8/RP5k/2q5/8/8/8/8/4K3 w - - 0 1', best: 'b7b8n', evalCp: 600 });
  assertCleanWhy(underPromoThreatDisc, 'b7b8n discovered check + threat');
  assert.equal(underPromoThreatDisc, 'Promote to a knight to unleash a discovered check while attacking the enemy queen.');

  // Double check via promotion (g7-g8=Q++ uncovering Ra7 on Kh7)
  const promoDbl = explainMove({ fen: '8/R5Pk/8/8/8/8/8/4K3 w - - 0 1', best: 'g7g8q', evalCp: 900 });
  assertCleanWhy(promoDbl, 'g7g8q double check');
  assert.doesNotMatch(promoDbl, /\byour pawn\b/i);
  assert.match(promoDbl, /double check/i);
  assert.match(promoDbl, /queen/i);

  // Capture + promotion + discovered check (b7xc8=Q+ uncovering Ra7 on Kh7)
  const promoCapDisc = explainMove({ fen: '2q5/RP5k/8/8/8/8/8/4K3 w - - 0 1', best: 'b7c8q', evalCp: 1400 });
  assertCleanWhy(promoCapDisc, 'b7c8q capture promo discovered check');
  assert.doesNotMatch(promoCapDisc, /\byour pawn\b/i);
  assert.match(promoCapDisc, /queen.*discovered check|discovered check.*queen/i);
});

// ============================================================================
// 2. Real Stockfish WASM under Node on tactical, positional & edge fixtures
// ============================================================================

test('QA real Stockfish: accurate <=25w explanations across tactical, endgame, stalemate & only-move fixtures', { timeout: 120000 }, async () => {
  const fixtures = [
    { name: 'hanging queen', fen: 'rnb1kbnr/pppp1ppp/8/4P1q1/8/8/PPP1PPPP/RNBQKBNR w KQkq - 1 3', depth: 8, re: /Win the undefended queen on g5\./ },
    { name: 'knight fork K+R', fen: 'r3k2r/ppp2ppp/8/1N6/8/8/PPP2PPP/3R1RK1 w kq - 0 1', depth: 8, re: /Fork the enemy king and rook|Give check/i },
    { name: 'back-rank mate in 1', fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', depth: 8, re: /Delivers checkmate immediately\./ },
    { name: 'mate in 2', fen: '3r2k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1', depth: 8, re: /Forces checkmate in 2 moves\./ },
    { name: 'skewer K+R', fen: '4k2r/8/8/8/8/8/R7/4K3 w - - 0 1', depth: 8, re: /Skewer the enemy king to win the rook behind it\./ },
    { name: 'pin Q to K', fen: 'r3k3/p3qppp/8/8/8/8/5PPP/R4RK1 w - - 0 1', depth: 8, re: /Pin the queen to the king to restrict its movement\./ },
    { name: 'save attacked queen', fen: '3qr1k1/5ppp/2p5/3p4/4Q3/8/5PPP/5RK1 w - - 0 1', depth: 8, re: /Save your attacked queen by moving it to safety/ },
    { name: 'equal pawn trade (Scandinavian)', fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', depth: 8, re: /Capture the pawn to trade pawns and open lines\./ },
    { name: 'quiet opening', fen: START, depth: 10, re: /central space|Develop your knight|Develop your bishop/i },
    { name: 'endgame king activity', fen: '8/5pk1/6p1/7p/7P/6P1/5PK1/8 w - - 0 40', depth: 8, re: /Activate your king in the endgame/i },
    { name: 'stalemate side to move', fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', depth: 6, re: /Claim active squares/i },
    { name: 'promo capture defended rook', fen: 'rr2k3/P7/8/8/8/8/5PPP/6K1 w - - 0 1', depth: 8, re: /Capture the rook to win back material\./ },
    { name: 'Issue #31 Stockfish repro 1 (defended Re8 non-pin)', fen: '3qr1k1/ppp2ppp/3p4/4n3/8/2NP4/PPP2PPP/R4RK1 w - - 0 1', depth: 8, re: /^(?!.*\bPin\b).+/i },
    { name: 'Issue #31 Stockfish repro 3 (promo discovered check)', fen: '8/RP5k/3n4/8/8/8/8/4K3 w - - 0 1', depth: 8, re: /queen.*discovered check|discovered check.*queen/i },
  ];

  const eng = realEngine();
  const report = [];
  try {
    for (const fx of fixtures) {
      const res = await eng.analyze(fx.fen, { depth: fx.depth, multipv: 5 });
      const why = explainMove({ ...res, fen: fx.fen });
      assertCleanWhy(why, fx.name);
      assert.match(why, fx.re, `${fx.name}: got "${why}"`);
      const uci = res.best ? `${res.best.from}${res.best.to}${res.best.promotion || ''}` : '(none)';
      report.push(`${fx.name} [${uci}]: ${why}`);
      if (fx.name.startsWith('Issue #31 Stockfish repro 1')) {
        for (const l of res.lines || []) {
          const lineWhy = explainMove({ fen: fx.fen, best: l.best, evalCp: l.evalCp, mate: l.mate, pv: l.pv });
          assertCleanWhy(lineWhy, `${fx.name} line`);
          assert.doesNotMatch(lineWhy, /\bPin\b/i);
        }
      }
    }
  } finally {
    eng.dispose();
  }
  console.log('QA real Stockfish report:\n' + report.join('\n'));
});

// ============================================================================
// 3. Zero-delay panel, useAi:false/undefined vs useAi:true, async races & storage.onChanged
// ============================================================================

test('QA panel + content.js: useAi undefined/false renders instant engine (0ms, no Thinking…, 0 sendMessage/fetch, no key nag)', async () => {
  for (const savedSettings of [undefined, {}, { provider: 'gemini', apiKey: 'AIza-test' }, { useAi: false, apiKey: 'AIza-test' }]) {
    const listeners = [];
    let explainCalls = 0;
    let fetchUrls = [];
    const mem = savedSettings === undefined ? {} : { [SETTINGS_KEY]: savedSettings };
    const api = {
      runtime: {
        getURL: (p) => p,
        sendMessage: async (m) => { if (m?.type === 'chessmate:explain') explainCalls++; return { text: 'AI', source: 'llm' }; },
      },
      storage: {
        local: { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) },
        onChanged: { addListener: (fn) => listeners.push(fn) },
      },
    };
    const prevChrome = globalThis.chrome;
    const prevFetch = globalThis.fetch;
    const prevWorker = globalThis.Worker;
    const prevMO = globalThis.MutationObserver;
    globalThis.chrome = api;
    globalThis.fetch = async (u) => {
      fetchUrls.push(String(u));
      return { blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) };
    };
    globalThis.Worker = class {
      postMessage(s) {
        const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
        if (s === 'uci') say('uciok');
        else if (s === 'isready') say('readyok');
        else if (s.startsWith('go')) { say('info depth 10 multipv 1 score cp 30 pv e2e4 e7e5'); say('bestmove e2e4'); }
      }
      terminate() {}
    };
    const content = await import('../src/content.js');
    content.__resetEngine();
    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    try {
      dom.makeLivePage({ moveListEmpty: true });
      dom.body.appendChild(Object.assign(dom.createElement('button'), { className: 'resign-button', textContent: 'Resign' }));
      const watcher = content.start(dom.doc, {
        setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
        loc: { pathname: '/play/computer' }, chromeApi: api, storage: api.storage.local,
      });
      await tick();
      for (let t = 0; t < 1200; t += 40) { clock.advance(40); await tick(); }

      const panel = dom.doc.querySelector('[data-chessmate-panel]');
      assert.ok(panel);
      assert.ok(panel.textContent.includes('Source: Engine'));
      assert.doesNotMatch(panel.textContent, /Thinking|add an API key|check options/);
      assert.equal(explainCalls, 0);
      assert.ok(!fetchUrls.some((u) => !u.startsWith('vendor/stockfish/')), 'zero non-stockfish fetches');
      watcher.stop();
    } finally {
      content.__resetEngine();
      globalThis.chrome = prevChrome;
      globalThis.fetch = prevFetch;
      globalThis.Worker = prevWorker;
      globalThis.MutationObserver = prevMO;
    }
  }
});

test('QA panelFlow + content.js: useAi:true instant render -> background AI upgrade, error/404/timeout retention, rapid move/mode/clear/game-over races, storage.onChanged', async () => {
  // A. createPanelFlow unit races: mode toggle, rapid move, clear(), error fallback + key-safety
  const dom = createDom();
  const panel = createPanel({ doc: dom.doc, modes: Object.values(MODES), getMode: () => sug.getMode() });
  const waiters = [];
  const flow = createPanelFlow({
    panel,
    shouldUseAi: () => true,
    explain: (inp) => new Promise((res) => waiters.push({ inp, res })),
  });
  let sug;
  sug = createSuggestionController({
    render: (sel, r, fen) => flow.show(sel.move, { ...r, evalCp: sel.evalCp, mate: sel.mate, pv: sel.pv }, fen, { mode: sel.effectiveMode, idea: sel.idea, note: sel.note }),
    onClear: () => flow.clear(),
    onMode: (m) => panel.setMode(m),
  });

  const mpvRes = {
    best: { from: 'e2', to: 'e4', promotion: null }, evalCp: 30, mate: null, pv: ['e2e4', 'e7e5'],
    lines: [
      { best: { from: 'e2', to: 'e4', promotion: null }, evalCp: 30, mate: null, pv: ['e2e4'], multipv: 1 },
      { best: { from: 'a2', to: 'a4', promotion: null }, evalCp: -10, mate: null, pv: ['a2a4'], multipv: 2 },
    ],
  };

  sug.setResult(mpvRes, START);
  const root = dom.doc.querySelector('[data-chessmate-panel]');
  assert.ok(root.textContent.includes('Stake out central space'), 'instant engine text renders at 0ms');
  assert.ok(root.textContent.includes('Source: Engine'));
  assert.doesNotMatch(root.textContent, /Thinking/);

  // Toggle mode Orthodox -> Gimmicky while AI #0 is still in flight
  sug.setMode('gimmicky');
  assert.ok(root.textContent.includes(IDEAS['flank-pawn'].tip), 'gimmicky instant tip renders at 0ms');
  assert.ok(root.textContent.includes('Source: Engine'));
  assert.equal(waiters.length, 2);

  // Stale AI #0 resolves AFTER mode toggle -> must NOT overwrite gimmicky explanation
  waiters[0].res({ text: 'STALE ORTHODOX AI.', source: 'llm' });
  await tick();
  assert.doesNotMatch(root.textContent, /STALE ORTHODOX AI/);
  assert.ok(root.textContent.includes(IDEAS['flank-pawn'].tip));

  // AI #1 fails with 404 -> keeps instant gimmicky engine explanation + subtle AI error line
  waiters[1].res({ text: 'ignored', source: 'fallback', reason: 'HTTP 404 model not found' });
  await tick();
  assert.ok(root.textContent.includes(IDEAS['flank-pawn'].tip));
  assert.ok(root.textContent.includes('Source: Engine · AI error: HTTP 404 model not found · check options'));

  // Rapid move + clear() while AI #2 is in-flight -> late AI #2 must NOT resurrect cleared panel
  sug.setMode('orthodox');
  assert.equal(waiters.length, 3);
  sug.clear();
  assert.equal(root.style.display, 'none');
  waiters[2].res({ text: 'RESURRECTED AI', source: 'llm' });
  await tick();
  assert.equal(root.style.display, 'none');
  assert.doesNotMatch(root.textContent, /RESURRECTED AI/);

  // B. End-to-end content.js: storage.onChanged false -> true -> false -> removed, plus game-over while AI in-flight
  const listeners = [];
  let explainCount = 0;
  let heldExplain = null;
  const mem = { [SETTINGS_KEY]: { useAi: false, apiKey: 'AIza-secret-key' } };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (m) => {
        if (m?.type !== 'chessmate:explain') return { ok: true };
        explainCount++;
        return new Promise((r) => { heldExplain = r; });
      },
    },
    storage: {
      local: { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) },
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
  };
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevWorker = globalThis.Worker;
  const prevMO = globalThis.MutationObserver;
  globalThis.chrome = api;
  globalThis.fetch = async () => ({ blob: async () => new Blob(['x']), arrayBuffer: async () => new ArrayBuffer(4) });
  globalThis.Worker = class {
    postMessage(s) {
      const say = (l) => queueMicrotask(() => this.onmessage && this.onmessage({ data: l }));
      if (s === 'uci') say('uciok');
      else if (s === 'isready') say('readyok');
      else if (s.startsWith('go')) { say('info depth 10 multipv 1 score cp 30 pv d2d4 d7d5'); say('bestmove d2d4'); }
    }
    terminate() {}
  };
  const content = await import('../src/content.js');
  content.__resetEngine();
  const dom2 = createDom();
  const clock2 = createClock();
  globalThis.MutationObserver = dom2.MutationObserver;
  try {
    const page = dom2.makeLivePage({ moveListEmpty: true });
    dom2.body.appendChild(Object.assign(dom2.createElement('button'), { className: 'resign-button', textContent: 'Resign' }));
    const watcher = content.start(dom2.doc, {
      setTimer: clock2.setTimer, clearTimer: clock2.clearTimer, now: clock2.now,
      loc: { pathname: '/play/computer' }, chromeApi: api, storage: api.storage.local,
    });
    await tick();
    for (let t = 0; t < 1200; t += 40) { clock2.advance(40); await tick(); }

    const p2 = dom2.doc.querySelector('[data-chessmate-panel]');
    assert.equal(explainCount, 0);
    assert.ok(p2.textContent.includes('Source: Engine'));

    // Toggle useAi true via storage.onChanged and trigger a new move cycle
    for (const fn of listeners) fn({ [SETTINGS_KEY]: { newValue: { useAi: true } } }, 'local');
    dom2.movePiece('e2', 'e4'); page.addMove('e4'); await tick();
    for (let t = 0; t < 500; t += 40) { clock2.advance(40); await tick(); }
    dom2.movePiece('e7', 'e5'); page.addMove('e5'); await tick();
    for (let t = 0; t < 1200; t += 40) { clock2.advance(40); await tick(); }

    assert.equal(explainCount, 1);
    assert.ok(p2.textContent.includes('Source: Engine'), 'instant engine shown while AI is in-flight');
    assert.equal(typeof heldExplain, 'function');

    // Game-over occurs while AI is still in flight -> panel clears and late AI never resurrects it
    const modal = dom2.createElement('div');
    modal.className = 'game-over-modal-component';
    modal.textContent = 'Checkmate';
    dom2.body.appendChild(modal);
    await tick();
    for (let t = 0; t < 400; t += 40) { clock2.advance(40); await tick(); }
    assert.equal(evaluateGameState(dom2.doc, { pathname: '/play/computer' }).active, false);
    assert.ok(p2.style.display !== 'none', 'control bar remains reachable on game over');
    assert.equal(p2.getAttribute('data-chessmate-state'), 'bar');
    assert.equal(p2.children.find((c) => c.getAttribute('data-chessmate-move') !== null)?.style.display, 'none');
    assert.equal(p2.children.find((c) => c.getAttribute('data-chessmate-body') !== null)?.style.display, 'none');

    heldExplain({ text: 'SHOULD NOT RESURRECT', source: 'llm' });
    await tick();
    assert.equal(p2.getAttribute('data-chessmate-state'), 'bar');
    assert.equal(p2.children.find((c) => c.getAttribute('data-chessmate-move') !== null)?.style.display, 'none');
    assert.equal(p2.children.find((c) => c.getAttribute('data-chessmate-body') !== null)?.style.display, 'none');
    assert.doesNotMatch(p2.textContent, /SHOULD NOT RESURRECT/);

    // Remove game-over modal, toggle useAi off via storage.onChanged (newValue: undefined), make another move -> 0 explain calls
    modal.remove();
    for (const fn of listeners) fn({ [SETTINGS_KEY]: { newValue: undefined } }, 'local');
    dom2.movePiece('g1', 'f3'); page.addMove('Nf3'); await tick();
    for (let t = 0; t < 500; t += 40) { clock2.advance(40); await tick(); }
    dom2.movePiece('b8', 'c6'); page.addMove('Nc6'); await tick();
    for (let t = 0; t < 1200; t += 40) { clock2.advance(40); await tick(); }

    assert.equal(explainCount, 1, 'no further AI calls after useAi cleared via storage.onChanged');
    assert.ok(p2.textContent.includes('Source: Engine'));
    watcher.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }
});

test('QA rationale service: AI error/404/timeout keeps engine text, never leaks API key', async () => {
  const KEY = 'AIzaSySecretTestKey1234567890';
  const input = { fen: START, best: 'e2e4', evalCp: 30 };
  const expectedEngine = explainMove(input);

  // 404 model error with embedded key
  const r404 = await createRationaleService({
    getSettings: async () => ({ provider: 'gemini', apiKey: KEY, useAi: true }),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({ error: { message: `models/bad is gone ${KEY}` } }) }),
  }).explain(input);
  assert.equal(r404.source, 'fallback');
  assert.equal(r404.text, expectedEngine);
  assert.match(r404.reason, /^HTTP 404/);
  assert.ok(!JSON.stringify(r404).includes(KEY));

  // Timeout
  const rTimeout = await createRationaleService({
    getSettings: async () => ({ provider: 'gemini', apiKey: KEY, useAi: true, timeoutMs: 15 }),
    fetchImpl: () => new Promise(() => {}),
  }).explain(input);
  assert.equal(rTimeout.source, 'fallback');
  assert.equal(rTimeout.text, expectedEngine);
  assert.equal(rTimeout.reason, 'timeout');

  // requestRationale + reasonLine formatting
  const rLine = reasonLine('fallback', r404.reason);
  assert.match(rLine.text, /^Source: Engine · AI error: HTTP 404/);
  assert.equal(rLine.link, 'check options');
  const rr = await requestRationale(input, { sendMessage: async () => { throw new Error('boom'); } });
  assert.equal(rr.source, 'fallback');
  assert.equal(rr.text, expectedEngine);
});

// ============================================================================
// 4. Gemini default & options.js runtime DOM wiring
// ============================================================================

test('QA Gemini default & options.js DOM wiring: gemini-flash-lite-latest, thinkingLevel low, useAi checkbox & validation warnings', async () => {
  assert.equal(PROVIDERS.gemini.model, 'gemini-flash-lite-latest');
  assert.equal(DEFAULT_SETTINGS.useAi, false);

  const req = buildRequest({ provider: 'gemini', apiKey: 'k' }, { system: 's', user: 'u' });
  assert.match(req.endpoint, /models\/gemini-flash-lite-latest:generateContent$/);
  const body = JSON.parse(req.init.body);
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.equal(body.generationConfig.temperature, undefined);

  // Storage normalization for legacy undefined useAi
  const mem = { [SETTINGS_KEY]: { provider: 'gemini', apiKey: 'k' } };
  const storage = { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) };
  assert.equal((await getSettings(storage)).useAi, false);
  await saveSettings({ provider: 'gemini', apiKey: 'k', useAi: true }, storage);
  assert.equal((await getSettings(storage)).useAi, true);

  // Runtime execution of options.js with fake document + chrome
  const elems = new Map();
  for (const id of [
    'fairplayTitle', 'fairplayText', 'learning', 'useAi', 'provider',
    'endpoint', 'model', 'apiKey', 'blunderAlerts', 'save', 'status',
    'err-provider', 'err-endpoint', 'err-model', 'err-apiKey',
  ]) {
    const listeners = {};
    elems.set(id, { id, value: '', checked: false, textContent: '', className: '', listeners, addEventListener(t, f) { listeners[t] = f; } });
  }
  const optMem = { [SETTINGS_KEY]: { provider: 'gemini', apiKey: '' } }; // legacy saved settings without useAi
  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  globalThis.document = { getElementById: (id) => elems.get(id) };
  globalThis.chrome = {
    storage: { local: { get: async (k) => ({ [k]: optMem[k] }), set: async (o) => Object.assign(optMem, o) } },
    permissions: { request: async () => true },
  };
  try {
    await import(`../src/options.js?qa=${Date.now()}`);
    await tick();
    assert.equal(elems.get('useAi').checked, false, 'legacy settings leave useAi unchecked');
    assert.equal(elems.get('provider').value, 'gemini');

    // Save with useAi unchecked and blank apiKey -> clean "Saved." without warning
    await elems.get('save').listeners.click();
    assert.equal(elems.get('status').textContent, 'Saved.');
    assert.equal(optMem[SETTINGS_KEY].useAi, false);

    // Enable useAi with blank apiKey -> saves with gentle warning
    elems.get('useAi').checked = true;
    await elems.get('save').listeners.click();
    assert.match(elems.get('status').textContent, /^Saved\. AI explanations enabled without an API key/);
    assert.equal(optMem[SETTINGS_KEY].useAi, true);
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

test('6-vibe prompt + 0ms explainer + fallback respect <=25 words, <=180 chars, 1 sentence across aggressive/defensive/chaotic/dominate', () => {
  const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const underAttack = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5';
  const promoFen = '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1';
  const cases = [
    { fen: italian, best: 'f3g5', mode: 'aggressive', idea: 'king-attack', expectRe: /king|pressure|attack|threat|zone|check|f7/i },
    { fen: italian, best: 'e1g1', mode: 'defensive', idea: 'castle-safety', expectRe: /king|safe|castle|rook|shelter/i },
    { fen: underAttack, best: 'b1c3', mode: 'defensive', idea: 'safe-development', expectRe: /solid|safe|develop|centre|center|risk|control|defend/i },
    { fen: underAttack, best: 'b1c3', mode: 'solid', idea: 'solid-development', expectRe: /solid|safe|develop|centre|center|risk|control|defend/i },
    { fen: italian, best: 'f3g5', mode: 'chaotic', idea: 'multi-threat', expectRe: /threat|chaos|tactical|answer|attack/i },
    { fen: italian, best: 'a2a3', mode: 'gimmicky', idea: 'flank-pawn', expectRe: /sound|flank|space|pawn/i },
    { fen: promoFen, best: 'e7e8q', mode: 'dominate', idea: 'queen-promotion', expectRe: /promot|queen|material/i },
    { fen: START, best: 'e2e4', mode: 'orthodox', expectRe: /centre|center|pawn|control/i },
  ];

  for (const c of cases) {
    const exp = explainMove({ fen: c.fen, best: c.best, mode: c.mode, idea: c.idea, evalCp: 25 });
    assertCleanWhy(exp, `explainMove(${c.mode})`);
    assert.match(exp, c.expectRe);

    const fb = fallbackText({ fen: c.fen, best: c.best, mode: c.mode, idea: c.idea, evalCp: 25 });
    assertCleanWhy(fb, `fallbackText(${c.mode})`);

    const prompt = buildPrompt({ fen: c.fen, best: c.best, mode: c.mode, idea: c.idea, evalCp: 25, pv: [c.best] });
    assert.ok(prompt.system.includes(String(MAX_WORDS)), `system enforces MAX_WORDS for ${c.mode}`);
    if (c.mode !== 'orthodox') {
      const styleWord = c.mode === 'gimmicky' ? 'unusual' : c.mode;
      assert.match(prompt.user, new RegExp(styleWord, 'i'), `prompt includes style for ${c.mode}`);
    }
    assert.match(prompt.system, /10-20 words/i);
  }
});

