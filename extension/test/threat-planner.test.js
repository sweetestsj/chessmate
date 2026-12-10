// Comprehensive tests for Threat Planner: planted-threat extraction, options, and content.js wiring (issue #27).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  THREAT_PLANNER_KEY, DEFAULT_THREAT_PLANNER,
  loadThreatPlanner, saveThreatPlanner, normalizeThreatPlanner,
  detectPlantedThreats,
} from '../src/threats.js';
import {
  THREAT_PLANNER_KEY as UI_KEY,
  DEFAULT_THREAT_PLANNER as UI_DEF,
  normalizeThreatPlanner as uiNorm,
} from '../src/settings-ui.js';
import { findOverlay } from '../src/overlay.js';
import { createDom, createClock, tick } from './fakedom.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

function assertCrisp(list, label) {
  for (const t of list) {
    assert.equal(typeof t.text, 'string', `${label}: text must be string`);
    assert.ok(t.text.length > 0 && !t.text.includes('\n'), `${label}: single line`);
    const wc = words(t.text);
    assert.ok(wc <= 20, `${label}: ${wc} words <= 20 ("${t.text}")`);
  }
}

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

// ---- 1. Planted mate-in-1 threats ----
test('detectPlantedThreats: Scholar\'s mate setup (Qh5), back-rank setup, support mate, and promotion mate', () => {
  // Scholar's mate setup: 1. e4 e5 2. Bc4 Nc6 3. Qh5 (White to move, proposes d1h5)
  const scholarsFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 3 3';
  const p1 = detectPlantedThreats(scholarsFen, 'd1h5');
  assert.equal(p1.length, 1);
  assert.equal(p1[0].kind, 'mate');
  assert.equal(p1[0].from, 'h5');
  assert.equal(p1[0].to, 'f7');
  assert.equal(p1[0].san, 'Qxf7#');
  assert.equal(p1[0].text, 'Plants mate on f7 with Qxf7#.');
  assertCrisp(p1, 'scholars-string');

  // Object move shape { from, to, promotion }
  assert.deepEqual(detectPlantedThreats(scholarsFen, { from: 'd1', to: 'h5', promotion: null }), p1);

  // Support piece enables existing Queen mate threat: Qf3 already eyes f7, Bc4 moves to c4 enabling Qxf7#
  const supportFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5Q2/PPPP1PPP/RNB1KBNR w KQkq - 3 3';
  const p2 = detectPlantedThreats(supportFen, 'f1c4');
  assert.equal(p2.length, 1);
  assert.equal(p2[0].kind, 'mate');
  assert.equal(p2[0].from, 'f3');
  assert.equal(p2[0].to, 'f7');
  assert.equal(p2[0].san, 'Qxf7#');
  assertCrisp(p2, 'support-mate');

  // Back-rank setup: Re1 -> Re8# threat after moving rook onto open e-file
  const backRankFen = '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1';
  const p3 = detectPlantedThreats(backRankFen, 'd1e1');
  assert.equal(p3.length, 1);
  assert.equal(p3[0].kind, 'mate');
  assert.equal(p3[0].from, 'e1');
  assert.equal(p3[0].to, 'e8');
  assert.equal(p3[0].san, 'Re8#');
  assertCrisp(p3, 'backRank');

  // Pawn promotion c7c8q planting a mate-in-1 (Bg8 shields Kh8 from immediate check; Nf6 supports Qxg8#)
  const promoMateFen = '6bk/2P2ppp/5N2/8/8/8/8/6K1 w - - 0 1';
  const p4 = detectPlantedThreats(promoMateFen, { from: 'c7', to: 'c8', promotion: 'q' });
  assert.equal(p4.length, 1);
  assert.equal(p4[0].kind, 'mate');
  assert.equal(p4[0].from, 'c8');
  assert.equal(p4[0].to, 'g8');
  assert.equal(p4[0].san, 'Qxg8#');
  assertCrisp(p4, 'promo-mate');
});

// ---- 2. Planted forks ----
test('detectPlantedThreats: knight jump planting fork (undefended & defended targets) and promotion fork', () => {
  // Nb5 -> Nc7 forks Qd5 and Ra8
  const forkFen = 'r5k1/8/8/1N1q4/8/8/8/6K1 w - - 0 1';
  const f1 = detectPlantedThreats(forkFen, 'b5c7');
  assert.equal(f1.length, 1);
  assert.equal(f1[0].kind, 'fork');
  assert.equal(f1[0].from, 'c7');
  assert.equal(f1[0].to, 'd5');
  assert.deepEqual(f1[0].targets, ['d5', 'a8']);
  assert.equal(f1[0].text, 'Plants a fork on queen and rook.');
  assertCrisp(f1, 'knight-fork');

  // Even when Qd5 (by c6) and Ra8 (by Rd8) are defended, knight < queen & rook -> fork still flagged
  const defForkFen = 'r2r2k1/8/2p5/1N1q4/8/8/8/6K1 w - - 0 1';
  const f2 = detectPlantedThreats(defForkFen, 'b5c7');
  assert.equal(f2.length, 1);
  assert.equal(f2[0].kind, 'fork');
  assert.deepEqual(f2[0].targets, ['d5', 'a8']);
  assertCrisp(f2, 'defended-fork');

  // Pawn promotion c7c8n forks Qd6 and Ra7, and c7c8q forks Rd7 and Bc5 (with promoted attacker safe from immediate capture)
  const promoForkFen = '5k2/r1P5/3q4/8/8/8/8/6K1 w - - 0 1';
  const f3 = detectPlantedThreats(promoForkFen, 'c7c8n');
  assert.equal(f3.length, 1);
  assert.equal(f3[0].kind, 'fork');
  assert.equal(f3[0].from, 'c8');
  assert.equal(f3[0].to, 'd6');
  assert.deepEqual(f3[0].targets, ['d6', 'a7']);
  assertCrisp(f3, 'promo-fork-knight');

  const promoQueenForkFen = '8/2Pr4/5k2/8/2b5/8/8/6K1 w - - 0 1';
  const f4 = detectPlantedThreats(promoQueenForkFen, 'c7c8q');
  assert.equal(f4.length, 1);
  assert.equal(f4[0].kind, 'fork');
  assert.equal(f4[0].from, 'c8');
  assert.equal(f4[0].to, 'd7');
  assert.deepEqual(f4[0].targets, ['d7', 'c4']);
  assertCrisp(f4, 'promo-fork-queen');
});

