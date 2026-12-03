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
    if (t && colorOf(t) === enemy && t.toLowerCase() !== 'k' && VALUES[t.toLowerCase()] > Math.max(VALUES[promotion || type], 1) && (!threatens || VALUES[t.toLowerCase()] > VALUES[threatens])) threatens = t.toLowerCase();
  }
  const pieces = board.flat().filter(Boolean).length;
  return { san, uci, piece: NAMES[type], type, color, captured: captured && NAMES[captured], capturedValue: captured ? VALUES[captured] : 0,
    check, mate, castle: castle ? (f2 > f1 ? 'kingside' : 'queenside') : null, promotion: promotion && NAMES[promotion], enPassant,
    develops, centre, threatens: threatens && NAMES[threatens], pieceCount: pieces, fromFile: f1, toFile: f2, fromRank: r1, toRank: r2 };
}

export function sanOf(fen, best) { return moveFacts(fen, best)?.san || null; }

// ---- legal move generation / move application (used by blunder.js to attribute moves from consecutive FENs) ----
const PROMOS = ['q', 'r', 'b', 'n'];

function boardToPlacement(board) {
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let s = '', empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (!p) empty++;
      else { if (empty) { s += empty; empty = 0; } s += p; }
    }
    rows.push(s + (empty || ''));
  }
  return rows.join('/');
}

/** All legal moves for the side to move as UCI strings (promotions expanded to q/r/b/n). [] for an invalid FEN. */
export function legalMoves(fen) {
  const pos = parseFen(fen);
  if (!pos) return [];
  const { board, turn: color, castling, ep } = pos;
  const enemy = color === 'w' ? 'b' : 'w';
  const out = [];
  const push = (f, r, x, y, promo) => out.push(sq(f, r) + sq(x, y) + (promo || ''));
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = board[r][f];
    if (!p || colorOf(p) !== color) continue;
    const t = p.toLowerCase();
    const targets = []; // [x, y, epCapture]
    if (t === 'p') {
      const dr = color === 'w' ? 1 : -1;
      for (const [x, y] of attacks(board, f, r, p)) {
        if (board[y][x] && colorOf(board[y][x]) === enemy) targets.push([x, y, false]);
        else if (!board[y][x] && sq(x, y) === ep && y === (color === 'w' ? 5 : 2)) targets.push([x, y, true]);
      }
      if (board[r + dr] && board[r + dr][f] === null) {
        targets.push([f, r + dr, false]);
        if (r === (color === 'w' ? 1 : 6) && board[r + 2 * dr][f] === null) targets.push([f, r + 2 * dr, false]);
      }
    } else {
      for (const [x, y] of attacks(board, f, r, p)) if (!board[y][x] || colorOf(board[y][x]) !== color) targets.push([x, y, false]);
    }
    for (const [x, y, epc] of targets) {
      const b = board.map((row) => row.slice());
      b[y][x] = p; b[r][f] = null;
      if (epc) b[r][x] = null;
      if (inCheck(b, color)) continue;
      if (t === 'p' && (y === 7 || y === 0)) for (const pr of PROMOS) push(f, r, x, y, pr);
      else push(f, r, x, y);
    }
    if (t === 'k' && f === 4 && r === (color === 'w' ? 0 : 7) && !inCheck(board, color)) {
      for (const [right, rookF, dir] of [[color === 'w' ? 'K' : 'k', 7, 1], [color === 'w' ? 'Q' : 'q', 0, -1]]) {
        if (!castling.includes(right) || board[r][rookF] !== (color === 'w' ? 'R' : 'r')) continue;
        const between = dir === 1 ? [5, 6] : [1, 2, 3];
        if (between.some((x) => board[r][x])) continue;
        const safe = [f + dir, f + 2 * dir].every((x) => {
          const b = board.map((row) => row.slice());
          b[r][x] = p; b[r][f] = null;
          return !inCheck(b, color);
        });
        if (safe) push(f, r, f + 2 * dir, r);
      }
    }
  }
  return out;
}

