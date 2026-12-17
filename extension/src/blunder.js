// Blunder detector. Pure logic (win-probability, classification, loss text) plus a tracker that attributes the move
// played between two observed positions and judges it with engine evals (injected, cached). No DOM here.
import { findMovePath, applyMove, positionKey, sanOf, parseFen, moveFacts, legalMoves } from './san.js';
import { normalizeLang, pieceName, josa, t } from './i18n.js';
import {
  NAMES, VALUES, attacks, findKing, squareAttackers, makeAfterBoard, pvMaterialGain,
  detectDiscoveredCheck, detectPinOrSkewer, detectFork, seeMoveGain,
} from './explainer.js';

const FILES = 'abcdefgh';
const uciOf = (m) => (!m ? '' : typeof m === 'string' ? m : (m.uci || `${m.from || ''}${m.to || ''}${m.promotion || ''}`));
const sideOf = (fen) => parseFen(fen)?.turn || null;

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
/** In Dominate mode, user moves maintaining at least this comfortable edge (or forced mate) never flag for skipping mate. */
export const DOMINATE_DECIDED_CP = 300;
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
  {
    thresholds = THRESHOLDS,
    blunderCp = BLUNDER_CP,
    softBlunderCp = SOFT_BLUNDER_CP,
    decidedCp = DECIDED_CP,
    dominate = false,
    dominateWinFloorCp = DOMINATE_DECIDED_CP,
  } = {},
) {
  const b = scoreToCp(before), a = scoreToCp(after);
  if (b == null || a == null) return null;
  const drop = winProb(b) - winProb(a);
  const lossCp = Math.max(0, b - a);
  const allowedMate = after.mate != null && after.mate <= 0 && !(before.mate != null && before.mate <= 0);
  const domFloor = Number.isFinite(dominateWinFloorCp) ? dominateWinFloorCp : DOMINATE_DECIDED_CP;
  const dominateMaintainedWin = Boolean(
    dominate
    && ((before.mate != null && before.mate > 0) || (before.mate == null && b >= domFloor))
    && !allowedMate
    && ((after.mate != null && after.mate > 0) || (after.mate == null && after.cp != null && after.cp !== 0 && after.cp >= domFloor)),
  );
  const decided = dominateMaintainedWin || (b >= decidedCp && a >= decidedCp) || (b <= -decidedCp && a <= -decidedCp);
  const missedMate = dominateMaintainedWin
    ? false
    : (before.mate != null && before.mate > 0 && !(after.mate != null && after.mate > 0));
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

function reasonPiece(pieceKey, lang, asObject = false) {
  const ko = normalizeLang(lang) === 'ko';
  if (!ko) return pieceKey;
  const kp = pieceName(pieceKey, 'ko') || pieceKey;
  return asObject ? `${kp}${josa(kp, '을/를')}` : kp;
}

function isKingZoneAttack(board, mf, kingSq, targetColor) {
  if (!board || !mf || mf.castle || !kingSq) return false;
  const mp = board[mf.toRank]?.[mf.toFile];
  if (!mp) return false;
  const mType = mf.promotion
    ? (Object.entries(NAMES).find(([, n]) => n === mf.promotion)?.[0] || mf.type)
    : mf.type;
  if (mType === 'k') return false;
  const [kx, ky] = kingSq;
  const campMinR = targetColor === 'w' ? 0 : 4;
  const campMaxR = targetColor === 'w' ? 3 : 7;
  const kz = attacks(board, mf.toFile, mf.toRank, mp).filter(([ax, ay]) => (
    Math.max(Math.abs(ax - kx), Math.abs(ay - ky)) <= 1
    && (ax !== kx || ay !== ky)
    && ay >= campMinR && ay <= campMaxR
  ));
  if (kz.length >= 2) return true;
  if (mType !== 'p') {
    return kz.some(([ax, ay]) => (
      board[ay][ax]?.toLowerCase() === 'p'
      && squareAttackers(board, ax, ay, targetColor).length <= 1
    ));
  }
  return false;
}

function inspectPvConsequences(fenAfter, pv, refuterColor) {
  if (!fenAfter || !Array.isArray(pv) || !pv.length) return { hasPromotion: false, hasFollowupCheck: false };
  let cur = fenAfter;
  let hasPromotion = false;
  let hasFollowupCheck = false;
  for (let i = 0; i < Math.min(pv.length, 5); i++) {
    const u = pv[i];
    if (typeof u !== 'string') break;
    const mf = moveFacts(cur, u);
    if (!mf) break;
    if (mf.color === refuterColor) {
      if (mf.promotion) hasPromotion = true;
      if (i >= 1 && mf.check) hasFollowupCheck = true;
    }
    const nx = applyMove(cur, mf.uci);
    if (!nx) break;
    cur = nx;
  }
  return { hasPromotion, hasFollowupCheck };
}

function analyzeMoveSafety(afterRefuteFen, afterRefuteBoard, rf, refuterColor) {
  const refuteToSq = FILES[rf.toFile] + (rf.toRank + 1);
  const afterRefuteMoves = afterRefuteFen ? legalMoves(afterRefuteFen) : [];
  const recaps = afterRefuteMoves.filter((u) => u.slice(2, 4) === refuteToSq);
  const promoType = rf.promotion ? Object.entries(NAMES).find(([, n]) => n === rf.promotion)?.[0] || null : null;
  const effectiveType = promoType || rf.type;
  const refuteVal = VALUES[effectiveType] ?? 0;
  const pieceAt = (b, sq) => b[+sq[1] - 1]?.[FILES.indexOf(sq[0])] || null;
  const hasFriendlyRecap = (recapUci) => {
    if (!afterRefuteFen) return squareAttackers(afterRefuteBoard, rf.toFile, rf.toRank, refuterColor).length > 0;
    const nx = applyMove(afterRefuteFen, recapUci);
    return nx ? legalMoves(nx).some((u) => u.slice(2, 4) === refuteToSq) : false;
  };
  let hangingFree = false, lostToLower = false, lostToEqual = false;
  for (const u of recaps) {
    const rp = pieceAt(afterRefuteBoard, u.slice(0, 2));
    const rt = rp ? rp.toLowerCase() : null;
    if (!rt) continue;
    if (!hasFriendlyRecap(u)) hangingFree = true;
    if (rt !== 'k' && VALUES[rt] < refuteVal) lostToLower = true;
    if (rt !== 'k' && VALUES[rt] <= refuteVal) lostToEqual = true;
  }
  return {
    refuteToSq,
    afterRefuteMoves,
    recaps,
    refuteVal,
    noEqualLoss: !hangingFree && !lostToEqual,
    safeNotHung: !hangingFree && !lostToLower,
  };
}

function pvMaterialBreakdown(fenAfter, pv, refuterColor) {
  if (!fenAfter || !Array.isArray(pv) || pv.length < 2) return null;
  const net = pvMaterialGain(fenAfter, pv, refuterColor);
  if (net < 2) return null;
  let cur = fenAfter;
  const wonPieces = [];
  const lostVals = [];
  for (const u of pv.slice(0, 6)) {
    if (typeof u !== 'string') break;
    const mf = moveFacts(cur, u);
    if (!mf) break;
    if (mf.captured) {
      const capKey = Object.entries(NAMES).find(([, n]) => n === mf.captured)?.[0] || null;
      if (mf.color === refuterColor) {
        if (capKey) wonPieces.push(mf.captured);
      } else {
        lostVals.push(mf.capturedValue || 0);
      }
    }
    const nx = applyMove(cur, mf.uci);
    if (!nx) break;
    cur = nx;
  }
  return { net, wonPieces, lostVals };
}

function classifyBlunderReason(v, { lang = 'en', revealMove = true } = {}) {
  if (!v || typeof v !== 'object') return { kind: null, text: '' };
  const variant = v.variant || v.severity || v.level;
  if (variant === 'ok' || variant === 'alt_good' || variant === 'good' || variant === 'alt_inaccuracy' || variant === 'inaccuracy') {
    return { kind: null, text: '' };
  }
  const l = normalizeLang(lang);
  const isOpp = v.kind === 'opp' || v.mover === 'opp';
  const c = v.classification || {};
  const mk = (kind, key, params = {}) => ({ kind, text: t(key, params, l) });

  const beforeCp = v.before ? scoreToCp(v.before) : null;
  const afterCp = v.after ? scoreToCp(v.after) : null;
  const lossCp = Number.isFinite(c.lossCp)
    ? c.lossCp
    : (beforeCp != null && afterCp != null ? Math.max(0, beforeCp - afterCp) : null);

  const fenAfter = typeof v.fen === 'string' ? v.fen : (typeof v.fenAfter === 'string' ? v.fenAfter : null);
  const posAfter = fenAfter ? parseFen(fenAfter) : null;
  const moveUci = uciOf(v.move) || (typeof v.uci === 'string' ? v.uci : '');
  const moveTo = typeof v.move?.to === 'string'
    ? v.move.to
    : (/^[a-h][1-8]([a-h][1-8])/.test(moveUci) ? moveUci.slice(2, 4) : null);

  let pv = Array.isArray(v.pv) ? v.pv.map((m) => uciOf(m)).filter(Boolean) : [];
  if (pv.length && posAfter && !moveFacts(fenAfter, pv[0]) && pv.length >= 2 && moveFacts(fenAfter, pv[1])) {
    pv = pv.slice(1);
  }
  const refuteCandidate = uciOf(v.refutation) || (isOpp ? uciOf(v.best) : '') || uciOf(v.refuteUci) || pv[0] || '';
  const rf = posAfter && refuteCandidate ? moveFacts(fenAfter, refuteCandidate) : null;
  const refuteUci = rf ? rf.uci : null;
  const pvOnAfter = pv.length ? pv : (refuteUci ? [refuteUci] : []);

  const afterMate = v.after?.mate != null ? Number(v.after.mate) : null;
  const beforeMate = v.before?.mate != null ? Number(v.before.mate) : null;
  const curMate = Number.isFinite(v.curMate) ? v.curMate : null;

  // 1. Allows forced checkmate
  const allowsMateFlag = !!c.allowedMate || (afterMate != null && afterMate <= 0) || !!rf?.mate || (curMate != null && curMate > 0);
  let legalMate1 = false;
  if (!allowsMateFlag && posAfter && !rf && !c.missedMate && !Number.isFinite(c.lossCp) && afterMate == null) {
    for (const u of legalMoves(fenAfter)) {
      if (moveFacts(fenAfter, u)?.mate) { legalMate1 = true; break; }
    }
  }
  if (allowsMateFlag || legalMate1) {
    let mateN = null;
    if (afterMate != null && afterMate < 0) mateN = Math.abs(Math.trunc(afterMate));
    else if (curMate != null && curMate > 0) mateN = Math.trunc(curMate);
    else if (rf?.mate || legalMate1 || afterMate === 0) mateN = 1;
    return mateN != null && mateN >= 1
      ? mk('allowed_mate', 'blunder.reason.allowsMateN', { n: mateN })
      : mk('allowed_mate', 'blunder.reason.allowsMate');
  }

  // 2. Missed forced checkmate
  if (c.missedMate || (beforeMate != null && beforeMate > 0 && !(afterMate > 0))) {
    return mk('missed_mate', 'blunder.reason.missedMate');
  }

  const formatHung = (pieceNameEn, victimSq) => {
    const pieceArg = reasonPiece(pieceNameEn, l, true);
    if (isOpp) return mk('hung_piece', 'blunder.reason.leftOpp', { piece: pieceArg });
    if (victimSq && moveTo && victimSq === moveTo) {
      return revealMove && victimSq
        ? mk('hung_piece', 'blunder.reason.hungUserSq', { piece: pieceArg, sq: victimSq })
        : mk('hung_piece', 'blunder.reason.hungUser', { piece: pieceArg });
    }
    return revealMove && victimSq
      ? mk('hung_piece', 'blunder.reason.leftUserSq', { piece: pieceArg, sq: victimSq })
      : mk('hung_piece', 'blunder.reason.leftUser', { piece: pieceArg });
  };

  let rfSeizesActivity = false;

  // 3. Tactical analysis on fenAfter + refutation/PV
  if (posAfter) {
    const refuterColor = posAfter.turn;
    const blundererColor = refuterColor === 'w' ? 'b' : 'w';

    if (rf) {
      const afterRefuteFen = applyMove(fenAfter, rf.uci);
      const afterRefuteBoard = afterRefuteFen ? parseFen(afterRefuteFen)?.board : makeAfterBoard(posAfter.board, rf);
      const safety = analyzeMoveSafety(afterRefuteFen, afterRefuteBoard, rf, refuterColor);

      // 3a0. Immediate pawn promotion when not capturing a major/minor piece
      if (rf.promotion && (!rf.captured || rf.capturedValue < 5)) {
        return mk('allows_promotion', 'blunder.reason.allowsPromotion');
      }

      // 3a. Immediate non-pawn capture: undefended piece or losing trade (positive SEE >= 2)
      if (rf.captured && rf.capturedValue >= 3) {
        const victimSq = rf.enPassant ? FILES[rf.toFile] + (rf.fromRank + 1) : safety.refuteToSq;
        const moverHasRecap = safety.afterRefuteMoves.some((u) => u.slice(2, 4) === victimSq);
        if (!moverHasRecap) {
          return formatHung(rf.captured, victimSq);
        }
        const see = seeMoveGain(posAfter.board, rf);
        if (see >= 2) {
          if (rf.captured === 'rook' && see === 2) {
            return mk('loses_exchange', isOpp ? 'blunder.reason.losesExchangeOpp' : 'blunder.reason.losesExchangeUser');
          }
          return mk('loses_piece', 'blunder.reason.losesPiece', { piece: reasonPiece(rf.captured, l, false) });
        }
      }

      if (rf.promotion) {
        return mk('allows_promotion', 'blunder.reason.allowsPromotion');
      }

      // 3b. Fork -> Skewer -> Pin -> Discovered check on refutation move
      if (!rf.castle && safety.noEqualLoss) {
        const fork = detectFork(afterRefuteBoard, rf, refuterColor, blundererColor, safety.recaps, safety.afterRefuteMoves);
        if (fork) return mk('fork', 'blunder.reason.fork');
      }
      if (safety.safeNotHung) {
        const ps = detectPinOrSkewer(
          afterRefuteBoard, rf, refuterColor, blundererColor, safety.refuteToSq, safety.recaps, safety.refuteVal,
        );
        if (ps?.kind === 'skewer') return mk('skewer', 'blunder.reason.skewer');
        if (ps?.kind === 'pin') return mk('pin', 'blunder.reason.pin');
      }
      const disc = detectDiscoveredCheck(posAfter.board, afterRefuteBoard, rf, refuterColor, blundererColor);
      if (disc) return mk('discovered_check', 'blunder.reason.discoveredCheck');

      // 3c. Deflection check -> fork on ply 3 of PV (e.g. Bxf7+ Kxf7 Ng4+)
      if (rf.check && pvOnAfter.length >= 3 && afterRefuteFen) {
        const f1 = applyMove(afterRefuteFen, pvOnAfter[1]);
        const mf2 = f1 ? moveFacts(f1, pvOnAfter[2]) : null;
        if (mf2 && !mf2.castle) {
          const f2 = applyMove(f1, mf2.uci);
          const pos1 = parseFen(f1);
          const b2 = f2 ? parseFen(f2)?.board : (pos1 ? makeAfterBoard(pos1.board, mf2) : null);
          if (b2) {
            const s2 = analyzeMoveSafety(f2, b2, mf2, refuterColor);
            if (s2.noEqualLoss && detectFork(b2, mf2, refuterColor, blundererColor, s2.recaps, s2.afterRefuteMoves)) {
              return mk('fork', 'blunder.reason.fork');
            }
          }
        }
      }

      // 3d. Multi-ply PV net material loss
      const pvInfo = pvMaterialBreakdown(fenAfter, pvOnAfter, refuterColor);
      if (pvInfo) {
        const valOfName = (n) => VALUES[Object.entries(NAMES).find(([, nm]) => nm === n)?.[0] || 'p'] || 0;
        const wonSorted = pvInfo.wonPieces.slice().sort((a, b) => valOfName(b) - valOfName(a));
        const topPiece = wonSorted[0];
        if (wonSorted.includes('rook') && pvInfo.net === 2 && pvInfo.lostVals.some((x) => x === 3)) {
          return mk('loses_exchange', isOpp ? 'blunder.reason.losesExchangeOpp' : 'blunder.reason.losesExchangeUser');
        }
        if (topPiece && valOfName(topPiece) >= 3 && pvInfo.net >= valOfName(topPiece) - 1) {
          return mk('loses_piece', 'blunder.reason.losesPiece', { piece: reasonPiece(topPiece, l, false) });
        }
      }

      // 3e. Multi-ply PV pawn promotion
      const pvConseq = inspectPvConsequences(fenAfter, pvOnAfter, refuterColor);
      if (pvConseq.hasPromotion) {
        return mk('allows_promotion', 'blunder.reason.allowsPromotion');
      }

      // 3f. Clean free pawn capture (SEE === 1 or undefended pawn)
      if (rf.captured === 'pawn') {
        const victimSq = rf.enPassant ? FILES[rf.toFile] + (rf.fromRank + 1) : safety.refuteToSq;
        const moverHasRecap = safety.afterRefuteMoves.some((u) => u.slice(2, 4) === victimSq);
        const see = seeMoveGain(posAfter.board, rf);
        if (!moverHasRecap || see === 1) {
          return mk('drops_free_pawn', isOpp ? 'blunder.reason.dropsFreePawnOpp' : 'blunder.reason.dropsFreePawnUser');
        }
      }

      // 3g. Exposes king to strong attack (check, king-zone pressure, or follow-up check in PV)
      const blundererKing = findKing(afterRefuteBoard, blundererColor);
      const kzAttack = safety.safeNotHung && isKingZoneAttack(afterRefuteBoard, rf, blundererKing, blundererColor);
      const mildSoftCheck = (variant === 'soft_blunder' || c.level === 'soft_blunder')
        && lossCp != null
        && lossCp < 180
        && !kzAttack
        && !pvConseq.hasFollowupCheck
        && rf.type !== 'q';
      if ((rf.check && !mildSoftCheck) || kzAttack || (pvConseq.hasFollowupCheck && (lossCp == null || lossCp >= 120))) {
        return mk('exposes_king', isOpp ? 'blunder.reason.exposesKingOpp' : 'blunder.reason.exposesKingUser');
      }

      const movedP = afterRefuteBoard?.[rf.toRank]?.[rf.toFile];
      const rfTargetsCenter = movedP
        ? attacks(afterRefuteBoard, rf.toFile, rf.toRank, movedP).some(([x, y]) => (x === 3 || x === 4) && (y === 3 || y === 4))
        : false;
      rfSeizesActivity = Boolean(rf.check || rf.develops || rf.centre || rf.threatens || rfTargetsCenter);
    } else {
      // No refutation move supplied (e.g. lightweight unit test): scan legal captures & checking forks safely
      let bestCap = null;
      for (const u of legalMoves(fenAfter)) {
        const mf = moveFacts(fenAfter, u);
        if (!mf || !mf.captured || mf.capturedValue < 3) continue;
        const capSq = mf.enPassant ? FILES[mf.toFile] + (mf.fromRank + 1) : FILES[mf.toFile] + (mf.toRank + 1);
        const nx = applyMove(fenAfter, mf.uci);
        const hasRecap = nx ? legalMoves(nx).some((r) => r.slice(2, 4) === capSq) : false;
        const see = hasRecap ? seeMoveGain(posAfter.board, mf) : mf.capturedValue;
        const priority = (capSq === moveTo ? 100 : 0) + (!hasRecap ? 50 : 0) + see;
        if ((!hasRecap || see >= 2) && (!bestCap || priority > bestCap.priority)) {
          bestCap = { mf, capSq, hasRecap, see, priority };
        }
      }
      if (bestCap) {
        if (!bestCap.hasRecap) return formatHung(bestCap.mf.captured, bestCap.capSq);
        if (bestCap.mf.captured === 'rook' && bestCap.see === 2) {
          return mk('loses_exchange', isOpp ? 'blunder.reason.losesExchangeOpp' : 'blunder.reason.losesExchangeUser');
        }
        return mk('loses_piece', 'blunder.reason.losesPiece', { piece: reasonPiece(bestCap.mf.captured, l, false) });
      }
      for (const u of legalMoves(fenAfter)) {
        const mf = moveFacts(fenAfter, u);
        if (!mf || !mf.check || mf.castle) continue;
        const nx = applyMove(fenAfter, mf.uci);
        const b2 = nx ? parseFen(nx)?.board : makeAfterBoard(posAfter.board, mf);
        if (!b2) continue;
        const s2 = analyzeMoveSafety(nx, b2, mf, refuterColor);
        if (s2.noEqualLoss && detectFork(b2, mf, refuterColor, blundererColor, s2.recaps, s2.afterRefuteMoves)) {
          return mk('fork', 'blunder.reason.fork');
        }
      }
    }
  }

  // 4. Human-language eval-swing impact fallbacks (never raw ~X.Y pawns)
  if (beforeCp != null && beforeCp >= 200 && afterCp != null && afterCp <= 50) {
    return mk('throws_winning_edge', isOpp ? 'blunder.reason.throwsWinningEdgeOpp' : 'blunder.reason.throwsWinningEdgeUser');
  }
  if ((afterCp != null && afterCp <= -250) || (lossCp != null && lossCp >= 300)) {
    return mk('decisive_advantage', isOpp ? 'blunder.reason.decisiveAdvantageOpp' : 'blunder.reason.decisiveAdvantageUser');
  }
  if (rfSeizesActivity) {
    return mk('initiative', isOpp ? 'blunder.reason.initiativeOpp' : 'blunder.reason.initiativeUser');
  }
  if ((lossCp != null && lossCp >= 110) || variant === 'soft_blunder' || c.level === 'soft_blunder') {
    return mk('clear_advantage', isOpp ? 'blunder.reason.clearAdvantageOpp' : 'blunder.reason.clearAdvantageUser');
  }
  const hasVerdictSignal = Boolean(
    posAfter
    || beforeCp != null
    || afterCp != null
    || lossCp != null
    || beforeMate != null
    || afterMate != null
    || curMate != null
    || c.allowedMate
    || c.missedMate
    || variant === 'blunder'
    || variant === 'soft_blunder'
    || c.level === 'blunder'
    || c.level === 'soft_blunder',
  );
  if (!hasVerdictSignal) return { kind: null, text: '' };
  return mk('weakness', isOpp ? 'blunder.reason.weaknessOpp' : 'blunder.reason.weaknessUser');
}

/**
 * Concise, deterministic, 0ms blunder/soft-blunder explanation (<= 12-15 words) in EN or KO.
 * Respects `{ revealMove: false }` by never leaking exact squares or punish SAN moves.
 */
export function explainBlunderReason(verdict, { lang = 'en', revealMove = true } = {}) {
  return classifyBlunderReason(verdict, { lang, revealMove }).text;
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
  const reasonInfo = classifyBlunderReason(v, { lang: l, revealMove });
  const isOpp = v.kind === 'opp' || v.mover === 'opp';
  const reasonText = reasonInfo.text || t(isOpp ? 'blunder.reason.weaknessOpp' : 'blunder.reason.weaknessUser', {}, l);
  const isSoft = (v.severity || v.level || v.classification?.level) === 'soft_blunder';
  const isMateReason = reasonInfo.kind === 'allowed_mate' || reasonInfo.kind === 'missed_mate';
  const bestSan = v.best?.san || '';

  if (!isOpp) {
    if (isSoft) {
      const better = bestSan ? t('banner.userSoftBetter', { san: bestSan }, l) : '';
      return isMateReason
        ? t('banner.userSoftMate', { reason: reasonText, better }, l)
        : t('banner.userSoft', { reason: reasonText, better }, l);
    }
    const better = bestSan
      ? t(isMateReason ? 'banner.userMateBetter' : 'banner.userBetter', { san: bestSan }, l)
      : '';
    return isMateReason
      ? t('banner.userMate', { reason: reasonText, better }, l)
      : t('banner.userBlunder', { reason: reasonText, better }, l);
  }

  if (!revealMove) {
    return t(isSoft ? 'banner.oppSoftHidden' : 'banner.oppBlunderHidden', { reason: reasonText }, l);
  }
  const play = bestSan ? t('banner.oppPlay', { san: bestSan }, l) : '!';
  return t(isSoft ? 'banner.oppSoftReveal' : 'banner.oppBlunderReveal', { reason: reasonText, play }, l);
}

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
  getMode = () => null, dominateWinFloorCp = DOMINATE_DECIDED_CP,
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
      if (!after && legalMoves(curFen).length === 0) {
        after = moveFacts(prevFen, uci)?.mate ? { cp: null, mate: 1 } : { cp: 0, mate: null };
      }
      if (!after) return;
      memo.set(positionKey(curFen), negate(after)); // stm-of-curFen POV, reused when the next ply is judged
      const activeMode = typeof getMode === 'function' ? getMode() : getMode;
      const dominateForUser = kind === 'user' && activeMode === 'dominate';
      const c = classify(before, after, {
        thresholds,
        blunderCp,
        softBlunderCp,
        decidedCp,
        dominate: dominateForUser,
        dominateWinFloorCp,
      });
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
          decided: Boolean(c.decided),
          drop: c.drop,
          lossCp: c.lossCp,
        });
      } catch (e) { onError(e); }
      if (!alertsEnabled() || !isAlertable) return;
      if (ply - myPly >= MAX_AGE[kind] || (current && current.ply > myPly)) return; // too late or superseded by a newer ply
      const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci);
      const severity = c.level;
      const markKind = severity === 'soft_blunder' ? `${kind}_soft` : kind;
      const curSnapshot = curRes || peekScored(curFen) || peek(curFen) || null;
      const linePv = Array.isArray(line?.pv) && uciOf(line.pv[0]) === uci ? line.pv.slice(1) : null;
      const pvOnCur = Array.isArray(curSnapshot?.pv) && curSnapshot.pv.length
        ? curSnapshot.pv.map((mv) => uciOf(mv)).filter(Boolean)
        : (Array.isArray(curSnapshot?.lines?.[0]?.pv) && curSnapshot.lines[0].pv.length
            ? curSnapshot.lines[0].pv.map((mv) => uciOf(mv)).filter(Boolean)
            : (linePv ? linePv.map((mv) => uciOf(mv)).filter(Boolean) : []));
      const refRaw = kind === 'opp' ? best : (curSnapshot?.best || pvOnCur[0] || null);
      const refUci = uciOf(refRaw);
      const refutation = refUci
        ? { uci: refUci, san: (kind === 'opp' && best?.san) || sanOf(curFen, refUci) }
        : null;
      const v = {
        kind, level: severity, severity, markKind, fen: curFen, prevFen, ply: myPly, gamePly,
        move: { uci, from: m[1], to: m[2], san },
        best,
        refutation,
        pv: pvOnCur,
        before: { cp: before.cp, mate: before.mate },
        after: { cp: after.cp, mate: after.mate },
        classification: c,
      };
      v.reason = explainBlunderReason(v);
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