// ---- 3. Planted captures, discovered attacks, castling & removal of defender ----
test('detectPlantedThreats: knight targeting rook/queen, discovered bishop/rook attacks, discovered fork, castling, and defender removal', () => {
  // Knight jump targeting undefended rook
  const hangRookFen = '6k1/r7/8/8/3N4/8/8/6K1 w - - 0 1';
  const c1 = detectPlantedThreats(hangRookFen, 'd4c6');
  assert.equal(c1.length, 1);
  assert.equal(c1[0].kind, 'hanging');
  assert.equal(c1[0].from, 'c6');
  assert.equal(c1[0].to, 'a7');
  assert.equal(c1[0].san, 'Nxa7');
  assert.equal(c1[0].text, 'Threatens the undefended rook on a7.');
  assertCrisp(c1, 'hangRook');

  // Knight jump targeting defended queen (Kh8 avoids check on Nxe7)
  const defQueenFen = '4r2k/4q3/8/8/3N4/8/8/6K1 w - - 0 1';
  const c2 = detectPlantedThreats(defQueenFen, 'd4c6');
  assert.equal(c2.length, 1);
  assert.equal(c2[0].kind, 'capture');
  assert.equal(c2[0].from, 'c6');
  assert.equal(c2[0].to, 'e7');
  assert.equal(c2[0].san, 'Nxe7');
  assert.equal(c2[0].text, 'Targets the queen on e7.');
  assertCrisp(c2, 'defQueen');

  // Discovered rook attack: Na3 -> Nc2 unblocks Ra1 -> Ba7 (and Na3 -> Nc4+ checks Ke5 so Ra1 -> Ra7 is not capturable)
  const discRookFen = '6k1/b7/8/8/8/N7/8/R6K w - - 0 1';
  const c3 = detectPlantedThreats(discRookFen, 'a3c2');
  assert.equal(c3.length, 1);
  assert.equal(c3[0].kind, 'hanging');
  assert.equal(c3[0].from, 'a1');
  assert.equal(c3[0].to, 'a7');
  assert.equal(c3[0].san, 'Rxa7');
  assertCrisp(c3, 'discRook');

  const discRookCheckFen = '8/r7/8/4k3/8/N7/8/R5K1 w - - 0 1';
  const c3b = detectPlantedThreats(discRookCheckFen, 'a3c4');
  assert.equal(c3b.length, 1);
  assert.equal(c3b[0].kind, 'hanging');
  assert.equal(c3b[0].from, 'a1');
  assert.equal(c3b[0].to, 'a7');
  assert.equal(c3b[0].san, 'Rxa7+');
  assertCrisp(c3b, 'discRookCheck');

  // Discovered bishop attack: d2 -> d4 unblocks Bc1 -> Rg5 (Kh1 stays off g-file, Rg5 cannot capture Bc1)
  const discBishopFen = '6k1/8/8/6r1/8/8/3P4/2B4K w - - 0 1';
  const c4 = detectPlantedThreats(discBishopFen, 'd2d4');
  assert.equal(c4.length, 1);
  assert.equal(c4[0].kind, 'hanging');
  assert.equal(c4[0].from, 'c1');
  assert.equal(c4[0].to, 'g5');
  assert.equal(c4[0].san, 'Bxg5');
  assertCrisp(c4, 'discBishop');

  // Discovered fork: Bd4 already eyed Ra7; Pe5 -> Pe6 unblocks Bd4 -> Rg7 creating a fork (neither rook captures Bd4)
  const discForkFen = '6k1/r5r1/8/4P3/3B4/8/8/7K w - - 0 1';
  const c5 = detectPlantedThreats(discForkFen, 'e5e6');
  assert.equal(c5.length, 1);
  assert.equal(c5[0].kind, 'fork');
  assert.equal(c5[0].from, 'd4');
  assert.equal(c5[0].to, 'a7');
  assert.deepEqual(c5[0].targets, ['a7', 'g7']);
  assertCrisp(c5, 'discFork');

  // Castling O-O puts rook on f1 targeting undefended Nf7 (Ka8 does not defend f7)
  const castleFen = 'k7/5n2/8/8/8/8/8/4K2R w K - 0 1';
  const c6 = detectPlantedThreats(castleFen, 'e1g1');
  assert.equal(c6.length, 1);
  assert.equal(c6[0].kind, 'hanging');
  assert.equal(c6[0].from, 'f1');
  assert.equal(c6[0].to, 'f7');
  assertCrisp(c6, 'castleRook');

  // Removal of defender: Bxc6 removes Nc6 defending Pe5 -> Nf3 newly threatens undefended Pe5
  const ruyExFen = 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4';
  const c7 = detectPlantedThreats(ruyExFen, 'b5c6');
  assert.equal(c7.length, 1);
  assert.equal(c7[0].kind, 'hanging');
  assert.equal(c7[0].from, 'f3');
  assert.equal(c7[0].to, 'e5');
  assertCrisp(c7, 'removeDefender');
});

