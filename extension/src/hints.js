// Progressive 3-step Hint Ladder (issue #43). Pure logic (no DOM, no engine).
import { parseFen, moveFacts } from './san.js';
import { MAX_WORDS, MAX_CHARS, sanitize, explainMove } from './explainer.js';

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

export const hintLevelList = () => Object.values(HINT_LEVELS).map(({ id, label, title }) => ({ id, label, title }));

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
export function formatPieceHint(fen, move) {
  const { from, to, uci } = extractMoveSquares(move);
  if (!from) return { heading: 'Move this piece', from: null };

  try {
    const facts = uci.length >= 4 ? moveFacts(fen, uci) : null;
    if (facts) {
      if (facts.castle) return { heading: 'Castle', from };
      if (facts.piece) return { heading: `Move your ${facts.piece}`, from };
    }

    const pos = parseFen(fen);
    if (pos) {
      const f = from.charCodeAt(0) - 97;
      const r = Number(from[1]) - 1;
      const piece = pos.board[r]?.[f];
      if (piece && (piece === piece.toUpperCase() ? 'w' : 'b') === pos.turn) {
        const t = piece.toLowerCase();
        if (t === 'k' && to && Number(to[1]) - 1 === r && Math.abs((to.charCodeAt(0) - 97) - f) === 2) {
          return { heading: 'Castle', from };
        }
        const name = PIECE_NAMES[t];
        if (name) return { heading: `Move your ${name}`, from };
      }
    }
  } catch { /* fall through to safe fallback */ }

  return { heading: 'Move this piece', from };
}

