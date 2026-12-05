// Blunder detector. Pure logic (win-probability, classification, loss text) plus a tracker that attributes the move
// played between two observed positions and judges it with engine evals (injected, cached). No DOM here.
import { findMovePath, applyMove, positionKey, sanOf, parseFen } from './san.js';
import { normalizeLang, t } from './i18n.js';

export const BLUNDER_KEY = 'chessmate.blunderAlerts';
export const DEFAULT_BLUNDER_ENABLED = true;

/** Win-probability drop (0..1, mover's point of view) at which a move is classed. */
export const THRESHOLDS = Object.freeze({
  inaccuracy: 0.07,
  softBlunderFloor: 0.08,
  blunderCpDrop: 0.10,
  softBlunder: 0.12,
  blunder: 0.20,
});
/** Centipawn loss (mover POV, non-mate before) that also flags a hard blunder when win-prob drops >= 0.10 (catches hanging pieces from worse positions). */
export const BLUNDER_CP = 200;
/** Centipawn loss (mover POV, non-mate before) that flags a soft blunder when win-prob drops >= 0.08 and after < 450 cp (~1-2 pawn tactical/strategic slips). */
export const SOFT_BLUNDER_CP = 110;
/** If both evals are at least this good (same side) the game is already decided: never flag. */
export const DECIDED_CP = 700;
export const MATE_CP = 10000;
const LOGISTIC_K = 0.00368208; // Lichess' centipawn -> win% coefficient

/** Centipawns (mover POV) -> win probability 0..1. */
export function winProb(cp) {
  const c = Math.max(-MATE_CP, Math.min(MATE_CP, Number(cp)));
  if (!Number.isFinite(c)) return 0.5;
  return 0.5 + 0.5 * (2 / (1 + Math.exp(-LOGISTIC_K * c)) - 1);
}

/**
 * UCI score -> {cp, mate} (side-to-move POV) or null if there is no score.
 * Accepts engine results ({evalCp, mate}) or already-normalised ({cp, mate}). `mate` 0 = the side to move is mated.
 */
export function scoreOf(r) {
  if (!r || typeof r !== 'object') return null;
  const mate = Number.isFinite(r.mate) ? r.mate : null;
  const cp = Number.isFinite(r.evalCp) ? r.evalCp : Number.isFinite(r.cp) ? r.cp : null;
  if (mate != null) return { cp: null, mate };
  return cp != null ? { cp, mate: null } : null;
}

/** Score -> centipawn-equivalent number (mate = +-(10000 - n), so shorter mates are slightly bigger). */
export function scoreToCp(s) {
  if (!s) return null;
  if (s.mate != null) return s.mate > 0 ? MATE_CP - Math.min(s.mate, 99) : -(MATE_CP - Math.min(-s.mate, 99));
  return s.cp;
}

/** Same score from the other side's point of view. (`mate: 0` = side to move is mated, so for the other side it is mate delivered.) */
export const negate = (s) => (s ? { cp: s.cp == null ? null : -s.cp, mate: s.mate == null ? null : (s.mate === 0 ? 1 : -s.mate) } : null);

/**
 * Classify one move from the mover's point of view. before/after are scores ({cp,mate}) for the mover.
 * Returns { level: 'blunder'|'soft_blunder'|'inaccuracy'|null, drop, lossCp, decided, missedMate, allowedMate } or null (no data).
 */
export function classify(
  before,
  after,
  { thresholds = THRESHOLDS, blunderCp = BLUNDER_CP, softBlunderCp = SOFT_BLUNDER_CP, decidedCp = DECIDED_CP } = {},
) {
  const b = scoreToCp(before), a = scoreToCp(after);
  if (b == null || a == null) return null;
  const drop = winProb(b) - winProb(a);
  const lossCp = Math.max(0, b - a);
  const decided = (b >= decidedCp && a >= decidedCp) || (b <= -decidedCp && a <= -decidedCp);
  const missedMate = before.mate != null && before.mate > 0 && !(after.mate != null && after.mate > 0);
  const allowedMate = after.mate != null && after.mate <= 0 && !(before.mate != null && before.mate <= 0);
  let level = null;
  if (!decided) {
    const blunderFloor = thresholds.blunderCpDrop ?? 0.10;
    const softFloor = thresholds.softBlunderFloor ?? 0.08;
    const softThresh = thresholds.softBlunder ?? thresholds.mistake ?? 0.12;
    const cpBlunder = before.mate == null && lossCp >= blunderCp && drop >= blunderFloor && a < 400;
    const cpSoftBlunder = before.mate == null && lossCp >= softBlunderCp && drop >= softFloor && a < 450;
    if (drop >= thresholds.blunder || allowedMate || cpBlunder) level = 'blunder';
    else if (drop >= softThresh || cpSoftBlunder) level = 'soft_blunder';
    else if (drop >= thresholds.inaccuracy) level = 'inaccuracy';
  }
  return { level, drop, lossCp, decided, missedMate, allowedMate };
}

