// Deterministic, engine-backed move explainer (issue #26).
// Pure board/tactic/principle analysis from { fen, best, pv, eval, evalCp, mate, lines, mode, idea }.
// Every returned explanation passes sanitize(): 1 punchy sentence, <= MAX_WORDS words, <= MAX_CHARS chars.

import { parseFen, moveFacts, legalMoves, applyMove } from './san.js';

export const MAX_CHARS = 180;
export const MAX_WORDS = 25; // hard cap: the 'why' is <= 25 words

const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = 'abcdefgh';
const DIRS = {
  n: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
};
DIRS.q = DIRS.k = [...DIRS.b, ...DIRS.r];

const sqName = (f, r) => FILES[f] + (r + 1);
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');

/** Plain-language aims and concise offline tips for the vibe ideas produced by modes.js (`idea` tags). */
export const IDEAS = {
  'flank-pawn': {
    aim: 'gains flank space for a later break',
    tip: 'Grab flank space to challenge the wing without giving up central control.',
  },
  'pawn-lever': {
    aim: 'challenges the enemy pawn structure with a quiet lever',
    tip: 'Push a quiet pawn lever to undermine the enemy pawn structure safely.',
  },
  'knight-rim': {
    aim: 'takes an unusual knight route toward a better square',
    tip: 'Route the knight along the rim toward an active outpost without losing ground.',
  },
  'knight-hop': {
    aim: 'takes an unexpected knight route to an active square',
    tip: 'Steer the knight onto an unexpected square to reach a stronger outpost.',
  },
  fianchetto: {
    aim: 'places the bishop on the long diagonal to eye the centre',
    tip: 'Fianchetto the bishop onto the long diagonal to pressure the centre safely.',
  },
  'rook-lift': {
    aim: 'swings the rook into play along an open rank or file',
    tip: 'Lift the rook onto an active rank to join the fight safely.',
  },
  'queen-manoeuvre': {
    aim: 'relocates the queen to a more active square',
    tip: 'Reposition the queen to an unexpected square to coordinate your attack safely.',
  },
  'king-walk': {
    aim: 'walks the king to a safer or more active square',
    tip: 'Step the king to a safer square without losing the thread of the position.',
  },
  retreat: {
    aim: 'regroups the piece to keep your position coordinated',
    tip: 'Pull the piece back to regroup and keep your whole position coordinated.',
  },
  edge: {
    aim: 'tucks the piece onto the edge where it stays surprisingly useful',
    tip: 'Slide the piece to the edge where it stays active and hard to challenge.',
  },
  // Aggressive vibe ideas
  check: {
    aim: 'delivers a forcing check to seize the attacking initiative',
    tip: 'Deliver check to force a reply and keep pressing your attack.',
  },
  promotion: {
    aim: 'promotes a pawn to unleash overwhelming attacking force',
    tip: 'Promote the pawn to launch a decisive attacking surge.',
  },
  threat: {
    aim: 'creates a direct attacking threat against an enemy piece',
    tip: 'Launch a direct threat to seize the initiative and force a concession.',
  },
  'king-attack': {
    aim: 'aims firepower directly at the enemy king zone',
    tip: 'Aim your pieces toward the enemy king to build a direct attack.',
  },
  capture: {
    aim: 'opens attacking lines with an active capture',
    tip: 'Capture actively to open attacking lines and maintain the initiative.',
  },
  'pawn-storm': {
    aim: 'storms forward with a pawn to crack open the enemy king',
    tip: 'Storm forward with your pawn to pry open lines against the enemy king.',
  },
  'pawn-break': {
    aim: 'strikes the enemy pawn chain aggressively to open lines',
    tip: 'Challenge the enemy pawn chain immediately to rip open attacking lines.',
  },
  'forward-attack': {
    aim: 'advances actively into enemy territory to build attacking pressure',
    tip: 'Push forward into enemy territory to crank up the attacking pressure.',
  },
  // Defensive vibe ideas
  'castle-safety': {
    aim: 'castles the king safely behind a protective pawn shield',
    tip: 'Castle now to tuck your king safely away from enemy threats.',
  },
  'save-piece': {
    aim: 'rescues a threatened piece to a secure square',
    tip: 'Pull your threatened piece back to safety while keeping your position solid.',
  },
  'defend-piece': {
    aim: 'reinforces a vulnerable piece or blocks an immediate threat',
    tip: 'Reinforce your vulnerable point and neutralize the immediate threat cleanly.',
  },
  'king-shelter': {
    aim: 'strengthens protective cover around your king',
    tip: 'Shore up your king shelter to keep every critical square protected.',
  },
  prophylaxis: {
    aim: 'prevents enemy threats and pins before they take shape',
    tip: 'Play a prophylactic move to shut down enemy attacking ideas early.',
  },
  'retreat-safety': {
    aim: 'withdraws an exposed piece to a well-defended square',
    tip: 'Withdraw the exposed piece to a secure square and consolidate.',
  },
  'eliminate-threat': {
    aim: 'removes a dangerous attacker near your camp',
    tip: 'Remove the dangerous attacker to relieve pressure on your position.',
  },
  // Solid vibe ideas
  'safe-development': {
    aim: 'develops a minor piece calmly onto a safe, active square',
    tip: 'Develop your minor piece smoothly onto a safe square without taking risks.',
  },
  'centre-control': {
    aim: 'stakes a low-risk positional claim in the centre',
    tip: 'Claim central space calmly to anchor your position on solid ground.',
  },
  'solid-structure': {
    aim: 'supports the centre with a sturdy pawn structure',
    tip: 'Fortify your pawn structure to keep the centre rock solid.',
  },
  'castle-solid': {
    aim: 'castles calmly to safeguard the king and connect rooks',
    tip: 'Castle smoothly to safeguard your king and connect your rooks.',
  },
  simplify: {
    aim: 'simplifies cleanly with a low-risk trade',
    tip: 'Trade cleanly to simplify the position and keep risks minimal.',
  },
  coordination: {
    aim: 'coordinates pieces calmly along safe central lines',
    tip: 'Coordinate your pieces calmly along safe central squares without overextending.',
  },
};

