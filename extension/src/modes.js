// Suggestion modes (Vibes). Pure logic (no DOM, no engine): given a MultiPV analysis result, pick which move to show.
// Add a mode by adding an entry to MODES: { id, label, title, multipv, select(res, fen) -> selection }.
//
// selection = { mode, effectiveMode, move:{from,to,promotion}, line, evalCp, mate, pv, fallback, fallbackReason, note, idea, tags, lossCp, suppressMate }
//  - effectiveMode is the style of the move actually shown ('orthodox' when a mode fell back to the best move);
//    the rationale prompt/fallback is keyed on it.
import { parseFen, moveFacts, legalMoves } from './san.js';
import { normalizeLang, t } from './i18n.js';

export const MODE_KEY = 'chessmate.mode';
export const DEFAULT_MODE = 'orthodox';

/** Gimmicky tuning (centipawns, side-to-move view). */
export const GIMMICKY = Object.freeze({
  maxLossCp: 50,     // an alternative may be at most this much worse than Stockfish's best line
  decisiveCp: 300,   // never trade across +-this boundary (winning -> merely better, or equal -> losing)
  minAdvantage: 1,   // an alternative must out-score the best move on the vibe scale by at least this
  minScore: 1,       // ...and reach at least this score, so it genuinely fits the vibe
});

/** Aggressive tuning (attacking/forcing within soundness guardrails). */
export const AGGRESSIVE = Object.freeze({
  maxLossCp: 50,
  decisiveCp: 300,
  minAdvantage: 1,
  minScore: 2,
});

/** Defensive tuning (king safety, saving/defending pieces, prophylaxis). */
export const DEFENSIVE = Object.freeze({
  maxLossCp: 50,
  decisiveCp: 300,
  minAdvantage: 1,
  minScore: 2,
});

/** Chaotic tuning (maximum tactical chaos & concurrent threats within a 65cp soundness guardrail). */
export const CHAOTIC = Object.freeze({
  maxLossCp: 65,
  decisiveCp: 300,
  minAdvantage: 1,
  minScore: 2,
});

/** Dominate tuning (maximize material advantage & promote pawns to Queens). */
export const DOMINATE = Object.freeze({
  maxLossCp: 50,
  decisiveCp: 300,
  minAdvantage: 1,
  minScore: 2,
  dominateWinFloorCp: 350,
  dominateCandFloorCp: 300,
});

const FILES = 'abcdefgh';
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const DIRS = {
  n: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
};
DIRS.q = DIRS.k = [...DIRS.b, ...DIRS.r];

const sqToXY = (s) => [FILES.indexOf(s[0]), +s[1] - 1];
const uciOf = (m) => (!m ? '' : typeof m === 'string' ? m : `${m.from || ''}${m.to || ''}${m.promotion || ''}`);
const toMove = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || null });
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

function findKing(board, color) {
  const want = color === 'w' ? 'K' : 'k';
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if (board[r][f] === want) return [f, r];
  return null;
}

function squareAttackers(board, tx, ty, byColor) {
  const out = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = board[r][f];
    if (!p || colorOf(p) !== byColor) continue;
    if (attacks(board, f, r, p).some(([x, y]) => x === tx && y === ty)) out.push({ f, r, type: p.toLowerCase(), piece: p });
  }
  return out;
}

function isAttacked(board, tx, ty, byColor) {
  const pawnCh = byColor === 'w' ? 'P' : 'p';
  const pr = byColor === 'w' ? ty - 1 : ty + 1;
  if (pr >= 0 && pr < 8) {
    if (tx > 0 && board[pr][tx - 1] === pawnCh) return true;
    if (tx < 7 && board[pr][tx + 1] === pawnCh) return true;
  }
  const knightCh = byColor === 'w' ? 'N' : 'n';
  for (const [df, dr] of DIRS.n) {
    const x = tx + df, y = ty + dr;
    if (x >= 0 && x < 8 && y >= 0 && y < 8 && board[y][x] === knightCh) return true;
  }
  const kingCh = byColor === 'w' ? 'K' : 'k';
  for (const [df, dr] of DIRS.k) {
    const x = tx + df, y = ty + dr;
    if (x >= 0 && x < 8 && y >= 0 && y < 8 && board[y][x] === kingCh) return true;
  }
  const bCh = byColor === 'w' ? 'B' : 'b';
  const rCh = byColor === 'w' ? 'R' : 'r';
  const qCh = byColor === 'w' ? 'Q' : 'q';
  for (const [df, dr] of DIRS.b) {
    let x = tx + df, y = ty + dr;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = board[y][x];
      if (p) { if (p === bCh || p === qCh) return true; break; }
      x += df; y += dr;
    }
  }
  for (const [df, dr] of DIRS.r) {
    let x = tx + df, y = ty + dr;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = board[y][x];
      if (p) { if (p === rCh || p === qCh) return true; break; }
      x += df; y += dr;
    }
  }
  return false;
}

function inCheck(board, color) {
  const k = findKing(board, color);
  return k ? isAttacked(board, k[0], k[1], color === 'w' ? 'b' : 'w') : false;
}

function makeMoveBoard(board, color, uci) {
  const f1 = FILES.indexOf(uci[0]), r1 = +uci[1] - 1;
  const f2 = FILES.indexOf(uci[2]), r2 = +uci[3] - 1;
  const p = board[r1]?.[f1];
  if (!p) return null;
  const t = p.toLowerCase();
  const b = board.map((row) => row.slice());
  if (t === 'p' && f1 !== f2 && !b[r2][f2]) b[r1][f2] = null;
  const promo = uci[4] ? uci[4].toLowerCase() : null;
  b[r2][f2] = promo ? (color === 'w' ? promo.toUpperCase() : promo) : p;
  b[r1][f1] = null;
  if (t === 'k' && Math.abs(f2 - f1) === 2) {
    const rf = f2 > f1 ? 7 : 0;
    b[r2][f2 > f1 ? 5 : 3] = b[r2][rf];
    b[r2][rf] = null;
  }
  return b;
}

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

function applyKnownMoveFen(pos, uci) {
  const f1 = FILES.indexOf(uci[0]), r1 = +uci[1] - 1;
  const f2 = FILES.indexOf(uci[2]), r2 = +uci[3] - 1;
  const piece = pos.board[r1]?.[f1];
  if (!piece || colorOf(piece) !== pos.turn) return null;
  const b = makeMoveBoard(pos.board, pos.turn, uci);
  if (!b) return null;
  const t = piece.toLowerCase();
  let rights = pos.castling === '-' ? '' : pos.castling;
  if (rights) {
    const drop = (c) => { rights = rights.replace(c, ''); };
    if (piece === 'K') { drop('K'); drop('Q'); }
    else if (piece === 'k') { drop('k'); drop('q'); }
    const fromSq = uci.slice(0, 2), toSq = uci.slice(2, 4);
    for (const [s, c] of [['a1', 'Q'], ['h1', 'K'], ['a8', 'q'], ['h8', 'k']]) {
      if (fromSq === s || toSq === s) drop(c);
    }
  }
  const epSq = t === 'p' && Math.abs(r2 - r1) === 2 ? `${FILES[f1]}${(r1 + r2) / 2 + 1}` : '-';
  return {
    board: b,
    turn: pos.turn === 'w' ? 'b' : 'w',
    castling: rights || '-',
    ep: epSq,
    fen: `${boardToPlacement(b)} ${pos.turn === 'w' ? 'b' : 'w'} ${rights || '-'} ${epSq} 0 1`,
  };
}

function countLegalRecaptures(board, tx, ty, side) {
  let count = 0;
  for (const a of squareAttackers(board, tx, ty, side)) {
    const cand = board.map((row) => row.slice());
    cand[ty][tx] = cand[a.r][a.f];
    cand[a.r][a.f] = null;
    if (!inCheck(cand, side)) count++;
  }
  return count;
}

function oppHasLegalCheck(afterBoard, oppColor, afterLegal) {
  const myColor = oppColor === 'w' ? 'b' : 'w';
  for (const ou of afterLegal) {
    const b = makeMoveBoard(afterBoard, oppColor, ou);
    if (b && inCheck(b, myColor)) return true;
  }
  return false;
}

function makeAfterBoard(board, f) {
  const b = board.map((row) => row.slice());
  const promoName = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] : null;
  const piece = b[f.fromRank][f.fromFile];
  b[f.toRank][f.toFile] = promoName ? (f.color === 'w' ? promoName.toUpperCase() : promoName) : piece;
  b[f.fromRank][f.fromFile] = null;
  if (f.enPassant) b[f.fromRank][f.toFile] = null;
  if (f.castle) {
    const rf = f.toFile > f.fromFile ? 7 : 0;
    b[f.toRank][f.toFile > f.fromFile ? 5 : 3] = b[f.toRank][rf];
    b[f.toRank][rf] = null;
  }
  return b;
}

