// Post-game 3-moment recap, accuracy %, and estimated performance rating (issues #50, #29).
// Pure logic (no DOM, no engine): imports scoring helpers from blunder.js and move facts from san.js.
import { winProb, scoreOf, scoreToCp, classify, DECIDED_CP } from './blunder.js';
import { moveFacts, sanOf } from './san.js';
import { normalizeLang } from './i18n.js';

export const DEFAULT_MAX_PLIES = 300;
export const MAX_MOMENT_WORDS = 20;

const LEVELS = new Set(['blunder', 'soft_blunder', 'mistake', 'inaccuracy']);

function normScore(s) {
  const n = scoreOf(s);
  return n ? { cp: n.cp, mate: n.mate } : null;
}

function normClass(c, before, after, decided = false) {
  if (decided) return null;
  if (typeof c === 'string') return LEVELS.has(c) ? c : null;
  if (c && typeof c === 'object' && typeof c.level === 'string') return LEVELS.has(c.level) ? c.level : null;
  if (before && after) return classify(before, after)?.level ?? null;
  return null;
}

function isDecided(before, after) {
  const b = scoreToCp(before);
  const a = scoreToCp(after);
  if (b == null || a == null) return false;
  return (b >= DECIDED_CP && a >= DECIDED_CP) || (b <= -DECIDED_CP && a <= -DECIDED_CP);
}

function deriveDrop(entry, before, after) {
  if (Number.isFinite(entry?.drop)) return Number(entry.drop);
  const b = scoreToCp(before);
  const a = scoreToCp(after);
  if (b == null || a == null) return null;
  return winProb(b) - winProb(a);
}

function deriveLossCp(entry, before, after) {
  if (Number.isFinite(entry?.lossCp)) return Math.max(0, Number(entry.lossCp));
  const b = scoreToCp(before);
  const a = scoreToCp(after);
  if (b == null || a == null) return null;
  return Math.max(0, b - a);
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const rawPly = Number(entry.ply);
  if (!Number.isFinite(rawPly) || rawPly < 1) return null;
  const ply = Math.floor(rawPly);
  const mover = entry.mover === 'user' || entry.mover === 'opp' ? entry.mover : null;
  if (!mover) return null;
  const rawMoveNumber = Number(entry.moveNumber);
  const moveNumber = Number.isFinite(rawMoveNumber) && rawMoveNumber >= 1
    ? Math.floor(rawMoveNumber)
    : Math.ceil(ply / 2);
  const fenBefore = typeof entry.fenBefore === 'string' && entry.fenBefore.trim() ? entry.fenBefore.trim() : null;
  const fenAfter = typeof entry.fenAfter === 'string' && entry.fenAfter.trim() ? entry.fenAfter.trim() : null;
  const uci = typeof entry.uci === 'string' && entry.uci.trim() ? entry.uci.trim() : null;
  let san = typeof entry.san === 'string' && entry.san.trim() ? entry.san.trim() : null;
  if (!san && fenBefore && uci) {
    try { san = sanOf(fenBefore, uci); } catch { /* ignore */ }
  }
  const before = normScore(entry.before);
  const after = normScore(entry.after);
  const bestUci = typeof entry.bestUci === 'string' && entry.bestUci.trim() ? entry.bestUci.trim() : null;
  let bestSan = typeof entry.bestSan === 'string' && entry.bestSan.trim() ? entry.bestSan.trim() : null;
  if (!bestSan && fenBefore && bestUci) {
    try { bestSan = sanOf(fenBefore, bestUci); } catch { /* ignore */ }
  }
  const drop = deriveDrop(entry, before, after);
  const lossCp = deriveLossCp(entry, before, after);
  const decided = entry.decided === true;
  const classification = normClass(entry.classification, before, after, decided);
  return {
    ply,
    moveNumber,
    mover,
    san,
    uci,
    fenBefore,
    fenAfter,
    before,
    after,
    bestSan,
    bestUci,
    classification,
    decided,
    drop,
    lossCp,
  };
}

function cloneEntry(e) {
  return {
    ...e,
    before: e.before ? { ...e.before } : null,
    after: e.after ? { ...e.after } : null,
  };
}

/**
 * Lightweight per-game recorder deduplicating by ply and keeping a bounded chronological history.
 */
