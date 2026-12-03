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

/**
 * Normalise a move list (SAN tokens, possibly with "1.", "1...", "1…" numbers, results,
 * annotations). Stray move-number / ellipsis tokens are dropped.
 */
export function cleanMoves(moves) {
  return moves
    .flatMap((m) => String(m).trim().split(/\s+/))
    .map((m) => m.replace(/^\d*(\.|…)+/, '').replace(/[!?]+$/, ''))
    .filter((m) => m && !/^(1-0|0-1|1\/2-1\/2|½-½|\*|\d+)$/.test(m));
}

/**
 * Side to move from ply count (white moves on even counts). Clocks are intentionally not
 * used: the move list is more reliable. Known limitation.
 */
export function sideToMove(moves) {
  return cleanMoves(moves).length % 2 === 0 ? 'w' : 'b';
}

/** True when it is the board-bottom player's turn (the user, assuming they play from the bottom). */
export function isUserTurn(boardClassName, moves) {
  return orientation(boardClassName) === sideToMove(moves);
}

function placementToGrid(placement) {
  // grid[rankIdx 0..7 = rank 1..8][fileIdx 0..7]
  return placement.split('/').reverse().map((row) => {
    const out = [];
    for (const c of row) {
      if (/\d/.test(c)) for (let i = 0; i < Number(c); i++) out.push(null);
      else out.push(c);
    }
    return out;
  });
}

function gridToPlacement(g) {
  return g.slice().reverse().map((row) => {
    let out = '', e = 0;
    for (const c of row) { if (c) { if (e) out += e; e = 0; out += c; } else e++; }
    return out + (e || '');
  }).join('/');
}

const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const isWhite = (c) => c === c.toUpperCase();

function reaches(g, type, fr, ff, tr, tf) {
  const dr = tr - fr, df = tf - ff;
  if (!dr && !df) return false;
  if (type === 'N') return Math.abs(dr * df) === 2;
  if (type === 'K') return Math.abs(dr) <= 1 && Math.abs(df) <= 1;
  const diag = Math.abs(dr) === Math.abs(df), straight = !dr || !df;
  if (type === 'B' && !diag) return false;
  if (type === 'R' && !straight) return false;
  if (type === 'Q' && !diag && !straight) return false;
  const sr = Math.sign(dr), sf = Math.sign(df);
  for (let r = fr + sr, f = ff + sf; r !== tr || f !== tf; r += sr, f += sf) if (g[r][f]) return false;
  return true;
}

function inCheck(g, white) {
  let kr = -1, kf = -1;
  g.forEach((row, r) => row.forEach((c, f) => { if (c === (white ? 'K' : 'k')) { kr = r; kf = f; } }));
  if (kr < 0) return false;
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const c = g[r][f];
    if (!c || isWhite(c) === white) continue;
    const t = c.toUpperCase();
    if (t === 'P') {
      if (Math.abs(f - kf) === 1 && kr - r === (white ? -1 : 1)) return true;
    } else if (reaches(g, t, r, f, kr, kf)) return true;
  }
  return false;
}

/**
 * Replay a SAN move list from the standard starting position. Returns
 * { placement, castling, ep, halfmove, fullmove } or null if a move can't be resolved
 * (e.g. the game started from a custom position).
 */