function finishWeightedScore(score, tagPts) {
  const tags = [...tagPts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  return { score, tags, idea: tags[0] || null };
}

/**
 * Deterministic "unorthodoxy" score of a move (higher = stranger). Returns { score, tags, idea } or null for an
 * illegal/unparseable move. `tags` are ordered by importance; tags[0] is the main idea
 * (flank-pawn, pawn-lever, knight-rim, fianchetto, rook-lift, queen-manoeuvre, king-walk, retreat, edge).
 */
export function gimmickScore(fen, move) {
  const uci = uciOf(move);
  const pos = parseFen(fen);
  const f = moveFacts(fen, uci);
  if (!pos || !f) return null;
  const [x1, y1] = sqToXY(uci.slice(0, 2)), [x2, y2] = sqToXY(uci.slice(2, 4));
  const white = f.color === 'w';
  const rel = (y) => (white ? y : 7 - y);
  const r1 = rel(y1), r2 = rel(y2);
  const fullmove = parseInt(String(fen).trim().split(/\s+/)[5], 10) || 1;
  const enemyPawn = white ? 'p' : 'P';
  const tags = [];
  let score = 0;
  const add = (pts, tag) => { score += pts; if (tag && pts > 0 && !tags.includes(tag)) tags.push(tag); };

  if (f.type === 'p') {
    if (x2 === 0 || x2 === 7) add(3, 'flank-pawn');
    else if (x2 === 1 || x2 === 6) add(2, 'flank-pawn');
    else if (x2 === 3 || x2 === 4) add(-3);
    else add(1, 'flank-pawn'); // c/f-file pawns: slightly off the d/e main roads
    // quiet lever: a non-capturing pawn move that attacks an enemy pawn
    if (!f.captured) {
      const dy = white ? 1 : -1;
      for (const dx of [-1, 1]) {
        const ax = x2 + dx, ay = y2 + dy;
        if (ax >= 0 && ax < 8 && ay >= 0 && ay < 8 && pos.board[ay][ax] === enemyPawn) { add(3, 'pawn-lever'); break; }
      }
    }
  } else if (f.type === 'n') {
    if (x2 === 0 || x2 === 7) add(4, 'knight-rim');
    else if (r1 === 0) { if (x2 === 2 || x2 === 5) add(-3); else add(1, 'knight-hop'); }
    else if (x2 === 3 || x2 === 4) add(-1);
    else add(2, 'knight-hop');
  } else if (f.type === 'b') {
    if (r2 === 1 && (x2 === 1 || x2 === 6) && r1 !== 1) add(4, 'fianchetto');
    else if (r2 < r1) add(2, 'retreat');
    else if (r1 === 0) add(0);
    else add(1);
  } else if (f.type === 'r') {
    if (x1 === x2 && r2 > r1 && r2 >= 2) add(4, 'rook-lift');
    else if (x1 !== x2 && r1 >= 2) add(3, 'rook-lift');
    else if (r2 < r1) add(1, 'retreat');
    else add(1);
  } else if (f.type === 'q') {
    if (!f.captured) add(3, 'queen-manoeuvre');
    if (fullmove <= 10) add(1, 'queen-manoeuvre');
    if (r2 < r1) add(1, 'retreat');
  } else if (f.type === 'k') {
    if (!f.castle) add(4, 'king-walk');
  }
  if (f.type !== 'p' && f.type !== 'b' && f.type !== 'r' && r2 < r1 && !f.captured) add(2, 'retreat');
  if (f.type !== 'p' && f.type !== 'n' && (x2 === 0 || x2 === 7)) add(1, 'edge');
  if (f.captured) add(-3);
  if (f.check) add(-1);
  if (f.promotion) add(-3);
  if (f.castle) add(-3);
  return { score, tags, idea: tags[0] || null };
}

/**
 * Deterministic aggressiveness score: checks, captures, direct threats, enemy king-zone pressure,
 * and forward pawn storms / piece advances. Returns { score, tags, idea } or null.
 */
export function aggressiveScore(fen, move) {
  const uci = uciOf(move);
  const pos = parseFen(fen);
  const f = moveFacts(fen, uci);
  if (!pos || !f) return null;
  const board = pos.board, after = makeAfterBoard(board, f);
  const color = f.color, enemy = color === 'w' ? 'b' : 'w', white = color === 'w';
  const rel = (y) => (white ? y : 7 - y);
  const x1 = f.fromFile, y1 = f.fromRank, x2 = f.toFile, y2 = f.toRank, r1 = rel(y1), r2 = rel(y2);
  const ek = findKing(after, enemy);
  let score = 0;
  const tagPts = new Map();
  const add = (pts, tag) => { score += pts; if (tag && pts > 0) tagPts.set(tag, (tagPts.get(tag) || 0) + pts); };

  if (f.check) add(4, 'check');
  if (f.promotion) add(4, 'promotion');
  if (f.captured) add(f.capturedValue >= 3 ? 3 : 2, 'capture');
  if (f.threatens) add(3, 'threat');

  const movedAfter = after[y2][x2], movedBefore = board[y1][x1];
  const atksAfter = attacks(after, x2, y2, movedAfter);
  const atksBefore = attacks(board, x1, y1, movedBefore);
  let eqTargets = 0;
  for (const [ax, ay] of atksAfter) {
    const t = after[ay][ax];
    if (t && colorOf(t) === enemy && t.toLowerCase() !== 'k' && VALUES[t.toLowerCase()] >= 3) eqTargets++;
  }
  if (!f.threatens && eqTargets > 0) add(2, 'threat');

  let kzAfter = 0, kzBefore = 0;
  if (ek) {
    const inKz = ([ax, ay]) => Math.max(Math.abs(ax - ek[0]), Math.abs(ay - ek[1])) <= 1;
    kzAfter = atksAfter.filter(inKz).length;
    kzBefore = atksBefore.filter(inKz).length;
    if (f.type !== 'k' && kzAfter > kzBefore) add(2, 'king-attack');
  }

  if (f.type === 'p') {
    if (!f.captured) {
      const dy = white ? 1 : -1, enemyPawn = white ? 'p' : 'P';
      if ([-1, 1].some((dx) => x2 + dx >= 0 && x2 + dx < 8 && y2 + dy >= 0 && y2 + dy < 8 && board[y2 + dy][x2 + dx] === enemyPawn)) {
        add(2, 'pawn-break');
      }
    }
    if (r2 >= 4) add(2, 'pawn-storm');
    else if (r2 - r1 === 2 && r2 === 3 && ((x2 >= 2 && x2 <= 5) || (ek && Math.abs(x2 - ek[0]) <= 2))) add(1, 'forward-attack');
    if (ek && (ek[0] <= 2 || ek[0] >= 6) && Math.abs(x2 - ek[0]) <= 2 && r2 >= 3 && r2 > r1) add(2, 'pawn-storm');
    if ((x2 === 0 || x2 === 7) && r2 === 2 && !f.captured) add(-1);
  } else if (f.type === 'k') {
    if (f.castle && !f.check) add(-2);
    else if (!f.castle && !f.captured && !f.check) add(-3);
  } else {
    if (r2 >= 4 && r2 > r1) add(2, 'forward-attack');
    else if (r2 > r1 && r2 >= 3) add(1, 'forward-attack');
    if (r2 < r1 && !f.captured && !f.check && !f.threatens && kzAfter <= kzBefore) add(-2);
  }
  return finishWeightedScore(score, tagPts);
}

/**
 * Deterministic defensive / solid score: king safety, castling, rescuing/defending attacked pieces,
 * eliminating threats, prophylaxis, safe minor development, centre control, and sound simplification.
 */
export function defensiveScore(fen, move, opts = {}) {
  opts = opts && typeof opts === 'object' ? opts : {};
  const uci = uciOf(move);
  const pos = parseFen(fen);
  const f = moveFacts(fen, uci);
  if (!pos || !f) return null;
  const board = pos.board, after = makeAfterBoard(board, f);
  const color = f.color, enemy = color === 'w' ? 'b' : 'w', white = color === 'w';
  const rel = (y) => (white ? y : 7 - y);
  const x1 = f.fromFile, y1 = f.fromRank, x2 = f.toFile, y2 = f.toRank, r1 = rel(y1), r2 = rel(y2);
  const mk = findKing(after, color);
  const atksBefore = squareAttackers(board, x1, y1, enemy), defsBefore = squareAttackers(board, x1, y1, color);
  const atksAfter = squareAttackers(after, x2, y2, enemy), defsAfter = squareAttackers(after, x2, y2, color);
  const moverVal = VALUES[f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || f.type : f.type];
  const moverSafeAfter = !atksAfter.some((a) => a.type !== 'k' && VALUES[a.type] < moverVal) && (atksAfter.length === 0 || defsAfter.length > 0);
  const topEvalCp = Number.isFinite(opts.topEvalCp) ? opts.topEvalCp : (Number.isFinite(opts.evalCp) ? opts.evalCp : null);
  let score = 0;
  const tagPts = new Map();
  const add = (pts, tag) => { score += pts; if (tag && pts > 0) tagPts.set(tag, (tagPts.get(tag) || 0) + pts); };

  if (f.castle) add(6, 'castle-safety');
  if (!f.castle && f.type !== 'k' && f.type !== 'p' && atksBefore.length > 0 && moverSafeAfter) {
    if (atksBefore.some((a) => VALUES[a.type] < moverVal) || defsBefore.length === 0) add(6, 'save-piece');
  }
  if (inCheck(board, color)) {
    if (!f.captured && f.type !== 'k') add(4, 'defend-piece');
    else if (f.type === 'k' && !f.castle && atksAfter.length === 0) add(4, 'king-shelter');
  }

  let helped = false;
  for (let r = 0; r < 8 && !helped; r++) for (let c = 0; c < 8 && !helped; c++) {
    if (r === y1 && c === x1) continue;
    const p = board[r][c];
    if (!p || colorOf(p) !== color || p.toLowerCase() === 'k') continue;
    const pt = p.toLowerCase();
    const ea0 = squareAttackers(board, c, r, enemy);
    if (!ea0.length) continue;
    const fd0 = squareAttackers(board, c, r, color);
    if (ea0.some((a) => VALUES[a.type] <= VALUES[pt]) || fd0.length === 0) {
      const ea1 = squareAttackers(after, c, r, enemy);
      const fd1 = squareAttackers(after, c, r, color);
      if (ea1.length < ea0.length || fd1.length > fd0.length) helped = true;
    }
  }
  if (helped) add(4, 'defend-piece');

  if (f.captured && r2 <= 3) add(f.capturedValue >= 3 ? 3 : 2, 'eliminate-threat');
  if (f.type === 'p' && !f.captured && r2 - r1 === 1 && r2 === 2 && (x2 === 0 || x2 === 1 || x2 === 6 || x2 === 7)) {
    add(4, 'prophylaxis');
  }
  if (mk) {
    const kingWing = mk[0] <= 2 || mk[0] >= 6;
    if (f.type === 'p' && !f.captured && r2 - r1 === 1 && r2 <= 2 && Math.abs(x2 - mk[0]) <= 1 && rel(mk[1]) === 0 && x2 !== 5) {
      add(2, 'king-shelter');
    }
    if (kingWing && !f.castle && f.type !== 'k' && f.type !== 'p' && r2 <= 2 && Math.abs(x2 - mk[0]) <= 2 && moverSafeAfter) add(2, 'king-shelter');
    if (f.type === 'p' && kingWing && rel(mk[1]) === 0 && Math.abs(x2 - mk[0]) <= 1 && r2 >= 3) add(-3);
  }
  if (!f.castle && f.type !== 'k' && f.type !== 'p' && r2 < r1 && r2 <= 3 && moverSafeAfter) add(2, 'retreat-safety');

  // Merged Solid positional signals: safe development, centre control, solid pawn support, simplification & coordination
  if (f.develops && x2 >= 1 && x2 <= 6 && r2 <= 3 && moverSafeAfter) {
    add(2, 'safe-development');
  }
  const centreSafe = moverSafeAfter && atksAfter.length <= defsAfter.length;
  if (f.centre && (centreSafe || (f.type === 'p' && atksAfter.length === 0))) add(2, 'centre-control');
  if (f.type === 'p' && x2 >= 2 && x2 <= 5 && r2 <= 2 && (defsAfter.length > 0 || atksAfter.length === 0)) add(1, 'solid-structure');
  if (f.captured && (topEvalCp == null || topEvalCp >= -30)) {
    if (f.capturedValue >= 3 && f.capturedValue >= moverVal) add(3, 'simplify');
    else if (f.capturedValue === 1 && (x2 === 3 || x2 === 4)) add(2, 'simplify');
  }
  if (!f.castle && !f.develops && (f.type === 'r' || f.type === 'b' || f.type === 'q') && x2 >= 2 && x2 <= 5 && r2 <= 2 && moverSafeAfter) {
    add(f.type === 'r' ? 3 : 2, 'coordination');
  }
  if (f.type === 'k' && !f.castle && f.pieceCount <= 12 && x2 >= 2 && x2 <= 5 && atksAfter.length === 0) add(3, 'coordination');

  if (f.type === 'n' && (x2 === 0 || x2 === 7)) add(-3);
  if (f.type === 'p' && (x2 === 0 || x2 === 7) && r2 >= 3) add(-3);
  if (f.type === 'p' && x1 === 5 && r1 === 1 && r2 === 3) add(-3);
  if (r2 >= 4 && !f.captured && !atksBefore.length) add(-2);
  if (r2 >= 4 && !f.captured && f.type !== 'p') add(-1);
  if (!moverSafeAfter && !f.captured && !(f.type === 'p' && atksAfter.length === 0)) add(-2);
  return finishWeightedScore(score, tagPts);
}

const sqKey = (x, y) => x + y * 8;
const sqStr = (x, y) => FILES[x] + (y + 1);

function hasAnyLegalReplyBoard(board, color) {
  const enemy = color === 'w' ? 'b' : 'w';
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (!p || colorOf(p) !== color) continue;
      const t = p.toLowerCase();
      if (t === 'p') {
        const dr = color === 'w' ? 1 : -1;
        for (const [x, y] of attacks(board, f, r, p)) {
          if (board[y][x] && colorOf(board[y][x]) === enemy) {
            const b = board.map((row) => row.slice());
            b[y][x] = p; b[r][f] = null;
            if (!inCheck(b, color)) return true;
          }
        }
        if (board[r + dr]?.[f] === null) {
          const b1 = board.map((row) => row.slice());
          b1[r + dr][f] = p; b1[r][f] = null;
          if (!inCheck(b1, color)) return true;
          if (r === (color === 'w' ? 1 : 6) && board[r + 2 * dr]?.[f] === null) {
            const b2 = board.map((row) => row.slice());
            b2[r + 2 * dr][f] = p; b2[r][f] = null;
            if (!inCheck(b2, color)) return true;
          }
        }
      } else {
        for (const [x, y] of attacks(board, f, r, p)) {
          if (!board[y][x] || colorOf(board[y][x]) !== color) {
            const b = board.map((row) => row.slice());
            b[y][x] = p; b[r][f] = null;
            if (!inCheck(b, color)) return true;
          }
        }
      }
    }
  }
  return false;
}

