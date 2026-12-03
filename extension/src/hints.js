// Progressive 3-step Hint Ladder (issue #43). Pure logic (no DOM, no engine).
import { parseFen, moveFacts } from './san.js';
import { MAX_WORDS, MAX_CHARS, sanitize, explainMove } from './explainer.js';
import { normalizeLang, pieceName, josa, t } from './i18n.js';

export const HINT_LEVEL_KEY = 'chessmate.hintLevel';
export const DEFAULT_HINT_LEVEL = 'full';

export const HINT_LEVELS = Object.freeze({
  piece: Object.freeze({
    id: 'piece',
    label: 'Piece',
    title: 'Step 1: Highlight only the piece to move (no destination or explanation)',
  }),
  principle: Object.freeze({
    id: 'principle',
    label: 'Idea',
    title: 'Step 2: Show only the spoiler-free chess idea (no square or arrow)',
  }),
  full: Object.freeze({
    id: 'full',
    label: 'Arrow',
    title: 'Step 3: Full move arrow, SAN notation, and explanation',
  }),
});

export const normalizeHintLevel = (v) => (typeof v === 'string' && Object.hasOwn(HINT_LEVELS, v) ? v : DEFAULT_HINT_LEVEL);

export const hintLevelList = (lang = 'en') => {
  const l = normalizeLang(lang);
  return Object.values(HINT_LEVELS).map(({ id, label, title }) => ({
    id,
    label: l === 'en' ? label : t(`hint.${id}.label`, {}, l),
    title: l === 'en' ? title : t(`hint.${id}.title`, {}, l),
  }));
};

const defaultStorage = () => globalThis.chrome?.storage?.local;

export async function loadHintLevel(storage = defaultStorage()) {
  try {
    return normalizeHintLevel(storage ? (await storage.get(HINT_LEVEL_KEY))?.[HINT_LEVEL_KEY] : null);
  } catch {
    return DEFAULT_HINT_LEVEL;
  }
}

export async function saveHintLevel(level, storage = defaultStorage()) {
  const normalized = normalizeHintLevel(level);
  if (!storage) return normalized;
  try {
    await storage.set({ [HINT_LEVEL_KEY]: normalized });
  } catch { /* ignore: hint level still applies for this session */ }
  return normalized;
}