// ---- 4. Anti-clutter filter, checkmate/quiet/check handling, Black symmetry, max/pv, malformed inputs ----
test('detectPlantedThreats: suppresses pre-existing attacks, immediate mates, quiet moves, plain checks; supports Black symmetry, max/pv, and malformed input', () => {
  // Pre-existing unrelated attack (Ra1->Ra7) is NOT repeated on quiet g2-g3
  const preExistingFen = '6k1/r7/8/8/8/8/6P1/R5K1 w - - 0 1';
  assert.deepEqual(detectPlantedThreats(preExistingFen, 'g2g3'), []);

  // Pre-existing fork (Nc7->Qd5+Ra8) is NOT repeated on quiet g2-g3
  const preForkFen = 'r5k1/2N5/8/3q4/8/8/6P1/6K1 w - - 0 1';
  assert.deepEqual(detectPlantedThreats(preForkFen, 'g2g3'), []);

  // Immediate checkmate returns []
  const mateNowFen = '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1';
  assert.deepEqual(detectPlantedThreats(mateNowFen, 'e1e8'), []);
  const scholarsFinish = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 3';
  assert.deepEqual(detectPlantedThreats(scholarsFinish, 'h5f7'), []);

  // Quiet opening moves & defended equal trades return []
  assert.deepEqual(detectPlantedThreats(START_FEN, 'e2e4'), []);
  assert.deepEqual(detectPlantedThreats(START_FEN, 'd2d4'), []);
  assert.deepEqual(detectPlantedThreats(START_FEN, 'g1f3'), []);
  const ruyFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  assert.deepEqual(detectPlantedThreats(ruyFen, 'f1b5'), []);
  const bc4Fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
  assert.deepEqual(detectPlantedThreats(bc4Fen, 'f1c4'), []);

  // Plain check with no other targets returns []
  const checkFen = 'rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3';
  assert.deepEqual(detectPlantedThreats(checkFen, 'f1b5'), []);

  // Royal fork Nc7+ checks Ke8 and attacks undefended Ra8 -> safely flags Ra8
  const royalForkFen = 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1';
  const rf = detectPlantedThreats(royalForkFen, 'd5c7');
  assert.equal(rf.length, 1);
  assert.equal(rf[0].kind, 'hanging');
  assert.equal(rf[0].from, 'c7');
  assert.equal(rf[0].to, 'a8');

  // Black-to-move symmetry: Black Qh4 plants Qxf2# (Bc5 also gains Bxf2# mate support; max:1 keeps primary Qxf2#), and Black Nc2 forks Qd4 & Ra1
  const blackScholars = 'rnbqk1nr/pppp1ppp/8/2b1p3/8/PPN5/2PPPPPP/R1BQKBNR b KQkq - 0 3';
  const b1 = detectPlantedThreats(blackScholars, 'd8h4');
  assert.ok(b1.length >= 1 && b1.length <= 2);
  assert.equal(b1[0].kind, 'mate');
  assert.equal(b1[0].from, 'h4');
  assert.equal(b1[0].to, 'f2');
  assert.equal(b1[0].san, 'Qxf2#');
  assert.equal(b1[0].text, 'Plants mate on f2 with Qxf2#.');
  assert.equal(detectPlantedThreats(blackScholars, 'd8h4', { max: 1 }).length, 1);
  assertCrisp(b1, 'black-scholars');

  const blackFork = '6k1/8/8/8/1n1Q4/8/8/R5K1 b - - 0 1';
  const b2 = detectPlantedThreats(blackFork, 'b4c2');
  assert.equal(b2.length, 1);
  assert.equal(b2[0].kind, 'fork');
  assert.equal(b2[0].from, 'c2');
  assert.deepEqual(b2[0].targets, ['d4', 'a1']);

  // Tie-breaking with pv[2] and max capping (Ne5->c4 uncovers both Ra5->Nh5 and Re1->Ne8)
  const tieFen = '4n3/7k/8/R3N2n/8/8/8/4R1K1 w - - 0 1';
  const tDefault = detectPlantedThreats(tieFen, 'e5c4', { max: 2 });
  assert.equal(tDefault.length, 2);
  const tPvA5 = detectPlantedThreats(tieFen, 'e5c4', { max: 1, pv: ['e5c4', 'h7g7', 'a5h5'] });
  assert.equal(tPvA5.length, 1);
  assert.equal(tPvA5[0].from, 'a5');
  assert.equal(tPvA5[0].to, 'h5');
  const tPvE1 = detectPlantedThreats(tieFen, 'e5c4', { max: 1, pv: ['e5c4', 'h7g7', 'e1e8'] });
  assert.equal(tPvE1.length, 1);
  assert.equal(tPvE1[0].from, 'e1');
  assert.equal(tPvE1[0].to, 'e8');
  assert.deepEqual(detectPlantedThreats(tieFen, 'e5c4', { max: 0 }), []);

  // Malformed FENs, illegal moves, bad opts never throw
  for (const [fen, mv, opts] of [
    [null, 'e2e4', null],
    [undefined, null, undefined],
    ['bad-fen', 'e2e4', {}],
    ['8/8/8/8/8/8/8/8 w - - 0 1', 'e2e4', {}],
    ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x - - 0 1', 'e2e4', {}],
    [START_FEN, 'e2e5', {}],
    [START_FEN, 'e7e5', {}],
    [START_FEN, 'z9z9', { pv: 'garbage' }],
    [START_FEN, { from: 'e2', to: 'e4', promotion: 'q' }, { pv: [123] }],
  ]) {
    assert.doesNotThrow(() => detectPlantedThreats(fen, mv, opts));
    assert.deepEqual(detectPlantedThreats(fen, mv, opts), []);
  }

  // Latency check (< 10ms/call steady-state after 1 warmup call, matching detectOpponentThreats & well under 60ms watchdog)
  const scholarsSetup = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 3 3';
  detectPlantedThreats(scholarsSetup, 'd1h5'); // warmup
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) detectPlantedThreats(scholarsSetup, 'd1h5');
  assert.ok((performance.now() - t0) / 20 < 10, '0ms-class deterministic speed');
});

test('regression (PR #41 QA): checking follow-up captures, pinned defenders, and oppAlreadyInCheck king/pin legality', () => {
  // Repro 2a: Qf4 attacks hanging Rd6; Qxd6+ gives check and Pc5 covers d6 so Ke7 cannot legally recapture (Rd6 cannot capture Qf4)
  const r2a = detectPlantedThreats('8/4k3/3r4/2P5/Q7/8/8/6K1 w - - 0 1', 'a4f4');
  assert.equal(r2a.length, 1);
  assert.equal(r2a[0].kind, 'hanging');
  assert.equal(r2a[0].from, 'f4');
  assert.equal(r2a[0].to, 'd6');
  assert.equal(r2a[0].san, 'Qxd6+');
  assertCrisp(r2a, 'repro-2a');

  // Repro 2b (unobstructed protector Ng5 + pinned defender Be6): Qh5 attacks hanging Rf7; Ke8 blocked by Ng5, Be6 pinned by Re1
  const r2b = detectPlantedThreats('4k3/5r2/4b3/6N1/8/8/8/3QR1K1 w - - 0 1', 'd1h5');
  assert.equal(r2b.length, 1);
  assert.equal(r2b[0].kind, 'hanging');
  assert.equal(r2b[0].from, 'h5');
  assert.equal(r2b[0].to, 'f7');
  assert.equal(r2b[0].san, 'Qxf7+');
  assertCrisp(r2b, 'repro-2b');
  // Note: when Be6 sits between Bc4 and Rf7, Kxf7 IS legal so Rf7 is defended (not a false hanging flag)
  assert.deepEqual(detectPlantedThreats('4k3/5r2/4b3/8/2B5/8/8/3QR1K1 w - - 0 1', 'd1h5'), []);

  // Repro 2c (oppAlreadyInCheck=true): Nf5+ checks Ke7 and uncovers Rd1->Rd8; Pc7 covers d8 so Ke7 cannot recapture
  const r2c = detectPlantedThreats('3r4/2P1k3/8/8/3N4/8/8/3R2K1 w - - 0 1', 'd4f5');
  assert.equal(r2c.length, 1);
  assert.equal(r2c[0].kind, 'hanging');
  assert.equal(r2c[0].from, 'd1');
  assert.equal(r2c[0].to, 'd8');
  assert.equal(r2c[0].san, 'Rxd8+');
  assertCrisp(r2c, 'repro-2c');
  // Knight check + newly covered square variant (Nd4->e6+ checks Kc7, covers d8, and uncovers Rd1->Rd8)
  const r2cAlt = detectPlantedThreats('3r4/2k5/8/8/3N4/8/8/3R2K1 w - - 0 1', 'd4e6');
  assert.ok(
    r2cAlt.some((t) => t.kind === 'hanging' && t.from === 'd1' && t.to === 'd8'),
    `expected discovered Rd1->Rd8 hanging threat in ${JSON.stringify(r2cAlt)}`
  );
  assert.ok(
    r2cAlt.some((t) => t.kind === 'hanging' && t.from === 'e6' && t.to === 'd8'),
    `expected moved Ne6->Rd8 hanging threat in ${JSON.stringify(r2cAlt)}`
  );
  assertCrisp(r2cAlt, 'repro-2c-alt');
  // When Kd7 itself sits between Rd1 and Rd8 (and Pc7->d8 was pre-existing), Rd1 does not attack Rd8 -> []
  assert.deepEqual(detectPlantedThreats('3r4/2Pk4/8/3N4/8/8/8/3R2K1 w - - 0 1', 'd5f6'), []);

  // oppAlreadyInCheck=true + pinned defender: Ng7+ checks Ke8 and uncovers Qf3->Rf7 (Ng5 blocks Ke8, Be6 pinned by Re1)
  const r2d = detectPlantedThreats('4k3/5r2/4b3/5NN1/8/5Q2/8/4R1K1 w - - 0 1', 'f5g7');
  assert.ok(r2d.some((t) => t.kind === 'hanging' && t.from === 'f3' && t.to === 'f7'));
  // Conversely, oppAlreadyInCheck=true + REAL unpinned defender (Ra8 defends Rd8) is NOT falsely flagged hanging
  assert.deepEqual(detectPlantedThreats('r2r4/2P1k3/8/8/3N4/8/8/3R2K1 w - - 0 1', 'd4f5'), []);
});

