// Superhuman Vision branching future-path builder (M7.10 / issue #84, polished in issue #92 & #98).
// Pure logic (no DOM, no engine): converts a MultiPV=3 Stockfish result into up to 3 legal
// 2-ply candidate branches sorted best-first from opponent's POV (default maxPlies = 2:
// oppMove -> userReply, or up to maxPlies when overridden) with likelihood tiers
// (thickness & opacity) and user-POV outcome tiers (color & eval labels).
import { parseFen, applyMove, moveFacts, sanOf, legalMoves } from './san.js';
import { scoreOf, negate, scoreToCp } from './blunder.js';
import { normalizeLang, t } from './i18n.js';

export const VISION_MAX_BRANCHES = 3;
export const VISION_MAX_PLIES = 2;

export const normalizeVisionPhase = (phase) => (phase === 'plan' ? 'plan' : 'vision');

export const VISION_TIERS = Object.freeze({
  1: Object.freeze({
    tier: 1,
    opacityStart: 0.80,
    opacityEnd: 0.55,
    oppWidth: 2.8,
    userWidth: 2.4,
    badgeRadius: 3.3,
  }),
  2: Object.freeze({
    tier: 2,
    opacityStart: 0.50,
    opacityEnd: 0.32,
    oppWidth: 2.0,
    userWidth: 1.7,
    badgeRadius: 3.0,
  }),
  3: Object.freeze({
    tier: 3,
    opacityStart: 0.30,
    opacityEnd: 0.20,
    oppWidth: 1.35,
    userWidth: 1.2,
    badgeRadius: 2.7,
  }),
});

export const VISION_OUTCOMES = Object.freeze({
  winning: Object.freeze({
    id: 'winning',
    stroke: '#10b981',
    badgeFill: '#059669',
    badgeStroke: '#fbbf24',
    chipBg: 'rgba(16,185,129,0.16)',
    chipBorder: 'rgba(251,191,36,0.60)',
    chipText: '#fde68a',
  }),
  steady: Object.freeze({
    id: 'steady',
    stroke: '#06b6d4',
    badgeFill: '#0284c7',
    badgeStroke: '#bae6fd',
    chipBg: 'rgba(6,182,212,0.16)',
    chipBorder: 'rgba(56,189,248,0.55)',
    chipText: '#bae6fd',
  }),
  counterplay: Object.freeze({
    id: 'counterplay',
    stroke: '#f43f5e',
    badgeFill: '#e11d48',
    badgeStroke: '#fb923c',
    chipBg: 'rgba(244,63,94,0.16)',
    chipBorder: 'rgba(251,146,60,0.60)',
    chipText: '#fecdd3',
  }),
});

const UCI_RE = /^([a-h])([1-8])([a-h])([1-8])([qrbn])?$/i;
const round2 = (n) => Math.round(n * 100) / 100;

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

function formatUserEval(userScore) {
  if (!userScore) return '';
  if (userScore.mate != null) {
    if (userScore.mate === 0) return '0.0';
    const n = Math.max(1, Math.floor(Math.abs(userScore.mate)));
    return userScore.mate > 0 ? `+M${n}` : `-M${n}`;
  }
  if (userScore.cp == null || !Number.isFinite(userScore.cp)) return '';
  const rounded = Math.round((userScore.cp / 100) * 10) / 10;
  if (rounded === 0 || Object.is(rounded, -0)) return '0.0';
  return rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1);
}

function resolveOutcomeTier(userCp) {
  if (userCp != null && Number.isFinite(userCp)) {
    if (userCp >= 150) return 'winning';
    if (userCp >= 30) return 'steady';
  }
  return 'counterplay';
}

function formatBranchLineText(fen, steps) {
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
  return tokens.join(' ');
}

function stepOpacityAt(tierSpec, index, total) {
  if (total <= 1) return tierSpec.opacityStart;
  const tFrac = index / (total - 1);
  return round2(tierSpec.opacityStart + (tierSpec.opacityEnd - tierSpec.opacityStart) * tFrac);
}