function findSliderPinsAndSkewers(board, color, enemy, excludeSq = -1) {
  const out = [];
  for (let fy = 0; fy < 8; fy++) {
    for (let fx = 0; fx < 8; fx++) {
      if (excludeSq >= 0 && sqKey(fx, fy) === excludeSq) continue;
      const p = board[fy][fx];
      if (!p || colorOf(p) !== color) continue;
      const pt = p.toLowerCase();
      if (pt !== 'b' && pt !== 'r' && pt !== 'q') continue;
      const pv = VALUES[pt];
      for (const [df, dr] of DIRS[pt]) {
        let x = fx + df, y = fy + dr;
        let first = null, firstPos = null;
        while (x >= 0 && x < 8 && y >= 0 && y < 8) {
          const tp = board[y][x];
          if (tp) {
            if (colorOf(tp) === color) break;
            const tt = tp.toLowerCase();
            if (!first) {
              first = tt;
              firstPos = [x, y];
            } else {
              const second = tt;
              const [ax, ay] = firstPos;
              const firstPiece = board[ay][ax];
              const firstHitsSlider = attacks(board, ax, ay, firstPiece).some(([tx, ty]) => tx === fx && ty === fy);
              const sliderDefended = countLegalRecaptures(board, fx, fy, color) > 0;
              const fakePin = firstHitsSlider && (first === 'k' ? !sliderDefended : (!sliderDefended || VALUES[first] < pv));
              if (!fakePin) {
                const isSkewer = (first === 'k' || (VALUES[first] >= 5 && VALUES[first] > VALUES[second])) && second !== 'k' && VALUES[second] >= 3;
                const isPin = first !== 'k' && first !== 'p' && (second === 'k' || VALUES[second] > VALUES[first]);
                if (isSkewer || isPin) {
                  out.push({ key: `${fx},${fy}->${ax},${ay}`, firstSq: sqKey(ax, ay), kind: isSkewer ? 'skewer' : 'pin' });
                }
              }
              break;
            }
          }
          x += df; y += dr;
        }
      }
    }
  }
  return out;
}

/**
 * Deterministic Chaotic score: maximizes concurrent tactical threats (multi-target attacks,
 * forks/double attacks, pins/skewers, checks/discovered checks, planted mate threats,
 * enemy king-ring pressure, and sharp tension) while penalizing dull equal queen trades.
 * Enforces strict legality and White/Black symmetry.
 */