export function createGameRecorder({ maxPlies = DEFAULT_MAX_PLIES } = {}) {
  const limit = Number.isFinite(maxPlies) && maxPlies >= 1 ? Math.floor(maxPlies) : DEFAULT_MAX_PLIES;
  const byPly = new Map();

  function recordMove(entry) {
    const norm = normalizeEntry(entry);
    if (!norm) return false;
    byPly.set(norm.ply, norm);
    while (byPly.size > limit) {
      let minPly = Infinity;
      for (const p of byPly.keys()) if (p < minPly) minPly = p;
      if (!Number.isFinite(minPly)) break;
      byPly.delete(minPly);
    }
    return true;
  }

  function snapshot() {
    return [...byPly.values()]
      .sort((a, b) => a.ply - b.ply)
      .map(cloneEntry);
  }

  function reset() {
    byPly.clear();
  }

  return { recordMove, snapshot, reset, get size() { return byPly.size; } };
}

function scoredMovesOf(moves, { filterUser = false } = {}) {
  if (!Array.isArray(moves)) return [];
  const out = [];
  for (const m of moves) {
    if (!m || typeof m !== 'object') continue;
    if (filterUser ? m.mover !== 'user' : m.mover === 'opp') continue;
    const before = normScore(m.before);
    const after = normScore(m.after);
    const drop = deriveDrop(m, before, after);
    if (!Number.isFinite(drop)) continue;
    const decided = m.decided === true;
    out.push({
      ...m,
      before,
      after,
      drop,
      lossCp: deriveLossCp(m, before, after),
      decided,
      classification: normClass(m.classification, before, after, decided),
    });
  }
  return out;
}

/**
 * Deterministic Lichess-style accuracy % (0..100) from mean win-probability drop.
 * Returns null if fewer than 2 scored user moves are provided.
 */
export function computeAccuracy(userMoves) {
  const scored = scoredMovesOf(userMoves);
  if (scored.length < 2) return null;
  let sumDropPct = 0;
  for (const m of scored) {
    const clampedDrop = Math.max(0, Math.min(1, m.drop));
    sumDropPct += clampedDrop * 100;
  }
  const avgDropPct = sumDropPct / scored.length;
  const raw = 103.1668 * Math.exp(-0.04354 * avgDropPct) - 3.1669;
  const clamped = Math.max(0, Math.min(100, raw));
  return Math.round(clamped * 10) / 10;
}

/**
 * Deterministic estimated performance rating (400..2400, rounded to nearest 50),
 * factoring accuracy % and blunder/mistake rate so P10 (#29) can reuse it directly.
 * Returns null if fewer than 2 scored user moves are provided.
 */
export function estimateRating(accuracy, userMoves) {
  const scored = scoredMovesOf(userMoves);
  if (scored.length < 2) return null;
  const acc = Number.isFinite(accuracy) ? accuracy : computeAccuracy(scored);
  if (!Number.isFinite(acc)) return null;
  const normAcc = Math.max(0, Math.min(100, acc));

  let blunders = 0;
  let mistakes = 0;
  for (const m of scored) {
    if (m.decided) continue;
    if (m.classification === 'blunder' || m.drop >= 0.20) blunders++;
    else if (m.classification === 'soft_blunder' || m.classification === 'mistake' || (m.classification !== 'inaccuracy' && m.drop >= 0.12)) mistakes++;
  }
  const blunderRate = blunders / scored.length;
  const mistakeRate = mistakes / scored.length;

  const base = 400 + 2000 * Math.pow(normAcc / 100, 1.7);
  const penalty = blunderRate * 600 + mistakeRate * 200;
  const raw = Math.max(400, Math.min(2400, base - penalty));
  return Math.round(raw / 50) * 50;
}

function clampWords(text, maxWords = MAX_MOMENT_WORDS) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const words = clean.split(' ');
  if (words.length <= maxWords) return clean;
  return words.slice(0, maxWords).join(' ').replace(/[,;:\s]+$/, '') + '.';
}

function safeMoveFacts(fen, move) {
  if (!fen || !move) return null;
  try { return moveFacts(fen, move); } catch { return null; }
}

function moveDisplay(m) {
  return m.san || m.uci || 'move';
}