/**
 * Build up to `maxBranches` (default 3) legal Superhuman Vision candidate replies / future paths
 * from a MultiPV Stockfish result (`fen`, opponent to move), strictly sorted best-first from the
 * opponent's POV (highest opponent eval / shortest opponent mate first, ties broken by `multipv`).
 * Each branch traces up to `maxPlies` (default 2: opponent candidate move -> user's best reply;
 * pass `maxPlies: 1` for 1-ply or `maxPlies: 3` for oppReply -> yourReply -> oppFollowup) with:
 *  - optional `phase` ('vision' default on opponent's turn vs 'plan' on user's turn for enemy's presumed replies)
 *  - likelihood tier (1|2|3) -> thickness & opacity (0.80->0.55, 0.50->0.32, 0.30->0.20)
 *  - user-POV outcome tier ('winning' >= +1.5, 'steady' +0.3..+1.5, 'counterplay' < +0.3) -> color
 *  - side style ('opp' dashed vs 'user' solid), `userReply`/`userReplySan`, and localized paired chip/tooltip summaries.
 */
export function buildVisionBranches(fen, res, opts = {}) {
  try {
    if (typeof fen !== 'string') return [];
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 2 || (parts[1] !== 'w' && parts[1] !== 'b')) return [];
    const pos = parseFen(fen);
    if (!pos || !hasBothKings(pos.board)) return [];
    const rootLegal = legalMoves(fen);
    if (!rootLegal.length) return [];

    if (!res || typeof res !== 'object') return [];
    const rawMaxBranches = opts && typeof opts === 'object' ? opts.maxBranches : undefined;
    const maxBranches = rawMaxBranches === undefined
      ? VISION_MAX_BRANCHES
      : (Number.isFinite(rawMaxBranches) ? Math.max(0, Math.floor(rawMaxBranches)) : 0);
    const rawMaxPlies = opts && typeof opts === 'object' ? opts.maxPlies : undefined;
    const maxPlies = rawMaxPlies === undefined
      ? VISION_MAX_PLIES
      : (Number.isFinite(rawMaxPlies) ? Math.max(0, Math.floor(rawMaxPlies)) : 0);
    if (maxBranches <= 0 || maxPlies <= 0) return [];

    const rawLines = Array.isArray(res.lines) && res.lines.length
      ? res.lines.slice()
      : (res.best || (Array.isArray(res.pv) && res.pv.length)
          ? [{ best: res.best, evalCp: res.evalCp, mate: res.mate, pv: res.pv, multipv: 1 }]
          : []);
    if (!rawLines.length) return [];

    rawLines.sort((a, b) => {
      const sa = scoreToCp(scoreOf(a));
      const sb = scoreToCp(scoreOf(b));
      if (sa !== null && sb !== null) {
        if (sb !== sa) return sb - sa;
      } else if (sa !== null) {
        return -1;
      } else if (sb !== null) {
        return 1;
      }
      const ma = Number.isFinite(a?.multipv) ? a.multipv : 99;
      const mb = Number.isFinite(b?.multipv) ? b.multipv : 99;
      return ma - mb;
    });

    const oppColor = pos.turn;
    const userColor = oppColor === 'w' ? 'b' : 'w';
    const lang = normalizeLang(opts?.lang);
    const phase = normalizeVisionPhase(opts?.phase);
    const seenOppMoves = new Set();
    const branches = [];

    for (let li = 0; li < rawLines.length && branches.length < maxBranches; li++) {
      const line = rawLines[li];
      if (!line || typeof line !== 'object') continue;
      const firstFromPv = Array.isArray(line.pv) && line.pv.length ? parseUci(line.pv[0]) : null;
      const firstFromBest = line.best ? parseUci(line.best) : null;
      const firstParsed = firstFromPv || firstFromBest;
      if (!firstParsed) continue;
      if (seenOppMoves.has(firstParsed.uci)) continue;

      const rawMoves = Array.isArray(line.pv) && line.pv.length ? line.pv.slice(0, maxPlies) : [firstParsed.uci];
      let curFen = fen;
      const rawSteps = [];

      for (let i = 0; i < Math.min(rawMoves.length, maxPlies); i++) {
        const parsed = parseUci(rawMoves[i]);
        if (!parsed) break;
        const nextFen = applyMove(curFen, parsed.uci);
        if (!nextFen) break;
        const facts = moveFacts(curFen, parsed.uci);
        let san = facts?.san || sanOf(curFen, parsed.uci);
        if (!san) break;
        const nextLegal = legalMoves(nextFen);
        const isMate = Boolean(facts?.check && nextLegal.length === 0);
        if (isMate && !san.endsWith('#')) san = san.replace(/\+$/, '') + '#';
        else if (!isMate && san.endsWith('#')) san = san.replace(/#$/, '+');

        const ply = i + 1;
        rawSteps.push({
          ply,
          side: i % 2 === 0 ? 'opp' : 'user',
          from: parsed.from,
          to: parsed.to,
          promotion: parsed.promotion,
          san,
          uci: parsed.uci,
        });
        curFen = nextFen;
        if (nextLegal.length === 0) break;
      }

      if (!rawSteps.length) continue;
      seenOppMoves.add(rawSteps[0].uci);

      const branchNum = branches.length + 1;
      const tier = Math.min(3, Math.max(1, branchNum));
      const tierSpec = VISION_TIERS[tier];

      const oppScore = scoreOf(line) || (li === 0 ? scoreOf(res) : null);
      const userScore = oppScore ? negate(oppScore) : null;
      const userCp = userScore ? scoreToCp(userScore) : null;
      const outcomeTier = resolveOutcomeTier(userCp);
      const outcomeSpec = VISION_OUTCOMES[outcomeTier];
      const evalLabel = formatUserEval(userScore);

      const steps = rawSteps.map((s, idx) => ({
        ...s,
        opacity: stepOpacityAt(tierSpec, idx, rawSteps.length),
        strokeWidth: s.side === 'opp' ? tierSpec.oppWidth : tierSpec.userWidth,
      }));

      const oppPrefix = oppColor === 'b' ? '…' : '';
      const userReply = steps[1] || null;
      const userReplySan = userReply?.san || null;
      const replyPart = userReplySan ? ` → ${userReplySan}` : '';
      const evalPart = evalLabel ? ` (${evalLabel})` : '';
      const chipLabel = `${branchNum}. ${oppPrefix}${steps[0].san}${replyPart}${evalPart}`;
      const lineText = formatBranchLineText(fen, steps);
      const outcomeLabel = t(`vision.tier.${outcomeTier}`, {}, lang);

      branches.push({
        branch: branchNum,
        tier,
        phase,
        oppColor,
        userColor,
        oppMove: steps[0],
        oppSan: steps[0].san,
        userReply,
        userReplySan,
        evalCp: userScore?.cp ?? null,
        mate: userScore?.mate ?? null,
        evalLabel,
        outcomeTier,
        outcomeLabel,
        color: outcomeSpec.stroke,
        badgeFill: outcomeSpec.badgeFill,
        badgeStroke: outcomeSpec.badgeStroke,
        chipBg: outcomeSpec.chipBg,
        chipBorder: outcomeSpec.chipBorder,
        chipText: outcomeSpec.chipText,
        opacityStart: tierSpec.opacityStart,
        opacityEnd: tierSpec.opacityEnd,
        strokeWidth: tierSpec.oppWidth,
        badgeRadius: tierSpec.badgeRadius,
        chipLabel,
        lineText,
        summary: `${chipLabel} · ${outcomeLabel} — ${lineText}`,
        steps,
      });
    }

    return branches;
  } catch {
    return [];
  }
}
