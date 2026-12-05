// Unit + real-Stockfish tests for extension/src/explainer.js and opt-in AI integration (issue #26).
import test from 'node:test';
import assert from 'node:assert/strict';
import { explainMove, sanitize, IDEAS, MAX_WORDS, MAX_CHARS } from '../src/explainer.js';
import { buildPrompt, fallbackText, createRationaleService, SETTINGS_KEY } from '../src/rationale.js';
import { applyMode, modeList } from '../src/modes.js';
import { createDom, createClock, tick } from './fakedom.js';
import { realEngine } from './sf-helper.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

function checkFormat(t, label = '') {
  assert.equal(typeof t, 'string', label);
  assert.ok(t.length > 0 && t.length <= MAX_CHARS, `${label} len=${t.length}: ${t}`);
  assert.ok(words(t) <= MAX_WORDS, `${label} words=${words(t)}: ${t}`);
  assert.equal(t.split(/[.!?]+/).filter(Boolean).length, 1, `${label} 1 sentence expected: ${t}`);
  assert.doesNotMatch(t, /^(?:This move|Playing |It is important)/i, label);
  assert.doesNotMatch(t, /prepare for action|improve your position|set up future play/i, label);
  assert.doesNotMatch(t, /[<>*#`]|\n/, label);
}

test('fallbackText is explainMove', () => {
  assert.equal(fallbackText, explainMove);
});

test('a/b/c/d: immediate checkmate, mate-in-N, getting mated, prevents mate', () => {
  const mate1 = explainMove({ fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', best: 'a1a8', mate: 1 });
  checkFormat(mate1, 'mate1');
  assert.equal(mate1, 'Delivers checkmate immediately.');

  const mate3 = explainMove({ fen: START, best: 'e2e4', mate: 3 });
  checkFormat(mate3, 'mate3');
  assert.equal(mate3, 'Forces checkmate in 3 moves.');

  const mate1EvalOnly = explainMove({ best: 'a1a2', mate: 1 });
  checkFormat(mate1EvalOnly, 'mate1 eval only');
  assert.equal(mate1EvalOnly, 'Forces checkmate in 1 move.');

  const gettingMated = explainMove({ fen: START, best: 'e2e4', mate: -2 });
  checkFormat(gettingMated, 'getting mated');
  assert.match(gettingMated, /avoid getting mated/i);

  const preventsMate = explainMove({
    fen: '6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1',
    best: 'g8f8',
    lines: [
      { best: { from: 'g8', to: 'f8', promotion: null }, evalCp: -20, mate: null },
      { best: { from: 'h7', to: 'h6', promotion: null }, evalCp: null, mate: -1 },
    ],
  });
  checkFormat(preventsMate, 'prevents mate');
  assert.equal(preventsMate, 'Only move—alternatives allow checkmate.');
});

test('e: discovered check and double check (excluding castling)', () => {
  // Re1 + Ne5 uncovering Re1 against Ke8
  const discCheck = explainMove({ fen: '4k3/8/8/4N3/8/8/8/4R1K1 w - - 0 1', best: 'e5g4' });
  checkFormat(discCheck, 'discCheck');
  assert.match(discCheck, /discovered check/i);

  // Discovered check + threatening rook on h8
  const discThreat = explainMove({ fen: '4k2r/8/8/4N3/8/8/8/4R1K1 w - - 0 1', best: 'e5g6' });
  checkFormat(discThreat, 'discThreat');
  assert.match(discThreat, /discovered check/i);
  assert.match(discThreat, /rook/i);

  // Double check: Ne5-d6+ AND uncovered Re1 both check Ke8
  const dblCheck = explainMove({ fen: '4k3/8/8/4N3/8/8/8/4R1K1 w - - 0 1', best: 'e5d7' });
  // Note: d7 doesn't check e8; d6 does!
  void dblCheck;
  const realDbl = explainMove({ fen: '4k3/8/8/4N3/8/8/8/4R1K1 w - - 0 1', best: 'e5d6' });
  checkFormat(realDbl, 'double check');
  assert.match(realDbl, /double check/i);

  // Castling with check is NOT reported as discovered check
  const castleCheck = explainMove({ fen: '5k2/8/8/8/8/8/8/4K2R w K - 0 1', best: 'e1g1' });
  checkFormat(castleCheck, 'castle check');
  assert.match(castleCheck, /Castle kingside with check/i);
});

test('f: forks (royal, Q+R, two undefended pieces) and false-positive hang/king guards', () => {
  const royal = explainMove({ fen: '4k3/8/8/1q6/4N3/8/8/4K3 w - - 0 1', best: 'e4d6' });
  checkFormat(royal, 'royal fork');
  assert.equal(royal, 'Fork the enemy king and queen to win material.');

  const pawnFork = explainMove({ fen: '4k3/8/3n1r2/8/4P3/8/8/4K3 w - - 0 1', best: 'e4e5' });
  checkFormat(pawnFork, 'pawn fork');
  assert.match(pawnFork, /^Fork the enemy (knight|rook) and (knight|rook) to win material\.$/);

  const undefFork = explainMove({ fen: '8/n6k/5r2/8/8/3Q4/8/4K3 w - - 0 1', best: 'd3d4' });
  checkFormat(undefFork, 'queen fork two undefended');
  assert.match(undefFork, /^Fork the enemy (knight|rook) and (knight|rook) to win material\.$/);

  // Undefended mover captured by enemy king is NOT a fork
  const kingTakesMover = explainMove({ fen: '3qk3/8/8/4N3/8/8/8/4K3 w - - 0 1', best: 'e5f7' });
  checkFormat(kingTakesMover, 'king captures undefended mover');
  assert.doesNotMatch(kingTakesMover, /Fork/);

  // Lower-value pawn legally captures forker -> NOT a fork
  const pawnTakesForker = explainMove({ fen: 'r2qk3/1pp5/8/8/2N5/8/8/4K3 w - - 0 1', best: 'c4d6' });
  checkFormat(pawnTakesForker, 'pawn takes forker');
  assert.doesNotMatch(pawnTakesForker, /Fork/);

  // Defended target of lower value (Qa4+ vs Ke8 & Nb5 defended by a6) -> NOT a fork
  const defendedKnight = explainMove({ fen: '4k3/8/p7/1n6/8/8/8/3QK3 w - - 0 1', best: 'd1a4' });
  checkFormat(defendedKnight, 'defended lower target');
  assert.doesNotMatch(defendedKnight, /Fork/);

  // King stepping next to two pawns must NOT claim a fork
  const kingNearPawns = explainMove({ fen: '4k3/8/8/2p1p3/8/3K4/8/8 w - - 0 1', best: 'd3e4' });
  checkFormat(kingNearPawns, 'king near pawns');
  assert.doesNotMatch(kingNearPawns, /Fork/);

  // PR #30 regression: checking moves must not suppress legal pawn defenses in canLegallyDefend
  const bb5Check = explainMove({ fen: '4k3/1p6/n7/8/8/8/4B3/4K3 w - - 0 1', best: 'e2b5' });
  checkFormat(bb5Check, 'Bb5+ defended knight');
  assert.doesNotMatch(bb5Check, /Fork/);
  assert.match(bb5Check, /Give check/i);

  const qa4Check = explainMove({ fen: '4k3/8/8/3p4/2n5/8/8/Q3K3 w - - 0 1', best: 'a1a4' });
  checkFormat(qa4Check, 'Qa4+ defended knight');
  assert.doesNotMatch(qa4Check, /Fork/);
  assert.match(qa4Check, /Give check/i);

  // PR #30 regression: enemy king defending a piece on a non-check attack must not be blocked by mover's square
  const qd4KingDef = explainMove({ fen: '8/8/8/1k6/2n2n2/8/3Q4/4K3 w - - 0 1', best: 'd2d4' });
  checkFormat(qd4KingDef, 'Qd4 king-defended knight');
  assert.doesNotMatch(qd4KingDef, /Fork/);

  const be4KingDef = explainMove({ fen: '8/1k6/2n3n1/8/8/8/8/4K2B w - - 0 1', best: 'h1e4' });
  checkFormat(be4KingDef, 'Be4 king-defended knight');
  assert.doesNotMatch(be4KingDef, /Fork/);
});

test('g: winning / free / PV-gain / equal-trade captures (with legal pin awareness)', () => {
  const freeQueen = explainMove({ fen: 'rnb1kbnr/pppp1ppp/8/4P1q1/8/8/PPP1PPPP/RNBQKBNR w KQkq - 1 3', best: 'c1g5' });
  checkFormat(freeQueen, 'free queen');
  assert.equal(freeQueen, 'Win the undefended queen on g5.');

  // Pinned "defender" (Nc6 pinned to Ke8 by Bb5 -> d5 cannot be legally recaptured!)
  const pinnedDef = explainMove({ fen: 'r1bqkbnr/ppp2ppp/2n5/1B1np3/8/8/PPPPPPPP/RNBQK1NR w KQkq - 0 1', best: 'd1d5' });
  void pinnedDef;
  const pinnedDef2 = explainMove({ fen: 'r1b1kbnr/ppp2ppp/2n5/1B1p4/8/8/PPP1PPPP/RNBQK1NR w KQkq - 0 1', best: 'd1d5' });
  checkFormat(pinnedDef2, 'pinned defender');
  assert.equal(pinnedDef2, 'Win the undefended pawn on d5.');

  const favorable = explainMove({ fen: 'rnbqkbnr/ppp1pppp/8/3q4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', best: 'e4d5' });
  checkFormat(favorable, 'favorable capture');
  assert.equal(favorable, 'Capture the queen on d5 to win material.');

  // PV material gain: Nxe5 Nxe5 d4e5 (net +1)
  const pvGain = explainMove({
    fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R w KQkq - 0 4',
    best: 'f3e5',
    pv: ['f3e5', 'c6e5', 'd4e5'],
    evalCp: 90,
  });
  checkFormat(pvGain, 'pv gain');
  assert.equal(pvGain, 'Capture the pawn to gain material.');

  // Equal trade in PV
  const eqTrade = explainMove({
    fen: '4k3/8/8/3q4/8/3Q4/8/4K3 w - - 0 1',
    best: 'd3d5',
    pv: ['d3d5', 'e8d7'],
  });
  void eqTrade;
  const queenTrade = explainMove({
    fen: '3qk3/8/8/3n4/8/3Q4/8/4K3 w - - 0 1',
    best: 'd3d5',
    pv: ['d3d5', 'd8d5'],
  });
  checkFormat(queenTrade, 'queen trade');
  assert.match(queenTrade, /Capture the knight|trade pieces/i);
  const exactQueenTrade = explainMove({
    fen: '4k3/2p5/8/3q4/8/3Q4/8/4K3 w - - 0 1',
    best: 'd3d5',
    pv: ['d3d5', 'c7d6'],
  });
  void exactQueenTrade;
  const trueQueenTrade = explainMove({
    fen: '4k3/8/4p3/3q4/8/3Q4/8/4K3 w - - 0 1',
    best: 'd3d5',
    pv: ['d3d5', 'e6d5'],
  });
  checkFormat(trueQueenTrade, 'true queen trade');
  assert.equal(trueQueenTrade, 'Capture the queen to trade pieces and simplify.');

  // PR #30 regression: equal pawn exchanges and short-PV equal piece trades must not claim material gain
  const scand = explainMove({
    fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
    best: 'e4d5',
    pv: ['e4d5', 'd8d5', 'b1c3'],
  });
  checkFormat(scand, 'Scandinavian exd5');
  assert.equal(scand, 'Capture the pawn to trade pawns and open lines.');

  const dxe5 = explainMove({
    fen: 'rnbqkbnr/ppp2ppp/3p4/4p3/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3',
    best: 'd4e5',
    pv: ['d4e5', 'd6e5'],
  });
  checkFormat(dxe5, 'd4xe5 equal pawn trade');
  assert.equal(dxe5, 'Capture the pawn to trade pawns and open lines.');

  const epTrade = explainMove({
    fen: '4k3/4p3/8/3pP3/8/8/8/4K3 w - d6 0 1',
    best: 'e5d6',
    pv: ['e5d6', 'e7d6'],
  });
  checkFormat(epTrade, 'en passant trade');
  assert.equal(epTrade, 'Capture the pawn en passant to trade pawns and open lines.');

  const shortPvPieceTrade = explainMove({
    fen: 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 3 4',
    best: 'b5c6',
  });
  checkFormat(shortPvPieceTrade, 'short-PV Bxc6 trade');
  assert.equal(shortPvPieceTrade, 'Capture the knight to trade pieces and simplify.');

  const downWinBack = explainMove({
    fen: 'rnb1kbnr/pppp1ppp/8/4P1q1/8/8/PPP1PPPP/RNBQKBNR w KQkq - 1 3',
    best: 'c1g5',
    evalCp: -300,
  });
  checkFormat(downWinBack, 'down-heavy win back material');
  assert.equal(downWinBack, 'Capture the queen on g5 to win back material.');
});

test('h: pins and skewers (no false pin on Bc4 targeting f7)', () => {
  const pinKing = explainMove({ fen: 'r1bqkbnr/ppp2ppp/2np4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 4', best: 'f1b5' });
  checkFormat(pinKing, 'pin to king');
  assert.equal(pinKing, 'Pin the knight to the king to restrict its movement.');

  const pinQueen = explainMove({ fen: 'rnbqkb1r/pppp1ppp/5n2/4p3/3PP3/2N5/PPP2PPP/R1BQKBNR w KQkq - 0 4', best: 'c1g5' });
  checkFormat(pinQueen, 'pin to queen');
  assert.equal(pinQueen, 'Pin the knight to the queen to restrict its movement.');

  // Bc4 aiming at f7 -> Ng8 or f7 -> Kg8 must NOT produce a false pawn-pin explanation
  const italian = explainMove({ fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', best: 'f1c4' });
  checkFormat(italian, 'italian Bc4');
  assert.doesNotMatch(italian, /Pin/i);
  assert.match(italian, /Develop your bishop/i);

  const skewerKR = explainMove({ fen: '4k2r/8/8/8/8/8/R7/4K3 w - - 0 1', best: 'a2a8' });
  checkFormat(skewerKR, 'skewer K+R');
  assert.equal(skewerKR, 'Skewer the enemy king to win the rook behind it.');

  const skewerQR = explainMove({ fen: '7r/8/8/4q3/8/8/1P6/B3K3 w - - 0 1', best: 'a1c3' });
  checkFormat(skewerQR, 'skewer Q+R');
  assert.equal(skewerQR, 'Skewer the enemy queen to win the rook behind it.');

  // PR #30 non-blocking: skewering king to a safely defended cheaper/equal piece must not claim Skewer to win it
  const skewerDefendedBishop = explainMove({ fen: '4kbr1/8/8/8/8/8/R7/4K3 w - - 0 1', best: 'a2a8' });
  checkFormat(skewerDefendedBishop, 'skewer defended bishop');
  assert.doesNotMatch(skewerDefendedBishop, /Skewer/i);
});

test('i: saves an attacked piece (when not losing or superseded by higher tactic)', () => {
  // Undefended rook on a4 attacked by bishop on c6 moves to safe a1
  const saveRook = explainMove({ fen: '4k3/8/2b5/8/R7/8/8/4K3 w - - 0 1', best: 'a4a1' });
  checkFormat(saveRook, 'save rook');
  assert.equal(saveRook, 'Save your attacked rook by moving it to safety on a1.');

  // Defended queen attacked by pawn moves to safety
  const saveQueen = explainMove({ fen: '4k3/8/2p5/3p4/4Q3/3P4/8/4K3 w - - 0 1', best: 'e4e2' });
  checkFormat(saveQueen, 'save queen');
  assert.equal(saveQueen, 'Save your attacked queen by moving it to safety on e2.');

  // PR #30 non-blocking: moving onto a square attacked by a lower-value piece is NOT "to safety" even when cp >= 300
  const unsafeDest = explainMove({ fen: '4k3/8/2b5/8/R7/1p6/8/4K3 w - - 0 1', best: 'a4a2', evalCp: 500 });
  checkFormat(unsafeDest, 'unsafe destination not saved');
  assert.doesNotMatch(unsafeDest, /to safety/i);
});

test('j/k/l/m/n/o: check, promotion, passed pawn, threat, only-move, gimmicky, positional principles, and edge safety', () => {
  const promo = explainMove({ fen: '4k3/P7/8/8/8/8/8/4K3 w - - 0 1', best: 'a7a8n' });
  checkFormat(promo, 'promo');
  assert.match(promo, /Promote the pawn to a knight/i);

  // PR #30 regression: promotion uses promoted piece value (Rc8xa8 takes promoted queen for a rook)
  for (const extra of [{}, { evalCp: 500 }]) {
    const promoSac = explainMove({ fen: '2r2k2/P7/4p3/3n4/8/8/8/R3K3 w - - 0 1', best: 'a7a8q', ...extra });
    checkFormat(promoSac, 'promo uses promoted value');
    assert.doesNotMatch(promoSac, /Fork|Pin/i);
    assert.match(promoSac, /^Promote the pawn to a queen/);
  }

  // PR #30 regression: promotion with check mentions both promotion and check
  const promoCheckW = explainMove({ fen: '4k3/P7/8/8/8/8/8/4K3 w - - 0 1', best: 'a7a8q' });
  checkFormat(promoCheckW, 'white promo with check');
  assert.match(promoCheckW, /^Promote the pawn to a queen with check/);

  const promoCheckB = explainMove({ fen: '4k3/8/8/8/8/8/p7/4K3 b - - 0 1', best: 'a2a1q' });
  checkFormat(promoCheckB, 'black promo with check');
  assert.match(promoCheckB, /^Promote the pawn to a queen with check/);

  const passedPush = explainMove({ fen: '4k3/8/8/8/3P4/8/8/4K3 w - - 0 1', best: 'd4d5' });
  checkFormat(passedPush, 'passed pawn');
  assert.match(passedPush, /passed pawn.*d-file/i);

  const blockedPawn = explainMove({ fen: '4k3/8/4p3/8/3P4/8/8/4K3 w - - 0 1', best: 'd4d5' });
  checkFormat(blockedPawn, 'not passed pawn');
  assert.doesNotMatch(blockedPawn, /passed pawn/i);

  const threat = explainMove({ fen: '4k3/8/8/3q4/8/8/4N3/4K3 w - - 0 1', best: 'e2f4' });
  checkFormat(threat, 'threat');
  assert.match(threat, /Attack the enemy queen with your knight/i);

  const onlyMove = explainMove({
    fen: '4k3/8/8/8/8/8/8/R3K3 w - - 0 1',
    best: 'e1e2',
    lines: [
      { best: { from: 'e1', to: 'e2', promotion: null }, evalCp: 120, mate: null },
      { best: { from: 'e1', to: 'd1', promotion: null }, evalCp: -40, mate: null },
    ],
  });
  checkFormat(onlyMove, 'only move');
  assert.match(onlyMove, /Only sound move/i);

  const openFileRook = explainMove({ fen: 'r3k2r/pppb1ppp/2n5/8/8/8/PPP2PPP/R3K2R w KQkq - 0 1', best: 'a1d1' });
  checkFormat(openFileRook, 'open file rook');
  assert.equal(openFileRook, 'Place your rook on the open d-file to control key squares.');

  const semiOpenRook = explainMove({ fen: 'r3k2r/ppppp1pp/8/8/8/8/PPP2PPP/R3K2R w KQkq - 0 1', best: 'a1d1' });
  checkFormat(semiOpenRook, 'semi-open file rook');
  assert.equal(semiOpenRook, 'Place your rook on the semi-open d-file to target the enemy pawn.');

  const endgameKing = explainMove({ fen: '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', best: 'e1d2' });
  checkFormat(endgameKing, 'endgame king');
  assert.match(endgameKing, /Activate your king in the endgame/i);

  const castle = explainMove({ fen: 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', best: 'e1g1' });
  checkFormat(castle, 'castle');
  assert.match(castle, /Castle now/i);

  const centralize = explainMove({ fen: '4k3/8/8/8/8/2N5/8/4K3 w - - 0 1', best: 'c3d5' });
  checkFormat(centralize, 'centralize');
  assert.match(centralize, /Place your knight in the centre/i);

  const pressure = explainMove({ fen: START, best: 'a2a3', evalCp: -400 });
  checkFormat(pressure, 'under pressure');
  assert.match(pressure, /under pressure/i);

  // Black-side symmetry: Black knight fork & Black passed pawn push
  const blackFork = explainMove({ fen: '4k3/8/8/8/3n4/8/3R4/6K1 b - - 0 1', best: 'd4f3' });
  checkFormat(blackFork, 'black fork');
  assert.equal(blackFork, 'Fork the enemy king and rook to win material.');

  const blackPassed = explainMove({ fen: '4k3/8/8/8/3p4/8/8/4K3 b - - 0 1', best: 'd4d3' });
  checkFormat(blackPassed, 'black passed pawn');
  assert.match(blackPassed, /passed pawn.*d-file/i);

  for (const idea of Object.keys(IDEAS)) {
    const gm = explainMove({ fen: START, best: 'a2a4', mode: 'gimmicky', idea, evalCp: 0 });
    checkFormat(gm, `gimmicky ${idea}`);
    assert.equal(gm, IDEAS[idea].tip);
  }

  // Adversarial / stalemate / invalid inputs never throw
  for (const inp of [
    null, undefined, {}, { fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', best: null },
    { fen: 'garbage', best: 'zz' }, { fen: START, best: 'e2e4', pv: 'bad', lines: 'bad' },
  ]) {
    let t;
    assert.doesNotThrow(() => { t = explainMove(inp); });
    checkFormat(t, 'invalid/stalemate');
  }
  void sanitize;
});

test('content.js opt-in AI: storage.onChanged toggles useAi without restarting, and useAi:false makes 0 messaging calls', async () => {
  const listeners = [];
  let explainCalls = 0;
  const mem = { [SETTINGS_KEY]: { useAi: false, apiKey: 'sk-test' } };
  const api = {
    runtime: {
      getURL: (p) => p,
      sendMessage: async (m) => {
        if (m?.type === 'chessmate:explain') {
          explainCalls++;
          return { text: 'AI upgraded explanation.', source: 'llm' };
        }
        return { ok: true };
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
    const page = dom.makeLivePage({ moveListEmpty: true });
    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/play/computer' }, chromeApi: api, storage: api.storage.local,
    });
    dom.body.appendChild(Object.assign(dom.createElement('button'), { className: 'resign-button', textContent: 'Resign' }));
    await tick();
    for (let t = 0; t < 1200; t += 40) { clock.advance(40); await tick(); }

    const panel = dom.doc.querySelector('[data-chessmate-panel]');
    assert.ok(panel && panel.textContent.includes('Source: Engine'));
    assert.equal(explainCalls, 0);

    // Flip useAi on via storage.onChanged, then make a move cycle so user is White again
    for (const fn of listeners) fn({ [SETTINGS_KEY]: { newValue: { useAi: true } } }, 'local');
    dom.movePiece('e2', 'e4'); page.addMove('e4'); await tick();
    for (let t = 0; t < 600; t += 40) { clock.advance(40); await tick(); }
    dom.movePiece('e7', 'e5'); page.addMove('e5'); await tick();
    for (let t = 0; t < 1200; t += 40) { clock.advance(40); await tick(); }

    assert.equal(explainCalls, 1);
    assert.ok(panel.textContent.includes('Source: AI'));
    assert.ok(panel.textContent.includes('AI upgraded explanation.'));
    watcher.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.Worker = prevWorker;
    globalThis.MutationObserver = prevMO;
  }

  // Also double-check createRationaleService direct call
  const svc = createRationaleService({ getSettings: async () => ({ useAi: false, apiKey: 'k' }), fetchImpl: async () => { throw new Error('no'); } });
  const res = await svc.explain({ fen: START, best: 'e2e4', evalCp: 30 });
  assert.equal(res.source, 'engine');
});

test('real Stockfish under Node: accurate <=25w explanations on classic tactical & positional fixtures', { timeout: 120000 }, async () => {
  const fixtures = [
    {
      name: 'hanging queen capture',
      fen: 'rnb1kbnr/pppp1ppp/8/4P1q1/8/8/PPP1PPPP/RNBQKBNR w KQkq - 1 3',
      depth: 8,
      expectMove: 'c1g5',
      expectText: /Win the undefended queen on g5\./,
    },
    {
      name: 'knight fork (king + rook)',
      fen: 'r3k2r/ppp2ppp/8/1N6/8/8/PPP2PPP/3R1RK1 w kq - 0 1',
      depth: 8,
      expectMove: 'b5c7',
      expectText: /Fork the enemy king and rook to win material\./,
    },
    {
      name: 'back-rank mate in 1',
      fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
      depth: 8,
      expectMove: 'a1a8',
      expectText: /Delivers checkmate immediately\./,
    },
    {
      name: 'skewer (king + rook)',
      fen: '4k2r/8/8/8/8/8/R7/4K3 w - - 0 1',
      depth: 8,
      expectMove: 'a2a8',
      expectText: /Skewer the enemy king to win the rook behind it\./,
    },
    {
      name: 'pin (queen to king)',
      fen: 'r3k3/p3qppp/8/8/8/8/5PPP/R4RK1 w - - 0 1',
      depth: 8,
      expectMove: /^[af]1e1$/,
      expectText: /Pin the queen to the king to restrict its movement\./,
    },
    {
      name: 'save attacked queen',
      fen: '3qr1k1/5ppp/2p5/3p4/4Q3/8/5PPP/5RK1 w - - 0 1',
      depth: 8,
      expectText: /Save your attacked queen by moving it to safety/,
    },
    {
      name: 'quiet opening move',
      fen: START,
      depth: 10,
      expectText: /central space|Develop your knight|Develop your bishop/i,
    },
    {
      name: 'Scandinavian equal pawn trade',
      fen: 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      depth: 8,
      expectMove: 'e4d5',
      expectText: /Capture the pawn to trade pawns and open lines\./,
    },
  ];

  const eng = realEngine();
  const report = [];
  try {
    for (const fx of fixtures) {
      const res = await eng.analyze(fx.fen, { depth: fx.depth, multipv: 5 });
      assert.ok(res.best, fx.name);
      const uci = res.best.from + res.best.to + (res.best.promotion || '');
      if (fx.expectMove instanceof RegExp) assert.match(uci, fx.expectMove, `${fx.name}: got ${uci}`);
      else if (fx.expectMove) assert.equal(uci, fx.expectMove, `${fx.name}: got ${uci}`);
      const why = explainMove({ ...res, fen: fx.fen });
      checkFormat(why, fx.name);
      assert.match(why, fx.expectText, `${fx.name} (${uci}): ${why}`);
      report.push(`${fx.name} [${uci}]: ${why}`);
    }
  } finally {
    eng.dispose();
  }
  console.log('Real Stockfish explainer examples:\n' + report.join('\n'));
});

test('6-vibe explainMove & buildPrompt stay crisp (<=25w, <=180c, 1 sentence) across all vibes', () => {
  const italian = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const castlePos = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5';
  const promoPos = '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1';
  const passedPos = '4k3/8/8/3P4/8/8/8/4K3 w - - 0 1';
  const samples = [
    { mode: 'orthodox', fen: START, best: 'e2e4', idea: null, evalCp: 30 },
    { mode: 'gimmicky', fen: italian, best: 'a2a3', idea: 'flank-pawn', evalCp: 10 },
    { mode: 'aggressive', fen: italian, best: 'f3g5', idea: 'king-attack', evalCp: 20 },
    { mode: 'aggressive', fen: italian, best: 'c4f7', idea: 'check', evalCp: 10 },
    { mode: 'defensive', fen: castlePos, best: 'e1g1', idea: 'castle-safety', evalCp: 25 },
    { mode: 'defensive', fen: castlePos, best: 'a2a3', idea: 'prophylaxis', evalCp: 15 },
    { mode: 'defensive', fen: italian, best: 'b1c3', idea: 'safe-development', evalCp: 25 },
    { mode: 'defensive', fen: italian, best: 'd2d3', idea: 'solid-structure', evalCp: 20 },
    { mode: 'chaotic', fen: italian, best: 'f3g5', idea: 'multi-threat', evalCp: 15 },
    { mode: 'chaotic', fen: italian, best: 'f3g5', idea: 'chaotic-fork', evalCp: 15 },
    { mode: 'chaotic', fen: italian, best: 'f1b5', idea: 'chaotic-pin', evalCp: 15 },
    { mode: 'chaotic', fen: italian, best: 'f3g5', idea: 'king-chaos', evalCp: 15 },
    { mode: 'chaotic', fen: italian, best: 'd2d4', idea: 'sharp-tension', evalCp: 15 },
    { mode: 'dominate', fen: promoPos, best: 'e7e8q', idea: 'queen-promotion', evalCp: 950 },
    { mode: 'dominate', fen: passedPos, best: 'd5d6', idea: 'passed-pawn-push', evalCp: 350 },
    { mode: 'dominate', fen: italian, best: 'a2a4', idea: 'pawn-queening', evalCp: 20 },
    { mode: 'dominate', fen: italian, best: 'a2a4', idea: 'material-crush', evalCp: 20 },
  ];

  assert.equal(modeList().length, 6);
  for (const s of samples) {
    const why = explainMove(s);
    checkFormat(why, `${s.mode}/${s.idea}`);
    const whyKo = explainMove(s, { lang: 'ko' });
    assert.ok(whyKo.length > 0 && whyKo.length <= MAX_CHARS, `${s.mode}/${s.idea} ko len`);
    assert.ok(words(whyKo) <= MAX_WORDS, `${s.mode}/${s.idea} ko words=${words(whyKo)}: ${whyKo}`);
    const fallbackNoIdea = explainMove({ fen: s.fen, best: s.best, mode: s.mode, evalCp: s.evalCp });
    checkFormat(fallbackNoIdea, `${s.mode}/none`);
    const prompt = buildPrompt({ ...s, pv: [s.best] });
    assert.ok(prompt.system.includes(`<= ${MAX_WORDS} words`));
    assert.equal(prompt.system.split('Examples (match this direct tone):\n')[1].split('\n').filter(Boolean).length, 3);
  }
  // Chaotic & Defensive no-moveFacts fallbacks + legacy 'solid' compat remain concise EN/KO
  checkFormat(explainMove({ fen: 'bad', best: '', mode: 'chaotic', evalCp: 10 }), 'chaotic/bad-fen');
  checkFormat(explainMove({ fen: 'bad', best: '', mode: 'solid', evalCp: 10 }), 'solid-compat/bad-fen');
  assert.ok(words(explainMove({ fen: italian, best: 'b1c3', mode: 'solid', evalCp: 20 }, { lang: 'ko' })) <= MAX_WORDS);
  assert.ok(IDEAS['castle-safety'] && IDEAS['king-attack'] && IDEAS['safe-development']);
  assert.ok(IDEAS['multi-threat'] && IDEAS['chaotic-fork'] && IDEAS['chaotic-pin'] && IDEAS['king-chaos'] && IDEAS['sharp-tension']);
  assert.ok(IDEAS['queen-promotion'] && IDEAS['pawn-queening'] && IDEAS['passed-pawn-push'] && IDEAS['material-crush']);
});

test('Real Stockfish WASM: 6-vibe explainMove outputs <=25w 1-sentence explanations across vibes', { timeout: 120000 }, async () => {
  const fixtures = [
    { name: 'italian', fen: 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4' },
    { name: 'castle_or_dev', fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5' },
    { name: 'dominate_queening', fen: '6k1/P4p2/8/8/3Q4/8/6K1/8 w - - 0 1' },
  ];
  const eng = realEngine();
  try {
    for (const fx of fixtures) {
      const res = await eng.analyze(fx.fen, { depth: 10, multipv: 5 });
      for (const m of modeList()) {
        const sel = applyMode(m.id, res, fx.fen);
        assert.ok(sel && sel.move, `${fx.name}/${m.id}`);
        const why = explainMove({
          fen: fx.fen,
          best: sel.move,
          evalCp: sel.evalCp,
          mate: sel.mate,
          pv: sel.pv,
          mode: sel.effectiveMode,
          idea: sel.idea,
          suppressMate: sel.suppressMate,
        });
        checkFormat(why, `${fx.name}/${m.id}`);
        const whyKo = explainMove({
          fen: fx.fen,
          best: sel.move,
          evalCp: sel.evalCp,
          mate: sel.mate,
          pv: sel.pv,
          mode: sel.effectiveMode,
          idea: sel.idea,
          suppressMate: sel.suppressMate,
        }, { lang: 'ko' });
        assert.ok(whyKo.length > 0 && whyKo.length <= MAX_CHARS && words(whyKo) <= MAX_WORDS, `${fx.name}/${m.id} ko: ${whyKo}`);
      }
    }
  } finally {
    eng.dispose();
  }
});

test('Dominate suppressMate suppresses checkmate explanations and explains domination ideas in EN, KO, and buildPrompt', () => {
  const winPromoFen = '6k1/P1p2p1p/6p1/8/8/8/4QPPP/6K1 w - - 0 1';
  const promoEn = explainMove({
    fen: winPromoFen,
    best: 'a7a8q',
    evalCp: null,
    mate: 8,
    pv: ['a7a8q'],
    mode: 'dominate',
    idea: 'queen-promotion',
    suppressMate: true,
  });
  checkFormat(promoEn, 'dominate/suppressMate promo EN');
  assert.doesNotMatch(promoEn, /\b(?:checkmate|mate)\b/i);
  assert.match(promoEn, /queen|promot/i);

  const promoKo = explainMove({
    fen: winPromoFen,
    best: 'a7a8q',
    evalCp: null,
    mate: 8,
    pv: ['a7a8q'],
    mode: 'dominate',
    idea: 'queen-promotion',
    suppressMate: true,
  }, { lang: 'ko' });
  assert.ok(promoKo.length > 0 && promoKo.length <= MAX_CHARS && words(promoKo) <= MAX_WORDS);
  assert.doesNotMatch(promoKo, /메이트/);
  assert.match(promoKo, /퀸|승진/);

  const capFen = '6k1/p4ppp/8/8/8/8/4QPPP/R5K1 w - - 0 1';
  const capEn = explainMove({
    fen: capFen,
    best: 'a1a7',
    evalCp: 1499,
    mate: null,
    pv: ['a1a7'],
    mode: 'dominate',
    idea: 'material-crush',
    suppressMate: true,
  });
  checkFormat(capEn, 'dominate/suppressMate capture EN');
  assert.doesNotMatch(capEn, /\b(?:checkmate|mate)\b/i);
  assert.match(capEn, /win|takes|captur|material/i);

  const pawnFen = '6k1/5p2/P7/8/8/8/1Q4K1/8 w - - 0 1';
  const pawnEn = explainMove({
    fen: pawnFen,
    best: 'a6a7',
    evalCp: null,
    mate: 4,
    pv: ['a6a7'],
    mode: 'dominate',
    idea: 'pawn-queening',
    suppressMate: true,
  });
  checkFormat(pawnEn, 'dominate/suppressMate pawn EN');
  assert.doesNotMatch(pawnEn, /\b(?:checkmate|mate)\b/i);
  assert.match(pawnEn, /pawn|seventh|promot/i);

  const promptSuppressed = buildPrompt({
    fen: winPromoFen,
    best: 'a7a8q',
    evalCp: null,
    mate: 8,
    pv: ['a7a8q'],
    mode: 'dominate',
    idea: 'queen-promotion',
    suppressMate: true,
  });
  assert.doesNotMatch(promptSuppressed.user, /mate in 8/i);
  assert.match(promptSuppressed.user, /dominate|material|promot/i);

  // Cleared board (suppressMate: false): normal checkmate copy is restored
  const clearedFen = '6k1/8/6K1/8/8/8/8/R7 w - - 0 1';
  const clearedEn = explainMove({
    fen: clearedFen,
    best: 'a1a8',
    evalCp: null,
    mate: 1,
    pv: ['a1a8'],
    mode: 'orthodox',
    suppressMate: false,
  });
  checkFormat(clearedEn, 'cleared/mate EN');
  assert.match(clearedEn, /checkmate immediately/i);

  const clearedKo = explainMove({
    fen: clearedFen,
    best: 'a1a8',
    evalCp: null,
    mate: 1,
    pv: ['a1a8'],
    mode: 'orthodox',
    suppressMate: false,
  }, { lang: 'ko' });
  assert.match(clearedKo, /체크메이트/);
});