const CASTLE_SAN_RE = /(^|[\s(\["'“‘])(?:O-O(?:-O)?|0-0(?:-0)?)[+#!?]*(?=$|[\s.,;:!?)\]"'”’])/g;
const PIECE_SAN_RE = /(^|[\s(\["'“‘])[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8](?:=[QRBN])?[+#!?]*(?=$|[\s.,;:!?)\]"'”’])/g;
const PAWN_CAP_PROMO_SAN_RE = /(^|[\s(\["'“‘])(?:[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8]=[QRBN])[+#!?]*(?=$|[\s.,;:!?)\]"'”’])/g;
const UCI_MOVE_RE = /\b[a-h][1-8][a-h][1-8][qrbnQRBN]?\b/gi;
const MOVE_NUM_SAN_RE = /(?:^|(?<=[\s(\["'“‘]))\d{1,3}\s*\.{1,3}\s*(?=(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8]|[a-h]x[a-h][1-8]|[a-h][1-8]=[QRBN]|[a-h][1-8])[+#!?]*(?=$|[\s.,;:!?)\]"'”’]))/gi;

const wordCount = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

function firstSentenceOnly(s) {
  const idx = s.search(/[.!?。！？]\s+\S/);
  return idx >= 0 ? s.slice(0, idx + 1).trim() : s;
}

function redactOnce(text, { fen, move } = {}) {
  if (typeof text !== 'string') return '';
  let t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';

  // Diagonal / pawn-chain square ranges
  t = t.replace(/\b[a-h][1-8]\s*[-–]\s*[a-h][1-8]\s+(diagonal|pawn\s+chain)\b/gi, '$1');
  t = t.replace(/\b[a-h][1-8]\s*[-–]\s*[a-h][1-8]\b/gi, 'key squares');

  // Strip leading move-sequence prefixes (e.g. "1. e4 e5 2. Nf3 develops...")
  t = t.replace(/^(?:\s*(?:\d{1,3}\s*\.{1,3}\s*)?(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN](?:[a-h][1-8]?|[1-8])?x?[a-h][1-8](?:=[QRBN])?|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)[+#!?]*\s+)+(?=(?!(?:pawn|knight|bishop|rook|queen|king|square|push|break|advance|outpost)\b)[A-Za-z]{2,})/i, '');

  // Strip move numbers paired with moves (e.g. "1. e4", "24... Re1+")
  t = t.replace(MOVE_NUM_SAN_RE, '');

  // Strip exact SAN for the candidate move if available
  const { uci } = extractMoveSquares(move);
  let facts = null;
  try { facts = fen && uci.length >= 4 ? moveFacts(fen, uci) : null; } catch { facts = null; }
  if (facts?.san) {
    const esc = facts.san.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`(^|[\\s(\\[\\"'“‘])${esc}(?=$|[\\s.,;:!?\\)\\]\\"'”’])`, 'g'), '$1');
    const baseSan = facts.san.replace(/[+#!?]+$/, '');
    if (baseSan && baseSan !== facts.san) {
      const escBase = baseSan.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`(^|[\\s(\\[\\"'“‘])${escBase}[+#!?]*(?=$|[\\s.,;:!?\\)\\]\\"'”’])`, 'g'), '$1');
    }
  }

  // Strip UCI moves, castling SAN, piece SAN, and pawn capture/promotion SAN
  t = t.replace(UCI_MOVE_RE, '');
  t = t.replace(CASTLE_SAN_RE, '$1');
  t = t.replace(PIECE_SAN_RE, '$1');
  t = t.replace(PAWN_CAP_PROMO_SAN_RE, '$1');

  // Strip "from e2 to e4" ranges
  t = t.replace(/\bfrom\s+[a-h][1-8][+#!?]*\s+to\s+[a-h][1-8][+#!?]*\b/gi, '');

  // Smooth "the d5 square" / "vulnerable f7 square" / "square f7"
  t = t.replace(/\b(?:the|a|an)\s+[a-h][1-8]\s+square\b/gi, 'a key square');
  t = t.replace(/\b[a-h][1-8]\s+square\b/gi, 'square');
  t = t.replace(/\bsquare\s+[a-h][1-8]\b/gi, 'key square');

  // Smooth "<sq> pawn/knight/.../push/break"
  t = t.replace(/\b[a-h][1-8][+#!?]*\s+(push|break)\b/gi, 'pawn $1');
  t = t.replace(/\b[a-h][1-8][+#!?]*\s+(pawn|knight|bishop|rook|queen|king|advance|outpost)\b/gi, '$1');
  t = t.replace(/\bpawn\s+pawn\b/gi, 'pawn');

  // Strip prepositional square targets ("on g5", "to c3", "onto g7")
  t = t.replace(/\s*\b(?:on|onto|at|to|into|toward|towards|via|from|near|around|over|along)\s+(?:the\s+)?[a-h][1-8][+#!?]*(?:\s+(?:and|or)\s+[a-h][1-8][+#!?]*)*(?=$|[\s.,;:!?)\]"'”’])/gi, '');

  // Smooth verb + square clauses
  t = t.replace(/(?:,\s*)?\b(?:before|after|without)\s+playing\s+[a-h][1-8][+#!?]*(?:\s+(?:and|or)\s+[a-h][1-8][+#!?]*)*(?=$|[\s.,;:!?)\]"'”’])/gi, '');
  t = t.replace(/\bprepare\s+[a-h][1-8][+#!?]*\s+to\b/gi, 'prepare to');
  t = t.replace(/\b(advance|push|play|playing|move|moving)\s+[a-h][1-8][+#!?]*(?=$|[\s.,;:!?)\]"'”’])/gi, '$1');
  t = t.replace(/\b(capture|recapture|take|taking)\s+[a-h][1-8][+#!?]*(?=$|[\s.,;:!?)\]"'”’])/gi, '$1');
  t = t.replace(/\b(prevent|stop)\s+(?:(?:White|Black)[’']s\s+)?[a-h][1-8][+#!?]*(?=$|[\s.,;:!?)\]"'”’])/gi, '$1 that advance');
  t = t.replace(/\s*\bwith\s+[a-h][1-8][+#!?]*(?:\s+(?:or|and)\s+[a-h][1-8][+#!?]*)*(?=$|[\s.,;:!?)\]"'”’])/gi, '');

  // Any remaining square lists or standalone algebraic squares
  t = t.replace(/\b[a-h][1-8][+#!?]*(?:\s*(?:,|and|or|\/)\s*[a-h][1-8][+#!?]*)+\b/gi, 'key squares');
  t = t.replace(/(?:White|Black)[’']s\s+[a-h][1-8][+#!?]*(?=$|[\s.,;:!?)\]"'”’])/gi, 'the enemy pawn');
  t = t.replace(/\b[a-h][1-8][+#!?]*(?=$|[\s.,;:!?)\]"'”’])/gi, 'key squares');

  // Clean dangling phrases left after SAN/square removal
  t = t.replace(/\b(?:by\s+)?(?:play|playing)\s+(?=to\b|for\b|and\b|or\b|[.,;!?]|$)/gi, '');
  t = t.replace(/\b(castle)\s+with\s+(?=to\b|[.,;!?]|$)/gi, '$1 ');
  t = t.replace(/\bkey squares\s+key squares\b/gi, 'key squares');
  t = t.replace(/\s*\b(?:while|and|or|with|for|by|on|onto|at|to|from)\s*(?=[.,;!?]|$)/gi, '');
  t = t.replace(/\s+([.,;:!?])/g, '$1');
  t = t.replace(/([.,;:])\s*([.,;:!?])/g, '$2');
  t = t.replace(/^[\s.,;:!?-]+/, '');
  t = t.replace(/\s+/g, ' ').trim();
  if (/^to\s+[a-z]/i.test(t)) t = t.slice(3).trim();
  if (/^[a-z]/.test(t)) t = t[0].toUpperCase() + t.slice(1);

  if (!t) return '';
  let out = firstSentenceOnly(sanitize(t));
  // Re-run square/SAN scrub in case sanitize stripped lead-in/formatting around a token
  out = out.replace(UCI_MOVE_RE, '').replace(/\b[a-h][1-8]\b/gi, '').replace(/\s+([.,;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
  if (!out || wordCount(out) < 2) return '';
  if (!/[.!?。！？…]$/.test(out) && out.length < MAX_CHARS) out += '.';
  if (wordCount(out) > MAX_WORDS || out.length > MAX_CHARS) out = firstSentenceOnly(sanitize(out));
  return out;
}

/**
 * Step 2 (Idea) spoiler-free formatter: redacts algebraic square names, UCI, and SAN tokens
 * while preserving 1 crisp sentence (<= 25 words, <= 180 chars).
 */
export function formatPrincipleHint(text, { fen, move } = {}) {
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