test('regression (issue #45): suppresses threats from en-prise/recapturable attackers while preserving genuine defended/unstoppable threats', () => {
  // 1. Exact screenshot repro after 10...Bb7, White plays 11. Bxc6:
  //    Black immediately recaptures 11...Bxc6 or 11...dxc6 (or 11...Nxc6), so Bc6 -> Bb7 must NOT be flagged!
  const screenshotFen = 'r2qk2r/pbppnp1p/1pn1p3/1B4BQ/4P3/2P2N2/PP3PP1/R3K2R w KQkq - 1 11';
  assert.deepEqual(detectPlantedThreats(screenshotFen, 'b5c6'), []);
  assert.deepEqual(detectPlantedThreats(screenshotFen, { from: 'b5', to: 'c6', promotion: null }), []);

  // 2. Pawn, equal-value piece, or en passant recapturing move.to (even when move.to is defended) -> suppressed
  //    a) Pawn recapturing defended knight on e5 (d6xe5 wins knight for pawn)
  assert.deepEqual(detectPlantedThreats('6k1/5r2/3p4/8/3P4/5N2/8/6K1 w - - 0 1', 'f3e5'), []);
  //    b) Equal-value target bishop recapturing defended bishop on c6 (1...Bxc6 2. bxc6)
  assert.deepEqual(detectPlantedThreats('6k1/1b6/8/1P6/4B3/8/8/6K1 w - - 0 1', 'e4c6'), []);
  //    c) Equal-value non-target piece recapturing defended bishop on c6 (1...Nxc6 2. bxc6)
  assert.deepEqual(detectPlantedThreats('r5k1/4n3/8/1P6/4B3/8/8/6K1 w - - 0 1', 'e4c6'), []);
  //    d) En passant capture of pawn attacking Nd5 (c2c4 attacked by d4 pawn -> dxc3 e.p.)
  assert.deepEqual(detectPlantedThreats('6k1/8/8/3n4/3p4/8/2P5/6K1 w - - 0 1', 'c2c4'), []);

  // 3. Undefended attacker capturable by opponent (incl. higher-value opponent piece, forks, discovered, promotion, mate stopped by capture) -> suppressed
  //    a) Undefended Pc5 attacking Qd6 -> Black plays Qxc5 winning a free pawn
  assert.deepEqual(detectPlantedThreats('6k1/8/3q4/8/2P5/8/8/6K1 w - - 0 1', 'c4c5'), []);
  //    b) Undefended Nc7 forking Qd8 + Ra8 -> Black plays Qxc7 winning a free knight
  assert.deepEqual(detectPlantedThreats('r2qk3/8/8/1N6/8/8/8/4K3 w - - 0 1', 'b5c7'), []);
  //    c) En-prise promotion/discovered/check attackers are also suppressed
  assert.deepEqual(detectPlantedThreats('r4k2/2Pq4/8/8/8/8/8/6K1 w - - 0 1', 'c7c8q'), []); // Rxc8 / Qxc8
  assert.deepEqual(detectPlantedThreats('6k1/r7/8/8/8/N7/8/R5K1 w - - 0 1', 'a3c2'), []); // Rxa1+
  assert.deepEqual(detectPlantedThreats('6k1/8/8/6q1/8/8/3P4/2B4K w - - 0 1', 'd2d4'), []); // Qxc1#
  assert.deepEqual(detectPlantedThreats('6k1/r5q1/8/4P3/3B4/8/8/7K w - - 0 1', 'e5e6'), []); // Qxd4
  assert.deepEqual(detectPlantedThreats('8/4k3/3r4/2P5/Q7/8/8/6K1 w - - 0 1', 'a4d4'), []); // Rxd4
  assert.deepEqual(detectPlantedThreats('4r3/7k/8/R3N2r/8/8/8/4R1K1 w - - 0 1', 'e5c4'), []); // Rxa5 / Rxe1+
  //    d) Mate threats where capturing `from` or `movedTos` profitably/neutrally prevents mate -> suppressed
  assert.deepEqual(detectPlantedThreats('6k1/5ppp/8/q7/8/8/5PPP/5RK1 w - - 0 1', 'f1e1'), []); // undefended Re1 taken by Qxe1
  assert.deepEqual(detectPlantedThreats('r1b1kbnr/pppp1ppp/2n5/4p1q1/2B1P1P1/8/PPPP1P1P/RNBQK1NR w KQkq - 0 3', 'd1h5'), []); // Qxh5 stops Qxf7#
  const scholarsVsNf6 = detectPlantedThreats('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 4 3', 'd1h5');
  assert.equal(scholarsVsNf6.some((t) => t.kind === 'mate'), false, 'Nxh5 stops Qxf7# mate');
  //       En-prise mate-enabler on moveTo (`movedTos`) invalidates mate from another square:
  //       1. Qh5 hangs to 1...Nxh5, stopping both Qh5->Qxf7# AND Bc4->Bxf7#
  assert.deepEqual(detectPlantedThreats('r1bqkn1r/ppppbppp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 1', 'd1h5'), []);
  //       1. Bc4 hangs to 1...bxc4, stopping Qf3->Qxf7#
  assert.deepEqual(detectPlantedThreats('r1bqkbnr/p1pp1ppp/2n5/1p2p3/4P3/5Q2/PPPP1PPP/RNB1KBNR w KQkq - 0 1', 'f1c4'), []);
  //    e) Overloaded high-value defender fails SEE (Pc5 defended only by Qd4 against Ba7 + Bb6) -> suppressed
  assert.deepEqual(detectPlantedThreats('6k1/b7/1b1q4/8/2PQ4/8/8/6K1 w - - 0 1', 'c4c5'), []);
  //       Back-rank pawn promotion SEE >= 0 when opponent has follow-up recapture (1...Rxd8 2. cxd8=Q Nxd8 -> SEE +1)
  assert.deepEqual(detectPlantedThreats('5rk1/2P2npp/8/8/8/8/8/3R2K1 w - - 0 1', 'd1d8'), []);
  //    f) Black-to-move symmetry: 11...Bxc3 recapturable by b2xc3 or Bb2xc3 -> []
  assert.deepEqual(detectPlantedThreats('r3k2r/pp3ppp/2p2n2/4p3/1b4bq/1PN1P3/PBPPNP1P/R2QK2R b KQkq - 1 11', 'b4c3'), []);

  // 4. Genuine defended lower-value attacker & unstoppable threats -> STILL reported!
  //    a) c5 pawn defended by b4, attacking undefended Qd6 (Qxc5 loses the queen to bxc5!)
  const defPawnUndefQ = detectPlantedThreats('6k1/8/3q4/8/1PP5/8/8/6K1 w - - 0 1', 'c4c5');
  assert.equal(defPawnUndefQ.length, 1);
  assert.equal(defPawnUndefQ[0].kind, 'hanging');
  assert.equal(defPawnUndefQ[0].from, 'c5');
  assert.equal(defPawnUndefQ[0].to, 'd6');
  assert.equal(defPawnUndefQ[0].san, 'cxd6');
  assertCrisp(defPawnUndefQ, 'defended-c5-undef-Qd6');

  //    b) c5 pawn defended by b4, attacking defended Qd6 -> still reported as 'capture'
  const defPawnDefQ = detectPlantedThreats('6k1/4p3/3q4/8/1PP5/8/8/6K1 w - - 0 1', 'c4c5');
  assert.equal(defPawnDefQ.length, 1);
  assert.equal(defPawnDefQ[0].kind, 'capture');
  assert.equal(defPawnDefQ[0].from, 'c5');
  assert.equal(defPawnDefQ[0].to, 'd6');
  assertCrisp(defPawnDefQ, 'defended-c5-def-Qd6');

  //    c) Defended Bc5 (by b4) attacking Qd6 -> still reported (Qxc5 loses queen for bishop)
  const defBishopQ = detectPlantedThreats('6k1/8/3q4/8/1P6/4B3/8/6K1 w - - 0 1', 'e3c5');
  assert.equal(defBishopQ.length, 1);
  assert.equal(defBishopQ[0].from, 'c5');
  assert.equal(defBishopQ[0].to, 'd6');

  //    d) Defended Re1 (by Qd1) threatening Re8# when Black only has Qxe1 (loses Q for R) -> mate still reported
  const defRookMate = detectPlantedThreats('6k1/5ppp/8/q7/8/8/5PPP/3Q1RK1 w - - 0 1', 'f1e1');
  assert.equal(defRookMate.length, 1);
  assert.equal(defRookMate[0].kind, 'mate');
  assert.equal(defRookMate[0].san, 'Re8#');

  //    e) Mate threat where capturing `from` or `moveTo` does NOT prevent mate:
  //       Re8 threatens Rxf8#, and 1...Rxe8 allows 2. Qxe8#
  const unstoppableMate = detectPlantedThreats('5r1k/5ppp/8/8/Q7/8/8/4R2K w - - 0 1', 'e1e8');
  assert.equal(unstoppableMate.length, 1);
  assert.equal(unstoppableMate[0].kind, 'mate');
  assert.equal(unstoppableMate[0].from, 'e8');
  assert.equal(unstoppableMate[0].to, 'f8');
  assert.equal(unstoppableMate[0].san, 'Rxf8#');
  //       Ne2->d4 hangs Nd4 to 1...cxd4, yet discovered Re1->Re8# remains forced
  const discMateEnPriseMoveTo = detectPlantedThreats('6k1/5ppp/8/2p5/8/8/4N3/4R1K1 w - - 0 1', 'e2d4');
  assert.equal(discMateEnPriseMoveTo.length, 1);
  assert.equal(discMateEnPriseMoveTo[0].kind, 'mate');
  assert.equal(discMateEnPriseMoveTo[0].from, 'e1');
  assert.equal(discMateEnPriseMoveTo[0].to, 'e8');
  assert.equal(discMateEnPriseMoveTo[0].san, 'Re8#');

  //    f) Pinned opponent piece cannot legally capture `from`: Re1 pins Ne7 to Ke8, so Bc6 attacking Ra8 is safe!
  const pinnedCap = detectPlantedThreats('r3k3/4n3/8/1B6/8/8/8/4R1K1 w - - 0 1', 'b5c6');
  assert.equal(pinnedCap.length, 1);
  assert.equal(pinnedCap[0].kind, 'hanging');
  assert.equal(pinnedCap[0].from, 'c6');
  assert.equal(pinnedCap[0].to, 'a8');

  //    g) Back-rank squares defended by a promoting pawn run full SEE instead of equal/lower fast-path bypass:
  //       1...Rxc8 2. bxc8=Q loses material (SEE = -4) -> Qc8 -> Ra8 reported
  const backRankPromoQ = detectPlantedThreats('r7/1PP4k/8/8/8/8/8/6K1 w - - 0 1', 'c7c8q');
  assert.equal(backRankPromoQ.length, 1);
  assert.equal(backRankPromoQ[0].from, 'c8');
  assert.equal(backRankPromoQ[0].to, 'a8');
  assert.equal(backRankPromoQ[0].san, 'Qxa8');
  //       1...Rxd8 2. exd8=Q loses material (SEE = -8) -> Rd8 -> Ra8 reported
  const backRankPromoR = detectPlantedThreats('r7/4P2k/8/8/8/8/8/3R2K1 w - - 0 1', 'd1d8');
  assert.equal(backRankPromoR.length, 1);
  assert.equal(backRankPromoR[0].from, 'd8');
  assert.equal(backRankPromoR[0].to, 'a8');
  assert.equal(backRankPromoR[0].san, 'Rxa8');
  //       1...Rxd8 2. cxd8=Q+ loses material (SEE = -8) -> Rd8 -> Rxf8# mate reported
  const backRankPromoMate = detectPlantedThreats('5rk1/2P2ppp/5n2/8/8/B7/8/3R2K1 w - - 0 1', 'd1d8');
  assert.equal(backRankPromoMate.length, 1);
  assert.equal(backRankPromoMate[0].kind, 'mate');
  assert.equal(backRankPromoMate[0].from, 'd8');
  assert.equal(backRankPromoMate[0].to, 'f8');
  assert.equal(backRankPromoMate[0].san, 'Rxf8#');
  //       Black-to-move (fy === 0): 1. Rxd1 exd1=Q+ loses material (SEE = -8) -> Rd1 -> Rxa1+ reported
  const backRankPromoBlack = detectPlantedThreats('3r2k1/8/8/8/8/8/4p3/R6K b - - 0 1', 'd8d1');
  assert.equal(backRankPromoBlack.length, 1);
  assert.equal(backRankPromoBlack[0].from, 'd1');
  assert.equal(backRankPromoBlack[0].to, 'a1');
  assert.equal(backRankPromoBlack[0].san, 'Rxa1+');

  // 5. Warm latency on complex middlegame screenshot position stays < 10 ms/call
  detectPlantedThreats(screenshotFen, 'b5c6');
  const t1 = performance.now();
  for (let i = 0; i < 20; i++) detectPlantedThreats(screenshotFen, 'b5c6');
  assert.ok((performance.now() - t1) / 20 < 10, 'complex middlegame en-prise filter < 10ms/call');
});

