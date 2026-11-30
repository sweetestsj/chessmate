// Convert chess.com piece class lists (e.g. "piece wp square-52") to a FEN piece-placement string.
const TYPE = { p: 'p', n: 'n', b: 'b', r: 'r', q: 'q', k: 'k' };

export function piecesToPlacement(classLists) {
  const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
  for (const cls of classLists) {
    const parts = cls.split(/\s+/);
    const pc = parts.find((p) => /^[wb][pnbrqk]$/.test(p));
    const sq = parts.find((p) => /^square-[1-8][1-8]$/.test(p));
    if (!pc || !sq) continue;
    const file = Number(sq[7]) - 1;
    const rank = Number(sq[8]) - 1;
    const ch = TYPE[pc[1]];
    grid[rank][file] = pc[0] === 'w' ? ch.toUpperCase() : ch;
  }
  return grid
    .map((_, i) => grid[7 - i])
    .map((row) => {
      let out = '', empty = 0;
      for (const c of row) {
        if (c) { if (empty) out += empty; empty = 0; out += c; } else empty++;
      }
      return out + (empty || '');
    })
    .join('/');
}

// ---- M1: orientation, side to move, castling, en passant, full FEN ----

/** Board element class string -> which colour sits at the bottom. */
export function orientation(boardClassName = '') {
  return /(^|\s)flipped(\s|$)/.test(boardClassName) ? 'b' : 'w';
}

/** Normalise a move list (SAN tokens, possibly with "1." numbers, results, annotations). */
export function cleanMoves(moves) {
  return moves
    .flatMap((m) => String(m).trim().split(/\s+/))
    .map((m) => m.replace(/^\d+\.(\.\.)?/, '').replace(/[!?]+$/, ''))
    .filter((m) => m && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(m));
}

/** Side to move from ply count: white moves on even ply counts. */
export function sideToMove(moves) {
  return cleanMoves(moves).length % 2 === 0 ? 'w' : 'b';
}

/** True when it is the board-bottom player's turn (the user, assuming they play from the bottom). */
export function isUserTurn(boardClassName, moves) {
  return orientation(boardClassName) === sideToMove(moves);
}

function placementToGrid(placement) {
  // grid[rankIdx 0..7 = rank 1..8][fileIdx 0..7]
  const rows = placement.split('/').reverse();
  return rows.map((row) => {
    const out = [];
    for (const c of row) {
      if (/\d/.test(c)) for (let i = 0; i < Number(c); i++) out.push(null);
      else out.push(c);
    }
    return out;
  });
}

/**
 * Best-effort castling rights. A right requires king and rook on their home squares and
 * no evidence in the move list of king moves / castling / rook moves from that side.
 */
export function castlingRights(placement, moves = []) {
  const g = placementToGrid(placement);
  const san = cleanMoves(moves);
  const lost = { K: false, Q: false, k: false, q: false };
  san.forEach((m, i) => {
    const white = i % 2 === 0;
    const kS = white ? 'K' : 'k', qS = white ? 'Q' : 'q';
    if (/^(O-O-O|0-0-0)/.test(m)) { lost[kS] = lost[qS] = true; }
    else if (/^(O-O|0-0)/.test(m)) { lost[kS] = lost[qS] = true; }
    else if (m[0] === 'K') { lost[kS] = lost[qS] = true; }
    else if (m[0] === 'R') {
      // Rook move: file disambiguator tells us the origin; otherwise it is ambiguous.
      const d = m.slice(1).match(/^([a-h])?([1-8])?[x-]?[a-h][1-8]/);
      const homeRank = white ? '1' : '8';
      const fromFile = d && d[1];
      const fromRank = d && d[2];
      if (fromFile === 'a' && (!fromRank || fromRank === homeRank)) lost[qS] = true;
      else if (fromFile === 'h' && (!fromRank || fromRank === homeRank)) lost[kS] = true;
      else if (!fromFile) {
        // ambiguous: a rook leaving a corner is detected via placement; also a rook on the
        // home rank moving along it vacates the corner only if it was there. Handled below.
      }
    }
  });
  let out = '';
  const ok = (rank, file, piece) => g[rank][file] === piece;
  if (!lost.K && ok(0, 4, 'K') && ok(0, 7, 'R')) out += 'K';
  if (!lost.Q && ok(0, 4, 'K') && ok(0, 0, 'R')) out += 'Q';
  if (!lost.k && ok(7, 4, 'k') && ok(7, 7, 'r')) out += 'k';
  if (!lost.q && ok(7, 4, 'k') && ok(7, 0, 'r')) out += 'q';
  return out || '-';
}

/**
 * Best-effort en passant target: only when the last move looks like a pawn double push
 * and an enemy pawn is adjacent to capture it.
 */
export function enPassantTarget(placement, moves = []) {
  const san = cleanMoves(moves);
  if (!san.length) return '-';
  const last = san[san.length - 1];
  const m = last.match(/^([a-h])([45])[+#]?$/);
  if (!m) return '-';
  const whiteMoved = (san.length - 1) % 2 === 0;
  if ((whiteMoved && m[2] !== '4') || (!whiteMoved && m[2] !== '5')) return '-';
  const g = placementToGrid(placement);
  const f = m[1].charCodeAt(0) - 97;
  const pawn = whiteMoved ? 'P' : 'p', enemy = whiteMoved ? 'p' : 'P';
  const toR = whiteMoved ? 3 : 4, midR = whiteMoved ? 2 : 5, fromR = whiteMoved ? 1 : 6;
  if (g[toR][f] !== pawn || g[midR][f] || g[fromR][f]) return '-';
  const adjacent = [f - 1, f + 1].some((x) => x >= 0 && x < 8 && g[toR][x] === enemy);
  return adjacent ? `${m[1]}${midR + 1}` : '-';
}

/**
 * Full FEN from piece class lists, board class name (orientation is only used for
 * isUserTurn; placement is absolute), and SAN move list.
 */
export function toFen(classLists, moves = []) {
  const placement = piecesToPlacement(classLists);
  const san = cleanMoves(moves);
  const half = 0; // halfmove clock not tracked (best-effort)
  return [
    placement,
    sideToMove(san),
    castlingRights(placement, san),
    enPassantTarget(placement, san),
    half,
    Math.floor(san.length / 2) + 1,
  ].join(' ');
}
