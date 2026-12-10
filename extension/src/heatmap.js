// Board Temperature Heatmap (M7.12 / issue #101):
// Pure, deterministic, 0ms, 0-Stockfish, 100% spoiler-safe board-geometry analyzer that highlights
// the top 3-4 hottest squares to protect (Tier 1) or occupy/contest (Tier 2).
import { parseFen } from './san.js';

export const HEATMAP_KEY = 'chessmate.boardHeatmap';
export const DEFAULT_HEATMAP_ENABLED = true;
export const HEATMAP_MAX_SQUARES = 4;

const FILES = 'abcdefgh';
const PIECE_VALUES = Object.freeze({ p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 });
const DIRS_K = [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
const DIRS = Object.freeze({
  n: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  k: DIRS_K,
  q: DIRS_K,
});

const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');
const sqName = (f, r) => FILES[f] + (r + 1);
const round2 = (n) => Math.round(n * 100) / 100;
const defaultStorage = () => globalThis.chrome?.storage?.local;

export function normalizeHeatmapEnabled(v) {
  return typeof v === 'boolean' ? v : DEFAULT_HEATMAP_ENABLED;
}

export async function loadHeatmapEnabled(storage = defaultStorage()) {
  try {
    const v = storage ? (await storage.get(HEATMAP_KEY))?.[HEATMAP_KEY] : undefined;
    return normalizeHeatmapEnabled(v);
  } catch {
    return DEFAULT_HEATMAP_ENABLED;
  }
}

export async function saveHeatmapEnabled(enabled, storage = defaultStorage()) {
  const v = !!enabled;
  if (!storage) return v;
  try {
    await storage.set({ [HEATMAP_KEY]: v });
  } catch { /* ignore: setting still applies for this session */ }
  return v;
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

function computePins(board, color) {
  const pins = new Map();
  const k = findKing(board, color);
  if (!k) return pins;
  const [kf, kr] = k;
  const enemy = color === 'w' ? 'b' : 'w';
  for (const [df, dr] of DIRS.k) {
    const isDiag = df !== 0 && dr !== 0;
    let x = kf + df;
    let y = kr + dr;
    let pinnedSq = null;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = board[y][x];
      if (p) {
        if (colorOf(p) === color) {
          if (pinnedSq !== null) break;
          pinnedSq = x + y * 8;
        } else {
          if (pinnedSq === null) break;
          const t = p.toLowerCase();
          if (t === 'q' || (isDiag ? t === 'b' : t === 'r')) {
            pins.set(pinnedSq, { df, dr });
          }
          break;
        }
      }
      x += df;
      y += dr;
    }
  }
  return pins;
}

function buildAttackGrid(board, color, pins) {
  const grid = Array.from({ length: 64 }, () => []);
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (!p || colorOf(p) !== color) continue;
      const t = p.toLowerCase();
      const val = PIECE_VALUES[t];
      const pin = pins.get(f + r * 8) || null;
      const allowTarget = (tx, ty) => !pin || (tx - f) * pin.dr === (ty - r) * pin.df;

      if (t === 'p') {
        const dr = color === 'w' ? 1 : -1;
        for (const df of [-1, 1]) {
          const x = f + df;
          const y = r + dr;
          if (x >= 0 && x < 8 && y >= 0 && y < 8 && allowTarget(x, y)) {
            grid[x + y * 8].push({ f, r, type: t, val });
          }
        }
        continue;
      }

      const slide = t === 'b' || t === 'r' || t === 'q';
      for (const [df, dr] of DIRS[t]) {
        let x = f + df;
        let y = r + dr;
        while (x >= 0 && x < 8 && y >= 0 && y < 8) {
          if (allowTarget(x, y)) {
            grid[x + y * 8].push({ f, r, type: t, val });
          }
          if (!slide || board[y][x]) break;
          x += df;
          y += dr;
        }
      }
    }
  }
  return grid;
}

function canEnemyPawnAttackSquare(board, f, r, uColor) {
  const enemyPawn = uColor === 'w' ? 'p' : 'P';
  for (const af of [f - 1, f + 1]) {
    if (af < 0 || af > 7) continue;
    if (uColor === 'w') {
      for (let pr = r + 1; pr < 8; pr++) {
        if (board[pr][af] === enemyPawn) return true;
      }
    } else {
      for (let pr = r - 1; pr >= 0; pr--) {
        if (board[pr][af] === enemyPawn) return true;
      }
    }
  }
  return false;
}