function formatBlunderMoment(m, lang = 'en') {
  const ko = normalizeLang(lang) === 'ko';
  const mv = moveDisplay(m);
  const mark = m.classification === 'blunder' ? '??' : '?';
  const missedMate = m.before?.mate != null && m.before.mate > 0 && !(m.after?.mate != null && m.after.mate > 0);
  const allowedMate = m.after?.mate != null && m.after.mate <= 0 && !(m.before?.mate != null && m.before.mate <= 0);
  if (ko) {
    const moveLabel = `${m.moveNumber}수: ${mv}${mark}`;
    let lostText;
    if (missedMate) lostText = '강제 메이트를 놓쳤습니다';
    else if (allowedMate) lostText = '강제 메이트를 허용했습니다';
    else {
      const lossCp = Number.isFinite(m.lossCp) ? m.lossCp : 0;
      const pawns = lossCp / 100;
      lostText = pawns >= 10 ? '약 10+폰 손실' : `약 ${pawns.toFixed(1)}폰 손실`;
    }
    const better = m.bestSan && m.bestSan !== m.san ? ` (최선: ${m.bestSan})` : '';
    return {
      kind: 'blunder',
      title: '최대 블런더',
      moveLabel,
      summary: clampWords(`${moveLabel}에서 ${lostText}${better}.`),
      fenBefore: m.fenBefore || null,
    };
  }
  const moveLabel = `Move ${m.moveNumber}: ${mv}${mark}`;
  let lostText;
  if (missedMate) lostText = 'missed a forced mate';
  else if (allowedMate) lostText = 'allowed forced mate';
  else {
    const lossCp = Number.isFinite(m.lossCp) ? m.lossCp : 0;
    const pawns = lossCp / 100;
    lostText = pawns >= 10 ? 'lost ~10+ pawns' : `lost ~${pawns.toFixed(1)} pawns`;
  }
  const better = m.bestSan && m.bestSan !== m.san ? `; better was ${m.bestSan}.` : '.';
  return {
    kind: 'blunder',
    title: 'Biggest blunder',
    moveLabel,
    summary: clampWords(`${moveLabel} ${lostText}${better}`),
    fenBefore: m.fenBefore || null,
  };
}

function formatMissedMoment(m, lang = 'en') {
  const ko = normalizeLang(lang) === 'ko';
  const best = m.bestSan || m.bestUci;
  const mv = moveDisplay(m);
  if (ko) {
    const moveLabel = best ? `${m.moveNumber}수: ${mv} (놓친 수: ${best})` : `${m.moveNumber}수: ${mv}`;
    if (!best) {
      return {
        kind: 'missed',
        title: '놓친 기회',
        moveLabel,
        summary: clampWords(`${m.moveNumber}수: 결정적 전술 기회를 놓쳤습니다.`),
        fenBefore: m.fenBefore || null,
      };
    }
    const facts = safeMoveFacts(m.fenBefore, m.bestUci || m.bestSan);
    const mateAvail = m.before?.mate != null && m.before.mate > 0;
    let reason = '유리한 기회를';
    if (mateAvail) reason = '강제 메이트 기회를';
    else if (facts?.captured || best.includes('x')) reason = '기물 이득 기회를';
    else if (facts?.check || best.includes('+')) reason = '공격 주도권을';
    return {
      kind: 'missed',
      title: '놓친 기회',
      moveLabel,
      summary: clampWords(`${m.moveNumber}수: ${best} ${reason} 놓쳤습니다.`),
      fenBefore: m.fenBefore || null,
    };
  }
  const moveLabel = best ? `Move ${m.moveNumber}: ${mv} (missed ${best})` : `Move ${m.moveNumber}: ${mv}`;
  if (!best) {
    return {
      kind: 'missed',
      title: 'Missed opportunity',
      moveLabel,
      summary: clampWords(`Move ${m.moveNumber}: Missed a winning tactic.`),
      fenBefore: m.fenBefore || null,
    };
  }
  const facts = safeMoveFacts(m.fenBefore, m.bestUci || m.bestSan);
  const mateAvail = m.before?.mate != null && m.before.mate > 0;
  let reason = 'to seize the advantage';
  if (mateAvail) reason = 'to force checkmate';
  else if (facts?.captured || best.includes('x')) reason = 'to win material';
  else if (facts?.check || best.includes('+')) reason = 'to press the attack';
  return {
    kind: 'missed',
    title: 'Missed opportunity',
    moveLabel,
    summary: clampWords(`Move ${m.moveNumber}: Missed ${best} ${reason}.`),
    fenBefore: m.fenBefore || null,
  };
}