export const getIdea = (id) => (typeof id === 'string' && Object.hasOwn(IDEAS, id) ? IDEAS[id] : null);

export function moveStr(m) {
  if (!m) return '';
  if (typeof m === 'string') return m;
  return `${m.from || ''}${m.to || ''}${m.promotion || ''}`;
}

export function normEval(input) {
  const e = input?.eval;
  let cp = input?.evalCp ?? null, mate = input?.mate ?? null;
  if (typeof e === 'number') cp = e;
  else if (e && typeof e === 'object') { cp = e.evalCp ?? e.cp ?? cp; mate = e.mate ?? mate; }
  if (cp !== null && !Number.isFinite(cp)) cp = null;
  if (mate !== null && !Number.isFinite(mate)) mate = null;
  return { cp, mate };
}

// ---- Sanitization (1 crisp sentence, <= MAX_WORDS words, <= MAX_CHARS chars) ----
const wordCount = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const LEAD_INS = [
  /^(?:here(?:'s| is)\s+why|why|explanation|rationale|reason|principle|tip|note|answer)\s*:\s+/i,
  /^(?:it\s+is|it's)\s+(?:important|good|best|helpful|wise|useful|worth\s+noting)\s+(?:to\s+(?:note|remember)\s+)?that\s+/i,
  /^(?:it\s+is|it's)\s+(?:important|good|best|helpful|wise|useful)\s+to\s+(?!(?:your|the|a|an|my|our|their|his|her|its|this|that|these|those|you|me|us|him|them|know|note|remember)\b)/i,
  /^(?:this\s+move|this|playing\s+\S+)\s+follows\s+(?:the\s+)?(?:important\s+)?principle\s+of\s+[^.:;!?]{1,40}:\s+/i,
  /^(?:this\s+move|this|playing\s+\S+)\s+(?:allows|enables|helps)\s+you\s+to\s+/i,
  /^(?:this\s+move|this|playing\s+\S+)\s+lets\s+you\s+/i,
  /^(?:this\s+move|this)\s+means\s+that\s+/i,
];

function stripLeadIn(s) {
  let out = s;
  let stripped = false;
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const re of LEAD_INS) {
      const m = re.exec(out);
      if (!m) continue;
      const rest = out.slice(m[0].length).trim();
      if (wordCount(rest) >= 2 && /^[A-Za-z]/.test(rest)) {
        out = rest;
        stripped = true;
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return stripped ? out[0].toUpperCase() + out.slice(1) : out;
}

const isTermPunct = (c) => c === '.' || c === '!' || c === '?' || c === '。' || c === '！' || c === '？';
const isCjkTermPunct = (c) => c === '。' || c === '！' || c === '？';
const isCloser = (c) => `"')]”’»」』】〉》〕）］`.includes(c);

const SAN_TOKEN = String.raw`(?:(?:[a-h]x)?[a-h][1-8](?:=[QRBN])?[+#]?|[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8][+#]?|(?:O-O(?:-O)?|0-0(?:-0)?)[+#]?)(?![A-Za-z0-9])`;
const SAN_START_RE = new RegExp(`^${SAN_TOKEN}`);
export const LIST_ITEM_GLOBAL_RE = new RegExp(String.raw`^\s*(?:[-+•]|\d+\)|\d+\.(?!\s+(?:\.\.\.|${SAN_TOKEN})))\s+`, 'gm');
export const LIST_ITEM_START_RE = new RegExp(String.raw`^(?:[-+•]|\d+\)|\d+\.(?!\s+(?:\.\.\.|${SAN_TOKEN})))\s+(?=\S)`);

export function splitSentences(t) {
  const sentences = [];
  let start = 0;
  let i = 0;
  while (i < t.length) {
    if (!isTermPunct(t[i])) {
      i++;
      continue;
    }
    let j = i;
    let lastPunctEnd = i;
    let hasCjk = false;
    let hasNonDot = false;
    let punctCount = 0;
    while (j < t.length && (isTermPunct(t[j]) || isCloser(t[j]))) {
      if (isTermPunct(t[j])) {
        punctCount++;
        lastPunctEnd = j + 1;
        if (isCjkTermPunct(t[j])) hasCjk = true;
        if (t[j] !== '.') hasNonDot = true;
      }
      j++;
    }
    if (j === t.length) {
      const s = t.slice(start, j).trim();
      if (s) sentences.push({ text: s, spacedAfter: false, cjkEnded: hasCjk });
      start = j;
      break;
    }
    const nextIsSpace = t[j] === ' ';
    if (!hasCjk && !nextIsSpace) {
      i = j;
      continue;
    }
    if (!hasCjk && nextIsSpace) {
      const restTrimmed = t.slice(j + 1);
      const beforeFirstPunct = t.slice(start, i);
      if (!hasNonDot && punctCount >= 2) {
        if (!/^(?:["'(“‘\[]\s*)?[A-Z]/.test(restTrimmed)) {
          i = j;
          continue;
        }
        if (punctCount === 3 && j === lastPunctEnd && /(?:^|[\s(\["'“‘:,;])\d{1,3}(?:\.\s*)?$/.test(beforeFirstPunct) && /^(?:["'(“‘\[]\s*)?[A-Za-z]/.test(restTrimmed)) {
          i = j;
          continue;
        }
      }
      if (!hasNonDot && punctCount === 1 && t[lastPunctEnd - 1] === '.') {
        if (/^(?:.*:\s*)?(?:move\s+)?\d+$/i.test(t.slice(start, lastPunctEnd - 1)) && restTrimmed) {
          i = j;
          continue;
        }
        if (j === lastPunctEnd && /(?:^|[\s(\["'“‘:,;])\d{1,3}$/.test(beforeFirstPunct) && (/^\.\.\./.test(restTrimmed) || SAN_START_RE.test(restTrimmed))) {
          i = j;
          continue;
        }
        const beforeDot = t.slice(Math.max(start, lastPunctEnd - 16), lastPunctEnd);
        if (/(?:^|[\s(\["'“‘«,;:])(?:e\.g|i\.e|vs|cf|approx|fig|dr|mr|mrs|ms|prof)\.$/i.test(beforeDot)) {
          i = j;
          continue;
        }
        if (/(?:^|[\s(\["'“‘«,;:])(?:etc|(?:[a-z]\.){1,}[a-z])\.$/i.test(beforeDot) && !/^(?:["'(“‘\[]\s*)?[A-Z]/.test(restTrimmed)) {
          i = j;
          continue;
        }
      }
    }
    const s = t.slice(start, j).trim();
    if (s) sentences.push({ text: s, spacedAfter: nextIsSpace, cjkEnded: hasCjk });
    start = nextIsSpace ? j + 1 : j;
    i = start;
  }
  if (start < t.length) {
    const s = t.slice(start).trim();
    if (s) sentences.push({ text: s, spacedAfter: false, cjkEnded: false });
  }
  return sentences;
}

/** Hard cap: 1 crisp sentence (or 2 very short ones within caps), <= MAX_WORDS words and <= MAX_CHARS chars. */
export function sanitize(text) {
  if (typeof text !== 'string') return '';
  let t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(LIST_ITEM_GLOBAL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  t = stripLeadIn(t);
  const sentences = splitSentences(t)
    .map((s) => ({ ...s, text: s.text.replace(LIST_ITEM_START_RE, '').trim() }))
    .filter((s) => s.text && !/^(?:[-+•]|\d+[.)])$/.test(s.text));
  if (!sentences.length) return '';
  const first = sentences[0].text;
  if (sentences.length > 1) {
    const sep = (!sentences[0].spacedAfter && sentences[0].cjkEnded) ? '' : ' ';
    const two = first + sep + sentences[1].text;
    if (wordCount(first) <= 8 && wordCount(two) <= 18 && wordCount(two) <= MAX_WORDS && two.length <= MAX_CHARS) {
      t = two;
    } else {
      t = first;
    }
  } else {
    t = first;
  }
  if (wordCount(t) > MAX_WORDS || t.length > MAX_CHARS) {
    const words = t.split(' ');
    let out = '';
    for (const w of words.slice(0, MAX_WORDS)) {
      if ((out + ' ' + w).trim().length > MAX_CHARS - 1) break;
      out = (out + ' ' + w).trim();
    }
    // a long unbroken token (no spaces, e.g. CJK or emoji): cut along Unicode code-point boundaries
    if (!out) {
      for (const ch of t) {
        if ((out + ch).length > MAX_CHARS - 1) break;
        out += ch;
      }
    }
    t = out.replace(/[,;:\s]+$/, '').replace(/[\uD800-\uDBFF]$/, '');
    if (!/[.!?。！？]$/.test(t)) t += '…';
  }
  return t;
}

// ---- Board geometry & tactical analysis helpers ----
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

function inCheck(board, color) {
  const k = findKing(board, color);
  if (!k) return false;
  return squareAttackers(board, k[0], k[1], color === 'w' ? 'b' : 'w').length > 0;
}

function canLegallyDefend(board, tx, ty, defenderColor, attackerSq = null) {
  for (const d of squareAttackers(board, tx, ty, defenderColor)) {
    const b = board.map((row) => row.slice());
    if (attackerSq) b[attackerSq[1]][attackerSq[0]] = null;
    b[ty][tx] = b[d.r][d.f];
    b[d.r][d.f] = null;
    if (!inCheck(b, defenderColor)) return true;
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

function pvMaterialGain(fen, pv, moverColor) {
  if (!fen || !Array.isArray(pv) || pv.length < 2) return 0;
  let cur = fen, net = 0;
  for (const u of pv.slice(0, 6)) {
    if (typeof u !== 'string') break;
    const mf = moveFacts(cur, u);
    if (!mf) break;
    const promoBonus = mf.promotion ? (VALUES[Object.entries(NAMES).find(([, n]) => n === mf.promotion)?.[0] || 'q'] - 1) : 0;
    const delta = mf.capturedValue + promoBonus;
    net += mf.color === moverColor ? delta : -delta;
    const next = applyMove(cur, mf.uci);
    if (!next) break;
    cur = next;
  }
  return net;
}

function detectDiscoveredCheck(beforeBoard, afterBoard, f, color, enemy) {
  if (f.castle || !f.check || inCheck(beforeBoard, enemy)) return null;
  const k = findKing(afterBoard, enemy);
  if (!k) return null;
  const checkers = squareAttackers(afterBoard, k[0], k[1], color);
  const uncovered = checkers.some((c) => (c.f !== f.toFile || c.r !== f.toRank) && (c.type === 'b' || c.type === 'r' || c.type === 'q'));
  if (!uncovered) return null;
  const doubleCheck = checkers.some((c) => c.f === f.toFile && c.r === f.toRank);
  return { doubleCheck };
}

function detectPinOrSkewer(afterBoard, f, color, enemy, toSq, recaptures, moverVal = VALUES[f.type]) {
  const effectiveType = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || f.type : f.type;
  if (f.castle || (effectiveType !== 'b' && effectiveType !== 'r' && effectiveType !== 'q')) return null;
  const attackerSq = [f.toFile, f.toRank];
  let bestSkewer = null, bestPin = null;
  for (const [df, dr] of DIRS[effectiveType]) {
    let x = f.toFile + df, y = f.toRank + dr;
    let first = null, firstPos = null;
    while (x >= 0 && x < 8 && y >= 0 && y < 8) {
      const p = afterBoard[y][x];
      if (p) {
        if (colorOf(p) === color) break;
        const pt = p.toLowerCase();
        if (!first) { first = pt; firstPos = [x, y]; }
        else {
          const second = pt;
          const firstSq = sqName(firstPos[0], firstPos[1]);
          const firstCanCaptureSafely = recaptures.some((u) => u.slice(0, 2) === firstSq) && VALUES[first] <= moverVal;
          if (!firstCanCaptureSafely) {
            if ((first === 'k' || (VALUES[first] >= 5 && VALUES[first] > VALUES[second])) && second !== 'k' && VALUES[second] >= 3 &&
              (VALUES[second] > moverVal || !canLegallyDefend(afterBoard, x, y, enemy, attackerSq))) {
              const score = (first === 'k' ? 100 : VALUES[first]) + VALUES[second];
              if (!bestSkewer || score > bestSkewer.score) bestSkewer = { kind: 'skewer', first, second, score };
            } else if (first !== 'k' && first !== 'p' && (second === 'k' || VALUES[second] > VALUES[first]) &&
              (second === 'k' || VALUES[second] > moverVal || !canLegallyDefend(afterBoard, x, y, enemy, attackerSq))) {
              const score = (second === 'k' ? 100 : VALUES[second]) + VALUES[first];
              if (!bestPin || score > bestPin.score) bestPin = { kind: 'pin', first, second, score };
            }
          }
          break;
        }
      }
      x += df; y += dr;
    }
  }
  return bestSkewer || bestPin;
}

function isPassedPawnPush(afterBoard, f, enemy) {
  if (f.type !== 'p' || f.promotion) return false;
  const relRank = f.color === 'w' ? f.toRank : 7 - f.toRank;
  if (relRank < 4) return false; // rank >= 5 (1-indexed: rank 5 = index 4)
  const enemyPawn = enemy === 'w' ? 'P' : 'p';
  const step = f.color === 'w' ? 1 : -1;
  for (let r = f.toRank + step; r >= 0 && r < 8; r += step) {
    for (let ff = Math.max(0, f.toFile - 1); ff <= Math.min(7, f.toFile + 1); ff++) {
      if (afterBoard[r][ff] === enemyPawn) return false;
    }
  }
  return true;
}

function filePawnCounts(board, fileIdx, color) {
  const myP = color === 'w' ? 'P' : 'p', oppP = color === 'w' ? 'p' : 'P';
  let mine = 0, opp = 0;
  for (let r = 0; r < 8; r++) {
    if (board[r][fileIdx] === myP) mine++;
    else if (board[r][fileIdx] === oppP) opp++;
  }
  return { mine, opp };
}

/** Concise, deterministic, engine-backed 1-sentence explanation (<= MAX_WORDS words, <= MAX_CHARS chars). */
export function explainMove(input) {
  const { fen, best, pv, eval: ev, evalCp, mate, lines, mode, idea } = input || {};
  const f = moveFacts(fen, best);
  const { cp, mate: mt } = normEval({ eval: ev, evalCp, mate });
  const lineList = Array.isArray(lines) ? lines : [];
  const out = (s) => sanitize(s) || 'Keep your pieces active on key squares and shield your king.';

  // a. Immediate checkmate
  if (f?.mate) return out('Delivers checkmate immediately.');

  // b. Mate in N
  if (mt != null && mt > 0) return out(`Forces checkmate in ${mt} move${mt === 1 ? '' : 's'}.`);

  // c. Getting mated
  if (mt != null && mt < 0) return out('Defend your king immediately to avoid getting mated and look for counterplay.');

  // d. Prevents mate (rank-1 safe, rank-2 gets mated)
  const rank1Uci = moveStr(lineList[0]?.best);
  const isTopLine = !f || !rank1Uci || rank1Uci === f.uci;
  if (isTopLine && lineList.length >= 2 && (lineList[0]?.mate == null || lineList[0].mate > 0) && lineList[1]?.mate != null && lineList[1].mate < 0) {
    return out('Only move—alternatives allow checkmate.');
  }

  let t = null;
  if (f) {
    const pos = parseFen(fen);
    const beforeBoard = pos.board;
    const afterFen = applyMove(fen, f.uci);
    const afterBoard = afterFen ? parseFen(afterFen).board : makeAfterBoard(beforeBoard, f);
    const color = f.color, enemy = color === 'w' ? 'b' : 'w';
    const toSq = sqName(f.toFile, f.toRank);
    const promoType = f.promotion ? Object.entries(NAMES).find(([, n]) => n === f.promotion)?.[0] || null : null;
    const effectiveType = promoType || f.type;
    const moverVal = VALUES[effectiveType];

    // Lazy legal-reply / safety analysis on afterFen
    let afterMovesMemo;
    const getAfterMoves = () => (afterMovesMemo !== undefined ? afterMovesMemo : (afterMovesMemo = afterFen ? legalMoves(afterFen) : null));
    const afterMoves = getAfterMoves();
    const recaptures = afterMoves ? afterMoves.filter((u) => u.slice(2, 4) === toSq) : [];

    const pieceAt = (b, sq) => b[+sq[1] - 1]?.[FILES.indexOf(sq[0])] || null;
    const hasFriendlyRecap = (recapUci) => {
      if (!afterFen) return squareAttackers(afterBoard, f.toFile, f.toRank, color).length > 0;
      const next = applyMove(afterFen, recapUci);
      return next ? legalMoves(next).some((u) => u.slice(2, 4) === toSq) : false;
    };

    let lostToLower = false, lostToEqual = false, hangingFree = false, minRecapVal = Infinity;
    if (afterMoves) {
      for (const u of recaptures) {
        const rp = pieceAt(afterBoard, u.slice(0, 2));
        const rt = rp ? rp.toLowerCase() : null;
        if (!rt) continue;
        if (rt !== 'k' && VALUES[rt] < minRecapVal) minRecapVal = VALUES[rt];
        if (!hasFriendlyRecap(u)) hangingFree = true;
        if (rt !== 'k' && VALUES[rt] < moverVal) lostToLower = true;
        if (rt !== 'k' && VALUES[rt] <= moverVal) lostToEqual = true;
      }
    } else {
      const atks = squareAttackers(afterBoard, f.toFile, f.toRank, enemy);
      const defs = squareAttackers(afterBoard, f.toFile, f.toRank, color).length;
      for (const a of atks) {
        if (a.type !== 'k' && VALUES[a.type] < minRecapVal) minRecapVal = VALUES[a.type];
        if (!defs) hangingFree = true;
        if (a.type !== 'k' && VALUES[a.type] < moverVal) lostToLower = true;
        if (a.type !== 'k' && VALUES[a.type] <= moverVal) lostToEqual = true;
      }
    }
    const canRecapture = afterMoves ? recaptures.length > 0 : squareAttackers(afterBoard, f.toFile, f.toRank, enemy).length > 0;
    const moverNoEqualLoss = !hangingFree && !lostToEqual;
    const moverSafeNotHung = !hangingFree && (!lostToLower || (cp != null && cp >= 300));
    const moverStrictlySafe = !hangingFree && !lostToLower;
    const attackerSq = [f.toFile, f.toRank];

    // e. Discovered check / double check
    const disc = detectDiscoveredCheck(beforeBoard, afterBoard, f, color, enemy);
    if (disc) {
      if (disc.doubleCheck) {
        t = f.promotion
          ? `Deliver a double check by promoting to a ${f.promotion} so the enemy king is forced to move.`
          : 'Deliver a double check so the enemy king is forced to move.';
      } else if (f.promotion && f.captured) {
        t = `Capture the ${f.captured} and promote to a ${f.promotion} to unleash a discovered check on the enemy king.`;
      } else if (f.promotion && f.threatens) {
        t = `Promote to a ${f.promotion} to unleash a discovered check while attacking the enemy ${f.threatens}.`;
      } else if (f.promotion) {
        t = `Promote the pawn to a ${f.promotion} and unleash a discovered check on the enemy king.`;
      } else if (f.captured) {
        t = `Capture the ${f.captured} while unleashing a discovered check on the enemy king.`;
      } else if (f.threatens) {
        t = `Unleash a discovered check while your ${f.piece} attacks the enemy ${f.threatens}.`;
      } else {
        t = `Move your ${f.piece} to unleash a discovered check against the enemy king.`;
      }
    }

    // f. Fork (>=2 qualifying enemy targets; avoid false-positive hangs)
    if (!t && !f.castle && moverNoEqualLoss) {
      const kingCanTakeMover = recaptures.some((u) => pieceAt(afterBoard, u.slice(0, 2))?.toLowerCase() === 'k') ||
        (!afterMoves && squareAttackers(afterBoard, f.toFile, f.toRank, enemy).some((a) => a.type === 'k') && !squareAttackers(afterBoard, f.toFile, f.toRank, color).length);
      const targets = [];
      const seenSq = new Set();
      for (const [tx, ty] of attacks(afterBoard, f.toFile, f.toRank, afterBoard[f.toRank][f.toFile])) {
        const key = tx + ty * 8;
        if (seenSq.has(key)) continue;
        seenSq.add(key);
        const p = afterBoard[ty][tx];
        if (!p || colorOf(p) !== enemy) continue;
        const tt = p.toLowerCase();
        if (tt === 'k') {
          if (!kingCanTakeMover) targets.push({ tt, rank: 100 });
        } else if (effectiveType !== 'k' && VALUES[tt] > moverVal) {
          targets.push({ tt, rank: VALUES[tt] });
        } else if (VALUES[tt] >= 3 && !canLegallyDefend(afterBoard, tx, ty, enemy, attackerSq)) {
          targets.push({ tt, rank: VALUES[tt] });
        }
      }
      if (targets.length >= 2) {
        targets.sort((a, b) => b.rank - a.rank);
        const p1 = NAMES[targets[0].tt], p2 = NAMES[targets[1].tt];
        t = p1 === p2 ? `Fork the enemy ${p1}s to win material.` : `Fork the enemy ${p1} and ${p2} to win material.`;
      }
    }

    // g. Winning / free capture
    if (!t && f.captured) {
      const pvGain = pvMaterialGain(fen, pv, color);
      const downHeavy = cp != null && cp <= -150;
      if (!canRecapture) {
        t = downHeavy
          ? `Capture the ${f.captured} on ${toSq} to win back material.`
          : `Win the undefended ${f.captured} on ${toSq}.`;
      } else if (f.capturedValue > moverVal && effectiveType !== 'k') {
        t = downHeavy
          ? `Capture the ${f.captured} on ${toSq} to win back material.`
          : `Capture the ${f.captured} on ${toSq} to win material.`;
      } else if (pvGain > 0) {
        t = downHeavy
          ? `Capture the ${f.captured} to win back material.`
          : `Capture the ${f.captured} to gain material.`;
      } else if (f.capturedValue === moverVal && pvGain <= 0) {
        if (f.capturedValue >= 3) {
          t = `Capture the ${f.captured} to trade pieces and simplify.`;
        } else {
          t = f.enPassant
            ? 'Capture the pawn en passant to trade pawns and open lines.'
            : 'Capture the pawn to trade pawns and open lines.';
        }
      } else if (f.capturedValue >= moverVal) {
        t = `Capture the ${f.captured} to gain material.`;
      } else if (f.check) {
        t = `Capture the ${f.captured} with check to expose the enemy king.`;
      } else {
        t = `Capture the ${f.captured} to disrupt the enemy position.`;
      }
    }

    // h. Pin / Skewer
    if (!t && moverNoEqualLoss) {
      const ps = detectPinOrSkewer(afterBoard, f, color, enemy, toSq, recaptures, moverVal);
      if (ps?.kind === 'skewer') t = `Skewer the enemy ${NAMES[ps.first]} to win the ${NAMES[ps.second]} behind it.`;
      else if (ps?.kind === 'pin') t = `Pin the ${NAMES[ps.first]} to the ${NAMES[ps.second]} to restrict its movement.`;
    }

    // i. Saves an attacked piece (non-pawn, non-king attacked dangerously before move, strictly safe after)
    if (!t && !f.castle && f.type !== 'p' && f.type !== 'k' && moverStrictlySafe) {
      const beforeAtks = squareAttackers(beforeBoard, f.fromFile, f.fromRank, enemy).filter((a) => {
        const b = beforeBoard.map((row) => row.slice());
        b[f.fromRank][f.fromFile] = b[a.r][a.f];
        b[a.r][a.f] = null;
        return !inCheck(b, enemy);
      });
      const defendedBefore = squareAttackers(beforeBoard, f.fromFile, f.fromRank, color).length > 0;
      const dangerouslyAttacked = beforeAtks.some((a) => (a.type !== 'k' && VALUES[a.type] < moverVal) || !defendedBefore);
      if (dangerouslyAttacked) {
        t = `Save your attacked ${f.piece} by moving it to safety on ${toSq}.`;
      }
    }

    // j. Promotion with check / Castling with check / Check with threat / Check
    if (!t && f.check) {
      if (f.promotion) t = `Promote the pawn to a ${f.promotion} with check for a decisive surge in material.`;
      else if (f.castle) t = `Castle ${f.castle} with check to tuck your king safely and seize the initiative.`;
      else if (f.threatens && moverSafeNotHung) t = `Give check to force a reply while attacking the ${f.threatens}.`;
      else t = 'Give check to force a reply and keep the initiative.';
    }

    // k. Promotion / Passed pawn push
    if (!t && f.promotion) {
      t = `Promote the pawn to a ${f.promotion} for an immediate, decisive surge in material.`;
    }
    if (!t && isPassedPawnPush(afterBoard, f, enemy) && (!hangingFree || (cp != null && cp >= 150))) {
      t = `Advance your passed pawn toward promotion on the ${FILES[f.toFile]}-file.`;
    }

    // l. Direct threat
    if (!t && f.threatens && moverSafeNotHung) {
      t = `Attack the enemy ${f.threatens} with your ${f.piece} to force a retreat.`;
    }

    // m. Only move / forcing move (rank-1 >= 150cp better than rank-2)
    if (!t && isTopLine && lineList.length >= 2 && typeof lineList[0]?.evalCp === 'number' && typeof lineList[1]?.evalCp === 'number' &&
      lineList[0].evalCp - lineList[1].evalCp >= 150) {
      t = 'Only sound move—alternatives lose significant ground.';
    }

    // n. Vibe-aware explanations (gimmicky, aggressive, defensive, solid)
    const underPressure = cp != null && cp <= -300 && !f.captured && !f.check;
    const g = getIdea(idea);
    if (!t && mode === 'gimmicky' && !underPressure) {
      t = g ? g.tip : `Play an offbeat ${f.piece} line that surprises your opponent while staying sound.`;
    } else if (!t && mode === 'aggressive' && !underPressure) {
      t = g ? g.tip : `Press forward actively with your ${f.piece} to build attacking pressure.`;
    } else if (!t && mode === 'defensive') {
      if (g) t = g.tip;
      else if (f.castle) t = 'Castle now to tuck your king safely away from enemy threats.';
      else if (underPressure) t = `Stay solid under pressure by shielding weak squares and defending with your ${f.piece}.`;
      else t = `Keep your ${f.piece} guarding key squares and protect your king.`;
    } else if (!t && mode === 'solid' && !underPressure) {
      if (g) t = g.tip;
      else if (f.castle) t = 'Castle smoothly to safeguard your king and connect your rooks.';
      else if (f.develops) t = `Develop your ${f.piece} smoothly onto a safe square without taking risks.`;
      else t = `Position your ${f.piece} calmly to keep your structure balanced and low risk.`;
    }

    // o. Opening & positional principles
    if (!t) {
      if (f.castle) {
        t = 'Castle now to tuck your king safely behind pawns and bring the rook into play.';
      } else if (underPressure) {
        t = `Stay solid under pressure by shielding weak squares and defending with your ${f.piece}.`;
      } else if (f.develops) {
        t = `Develop your ${f.piece} off its starting square to control central squares and clear space to castle.`;
      } else if (f.type === 'p' && f.centre) {
        t = 'Stake out central space with your pawn to open lines for your minor pieces.';
      } else if (f.type === 'r') {
        const { mine, opp } = filePawnCounts(afterBoard, f.toFile, color);
        const fileChar = FILES[f.toFile];
        const relRank = color === 'w' ? f.toRank : 7 - f.toRank;
        if (f.fromFile !== f.toFile && mine === 0 && opp === 0) {
          t = `Place your rook on the open ${fileChar}-file to control key squares.`;
        } else if (f.fromFile !== f.toFile && mine === 0 && opp > 0) {
          t = `Place your rook on the semi-open ${fileChar}-file to target the enemy pawn.`;
        } else if (relRank === 6) {
          t = 'Invade the seventh rank with your rook to tie down the enemy pieces.';
        } else {
          t = 'Reposition your rook to a more active square that keeps your pieces coordinated.';
        }
      } else if (f.type === 'k' && f.pieceCount <= 12) {
        t = 'Activate your king in the endgame to support your pawns and control key squares.';
      } else if (f.type === 'k') {
        t = 'Step your king to a safer square away from enemy threats.';
      } else if (f.centre) {
        t = `Place your ${f.piece} in the centre where it controls far more squares.`;
      } else if (f.type === 'p') {
        const centralBand = f.toFile >= 2 && f.toFile <= 5 && ((color === 'w' && f.toRank >= 2 && f.toRank <= 4) || (color === 'b' && f.toRank >= 3 && f.toRank <= 5));
        t = centralBand
          ? 'Advance your pawn to claim space and support your pieces.'
          : 'Push your pawn to gain space and restrict the enemy pieces.';
      } else {
        t = `Reposition your ${f.piece} to a more active square that keeps your pieces coordinated.`;
      }
    }
  } else {
    // No valid moveFacts (missing/invalid FEN or move)
    const g = getIdea(idea);
    if (isTopLine && lineList.length >= 2 && typeof lineList[0]?.evalCp === 'number' && typeof lineList[1]?.evalCp === 'number' &&
      lineList[0].evalCp - lineList[1].evalCp >= 150) {
      t = 'Only sound move—alternatives lose significant ground.';
    } else if (mode === 'gimmicky' && !(cp != null && cp <= -300)) {
      t = g ? g.tip : 'Play an offbeat line that surprises your opponent while staying sound.';
    } else if (mode === 'aggressive' && !(cp != null && cp <= -300)) {
      t = g ? g.tip : 'Press forward actively to seize the initiative and challenge the enemy king.';
    } else if (mode === 'defensive') {
      t = g ? g.tip : 'Protect weak squares and keep your king shielded from enemy threats.';
    } else if (mode === 'solid' && !(cp != null && cp <= -300)) {
      t = g ? g.tip : 'Keep your pieces coordinated on safe squares with minimal positional risk.';
    } else if (cp != null && cp <= -300) {
      t = 'Stay solid under pressure by shielding weak squares and defending with your pieces.';
    } else {
      t = 'Claim active squares with your pieces while keeping your king well protected.';
    }
  }

  return out(t);
}
