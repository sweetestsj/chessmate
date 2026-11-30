import { piecesToPlacement } from './board.js';
// TODO(M2): observe board mutations, detect user's turn, call engine, draw overlay.
const board = document.querySelector('wc-chess-board, chess-board');
if (board) {
  const placement = piecesToPlacement([...board.querySelectorAll('.piece')].map((e) => e.className));
  console.debug('[ChessMate] placement', placement);
}
