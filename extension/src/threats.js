// Deterministic, 0ms opponent threat & planted-threat detector (issues #39, #27). Pure logic (no DOM, no engine).
import { parseFen, legalMoves, applyMove, sanOf } from './san.js';
import { normalizeLang, pieceName, josa } from './i18n.js';

export const THREAT_ALERTS_KEY = 'chessmate.threatAlerts';
export const DEFAULT_THREAT_ALERTS = true;
export const THREAT_PLANNER_KEY = 'chessmate.threatPlanner';
export const DEFAULT_THREAT_PLANNER = true;

const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const DIRS = {
  n: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
};
DIRS.q = DIRS.k = [...DIRS.b, ...DIRS.r];

const sqName = (f, r) => 'abcdefgh'[f] + (r + 1);
const sqXY = (s) => [s.charCodeAt(0) - 97, Number(s[1]) - 1];
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');

const defaultStorage = () => globalThis.chrome?.storage?.local;

export const normalizeThreatAlerts = (v) => (typeof v === 'boolean' ? v : DEFAULT_THREAT_ALERTS);

export async function loadThreatAlerts(storage = defaultStorage()) {
  try {
    const v = storage ? (await storage.get(THREAT_ALERTS_KEY))?.[THREAT_ALERTS_KEY] : undefined;
    return typeof v === 'boolean' ? v : DEFAULT_THREAT_ALERTS;
  } catch {
    return DEFAULT_THREAT_ALERTS;
  }
}

export async function saveThreatAlerts(enabled, storage = defaultStorage()) {
  const v = !!enabled;
  if (!storage) return v;
  try { await storage.set({ [THREAT_ALERTS_KEY]: v }); } catch { /* ignore */ }
  return v;
}

export const normalizeThreatPlanner = (v) => (typeof v === 'boolean' ? v : DEFAULT_THREAT_PLANNER);

export async function loadThreatPlanner(storage = defaultStorage()) {
  try {
    const v = storage ? (await storage.get(THREAT_PLANNER_KEY))?.[THREAT_PLANNER_KEY] : undefined;
    return typeof v === 'boolean' ? v : DEFAULT_THREAT_PLANNER;
  } catch {
    return DEFAULT_THREAT_PLANNER;
  }
}

export async function saveThreatPlanner(enabled, storage = defaultStorage()) {
  const v = !!enabled;
  if (!storage) return v;
  try { await storage.set({ [THREAT_PLANNER_KEY]: v }); } catch { /* ignore */ }
  return v;
}

function attacks(board, f, r, p) {
  const t = p.toLowerCase();
  const out = [];
  if (t === 'p') {
    const dr = colorOf(p) === 'w' ? 1 : -1;
    for (const df of [-1, 1]) {
      const x = f + df, y = r + dr;
      if (x >= 0 && x < 8 && y >= 0 && y < 8) out.push([x, y]);
    }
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
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      if (board[r][f] === want) return [f, r];
    }
  }
  return null;
}

function squareAttackers(board, tx, ty, byColor) {
  const out = [];
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (!p || colorOf(p) !== byColor) continue;
      if (attacks(board, f, r, p).some(([x, y]) => x === tx && y === ty)) {
        out.push({ f, r, sq: sqName(f, r), type: p.toLowerCase(), piece: p });
      }
    }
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
  if (!k) return false;
  return isAttacked(board, k[0], k[1], color === 'w' ? 'b' : 'w');
}

function boardToPlacement(board) {
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let s = '', empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (!p) empty++;
      else {
        if (empty) { s += empty; empty = 0; }
        s += p;
      }
    }
    rows.push(s + (empty || ''));
  }
  return rows.join('/');
}

function applyBoardMove(board, color, uci) {
  const f1 = uci.charCodeAt(0) - 97;
  const r1 = Number(uci[1]) - 1;
  const f2 = uci.charCodeAt(2) - 97;
  const r2 = Number(uci[3]) - 1;
  const promo = uci[4] || null;
  const p = board[r1]?.[f1];
  if (!p) return null;
  const b = board.map((row) => row.slice());
  const t = p.toLowerCase();
  if (t === 'p' && f1 !== f2 && !b[r2][f2]) b[r1][f2] = null;
  b[r2][f2] = promo ? (color === 'w' ? promo.toUpperCase() : promo.toLowerCase()) : p;
  b[r1][f1] = null;
  if (t === 'k' && Math.abs(f2 - f1) === 2) {
    const rf = f2 > f1 ? 7 : 0;
    b[r2][f2 > f1 ? 5 : 3] = b[r2][rf];
    b[r2][rf] = null;
  }
  return b;
}

function parseLastOppTo(lastOppMove) {
  if (!lastOppMove) return null;
  if (typeof lastOppMove === 'string') {
    const m = /^[a-h][1-8]([a-h][1-8])[qrbn]?$/i.exec(lastOppMove.trim());
    return m ? m[1].toLowerCase() : null;
  }
  if (typeof lastOppMove === 'object' && typeof lastOppMove.to === 'string') {
    const m = /^([a-h][1-8])$/i.exec(lastOppMove.to.trim());
    return m ? m[1].toLowerCase() : null;
  }
  return null;
}

/**
 * Pure, 0ms, deterministic detector for immediate opponent threats on the side-to-move's turn.
 * Returns an array of up to `max` threat objects sorted by urgency, or [] on safe/invalid positions.
 */