export function chaoticScore(fen, move) {
  const rawUci = typeof move === 'string'
    ? move
    : (move && typeof move === 'object' ? `${move.from || ''}${move.to || ''}${move.promotion || ''}` : '');
  const uci = rawUci.trim().toLowerCase();
  if (!/^([a-h][1-8])([a-h][1-8])([qrbn])?$/.test(uci)) return null;
  const pos = parseFen(fen);
  const f = moveFacts(fen, uci);
  if (!pos || !f) return null;
  const legal = legalMoves(fen);
  if (!legal.includes(uci)) return null;

  const board = pos.board;
  const after = makeAfterBoard(board, f);
  const color = f.color, enemy = color === 'w' ? 'b' : 'w', white = color === 'w';
  const rel = (y) => (white ? y : 7 - y);
  const x1 = f.fromFile, y1 = f.fromRank, x2 = f.toFile, y2 = f.toRank, r1 = rel(y1), r2 = rel(y2);
  const mk = findKing(after, color), ek = findKing(after, enemy);
  if (!mk || !ek) return null;

  const movedAfter = after[y2][x2];
  const effectiveType = movedAfter.toLowerCase();
  const moverVal = VALUES[effectiveType];

  const seeInfo = (f.captured || f.promotion || f.type !== 'p')
    ? seeAnalyze(fen, uci, f, { pos, afterBoard: after })
    : { see: 0, hasOppRecap: false };
  const isDullQueenTrade = Boolean(f.type === 'q' && f.captured === 'queen' && seeInfo.see <= 0 && seeInfo.hasOppRecap);
  const isDullMinorRookTrade = Boolean(
    f.captured && !isDullQueenTrade && f.capturedValue >= 3 && f.capturedValue === moverVal && seeInfo.see <= 0 && seeInfo.hasOppRecap,
  );
  const isDullTrade = isDullQueenTrade || isDullMinorRookTrade;
  const movedDoomed = Boolean(seeInfo.hasOppRecap && (f.captured ? seeInfo.see <= 0 : seeInfo.see < 0));

  let lostToLower = false;
  for (const a of squareAttackers(after, x2, y2, enemy)) {
    if (a.type === 'k' || VALUES[a.type] >= moverVal) continue;
    const capB = makeMoveBoard(after, enemy, sqStr(a.f, a.r) + sqStr(x2, y2));
    if (capB && !inCheck(capB, enemy)) { lostToLower = true; break; }
  }
  const atksOnMoved = squareAttackers(after, x2, y2, enemy);

  const kingRingKeys = new Set();
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const rx = ek[0] + dx, ry = ek[1] + dy;
      if (rx >= 0 && rx < 8 && ry >= 0 && ry < 8) kingRingKeys.add(sqKey(rx, ry));
    }
  }

  const castleRookFrom = f.castle ? sqKey(x2 > x1 ? 7 : 0, y2) : -1;
  const castleRookTo = f.castle ? sqKey(x2 > x1 ? 5 : 3, y2) : -1;
  const movedBeforeTargets = new Set();
  const otherBeforeTargets = new Map();
  const beforeRingAttacked = new Set();
  for (let fy = 0; fy < 8; fy++) {
    for (let fx = 0; fx < 8; fx++) {
      const p = board[fy][fx];
      if (!p || colorOf(p) !== color) continue;
      const fk = sqKey(fx, fy);
      const pt = p.toLowerCase();
      const set = new Set();
      for (const [ax, ay] of attacks(board, fx, fy, p)) {
        const tk = sqKey(ax, ay);
        set.add(tk);
        if (pt !== 'k' && kingRingKeys.has(tk)) beforeRingAttacked.add(tk);
      }
      if (fx === x1 && fy === y1) {
        for (const tk of set) movedBeforeTargets.add(tk);
      } else if (fk !== castleRookFrom) {
        otherBeforeTargets.set(fk, set);
      }
    }
  }

  const beforeDefMemo = new Map();
  const beforeOppDefended = (tx, ty) => {
    const k = sqKey(tx, ty);
    if (beforeDefMemo.has(k)) return beforeDefMemo.get(k);
    const d = countLegalRecaptures(board, tx, ty, enemy) > 0;
    beforeDefMemo.set(k, d);
    return d;
  };
  const beforePinKeys = new Set(findSliderPinsAndSkewers(board, color, enemy).map((ps) => ps.key));

  let score = 0;
  const tagPts = new Map();
  const add = (pts, tag) => { score += pts; if (tag && pts > 0) tagPts.set(tag, (tagPts.get(tag) || 0) + pts); };

  const ekKey = sqKey(ek[0], ek[1]);
  const discCheck = Boolean(
    f.check && !f.castle && !inCheck(board, enemy)
    && squareAttackers(after, ek[0], ek[1], color).some((c) => (c.f !== x2 || c.r !== y2) && (c.type === 'b' || c.type === 'r' || c.type === 'q')),
  );
  if (f.check && !isDullTrade && (discCheck || !movedDoomed)) add(discCheck ? 5 : 4, 'king-chaos');

  // Detect newly planted mate-in-1 threats (when enemy is not currently in check)
  let newPlantedMates = 0;
  if (!inCheck(after, enemy) && !isDullTrade) {
    const nullFen = `${boardToPlacement(after)} ${color} ${pos.castling || '-'} - 0 1`;
    const beforeMateSet = new Set();
    if (!inCheck(board, enemy)) {
      const beforeNullFen = `${boardToPlacement(board)} ${color} ${pos.castling || '-'} - 0 1`;
      for (const bu of legalMoves(beforeNullFen)) {
        const bf1 = FILES.indexOf(bu[0]), br1 = +bu[1] - 1;
        if (bf1 === x1 && br1 === y1) continue;
        const bCand = makeMoveBoard(board, color, bu);
        if (bCand && inCheck(bCand, enemy) && !hasAnyLegalReplyBoard(bCand, enemy)) {
          beforeMateSet.add(bu.slice(0, 4));
        }
      }
    }
    const seenMatePairs = new Set();
    for (const nu of legalMoves(nullFen)) {
      const nPair = nu.slice(0, 4);
      if (seenMatePairs.has(nPair)) continue;
      const nCand = makeMoveBoard(after, color, nu);
      if (!nCand || !inCheck(nCand, enemy) || hasAnyLegalReplyBoard(nCand, enemy)) continue;
      seenMatePairs.add(nPair);
      const nf1 = FILES.indexOf(nu[0]), nr1 = +nu[1] - 1;
      const fromMoved = nf1 === x2 && nr1 === y2;
      if (fromMoved && (lostToLower || movedDoomed)) continue;
      if (fromMoved || !beforeMateSet.has(nPair)) newPlantedMates++;
    }
    if (newPlantedMates > 0) add(4, 'king-chaos');
  }

  const newThreatTargets = new Set();
  const newKingRing = new Set();
  let forkCount = 0;
  let tensionPts = 0;
  let createsTension = false;

  for (let fy = 0; fy < 8; fy++) {
    for (let fx = 0; fx < 8; fx++) {
      const p = after[fy][fx];
      if (!p || colorOf(p) !== color) continue;
      if (movedDoomed && fx === x2 && fy === y2) continue;
      const fKey = sqKey(fx, fy);
      const isMoved = (fx === x2 && fy === y2) || fKey === castleRookTo;
      const pt = p.toLowerCase();
      const pv = VALUES[pt];
      const qualifyingTargets = [];
      let pieceHasNewTarget = false;

      for (const [tx, ty] of attacks(after, fx, fy, p)) {
        const tKey = sqKey(tx, ty);
        if (pt !== 'k' && kingRingKeys.has(tKey) && !beforeRingAttacked.has(tKey)) {
          newKingRing.add(tKey);
        }
        const target = after[ty][tx];
        if (!target || colorOf(target) !== enemy) continue;
        const tp = target.toLowerCase();
        if (tp === 'k') {
          if (pt !== 'k' && tKey === ekKey) {
            const wasCheck = isMoved ? movedBeforeTargets.has(tKey) : Boolean(otherBeforeTargets.get(fKey)?.has(tKey));
            qualifyingTargets.push(tKey);
            if (isMoved || !wasCheck) pieceHasNewTarget = true;
          }
          continue;
        }
        const capB = makeMoveBoard(after, color, sqStr(fx, fy) + sqStr(tx, ty));
        if (capB && inCheck(capB, color)) continue;

        const tv = VALUES[tp];
        const higherValue = pt !== 'k' && tv > pv;
        const recaps = countLegalRecaptures(after, tx, ty, enemy);
        const undefended = recaps === 0;
        const overloaded = recaps > 0 && squareAttackers(after, tx, ty, color).length > recaps;
        const wasAttacked = isMoved ? movedBeforeTargets.has(tKey) : Boolean(otherBeforeTargets.get(fKey)?.has(tKey));
        const newlyThreatened = !wasAttacked || (undefended && beforeOppDefended(tx, ty));

        if (higherValue || undefended || overloaded) {
          qualifyingTargets.push(tKey);
          if (newlyThreatened) {
            pieceHasNewTarget = true;
            if (!newThreatTargets.has(tKey)) {
              newThreatTargets.add(tKey);
              add((higherValue || (undefended && tv >= 3)) ? 3 : 2, 'multi-threat');
            }
          }
        } else if (isMoved && pt === 'p' && tp === 'p') {
          tensionPts += 2;
          createsTension = true;
        } else if (isMoved && pt !== 'k' && pt !== 'p' && tv >= 3 && newlyThreatened) {
          tensionPts += 1;
          createsTension = true;
        }
      }

      if (qualifyingTargets.length >= 2 && (isMoved || pieceHasNewTarget) && !(isMoved && lostToLower && !f.check)) {
        forkCount++;
        add(qualifyingTargets.length >= 3 ? 6 : 5, 'chaotic-fork');
      }
    }
  }

  let pinCount = 0;
  const newPinTargets = new Set();
  const doomedSq = movedDoomed ? sqKey(x2, y2) : -1;
  for (const ps of findSliderPinsAndSkewers(after, color, enemy, doomedSq)) {
    if (!beforePinKeys.has(ps.key)) {
      pinCount++;
      newPinTargets.add(ps.firstSq);
      add(4, 'chaotic-pin');
    }
  }

  if (!isDullTrade && f.type !== 'k' && newKingRing.size > 0) {
    add(Math.min(4, newKingRing.size * 2), 'king-chaos');
  }

  if (tensionPts > 0) add(tensionPts, 'sharp-tension');
  if (!f.captured && !isDullTrade && !movedDoomed && !lostToLower && atksOnMoved.length > 0 && (newThreatTargets.size > 0 || createsTension || pinCount > 0)) {
    add(1, 'sharp-tension');
  }
  if (f.promotion && !isDullTrade && !movedDoomed) add(3, 'king-chaos');

  const concurrentThreats = newThreatTargets.size
    + newPinTargets.size
    + (f.check && !isDullTrade && (discCheck || !movedDoomed) ? 1 : 0)
    + (newPlantedMates > 0 ? 1 : 0)
    + (!isDullTrade && f.type !== 'k' && newKingRing.size > 0 ? 1 : 0);
  if (concurrentThreats >= 2 && !isDullTrade) {
    add(concurrentThreats >= 3 ? 5 : 4, 'multi-threat');
  }

  if (isDullQueenTrade) add(-8);
  else if (isDullMinorRookTrade) add(-4);
  if (f.castle && !f.check && newThreatTargets.size === 0 && pinCount === 0 && newKingRing.size === 0) add(-2);
  if (!f.check && !f.captured && !f.promotion && lostToLower) add(-5);
  if (!f.captured && !f.check && !f.castle && newThreatTargets.size === 0 && pinCount === 0 && forkCount === 0 && newKingRing.size === 0 && !createsTension) {
    if (r2 < r1) add(-2);
    if (f.type === 'k') add(-3);
  }

  return finishWeightedScore(score, tagPts);
}

function isPassedPawn(board, file, rank, color) {
  const enemyPawn = color === 'w' ? 'p' : 'P';
  const step = color === 'w' ? 1 : -1;
  for (let r = rank + step; r >= 0 && r < 8; r += step) {
    for (let df = -1; df <= 1; df++) {
      const ff = file + df;
      if (ff >= 0 && ff < 8 && board[r][ff] === enemyPawn) return false;
    }
  }
  return true;
}

function materialBalance(board, color) {
  let mine = 0, opp = 0;
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (!p) continue;
      const v = VALUES[p.toLowerCase()] || 0;
      if (colorOf(p) === color) mine += v;
      else opp += v;
    }
  }
  return mine - opp;
}

/**
 * True when `fen` is valid and either the opponent still has >= 1 non-king piece (p, n, b, r, q)
 * OR the side to move still has >= 1 pawn left to promote.
 * Returns false on invalid FEN or when the opponent has only a lone king AND our side has 0 pawns.
 */
export function hasDominationTargets(fen) {
  if (typeof fen !== 'string') return false;
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2 || (parts[1] !== 'w' && parts[1] !== 'b')) return false;
  const pos = parseFen(fen);
  if (!pos) return false;
  const turn = pos.turn;
  const myPawn = turn === 'w' ? 'P' : 'p';
  const oppColor = turn === 'w' ? 'b' : 'w';
  let hasWKing = false, hasBKing = false, hasTargets = false;
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = pos.board[r][f];
      if (!p) continue;
      if (p === 'K') hasWKing = true;
      else if (p === 'k') hasBKing = true;
      if (p === myPawn) hasTargets = true;
      else if (colorOf(p) === oppColor && p.toLowerCase() !== 'k') hasTargets = true;
    }
  }
  return hasWKing && hasBKing && hasTargets;
}