const PIECE_NAMES = Object.freeze({ p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' });
const GENERIC_PRINCIPLE = 'Claim active squares with your pieces while keeping your king well protected.';

function extractMoveSquares(move) {
  if (!move) return { from: null, to: null, uci: '' };
  if (typeof move === 'string') {
    const m = /^([a-h][1-8])([a-h][1-8])?([qrbn])?$/i.exec(move.trim());
    if (!m) return { from: null, to: null, uci: '' };
    const from = m[1].toLowerCase();
    const to = m[2] ? m[2].toLowerCase() : null;
    const promo = m[3] ? m[3].toLowerCase() : '';
    return { from, to, uci: to ? `${from}${to}${promo}` : from };
  }
  if (typeof move === 'object') {
    const fm = typeof move.from === 'string' ? /^([a-h][1-8])$/i.exec(move.from.trim()) : null;
    const tm = typeof move.to === 'string' ? /^([a-h][1-8])$/i.exec(move.to.trim()) : null;
    const pm = typeof move.promotion === 'string' ? /^([qrbn])$/i.exec(move.promotion.trim()) : null;
    const from = fm ? fm[1].toLowerCase() : null;
    const to = tm ? tm[1].toLowerCase() : null;
    const promo = pm ? pm[1].toLowerCase() : '';
    return { from, to, uci: from && to ? `${from}${to}${promo}` : (from || '') };
  }
  return { from: null, to: null, uci: '' };
}

/**
 * Step 1 (Piece) heading & origin square without leaking destination square or SAN.
 * Returns `{ heading, from }`.
 */
export function formatPieceHint(fen, move, opts = {}) {
  const lang = normalizeLang(opts?.lang);
  const ko = lang === 'ko';
  const pieceHeading = (enName) => {
    if (!ko) return `Move your ${enName}`;
    const k = pieceName(enName, 'ko');
    return `${k}${josa(k, '을/를')} 움직이세요`;
  };
  const castleHeading = () => (ko ? t('hint.castle', {}, 'ko') : 'Castle');
  const genericHeading = () => (ko ? t('hint.moveGeneric', {}, 'ko') : 'Move this piece');

  const { from, to, uci } = extractMoveSquares(move);
  if (!from) return { heading: genericHeading(), from: null };

  try {
    const facts = uci.length >= 4 ? moveFacts(fen, uci) : null;
    if (facts) {
      if (facts.castle) return { heading: castleHeading(), from };
      if (facts.piece) return { heading: pieceHeading(facts.piece), from };
    }

    const pos = parseFen(fen);
    if (pos) {
      const f = from.charCodeAt(0) - 97;
      const r = Number(from[1]) - 1;
      const piece = pos.board[r]?.[f];
      if (piece && (piece === piece.toUpperCase() ? 'w' : 'b') === pos.turn) {
        const pt = piece.toLowerCase();
        if (pt === 'k' && to && Number(to[1]) - 1 === r && Math.abs((to.charCodeAt(0) - 97) - f) === 2) {
          return { heading: castleHeading(), from };
        }
        const name = PIECE_NAMES[pt];
        if (name) return { heading: pieceHeading(name), from };
      }
    }
  } catch { /* fall through to safe fallback */ }

  return { heading: genericHeading(), from };
}

const PIECE_FIG = '[KQRBN♔♕♖♗♘♚♛♜♝♞]';
const PAWN_FIG = '[♙♟]';
const PROMO_FIG = '[QRBN♔♕♖♗♘♚♛♜♝♞]';
const BOUND_L = '(?<![A-Za-z0-9])';
const BOUND_R = '(?![A-Za-z0-9])';

const CASTLE_CORE = '(?:O-O(?:-O)?|o-o(?:-o)?|0-0(?:-0)?)';
const CASTLE_SAN_RE = new RegExp(`${BOUND_L}${CASTLE_CORE}[+#!?]*${BOUND_R}`, 'g');
const PIECE_LAN_RE = new RegExp(`${BOUND_L}${PIECE_FIG}[a-h][1-8]\\s*[-–x×]\\s*[a-h][1-8](?:=${PROMO_FIG})?[+#!?]*${BOUND_R}`, 'g');
const PAWN_PROMO_LAN_RE = new RegExp(`${BOUND_L}${PAWN_FIG}?[a-h][1-8](?:\\s*[-–]\\s*[a-h][1-8]=${PROMO_FIG}|\\s*[x×]\\s*[a-h][1-8](?:=${PROMO_FIG})?)[+#!?]*${BOUND_R}`, 'g');
const PIECE_SAN_RE = new RegExp(`${BOUND_L}${PIECE_FIG}(?:[a-h][1-8]?|[1-8])?[x×]?[a-h][1-8](?:=${PROMO_FIG})?[+#!?]*${BOUND_R}`, 'g');
const PAWN_CAP_PROMO_SAN_RE = new RegExp(
  `${BOUND_L}(?:${PAWN_FIG}?(?:[a-h][x×][a-h][1-8](?:=${PROMO_FIG})?|[a-h][1-8]=${PROMO_FIG})|${PAWN_FIG}[a-h][1-8])[+#!?]*${BOUND_R}`,
  'g',
);
const UCI_MOVE_RE = /(?<![A-Za-z0-9])[a-h][1-8][a-h][1-8][qrbnQRBN]?(?![A-Za-z0-9])/gi;
const MOVE_NUM_SAN_RE = new RegExp(
  `${BOUND_L}\\d{1,3}\\s*\\.{1,3}\\s*(?=(?:${CASTLE_CORE}|${PIECE_FIG}(?:[a-h][1-8]?|[1-8])?[x×-]?|[a-h][x×=]|[a-h][1-8])[a-h1-8x×=${PIECE_FIG.slice(1, -1)}+#!?]*${BOUND_R})`,
  'g',
);
const LEAD_SAN_SEQ_RE = new RegExp(
  `^(?:\\s*(?:\\d{1,3}\\s*\\.{1,3}\\s*)?(?:${CASTLE_CORE}|${PIECE_FIG}(?:[a-h][1-8]?|[1-8])?(?:\\s*[-–x×]\\s*[a-h][1-8])?[x×]?[a-h][1-8](?:=${PROMO_FIG})?|${PAWN_FIG}?(?:[a-h][x×])?[a-h][1-8](?:=${PROMO_FIG})?)[+#!?]*\\s+)+(?=(?!(?:pawn|knight|bishop|rook|queen|king|square|push|break|advance|outpost)\\b)[A-Za-z]{2,})`,
  'i',
);

const wordCount = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const isTermPunct = (c) => c === '.' || c === '!' || c === '?' || c === '。' || c === '！' || c === '？';
const isCjkTermPunct = (c) => c === '。' || c === '！' || c === '？';
const isCloser = (c) => `"')]”’»」』】〉》〕）］`.includes(c);

function firstSentenceOnly(s) {
  if (typeof s !== 'string') return '';
  let i = 0;
  while (i < s.length) {
    if (!isTermPunct(s[i])) {
      i++;
      continue;
    }
    let j = i;
    let lastPunctEnd = i;
    let hasCjk = false;
    let hasNonDot = false;
    let punctCount = 0;
    while (j < s.length && (isTermPunct(s[j]) || isCloser(s[j]))) {
      if (isTermPunct(s[j])) {
        punctCount++;
        lastPunctEnd = j + 1;
        if (isCjkTermPunct(s[j])) hasCjk = true;
        if (s[j] !== '.') hasNonDot = true;
      }
      j++;
    }
    if (j === s.length) return s.trim();
    const nextIsSpace = s[j] === ' ';
    if (!hasCjk && !nextIsSpace) {
      i = j;
      continue;
    }
    if (!hasCjk && nextIsSpace) {
      const restTrimmed = s.slice(j + 1);
      const beforeFirstPunct = s.slice(0, i);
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
      if (!hasNonDot && punctCount === 1 && s[lastPunctEnd - 1] === '.') {
        if (/^(?:.*:\s*)?(?:move\s+)?\d+$/i.test(s.slice(0, lastPunctEnd - 1)) && restTrimmed) {
          i = j;
          continue;
        }
        if (j === lastPunctEnd && /(?:^|[\s(\["'“‘:,;])\d{1,3}$/.test(beforeFirstPunct) && /^\.\.\./.test(restTrimmed)) {
          i = j;
          continue;
        }
        const beforeDot = s.slice(Math.max(0, lastPunctEnd - 16), lastPunctEnd);
        if (/(?:^|[\s(\["'“‘«,;:])(?:e\.g|i\.e|vs|cf|approx|fig|dr|mr|mrs|ms|prof)\.$/i.test(beforeDot)) {
          i = j;
          continue;
        }
        if (/(?:^|[\s(\["'“‘«,;:])(?:etc|e\.p|(?:[a-z]\.){1,}[a-z])\.$/i.test(beforeDot) && !/^(?:["'(“‘\[]\s*)?[A-Z]/.test(restTrimmed)) {
          i = j;
          continue;
        }
      }
    }
    return s.slice(0, j).trim();
  }
  return s.trim();
}

function scrubExactAndSan(s, exactSan = '') {
  let out = s.replace(MOVE_NUM_SAN_RE, '');
  if (exactSan) {
    const esc = exactSan.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`${BOUND_L}${esc}${BOUND_R}`, 'g'), '');
    const baseSan = exactSan.replace(/[+#!?]+$/, '');
    if (baseSan && baseSan !== exactSan) {
      const escBase = baseSan.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`${BOUND_L}${escBase}[+#!?]*${BOUND_R}`, 'g'), '');
    }
  }
  out = out
    .replace(PIECE_LAN_RE, '')
    .replace(PAWN_PROMO_LAN_RE, '')
    .replace(UCI_MOVE_RE, '')
    .replace(CASTLE_SAN_RE, '')
    .replace(PIECE_SAN_RE, '')
    .replace(PAWN_CAP_PROMO_SAN_RE, '');
  return out;
}

const isPlaceholderOnly = (s) => /^(?:(?:the|a|an)\s+)?(?:key\s+squares?|central\s+squares?|enemy\s+pawns?|that\s+(?:advance|threat)|castling|this\s+(?:move|piece)|pawns?|knights?|bishops?|rooks?|queens?|kings?)[.!?…]*$/i.test(s.trim());
const isCentralSquare = (sq) => /^[cd][45]$|^[ef][45]$/i.test(sq);

function redactOnce(text, { fen, move } = {}) {
  if (typeof text !== 'string') return '';
  let t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)#{1,6}(?=\s|$)/g, '$1')
    .replace(/[*_`>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';

  // Strip coaching prefixes like "Why:", "Hint:", "Tip:" before leading-move stripping
  t = t.replace(/^(?:Why|Hint|Tip|Idea|Note|Analysis|Best(?:\s+move)?)\s*:\s*/i, '');

  // Diagonal / pawn-chain square ranges and explicit plural square ranges
  t = t.replace(/\b[a-h][1-8]\s*[-–]\s*[a-h][1-8]\s+(diagonal|pawn\s+chain)\b/gi, '$1');
  t = t.replace(/\b(?:the\s+)?[a-h][1-8](?:\s*(?:[-–]|,\s*(?:and|or)\s*|,|and|or|\/)\s*[a-h][1-8])+\s+squares\b/gi, 'key squares');

  // Strip piece LAN first (before general square-range replacement treats Qd1-h5 as a range)
  t = t.replace(PIECE_LAN_RE, '');
  t = t.replace(PAWN_PROMO_LAN_RE, '');

  // Play/Move/Push/With + pawn LAN (e.g. "Play e2-e4 to...") vs non-move square ranges ("c4-d5")
  t = t.replace(/\b(play|playing|try|consider|push|advance|move|moving|with)\s+[a-h][1-8]\s*[-–]\s*[a-h][1-8][+#!?]*\b/gi, '$1 ');
  t = t.replace(/\b[a-h][1-8]\s*[-–]\s*[a-h][1-8]\b/gi, 'key squares');

  // Strip leading move-sequence prefixes (e.g. "1. e4 e5 2. Nf3 develops...")
  t = t.replace(LEAD_SAN_SEQ_RE, '');

  // Convert standalone subject castling (e.g. "Wait—O-O—keeps the king safe.") before generic castling strip
  t = t.replace(/(?:\(|\[)\s*(?:O-O(?:-O)?|o-o(?:-o)?|0-0(?:-0)?)[+#!?]*\s*(?:\)|\])/gi, ' ');
  t = t.replace(/\b(?:play|playing|try|consider)\s+(?:O-O(?:-O)?|o-o(?:-o)?|0-0(?:-0)?)[+#!?]*\b/gi, '');
  t = t.replace(
    new RegExp(`${BOUND_L}${CASTLE_CORE}[+#!?]*(?=\\s*[—–-]*\\s*(?:keeps|tucks|protects|connects|safeguards|secures|moves|puts|brings|activates|is|can|will|helps|allows)\\b)`, 'g'),
    'castling',
  );

  // Extract exact SAN if FEN+move are known
  const { uci } = extractMoveSquares(move);
  let facts = null;
  try { facts = fen && uci.length >= 4 ? moveFacts(fen, uci) : null; } catch { facts = null; }

  // Strip move numbers + SAN/LAN/UCI/castling across dashes, slashes, colons, etc.
  t = scrubExactAndSan(t, facts?.san || '');

  // Strip "from e2 to e4" ranges
  t = t.replace(/\bfrom\s+[a-h][1-8][+#!?]*\s+to\s+[a-h][1-8][+#!?]*\b/gi, '');

  // Smooth hyphenated & space-separated square compounds ("e4-square", "f7-pawn", "the d5 square", "square f7")
  t = t.replace(/\b([a-h][1-8])-square(s?)\b/gi, (_, sq, pl) => (isCentralSquare(sq) ? `central square${pl}` : `key square${pl}`));
  t = t.replace(/\b(?:the\s+|a\s+|an\s+)?(?:central|key)\s+square(?:\s*(?:,\s*(?:and|or)\s*|,|and|or)\s*(?:the\s+|a\s+|an\s+)?(?:central|key)\s+square)+\b/gi, 'key squares');
  t = t.replace(/\b(?:the|a|an)\s+[a-h][1-8]\s+square\b/gi, 'a key square');
  t = t.replace(/\b[a-h][1-8]\s+square\b/gi, 'square');
  t = t.replace(/\bsquare\s+[a-h][1-8]\b/gi, 'key square');

  t = t.replace(/\b[a-h][1-8][+#!?]*[-\s]+(push|break)\b/gi, 'pawn $1');
  t = t.replace(/\b[a-h][1-8][+#!?]*-(pawn|knight|bishop|rook|queen|king|advance|outpost)(s?)\b/gi, 'key $1$2');
  t = t.replace(/\b[a-h][1-8][+#!?]*\s+(pawn|knight|bishop|rook|queen|king|advance|outpost)(s?)\b/gi, '$1$2');
  t = t.replace(/\bpawn\s+pawn\b/gi, 'pawn');

  // Strip prepositional square targets ("on g5", "to c3", "onto g7")
  t = t.replace(
    /\s*\b(?:on|onto|at|to|into|toward|towards|via|from|near|around|over|along)\s+(?:the\s+)?[a-h][1-8][+#!?]*(?:\s*(?:,\s*(?:and|or)\s*|,|and|or)\s*[a-h][1-8][+#!?]*)*(?=$|[\s.,;:!?—–/)\]"'”’])/gi,
    '',
  );

  // Smooth verb + square clauses
  t = t.replace(
    /(?:,\s*)?\b(?:before|after|without)\s+playing\s+[a-h][1-8][+#!?]*(?:\s*(?:,\s*(?:and|or)\s*|,|and|or)\s*[a-h][1-8][+#!?]*)*(?=$|[\s.,;:!?—–/)\]"'”’])/gi,
    '',
  );
  t = t.replace(/\bprepare\s+[a-h][1-8][+#!?]*\s+to\b/gi, 'prepare to');
  t = t.replace(/\b(advance|push)\s+[a-h][1-8][+#!?]*(?=$|[\s.,;:!?—–/)\]"'”’])/gi, '$1 your pawn');
  t = t.replace(/\b(play|playing|move|moving)\s+[a-h][1-8][+#!?]*(?=$|[\s.,;:!?—–/)\]"'”’])/gi, '$1');
  t = t.replace(/\b(capture|recapture|take|taking)\s+[a-h][1-8][+#!?]*(?=$|[\s.,;:!?—–/)\]"'”’])/gi, '$1');
  t = t.replace(/\b(prevent|stop|avoid)\s+(?:(?:White|Black)[’']s\s+)?[a-h][1-8][+#!?]*(?=$|[\s.,;:!?—–/)\]"'”’])/gi, '$1 that advance');
  t = t.replace(/\s*\bwith\s+[a-h][1-8][+#!?]*(?:\s*(?:,\s*(?:and|or)\s*|,|and|or)\s*[a-h][1-8][+#!?]*)*(?=$|[\s.,;:!?—–/)\]"'”’])/gi, '');

  // Remaining square lists (handles Oxford commas "f7, e5, and d4") or standalone squares
  t = t.replace(/\b[a-h][1-8][+#!?]*(?:\s*(?:,\s*(?:and|or)\s*|,|and|or|\/)\s*[a-h][1-8][+#!?]*)+\b/gi, 'key squares');
  t = t.replace(/(?:White|Black)[’']s\s+[a-h][1-8][+#!?]*(?=$|[\s.,;:!?—–/)\]"'”’])/gi, 'the enemy pawn');
  t = t.replace(new RegExp(`${BOUND_L}[a-h][1-8][+#!?]*${BOUND_R}`, 'gi'), 'key squares');

  // Clean empty delimiters, slashes, dangling phrases, and doubled placeholders
  t = t.replace(/\(\s*[,;:\s/—–-]*\s*\)/g, ' ');
  t = t.replace(/\[\s*[,;:\s/—–-]*\s*\]/g, ' ');
  t = t.replace(/(?:^|\s)\/(?=\s|$|[.,;!?—–])/g, ' ');
  t = t.replace(/\s*\/\s*(?=\s|[.,;!?—–]|$)/g, ' ');
  t = t.replace(/\bkey\s+squares?\s+squares?\b/gi, 'key squares');
  t = t.replace(/\bkey\s+squares(?:\s*(?:,\s*(?:and|or)\s*|,|and|or|\/)\s*key\s+squares)+\b/gi, 'key squares');
  t = t.replace(/\b(avoid|avoiding|prevent|preventing|stop|stopping|block|blocking|counter|countering)\s+(?=by\b|to\b|for\b|with\b|before\b|after\b|[.,;!?]|$)/gi, '$1 that threat ');
  t = t.replace(/\b(?:by\s+)?(?:play|playing)\s+(?=[—–-]|to\b|for\b|and\b|or\b|[.,;!?]|$)/gi, '');
  t = t.replace(/\b(use|try|consider)\s+(?=to\b|for\b)/gi, '');
  t = t.replace(/\b(promote|capture|attack|defend|develop|castle|fork|pin|skewer|win|threaten|control|retreat|simplify|open|create|gain|play|continue|respond|reply)\s+(?:with|on|via|from|onto|into)\s*(?=[—–])/gi, '$1');
  t = t.replace(/\b(promote|capture|attack|defend|develop|castle|fork|pin|skewer|win|threaten|control|retreat|simplify|open|create|gain|play|continue|respond|reply)\s+(?:with|on|via|from|onto|into)\s+(?=to\b|for\b|and\b|or\b|immediately\b|cleanly\b|safely\b|directly\b|[.,;!?]|$)/gi, '$1 ');
  t = t.replace(/\b(castle)\s+with\s+(?=to\b|[.,;!?]|$)/gi, '$1 ');
  t = t.replace(/\s*\b(?:with|from|via)\s*(?=[—–])/gi, '');
  t = t.replace(/([—–])\s*([—–])+/g, '$1');
  t = t.replace(/\s*\b(?:while|and|or|with|for|by|on|onto|at|to|from)\s*(?=[.,;!?]|$)/gi, '');
  t = t.replace(/\s+([.,;:!?])/g, '$1');
  t = t.replace(/([.,;:])\s*([.,;:!?])/g, '$2');
  t = t.replace(/^[\s.,;:!?—–/-]+/, '');
  t = t.replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:and|or|but|so|then)\s+/i, '').trim();
  if (/^to\s+[a-z]/i.test(t)) t = t.slice(3).trim();
  if (/^[a-z]/.test(t)) t = t[0].toUpperCase() + t.slice(1);

  if (!t || /^(?:compare|contrast)\s+(?:for|with|to|and|or)\b/i.test(t) || isPlaceholderOnly(t)) return '';

  let out = firstSentenceOnly(sanitize(t));
  // Re-scrub SAN, LAN, UCI, and algebraic squares after sanitize() in case lead-in stripping exposed tokens
  out = scrubExactAndSan(out, facts?.san || '')
    .replace(new RegExp(`${BOUND_L}[a-h][1-8]${BOUND_R}`, 'gi'), '')
    .replace(/\(\s*[,;:\s/—–-]*\s*\)/g, ' ')
    .replace(/\[\s*[,;:\s/—–-]*\s*\]/g, ' ')
    .replace(/(?:^|\s)\/(?=\s|$|[.,;!?—–])/g, ' ')
    .replace(/([—–])\s*([—–])+/g, '$1')
    .replace(/\s*\b(?:with|from|via)\s*(?=[—–.,;!?]|$)/gi, '')
    .replace(/\s*\b(?:while|and|or|for|by|on|onto|at|to)\s*(?=[.,;!?]|$)/gi, '')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/^[\s.,;:!?—–/-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  out = out.replace(/^(?:and|or|but|so|then)\s+/i, '').trim();
  if (/^[a-z]/.test(out)) out = out[0].toUpperCase() + out.slice(1);

  if (!out || wordCount(out) < 2 || isPlaceholderOnly(out) || /^(?:compare|contrast)\s+(?:for|with|to|and|or)\b/i.test(out)) {
    return '';
  }
  if (!/[.!?。！？…]$/.test(out) && out.length < MAX_CHARS) out += '.';
  if (wordCount(out) > MAX_WORDS || out.length > MAX_CHARS) out = firstSentenceOnly(sanitize(out));
  return isPlaceholderOnly(out) ? '' : out;
}

function redactOnceKo(text, { fen, move } = {}) {
  if (typeof text !== 'string') return '';
  let out = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)#{1,6}(?=\s|$)/g, '$1')
    .replace(/[*_`>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!out) return '';

  out = out.replace(/^(?:이유|힌트|팁|아이디어|참고|Why|Hint|Tip|Idea)\s*:\s*/i, '');

  const { uci } = extractMoveSquares(move);
  let facts = null;
  try { facts = fen && uci.length >= 4 ? moveFacts(fen, uci) : null; } catch { facts = null; }

  const MARK = '\u0001';
  const PIECE_LAN_EXT_RE = new RegExp(`${BOUND_L}${PIECE_FIG}[a-h][1-8]\\s*[-–→x×]\\s*[a-h][1-8](?:=?${PROMO_FIG})?[+#!?]*${BOUND_R}`, 'g');
  const PAWN_LAN_EXT_RE = new RegExp(`${BOUND_L}${PAWN_FIG}?[a-h][1-8](?:\\s*[-–→]\\s*[a-h][1-8](?:=?${PROMO_FIG})?|\\s*[x×]\\s*[a-h][1-8](?:=?${PROMO_FIG})?)[+#!?]*${BOUND_R}`, 'g');
  const PAWN_PROMO_OPT_EQ_RE = new RegExp(`${BOUND_L}${PAWN_FIG}?(?:[a-h][x×])?[a-h][18]=?${PROMO_FIG}[+#!?]*${BOUND_R}`, 'g');

  // 1. Strip piece/pawn LAN (incl. '→' arrows & omitted '=' promotions) and standalone promotions BEFORE square-range replacement
  out = out
    .replace(PIECE_LAN_EXT_RE, MARK)
    .replace(PAWN_PROMO_LAN_RE, MARK)
    .replace(PAWN_PROMO_OPT_EQ_RE, MARK)
    .replace(PIECE_LAN_RE, MARK);

  // 2. Square ranges (non-LAN) -> diagonal / pawn chain / key squares
  out = out
    .replace(/[a-h][1-8]\s*[-–→]\s*[a-h][1-8]\s*(?:폰\s*사슬|대각선)/gi, (m) => (m.includes('대각선') ? '대각선' : '중앙 폰 사슬'))
    .replace(/[a-h][1-8]\s*[-–→]\s*[a-h][1-8]/gi, '핵심 칸');

  // 3. Castling & square lists (before scrubExactAndSan strips individual SAN squares out of lists like "e4나 d4")
  out = out
    .replace(new RegExp(`${BOUND_L}${CASTLE_CORE}[+#!?]*`, 'g'), '캐슬링')
    .replace(/([가-힣]+)\s+[a-h][1-8]\s*(?:과|와)\s*[a-h][1-8](?=\s|[.,]|$)/gi, '$1')
    .replace(/[a-h][1-8](?:\s*(?:,|과|와|나|이나|또는|및|\/)\s*[a-h][1-8])+/gi, '핵심 칸');

  // 4. Mark move-numbered prefixes, exact SAN, UCI, and remaining piece/capture SAN with MARK before square stripping
  out = out.replace(MOVE_NUM_SAN_RE, '');
  if (facts?.san) {
    const esc = facts.san.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`${BOUND_L}${esc}${BOUND_R}`, 'g'), MARK);
    const baseSan = facts.san.replace(/[+#!?]+$/, '');
    if (baseSan && baseSan !== facts.san) {
      const escBase = baseSan.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`${BOUND_L}${escBase}[+#!?]*${BOUND_R}`, 'g'), MARK);
    }
  }
  out = out
    .replace(PIECE_LAN_RE, MARK)
    .replace(PAWN_LAN_EXT_RE, MARK)
    .replace(UCI_MOVE_RE, MARK)
    .replace(CASTLE_SAN_RE, MARK)
    .replace(PIECE_SAN_RE, MARK)
    .replace(PAWN_CAP_PROMO_SAN_RE, MARK);

  // 5. Clean natural Korean noun/particle combinations before generic square stripping
  out = out
    .replace(/\b[a-h][1-8]\s*에\s*있는\s*무방비\s+/gi, '무방비 ')
    .replace(/\b[a-h][1-8]\s*에\s*있는\s+/gi, '')
    .replace(/안전한\s+[a-h][1-8]\s*칸(으로|로)/gi, '안전한 칸으로')
    .replace(/\b[a-h][1-8]\s*칸/gi, '핵심 칸')
    .replace(/\b[a-h][1-8]\s*(폰|나이트|비숍|룩|퀸|킹|요충지|거점|약점|전진|돌파|반격|핀|포진)/gi, '$1')
    .replace(/(?:약점|거점|요충지)\s+[a-h][1-8](?=을|를|의|에|로|으로|\s|[.,]|$)/gi, (m) => m.replace(/\s+[a-h][1-8]$/, ''))
    .replace(/(?:백|흑)의\s+[a-h][1-8](?=은|는|이|가|을|를|에|에서|의|으로|로|과|와|\s|[.,]|$)/gi, '상대 칸')
    .replace(/[a-h][1-8]의\s+(폰|나이트|비숍|룩|퀸|킹)/gi, '$1')
    .replace(/[a-h][1-8]/gi, '핵심 칸');

  // 6. Remove MARK together with attached Korean particles / orphaned conjunctions ("cxd5를 통해", "Nf3나", "e4 또는 ")
  out = out
    .replace(new RegExp(`${MARK}+\\s*(?:을|를)\\s*통해(?:서)?\\s*`, 'g'), ' ')
    .replace(new RegExp(`(?:,|과|와|이나|나|또는|및)\\s*${MARK}+(?:을|를|이|가|은|는|에|에서|의|으로|로|과|와|나|이나|도|만)?`, 'g'), ' ')
    .replace(new RegExp(`${MARK}+(?:을|를|이|가|은|는|에|에서|의|으로|로|과|와|나|이나|도|만)?\\s*(?:또는|및|이나|나)?\\s*`, 'g'), ' ')
    .replace(new RegExp(MARK, 'g'), ' ');

  // 7. Normalize Korean particles (조사) after batchim-ending placeholders (핵심 칸, 상대 칸, 안전한 칸, 캐슬링)
  const KO_PARTICLES = { 는: '은', 가: '이', 를: '을', 와: '과', 로: '으로' };
  out = out.replace(
    /(핵심 칸|상대 칸|안전한 칸|캐슬링)(은|는|이|가|을|를|과|와|으로|(?<!으)로)(?=$|[\s.,;:!?])/g,
    (_, stem, part) => stem + (KO_PARTICLES[part] || part),
  );

  // 8. Polish delimiters, doubled placeholders, and any residual orphaned conjunctions/particles
  out = out
    .replace(/\(\s*[,;:\s/—–-]*\s*\)/g, ' ')
    .replace(/\[\s*[,;:\s/—–-]*\s*\]/g, ' ')
    .replace(/핵심 칸의\s*핵심 칸/g, '핵심 칸')
    .replace(/핵심 칸\s+(폰|나이트|비숍|룩|퀸|킹)/g, '$1')
    .replace(/([을를이가은는에의로])\s+\1/g, '$1')
    .replace(/(?:^|\s)(?:을|를|이|가|은|는|에|에서|의|으로|로|과|와|이나|나|또는|및)(?=\s|[.,!?]|$)/g, ' ')
    .replace(/^(?:또는|이나|나|및|통해|통해서)\s+/g, '')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/^[\s.,;:!?—–/-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  out = firstSentenceOnly(sanitize(out));
  out = scrubExactAndSan(out, facts?.san || '')
    .replace(/[a-h][1-8]/gi, '')
    .replace(/(?:^|\s)(?:을|를|이|가|은|는|에|에서|의|으로|로|과|와|이나|나|또는|및)(?=\s|[.,!?]|$)/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!out || out.length < 6 || /^(?:핵심 칸|캐슬링|기물|폰)[.!?…]*$/.test(out)) return '';
  if (!/[.!?。！？…]$/.test(out) && out.length < MAX_CHARS) out += '.';
  if (wordCount(out) > MAX_WORDS || out.length > MAX_CHARS) out = firstSentenceOnly(sanitize(out));
  return !out || out.length < 6 ? '' : out;
}

/**
 * Step 2 (Idea) spoiler-free formatter: redacts algebraic square names, UCI, and SAN tokens
 * while preserving 1 crisp sentence (<= 25 words, <= 180 chars).
 */
export function formatPrincipleHint(text, { fen, move, lang = 'en' } = {}) {
  const l = normalizeLang(lang);
  if (l === 'ko') {
    const cleaned = redactOnceKo(text, { fen, move });
    if (cleaned) return cleaned;

    if (fen && move) {
      try {
        const fb = explainMove({ fen, best: move }, { lang: 'ko' });
        const fbClean = redactOnceKo(fb, { fen, move });
        if (fbClean) return fbClean;
      } catch { /* fall through */ }
    }

    return t('hint.genericPrinciple', {}, 'ko');
  }

  const cleaned = redactOnce(text, { fen, move });
  if (cleaned) return cleaned;

  if (fen && move) {
    try {
      const fb = explainMove({ fen, best: move });
      const fbClean = redactOnce(fb, { fen, move });
      if (fbClean) return fbClean;
    } catch { /* fall through */ }
  }

  return GENERIC_PRINCIPLE;
}