function criticalityScore(m, prev) {
  const facts = safeMoveFacts(m.fenBefore, m.uci || m.san);
  const san = m.san || '';
  const bCp = scoreToCp(m.before);
  const aCp = scoreToCp(m.after);
  let score = 0;

  if (facts?.mate || san.endsWith('#') || m.after?.mate === 1) score += 120;
  if (m.after?.mate != null && m.after.mate > 0) score += 80;
  if (facts?.check || san.includes('+')) score += 45;
  if (facts?.captured || san.includes('x')) score += 30 + (facts?.capturedValue || 1) * 4;
  if (facts?.promotion || san.includes('=')) score += 35;
  if (facts?.threatens) score += 20;
  if (facts?.castle) score += 15;
  if (facts?.centre || facts?.develops) score += 5;

  if (prev && prev.mover === 'opp') {
    const prevCls = normClass(prev.classification, prev.before, prev.after);
    if (prevCls === 'blunder' || prevCls === 'soft_blunder' || prevCls === 'mistake' || (Number.isFinite(prev.drop) && prev.drop >= 0.12)) {
      score += 60;
    }
  }
  if (m.drop < 0) score += Math.min(25, -m.drop * 100);

  if (isDecided(m.before, m.after) && !(facts?.mate || san.endsWith('#'))) {
    score -= 50;
  } else if (bCp != null && aCp != null && Math.abs(bCp) <= 400) {
    score += 25;
  }

  if (m.ply <= 2) score -= 15;
  score += Math.max(0, 0.03 - Math.max(0, m.drop)) * 20;
  return score;
}

function formatBestMoment(m, prev, lang = 'en') {
  const ko = normalizeLang(lang) === 'ko';
  const mv = moveDisplay(m);
  const facts = safeMoveFacts(m.fenBefore, m.uci || m.san);
  const san = m.san || '';
  const prevCls = prev && prev.mover === 'opp' ? normClass(prev.classification, prev.before, prev.after) : null;
  const afterOppErr = prev && prev.mover === 'opp' && (prevCls === 'blunder' || prevCls === 'soft_blunder' || prevCls === 'mistake' || (Number.isFinite(prev.drop) && prev.drop >= 0.12));

  if (ko) {
    const moveLabel = `${m.moveNumber}수: ${mv}`;
    let tail = '가장 날카롭고 정확한 최선의 수였습니다.';
    if (facts?.mate || san.endsWith('#') || m.after?.mate === 1) tail = '깔끔하게 체크메이트를 마무리했습니다.';
    else if (m.after?.mate != null && m.after.mate > 0) tail = '강제 메이트를 정확히 찾아냈습니다.';
    else if (afterOppErr && (facts?.captured || san.includes('x'))) tail = '상대 실수를 정확히 응징했습니다.';
    else if (facts?.check || san.includes('+')) tail = '정확한 체크로 주도권을 지켰습니다.';
    else if (facts?.captured || san.includes('x')) tail = '핵심 기물을 정확히 회수했습니다.';
    else if (facts?.castle) tail = '킹 안전을 정확히 확보했습니다.';
    return {
      kind: 'best',
      title: '최선의 수',
      moveLabel,
      summary: clampWords(`${moveLabel} — ${tail}`),
      fenBefore: m.fenBefore || null,
    };
  }

  const moveLabel = `Move ${m.moveNumber}: ${mv}`;
  let tail = 'was your sharpest accurate move.';
  if (facts?.mate || san.endsWith('#') || m.after?.mate === 1) tail = 'delivered checkmate cleanly.';
  else if (m.after?.mate != null && m.after.mate > 0) tail = 'found the forced mate.';
  else if (afterOppErr && (facts?.captured || san.includes('x'))) tail = "punished the opponent's mistake.";
  else if (facts?.check || san.includes('+')) tail = 'kept the initiative accurately.';
  else if (facts?.captured || san.includes('x')) tail = 'won key material accurately.';
  else if (facts?.castle) tail = 'secured king safety accurately.';

  return {
    kind: 'best',
    title: 'Best move',
    moveLabel,
    summary: clampWords(`${moveLabel} ${tail}`),
    fenBefore: m.fenBefore || null,
  };
}

/**
 * Build a post-game recap from recorded game plies.
 * Returns null if fewer than 2 scored user moves exist (e.g. 0-move aborts or lobby).
 */