function hasFriendlyPawnSupport(board, f, r, uColor) {
  const myPawn = uColor === 'w' ? 'P' : 'p';
  const pr = uColor === 'w' ? r - 1 : r + 1;
  if (pr < 0 || pr > 7) return false;
  return (f > 0 && board[pr][f - 1] === myPawn) || (f < 7 && board[pr][f + 1] === myPawn);
}

/**
 * Pure, deterministic, 0ms, spoiler-safe Board Temperature heatmap computation.
 * Returns up to `maxSquares` (default 4) hot/key squares sorted deterministically:
 *  - Tier 1 (`'protect'`): hanging/under-defended friendly pieces & pressured friendly king-zone squares
 *  - Tier 2 (`'occupy'`): high-tension contested center, unattackable outposts, & enemy king-zone invasions
 * Never reads engine evals/PVs and never throws on invalid/null FEN or bad userColor.
 */
export function computeBoardHeat(fen, userColor, opts = {}) {
  try {
    if (typeof fen !== 'string') return [];
    const parts = fen.trim().split(/\s+/);
    if (parts[1] && parts[1] !== 'w' && parts[1] !== 'b') return [];
    const pos = parseFen(fen);
    if (!pos) return [];

    let uColor;
    if (userColor === 'w' || userColor === 'b') uColor = userColor;
    else if (userColor === undefined) uColor = pos.turn;
    else return [];
    const oColor = uColor === 'w' ? 'b' : 'w';

    const rawMax = opts && typeof opts === 'object' ? opts.maxSquares : undefined;
    const limit = rawMax === undefined
      ? HEATMAP_MAX_SQUARES
      : (Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : 0);
    if (limit <= 0) return [];

    const { board } = pos;
    const myPins = computePins(board, uColor);
    const oppPins = computePins(board, oColor);
    const myGrid = buildAttackGrid(board, uColor, myPins);
    const oppGrid = buildAttackGrid(board, oColor, oppPins);
    const myKing = findKing(board, uColor);
    const oppKing = findKing(board, oColor);

    const protectByIdx = new Map();
    const occupyByIdx = new Map();

    const addCandidate = (map, idx, score) => {
      const prev = map.get(idx);
      if (prev === undefined || score > prev) map.set(idx, score);
    };

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const idx = f + r * 8;
        const p = board[r][f];
        const pColor = p ? colorOf(p) : null;
        const pType = p ? p.toLowerCase() : null;
        const myAtks = myGrid[idx];
        const oppAtks = oppGrid[idx];
        const myAtk = myAtks.length;
        const oppAtk = oppAtks.length;

        // ---- Tier 1: 'protect' ----
        // 1A. Friendly non-king piece under enemy attack where oppAtk > myDef OR attacked by strictly lower-value enemy piece
        if (p && pColor === uColor && pType !== 'k' && oppAtk > 0) {
          const pieceVal = PIECE_VALUES[pType];
          const minOppVal = Math.min(...oppAtks.map((a) => a.val));
          const underDefended = oppAtk > myAtk;
          const lowerAttacker = minOppVal < pieceVal;
          if (underDefended || lowerAttacker) {
            const hangingBonus = myAtk === 0 ? 12 : 0;
            let risk;
            if (myAtk === 0) risk = pieceVal;
            else if (lowerAttacker) risk = underDefended ? pieceVal : (pieceVal - minOppVal);
            else risk = pieceVal * 0.75;
            const pressureBonus = underDefended ? (oppAtk - myAtk) * 4 : 0;
            const score = round2(108 + hangingBonus + risk * 12 + pressureBonus);
            addCandidate(protectByIdx, idx, score);
          }
        }

        // 1B. Friendly King-zone squares (8-neighbor ring) under heavy enemy pressure
        if (myKing && (!p || pColor === uColor)) {
          const dfk = Math.abs(f - myKing[0]);
          const drk = Math.abs(r - myKing[1]);
          if (Math.max(dfk, drk) === 1 && oppAtk > 0) {
            const myNonKingDef = myAtks.filter((a) => a.type !== 'k').length;
            const effMyDef = p ? myAtk : myNonKingDef;
            if (oppAtk >= 2 || (oppAtk > effMyDef && (!p || effMyDef <= 1))) {
              const deficit = oppAtk > effMyDef ? (oppAtk - effMyDef) * 12 : 0;
              const emptyBonus = !p ? 8 : 0;
              const score = round2(100 + oppAtk * 14 + deficit + emptyBonus);
              addCandidate(protectByIdx, idx, score);
            }
          }
        }

        // ---- Tier 2: 'occupy' ----
        const relR = uColor === 'w' ? r : 7 - r;

        // 2A. Enemy King-zone invasion squares (ring around enemy king) with strong friendly pressure
        if (oppKing && (!p || pColor === oColor)) {
          const dfk = Math.abs(f - oppKing[0]);
          const drk = Math.abs(r - oppKing[1]);
          if (Math.max(dfk, drk) === 1 && myAtk > 0) {
            const oppNonKingDef = oppAtks.filter((a) => a.type !== 'k').length;
            const effOppDef = p ? oppAtk : oppNonKingDef;
            if (myAtk >= 2 || myAtk > effOppDef) {
              const surplus = myAtk > effOppDef ? (myAtk - effOppDef) * 6 : 0;
              const emptyBonus = !p ? 4 : 0;
              const score = Math.min(95, round2(58 + myAtk * 8 + surplus + emptyBonus));
              addCandidate(occupyByIdx, idx, score);
            }
          }
        }

        // 2B. High-tension contested central squares (d4,e4,d5,e5 + extended center c4,f4,c5,f5)
        if (f >= 2 && f <= 5 && (r === 3 || r === 4) && myAtk >= 1 && oppAtk >= 1) {
          if (myAtk + oppAtk >= 3 || p !== null) {
            const isInner = (f === 3 || f === 4) && (r === 3 || r === 4);
            const base = isInner ? 48 : 40;
            const tensionBonus = Math.min(24, (myAtk + oppAtk) * 6);
            const occupiedBonus = p !== null ? 8 : 0;
            const forwardBonus = relR === 4 ? 2 : 0;
            const score = Math.min(92, round2(base + tensionBonus + occupiedBonus + forwardBonus));
            addCandidate(occupyByIdx, idx, score);
          }
        }

        // 2C. Outpost squares in enemy territory (ranks 4-6 for White, 3-5 for Black; c..f preferred)
        //     where no enemy pawn can attack (currently or by advancing), myAtk >= 1, and empty or enemy minor/pawn
        const inEnemyBand = uColor === 'w' ? (r >= 3 && r <= 5) : (r >= 2 && r <= 4);
        const validOutpostFile = f >= 1 && f <= 6;
        const validOutpostOccupant = !p || (pColor === oColor && (pType === 'p' || pType === 'n' || pType === 'b'));
        if (inEnemyBand && validOutpostFile && validOutpostOccupant && myAtk >= 1) {
          if (!canEnemyPawnAttackSquare(board, f, r, uColor)) {
            const isCentralFile = f >= 2 && f <= 5;
            const fileBonus = isCentralFile ? 14 : 0;
            const rankBonus = relR >= 4 ? 10 : 0;
            const pawnBonus = hasFriendlyPawnSupport(board, f, r, uColor) ? 10 : 0;
            const multiAtkBonus = myAtk >= 2 ? 6 : 0;
            const score = Math.min(92, round2(42 + fileBonus + rankBonus + pawnBonus + multiAtkBonus));
            const prevOcc = occupyByIdx.get(idx);
            if (prevOcc === undefined) occupyByIdx.set(idx, score);
            else occupyByIdx.set(idx, Math.min(95, round2(Math.max(prevOcc, score) + 6)));
          }
        }
      }
    }

    const entries = [];
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const idx = f + r * 8;
        if (protectByIdx.has(idx)) {
          const score = protectByIdx.get(idx);
          const intensity = round2(Math.max(0.45, Math.min(1, (score - 80) / 140)));
          entries.push({
            square: sqName(f, r),
            file: f,
            rank: r,
            kind: 'protect',
            tier: 1,
            score,
            intensity,
          });
        } else if (occupyByIdx.has(idx)) {
          const score = occupyByIdx.get(idx);
          const intensity = round2(Math.max(0.35, Math.min(1, (score - 30) / 65)));
          entries.push({
            square: sqName(f, r),
            file: f,
            rank: r,
            kind: 'occupy',
            tier: 2,
            score,
            intensity,
          });
        }
      }
    }

    entries.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.kind !== b.kind) return a.kind === 'protect' ? -1 : 1;
      return a.square < b.square ? -1 : (a.square > b.square ? 1 : 0);
    });

    return entries.slice(0, limit);
  } catch {
    return [];
  }
}