function findLvaLegalCapture(board, tx, ty, side) {
  const tryAttacker = (af, ar, placedPiece, nextPlacedVal, promoDelta) => {
    const cand = board.map((row) => row.slice());
    cand[ty][tx] = placedPiece;
    cand[ar][af] = null;
    if (inCheck(cand, side)) return null;
    return { nextBoard: cand, nextPlacedVal, promoDelta };
  };

  const pawnCh = side === 'w' ? 'P' : 'p';
  const srcRank = side === 'w' ? ty - 1 : ty + 1;
  if (srcRank >= 0 && srcRank < 8) {
    const promoting = ty === (side === 'w' ? 7 : 0);
    const placed = promoting ? (side === 'w' ? 'Q' : 'q') : pawnCh;
    const val = promoting ? 9 : 1;
    const delta = promoting ? 8 : 0;
    for (const df of [-1, 1]) {
      const af = tx + df;
      if (af >= 0 && af < 8 && board[srcRank][af] === pawnCh) {
        const res = tryAttacker(af, srcRank, placed, val, delta);
        if (res) return res;
      }
    }
  }

  const knightCh = side === 'w' ? 'N' : 'n';
  for (const [df, dr] of DIRS.n) {
    const af = tx + df, ar = ty + dr;
    if (af >= 0 && af < 8 && ar >= 0 && ar < 8 && board[ar][af] === knightCh) {
      const res = tryAttacker(af, ar, knightCh, 3, 0);
      if (res) return res;
    }
  }

  const bishopCh = side === 'w' ? 'B' : 'b';
  for (const [df, dr] of DIRS.b) {
    let x = tx + df, y = ty + dr;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = board[y][x];
      if (p) {
        if (p === bishopCh) {
          const res = tryAttacker(x, y, bishopCh, 3, 0);
          if (res) return res;
        }
        break;
      }
      x += df; y += dr;
    }
  }

  const rookCh = side === 'w' ? 'R' : 'r';
  for (const [df, dr] of DIRS.r) {
    let x = tx + df, y = ty + dr;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = board[y][x];
      if (p) {
        if (p === rookCh) {
          const res = tryAttacker(x, y, rookCh, 5, 0);
          if (res) return res;
        }
        break;
      }
      x += df; y += dr;
    }
  }

  const queenCh = side === 'w' ? 'Q' : 'q';
  for (const [df, dr] of DIRS.q) {
    let x = tx + df, y = ty + dr;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = board[y][x];
      if (p) {
        if (p === queenCh) {
          const res = tryAttacker(x, y, queenCh, 9, 0);
          if (res) return res;
        }
        break;
      }
      x += df; y += dr;
    }
  }

  const kingCh = side === 'w' ? 'K' : 'k';
  for (const [df, dr] of DIRS.k) {
    const af = tx + df, ar = ty + dr;
    if (af >= 0 && af < 8 && ar >= 0 && ar < 8 && board[ar][af] === kingCh) {
      const res = tryAttacker(af, ar, kingCh, 100, 0);
      if (res) return res;
    }
  }

  return null;
}

function seeAnalyze(fen, uci, mf, pre = null) {
  if (!mf) return { see: -Infinity, hasOppRecap: false, oppForcedSee: -Infinity };
  const pos = pre?.pos ?? parseFen(fen);
  if (!pos) return { see: -Infinity, hasOppRecap: false, oppForcedSee: -Infinity };
  const afterBoard = pre?.afterBoard ?? makeAfterBoard(pos.board, mf);
  const promoChar = mf.promotion ? Object.entries(NAMES).find(([, n]) => n === mf.promotion)?.[0] : null;
  const moverVal = promoChar ? VALUES[promoChar] : (mf.type === 'k' ? 100 : VALUES[mf.type]);
  const capVal = mf.capturedValue || 0;
  const rootPromoDelta = promoChar ? (VALUES[promoChar] - 1) : 0;
  const rootGain = capVal + rootPromoDelta;
  const tx = mf.toFile;
  const ty = mf.toRank;
  const oppColor = mf.color === 'w' ? 'b' : 'w';

  const runLva = (startBoard, targetX, targetY, firstSide, firstPlacedVal, firstGain, forcedFirst = null) => {
    const gains = [firstGain];
    let b = startBoard;
    let side = firstSide;
    let placedVal = firstPlacedVal;
    let hasOppRecap = false;

    for (let depth = 1; depth < 32; depth++) {
      if (placedVal >= 100) break;
      const cap = (depth === 1 && forcedFirst) ? forcedFirst : findLvaLegalCapture(b, targetX, targetY, side);
      if (!cap) break;
      if (depth === 1) hasOppRecap = true;
      gains.push(placedVal + cap.promoDelta - gains[depth - 1]);
      placedVal = cap.nextPlacedVal;
      b = cap.nextBoard;
      side = side === 'w' ? 'b' : 'w';
    }

    if (gains.length === 1) {
      return { see: gains[0], hasOppRecap: false, oppForcedSee: -Infinity };
    }
    for (let k = gains.length - 1; k >= 2; k--) {
      gains[k - 1] = -Math.max(-gains[k - 1], gains[k]);
    }
    const oppForcedSee = gains[1] || 0;
    gains[0] = -Math.max(-gains[0], gains[1]) || 0;
    return { see: gains[0], hasOppRecap, oppForcedSee };
  };

  const resTo = runLva(afterBoard, tx, ty, oppColor, moverVal, rootGain);
  const epRank = (mf.type === 'p' && Math.abs(mf.toRank - mf.fromRank) === 2)
    ? (mf.fromRank + mf.toRank) / 2
    : -1;
  if (epRank < 0) return resTo;

  const oppPawn = oppColor === 'w' ? 'P' : 'p';
  let best = resTo;
  for (const df of [-1, 1]) {
    const pf = mf.toFile + df;
    const pr = mf.toRank;
    if (pf < 0 || pf >= 8 || afterBoard[pr][pf] !== oppPawn) continue;
    const epBoard = afterBoard.map((row) => row.slice());
    epBoard[epRank][mf.toFile] = oppPawn;
    epBoard[pr][pf] = null;
    epBoard[mf.toRank][mf.toFile] = null;
    if (inCheck(epBoard, oppColor)) continue;
    const epRes = runLva(
      afterBoard,
      mf.toFile,
      epRank,
      oppColor,
      moverVal,
      rootGain,
      { nextBoard: epBoard, nextPlacedVal: 1, promoDelta: 0 },
    );
    best = {
      see: Math.min(best.see, epRes.see),
      hasOppRecap: best.hasOppRecap || epRes.hasOppRecap,
      oppForcedSee: Math.max(best.oppForcedSee, epRes.oppForcedSee),
    };
  }
  return best;
}

export function seeOnSquare(fen, move, mf = null, pre = null) {
  const uci = uciOf(move);
  const facts = mf || moveFacts(fen, uci);
  return seeAnalyze(fen, uci, facts, pre).see;
}

/**
 * Deterministic Dominate score: prioritizes Queen promotions ('q') > safe enemy captures >
 * advancing friendly pawns (passed / 6th-7th rank weighted higher) > clearing/attacking blockers.
 * Pure, White/Black symmetric, returns { score, tags, idea } or null on invalid FEN/move.
 */
export function dominateScore(fen, move, opts = {}) {
  opts = opts && typeof opts === 'object' ? opts : {};
  const uci = uciOf(move);
  const pos = parseFen(fen);
  const f = opts.facts || moveFacts(fen, uci);
  if (!pos || !f) return null;
  const board = pos.board, after = makeAfterBoard(board, f);
  const color = f.color, enemy = color === 'w' ? 'b' : 'w', white = color === 'w';
  const rel = (y) => (white ? y : 7 - y);
  const step = white ? 1 : -1;
  const myPawn = white ? 'P' : 'p';
  const x1 = f.fromFile, y1 = f.fromRank, x2 = f.toFile, y2 = f.toRank;
  const r2 = rel(y2);
  const topEvalCp = Number.isFinite(opts.topEvalCp) ? opts.topEvalCp : (Number.isFinite(opts.evalCp) ? opts.evalCp : null);
  const winning = opts.winning !== undefined
    ? Boolean(opts.winning)
    : Boolean(
        (topEvalCp != null && topEvalCp >= DOMINATE.dominateWinFloorCp)
        || (Number.isFinite(opts.mate) && opts.mate > 0)
        || materialBalance(board, color) >= 5,
      );
  let score = 0;
  const tagPts = new Map();
  const add = (pts, tag) => { score += pts; if (tag && pts > 0) tagPts.set(tag, (tagPts.get(tag) || 0) + pts); };

  if (f.promotion === 'queen') {
    add(30, 'queen-promotion');
  } else if (f.promotion) {
    add(1, 'promotion');
  }

  if (f.type === 'p' && !f.promotion) {
    const passedAfter = isPassedPawn(after, x2, y2, color);
    const passedBefore = isPassedPawn(board, x1, y1, color);
    if (r2 === 6) add(passedBefore ? 11 : 10, 'pawn-queening');
    else if (passedAfter) add(r2 >= 5 ? 9 : (r2 === 4 ? 8 : (r2 === 3 ? 7 : 6)), 'passed-pawn-push');
    else if (r2 === 5) add(6, 'pawn-queening');
    else if (r2 === 4) add(5, 'pawn-queening');
    else if (winning) add(r2 >= 3 ? 4 : 3, 'pawn-queening');
  }

  if (f.captured) {
    const capVal = f.capturedValue;
    let seeInfo = opts.seeCache?.get(uci);
    if (!seeInfo) {
      seeInfo = seeAnalyze(fen, uci, f, { pos, afterBoard: after });
      if (opts.seeCache) opts.seeCache.set(uci, seeInfo);
    }
    const worstNet = seeInfo.see;
    let capPts = 0;
    if (!seeInfo.hasOppRecap) {
      capPts = winning
        ? (capVal >= 5 ? 15 : capVal >= 3 ? 14 : 13)
        : (capVal >= 5 ? 5 : capVal >= 3 ? 4 : 2);
    } else if (worstNet > 0) {
      capPts = winning
        ? (worstNet >= 4 ? 15 : worstNet >= 2 ? 14 : 13)
        : (worstNet >= 4 ? 5 : worstNet >= 2 ? 4 : 3);
    } else if (worstNet === 0 && (winning || ((topEvalCp == null || topEvalCp >= 100) && isAttacked(after, x2, y2, color)))) {
      capPts = winning ? 12 : 1;
    }

    let clearsBlocker = false;
    for (let pr = y2 - step; pr >= 0 && pr < 8; pr -= step) {
      if (board[pr][x2] === myPawn) {
        if (isPassedPawn(after, x2, pr, color)) clearsBlocker = true;
        break;
      }
    }
    if (clearsBlocker && (capPts > 0 || worstNet >= 0 || !seeInfo.hasOppRecap)) {
      capPts = Math.min(winning ? 17 : 5, (capPts || 1) + 2);
    }
    if (capPts > 0) add(capPts, 'material-crush');
  }

  if (f.type !== 'p') {
    let clearedPath = false;
    for (let pr = y1 - step; pr >= 0 && pr < 8; pr -= step) {
      if (board[pr][x1] === myPawn && isPassedPawn(board, x1, pr, color)) {
        const stillBlocking = x2 === x1 && (white ? y2 > pr : y2 < pr);
        if (!stillBlocking) clearedPath = true;
        break;
      }
    }
    if (clearedPath) add(2, 'passed-pawn-push');

    const movedAfter = after[y2][x2];
    const movedBefore = board[y1][x1];
    const atksAfter = attacks(after, x2, y2, movedAfter);
    const atksBefore = attacks(board, x1, y1, movedBefore);
    let attacksBlocker = false;
    for (let pf = 0; pf < 8 && !attacksBlocker; pf++) {
      for (let pr = 0; pr < 8 && !attacksBlocker; pr++) {
        if (after[pr][pf] !== myPawn || !isPassedPawn(after, pf, pr, color)) continue;
        for (let br = pr + step; br >= 0 && br < 8; br += step) {
          const blocker = after[br][pf];
          if (!blocker) continue;
          if (colorOf(blocker) === enemy) {
            const hitsNow = atksAfter.some(([ax, ay]) => ax === pf && ay === br);
            const hitBefore = atksBefore.some(([ax, ay]) => ax === pf && ay === br);
            if (hitsNow && !hitBefore) attacksBlocker = true;
          }
          break;
        }
      }
    }
    if (attacksBlocker) add(2, 'material-crush');
  }

  return finishWeightedScore(score, tagPts);
}

