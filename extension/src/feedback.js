// "I'll play myself" (Feedback Mode, issue #29): zero live help during play, post-game analysis & coaching takeaway.
// Pure logic (no DOM, no chrome runtime dependency except optional storage injection).
import { cleanMoves } from './board.js';
import { legalMoves, applyMove, moveFacts, sanOf, positionKey } from './san.js';
import { scoreOf, negate, classifyMove } from './blunder.js';
import { buildRecap } from './recap.js';
import { sanitize } from './explainer.js';
import { normalizeLang, t } from './i18n.js';

export const FEEDBACK_MODE_KEY = 'chessmate.feedbackMode';
export const DEFAULT_FEEDBACK_MODE = false;
export const COACHING_MODE_KEY = 'chessmate.coachingMode';
export const DEFAULT_COACHING_MODE = 'full';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const MAX_TAKEAWAY_WORDS = 25;

export const COACHING_MODES = Object.freeze({
  mastermind: Object.freeze({
    id: 'mastermind',
    label: 'Mastermind',
    title: 'Full overlay on your turn + Superhuman Vision branching future paths on opponent’s turn',
  }),
  full: Object.freeze({
    id: 'full',
    label: 'Full overlay',
    title: 'Full guidance for every move (arrows, Why, threats, hints)',
  }),
  point: Object.freeze({
    id: 'point',
    label: 'Point coaching',
    title: 'Play independently with per-move feedback',
  }),
  post_game: Object.freeze({
    id: 'post_game',
    label: 'Post-game feedback',
    title: 'Zero live help during play; post-game review & perceived rating after',
  }),
  disabled: Object.freeze({
    id: 'disabled',
    label: 'Disabled',
    title: 'Completely off (zero engine, zero overlays, zero LLM, zero recap)',
  }),
});

const defaultStorage = () => globalThis.chrome?.storage?.local;

export const normalizeCoachingMode = (v) => (
  typeof v === 'string' && Object.hasOwn(COACHING_MODES, v) ? v : DEFAULT_COACHING_MODE
);

export const coachingModeList = (lang = 'en') => {
  const l = normalizeLang(lang);
  return Object.values(COACHING_MODES).map(({ id, label, title }) => ({
    id,
    label: l === 'en' ? label : t(`coaching.${id}.label`, {}, l),
    title: l === 'en' ? title : t(`coaching.${id}.title`, {}, l),
  }));
};

export async function loadCoachingMode(storage = defaultStorage()) {
  if (!storage || typeof storage.get !== 'function') return DEFAULT_COACHING_MODE;
  try {
    const res = await storage.get(COACHING_MODE_KEY);
    const raw = res?.[COACHING_MODE_KEY];
    if (raw !== undefined && raw !== null) return normalizeCoachingMode(raw);
    const legacy = await storage.get(FEEDBACK_MODE_KEY);
    if (legacy?.[FEEDBACK_MODE_KEY] === true) return 'post_game';
    return DEFAULT_COACHING_MODE;
  } catch {
    return DEFAULT_COACHING_MODE;
  }
}

export async function saveCoachingMode(mode, storage = defaultStorage()) {
  const m = normalizeCoachingMode(mode);
  if (!storage) return m;
  try {
    await storage.set({
      [COACHING_MODE_KEY]: m,
      [FEEDBACK_MODE_KEY]: m === 'post_game',
    });
  } catch { /* ignore: applies for this session */ }
  return m;
}

export const normalizeFeedbackMode = (v) => (typeof v === 'boolean' ? v : DEFAULT_FEEDBACK_MODE);

export async function loadFeedbackMode(storage = defaultStorage()) {
  if (!storage || typeof storage.get !== 'function') return DEFAULT_FEEDBACK_MODE;
  try {
    const res = await storage.get(COACHING_MODE_KEY);
    const raw = res?.[COACHING_MODE_KEY];
    if (raw !== undefined && raw !== null) return normalizeCoachingMode(raw) === 'post_game';
    const v = (await storage.get(FEEDBACK_MODE_KEY))?.[FEEDBACK_MODE_KEY];
    return typeof v === 'boolean' ? v : DEFAULT_FEEDBACK_MODE;
  } catch {
    return DEFAULT_FEEDBACK_MODE;
  }
}

export async function saveFeedbackMode(enabled, storage = defaultStorage()) {
  const v = !!enabled;
  if (!storage) return v;
  try {
    await storage.set({
      [FEEDBACK_MODE_KEY]: v,
      [COACHING_MODE_KEY]: v ? 'post_game' : 'full',
    });
  } catch { /* ignore: applies for this session */ }
  return v;
}

