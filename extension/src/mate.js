// Forced mate sequence builder (issue #28). Pure logic (no DOM, no engine):
// walks legal PV plies via san.js when Stockfish confirms mate > 0.
import { parseFen, applyMove, moveFacts, sanOf, legalMoves } from './san.js';
import { normalizeLang, t } from './i18n.js';

export const MATE_MAX_PLIES = 7;
export const MATE_FOLLOW_OPACITIES = Object.freeze([1, 0.55, 0.42, 0.32, 0.24, 0.2, 0.17]);

const UCI_RE = /^([a-h])([1-8])([a-h])([1-8])([qrbn])?$/i;

function parseUci(move) {
  if (!move) return null;
  const raw = typeof move === 'string'
    ? move.trim()
    : (typeof move === 'object' ? `${move.from || ''}${move.to || ''}${move.promotion || ''}`.trim() : '');
  const m = UCI_RE.exec(raw);
  if (!m) return null;
  const from = m[1].toLowerCase() + m[2];
  const to = m[3].toLowerCase() + m[4];
  const promotion = m[5] ? m[5].toLowerCase() : null;
  return { from, to, promotion, uci: from + to + (promotion || '') };
}

function hasBothKings(board) {
  let w = false, b = false;
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      if (board[r][f] === 'K') w = true;
      else if (board[r][f] === 'k') b = true;
    }
  }
  return w && b;
}

/** Progressive opacity for step `ply` (1-based: step 1 bright = 1, follow-ups progressively dimmed). */
export function stepOpacity(ply) {
  const p = Number(ply);
  if (!Number.isFinite(p) || p <= 1) return 1;
  const idx = Math.floor(p) - 1;
  if (idx < MATE_FOLLOW_OPACITIES.length) return MATE_FOLLOW_OPACITIES[idx];
  return Math.max(0.12, Math.round(0.17 * (0.85 ** (idx - MATE_FOLLOW_OPACITIES.length + 1)) * 100) / 100);
}

/** Convert a legal UCI move in `fen` to SAN notation, or null if invalid/illegal. */
export function moveToSan(fen, uci) {
  const parsed = parseUci(uci);
  if (!parsed) return null;
  const nextFen = applyMove(fen, parsed.uci);
  if (!nextFen) return null;
  const facts = moveFacts(fen, parsed.uci);
  let san = facts?.san || sanOf(fen, parsed.uci);
  if (!san) return null;
  const isMate = Boolean(facts?.check && legalMoves(nextFen).length === 0);
  if (isMate && !san.endsWith('#')) san = san.replace(/\+$/, '') + '#';
  else if (!isMate && san.endsWith('#')) san = san.replace(/#$/, '+');
  return san;
}

function formatLineText(fen, steps, truncated) {
  const parts = fen.trim().split(/\s+/);
  let turn = parts[1] === 'b' ? 'b' : 'w';
  const rawFull = parseInt(parts[5], 10);
  let moveNum = Number.isFinite(rawFull) && rawFull >= 1 ? rawFull : 1;
  const tokens = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (turn === 'w') {
      tokens.push(`${moveNum}. ${s.san}`);
      turn = 'b';
    } else {
      if (i === 0) tokens.push(`${moveNum}... ${s.san}`);
      else tokens.push(s.san);
      turn = 'w';
      moveNum++;
    }
  }
  return tokens.join(' ') + (truncated ? ' …' : '');
}

/**
 * Build a validated, progressively dimmed forced-mate move sequence from FEN + Stockfish result.
 * Only builds when `Number.isFinite(mate) && mate > 0` with a valid FEN and non-empty legal PV.
 * Returns `{ mateIn, steps, summary, lineText }` or `null`.
 */
export function buildMateSequence(fen, analysis = {}, opts = {}) {
  try {
    if (typeof fen !== 'string') return null;
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 2 || (parts[1] !== 'w' && parts[1] !== 'b')) return null;
    const pos = parseFen(fen);
    if (!pos || !hasBothKings(pos.board)) return null;

    if (!analysis || typeof analysis !== 'object') return null;
    const { mate, pv, best } = analysis;
    if (!Number.isFinite(mate) || mate <= 0) return null;
    const mateIn = Math.floor(mate);
    if (mateIn < 1) return null;
    if (!Array.isArray(pv) || pv.length === 0) return null;

    const rawMax = opts && typeof opts === 'object' ? opts.maxPlies : undefined;
    const maxPlies = rawMax === undefined
      ? MATE_MAX_PLIES
      : (Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : 0);
    const limit = Math.min(pv.length, maxPlies, mateIn * 2 - 1);
    if (limit <= 0) return null;

    const firstParsed = parseUci(pv[0]);
    if (!firstParsed) return null;
    if (best != null) {
      const bestParsed = parseUci(best);
      if (bestParsed) {
        const promoCompat = !bestParsed.promotion && firstParsed.promotion === 'q'
          && bestParsed.uci === firstParsed.from + firstParsed.to;
        if (bestParsed.uci !== firstParsed.uci && !promoCompat) return null;
      }
    }

    let curFen = fen;
    const steps = [];
    let endedInMate = false;

    for (let i = 0; i < limit; i++) {
      const parsed = parseUci(pv[i]);
      if (!parsed) break;
      const nextFen = applyMove(curFen, parsed.uci);
      if (!nextFen) break;
      const facts = moveFacts(curFen, parsed.uci);
      let san = facts?.san || sanOf(curFen, parsed.uci);
      if (!san) break;
      const isMate = Boolean(facts?.check && legalMoves(nextFen).length === 0);
      if (isMate && !san.endsWith('#')) san = san.replace(/\+$/, '') + '#';
      else if (!isMate && san.endsWith('#')) san = san.replace(/#$/, '+');

      const ply = i + 1;
      steps.push({
        ply,
        side: ply % 2 === 1 ? 'user' : 'opp',
        from: parsed.from,
        to: parsed.to,
        promotion: parsed.promotion,
        san,
        uci: parsed.uci,
        opacity: stepOpacity(ply),
      });
      curFen = nextFen;
      if (isMate) {
        endedInMate = true;
        break;
      }
    }

    if (!steps.length) return null;
    const lang = normalizeLang(opts?.lang);
    const truncated = !endedInMate && steps.length < mateIn * 2 - 1;
    return {
      mateIn,
      steps,
      summary: lang === 'en' ? `Mate in ${mateIn}` : t('mate.summary', { n: mateIn }, lang),
      lineText: formatLineText(fen, steps, truncated),
    };
  } catch {
    return null;
  }
}
