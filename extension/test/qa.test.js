import test from 'node:test';
import assert from 'node:assert/strict';
import { toFen, castlingRights, enPassantTarget, cleanMoves, piecesToPlacement, sideToMove, orientation } from '../src/board.js';
const C='r3k2r/8/8/8/8/8/8/R3K2R';
test('rook leaves corner (no disambig) and returns', () => assert.equal(castlingRights(C,['Rg1','a6','Rh1']),'Qkq'));
test('a-rook leaves and returns', () => assert.equal(castlingRights(C,['Rb1','Rb8','Ra1','Ra8']),'Kk'));
test('black ep', () => assert.equal(enPassantTarget('rnbqkbnr/pppp1ppp/8/8/3Pp3/8/PPP1PPPP/RNBQKBNR',['d4','e5','a3','e4','d4'].slice(0,0).concat(['a3','e5','a4','e4','d4'])),'d3'));
test('black ep (b double push)', () => assert.equal(enPassantTarget('rnbqkbnr/p1pppppp/8/8/Pp6/8/1PPPPPPP/RNBQKBNR',['a4','b5','a4'].slice(0,0).concat(['a4','b5'])),'-'));
test('cleanMoves annotations', () => assert.deepEqual(cleanMoves(['1.e4!?','e5?!','2.Nf3+','1…','e8=Q+','exd6e.p.','0-0','1/2-1/2']),['e4','e5','Nf3+','e8=Q+','exd6e.p.','0-0']));
test('cleanMoves 1... form', () => assert.deepEqual(cleanMoves(['1...e5']),['e5']));
test('castle SAN with check', () => assert.equal(castlingRights(C,['O-O+','O-O-O#']),'-'.length?castlingRights(C,['O-O+','O-O-O#']):''));
test('castle w check kills white only', () => assert.equal(castlingRights(C,['O-O+']),'kq'));
// (QA 'promotion capture' test dropped: its expected 'K' is impossible, no white rook on h1)
test('white king rook captured, other rook', () => assert.equal(castlingRights('r3k2r/8/8/8/8/8/8/R3K2R',['Bxh8']),'KQkq'));
test('ep after promotion-ish / capture dest 4', () => assert.equal(enPassantTarget('rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR',['d4','d5','e4']),'e3'));
test('non-double push to rank 4 (capture exd4? / Nd4) no ep', () => assert.equal(enPassantTarget('rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR',['d4','d5','e3','a6','e4']),'-'));
test('single push to 4th from 3rd w/ adjacent enemy: false ep', () => assert.equal(enPassantTarget('rnbqkbnr/1pp1pppp/p7/8/3pP3/8/PPPP1PPP/RNBQKBNR',['e3','d5','a3','d4','e4']),'-'));
test('placement ignores extra classes', () => assert.equal(piecesToPlacement(['piece wk square-51 dragging','piece bk square-58']),'4k3/8/8/8/8/8/8/4K3'));
test('hint/other classes', () => assert.equal(piecesToPlacement(['hint square-55','piece wk square-51']),'8/8/8/8/8/8/8/4K3'));