export function replay(moves) {
  const san = cleanMoves(moves);
  const g = placementToGrid(START_PLACEMENT);
  const rights = new Set(['K', 'Q', 'k', 'q']);
  let ep = '-', half = 0;
  for (let i = 0; i < san.length; i++) {
    const white = i % 2 === 0;
    const raw = san[i].replace(/[+#]+$/, '');
    const home = white ? 0 : 7;
    let from = null, to = null, promo = null, piece, capture = false;
    if (/^(O-O-O|0-0-0)$/.test(raw) || /^(O-O|0-0)$/.test(raw)) {
      const long = raw.length > 3;
      if (g[home][4] !== (white ? 'K' : 'k')) return null;
      const rf = long ? 0 : 7, kt = long ? 2 : 6, rt = long ? 3 : 5;
      g[home][kt] = g[home][4]; g[home][4] = null;
      g[home][rt] = g[home][rf]; g[home][rf] = null;
      rights.delete(white ? 'K' : 'k'); rights.delete(white ? 'Q' : 'q');
      ep = '-'; half++;
      continue;
    }
    const m = raw.match(/^([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=?([QRBN]))?(?:e\.p\.)?$/);
    if (!m) return null;
    piece = m[1] || 'P';
    capture = !!m[4];
    to = [Number(m[5][1]) - 1, m[5].charCodeAt(0) - 97];
    promo = m[6] || null;
    const cands = [];
    const want = white ? piece : piece.toLowerCase();
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      if (g[r][f] !== want) continue;
      if (m[2] && f !== m[2].charCodeAt(0) - 97) continue;
      if (m[3] && r !== Number(m[3]) - 1) continue;
      let ok;
      if (piece === 'P') {
        const dir = white ? 1 : -1, tr = to[0], tf = to[1];
        if (f === tf) {
          ok = !g[tr][tf] && (tr - r === dir || (tr - r === 2 * dir && r === (white ? 1 : 6) && !g[r + dir][f]));
        } else {
          ok = capture && Math.abs(f - tf) === 1 && tr - r === dir;
        }
      } else ok = reaches(g, piece, r, f, to[0], to[1]);
      if (!ok) continue;
      // reject moves leaving own king in check (handles pins)
      const save = g[to[0]][to[1]];
      g[to[0]][to[1]] = g[r][f]; g[r][f] = null;
      const bad = inCheck(g, white);
      g[r][f] = g[to[0]][to[1]]; g[to[0]][to[1]] = save;
      if (!bad) cands.push([r, f]);
    }
    if (cands.length !== 1) return null;
    from = cands[0];
    const target = g[to[0]][to[1]];
    const isEp = piece === 'P' && from[1] !== to[1] && !target;
    if (isEp) g[from[0]][to[1]] = null;
    g[to[0]][to[1]] = promo ? (white ? promo : promo.toLowerCase()) : g[from[0]][from[1]];
    g[from[0]][from[1]] = null;
    // castling-right bookkeeping: any move from/to a king or rook home square
    const touch = (r, f) => {
      if (r === 0 && f === 4) { rights.delete('K'); rights.delete('Q'); }
      if (r === 7 && f === 4) { rights.delete('k'); rights.delete('q'); }
      if (r === 0 && f === 7) rights.delete('K');
      if (r === 0 && f === 0) rights.delete('Q');
      if (r === 7 && f === 7) rights.delete('k');
      if (r === 7 && f === 0) rights.delete('q');
    };
    touch(from[0], from[1]); touch(to[0], to[1]);
    half = piece === 'P' || capture || target || isEp ? 0 : half + 1;
    ep = '-';
    if (piece === 'P' && Math.abs(to[0] - from[0]) === 2) {
      const enemy = white ? 'p' : 'P';
      if ([to[1] - 1, to[1] + 1].some((x) => x >= 0 && x < 8 && g[to[0]][x] === enemy)) {
        ep = `${m[5][0]}${(to[0] + from[0]) / 2 + 1}`;
      }
    }
  }
  return {
    placement: gridToPlacement(g),
    castling: ['K', 'Q', 'k', 'q'].filter((c) => rights.has(c)).join('') || '-',
    ep, halfmove: half, fullmove: Math.floor(san.length / 2) + 1,
  };
}

// Replay result usable only if it agrees with the placement actually on the board.
function replayFor(placement, moves) {
  const r = replay(moves);
  return r && r.placement === placement ? r : null;
}

/**
 * Castling rights. Exact when the move list replays from the standard start to the given
 * placement. Otherwise a heuristic: king/castle moves and rook moves (disambiguated, or
 * landing on the home rank, which identifies the side relative to the king) clear rights.
 * Known gap (heuristic path): a captured corner rook later replaced by another rook.
 */
export function castlingRights(placement, moves = []) {
  const exact = replayFor(placement, moves);
  const g = placementToGrid(placement);
  const lost = { K: false, Q: false, k: false, q: false };
  if (exact) {
    for (const c of 'KQkq') lost[c] = !exact.castling.includes(c);
  } else {
    cleanMoves(moves).forEach((raw, i) => {
      const m = raw.replace(/[+#]+$/, '');
      const white = i % 2 === 0;
      const kS = white ? 'K' : 'k', qS = white ? 'Q' : 'q';
      if (/^(O-O|0-0)/.test(m) || m[0] === 'K') { lost[kS] = lost[qS] = true; }
      else if (m[0] === 'R') {
        const d = m.slice(1).match(/^([a-h])?([1-8])?x?([a-h])([1-8])/);
        if (!d) return;
        const homeRank = white ? '1' : '8';
        if (d[1] === 'a' && (!d[2] || d[2] === homeRank)) lost[qS] = true;
        else if (d[1] === 'h' && (!d[2] || d[2] === homeRank)) lost[kS] = true;
        else if (!d[1] && !d[2] && d[4] === homeRank) {
          // a rook sliding along the home rank cannot cross the king
          const kf = g[white ? 0 : 7].indexOf(white ? 'K' : 'k');
          const df = d[3].charCodeAt(0) - 97;
          if (df < (kf < 0 ? 4 : kf)) lost[qS] = true; else lost[kS] = true;
        }
      }
    });
  }
  let out = '';
  if (!lost.K && g[0][4] === 'K' && g[0][7] === 'R') out += 'K';
  if (!lost.Q && g[0][4] === 'K' && g[0][0] === 'R') out += 'Q';
  if (!lost.k && g[7][4] === 'k' && g[7][7] === 'r') out += 'k';
  if (!lost.q && g[7][4] === 'k' && g[7][0] === 'r') out += 'q';
  return out || '-';
}

/**
 * En passant target (FEN-strict: only when an enemy pawn can capture). Exact via replay;
 * otherwise heuristic on the last move, rejecting pawns whose file already visited the
 * 3rd/6th rank (single-step pushes).
 */
export function enPassantTarget(placement, moves = []) {
  const exact = replayFor(placement, moves);
  if (exact) return exact.ep;
  const san = cleanMoves(moves).map((m) => m.replace(/[+#]+$/, ''));
  if (!san.length) return '-';
  const last = san[san.length - 1];
  const m = last.match(/^([a-h])([45])$/);
  if (!m) return '-';
  const lastIdx = san.length - 1;
  const whiteMoved = lastIdx % 2 === 0;
  if ((whiteMoved && m[2] !== '4') || (!whiteMoved && m[2] !== '5')) return '-';
  const mid = `${m[1]}${whiteMoved ? 3 : 6}`;
  if (san.some((s, i) => i % 2 === lastIdx % 2 && i < lastIdx && s === mid)) return '-';
  const g = placementToGrid(placement);
  const f = m[1].charCodeAt(0) - 97;
  const pawn = whiteMoved ? 'P' : 'p', enemy = whiteMoved ? 'p' : 'P';
  const toR = whiteMoved ? 3 : 4, midR = whiteMoved ? 2 : 5, fromR = whiteMoved ? 1 : 6;
  if (g[toR][f] !== pawn || g[midR][f] || g[fromR][f]) return '-';
  const adjacent = [f - 1, f + 1].some((x) => x >= 0 && x < 8 && g[toR][x] === enemy);
  return adjacent ? mid : '-';
}

/**
 * Full FEN from piece class lists and the SAN move list. Placement is absolute, so board
 * orientation does not affect the result. Halfmove clock is exact when the move list
 * replays, else 0.
 */
export function toFen(classLists, moves = []) {
  const placement = piecesToPlacement(classLists);
  const san = cleanMoves(moves);
  const exact = replayFor(placement, san);
  return [
    placement,
    sideToMove(san),
    castlingRights(placement, san),
    enPassantTarget(placement, san),
    exact ? exact.halfmove : 0,
    Math.floor(san.length / 2) + 1,
  ].join(' ');
}