const hasEval = (l) => l && (Number.isFinite(l.evalCp) || Number.isFinite(l.mate));
const lossOf = (best, cand) => Math.max(0, best.evalCp - cand.evalCp);

function orthodoxFrom(res, mode = 'orthodox', extra = {}) {
  const lines = Array.isArray(res?.lines) ? res.lines : [];
  return {
    mode,
    effectiveMode: 'orthodox',
    move: res.best,
    line: lines[0] || null,
    evalCp: res.evalCp ?? null,
    mate: res.mate ?? null,
    pv: res.pv || [],
    fallback: false,
    fallbackReason: null,
    note: '',
    idea: null,
    tags: [],
    lossCp: 0,
    ...extra,
  };
}

function selectByVibe(res, fen, { mode, cfg, scoreFn, checkLegal = false, singleLineNote, noAltNote, lang = 'en' }) {
  if (!res || !res.best) return null;
  const l = normalizeLang(lang);
  const raw = (Array.isArray(res.lines) ? res.lines : [])
    .filter((ln) => ln && ln.best)
    .sort((a, b) => (a.multipv ?? 99) - (b.multipv ?? 99));
  const rawTop = raw[0] || null;
  const lines = raw.filter(hasEval);
  const top = lines[0] || null;
  const fb = (fallbackReason, note) => orthodoxFrom(res, mode, { line: top || rawTop, fallback: true, fallbackReason, note });
  const bestUci = uciOf(res.best);
  // reference = rank-1 line of the (complete) MultiPV iteration; `bestmove` can come from a deeper, partial iteration
  // when the search is cut by time, so every candidate is compared with the same-depth rank-1 eval.
  if (!rawTop || !top || rawTop !== top) return fb('no-alternatives', t('mode.fb.noAlternatives', {}, l));
  if (top.mate != null || res.mate != null) return fb('forced-mate', t('mode.fb.forcedMate', {}, l));
  if (!Number.isFinite(top.evalCp)) return fb('no-alternatives', t('mode.fb.noAlternatives', {}, l));

  const legal = checkLegal ? legalMoves(fen) : null;
  if (legal && legal.length === 1) return fb('single-move', t('mode.fb.singleMove', {}, l));
  const legalSet = legal && legal.length > 0 ? new Set(legal) : null;

  const scoreOpts = { topEvalCp: top.evalCp };
  const bestScore = scoreFn(fen, bestUci, scoreOpts);
  const cands = [];
  for (const ln of lines) {
    const uci = uciOf(ln.best);
    if (uci === bestUci || ln.mate != null || !Number.isFinite(ln.evalCp)) continue;
    if (legalSet && !legalSet.has(uci)) continue;
    const loss = lossOf(top, ln);
    if (!Number.isFinite(loss) || loss > cfg.maxLossCp) continue;
    if (top.evalCp >= cfg.decisiveCp && ln.evalCp < cfg.decisiveCp) continue;
    if (top.evalCp > -cfg.decisiveCp && ln.evalCp <= -cfg.decisiveCp) continue;
    const s = scoreFn(fen, uci, { ...scoreOpts, evalCp: ln.evalCp });
    if (!s) continue;
    if (s.score < cfg.minScore || s.score < (bestScore ? bestScore.score : 0) + cfg.minAdvantage) continue;
    cands.push({ l: ln, uci, loss, s });
  }
  if (!cands.length) {
    const anyAlt = lines.some((ln) => uciOf(ln.best) !== bestUci);
    if (!anyAlt) return fb('single-move', singleLineNote);
    return fb('no-sound-alternative', noAltNote);
  }
  cands.sort((a, b) => b.s.score - a.s.score || a.loss - b.loss || (a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0));
  const c = cands[0];
  return {
    mode,
    effectiveMode: mode,
    move: toMove(c.uci),
    line: c.l,
    evalCp: c.l.evalCp,
    mate: null,
    pv: c.l.pv || [],
    fallback: false,
    fallbackReason: null,
    note: '',
    idea: c.s.idea,
    tags: c.s.tags,
    lossCp: c.loss,
  };
}

/**
 * Gimmicky: among MultiPV lines within `maxLossCp` of the best (never across a decisive boundary, never mate lines),
 * pick the one with the highest gimmickScore; ties -> smaller loss -> lexicographic UCI.
 * Falls back to the best move (fallback:true + note) when nothing sound and stranger exists.
 */
export function selectGimmicky(res, fen, opts = {}) {
  const l = normalizeLang(opts?.lang);
  return selectByVibe(res, fen, {
    mode: 'gimmicky',
    cfg: { ...GIMMICKY, ...opts },
    scoreFn: gimmickScore,
    checkLegal: false,
    singleLineNote: t('mode.fb.singleReasonable', {}, l),
    noAltNote: t('mode.fb.gimmicky', {}, l),
    lang: l,
  });
}

/** Aggressive: among MultiPV lines within soundness bounds, pick the strongest attacking/forcing alternative. */
export function selectAggressive(res, fen, opts = {}) {
  const l = normalizeLang(opts?.lang);
  return selectByVibe(res, fen, {
    mode: 'aggressive',
    cfg: { ...AGGRESSIVE, ...opts },
    scoreFn: aggressiveScore,
    checkLegal: true,
    singleLineNote: t('mode.fb.singleReasonable', {}, l),
    noAltNote: t('mode.fb.aggressive', {}, l),
    lang: l,
  });
}

/** Defensive: among MultiPV lines within soundness bounds, pick the strongest king-safety, prophylaxis, or solid positional alternative. */
export function selectDefensive(res, fen, opts = {}) {
  const l = normalizeLang(opts?.lang);
  return selectByVibe(res, fen, {
    mode: 'defensive',
    cfg: { ...DEFENSIVE, ...(opts && typeof opts === 'object' ? opts : {}) },
    scoreFn: defensiveScore,
    checkLegal: true,
    singleLineNote: t('mode.fb.singleReasonable', {}, l),
    noAltNote: t('mode.fb.defensive', {}, l),
    lang: l,
  });
}

/** Chaotic: among MultiPV lines within 65cp soundness bounds, pick the move maximizing concurrent tactical threats and sharp tension. */
export function selectChaotic(res, fen, opts = {}) {
  const l = normalizeLang(opts?.lang);
  return selectByVibe(res, fen, {
    mode: 'chaotic',
    cfg: { ...CHAOTIC, ...(opts && typeof opts === 'object' ? opts : {}) },
    scoreFn: chaoticScore,
    checkLegal: true,
    singleLineNote: t('mode.fb.singleReasonable', {}, l),
    noAltNote: t('mode.fb.chaotic', {}, l),
    lang: l,
  });
}

/**
 * Dominate: maximize material advantage and Queen promotions before checkmating.
 * - Close/equal positions (< +350 cp and no forced mate): standard soundness guardrails (maxLossCp: 50, decisiveCp: 300).
 * - Decisively winning (>= +350 cp or mate > 0) while opponent still has non-king pieces OR friendly side has pawns:
 *   strictly prioritizes Queen promotion > safe enemy capture (positive SEE) > safe friendly pawn push over
 *   checkmating moves (mate-in-1 and mate-in-2/3/4+), avoiding immediate checkmate, stalemate, opponent mate-in-1,
 *   hanging recaptures, or dropping defenders on stationary >= 3 pieces while staying >= +300 cp or mate > 1.
 *   Scans legalMoves(fen) whenever MultiPV lines contain no non-mating Queen promotion / safe capture / pawn push
 *   (or only mating lines without a Queen promotion), and suppresses Mate-in-X until only a lone enemy king and
 *   0 friendly pawns remain.
 * - Opponent has only a lone king AND side to move has 0 pawns: allows normal checkmate / Mate-in-X.
 */