export const classifyMove = classify;

/** "~2.8 pawns" / "a forced mate" / "a win" style amount for the banner. */
export function lossText(c, lang = 'en') {
  if (!c) return '';
  if (normalizeLang(lang) === 'ko') {
    if (c.missedMate) return '강제 메이트 기회';
    if (c.allowedMate) return '경기 (메이트 허용)';
    const pawns = c.lossCp / 100;
    return pawns >= 10 ? '~10+ 폰' : `~${pawns.toFixed(1)} 폰`;
  }
  if (c.missedMate) return 'a forced mate';
  if (c.allowedMate) return 'the game (you allowed mate)';
  const pawns = c.lossCp / 100;
  return pawns >= 10 ? '~10+ pawns' : `~${pawns.toFixed(1)} pawns`;
}

/** Banner text for a verdict. Pass `{ revealMove: false }` to withhold the `: <SAN>` reply hint (used in Piece/Idea hint and Point coaching modes). */
export function bannerText(v, { revealMove = true, lang = 'en' } = {}) {
  if (!v) return '';
  const l = normalizeLang(lang);
  if (v.variant === 'ok' || v.severity === 'ok' || v.level === 'ok') {
    const mover = v.mover === 'opp' || v.kind === 'opp' ? 'opp' : 'user';
    const rawSan = typeof v.san === 'string' ? v.san : (typeof v.move?.san === 'string' ? v.move.san : '');
    const san = rawSan.trim();
    if (mover === 'opp') return san ? t('point.oppOk', { san }, l) : t('point.oppOkFallback', {}, l);
    return san ? t('point.userOk', { san }, l) : t('point.userOkFallback', {}, l);
  }
  const variant = v.variant || v.severity || v.level;
  if (variant === 'alt_good' || variant === 'good') {
    const rawSan = typeof v.san === 'string' ? v.san : (typeof v.move?.san === 'string' ? v.move.san : '');
    const rawBestSan = typeof v.bestSan === 'string' ? v.bestSan : (typeof v.best?.san === 'string' ? v.best.san : '');
    const san = rawSan.trim();
    const bestSan = rawBestSan.trim();
    if (!san) return t('alt.goodFallback', {}, l);
    return bestSan ? t('alt.good', { san, bestSan }, l) : t('alt.goodNoBest', { san }, l);
  }
  if (variant === 'alt_inaccuracy' || variant === 'inaccuracy') {
    const rawSan = typeof v.san === 'string' ? v.san : (typeof v.move?.san === 'string' ? v.move.san : '');
    const rawBestSan = typeof v.bestSan === 'string' ? v.bestSan : (typeof v.best?.san === 'string' ? v.best.san : '');
    const san = rawSan.trim();
    const bestSan = rawBestSan.trim();
    if (!san) return t('alt.inaccuracyFallback', {}, l);
    return bestSan ? t('alt.inaccuracy', { san, bestSan }, l) : t('alt.inaccuracyNoBest', { san }, l);
  }
  const isSoft = (v.severity || v.level || v.classification?.level) === 'soft_blunder';
  if (isSoft) {
    if (v.kind === 'user') {
      const loss = lossText(v.classification, l);
      const better = v.best?.san ? t('banner.userSoftBetter', { san: v.best.san }, l) : '';
      return loss
        ? t('banner.userSoft', { loss, better }, l)
        : t('banner.userSoftNoLoss', { better }, l);
    }
    if (!revealMove) return t('banner.oppSoftHidden', {}, l);
    return t('banner.oppSoftReveal', { san: v.best?.san ? `: ${v.best.san}` : '' }, l);
  }
  if (l === 'ko') {
    const better = v.best?.san ? ` (최선: ${v.best.san})` : '';
    if (v.kind === 'user') return `블런더: ${lossText(v.classification, 'ko')} 손실${better}`;
    if (!revealMove) return '상대 블런더! 이기는 수를 찾아보세요.';
    return `상대 블런더! 이득을 취하세요${v.best?.san ? `: ${v.best.san}` : ''}`;
  }
  const better = v.best?.san ? `, better was ${v.best.san}` : '';
  if (v.kind === 'user') return `Blunder: you lost ${lossText(v.classification)}${better}`;
  if (!revealMove) return 'Opponent blundered! Find the winning move.';
  return `Opponent blundered! Take the gain${v.best?.san ? `: ${v.best.san}` : ''}`;
}

