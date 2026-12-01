// Deterministic move facts from FEN + UCI (SAN, piece, capture, check, castling...).
// Not a full legal-move generator: disambiguation ignores pins; good enough for display.
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const DIRS = {
  n: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
};
DIRS.q = DIRS.k = [...DIRS.b, ...DIRS.r];
const sq = (f, r) => 'abcdefgh'[f] + (r + 1);

export function parseFen(fen) {
  if (typeof fen !== 'string') return null;
  const parts = fen.trim().split(/\s+/);
  const rows = (parts[0] || '').split('/');
  if (rows.length !== 8) return null;
  const board = Array.from({ length: 8 }, () => Array(8).fill(null)); // board[rank][file]
  for (let i = 0; i < 8; i++) {
    let f = 0;
    for (const ch of rows[i]) {
      if (/[1-8]/.test(ch)) f += +ch;
      else if (/[pnbrqkPNBRQK]/.test(ch) && f < 8) board[7 - i][f++] = ch;
      else return null;
    }
    if (f !== 8) return null;
  }
  return { board, turn: parts[1] === 'b' ? 'b' : 'w', castling: parts[2] || '-', ep: parts[3] || '-' };
}

const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');

function attacks(board, f, r, p) {
  const t = p.toLowerCase(), out = [];
  if (t === 'p') {
    const dr = colorOf(p) === 'w' ? 1 : -1;
    for (const df of [-1, 1]) if (f + df >= 0 && f + df < 8 && r + dr >= 0 && r + dr < 8) out.push([f + df, r + dr]);
    return out;
  }
  const slide = t === 'b' || t === 'r' || t === 'q';
  for (const [df, dr] of DIRS[t]) {
    let x = f + df, y = r + dr;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      out.push([x, y]);
      if (!slide || board[y][x]) break;
      x += df; y += dr;
    }
  }
  return out;
}

function inCheck(board, color) {
  let k = null;
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if (board[r][f] === (color === 'w' ? 'K' : 'k')) k = [f, r];
  if (!k) return false;
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = board[r][f];
    if (p && colorOf(p) !== color && attacks(board, f, r, p).some(([x, y]) => x === k[0] && y === k[1])) return true;
  }
  return false;
}

function hasAnyLegal(board, color, ep) {
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = board[r][f];
    if (!p || colorOf(p) !== color) continue;
    const cands = [];
    if (p.toLowerCase() === 'p') {
      const dr = color === 'w' ? 1 : -1;
      for (const [x, y] of attacks(board, f, r, p)) if ((board[y][x] && colorOf(board[y][x]) !== color) || sq(x, y) === ep) cands.push([x, y]);
      if (board[r + dr]?.[f] === null) {
        cands.push([f, r + dr]);
        if (r === (color === 'w' ? 1 : 6) && board[r + 2 * dr][f] === null) cands.push([f, r + 2 * dr]);
      }
    } else for (const [x, y] of attacks(board, f, r, p)) if (!board[y][x] || colorOf(board[y][x]) !== color) cands.push([x, y]);
    for (const [x, y] of cands) {
      const b = board.map((row) => row.slice());
      b[y][x] = p; b[r][f] = null;
      if (!inCheck(b, color)) return true;
    }
  }
  return false;
}

/** Facts about a UCI move in a position, or null if it cannot be interpreted. */
export function moveFacts(fen, best) {
  const uci = typeof best === 'string' ? best : best ? `${best.from || ''}${best.to || ''}${best.promotion || ''}` : '';
  const m = /^([a-h])([1-8])([a-h])([1-8])([qrbn])?$/i.exec(uci || '');
  const pos = parseFen(fen);
  if (!m || !pos) return null;
  const f1 = m[1].toLowerCase().charCodeAt(0) - 97, r1 = +m[2] - 1, f2 = m[3].toLowerCase().charCodeAt(0) - 97, r2 = +m[4] - 1;
  const { board } = pos;
  const piece = board[r1][f1];
  if (!piece || colorOf(piece) !== pos.turn) return null;
  const type = piece.toLowerCase(), color = pos.turn, enemy = color === 'w' ? 'b' : 'w';
  const target = board[r2][f2];
  if (target && colorOf(target) === color) return null;
  const castle = type === 'k' && Math.abs(f2 - f1) === 2 && r1 === r2;
  const enPassant = type === 'p' && !target && f1 !== f2 && sq(f2, r2) === pos.ep;
  const captured = enPassant ? 'p' : target ? target.toLowerCase() : null;
  const promotion = type === 'p' && (r2 === 7 || r2 === 0) ? (m[5] || 'q').toLowerCase() : null;

  const after = board.map((row) => row.slice());
  after[r2][f2] = promotion ? (color === 'w' ? promotion.toUpperCase() : promotion) : piece;
  after[r1][f1] = null;
  if (enPassant) after[r1][f2] = null;
  if (castle) { const rf = f2 > f1 ? 7 : 0; after[r2][f2 > f1 ? 5 : 3] = after[r2][rf]; after[r2][rf] = null; }

  const check = inCheck(after, enemy);
  const mate = check && !hasAnyLegal(after, enemy, '-');

  let san;
  if (castle) san = f2 > f1 ? 'O-O' : 'O-O-O';
  else {
    san = type === 'p' ? '' : type.toUpperCase();
    if (type !== 'p') {
      const others = [];
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        if ((f === f1 && r === r1) || board[r][f] !== piece) continue;
        if (attacks(board, f, r, piece).some(([x, y]) => x === f2 && y === r2)) others.push([f, r]);
      }
      if (others.length) {
        if (!others.some(([f]) => f === f1)) san += sq(f1, r1)[0];
        else if (!others.some(([, r]) => r === r1)) san += sq(f1, r1)[1];
        else san += sq(f1, r1);
      }
    } else if (captured) san += sq(f1, r1)[0];
    if (captured) san += 'x';
    san += sq(f2, r2);
    if (promotion) san += '=' + promotion.toUpperCase();
  }
  san += mate ? '#' : check ? '+' : '';

  // development: minor piece leaving its home rank early
  const homeRank = color === 'w' ? 0 : 7;
  const develops = (type === 'n' || type === 'b') && r1 === homeRank && r2 !== homeRank;
  const centre = f2 >= 2 && f2 <= 5 && r2 >= 2 && r2 <= 5 && (f2 === 3 || f2 === 4) && (r2 === 3 || r2 === 4);
  // does the moved piece now attack something valuable that is undefended-ish (value >= its own)?
  let threatens = null;
  if (!castle) for (const [x, y] of attacks(after, f2, r2, after[r2][f2])) {
    const t = after[y][x];
    if (t && colorOf(t) === enemy && t.toLowerCase() !== 'k' && VALUES[t.toLowerCase()] > Math.max(VALUES[type], 1) && (!threatens || VALUES[t.toLowerCase()] > VALUES[threatens])) threatens = t.toLowerCase();
  }
  const pieces = board.flat().filter(Boolean).length;
  return { san, uci, piece: NAMES[type], type, color, captured: captured && NAMES[captured], capturedValue: captured ? VALUES[captured] : 0,
    check, mate, castle: castle ? (f2 > f1 ? 'kingside' : 'queenside') : null, promotion: promotion && NAMES[promotion], enPassant,
    develops, centre, threatens: threatens && NAMES[threatens], pieceCount: pieces, fromFile: f1, toFile: f2, fromRank: r1, toRank: r2 };
}

export function sanOf(fen, best) { return moveFacts(fen, best)?.san || null; }