export function buildRecap(history, opts = {}) {
  const lang = normalizeLang(opts?.lang);
  if (!Array.isArray(history)) return null;
  const sorted = history
    .map((raw, idx) => {
      if (!raw || typeof raw !== 'object') return null;
      const before = normScore(raw.before);
      const after = normScore(raw.after);
      const ply = Number.isFinite(raw.ply) && raw.ply >= 1 ? Math.floor(raw.ply) : idx + 1;
      const moveNumber = Number.isFinite(raw.moveNumber) && raw.moveNumber >= 1 ? Math.floor(raw.moveNumber) : Math.ceil(ply / 2);
      const fenBefore = typeof raw.fenBefore === 'string' && raw.fenBefore.trim() ? raw.fenBefore.trim() : null;
      const decided = raw.decided === true;
      return {
        ...raw,
        ply,
        moveNumber,
        fenBefore,
        before,
        after,
        drop: deriveDrop(raw, before, after),
        lossCp: deriveLossCp(raw, before, after),
        decided,
        classification: normClass(raw.classification, before, after, decided),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.ply - b.ply);

  const scoredUser = [];
  const prevByPly = new Map();
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (i > 0 && sorted[i - 1].ply === cur.ply - 1) prevByPly.set(cur.ply, sorted[i - 1]);
    if (cur.mover === 'user' && Number.isFinite(cur.drop)) scoredUser.push(cur);
  }
  if (scoredUser.length < 2) return null;

  const accuracy = computeAccuracy(scoredUser);
  const estimatedRating = estimateRating(accuracy, scoredUser);
  let blunders = 0;
  let mistakes = 0;
  for (const m of scoredUser) {
    if (m.classification === 'blunder') blunders++;
    else if (m.classification === 'soft_blunder' || m.classification === 'mistake') mistakes++;
  }

  const usedPlies = new Set();
  const moments = [];

  // 1. Biggest blunder: user move with largest win-prob drop (classification === 'blunder'|'soft_blunder' || drop >= 0.12)
  const blunderCands = scoredUser.filter(
    (m) => !m.decided && !isDecided(m.before, m.after) && (m.classification === 'blunder' || m.classification === 'soft_blunder' || m.classification === 'mistake' || (m.classification !== 'inaccuracy' && m.drop >= 0.12)),
  );
  if (blunderCands.length) {
    blunderCands.sort((a, b) => (b.drop - a.drop) || ((b.lossCp ?? 0) - (a.lossCp ?? 0)) || (a.ply - b.ply));
    const pick = blunderCands[0];
    usedPlies.add(pick.ply);
    moments.push(formatBlunderMoment(pick, lang));
  }

  // 2. Missed opportunity: user move right after an opponent blunder/soft_blunder (or position where bestSan won >= 200 cp / forced mate)
  const missedCands = [];
  for (const m of scoredUser) {
    if (usedPlies.has(m.ply)) continue;
    if (m.decided) continue;
    if (m.drop < 0.12) continue;
    if (m.bestSan && m.san && m.bestSan === m.san) continue;
    const prev = prevByPly.get(m.ply);
    const afterOppErr = !!(prev && prev.mover === 'opp' && (
      prev.classification === 'blunder' || prev.classification === 'soft_blunder' || prev.classification === 'mistake' || (Number.isFinite(prev.drop) && prev.drop >= 0.12)
    ));
    const bCp = scoreToCp(m.before);
    const mateAvail = !!(m.before?.mate != null && m.before.mate > 0);
    const wonBig = !!((m.bestSan || m.bestUci) && (mateAvail || (bCp != null && bCp >= 200)));
    if (afterOppErr || wonBig) {
      missedCands.push({ m, afterOppErr, mateAvail });
    }
  }
  if (missedCands.length) {
    missedCands.sort((a, b) => (
      (Number(b.afterOppErr) - Number(a.afterOppErr)) ||
      (Number(b.mateAvail) - Number(a.mateAvail)) ||
      (b.m.drop - a.m.drop) ||
      (a.m.ply - b.m.ply)
    ));
    const pick = missedCands[0].m;
    usedPlies.add(pick.ply);
    moments.push(formatMissedMoment(pick, lang));
  }

  // 3. Best move: user move with smallest loss (drop <= 0.03) in the sharpest/most critical position
  const bestCands = [];
  for (const m of scoredUser) {
    if (usedPlies.has(m.ply)) continue;
    if (m.drop > 0.03) continue;
    const prev = prevByPly.get(m.ply);
    bestCands.push({ m, prev, score: criticalityScore(m, prev) });
  }
  if (bestCands.length) {
    bestCands.sort((a, b) => (b.score - a.score) || (a.m.drop - b.m.drop) || (b.m.ply - a.m.ply));
    const pick = bestCands[0];
    usedPlies.add(pick.m.ply);
    moments.push(formatBestMoment(pick.m, pick.prev, lang));
  }

  return {
    accuracy,
    estimatedRating,
    moveCount: scoredUser.length,
    blunders,
    mistakes,
    moments,
  };
}