const uciOf = (m) => (!m ? '' : typeof m === 'string' ? m : `${m.from || ''}${m.to || ''}${m.promotion || ''}`);
const sideOf = (fen) => parseFen(fen)?.turn || null;

// ---- settings persistence (chrome.storage.local, key chessmate.blunderAlerts, default on) ----
const defaultStorage = () => globalThis.chrome?.storage?.local;
export async function loadBlunderEnabled(storage = defaultStorage()) {
  try {
    const v = storage ? (await storage.get(BLUNDER_KEY))?.[BLUNDER_KEY] : undefined;
    return typeof v === 'boolean' ? v : DEFAULT_BLUNDER_ENABLED;
  } catch { return DEFAULT_BLUNDER_ENABLED; }
}
export async function saveBlunderEnabled(on, storage = defaultStorage()) {
  const v = !!on;
  if (!storage) return v;
  try { await storage.set({ [BLUNDER_KEY]: v }); } catch { /* ignore: applies for this session */ }
  return v;
}
export const normalizeBlunderEnabled = (v) => (typeof v === 'boolean' ? v : DEFAULT_BLUNDER_ENABLED);

/**
 * Tracker. observe({fen, moves, orient}) on every board change (cheap, dedupes). `orient` = colour at the bottom
 * ('w'|'b'), i.e. the user's colour. Judges a move only when the new position follows the previous observed one by
 * exactly 1-2 legal plies AND the move list grew by the same amount (so first observation, new game, takeback,
 * flipped board and arbitrary jumps never produce a flag).
 *
 * Deps: peek(fen) -> engine result|null (cache lookup, stm POV, optional .lines/.best),
 *       request(fen) -> Promise<result> (may reject: engine failure => no verdict),
 *       onVerdict(verdict|null), onMoveJudged(entry), enabled() -> bool, alertsEnabled() -> bool.
 * Verdict: { kind:'user'|'opp', level:'blunder'|'soft_blunder', severity:'blunder'|'soft_blunder',
 *            markKind:'user'|'opp'|'user_soft'|'opp_soft', fen, prevFen, ply,
 *            move:{uci,from,to,san}, best:{uci,san}|null, classification, text }.
 * A user verdict lives for 2 plies (shown while the opponent replies), an opponent verdict for 1.
 */
