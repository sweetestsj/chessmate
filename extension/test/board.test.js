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