// ---- 5. Settings persistence & Options UI ----
test('threatPlanner settings persistence, settings-ui exports, and options.html/options.js wiring', async () => {
  assert.equal(THREAT_PLANNER_KEY, 'chessmate.threatPlanner');
  assert.equal(DEFAULT_THREAT_PLANNER, true);
  assert.equal(UI_KEY, THREAT_PLANNER_KEY);
  assert.equal(UI_DEF, DEFAULT_THREAT_PLANNER);
  assert.equal(uiNorm(undefined), true);
  assert.equal(uiNorm(false), false);
  assert.equal(normalizeThreatPlanner('nope'), true);

  const store = {};
  const storage = { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) };
  assert.equal(await loadThreatPlanner(storage), true);
  await saveThreatPlanner(false, storage);
  assert.equal(store[THREAT_PLANNER_KEY], false);
  assert.equal(await loadThreatPlanner(storage), false);

  const failing = { get: async () => { throw new Error('err'); }, set: async () => { throw new Error('quota'); } };
  assert.equal(await loadThreatPlanner(failing), true);
  assert.equal(await saveThreatPlanner(false, failing), false);
  assert.equal(await loadThreatPlanner(null), true);

  const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
  assert.match(html, /id="threatPlanner"/);
  assert.match(html, /Threat planner \(show planted future threats\)/);

  const elems = new Map();
  for (const id of [
    'fairplayTitle', 'fairplayText', 'learning', 'useAi', 'provider',
    'endpoint', 'model', 'apiKey', 'blunderAlerts', 'threatAlerts', 'threatPlanner', 'save', 'status',
    'err-provider', 'err-endpoint', 'err-model', 'err-apiKey',
  ]) {
    const listeners = {};
    elems.set(id, { id, value: '', checked: false, textContent: '', className: '', listeners, addEventListener(t, f) { listeners[t] = f; } });
  }
  const optMem = {};
  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  globalThis.document = { getElementById: (id) => elems.get(id) };
  globalThis.chrome = {
    storage: { local: { get: async (k) => ({ [k]: optMem[k] }), set: async (o) => Object.assign(optMem, o) } },
    permissions: { request: async () => true },
  };
  try {
    await import(`../src/options.js?planner=${Date.now()}`);
    await tick();
    assert.equal(elems.get('threatPlanner').checked, true, 'defaults ON');
    elems.get('threatPlanner').checked = false;
    elems.get('threatPlanner').listeners.change();
    await tick();
    assert.equal(optMem[THREAT_PLANNER_KEY], false);
    assert.equal(elems.get('status').textContent, 'Threat planner off.');
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
});