export function selectDominate(res, fen, opts = {}) {
  const l = normalizeLang(opts?.lang);
  const cfg = { ...DOMINATE, ...(opts && typeof opts === 'object' ? opts : {}) };
  if (!res || !res.best) return null;
  const raw = (Array.isArray(res.lines) ? res.lines : [])
    .filter((ln) => ln && ln.best)
    .sort((a, b) => (a.multipv ?? 99) - (b.multipv ?? 99));
  const rawTop = raw[0] || null;
  const lines = raw.filter(hasEval);
  const top = lines[0] || null;
  const bestUci = uciOf(res.best);
  const topUci = top ? uciOf(top.best) : '';
  const hasTargets = hasDominationTargets(fen);
  const beforePos = parseFen(fen);
  const factsCache = new Map();
  const factsOf = (u) => {
    if (!u) return null;
    if (factsCache.has(u)) return factsCache.get(u);
    const f = moveFacts(fen, u);
    factsCache.set(u, f);
    return f;
  };
  const seeCache = new Map();
  const getSeeInfo = (u, mf) => {
    if (seeCache.has(u)) return seeCache.get(u);
    const info = seeAnalyze(fen, u, mf, { pos: beforePos });
    seeCache.set(u, info);
    return info;
  };
  const bestFacts = factsOf(bestUci);
  const isImmediateMate = (uciStr, ln) => Boolean(
    factsOf(uciStr)?.mate
    || (ln && (!ln.best || uciOf(ln.best) === uciStr) && Number.isFinite(ln.mate) && ln.mate === 1),
  );
  const winFloor = Number.isFinite(cfg.dominateWinFloorCp) ? cfg.dominateWinFloorCp : 350;
  const candFloor = Number.isFinite(cfg.dominateCandFloorCp)
    ? cfg.dominateCandFloorCp
    : Math.min(winFloor, Number.isFinite(cfg.decisiveCp) ? cfg.decisiveCp : 300);
  let decisivelyWinning = false;
  const deliversMate = Boolean(
    bestFacts?.mate
    || (Number.isFinite(top?.mate) && top.mate === 1 && (!topUci || topUci === bestUci))
    || (Number.isFinite(res?.mate) && res.mate === 1),
  );
  const fb = (fallbackReason, note, suppressOverride) => {
    const sup = suppressOverride !== undefined
      ? Boolean(suppressOverride)
      : Boolean(decisivelyWinning && hasTargets && !deliversMate);
    const cleanNote = (sup && fallbackReason === 'forced-mate') ? '' : note;
    return orthodoxFrom(res, 'dominate', {
      line: top || rawTop,
      fallback: true,
      fallbackReason,
      note: cleanNote,
      suppressMate: sup,
    });
  };

  if (!rawTop || !top || rawTop !== top) return fb('no-alternatives', t('mode.fb.noAlternatives', {}, l), false);
  if (top.mate != null && !Number.isFinite(top.mate)) return fb('no-alternatives', t('mode.fb.noAlternatives', {}, l), false);
  if (top.mate == null && !Number.isFinite(top.evalCp)) return fb('no-alternatives', t('mode.fb.noAlternatives', {}, l), false);
  if ((top.mate != null && top.mate <= 0) || (res.mate != null && res.mate <= 0)) {
    return fb('forced-mate', t('mode.fb.forcedMate', {}, l), false);
  }

  const topIsWinMate = Number.isFinite(top.mate) && top.mate > 0;
  const topIsImmediateMate = isImmediateMate(bestUci, top) || (topUci ? isImmediateMate(topUci, top) : false);
  const topIsWinCp = top.mate == null && top.evalCp >= (topIsImmediateMate ? candFloor : winFloor);
  decisivelyWinning = topIsWinMate || topIsWinCp;

  const legal = legalMoves(fen);
  if (legal && legal.length === 1) return fb('single-move', t('mode.fb.singleMove', {}, l));
  const legalSet = legal && legal.length > 0 ? new Set(legal) : null;

  if (!decisivelyWinning && res.mate != null) {
    return fb('forced-mate', t('mode.fb.forcedMate', {}, l), false);
  }

  const avoidMateNow = decisivelyWinning && hasTargets;

  const effectiveCp = (ln) => (Number.isFinite(ln?.mate)
    ? (ln.mate > 0 ? 10000 - ln.mate : -10000 - ln.mate)
    : (Number.isFinite(ln?.evalCp) ? ln.evalCp : null));
  const topEffCp = effectiveCp(top);
  const scoreOpts = { topEvalCp: top.mate == null ? top.evalCp : 1000, winning: decisivelyWinning, seeCache };
  const bestScore = dominateScore(fen, bestUci, { ...scoreOpts, facts: bestFacts });

  const isStalemateMove = (uci, mf = factsOf(uci)) => {
    if (!mf || mf.check || !beforePos) return false;
    const after = applyKnownMoveFen(beforePos, uci);
    return Boolean(after && legalMoves(after.fen).length === 0);
  };

  const classifyDominationMove = (uciStr, mf) => {
    if (!mf) return null;
    if (mf.promotion === 'queen') return 'queen-promotion';
    if (mf.captured && !mf.promotion) return getSeeInfo(uciStr, mf).see > 0 ? 'safe-capture' : null;
    if (mf.type === 'p' && !mf.promotion) return 'pawn-push';
    return null;
  };

  const seenInLines = new Set();
  for (const ln of raw) {
    const u = uciOf(ln.best);
    if (u) seenInLines.add(u);
  }
  if (bestUci) seenInLines.add(bestUci);

  const bestValid = Boolean(
    bestFacts
    && (!legalSet || legalSet.has(bestUci))
    && !isImmediateMate(bestUci, top)
    && !isStalemateMove(bestUci, bestFacts)
    && (top.mate == null || top.mate > 0),
  );
  const bestDomKind = (avoidMateNow && bestValid) ? classifyDominationMove(bestUci, bestFacts) : null;

  const halfmoveClock = beforePos ? (Number.parseInt(fen.trim().split(/\s+/)[4], 10) || 0) : 0;

  const cands = [];
  for (const ln of lines) {
    const uci = uciOf(ln.best);
    if (uci === bestUci) continue;
    if (legalSet && !legalSet.has(uci)) continue;
    if (ln.mate != null && (!Number.isFinite(ln.mate) || ln.mate <= 0)) continue;
    if (ln.mate == null && !Number.isFinite(ln.evalCp)) continue;
    const mf = factsOf(uci);
    if (!mf) continue;
    if (isStalemateMove(uci, mf)) continue;
    if (halfmoveClock >= 99 && mf.type !== 'p' && !mf.captured) continue;
    if (avoidMateNow && isImmediateMate(uci, ln)) continue;

    const candEffCp = effectiveCp(ln);
    if (!Number.isFinite(candEffCp) || !Number.isFinite(topEffCp)) continue;
    const loss = Math.max(0, topEffCp - candEffCp);

    const s = dominateScore(fen, uci, { ...scoreOpts, facts: mf, evalCp: ln.evalCp ?? 1000, mate: ln.mate ?? null });
    if (!s) continue;

    let domKind = null;
    if (!decisivelyWinning) {
      if (ln.mate != null) continue;
      if (loss > cfg.maxLossCp) continue;
      if (top.evalCp >= cfg.decisiveCp && ln.evalCp < cfg.decisiveCp) continue;
      if (top.evalCp > -cfg.decisiveCp && ln.evalCp <= -cfg.decisiveCp) continue;
      if (s.score < cfg.minScore || s.score < (bestScore ? bestScore.score : 0) + cfg.minAdvantage) continue;
    } else {
      const keepsDecisiveWin = (ln.mate != null && ln.mate > 0) || (ln.mate == null && ln.evalCp !== 0 && ln.evalCp >= candFloor);
      if (!keepsDecisiveWin) continue;
      if (!hasTargets) continue;
      domKind = classifyDominationMove(uci, mf);
      const minScoreReq = topIsImmediateMate ? 0 : cfg.minScore;
      const minAdvReq = (topIsImmediateMate || (domKind && !bestDomKind))
        ? 0
        : ((bestScore ? bestScore.score : 0) + cfg.minAdvantage);
      if (s.score < minScoreReq || s.score < minAdvReq) continue;
    }

    cands.push({ l: ln, uci, loss, s, domKind });
  }

  const domCands = avoidMateNow ? cands.filter((c) => c.domKind !== null) : [];

  const findSafeDominationLegalMove = ({ allowQuietPiece = false } = {}) => {
    if (!beforePos) return null;
    const myColor = beforePos.turn;
    const oppColor = myColor === 'w' ? 'b' : 'w';
    const evalStationaryOppCaps = (board, oppLegal) => {
      const out = new Map();
      for (const ou of oppLegal) {
        const f2 = FILES.indexOf(ou[2]), r2 = +ou[3] - 1;
        const target = board[r2]?.[f2];
        if (!target || colorOf(target) !== myColor) continue;
        const victimVal = VALUES[target.toLowerCase()] || 0;
        if (victimVal < 3) continue;
        const f1 = FILES.indexOf(ou[0]), r1 = +ou[1] - 1;
        const fp = board[r1]?.[f1];
        if (!fp) continue;
        const ft = fp.toLowerCase();
        const atkVal = ft === 'k' ? 100 : (VALUES[ft] || 0);
        const nextBoard = makeMoveBoard(board, oppColor, ou);
        if (!nextBoard) continue;
        const recaps = countLegalRecaptures(nextBoard, f2, r2, myColor);
        const gain = recaps > 0 ? (victimVal - atkVal) : victimVal;
        const dest = ou.slice(2, 4);
        const prev = out.get(dest);
        if (!prev || gain > prev.gain || (gain === prev.gain && recaps < prev.recaps)) {
          out.set(dest, { gain, recaps });
        }
      }
      return out;
    };

    let beforeOppMap = null;
    if (!inCheck(beforePos.board, myColor)) {
      const parts = fen.trim().split(/\s+/);
      if (parts.length >= 4) {
        parts[1] = oppColor;
        parts[3] = '-';
        const beforeOppFen = parts.join(' ');
        beforeOppMap = evalStationaryOppCaps(beforePos.board, legalMoves(beforeOppFen));
      }
    }

    const minFallbackMat = Math.max(1, candFloor / 100);
    const evalSafeDominateFallbackMove = (uci, mf) => {
      if (!mf || mf.mate) return -1;
      if (halfmoveClock >= 99 && mf.type !== 'p' && !mf.captured) return -1;
      const isQueenPromo = mf.promotion === 'queen';
      const isCapture = Boolean(mf.captured && !mf.promotion);
      const isPawnPush = mf.type === 'p' && !mf.captured && !mf.promotion;

      const after = applyKnownMoveFen(beforePos, uci);
      if (!after) return -1;

      const seeInfo = seeCache.get(uci) ?? seeAnalyze(fen, uci, mf, { pos: beforePos, afterBoard: after.board });
      seeCache.set(uci, seeInfo);

      let tier = -1;
      if (isQueenPromo) {
        if (seeInfo.see < 0) return -1;
        tier = 4;
      } else if (isCapture && seeInfo.see > 0) {
        tier = 3;
      } else if (isPawnPush) {
        if (seeInfo.see < 0 || (seeInfo.hasOppRecap && seeInfo.oppForcedSee >= 0)) return -1;
        tier = 2;
      } else if (allowQuietPiece) {
        if (seeInfo.see < 0 || (seeInfo.hasOppRecap && seeInfo.oppForcedSee >= 0)) return -1;
        tier = mf.promotion ? 0 : 1;
      } else {
        return -1;
      }

      const afterLegal = legalMoves(after.fen);
      if (!afterLegal.length) return -1;
      if (afterLegal.some((ou) => ou.length === 5)) return -1;
      if (oppHasLegalCheck(after.board, oppColor, afterLegal)) return -1;

      const toSq = uci.slice(2, 4);
      const afterOppMap = evalStationaryOppCaps(after.board, afterLegal);
      let maxStationaryLoss = 0;
      for (const [dest, info] of afterOppMap.entries()) {
        if (dest === toSq) continue;
        if (info.gain <= 0) continue;
        if (info.gain > maxStationaryLoss) maxStationaryLoss = info.gain;
        const before = beforeOppMap?.get(dest);
        if (!before || info.gain > before.gain || info.recaps < before.recaps) return -1;
      }

      const afterMat = materialBalance(after.board, myColor);
      const moveDestLoss = (seeInfo.hasOppRecap && seeInfo.oppForcedSee > 0) ? seeInfo.oppForcedSee : 0;
      const worstCaseMatDiff = afterMat - Math.max(maxStationaryLoss, moveDestLoss);
      if (worstCaseMatDiff < minFallbackMat) return -1;

      return tier;
    };

    const safeFallbackCands = [];
    const fallbackEval = Number.isFinite(top.evalCp) ? top.evalCp : 1000;
    for (const uci of legal) {
      if (seenInLines.has(uci) && !allowQuietPiece) continue;
      if (uci === bestUci) continue;
      const mf = factsOf(uci);
      if (!mf || mf.mate) continue;
      const tier = evalSafeDominateFallbackMove(uci, mf);
      if (tier < 0) continue;
      const s = dominateScore(fen, uci, { topEvalCp: fallbackEval, winning: true, facts: mf, seeCache });
      if (!s) continue;
      if (tier >= 2 && s.score < cfg.minScore) continue;
      if (s.score < 0) continue;
      safeFallbackCands.push({ uci, s, tier });
    }
    if (!safeFallbackCands.length) return null;
    safeFallbackCands.sort((a, b) => (
      b.tier - a.tier
      || b.s.score - a.s.score
      || (a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0)
    ));
    return safeFallbackCands[0];
  };

  if (avoidMateNow && (topIsWinMate || topIsImmediateMate) && Array.isArray(legal) && legal.length > 1) {
    const hasMultiPvQueenPromo = bestDomKind === 'queen-promotion' || domCands.some((c) => c.domKind === 'queen-promotion');
    const allLinesMate = lines.every((ln) => Number.isFinite(ln.mate) && ln.mate > 0);
    const topMateMulti = Number.isFinite(top.mate) && top.mate >= 2;
    const minLineEffCp = lines.reduce((m, ln) => {
      const v = effectiveCp(ln);
      return Number.isFinite(v) && v < m ? v : m;
    }, Infinity);
    const tailHasDecisiveWin = lines.length >= 2
      ? (Number.isFinite(minLineEffCp) && minLineEffCp >= candFloor)
      : true;
    const allowQuietPiece = Boolean(topIsImmediateMate && !bestValid && cands.length === 0);
    const needsLegalScan = (lines.length === 1 && !bestDomKind)
      || (tailHasDecisiveWin && (
        (!bestDomKind && domCands.length === 0)
        || ((allLinesMate || topMateMulti) && !hasMultiPvQueenPromo)
      ));

    if (needsLegalScan) {
      const bestSafe = findSafeDominationLegalMove({ allowQuietPiece });
      const bestMultiPvDomScore = Math.max(
        bestDomKind && bestScore ? bestScore.score : -1,
        ...domCands.map((c) => c.s.score),
      );
      if (bestSafe && ((!bestDomKind && domCands.length === 0) || bestSafe.s.score > bestMultiPvDomScore)) {
        const fallbackEval = Number.isFinite(top.evalCp) ? top.evalCp : 1000;
        const bestMoveObj = toMove(bestSafe.uci);
        return {
          mode: 'dominate',
          effectiveMode: 'dominate',
          move: bestMoveObj,
          line: { best: bestMoveObj, evalCp: fallbackEval, mate: null, pv: [bestSafe.uci], depth: top.depth ?? 0, multipv: top.multipv ?? 1 },
          evalCp: fallbackEval,
          mate: null,
          pv: [bestSafe.uci],
          fallback: false,
          fallbackReason: null,
          note: '',
          idea: bestSafe.s.idea,
          tags: bestSafe.s.tags,
          lossCp: 0,
          suppressMate: true,
        };
      }
    }
  }

  const pool = (avoidMateNow && domCands.length > 0) ? domCands : cands;

  if (!pool.length) {
    if (avoidMateNow && bestDomKind !== null && bestScore) {
      return {
        mode: 'dominate',
        effectiveMode: 'dominate',
        move: toMove(bestUci),
        line: top,
        evalCp: top.evalCp ?? null,
        mate: top.mate ?? null,
        pv: top.pv || [],
        fallback: false,
        fallbackReason: null,
        note: '',
        idea: bestScore.idea,
        tags: bestScore.tags,
        lossCp: 0,
        suppressMate: true,
      };
    }
    if (top.mate != null || res.mate != null) return fb('forced-mate', t('mode.fb.forcedMate', {}, l));
    const anyAlt = lines.some((ln) => uciOf(ln.best) !== bestUci);
    if (!anyAlt) return fb('single-move', t('mode.fb.singleReasonable', {}, l));
    return fb('no-sound-alternative', t('mode.fb.dominate', {}, l));
  }

  pool.sort((a, b) => (
    b.s.score - a.s.score
    || (avoidMateNow ? ((a.l.mate != null ? 1 : 0) - (b.l.mate != null ? 1 : 0)) : 0)
    || a.loss - b.loss
    || (a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0)
  ));
  const c = pool[0];
  return {
    mode: 'dominate',
    effectiveMode: 'dominate',
    move: toMove(c.uci),
    line: c.l,
    evalCp: c.l.evalCp ?? null,
    mate: c.l.mate ?? null,
    pv: c.l.pv || [],
    fallback: false,
    fallbackReason: null,
    note: '',
    idea: c.s.idea,
    tags: c.s.tags,
    lossCp: c.loss,
    suppressMate: Boolean(decisivelyWinning && hasTargets && !isImmediateMate(c.uci, c.l)),
  };
}