const uciOf = (m) => (!m ? '' : typeof m === 'string' ? m : `${m.from || ''}${m.to || ''}${m.promotion || ''}`);

function parseSanToken(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  s = s.replace(/[+#!?]+$/, '');
  s = s.replace(/e\.p\.$/i, '');
  if (/^(?:O-O-O|0-0-0)$/i.test(s)) return { kind: 'castle', castle: 'queenside', base: 'O-O-O' };
  if (/^(?:O-O|0-0)$/i.test(s)) return { kind: 'castle', castle: 'kingside', base: 'O-O' };
  // Normalize omitted '=' in pawn promotion like e8Q -> e8=Q
  s = s.replace(/^([a-h](?:x[a-h])?[18])([QRBN])$/, '$1=$2');
  if (/^[KQRBN]/.test(s)) {
    const m = /^([KQRBN])([a-h])?([1-8])?(x)?([a-h][1-8])$/.exec(s);
    if (!m) return null;
    return {
      kind: 'piece',
      type: m[1].toLowerCase(),
      fromFile: m[2] || null,
      fromRank: m[3] || null,
      capture: !!m[4],
      to: m[5],
      promotion: null,
      base: s,
    };
  }
  const pm = /^(?:([a-h])x)?([a-h][1-8])(?:=([QRBN]))?$/.exec(s);
  if (!pm) return null;
  return {
    kind: 'pawn',
    type: 'p',
    fromFile: pm[1] || pm[2][0],
    fromRank: null,
    capture: !!pm[1],
    to: pm[2],
    promotion: pm[3] ? pm[3].toLowerCase() : null,
    base: s,
  };
}

function matchSanToLegalUci(fen, rawTok) {
  const parsed = parseSanToken(rawTok);
  if (!parsed) return null;
  const legal = legalMoves(fen);
  if (!legal.length) return null;

  const exact = [];
  const structural = [];
  for (const uci of legal) {
    const facts = moveFacts(fen, uci);
    if (!facts) continue;
    const canonBase = facts.san ? facts.san.replace(/[+#]+$/, '') : '';
    if (canonBase === parsed.base) exact.push({ uci, facts });

    if (parsed.kind === 'castle') {
      if (facts.castle === parsed.castle) structural.push({ uci, facts });
      continue;
    }
    if (facts.type !== parsed.type) continue;
    if (uci.slice(2, 4) !== parsed.to) continue;
    if (parsed.fromFile && uci[0] !== parsed.fromFile) continue;
    if (parsed.fromRank && uci[1] !== parsed.fromRank) continue;
    if (parsed.capture !== Boolean(facts.captured)) continue;
    const uciPromo = uci[4] || null;
    if (parsed.promotion !== uciPromo) continue;
    structural.push({ uci, facts });
  }

  if (exact.length === 1) return exact[0];
  if (structural.length === 1) return structural[0];
  return null;
}

/**
 * Replay `cleanMoves(moves)` from START_FEN via `san.js` to produce per-ply positions.
 * Stops safely on any invalid or ambiguous SAN without throwing.
 * Returns [{ ply, moveNumber, mover: 'user'|'opp', san, uci, fenBefore, fenAfter }].
 */
export function buildGamePositions(moves, orient = 'w') {
  if (!Array.isArray(moves) || !moves.length) return [];
  const userColor = orient === 'b' ? 'b' : 'w';
  let tokens;
  try {
    tokens = cleanMoves(moves);
  } catch {
    return [];
  }
  const out = [];
  let fen = START_FEN;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok || /^e\.p\.$/i.test(tok)) continue;
    let matched;
    try {
      matched = matchSanToLegalUci(fen, tok);
    } catch {
      break;
    }
    if (!matched) break;
    const nextFen = applyMove(fen, matched.uci);
    if (!nextFen) break;
    const ply = out.length + 1;
    const turn = ply % 2 === 1 ? 'w' : 'b';
    out.push({
      ply,
      moveNumber: Math.ceil(ply / 2),
      mover: turn === userColor ? 'user' : 'opp',
      san: matched.facts?.san || tok,
      uci: matched.uci,
      fenBefore: fen,
      fenAfter: nextFen,
    });
    fen = nextFen;
  }
  return out;
}

function clampTakeaway(text) {
  const cleaned = sanitize(text);
  if (cleaned) return cleaned;
  return 'Keep checking opponent threats and candidate moves on critical turns.';
}

/**
 * Deterministic 1-sentence (<= 25 words) actionable coaching takeaway from `recap`.
 */
export function buildEngineTakeaway(recap, opts = {}) {
  const ko = normalizeLang(opts?.lang ?? recap?.lang) === 'ko';
  if (!recap || typeof recap !== 'object') {
    return ko
      ? '중요한 승부처에서 기물 안전을 다시 확인하고 다음 대국 복기에 활용해 보세요.'
      : 'Review your critical moments and double-check piece safety before committing to sharp moves.';
  }
  const blunders = Number.isFinite(recap.blunders) ? Math.max(0, Math.floor(recap.blunders)) : 0;
  const mistakes = Number.isFinite(recap.mistakes) ? Math.max(0, Math.floor(recap.mistakes)) : 0;
  const moveCount = Number.isFinite(recap.moveCount) ? Math.max(0, Math.floor(recap.moveCount)) : 0;
  const accuracy = Number.isFinite(recap.accuracy) ? recap.accuracy : null;
  const moments = Array.isArray(recap.moments) ? recap.moments : [];
  const blunderMoment = moments.find((m) => m?.kind === 'blunder');
  const hasMissed = moments.some((m) => m?.kind === 'missed');

  if (blunders >= 2) {
    return clampTakeaway(ko
      ? `큰 실수가 ${blunders}번 있었습니다. 강제 수 전에 방어 없는 기물과 상대 반격을 먼저 확인하세요.`
      : `You had ${blunders} major blunders; pause before forcing moves to double-check undefended pieces and opponent replies.`);
  }
  if (blunders === 1 && hasMissed) {
    return clampTakeaway(ko
      ? '중요 국면에서 블런더 점검을 철저히 하고 상대 전술 실수도 놓치지 마세요.'
      : 'Tighten blunder checks on critical turns and scan for opponent tactical errors before choosing quiet moves.');
  }
  if (blunders === 1) {
    const s = String(blunderMoment?.summary || '');
    if (/allowed forced mate|메이트를 허용/i.test(s)) {
      return clampTakeaway(ko
        ? '전진하기 전에 킹 안전과 상대의 강제 체크 위협을 먼저 점검하세요.'
        : 'Check king safety and opponent forcing checks first to prevent tactical mate threats before committing forward.');
    }
    if (/missed a forced mate|메이트.*놓쳤/i.test(s)) {
      return clampTakeaway(ko
        ? '공격 찬스에서는 끝까지 강제 체크와 잡는 수를 계산해 승리 기회를 지키세요.'
        : 'Calculate forcing checks and captures to the end when attacking so winning chances do not slip.');
    }
    return clampTakeaway(ko
      ? '날카로운 국면에서 잠시 멈춰 기물 안전을 확인하면 값비싼 한 수 실수를 줄일 수 있습니다.'
      : 'Slow down in sharp moments to verify piece safety before moving, avoiding costly single-move material drops.');
  }
  if (hasMissed) {
    return clampTakeaway(ko
      ? '전반적으로 안정적이었으나 상대 실수 후 체크·잡기 기회를 더 꼼꼼히 찾아보세요.'
      : 'Solid tactical discipline overall; scan forcing captures and checks after opponent mistakes to convert winning chances.');
  }
  if (mistakes >= 2) {
    if (ko) {
      const countPhrase = moveCount > 0 ? `${moveCount}수 동안 ` : '';
      return clampTakeaway(
        `${countPhrase}큰 블런더는 피했습니다. 후보 수를 비교해 ${mistakes}개의 실수를 줄여 보세요.`,
      );
    }
    const countPhrase = moveCount > 0 ? ` across ${moveCount} moves` : '';
    return clampTakeaway(
      `You avoided big blunders${countPhrase}; compare candidate moves carefully to trim ${mistakes} positional mistakes.`,
    );
  }
  if (mistakes === 1) {
    return clampTakeaway(ko
      ? '블런더 없이 꾸준히 두었습니다. 한 번의 실수를 복기해 기물 조화를 다듬어 보세요.'
      : 'Steady play with zero blunders; review your single mistake to sharpen piece coordination in complex positions.');
  }
  if (accuracy != null && accuracy >= 90) {
    return clampTakeaway(ko
      ? '큰 실수 없이 매우 날카롭고 정교했습니다. 승부처마다 상대 반격 계산을 이어가세요.'
      : 'Very sharp, disciplined play with zero major errors; keep calculating opponent counterplay on every forcing turn.');
  }
  return clampTakeaway(ko
    ? '큰 블런더 없는 깔끔한 경기였습니다. 중요한 순간마다 상대 위협과 후보 수를 계속 점검하세요.'
    : 'Clean game with no major blunders; keep checking opponent threats and candidate moves on critical turns.');
}

function terminalScoreForPly(ply) {
  try {
    if (legalMoves(ply.fenAfter).length > 0) return null;
    const facts = moveFacts(ply.fenBefore, ply.uci);
    if (facts?.mate) return { evalCp: null, mate: 0, best: null, pv: [], lines: [] };
    return { evalCp: 0, mate: null, best: null, pv: [], lines: [] };
  } catch {
    return null;
  }
}

/**
 * Analyze a completed game sequentially using an injected `analyze(fen, { movetime, multipv })` function.
 * Reuses each FEN's eval as `after` of ply k and `before` of ply k+1 so N plies needs at most N+1 calls.
 * Checks `isCancelled?.()` before/after each call. Returns recap + `takeaway`, or null if cancelled / <2 user moves.
 */
export async function analyzeCompletedGame(
  moves,
  orient = 'w',
  { analyze, onProgress, onHistory, isCancelled, maxPlies = 80, movetime = 150, lang = 'en' } = {},
) {
  if (typeof analyze !== 'function') return null;
  if (isCancelled?.()) return null;

  const limit = Number.isFinite(maxPlies) && maxPlies >= 1 ? Math.floor(maxPlies) : 80;
  const mt = Number.isFinite(movetime) && movetime >= 10 ? Math.floor(movetime) : 150;
  const plies = buildGamePositions(moves, orient).slice(0, limit);
  const userMoveCount = plies.filter((p) => p.mover === 'user').length;
  if (userMoveCount < 2) return null;

  // Collect unique non-terminal FENs in chronological order; cache terminal checkmate/stalemate deterministically.
  const evalByKey = new Map();
  const fensToAnalyze = [];
  const seenKeys = new Set();

  const enqueueFen = (fen, terminalPly = null) => {
    const key = positionKey(fen) || fen;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    if (terminalPly) {
      const term = terminalScoreForPly(terminalPly);
      if (term) {
        evalByKey.set(key, term);
        return;
      }
    }
    fensToAnalyze.push({ fen, key });
  };

  for (let i = 0; i < plies.length; i++) {
    const p = plies[i];
    enqueueFen(p.fenBefore);
    enqueueFen(p.fenAfter, i === plies.length - 1 ? p : null);
  }

  const total = fensToAnalyze.length;
  try { onProgress?.({ completed: 0, total }); } catch { /* ignore */ }

  for (let i = 0; i < total; i++) {
    if (isCancelled?.()) return null;
    const { fen, key } = fensToAnalyze[i];
    try {
      const res = await analyze(fen, { movetime: mt, multipv: 1 });
      if (isCancelled?.()) return null;
      if (res && scoreOf(res)) evalByKey.set(key, res);
    } catch {
      if (isCancelled?.()) return null;
    }
    try { onProgress?.({ completed: i + 1, total }); } catch { /* ignore */ }
  }

  if (isCancelled?.()) return null;

  const history = [];
  for (const p of plies) {
    const resBefore = evalByKey.get(positionKey(p.fenBefore) || p.fenBefore) || null;
    const resAfter = evalByKey.get(positionKey(p.fenAfter) || p.fenAfter) || null;
    const before = scoreOf(resBefore);
    const afterRaw = scoreOf(resAfter);
    const after = afterRaw ? negate(afterRaw) : null;
    const cls = before && after ? classifyMove(before, after) : null;
    const bestUci = uciOf(resBefore?.best) || null;
    let bestSan = null;
    if (bestUci) {
      try { bestSan = sanOf(p.fenBefore, bestUci); } catch { bestSan = null; }
    }
    history.push({
      ply: p.ply,
      moveNumber: p.moveNumber,
      mover: p.mover,
      san: p.san,
      uci: p.uci,
      fenBefore: p.fenBefore,
      fenAfter: p.fenAfter,
      before,
      after,
      bestSan,
      bestUci,
      classification: cls?.level ?? null,
      drop: cls?.drop ?? null,
      lossCp: cls?.lossCp ?? null,
    });
  }

  onHistory?.(history);
  const resolvedLang = normalizeLang(lang);
  const recap = buildRecap(history, { lang: resolvedLang });
  if (!recap) return null;
  return {
    ...recap,
    takeaway: buildEngineTakeaway(recap, { lang: resolvedLang }),
  };
}