// ---- 6. End-to-end content.js integration ----
test('content.js integration: Vibe/Opening instant switch, live toggle off/on, no startup flash when false, opponent-turn & #22 gate', async () => {
  const prevChrome = globalThis.chrome;
  const prevMO = globalThis.MutationObserver;
  const content = await import('../src/content.js');

  // Position after 1. e4 e5 2. Bc4 Nc6 (White to move):
  // - Rank-1 (Orthodox): g1f3 (quiet here — e5 is defended by Nc6 -> 0 planted threats)
  // - Aggressive alternative (within 50cp): d1h5 (Qh5 plants Qxf7#!)
  // - Opening book (Italian Game): f1c4? Let's test opening book by having position 1. e4 e5 2. Nf3 Nc6 where Italian plays f1c4 (0 threats) vs switching to Any/Aggressive!
  const setupScholarsPage = (dom) => {
    const page = dom.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5', 'Bc4', 'Nc6'] });
    dom.movePiece('e2', 'e4');
    dom.movePiece('e7', 'e5');
    dom.movePiece('f1', 'c4');
    dom.movePiece('b8', 'c6');
    dom.body.appendChild(el(dom, 'button', 'abort-button', 'Abort'));
    return page;
  };

  try {
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'g1', to: 'f3', promotion: null },
        evalCp: 35,
        pv: ['g1f3', 'g8f6'],
        lines: [
          { best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 35, pv: ['g1f3', 'g8f6'], multipv: 1 },
          { best: { from: 'd1', to: 'h5', promotion: null }, evalCp: 10, pv: ['d1h5', 'g7g6', 'h5f3'], multipv: 2 },
        ],
      }),
      stop() {},
      dispose() {},
    }));

    // Part A: #22 inactive gate on lobby -> 0 planned threats even if storage changes
    const domLobby = createDom();
    const clockLobby = createClock();
    globalThis.MutationObserver = domLobby.MutationObserver;
    const pageLobby = setupScholarsPage(domLobby);
    const lobbyUi = el(domLobby, 'div', 'sidebar-play-component new-game-index-component');
    lobbyUi.appendChild(el(domLobby, 'button', 'cc-button-primary', 'Start Game'));
    domLobby.body.appendChild(lobbyUi);
    const lobbyListeners = [];
    const lobbyApi = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: (fn) => lobbyListeners.push(fn) } },
    };
    globalThis.chrome = lobbyApi;
    const wLobby = content.start(domLobby.doc, {
      setTimer: clockLobby.setTimer, clearTimer: clockLobby.clearTimer, now: clockLobby.now,
      loc: { pathname: '/play/online' }, chromeApi: lobbyApi, storage: lobbyApi.storage.local,
    });
    await settle(clockLobby, 600);
    for (const fn of lobbyListeners) fn({ [THREAT_PLANNER_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.equal(findOverlay(pageLobby.board), null, '#22 inactive lobby shows zero overlays');
    assert.equal(domLobby.doc.querySelector('[data-chessmate-planned]'), null, '#22 inactive lobby shows zero PLANTS callout');
    wLobby.stop();

    // Part B: Active game -> Vibe switch (Orthodox Nf3 -> Aggressive Qh5), live toggle off/on, Opening switch, opponent turn, game over
    const store = {};
    const listeners = [];
    const storage = { get: async (k) => (k in store ? { [k]: store[k] } : {}), set: async (o) => Object.assign(store, o) };
    const api = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: storage, onChanged: { addListener: (fn) => listeners.push(fn) } },
    };
    globalThis.chrome = api;

    const dom = createDom();
    const clock = createClock();
    globalThis.MutationObserver = dom.MutationObserver;
    const page = setupScholarsPage(dom);
    const watcher = content.start(dom.doc, {
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
      loc: { pathname: '/game/live/2701' }, chromeApi: api, storage,
    });

    // Wait for Stockfish to finish (Orthodox Nf3 -> 0 planted threats)
    await settle(clock, 600);
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'Orthodox Nf3 green arrow shown');
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]') || null, null, 'Nf3 plants 0 threats');
    const plannedOff = dom.doc.querySelector('[data-chessmate-planned]');
    assert.ok(!plannedOff || plannedOff.style.display === 'none', 'PLANTS callout hidden when 0 threats');

    // Switch Vibe to Aggressive -> Qh5 immediately draws violet planned threat + PLANTS callout
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick();
    assert.ok(dom.doc.querySelector('[data-chessmate-move]').textContent.includes('Qh5'), 'Aggressive picks Qh5');
    const plannedLayer = findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]');
    assert.ok(plannedLayer, 'Aggressive Qh5 renders <g data-chessmate-planned-threats>');
    const plannedCallout = dom.doc.querySelector('[data-chessmate-planned]');
    assert.ok(plannedCallout && plannedCallout.style.display === 'flex', 'Aggressive Qh5 shows PLANTS callout');
    assert.ok(plannedCallout.textContent.includes('Qxf7#'));

    // Live toggle OFF via storage.onChanged immediately removes violet layer & PLANTS while keeping green arrow
    for (const fn of listeners) fn({ [THREAT_PLANNER_KEY]: { newValue: false } }, 'local');
    await tick();
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]') || null, null, 'toggle off clears violet layer');
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-arrow]'), 'toggle off preserves green arrow');
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]')?.style.display, 'none', 'toggle off hides PLANTS');

    // Toggle back ON restores violet layer & PLANTS
    for (const fn of listeners) fn({ [THREAT_PLANNER_KEY]: { newValue: true } }, 'local');
    await tick();
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]'), 'toggle on restores violet layer');
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]')?.style.display, 'flex', 'toggle on restores PLANTS');

    // Switch Vibe back to Orthodox (Nf3) -> immediately clears violet layer & PLANTS
    dom.doc.querySelector('[data-chessmate-vibe="orthodox"]').click();
    await tick();
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]') || null, null, 'switching to quiet move clears violet layer');
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]')?.style.display, 'none', 'switching to quiet move hides PLANTS');

    // Switch back to Aggressive (Qh5), then switch Opening -> Italian Game (Wait: in 1.e4 e5 2.Bc4 Nc6, switch back to Aggressive then play move -> opponent turn clears)
    dom.doc.querySelector('[data-chessmate-vibe="aggressive"]').click();
    await tick();
    assert.ok(findOverlay(page.board)?.querySelector('[data-chessmate-planned-threats]'));

    // Switching Opening to Ruy Lopez? Wait: check Vienna / King's Gambit or position in Italian book:
    // Actually let's move on to opponent's turn and verify cleanup!
    dom.movePiece('d1', 'h5');
    page.addMove('Qh5');
    await tick();
    await settle(clock, 300);
    assert.equal(findOverlay(page.board)?.querySelector('[data-chessmate-arrow],[data-chessmate-marks],[data-chessmate-threats],[data-chessmate-planned-threats],[data-chessmate-mate-seq],[data-chessmate-tactic-seq],[data-chessmate-piece-hint],[data-chessmate-vision]') || null, null, 'opponent turn clears planned threat overlay');
    assert.equal(dom.doc.querySelector('[data-chessmate-planned]')?.style.display, 'none', 'opponent turn clears PLANTS callout');
    assert.equal(dom.runaway, false);
    watcher.stop();

    // Part C: Opening book switch updates planted threats immediately (1. e4 e5 2. Nf3 Nc6 -> Italian Book Bc4 (0 threats) vs Aggressive / Any!)
    // Also test stored false startup flash guard on Scholar's Qh5 as top line!
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'd1', to: 'h5', promotion: null },
        evalCp: 25,
        pv: ['d1h5', 'g7g6', 'h5f3'],
        lines: [
          { best: { from: 'd1', to: 'h5', promotion: null }, evalCp: 25, pv: ['d1h5', 'g7g6', 'h5f3'], multipv: 1 },
          { best: { from: 'g1', to: 'f3', promotion: null }, evalCp: 10, pv: ['g1f3', 'g8f6'], multipv: 2 },
        ],
      }),
      stop() {},
      dispose() {},
    }));

    // 1. Opening book switch in 1. e4 e5 2. Bc4 Nc6: wait — Italian book after 1.e4 e5 2.Nf3 Nc6 suggests Bc4 (0 threats),
    // while switching Opening to 'any' on that mock engine shows Qh5 (Wait: Qh5 is illegal if Nf3? No, in 1.e4 e5 2.Nf3 Nc6, d1h5 IS legal! And Bc4 isn't on c4 so Qh5 attacks e5 if undefended, no e5 is defended by Nc6!).
    // Instead test 1. e4 e5 2. Bc4 Nc6 with Vienna? Wait: after 1.e4 e5 2.Nf3 (Black to move) or 1.e4 e5 (White to move):
    // From 1.e4 e5 (White to move), Italian Book suggests g1f3 (Nf3 attacks undefended e5 -> Threatens undefended pawn on e5!),
    // while Opening 'any' + Orthodox mock engine suggests a2a3 (0 threats)!
    const storeOp = {};
    const apiOp = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: { get: async (k) => (k in storeOp ? { [k]: storeOp[k] } : {}), set: async (o) => Object.assign(storeOp, o) }, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiOp;
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'a2', to: 'a3', promotion: null },
        evalCp: 20,
        pv: ['a2a3'],
        lines: [{ best: { from: 'a2', to: 'a3', promotion: null }, evalCp: 20, pv: ['a2a3'], multipv: 1 }],
      }),
      stop() {},
      dispose() {},
    }));
    const domOp = createDom();
    const clockOp = createClock();
    globalThis.MutationObserver = domOp.MutationObserver;
    const pageOp = domOp.makeLivePage({ moveListEmpty: false, moves: ['e4', 'e5'] });
    domOp.movePiece('e2', 'e4');
    domOp.movePiece('e7', 'e5');
    domOp.body.appendChild(el(domOp, 'button', 'abort-button', 'Abort'));
    const wOp = content.start(domOp.doc, {
      setTimer: clockOp.setTimer, clearTimer: clockOp.clearTimer, now: clockOp.now,
      loc: { pathname: '/game/live/2702' }, chromeApi: apiOp, storage: apiOp.storage.local,
    });
    await settle(clockOp, 600);
    assert.equal(findOverlay(pageOp.board)?.querySelector('[data-chessmate-planned-threats]') || null, null, 'Any/a3 plants 0 threats');
    const opSel = domOp.doc.querySelector('[data-chessmate-opening]');
    opSel.value = 'italian';
    opSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.ok(domOp.doc.querySelector('[data-chessmate-move]').textContent.includes('Nf3'), 'Italian book suggests Nf3');
    assert.ok(findOverlay(pageOp.board)?.querySelector('[data-chessmate-planned-threats]'), 'Opening switch immediately renders Nf3->e5 planted threat');
    assert.ok(domOp.doc.querySelector('[data-chessmate-planned]')?.textContent.includes('undefended pawn on e5'));
    opSel.value = 'any';
    opSel.dispatchEvent({ type: 'change', stopPropagation() {} });
    await tick();
    assert.equal(findOverlay(pageOp.board)?.querySelector('[data-chessmate-planned-threats]') || null, null, 'Switching Opening back clears planned threat');
    wOp.stop();

    // 2. Stored threatPlanner = false (deferred storage read): zero startup flash at t=0, pending, or after Stockfish completes
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'd1', to: 'h5', promotion: null },
        evalCp: 25,
        pv: ['d1h5', 'g7g6', 'h5f3'],
        lines: [{ best: { from: 'd1', to: 'h5', promotion: null }, evalCp: 25, pv: ['d1h5', 'g7g6', 'h5f3'], multipv: 1 }],
      }),
      stop() {},
      dispose() {},
    }));
    let resolveFalse;
    const falseStorage = {
      get: (k) => (k === THREAT_PLANNER_KEY ? new Promise((r) => { resolveFalse = r; }) : Promise.resolve({})),
      set: async () => {},
    };
    const apiFalse = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: falseStorage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiFalse;
    const domF = createDom();
    const clockF = createClock();
    globalThis.MutationObserver = domF.MutationObserver;
    const pageF = setupScholarsPage(domF);
    const wF = content.start(domF.doc, {
      setTimer: clockF.setTimer, clearTimer: clockF.clearTimer, now: clockF.now,
      loc: { pathname: '/game/live/2703' }, chromeApi: apiFalse, storage: falseStorage,
    });
    await settle(clockF, 600);
    assert.ok(findOverlay(pageF.board)?.querySelector('[data-chessmate-arrow]'), 'primary arrow still renders while planner storage pending');
    assert.equal(findOverlay(pageF.board)?.querySelector('[data-chessmate-planned-threats]') || null, null, 'pending storage: zero violet flash');
    assert.equal(domF.doc.querySelector('[data-chessmate-planned]') || null, null, 'pending storage: zero PLANTS flash');

    resolveFalse({ [THREAT_PLANNER_KEY]: false });
    await tick();
    assert.equal(findOverlay(pageF.board)?.querySelector('[data-chessmate-planned-threats]') || null, null, 'settled false: never renders violet layer');
    assert.equal(domF.doc.querySelector('[data-chessmate-planned]') || null, null, 'settled false: never renders PLANTS');
    wF.stop();

    // 3. Game-over clears active planted threats (#22 gate)
    globalThis.chrome = api;
    const domG = createDom();
    const clockG = createClock();
    globalThis.MutationObserver = domG.MutationObserver;
    const pageG = setupScholarsPage(domG);
    const wG = content.start(domG.doc, {
      setTimer: clockG.setTimer, clearTimer: clockG.clearTimer, now: clockG.now,
      loc: { pathname: '/game/live/2704' }, chromeApi: api, storage: { get: async () => ({}), set: async () => {} },
    });
    await settle(clockG, 600);
    assert.ok(findOverlay(pageG.board)?.querySelector('[data-chessmate-planned-threats]'), 'active game shows Qh5 planted mate');
    domG.body.appendChild(el(domG, 'div', 'game-over-modal-component', 'Game Over'));
    await tick();
    await settle(clockG, 200);
    assert.equal(findOverlay(pageG.board), null, 'game-over clears planned threats overlay');
    assert.equal(domG.doc.querySelector('[data-chessmate-planned]')?.style.display, 'none', 'game-over clears PLANTS');
    wG.stop();

    // 4. Deferred storage=true waits without flash and draws once settled; storage=null works synchronously
    let resolveTrue;
    const trueStorage = {
      get: (k) => (k === THREAT_PLANNER_KEY ? new Promise((r) => { resolveTrue = r; }) : Promise.resolve({})),
      set: async () => {},
    };
    const apiTrue = {
      runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }) },
      storage: { local: trueStorage, onChanged: { addListener: () => {} } },
    };
    globalThis.chrome = apiTrue;
    const domT = createDom();
    const clockT = createClock();
    globalThis.MutationObserver = domT.MutationObserver;
    const pageT = setupScholarsPage(domT);
    const wT = content.start(domT.doc, {
      setTimer: clockT.setTimer, clearTimer: clockT.clearTimer, now: clockT.now,
      loc: { pathname: '/game/live/2705' }, chromeApi: apiTrue, storage: trueStorage,
    });
    await settle(clockT, 600);
    assert.equal(findOverlay(pageT.board)?.querySelector('[data-chessmate-planned-threats]') || null, null);
    resolveTrue({ [THREAT_PLANNER_KEY]: true });
    await tick();
    assert.ok(findOverlay(pageT.board)?.querySelector('[data-chessmate-planned-threats]'), 'renders once deferred storage resolves true');
    assert.equal(domT.doc.querySelector('[data-chessmate-planned]')?.style.display, 'flex');
    wT.stop();

    // 5. Flipped board (user is Black) with opponent threat (Bb2->e5) AND planted threat (Qh4->Qxf2#)
    content.__resetEngine(Promise.resolve({
      analyze: async () => ({
        best: { from: 'd8', to: 'h4', promotion: null },
        evalCp: 120,
        pv: ['d8h4', 'g2g3', 'h4f2'],
        lines: [{ best: { from: 'd8', to: 'h4', promotion: null }, evalCp: 120, pv: ['d8h4', 'g2g3', 'h4f2'], multipv: 1 }],
      }),
      stop() {},
      dispose() {},
    }));
    globalThis.chrome = undefined;
    const domFlip = createDom();
    const clockFlip = createClock();
    globalThis.MutationObserver = domFlip.MutationObserver;
    const pageFlip = domFlip.makeLivePage({ moveListEmpty: false, moves: ['b3', 'e5', 'Bb2', 'Bc5', 'Na3'] });
    pageFlip.board.className = 'board flipped';
    domFlip.movePiece('b2', 'b3');
    domFlip.movePiece('e7', 'e5');
    domFlip.movePiece('c1', 'b2');
    domFlip.movePiece('f8', 'c5');
    domFlip.movePiece('b1', 'a3');
    domFlip.body.appendChild(el(domFlip, 'button', 'abort-button', 'Abort'));
    const apiFlip = {
      runtime: { sendMessage: async () => ({ text: 'Threaten checkmate on f2 immediately.', source: 'llm' }) },
    };
    const wFlip = content.start(domFlip.doc, {
      setTimer: clockFlip.setTimer, clearTimer: clockFlip.clearTimer, now: clockFlip.now,
      loc: { pathname: '/game/live/2706' }, chromeApi: apiFlip, storage: null,
    });
    await settle(clockFlip, 600);
    const flipOverlay = findOverlay(pageFlip.board);
    assert.ok(flipOverlay?.querySelector('[data-chessmate-arrow]'), 'flipped: green move arrow present');
    assert.ok(flipOverlay?.querySelector('[data-chessmate-threats]'), 'flipped: crimson opponent threat layer present');
    assert.ok(flipOverlay?.querySelector('[data-chessmate-planned-threats]'), 'flipped: violet planned threat layer present');
    assert.equal(domFlip.doc.querySelector('[data-chessmate-threat]')?.style.display, 'flex', 'flipped: THREAT callout present');
    assert.equal(domFlip.doc.querySelector('[data-chessmate-planned]')?.style.display, 'flex', 'flipped: PLANTS callout present');
    assert.ok(domFlip.doc.querySelector('[data-chessmate-planned]').textContent.includes('Qxf2#'));
    wFlip.stop();
  } finally {
    content.__resetEngine();
    globalThis.chrome = prevChrome;
    globalThis.MutationObserver = prevMO;
  }
});