export const MODES = {
  orthodox: {
    id: 'orthodox', label: 'Orthodox', multipv: 1,
    title: 'Classical: the engine’s top move',
    select: (res) => (res && res.best ? orthodoxFrom(res) : null),
  },
  defensive: {
    id: 'defensive', label: 'Defensive', multipv: 5,
    title: 'Solid king safety and prophylaxis: castling, saving pieces, safe development, centre control, and sound simplification',
    select: (res, fen, opts) => selectDefensive(res, fen, opts),
  },
  aggressive: {
    id: 'aggressive', label: 'Aggressive', multipv: 5,
    title: 'Attacking and forcing: checks, captures, threats, and forward pressure',
    select: (res, fen, opts) => selectAggressive(res, fen, opts),
  },
  chaotic: {
    id: 'chaotic', label: 'Chaotic', multipv: 5,
    title: 'Maximum tactical chaos: concurrent threats, forks, pins, checks, and sharp tension while staying sound',
    select: (res, fen, opts) => selectChaotic(res, fen, opts),
  },
  gimmicky: {
    id: 'gimmicky', label: 'Gimmicky', multipv: 5,
    title: 'Unusual but still sound: an offbeat move close to the best',
    select: (res, fen, opts) => selectGimmicky(res, fen, opts),
  },
  dominate: {
    id: 'dominate', label: 'Dominate', multipv: 5,
    title: 'Maximize material advantage: promote pawns to Queens and widen the point differential',
    select: (res, fen, opts) => selectDominate(res, fen, opts),
  },
};

/** MultiPV the engine must run so every mode can be served from one cached analysis. */
export const MAX_MULTIPV = Math.max(...Object.values(MODES).map((m) => m.multipv));
/** Wider MultiPV used when re-evaluating on a same-turn Play mode switch. */
export const WIDE_MULTIPV = 10;
export const modeList = (lang = 'en') => {
  const l = normalizeLang(lang);
  return Object.values(MODES).map(({ id, label, title }) => ({
    id,
    label: l === 'en' ? label : t(`mode.${id}.label`, {}, l),
    title: l === 'en' ? title : t(`mode.${id}.title`, {}, l),
  }));
};
export const normalizeMode = (id) => {
  if (id === 'solid') return 'defensive';
  return typeof id === 'string' && Object.hasOwn(MODES, id) ? id : DEFAULT_MODE;
};

/** Selection for `modeId` (unknown ids -> default). Never throws; falls back to the plain best move. */
export function applyMode(modeId, res, fen, opts = {}) {
  const id = normalizeMode(modeId);
  const l = normalizeLang(opts?.lang);
  try { const s = MODES[id].select(res, fen, { lang: l }); if (s) return s; } catch { /* fall through */ }
  return res && res.best ? orthodoxFrom(res, id, {
    fallback: id !== DEFAULT_MODE,
    fallbackReason: id !== DEFAULT_MODE ? 'unavailable' : null,
    note: id !== DEFAULT_MODE ? t('mode.fb.unavailable', {}, l) : '',
  }) : null;
}

// ---- persistence (chrome.storage.local, key chessmate.mode) ----
const defaultStorage = () => globalThis.chrome?.storage?.local;

export async function loadMode(storage = defaultStorage()) {
  try { return normalizeMode(storage ? (await storage.get(MODE_KEY))?.[MODE_KEY] : null); } catch { return DEFAULT_MODE; }
}
export async function saveMode(mode, storage = defaultStorage()) {
  const m = normalizeMode(mode);
  if (!storage) return m;
  try { await storage.set({ [MODE_KEY]: m }); } catch { /* ignore: mode still applies for this session */ }
  return m;
}

/**
 * Holds the selected mode and the analysis cached for the current position.
 *  - setResult(res, fen): cache + render for the current mode (stale results are the caller's job: turn.js drops them)
 *  - setMode(id): switch; re-renders immediately from the cache (no new analysis). With no cache it only stores the mode,
 *    so an analysis that is still running is rendered in the new mode when it arrives.
 *  - clear(): drop cache (position changed / not our turn)
 * render(selection, res, fen) / onClear() are injected.
 */
export function createSuggestionController({ mode = DEFAULT_MODE, lang = 'en', render, onClear = () => {}, onMode = () => {} } = {}) {
  let current = normalizeMode(mode);
  let currentLang = normalizeLang(lang);
  let cached = null;
  const draw = () => { if (cached) { const s = applyMode(current, cached.res, cached.fen, { lang: currentLang }); if (s) render(s, cached.res, cached.fen); else onClear(); } };
  return {
    setResult(res, fen) { cached = { res, fen }; draw(); },
    setMode(id) { const m = normalizeMode(id); if (m === current) return current; current = m; onMode(m); draw(); return m; },
    setLang(l, opts = {}) { currentLang = normalizeLang(l); if (opts.redraw !== false) draw(); return currentLang; },
    getLang: () => currentLang,
    redraw() { draw(); },
    clear() { cached = null; onClear(); },
    getMode: () => current,
    getCached: () => cached,
    get hasResult() { return cached !== null; },
  };
}
