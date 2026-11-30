import test from 'node:test';
import assert from 'node:assert/strict';
import { piecesToPlacement } from '../src/board.js';

test('starting position', () => {
  const pcs = [];
  const back = 'rnbqkbnr';
  for (let f = 1; f <= 8; f++) {
    pcs.push(`piece w${back[f - 1]} square-${f}1`, `piece wp square-${f}2`,
             `piece bp square-${f}7`, `piece b${back[f - 1]} square-${f}8`);
  }
  assert.equal(piecesToPlacement(pcs), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR');
});

test('after 1.e4 e5 (second screenshot)', () => {
  const pcs = [];
  const back = 'rnbqkbnr';
  for (let f = 1; f <= 8; f++) {
    pcs.push(`piece w${back[f - 1]} square-${f}1`, `piece b${back[f - 1]} square-${f}8`);
    if (f !== 5) pcs.push(`piece wp square-${f}2`, `piece bp square-${f}7`);
  }
  pcs.push('piece wp square-54', 'piece bp square-55');
  assert.equal(piecesToPlacement(pcs), 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR');
});

import { orientation, sideToMove, isUserTurn, castlingRights, enPassantTarget, toFen, cleanMoves } from '../src/board.js';

function pieces(placement) {
  const out = [];
  placement.split('/').forEach((row, i) => {
    let f = 1;
    for (const c of row) {
      if (/\d/.test(c)) f += Number(c);
      else out.push(`piece ${c === c.toUpperCase() ? 'w' : 'b'}${c.toLowerCase()} square-${f++}${8 - i}`);
    }
  });
  return out;
}
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const E4E5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR';

test('orientation from flipped class', () => {
  assert.equal(orientation('board flipped'), 'b');
  assert.equal(orientation('board'), 'w');
});

test('side to move and user turn', () => {
  assert.equal(sideToMove([]), 'w');
  assert.equal(sideToMove(['e4']), 'b');
  assert.equal(sideToMove(['1.', 'e4', 'e5']), 'w');
  assert.equal(isUserTurn('board', ['e4', 'e5']), true);
  assert.equal(isUserTurn('board flipped', ['e4', 'e5']), false);
  assert.equal(isUserTurn('board flipped', ['e4']), true);
});

test('cleanMoves strips numbers and results', () => {
  assert.deepEqual(cleanMoves(['1. e4 e5', '2.Nf3', '1-0']), ['e4', 'e5', 'Nf3']);
});

test('full FEN: start (screenshot 1)', () => {
  assert.equal(toFen(pieces(START), []), `${START} w KQkq - 0 1`);
});

test('full FEN: after 1.e4 e5 (screenshot 2)', () => {
  assert.equal(toFen(pieces(E4E5), ['e4', 'e5']), `${E4E5} w KQkq - 0 2`);
});

test('en passant only with adjacent enemy pawn', () => {
  assert.equal(enPassantTarget('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR', ['e4']), '-');
  const p = 'rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR';
  assert.equal(enPassantTarget(p, ['d4', 'd5', 'e4']), 'e3');
});

test('castling lost by king move, castle, rook move, or missing piece', () => {
  const p = 'r3k2r/8/8/8/8/8/8/R3K2R';
  assert.equal(castlingRights(p, []), 'KQkq');
  assert.equal(castlingRights(p, ['Ke2', 'Ke7', 'Ke1', 'Ke8']), '-');
  assert.equal(castlingRights(p, ['Rhg1', 'a6', 'Rh1']), 'Qkq');
  assert.equal(castlingRights('r3k2r/8/8/8/8/8/8/R3K3', []), 'Qkq');
});