/** FEN after playing a legal UCI move (clocks reset to "0 1"), or null if the move is not legal. */
export function applyMove(fen, uci) {
  const m0 = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(typeof uci === 'string' ? uci : '');
  if (!m0 || !parseFen(fen)) return null;
  return applyUnchecked(fen, uci, true);
}

/** Like applyMove but `check=false` skips the legality check (caller guarantees the move came from legalMoves). */
function applyUnchecked(fen, uci, check = false) {
  const pos = parseFen(fen);
  const m = /^([a-h])([1-8])([a-h])([1-8])([qrbn])?$/i.exec(typeof uci === 'string' ? uci : '');
  if (!pos || !m) return null;
  const f1 = m[1].toLowerCase().charCodeAt(0) - 97, r1 = +m[2] - 1, f2 = m[3].toLowerCase().charCodeAt(0) - 97, r2 = +m[4] - 1;
  const piece = pos.board[r1][f1];
  if (!piece || colorOf(piece) !== pos.turn) return null;
  const t = piece.toLowerCase();
  const promoting = t === 'p' && (r2 === 7 || r2 === 0);
  const promo = promoting ? (m[5] || 'q').toLowerCase() : null;
  if (!promoting && m[5]) return null;
  const want = sq(f1, r1) + sq(f2, r2) + (promo || '');
  if (check && !legalMoves(fen).includes(want)) return null;
  const board = pos.board.map((row) => row.slice());
  const target = board[r2][f2];
  if (t === 'p' && !target && f1 !== f2) board[r1][f2] = null; // en passant
  board[r2][f2] = promo ? (pos.turn === 'w' ? promo.toUpperCase() : promo) : piece;
  board[r1][f1] = null;
  if (t === 'k' && Math.abs(f2 - f1) === 2) { const rf = f2 > f1 ? 7 : 0; board[r2][f2 > f1 ? 5 : 3] = board[r2][rf]; board[r2][rf] = null; }
  let rights = pos.castling === '-' ? '' : pos.castling;
  const drop = (c) => { rights = rights.replace(c, ''); };
  if (piece === 'K') { drop('K'); drop('Q'); }
  if (piece === 'k') { drop('k'); drop('q'); }
  for (const [s, c] of [['a1', 'Q'], ['h1', 'K'], ['a8', 'q'], ['h8', 'k']]) if (want.startsWith(s) || want.slice(2, 4) === s) drop(c);
  const epSq = t === 'p' && Math.abs(r2 - r1) === 2 ? sq(f1, (r1 + r2) / 2) : '-';
  return `${boardToPlacement(board)} ${pos.turn === 'w' ? 'b' : 'w'} ${rights || '-'} ${epSq} 0 1`;
}

/** Position identity ignoring clocks/castling/ep: "placement turn". Returns null for an invalid FEN. */
export function positionKey(fen) {
  const pos = parseFen(fen);
  return pos ? `${boardToPlacement(pos.board)} ${pos.turn}` : null;
}

/**
 * Find the sequence of 1..maxPlies legal UCI moves leading from prevFen to curFen (compared by positionKey).
 * Returns [uci,...] or null when the positions are not connected (takeback, new game, jump...).
 */
export function findMovePath(prevFen, curFen, maxPlies = 2) {
  const target = positionKey(curFen);
  if (!target || !positionKey(prevFen)) return null;
  const grid = (k) => k.split(' ')[0].replace(/\d/g, (d) => '.'.repeat(+d)).replace(/\//g, '');
  const tg = grid(target);
  const diff = (k) => { const g = grid(k); let n = 0; for (let i = 0; i < 64; i++) if (g[i] !== tg[i]) n++; return n; };
  const walk = (fen, depth) => {
    const nexts = [];
    for (const u of legalMoves(fen)) {
      const next = applyUnchecked(fen, u);
      if (!next) continue;
      const k = positionKey(next);
      if (k === target) return [u];
      if (depth > 1 && diff(k) <= 4) nexts.push([u, next]); // a single move changes at most 4 squares: prune the rest
    }
    for (const [u, next] of nexts) { const rest = walk(next, depth - 1); if (rest) return [u, ...rest]; }
    return null;
  };
  return walk(prevFen, maxPlies);
}