export function detectOpponentThreats(fen, opts = {}) {
  try {
    if (typeof fen !== 'string') return [];
    const parts = fen.trim().split(/\s+/);
    if (parts[1] && parts[1] !== 'w' && parts[1] !== 'b') return [];
    const pos = parseFen(fen);
    if (!pos) return [];

    const { max = 2, lastOppMove, lang = 'en' } = opts && typeof opts === 'object' ? opts : {};
    const ko = normalizeLang(lang) === 'ko';
    const kp = (p) => pieceName(p, 'ko');
    const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 2;
    if (limit === 0) return [];

    const { board, turn: user, castling } = pos;
    const opp = user === 'w' ? 'b' : 'w';
    const userKing = findKing(board, user);
    const oppKing = findKing(board, opp);
    if (!userKing || !oppKing) return [];

    const lastTo = parseLastOppTo(lastOppMove);
    const kingSq = sqName(userKing[0], userKing[1]);

    // 1. Already in check: report check(s) directly and NEVER run null-move when already in check.
    const checkers = squareAttackers(board, userKing[0], userKing[1], opp);
    if (checkers.length > 0) {
      checkers.sort((a, b) => {
        const aLast = a.sq === lastTo ? 1 : 0;
        const bLast = b.sq === lastTo ? 1 : 0;
        if (bLast !== aLast) return bLast - aLast;
        return VALUES[b.type] - VALUES[a.type] || a.sq.localeCompare(b.sq);
      });
      const out = [];
      const seen = new Set();
      for (const c of checkers) {
        const key = `${c.sq}->${kingSq}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const piece = NAMES[c.type];
        const pieceKo = kp(piece);
        out.push({
          kind: 'check',
          from: c.sq,
          to: kingSq,
          piece,
          text: ko
            ? `체크: ${c.sq}의 ${pieceKo}${josa(pieceKo, '이/가')} 킹을 공격 중입니다.`
            : `In check: your king is attacked by the ${piece} on ${c.sq}.`,
        });
        if (out.length >= limit) break;
      }
      return out;
    }

    // 2. Null-move setup: flip side-to-move to opponent and clear en passant target.
    const flippedFen = `${boardToPlacement(board)} ${opp} ${castling || '-'} - 0 1`;
    const oppMoves = legalMoves(flippedFen);
    if (!oppMoves.length) return [];

    // Deduplicate moves by (from, to) while keeping the best promotion ('q' first) for capture/mate checks.
    const promoRank = { q: 4, r: 3, b: 2, n: 1, '': 0 };
    const uniqueMovesByPair = new Map();
    for (const uci of oppMoves) {
      const pair = `${uci.slice(0, 2)}->${uci.slice(2, 4)}`;
      const pr = promoRank[uci[4] || ''] ?? 0;
      const prev = uniqueMovesByPair.get(pair);
      if (!prev || pr > prev.pr) uniqueMovesByPair.set(pair, { uci, pr });
    }

    // 3. Mate-in-1 threats (check all legal moves so underpromotion mates like =N# aren't missed; only test replies on checks).
    const mateByPair = new Map();
    for (const uci of oppMoves) {
      const afterBoard = applyBoardMove(board, opp, uci);
      if (!afterBoard || !inCheck(afterBoard, user)) continue;
      const nextFen = applyMove(flippedFen, uci);
      if (!nextFen || legalMoves(nextFen).length > 0) continue;
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const pair = `${from}->${to}`;
      const pr = promoRank[uci[4] || ''] ?? 0;
      const prev = mateByPair.get(pair);
      if (prev && prev.pr >= pr) continue;
      const rawSan = sanOf(flippedFen, uci) || uci;
      const san = rawSan.replace(/[+#]$/, '') + '#';
      mateByPair.set(pair, {
        pr,
        threat: {
          kind: 'mate',
          from,
          to,
          san,
          text: ko
            ? `위협: ${san}(${to}) 메이트가 있습니다.`
            : `Threat: mate on ${to} with ${san}.`,
        },
      });
    }
    const mateThreats = [...mateByPair.values()].map((x) => x.threat);
    mateThreats.sort((a, b) => {
      const aLast = a.from === lastTo ? 1 : 0;
      const bLast = b.from === lastTo ? 1 : 0;
      if (bLast !== aLast) return bLast - aLast;
      return a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
    });

    // Helper: memoized check of whether user has ANY legal recapture on `to` after opponent plays `uci`.
    const defendedMemo = new Map();
    const isDefended = (uci) => {
      const pair = `${uci.slice(0, 2)}->${uci.slice(2, 4)}`;
      if (defendedMemo.has(pair)) return defendedMemo.get(pair);
      const to = uci.slice(2, 4);
      const afterCap = applyMove(flippedFen, uci);
      const defended = afterCap ? legalMoves(afterCap).some((reply) => reply.slice(2, 4) === to) : true;
      defendedMemo.set(pair, defended);
      return defended;
    };

    // Group opponent's legal captures against user's non-king pieces by attacker square `from`.
    const captures = [];
    const capturesByFrom = new Map();
    for (const { uci } of uniqueMovesByPair.values()) {
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const [fx, fy] = sqXY(from);
      const [tx, ty] = sqXY(to);
      const attackerCh = board[fy][fx];
      const targetCh = board[ty][tx];
      if (!attackerCh || !targetCh || colorOf(attackerCh) !== opp || colorOf(targetCh) !== user) continue;
      const attackerType = attackerCh.toLowerCase();
      const targetType = targetCh.toLowerCase();
      if (targetType === 'k') continue;
      const cap = { uci, from, to, attackerType, targetType, attackerVal: VALUES[attackerType], targetVal: VALUES[targetType] };
      captures.push(cap);
      if (!capturesByFrom.has(from)) capturesByFrom.set(from, []);
      capturesByFrom.get(from).push(cap);
    }

    // 4. Active forks: opponent piece legally attacking >= 2 user pieces that are higher-value than attacker OR undefended.
    const mateFroms = new Set(mateThreats.map((m) => m.from));
    const mateTos = new Set(mateThreats.map((m) => m.to));
    const forkThreats = [];
    for (const [from, caps] of capturesByFrom.entries()) {
      if (mateFroms.has(from) || caps.length < 2) continue;
      const qualifying = [];
      for (const c of caps) {
        const higherValue = c.attackerType !== 'k' && c.targetVal > c.attackerVal;
        const defended = isDefended(c.uci);
        if (higherValue || !defended) {
          qualifying.push({ ...c, defended });
        }
      }
      if (qualifying.length < 2) continue;
      qualifying.sort((a, b) => {
        if (b.targetVal !== a.targetVal) return b.targetVal - a.targetVal;
        if (a.defended !== b.defended) return a.defended ? 1 : -1;
        return a.to.localeCompare(b.to);
      });
      const top = qualifying[0];
      const second = qualifying[1];
      const attackerName = NAMES[top.attackerType];
      const p1 = NAMES[top.targetType];
      const p2 = NAMES[second.targetType];
      const atkKo = kp(attackerName), kp1 = kp(p1), kp2 = kp(p2);
      forkThreats.push({
        kind: 'fork',
        from,
        to: top.to,
        targets: qualifying.map((q) => q.to),
        attacker: attackerName,
        _score: top.targetVal + second.targetVal,
        _topVal: top.targetVal,
        _attackerVal: top.attackerVal,
        text: ko
          ? (kp1 === kp2
            ? `위협: ${from}의 ${atkKo}${josa(atkKo, '이/가')} ${kp1} 둘을 포크합니다.`
            : `위협: ${from}의 ${atkKo}${josa(atkKo, '이/가')} ${kp1}${josa(kp1, '과/와')} ${kp2}${josa(kp2, '을/를')} 포크합니다.`)
          : `Threat: ${attackerName} on ${from} forks your ${p1} and ${p2}.`,
      });
    }
    forkThreats.sort((a, b) => {
      const aLast = a.from === lastTo ? 1 : 0;
      const bLast = b.from === lastTo ? 1 : 0;
      if (bLast !== aLast) return bLast - aLast;
      if (b._score !== a._score) return b._score - a._score;
      if (a._attackerVal !== b._attackerVal) return a._attackerVal - b._attackerVal;
      return a.from.localeCompare(b.from);
    });

    // 5. Hanging pieces / winning captures (exclude equal/losing trades against defended pieces & squares already threatened by mate).
    const captureThreats = [];
    for (const c of captures) {
      if (mateTos.has(c.to)) continue;
      const higherValue = c.attackerType !== 'k' && c.targetVal > c.attackerVal;
      const defended = isDefended(c.uci);
      if (defended && !higherValue) continue;
      const attackerName = NAMES[c.attackerType];
      const targetName = NAMES[c.targetType];
      const atkKo = kp(attackerName), tgtKo = kp(targetName);
      const san = sanOf(flippedFen, c.uci) || c.uci;
      captureThreats.push({
        kind: defended ? 'capture' : 'hanging',
        from: c.from,
        to: c.to,
        san,
        attacker: attackerName,
        target: targetName,
        defended,
        _targetVal: c.targetVal,
        _attackerVal: c.attackerVal,
        text: ko
          ? (defended
            ? `위협: ${c.from}의 ${atkKo}${josa(atkKo, '이/가')} ${c.to}의 ${tgtKo}${josa(tgtKo, '을/를')} 노립니다.`
            : `위협: ${c.from}의 ${atkKo}${josa(atkKo, '이/가')} ${c.to}의 무방비 ${tgtKo}${josa(tgtKo, '을/를')} 공격합니다.`)
          : (defended
            ? `Threat: ${attackerName} on ${c.from} threatens your ${targetName} on ${c.to}.`
            : `Threat: ${attackerName} on ${c.from} attacks your undefended ${targetName} on ${c.to}.`),
      });
    }
    captureThreats.sort((a, b) => {
      if (b._targetVal !== a._targetVal) return b._targetVal - a._targetVal;
      const aLast = a.from === lastTo ? 1 : 0;
      const bLast = b.from === lastTo ? 1 : 0;
      if (bLast !== aLast) return bLast - aLast;
      if (a.defended !== b.defended) return a.defended ? 1 : -1;
      if (a._attackerVal !== b._attackerVal) return a._attackerVal - b._attackerVal;
      return a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
    });

    // 6. Merge in priority order (mate > fork > hanging/capture), deduplicating by (from, to) & fork-covered pairs.
    const out = [];
    const seenPairs = new Set();
    const pushIfNew = (item) => {
      const pair = `${item.from}->${item.to}`;
      if (seenPairs.has(pair)) return;
      seenPairs.add(pair);
      if (item.kind === 'fork' && Array.isArray(item.targets)) {
        for (const t of item.targets) seenPairs.add(`${item.from}->${t}`);
      }
      const clean = { ...item };
      delete clean._score;
      delete clean._topVal;
      delete clean._attackerVal;
      delete clean._targetVal;
      out.push(clean);
    };

    for (const m of mateThreats) {
      if (out.length >= limit) break;
      pushIfNew(m);
    }
    for (const f of forkThreats) {
      if (out.length >= limit) break;
      pushIfNew(f);
    }
    for (const c of captureThreats) {
      if (out.length >= limit) break;
      pushIfNew(c);
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeMoveUci(move) {
  if (!move) return null;
  const raw = typeof move === 'string'
    ? move.trim()
    : (typeof move === 'object' ? `${move.from || ''}${move.to || ''}${move.promotion || ''}`.trim() : '');
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(raw);
  return m ? (m[1].toLowerCase() + m[2].toLowerCase() + (m[3] ? m[3].toLowerCase() : '')) : null;
}

function applyKnownMoveFen(board, turn, castling, uci) {
  const f1 = uci.charCodeAt(0) - 97;
  const r1 = Number(uci[1]) - 1;
  const f2 = uci.charCodeAt(2) - 97;
  const r2 = Number(uci[3]) - 1;
  const piece = board[r1]?.[f1];
  if (!piece) return null;
  const nextBoard = applyBoardMove(board, turn, uci);
  if (!nextBoard) return null;
  let rights = !castling || castling === '-' ? '' : castling;
  if (rights) {
    const drop = (c) => { rights = rights.replace(c, ''); };
    if (piece === 'K') { drop('K'); drop('Q'); }
    else if (piece === 'k') { drop('k'); drop('q'); }
    const fromSq = uci.slice(0, 2);
    const toSq = uci.slice(2, 4);
    for (const [s, c] of [['a1', 'Q'], ['h1', 'K'], ['a8', 'q'], ['h8', 'k']]) {
      if (fromSq === s || toSq === s) drop(c);
    }
  }
  const epSq = piece.toLowerCase() === 'p' && Math.abs(r2 - r1) === 2 ? sqName(f1, (r1 + r2) / 2) : '-';
  return `${boardToPlacement(nextBoard)} ${turn === 'w' ? 'b' : 'w'} ${rights || '-'} ${epSq} 0 1`;
}

function hasAnyLegalReply(board, color, ep = '-') {
  const enemy = color === 'w' ? 'b' : 'w';
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (!p || colorOf(p) !== color) continue;
      const t = p.toLowerCase();
      if (t === 'p') {
        const dr = color === 'w' ? 1 : -1;
        for (const [x, y] of attacks(board, f, r, p)) {
          const epCap = !board[y][x] && sqName(x, y) === ep && y === (color === 'w' ? 5 : 2);
          if ((board[y][x] && colorOf(board[y][x]) === enemy) || epCap) {
            const b = board.map((row) => row.slice());
            b[y][x] = p; b[r][f] = null;
            if (epCap) b[r][x] = null;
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

function canLegallyRecapture(board, tx, ty, defenderColor) {
  const defs = squareAttackers(board, tx, ty, defenderColor);
  if (!defs.length) return false;
  for (const d of defs) {
    const b = board.map((row) => row.slice());
    b[ty][tx] = b[d.r][d.f];
    b[d.r][d.f] = null;
    if (!inCheck(b, defenderColor)) return true;
  }
  return false;
}

const SEE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 1000 };

function seeCaptureOnSquare(board, fx, fy, opp, oppMoveUci) {
  const f1 = oppMoveUci.charCodeAt(0) - 97;
  const r1 = Number(oppMoveUci[1]) - 1;
  const tx = oppMoveUci.charCodeAt(2) - 97;
  const ty = Number(oppMoveUci[3]) - 1;
  const victimCh = board[fy]?.[fx];
  const oppCh = board[r1]?.[f1];
  if (!victimCh || !oppCh) return -1;

  const promo = oppMoveUci[4] ? oppMoveUci[4].toLowerCase() : null;
  const promoBonus = promo ? ((SEE_VALUES[promo] ?? 0) - SEE_VALUES.p) : 0;
  const gains = [(SEE_VALUES[victimCh.toLowerCase()] ?? 0) + promoBonus];
  let placedVal = promo ? (SEE_VALUES[promo] ?? 0) : (SEE_VALUES[oppCh.toLowerCase()] ?? 0);
  let b = applyBoardMove(board, opp, oppMoveUci);
  if (!b) return -1;

  let side = opp === 'w' ? 'b' : 'w';
  for (let depth = 1; depth < 32; depth++) {
    if (placedVal >= SEE_VALUES.k) break;
    const atts = squareAttackers(b, tx, ty, side)
      .sort((a, c) => (SEE_VALUES[a.type] ?? 0) - (SEE_VALUES[c.type] ?? 0));
    let bestAtt = null;
    let nextB = null;
    for (const att of atts) {
      const cand = b.map((row) => row.slice());
      const attPromoting = att.type === 'p' && ty === (side === 'w' ? 7 : 0);
      cand[ty][tx] = attPromoting ? (side === 'w' ? 'Q' : 'q') : cand[att.r][att.f];
      cand[att.r][att.f] = null;
      if (!inCheck(cand, side)) {
        bestAtt = att;
        nextB = cand;
        break;
      }
    }
    if (!bestAtt) break;
    const attPromoting = bestAtt.type === 'p' && ty === (side === 'w' ? 7 : 0);
    const attPromoGain = attPromoting ? (SEE_VALUES.q - SEE_VALUES.p) : 0;
    gains.push(placedVal + attPromoGain - gains[depth - 1]);
    placedVal = attPromoting ? SEE_VALUES.q : (SEE_VALUES[bestAtt.type] ?? 0);
    b = nextB;
    side = side === 'w' ? 'b' : 'w';
  }
  for (let k = gains.length - 1; k >= 1; k--) {
    gains[k - 1] = -Math.max(-gains[k - 1], gains[k]);
  }
  return gains[0];
}

/**
 * Pure, 0ms, deterministic detector for concrete future threats planted by proposing `move` in `fen`.
 * Returns up to `max` newly created threat objects (mate > fork > hanging/capture), or [] on safe/checkmate/invalid input.
 */
export function detectPlantedThreats(fen, move, opts = {}) {
  try {
    if (typeof fen !== 'string') return [];
    const parts = fen.trim().split(/\s+/);
    if (parts[1] && parts[1] !== 'w' && parts[1] !== 'b') return [];
    const pos = parseFen(fen);
    if (!pos) return [];

    const { max = 2, pv, lang = 'en' } = opts && typeof opts === 'object' ? opts : {};
    const ko = normalizeLang(lang) === 'ko';
    const kp = (p) => pieceName(p, 'ko');
    const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 2;
    if (limit === 0) return [];

    const uci = normalizeMoveUci(move);
    if (!uci) return [];

    const f0 = uci.charCodeAt(0) - 97;
    const r0 = Number(uci[1]) - 1;
    const r1 = Number(uci[3]) - 1;
    const movedCh = pos.board[r0]?.[f0];
    if (!movedCh || colorOf(movedCh) !== pos.turn) return [];
    const promoting = movedCh.toLowerCase() === 'p' && (r1 === 7 || r1 === 0);
    const promo = promoting ? (uci[4] || 'q').toLowerCase() : null;
    if (!promoting && uci[4]) return [];
    const legalUci = uci.slice(0, 4) + (promo || '');

    const beforeMoves = legalMoves(fen);
    if (!beforeMoves.includes(legalUci)) return [];
    const afterFen = applyKnownMoveFen(pos.board, pos.turn, pos.castling, legalUci);
    if (!afterFen) return [];
    const afterPos = parseFen(afterFen);
    if (!afterPos) return [];

    const user = pos.turn;
    const opp = user === 'w' ? 'b' : 'w';
    const { board: afterBoard, castling: afterCastling, ep: afterEp } = afterPos;
    if (!findKing(afterBoard, user) || !findKing(afterBoard, opp)) return [];

    // Immediate checkmate (or stalemate) leaves zero opponent replies -> no future threat needed.
    if (!hasAnyLegalReply(afterBoard, opp, afterEp)) return [];

    const moveFrom = legalUci.slice(0, 2);
    const moveTo = legalUci.slice(2, 4);
    const movedTos = new Set([moveTo]);
    if (movedCh.toLowerCase() === 'k' && Math.abs(moveTo.charCodeAt(0) - moveFrom.charCodeAt(0)) === 2) {
      const rookToFile = moveTo.charCodeAt(0) > moveFrom.charCodeAt(0) ? 'f' : 'd';
      movedTos.add(rookToFile + moveTo[1]);
    }

    let pvFollow = null;
    if (Array.isArray(pv) && typeof pv[2] === 'string') {
      const pm = /^([a-h][1-8])([a-h][1-8])[qrbn]?$/i.exec(pv[2].trim());
      if (pm) pvFollow = `${pm[1].toLowerCase()}->${pm[2].toLowerCase()}`;
    }

    // Index pre-existing legal captures in `fen` (mates computed lazily only if a non-moved piece mates).
    const beforeCaptureByPair = new Map();
    const promoRank = { q: 4, r: 3, b: 2, n: 1, '': 0 };
    for (const buci of beforeMoves) {
      const bfrom = buci.slice(0, 2);
      const bto = buci.slice(2, 4);
      const [bx, by] = sqXY(bto);
      const targetCh = pos.board[by]?.[bx];
      if (targetCh && colorOf(targetCh) === opp && targetCh.toLowerCase() !== 'k') {
        const pair = `${bfrom}->${bto}`;
        const pr = promoRank[buci[4] || ''] ?? 0;
        const prev = beforeCaptureByPair.get(pair);
        if (!prev || pr > prev.pr) beforeCaptureByPair.set(pair, { uci: buci, pr });
      }
    }

    const beforeMateMemo = new Map();
    const wasMateBefore = (from, to) => {
      const pair = `${from}->${to}`;
      if (beforeMateMemo.has(pair)) return beforeMateMemo.get(pair);
      let mated = false;
      for (const buci of beforeMoves) {
        if (buci.slice(0, 2) !== from || buci.slice(2, 4) !== to) continue;
        const bAfter = applyBoardMove(pos.board, user, buci);
        if (!bAfter || !inCheck(bAfter, opp)) continue;
        if (!hasAnyLegalReply(bAfter, opp)) { mated = true; break; }
      }
      beforeMateMemo.set(pair, mated);
      return mated;
    };

    const oppAlreadyInCheck = inCheck(afterBoard, opp);
    const nullFen = `${boardToPlacement(afterBoard)} ${user} ${afterCastling || '-'} - 0 1`;
    const nullMoves = legalMoves(nullFen);
    if (!nullMoves.length) return [];

    const uniqueMovesByPair = new Map();
    for (const nuci of nullMoves) {
      const nfrom = nuci.slice(0, 2);
      const nto = nuci.slice(2, 4);
      const [nx, ny] = sqXY(nto);
      if (afterBoard[ny]?.[nx]?.toLowerCase() === 'k') continue;
      const pair = `${nfrom}->${nto}`;
      const pr = promoRank[nuci[4] || ''] ?? 0;
      const prev = uniqueMovesByPair.get(pair);
      if (!prev || pr > prev.pr) uniqueMovesByPair.set(pair, { uci: nuci, pr });
    }

    // 1. Planted mate-in-1 threats (skipped if move itself gave check, as opponent must answer check immediately).
    const mateByPair = new Map();
    if (!oppAlreadyInCheck) {
      for (const nuci of nullMoves) {
        const from = nuci.slice(0, 2);
        const to = nuci.slice(2, 4);
        const [tx, ty] = sqXY(to);
        if (afterBoard[ty]?.[tx]?.toLowerCase() === 'k') continue;
        const pair = `${from}->${to}`;
        const nextBoard = applyBoardMove(afterBoard, user, nuci);
        if (!nextBoard || !inCheck(nextBoard, opp)) continue;
        if (hasAnyLegalReply(nextBoard, opp)) continue;
        if (!movedTos.has(from) && wasMateBefore(from, to)) continue;
        const pr = promoRank[nuci[4] || ''] ?? 0;
        const prev = mateByPair.get(pair);
        if (prev && prev.pr >= pr) continue;
        const rawSan = sanOf(nullFen, nuci) || nuci;
        const san = rawSan.replace(/[+#]$/, '') + '#';
        mateByPair.set(pair, {
          pr,
          threat: {
            kind: 'mate',
            from,
            to,
            san,
            _fromMoved: movedTos.has(from) ? 1 : 0,
            _pvMatch: pvFollow === pair ? 1 : 0,
            text: ko ? `노림수: ${san}(${to}) 메이트 위협.` : `Plants mate on ${to} with ${san}.`,
          },
        });
      }
    }
    let oppCapsByTarget = null;
    const getOppCapsOn = (sq) => {
      if (!oppCapsByTarget) {
        oppCapsByTarget = new Map();
        for (const ouci of legalMoves(afterFen)) {
          const of1 = ouci.charCodeAt(0) - 97;
          const or1 = Number(ouci[1]) - 1;
          const oppCh = afterBoard[or1]?.[of1];
          if (!oppCh) continue;
          const dest = ouci.slice(2, 4);
          const [dx, dy] = sqXY(dest);
          const capSq = (oppCh.toLowerCase() === 'p' && dest === afterEp && !afterBoard[dy]?.[dx])
            ? (dest[0] + ouci[1])
            : dest;
          const [cx, cy] = sqXY(capSq);
          if (afterBoard[cy]?.[cx] && colorOf(afterBoard[cy][cx]) === user) {
            if (!oppCapsByTarget.has(capSq)) oppCapsByTarget.set(capSq, []);
            oppCapsByTarget.get(capSq).push(ouci);
          }
        }
      }
      return oppCapsByTarget.get(sq) || [];
    };

    const isWinningOrNeutralOppCapture = (from, ouci) => {
      const [fx, fy] = sqXY(from);
      const attackerCh = afterBoard[fy]?.[fx];
      if (!attackerCh) return false;
      const attackerVal = VALUES[attackerCh.toLowerCase()] ?? 0;
      const [ox, oy] = sqXY(ouci.slice(0, 2));
      const oppType = afterBoard[oy]?.[ox]?.toLowerCase();
      if (!oppType) return false;
      if (oppType !== 'k' && fy !== 0 && fy !== 7 && (VALUES[oppType] ?? 0) <= attackerVal) return true;
      return seeCaptureOnSquare(afterBoard, fx, fy, opp, ouci) >= 0;
    };

    const enPriseMemo = new Map();
    const isAttackerEnPrise = (from) => {
      if (enPriseMemo.has(from)) return enPriseMemo.get(from);
      const enPrise = getOppCapsOn(from).some((ouci) => isWinningOrNeutralOppCapture(from, ouci));
      enPriseMemo.set(from, enPrise);
      return enPrise;
    };

    const isMatePreventedByCapture = (m, allMateThreats) => {
      const targetSqs = new Set([m.from, ...movedTos]);
      const otherMatePairs = new Set();
      for (const om of allMateThreats) {
        if (om.from !== m.from) otherMatePairs.add(`${om.from}->${om.to}`);
      }
      for (const sq of targetSqs) {
        for (const ouci of getOppCapsOn(sq)) {
          if (!isWinningOrNeutralOppCapture(sq, ouci)) continue;
          const afterOppCapFen = applyKnownMoveFen(afterBoard, opp, afterCastling, ouci);
          const nextPos = afterOppCapFen ? parseFen(afterOppCapFen) : null;
          if (!nextPos) continue;
          let mateStillForced = false;
          for (const ruci of legalMoves(afterOppCapFen)) {
            const rpair = `${ruci.slice(0, 2)}->${ruci.slice(2, 4)}`;
            if (otherMatePairs.has(rpair)) continue;
            const b3 = applyBoardMove(nextPos.board, user, ruci);
            if (!b3 || !inCheck(b3, opp)) continue;
            const rf1 = ruci.charCodeAt(0) - 97;
            const rr1 = Number(ruci[1]) - 1;
            const rr2 = Number(ruci[3]) - 1;
            const ep3 = nextPos.board[rr1]?.[rf1]?.toLowerCase() === 'p' && Math.abs(rr2 - rr1) === 2
              ? sqName(rf1, (rr1 + rr2) / 2)
              : '-';
            if (!hasAnyLegalReply(b3, opp, ep3)) {
              mateStillForced = true;
              break;
            }
          }
          if (!mateStillForced) return true;
        }
      }
      return false;
    };

    const rawMateThreats = [...mateByPair.values()].map((x) => x.threat);
    const suppressedMatePairs = new Set();
    const mateThreats = rawMateThreats.filter((m) => {
      if (!isMatePreventedByCapture(m, rawMateThreats)) return true;
      suppressedMatePairs.add(`${m.from}->${m.to}`);
      return false;
    });
    mateThreats.sort((a, b) => {
      if (b._fromMoved !== a._fromMoved) return b._fromMoved - a._fromMoved;
      if (b._pvMatch !== a._pvMatch) return b._pvMatch - a._pvMatch;
      return a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
    });

    const defendedMemo = new Map();
    const isDefendedAfter = (nuci) => {
      const pair = `${nuci.slice(0, 2)}->${nuci.slice(2, 4)}`;
      if (defendedMemo.has(pair)) return defendedMemo.get(pair);
      const to = nuci.slice(2, 4);
      const [tx, ty] = sqXY(to);
      const afterCapBoard = applyBoardMove(afterBoard, user, nuci);
      if (!afterCapBoard) {
        defendedMemo.set(pair, true);
        return true;
      }
      let defended;
      if (!oppAlreadyInCheck || !inCheck(afterCapBoard, opp)) {
        defended = canLegallyRecapture(afterCapBoard, tx, ty, opp);
      } else {
        const oppK = findKing(afterCapBoard, opp);
        if (!oppK) {
          defended = false;
        } else {
          const preCheckers = new Set(squareAttackers(afterCapBoard, oppK[0], oppK[1], user).map((a) => a.sq));
          defended = false;
          for (const d of squareAttackers(afterCapBoard, tx, ty, opp)) {
            const b = afterCapBoard.map((row) => row.slice());
            b[ty][tx] = b[d.r][d.f];
            b[d.r][d.f] = null;
            if (d.type === 'k') {
              if (!inCheck(b, opp)) { defended = true; break; }
            } else {
              const newCheckers = squareAttackers(b, oppK[0], oppK[1], user);
              if (!newCheckers.some((c) => !preCheckers.has(c.sq))) {
                defended = true;
                break;
              }
            }
          }
        }
      }
      defendedMemo.set(pair, defended);
      return defended;
    };

    const beforeDefendedMemo = new Map();
    const isNewThreat = (c) => {
      if (movedTos.has(c.from)) return true;
      const pair = `${c.from}->${c.to}`;
      const before = beforeCaptureByPair.get(pair);
      if (!before) return true;
      if (c.attackerType !== 'k' && c.targetVal > c.attackerVal) return false;
      let defendedBefore = beforeDefendedMemo.get(pair);
      if (defendedBefore === undefined) {
        const beforeCapBoard = applyBoardMove(pos.board, user, before.uci);
        const [tx, ty] = sqXY(c.to);
        defendedBefore = beforeCapBoard ? canLegallyRecapture(beforeCapBoard, tx, ty, opp) : true;
        beforeDefendedMemo.set(pair, defendedBefore);
      }
      return defendedBefore; // was defended before and became undefended after `move` -> newly created threat
    };

    const captures = [];
    const capturesByFrom = new Map();
    for (const { uci: nuci } of uniqueMovesByPair.values()) {
      const from = nuci.slice(0, 2);
      const to = nuci.slice(2, 4);
      const [fx, fy] = sqXY(from);
      const [tx, ty] = sqXY(to);
      const attackerCh = afterBoard[fy]?.[fx];
      const targetCh = afterBoard[ty]?.[tx];
      if (!attackerCh || !targetCh || colorOf(attackerCh) !== user || colorOf(targetCh) !== opp) continue;
      const attackerType = attackerCh.toLowerCase();
      const targetType = targetCh.toLowerCase();
      if (targetType === 'k') continue;
      const cap = {
        uci: nuci,
        from,
        to,
        attackerType,
        targetType,
        attackerVal: VALUES[attackerType],
        targetVal: VALUES[targetType],
      };
      captures.push(cap);
      if (!capturesByFrom.has(from)) capturesByFrom.set(from, []);
      capturesByFrom.get(from).push(cap);
    }

    // 2. Planted forks: moved or newly unblocked piece attacking >= 2 qualifying targets.
    const mateFroms = new Set(mateThreats.map((m) => m.from));
    const mateTos = new Set(mateThreats.map((m) => m.to));
    const forkThreats = [];
    for (const [from, caps] of capturesByFrom.entries()) {
      if (mateFroms.has(from) || caps.length < 2) continue;
      if (isAttackerEnPrise(from)) continue;
      const fromMoved = movedTos.has(from);
      if (!fromMoved && !caps.some((c) => isNewThreat(c))) continue;
      const qualifying = [];
      for (const c of caps) {
        if (suppressedMatePairs.has(`${c.from}->${c.to}`)) continue;
        const higherValue = c.attackerType !== 'k' && c.targetVal > c.attackerVal;
        const defended = isDefendedAfter(c.uci);
        if (higherValue || !defended) {
          qualifying.push({ ...c, defended, isNew: isNewThreat(c) });
        }
      }
      if (qualifying.length < 2) continue;
      if (!fromMoved && !qualifying.some((q) => q.isNew)) continue;
      qualifying.sort((a, b) => {
        if (b.targetVal !== a.targetVal) return b.targetVal - a.targetVal;
        if (a.defended !== b.defended) return a.defended ? 1 : -1;
        return a.to.localeCompare(b.to);
      });
      const top = qualifying[0];
      const second = qualifying[1];
      const attackerName = NAMES[top.attackerType];
      const p1 = NAMES[top.targetType];
      const p2 = NAMES[second.targetType];
      const kp1 = kp(p1), kp2 = kp(p2);
      forkThreats.push({
        kind: 'fork',
        from,
        to: top.to,
        targets: qualifying.map((q) => q.to),
        attacker: attackerName,
        _score: top.targetVal + second.targetVal,
        _attackerVal: top.attackerVal,
        _fromMoved: fromMoved ? 1 : 0,
        _pvMatch: qualifying.some((q) => pvFollow === `${from}->${q.to}`) ? 1 : 0,
        text: ko
          ? (kp1 === kp2 ? `노림수: ${kp1} 둘에 대한 포크 위협.` : `노림수: ${kp1}${josa(kp1, '과/와')} ${kp2} 포크 위협.`)
          : `Plants a fork on ${p1} and ${p2}.`,
      });
    }
    forkThreats.sort((a, b) => {
      if (b._fromMoved !== a._fromMoved) return b._fromMoved - a._fromMoved;
      if (b._score !== a._score) return b._score - a._score;
      if (b._pvMatch !== a._pvMatch) return b._pvMatch - a._pvMatch;
      if (a._attackerVal !== b._attackerVal) return a._attackerVal - b._attackerVal;
      return a.from.localeCompare(b.from);
    });

    // 3. Planted captures / discovered attacks (exclude pre-existing threats and equal/losing defended trades).
    const captureThreats = [];
    for (const c of captures) {
      if (mateTos.has(c.to) || suppressedMatePairs.has(`${c.from}->${c.to}`)) continue;
      if (isAttackerEnPrise(c.from)) continue;
      const higherValue = c.attackerType !== 'k' && c.targetVal > c.attackerVal;
      if (!movedTos.has(c.from) && beforeCaptureByPair.has(`${c.from}->${c.to}`) && higherValue) continue;
      const defended = isDefendedAfter(c.uci);
      if (defended && !higherValue) continue;
      if (!isNewThreat(c)) continue;
      const attackerName = NAMES[c.attackerType];
      const targetName = NAMES[c.targetType];
      const tgtKo = kp(targetName);
      const san = sanOf(nullFen, c.uci) || c.uci;
      captureThreats.push({
        kind: defended ? 'capture' : 'hanging',
        from: c.from,
        to: c.to,
        san,
        attacker: attackerName,
        target: targetName,
        defended,
        _targetVal: c.targetVal,
        _attackerVal: c.attackerVal,
        _fromMoved: movedTos.has(c.from) ? 1 : 0,
        _pvMatch: pvFollow === `${c.from}->${c.to}` ? 1 : 0,
        text: ko
          ? (defended ? `노림수: ${c.to}의 ${tgtKo} 압박.` : `노림수: ${c.to}의 무방비 ${tgtKo} 공격.`)
          : (defended ? `Targets the ${targetName} on ${c.to}.` : `Threatens the undefended ${targetName} on ${c.to}.`),
      });
    }
    captureThreats.sort((a, b) => {
      if (b._targetVal !== a._targetVal) return b._targetVal - a._targetVal;
      if (a.defended !== b.defended) return a.defended ? 1 : -1;
      if (b._fromMoved !== a._fromMoved) return b._fromMoved - a._fromMoved;
      if (b._pvMatch !== a._pvMatch) return b._pvMatch - a._pvMatch;
      if (a._attackerVal !== b._attackerVal) return a._attackerVal - b._attackerVal;
      return a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
    });

    const out = [];
    const seenPairs = new Set();
    const pushIfNew = (item) => {
      const pair = `${item.from}->${item.to}`;
      if (seenPairs.has(pair)) return;
      seenPairs.add(pair);
      if (item.kind === 'fork' && Array.isArray(item.targets)) {
        for (const t of item.targets) seenPairs.add(`${item.from}->${t}`);
      }
      const clean = { ...item };
      delete clean._score;
      delete clean._attackerVal;
      delete clean._targetVal;
      delete clean._fromMoved;
      delete clean._pvMatch;
      out.push(clean);
    };

    for (const m of mateThreats) {
      if (out.length >= limit) break;
      pushIfNew(m);
    }
    for (const f of forkThreats) {
      if (out.length >= limit) break;
      pushIfNew(f);
    }
    for (const c of captureThreats) {
      if (out.length >= limit) break;
      pushIfNew(c);
    }
    return out;
  } catch {
    return [];
  }
}