export function createBlunderTracker({
  peek, request, onVerdict = () => {}, onMoveJudged = () => {}, onReset = () => {}, enabled = () => true, alertsEnabled = () => true, onError = () => {},
  thresholds = THRESHOLDS, blunderCp = BLUNDER_CP, softBlunderCp = SOFT_BLUNDER_CP, decidedCp = DECIDED_CP, settleMs = 600, setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  let st = null; // last accepted position {fen,key,moves,orient}
  let stSettled = false; // true only after a board-ahead settleMs reset whose move list may catch up later
  let epoch = 0; // bumps on any reset: in-flight judgements from older epochs are dropped
  let ply = 0; // plies since the epoch began
  let current = null; // live verdict
  let pending = null; // unattributable change waiting to settle: {key, timer}
  const memo = new Map(); // positionKey -> side-to-move score derived while judging (saves engine calls)
  const passiveQueue = []; // bounded queue for passive cache-only re-checks when alertsEnabled() is false
  const MAX_AGE = { user: 2, opp: 1 };
  const MAX_PASSIVE = 8;

  const setVerdict = (v) => { current = v; try { onVerdict(v); } catch (e) { onError(e); } };
  const clearVerdict = () => { if (current) setVerdict(null); };
  const dropPending = () => { if (pending) { clearTimer(pending.timer); pending = null; } };
  const savePassive = (item) => {
    if (item.myEpoch !== epoch) return;
    if (passiveQueue.some((p) => p.myEpoch === item.myEpoch && p.myPly === item.myPly && p.uci === item.uci)) return;
    passiveQueue.push(item);
    while (passiveQueue.length > MAX_PASSIVE) passiveQueue.shift();
  };
  function hardReset(next, settled = false) {
    epoch++; ply = 0; memo.clear(); passiveQueue.length = 0; dropPending(); clearVerdict();
    st = next || null;
    stSettled = !!(next && settled);
    try { onReset(st); } catch (e) { onError(e); }
  }

  const peekScored = (fen) => {
    const r = peek(fen);
    return scoreOf(r) ? r : null;
  };
  const stmScore = (fen) => {
    const m = memo.get(positionKey(fen));
    if (m) return m;
    const r = peekScored(fen);
    return r ? scoreOf(r) : null;
  };
  const getRes = async (fen, myEpoch, myPly, kind) => {
    const hit = peekScored(fen);
    if (hit) return hit;
    try { return await request(fen); }
    catch (e) {
      if (e && e.name === 'DroppedError' && myEpoch === epoch && enabled() && alertsEnabled() && ply - myPly < MAX_AGE[kind]) {
        return peekScored(fen) || request(fen);
      }
      throw e;
    }
  };

  async function judge(prevFen, curFen, uci, myEpoch, myPly, mover, userColor, gamePly = myPly, { passiveOnly = false } = {}) {
    try {
      const kind = mover === userColor ? 'user' : 'opp';
      const allowBackfill = () => !passiveOnly && !!alertsEnabled();
      // mover's score before the move (stm of prevFen = mover)
      let prevRes = peekScored(prevFen);
      let before = stmScore(prevFen);
      if (!before) {
        if (!allowBackfill()) {
          if (!passiveOnly) savePassive({ prevFen, curFen, uci, myEpoch, myPly, mover, userColor, gamePly });
          return;
        }
        prevRes = await getRes(prevFen, myEpoch, myPly, kind);
        before = scoreOf(prevRes);
      }
      if (myEpoch !== epoch || !before) return;
      // mover's score after the move: prefer the line of the same move from the earlier MultiPV search
      let after = null;
      let curRes = null;
      const line = prevRes?.lines?.find((l) => uciOf(l.best) === uci && scoreOf(l));
      if (line) after = scoreOf(line);
      else if (allowBackfill()) {
        curRes = await getRes(curFen, myEpoch, myPly, kind);
        const s = scoreOf(curRes);
        after = s ? negate(s) : null;
      } else {
        const cachedCur = peekScored(curFen);
        if (!cachedCur) {
          if (!passiveOnly) savePassive({ prevFen, curFen, uci, myEpoch, myPly, mover, userColor, gamePly });
          return;
        }
        curRes = cachedCur;
        const s = scoreOf(curRes);
        after = s ? negate(s) : null;
      }
      if (myEpoch !== epoch) return; // stale: game/position context changed while waiting
      if (!after) return;
      memo.set(positionKey(curFen), negate(after)); // stm-of-curFen POV, reused when the next ply is judged
      const c = classify(before, after, { thresholds, blunderCp, softBlunderCp, decidedCp });
      if (!c) return;
      const isAlertable = c.level === 'blunder' || c.level === 'soft_blunder';
      const freshForVerdict = !!alertsEnabled() && ply - myPly < MAX_AGE[kind] && !(current && current.ply > myPly);
      let best = null;
      let prevBest = null;
      if (isAlertable && freshForVerdict) {
        if (kind === 'user') {
          if (!prevRes) {
            prevRes = peek(prevFen) || (await getRes(prevFen, myEpoch, myPly, kind).catch(() => null));
            if (myEpoch !== epoch) return;
          }
          const b = prevRes?.best;
          best = b ? { uci: uciOf(b), san: sanOf(prevFen, b) } : null;
          prevBest = best;
        } else {
          curRes = curRes || peekScored(curFen) || peek(curFen) || (await getRes(curFen, myEpoch, myPly, kind).catch(() => null));
          const b = curRes?.best;
          best = b ? { uci: uciOf(b), san: sanOf(curFen, b) } : null;
          if (myEpoch !== epoch) return;
        }
      }
      if (!prevBest) {
        const pb = (prevRes || peek(prevFen))?.best;
        const pbUci = uciOf(pb);
        prevBest = pbUci ? { uci: pbUci, san: sanOf(prevFen, pb) } : null;
      }
      const san = sanOf(prevFen, uci);
      try {
        onMoveJudged({
          ply: gamePly,
          trackerPly: myPly,
          moveNumber: Math.ceil(gamePly / 2),
          mover: kind,
          san,
          uci,
          fenBefore: prevFen,
          fenAfter: curFen,
          before: { cp: before.cp, mate: before.mate },
          after: { cp: after.cp, mate: after.mate },
          bestSan: prevBest?.san || null,
          bestUci: prevBest?.uci || null,
          classification: c.level,
          drop: c.drop,
          lossCp: c.lossCp,
        });
      } catch (e) { onError(e); }
      if (!alertsEnabled() || !isAlertable) return;
      if (ply - myPly >= MAX_AGE[kind] || (current && current.ply > myPly)) return; // too late or superseded by a newer ply
      const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
      const severity = c.level;
      const markKind = severity === 'soft_blunder' ? `${kind}_soft` : kind;
      const v = {
        kind, level: severity, severity, markKind, fen: curFen, prevFen, ply: myPly, gamePly,
        move: { uci, from: m[1], to: m[2], san },
        best, classification: c,
      };
      v.text = bannerText(v);
      setVerdict(v);
    } catch (e) {
      if (myEpoch === epoch && e && e.name !== 'AbortError' && e.name !== 'DroppedError') onError(e);
    }
  }

  function flushCached({ allowRequest = false } = {}) {
    try {
      if (!enabled() || !passiveQueue.length) return;
      const remaining = [];
      for (const item of passiveQueue.splice(0)) {
        if (item.myEpoch !== epoch) continue;
        const prevRes = peekScored(item.prevFen);
        const before = stmScore(item.prevFen);
        const hasAfter = !!(prevRes?.lines?.find((l) => uciOf(l.best) === item.uci && scoreOf(l)) || peekScored(item.curFen));
        if (before && hasAfter) {
          judge(item.prevFen, item.curFen, item.uci, item.myEpoch, item.myPly, item.mover, item.userColor, item.gamePly, { passiveOnly: true });
        } else if (allowRequest && alertsEnabled()) {
          judge(item.prevFen, item.curFen, item.uci, item.myEpoch, item.myPly, item.mover, item.userColor, item.gamePly, { passiveOnly: false });
        } else {
          remaining.push(item);
        }
      }
      for (const item of remaining) savePassive(item);
    } catch (e) { onError(e); }
  }

  function accept(next, path) {
    // walk the path ply by ply so a premove / lagging DOM (2 plies at once) is judged move by move
    let fen = st.fen;
    const userColor = next.orient;
    const baseGamePly = Math.max(0, next.moves.length - path.length);
    for (let i = 0; i < path.length; i++) {
      const uci = path[i];
      const mover = sideOf(fen);
      const after = applyMove(fen, uci);
      ply++;
      const gamePly = Math.max(ply, baseGamePly + i + 1);
      if (current && ply - current.ply >= MAX_AGE[current.kind]) clearVerdict();
      judge(fen, after, uci, epoch, ply, mover, userColor, gamePly);
      fen = after;
    }
    st = next;
    stSettled = false;
  }

  function observe(state) {
    try {
      if (!enabled()) { if (st || current) hardReset(null); return; }
      if (!alertsEnabled() && current) clearVerdict();
      const { fen, moves, orient } = state || {};
      const key = positionKey(fen);
      if (!key || !Array.isArray(moves) || (orient !== 'w' && orient !== 'b')) return;
      const placement = key.split(' ')[0];
      if (st && st.key === key && st.orient === orient) {
        dropPending();
        if (stSettled && (st.moves.length !== moves.length || st.moves.some((m, i) => m !== moves[i]))) {
          st = { fen, key, moves: moves.slice(), orient };
          stSettled = false;
        }
        return;
      }
      const next = { fen, key, moves: moves.slice(), orient };
      if (!st) { hardReset(next); return; }
      if (pending && pending.key === key && pending.n === moves.length) return; // already known to be unattributable: no re-search per DOM mutation
      const gap = moves.length - st.moves.length;
      const connected = st.orient === orient && gap >= 1 && gap <= 2 && st.moves.every((m, i) => m === moves[i]);
      const path = connected ? findMovePath(st.fen, fen, gap) : null;
      if (path && path.length === gap) { dropPending(); accept(next, path); return; }
      if (stSettled && !path && gap === 1 && connected && st.key.split(' ')[0] === placement) {
        dropPending(); st = next; stSettled = false; return;
      }
      // not attributable. The DOM may be mid-update (board changed before the move list): wait for it to settle
      // before treating this as a reset, so a lagging move list does not lose the next judgement.
      const boardAhead = st.orient === orient && st.key.split(' ')[0] !== placement && moves.length >= st.moves.length && st.moves.every((m, i) => m === moves[i]);
      dropPending();
      pending = { key, n: moves.length, timer: setTimer(() => { pending = null; hardReset(next, boardAhead); }, settleMs) };
    } catch (e) { onError(e); }
  }

  return {
    observe,
    reset() { hardReset(null); },
    get verdict() { return current; },
    get ply() { return ply; },
    get epoch() { return epoch; },
    clearVerdict,
    flushCached,
  };
}

/**
 * Pure M7.2 alternative move appraisal. Compares a judged user move (`entry` from onMoveJudged)
 * against the recommended move (`recommended = { uci, san, fen, key }`) shown on that turn.
 * Returns null for exact matches, blunders/soft blunders (handled by existing alerts), opponent moves,
 * or position mismatches; returns a structured appraisal payload for 'inaccuracy' or null classification.
 */
export function appraiseAlternativeMove(entry, recommended, { lang = 'en' } = {}) {
  if (!entry || entry.mover !== 'user' || !recommended) return null;
  const entryKey = entry.fenBefore ? positionKey(entry.fenBefore) : null;
  const recKey = recommended.key || (recommended.fen ? positionKey(recommended.fen) : null);
  if (!entryKey || !recKey || entryKey !== recKey) return null;

  const playedUci = uciOf(entry.uci).trim().toLowerCase();
  const recUci = uciOf(recommended.uci).trim().toLowerCase();
  if (!playedUci || !recUci || playedUci === recUci) return null;

  const level = entry.classification ?? null;
  if (level === 'blunder' || level === 'soft_blunder') return null;
  if (level !== 'inaccuracy' && level !== null) return null;

  const rawSan = typeof entry.san === 'string' ? entry.san.trim() : '';
  const san = rawSan || (entry.fenBefore ? sanOf(entry.fenBefore, playedUci) : null) || playedUci;
  const rawRecSan = typeof recommended.san === 'string' ? recommended.san.trim() : '';
  const rawEntryBestSan = typeof entry.bestSan === 'string' ? entry.bestSan.trim() : '';
  const bestSan = rawRecSan || (entry.fenBefore ? sanOf(entry.fenBefore, recUci) : null) || rawEntryBestSan || recUci;

  const variant = level === 'inaccuracy' ? 'alt_inaccuracy' : 'alt_good';
  const severity = level === 'inaccuracy' ? 'inaccuracy' : 'good';
  const text = bannerText({ variant, san, bestSan }, { lang });
  return {
    kind: 'user',
    variant,
    severity,
    fen: entry.fenAfter || null,
    prevFen: entry.fenBefore || null,
    key: entryKey,
    uci: playedUci,
    bestUci: recUci,
    san,
    bestSan,
    classification: level,
    trackerPly: Number.isFinite(entry.trackerPly) ? entry.trackerPly : null,
    gamePly: Number.isFinite(entry.ply) ? entry.ply : null,
    text,
  };
}
