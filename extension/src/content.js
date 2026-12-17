import { updateArrow, removeArrow, showBlunderMarks, clearBlunderMarks, drawThreats, clearThreats, drawPlannedThreats, clearPlannedThreats, drawMateSequence, clearMateSequence, drawTacticSequence, clearTacticSequence, drawPieceHint, clearPieceHint, drawVisionBranches, clearVisionBranches, drawBoardHeat, clearBoardHeat } from './overlay.js';
import { createPanel, createPanelFlow, requestRationale, requestPostGameCoaching, PANEL_POS_KEY, normalizePanelPos, loadPanelPos, savePanelPos, clearPanelPos } from './panel.js';
import { explainMove, explainOpponentMove } from './explainer.js';
import { fallbackText, getSettings, SETTINGS_KEY } from './rationale.js';
import {
  maybeShowBanner, findBanner, updateBannerLang,
  LIVE_WARNING_KEY, DEFAULT_LIVE_WARNING, normalizeLiveWarning, loadLiveWarning,
} from './fairplay.js';
import { MODE_KEY, DEFAULT_MODE, modeList, loadMode, saveMode, normalizeMode, applyMode, createSuggestionController, MAX_MULTIPV, WIDE_MULTIPV } from './modes.js';
import { OPENING_KEY, DEFAULT_OPENING, openingList, loadOpening, saveOpening, normalizeOpening, lookupOpeningMove, isOpeningPhase } from './openings.js';
import { HINT_LEVEL_KEY, DEFAULT_HINT_LEVEL, hintLevelList, loadHintLevel, saveHintLevel, normalizeHintLevel, formatPieceHint, formatPrincipleHint } from './hints.js';
import { LANG_KEY, DEFAULT_LANG, normalizeLang, loadLang, saveLang, t } from './i18n.js';
import { createAnalysisScheduler } from './analysis.js';
import { BLUNDER_KEY, bannerText, appraiseAlternativeMove, loadBlunderEnabled, normalizeBlunderEnabled, createBlunderTracker, scoreOf, negate } from './blunder.js';
import { EVAL_BAR_KEY, DEFAULT_EVAL_BAR, normalizeEvalBar, loadEvalBar, createEvalBar } from './evalbar.js';
import { HEATMAP_KEY, DEFAULT_HEATMAP_ENABLED, HEATMAP_MAX_SQUARES, normalizeHeatmapEnabled, loadHeatmapEnabled, computeBoardHeat } from './heatmap.js';
import { createGameRecorder, buildRecap } from './recap.js';
import {
  FEEDBACK_MODE_KEY, normalizeFeedbackMode,
  COACHING_MODE_KEY, DEFAULT_COACHING_MODE, normalizeCoachingMode, coachingModeList, loadCoachingMode, saveCoachingMode,
  buildGamePositions, analyzeCompletedGame, buildEngineTakeaway,
} from './feedback.js';
import {
  THREAT_ALERTS_KEY, DEFAULT_THREAT_ALERTS, loadThreatAlerts, normalizeThreatAlerts, detectOpponentThreats,
  THREAT_PLANNER_KEY, DEFAULT_THREAT_PLANNER, loadThreatPlanner, normalizeThreatPlanner, detectPlantedThreats,
} from './threats.js';
import { buildMateSequence, buildTacticSequence } from './mate.js';
import { buildVisionBranches, VISION_MAX_PLIES } from './vision.js';
import { orientation } from './board.js';
import { readState, createTurnController, watchBoard } from './turn.js';
import { createWatchdog, isLiveGameVsPerson } from './guard.js';
import { evaluateGameState, logGameState, formatDiagnostics, safePathname } from './gamestate.js';
import { parseFen, positionKey, legalMoves, sanOf, applyMove, findMovePath } from './san.js';

export const NOTICE_ATTR = 'data-chessmate-notice';
const ENGINE_TIMEOUT_MS = 20000; // a search that never answers (worker blocked/crashed) must not wedge every later analysis


// Engine is owned by engine.js (createEngine({workerFactory})). Loaded lazily so a missing
// engine never breaks overlay/turn wiring.
// Load failures are retried at most 3 times with exponential cooldown (never in a tight loop).
let enginePromise = null;
let loadedEngine = null;
let engineToken = 0;
let injectedEngine = false;
let engineGuard = null;
const engineFail = { n: 0, until: 0 };
function getEngine() {
  if (enginePromise) return enginePromise;
  if (engineFail.n >= 3 || Date.now() < engineFail.until) return Promise.reject(new Error('engine unavailable'));
  injectedEngine = false;
  const myToken = ++engineToken;
  const p = import('./engine.js').then(async (m) => {
    const workerFactory = await m.prepareBlobWorkerFactory();
    if (engineToken !== myToken || (engineGuard && !engineGuard())) {
      if (enginePromise === p) { enginePromise = null; loadedEngine = null; }
      throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    }
    const eng = m.createEngine({ workerFactory });
    if (enginePromise === p) loadedEngine = eng;
    return eng;
  });
  enginePromise = p;
  p.catch((e) => {
    if (enginePromise === p) { enginePromise = null; loadedEngine = null; }
    if (e && e.name === 'AbortError') return;
    engineFail.n++; engineFail.until = Date.now() + 2000 * 2 ** engineFail.n;
  });
  return p;
}
function stopLoadedEngine(isStillInactive = () => true) {
  if (!enginePromise) return;
  if (loadedEngine) { try { loadedEngine.stop(); } catch { /* ignore */ } return; }
  const p = enginePromise;
  if (!injectedEngine && isStillInactive()) {
    engineToken++;
    enginePromise = null;
  }
  Promise.resolve(p).then((eng) => {
    if (isStillInactive()) { try { eng?.stop?.(); } catch { /* ignore */ } }
  }).catch(() => {});
}
async function analyzeWithTimeout(fen, o) {
  const { isCancelled, ...engineOpts } = o || {};
  const engine = await getEngine();
  if (isCancelled?.() || (engineGuard && !engineGuard())) {
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  }
  let timer;
  try {
    return await Promise.race([
      engine.analyze(fen, engineOpts),
      new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('engine timeout'), { name: 'TimeoutError' })), ENGINE_TIMEOUT_MS); }),
    ]);
  } catch (e) {
    if (e && e.name === 'TimeoutError') { // engine wedged: throw it away so the next attempt builds a fresh one (bounded by engineFail)
      try { engine.dispose(); } catch { /* ignore */ }
      if (enginePromise) { enginePromise = null; loadedEngine = null; engineFail.n++; engineFail.until = Date.now() + 2000 * 2 ** engineFail.n; }
    }
    throw e;
  } finally { clearTimeout(timer); }
}

// Single scheduler in front of the engine: caches per position, the user's-turn analysis (high) preempts blunder back-fill (low).
const scheduler = createAnalysisScheduler({
  analyze: analyzeWithTimeout,
});

/**
 * Wire everything up. `opts` is for tests: { setTimer, clearTimer, now, loc, storage, notifyDelay, watchdog, chromeApi, win }.
 * Freeze protection (issue #20): the observer is throttled (notifyDelay, default 120ms), ignores our own nodes and
 * clock ticks, every tick is timed by a watchdog that switches ChessMate off for the tab (with a small notice) if it
 * keeps overrunning, and all storage/messaging failures are swallowed (no retry loops).
 * Fail-closed gate (issue #22): Stockfish, overlay, panel, blunder detector, fair-play banner/warning and LLM calls
 * stay off unless an active game/analysis/puzzle session is confirmed.
 */
/** Test hook: replace/reset the shared engine promise and its failure counters. */
export function __resetEngine(p = null) {
  engineToken++;
  injectedEngine = !!p;
  enginePromise = p;
  loadedEngine = null;
  engineFail.n = 0;
  engineFail.until = 0;
  engineGuard = null;
  if (p) Promise.resolve(p).then((eng) => { if (enginePromise === p) loadedEngine = eng; }).catch(() => {});
}

/** Exported diagnostics helper for testing / inspection. */
export function getDiagnostics(doc = document, loc = globalThis.location, opts = {}) {
  return formatDiagnostics(doc, loc, opts);
}

function inferLastOppTo(fen, moves) {
  if (!fen || !Array.isArray(moves) || !moves.length) return null;
  const pos = parseFen(fen);
  if (!pos) return null;
  const opp = pos.turn === 'w' ? 'b' : 'w';
  const raw = String(moves[moves.length - 1] || '').replace(/[+#!?]+$/, '').trim();
  if (!raw) return null;
  let to = null;
  if (/^(?:O-O-O|0-0-0)$/.test(raw)) to = opp === 'w' ? 'c1' : 'c8';
  else if (/^(?:O-O|0-0)$/.test(raw)) to = opp === 'w' ? 'g1' : 'g8';
  else {
    const m = /([a-h][1-8])(?:=[QRBN])?(?:e\.p\.)?$/i.exec(raw);
    if (m) to = m[1].toLowerCase();
  }
  if (!to) return null;
  const p = pos.board[Number(to[1]) - 1]?.[to.charCodeAt(0) - 97];
  if (!p || (p === p.toUpperCase() ? 'w' : 'b') !== opp) return null;
  return { to };
}

export function start(doc = document, opts = {}) {
  const { setTimer = setTimeout, clearTimer = clearTimeout, notifyDelay = 120, now = () => Date.now() } = opts;
  const loc = opts.loc || globalThis.location;
  const win = opts.win || doc?.defaultView || (typeof window !== 'undefined' ? window : null);
  const api = opts.chromeApi || globalThis.chrome;
  const storage = opts.storage !== undefined ? opts.storage : api?.storage?.local;
  let disabled = false;
  let active = false;
  let watcher = null;
  let board = null;
  let bannerAttempted = false;
  let bannerGen = 0;
  let activeEpoch = 0;

  let currentLang = normalizeLang(opts.lang ?? DEFAULT_LANG);
  let langTouched = false;
  let barActive = false;

  let coachingMode = DEFAULT_COACHING_MODE;
  let coachingModeReady = typeof storage?.get !== 'function';
  let coachingModeTouched = false;
  let recordedMoves = [];
  let recordedOrient = 'w';
  let postGameEpoch = 0;
  let postGameActive = false;
  let lastFeedbackData = null;

  let pointHintKey = null;
  let pointHintLoading = false;
  let pointHintGen = 0;
  let pointHintResult = null;
  let modeReevalGen = 0;
  let modeReevalInFlight = false;
  let bookOverrideKey = null;

  const evalBar = createEvalBar({ doc, getBoard: () => board, lang: currentLang });
  let evalBarOn = DEFAULT_EVAL_BAR;
  let evalBarReady = typeof storage?.get !== 'function';
  let evalBarTouched = false;
  let lastEvalSnapshot = null;

  const isMastermind = () => !disabled && active && coachingModeReady && coachingMode === 'mastermind';
  const isSuggestionAllowed = () => !disabled && active && coachingModeReady && (coachingMode === 'full' || coachingMode === 'mastermind');
  const isBlunderAllowed = () => !disabled && active && coachingModeReady && (coachingMode === 'full' || coachingMode === 'mastermind' || coachingMode === 'point');
  const isEvalBarAllowed = () => (
    !disabled && active && coachingModeReady && (coachingMode === 'full' || coachingMode === 'mastermind' || coachingMode === 'point')
    && evalBarReady && evalBarOn && !!board
  );
  const curPosKey = (state = lastState) => (state?.fen ? (positionKey(state.fen) || state.fen) : null);
  const syncEvalBar = (state = lastState) => {
    if (!isEvalBarAllowed()) {
      try { evalBar.hide(); } catch { /* ignore */ }
      return;
    }
    const curState = state || (board ? safe(() => readState(board, doc)) : null);
    const curOrient = curState?.className
      ? orientation(curState.className)
      : orientation(board?.className || '');
    const cached = curState?.fen ? scheduler.peek(curState.fen) : null;
    if (cached && scoreOf(cached)) {
      lastEvalSnapshot = { fen: curState.fen, key: positionKey(curState.fen) || curState.fen, res: cached };
    }
    const src = (cached && scoreOf(cached))
      ? { res: cached, fen: curState.fen }
      : (lastEvalSnapshot ? { res: lastEvalSnapshot.res, fen: lastEvalSnapshot.fen } : null);
    if (!src) {
      try { evalBar.hide(); } catch { /* ignore */ }
      return;
    }
    try {
      evalBar.update(src.res, src.fen, { orient: curOrient, board, lang: currentLang });
    } catch { /* ignore */ }
  };
  let heatmapOn = DEFAULT_HEATMAP_ENABLED;
  let heatmapReady = typeof storage?.get !== 'function';
  let heatmapTouched = false;
  let heatmapActive = false;
  let lastHeatmapSig = null;
  const isHeatmapAllowed = () => (
    !disabled && active && coachingModeReady
    && (coachingMode === 'full' || coachingMode === 'mastermind' || coachingMode === 'point')
    && heatmapReady && heatmapOn && !!board
  );
  const clearHeatmapUi = () => {
    if (!heatmapActive && lastHeatmapSig === null) return;
    heatmapActive = false;
    lastHeatmapSig = null;
    if (board) {
      try { clearBoardHeat(board); } catch { /* ignore */ }
    }
  };
  const syncHeatmap = (state = lastState) => {
    if (!isHeatmapAllowed()) {
      if (board && (heatmapActive || lastHeatmapSig !== null)) clearHeatmapUi();
      return;
    }
    const curState = state || (board ? safe(() => readState(board, doc)) : null);
    const fen = curState?.fen;
    if (!fen) {
      clearHeatmapUi();
      return;
    }
    const curOrient = orientation(board?.className || curState?.className || '');
    const flipped = curOrient === 'b';
    const userColor = flipped ? 'b' : 'w';
    const key = positionKey(fen) || fen;
    const sig = `${key}|${userColor}|${flipped ? 1 : 0}`;
    if (sig === lastHeatmapSig) return;
    const cells = safe(() => computeBoardHeat(fen, userColor, { maxSquares: HEATMAP_MAX_SQUARES }));
    if (!Array.isArray(cells) || cells.length === 0) {
      lastHeatmapSig = sig;
      if (heatmapActive && board) {
        try { clearBoardHeat(board); } catch { /* ignore */ }
      }
      heatmapActive = false;
      return;
    }
    lastHeatmapSig = sig;
    heatmapActive = true;
    try { drawBoardHeat(board, cells, doc, { flipped }); } catch { /* ignore */ }
  };
  let oppObsState = null; // { fen, key, moves, orient, userTurn }
  let lastOppMoveRec = null; // { fenBefore, uci, san, keyAfter }
  let lastOppIntentSig = null;
  const isOppIntentModeAllowed = () => (
    !disabled
    && active
    && coachingModeReady
    && (coachingMode === 'full' || coachingMode === 'mastermind' || coachingMode === 'point')
    && !!board
  );
  const clearOppIntentDisplay = () => {
    lastOppIntentSig = null;
    try { panel.setOppIntent(null); } catch { /* ignore */ }
  };
  const resetOppIntentState = () => {
    oppObsState = null;
    lastOppMoveRec = null;
    clearOppIntentDisplay();
  };
  const recoverMidgameOppMove = (state, curKey, orient) => {
    if (!state?.userTurn || !Array.isArray(state.moves) || state.moves.length === 0) return null;
    const positions = safe(() => buildGamePositions(state.moves, orient));
    if (!Array.isArray(positions) || !positions.length) return null;
    const last = positions[positions.length - 1];
    if (!last || last.mover !== 'opp') return null;
    if ((positionKey(last.fenAfter) || last.fenAfter) !== curKey) return null;
    return { fenBefore: last.fenBefore, uci: last.uci, san: last.san, keyAfter: curKey };
  };
  const placementSquareDiff = (a, b) => {
    const expand = (p) => String(p || '').replace(/\d/g, (d) => '.'.repeat(+d)).replace(/\//g, '');
    const ga = expand(a);
    const gb = expand(b);
    if (ga.length !== 64 || gb.length !== 64) return 64;
    let n = 0;
    for (let i = 0; i < 64; i++) if (ga[i] !== gb[i]) n++;
    return n;
  };
  const recordOppMoveTransition = (state) => {
    if (!state || !state.fen) return;
    const curKey = positionKey(state.fen);
    if (!curKey || !Array.isArray(state.moves)) return;
    const orient = orientation(board?.className || state.className || '');
    if (orient !== 'w' && orient !== 'b') return;

    if (!oppObsState) {
      oppObsState = { fen: state.fen, key: curKey, moves: state.moves.slice(), orient, userTurn: Boolean(state.userTurn) };
      lastOppMoveRec = recoverMidgameOppMove(state, curKey, orient);
      return;
    }

    const sameOrient = oppObsState.orient === orient;
    const gap = state.moves.length - oppObsState.moves.length;
    const prefixMatch = sameOrient && gap >= 0 && oppObsState.moves.every((m, i) => m === state.moves[i]);

    if (oppObsState.key === curKey && oppObsState.orient === orient) {
      if (oppObsState.moves.length !== state.moves.length || oppObsState.moves.some((m, i) => m !== state.moves[i])) {
        if (prefixMatch && gap >= 1 && gap <= 2) {
          lastOppMoveRec = null;
          return;
        }
        oppObsState = { ...oppObsState, moves: state.moves.slice(), userTurn: Boolean(state.userTurn) };
        if (state.moves.length === 0) lastOppMoveRec = null;
        else if (!lastOppMoveRec) lastOppMoveRec = recoverMidgameOppMove(state, curKey, orient);
      }
      return;
    }

    const curPlacement = curKey.split(' ')[0];
    const prevPlacement = oppObsState.key.split(' ')[0];
    const placementSame = curPlacement === prevPlacement;

    if (prefixMatch && gap >= 1 && gap <= 2) {
      if (placementSame) {
        lastOppMoveRec = null;
        return;
      }
      const path = safe(() => findMovePath(oppObsState.fen, state.fen, gap));
      if (Array.isArray(path) && path.length === gap) {
        let fenCursor = oppObsState.fen;
        let nextRec = null;
        for (const uci of path) {
          const mover = parseFen(fenCursor)?.turn;
          const after = applyMove(fenCursor, uci);
          if (!after) { nextRec = null; break; }
          if (mover && mover !== orient) {
            nextRec = { fenBefore: fenCursor, uci, san: sanOf(fenCursor, uci) || uci, keyAfter: positionKey(after) || after };
          } else {
            nextRec = null;
          }
          fenCursor = after;
        }
        lastOppMoveRec = state.userTurn ? nextRec : null;
        oppObsState = { fen: state.fen, key: curKey, moves: state.moves.slice(), orient, userTurn: Boolean(state.userTurn) };
        return;
      }
    }

    if (prefixMatch && gap === 0) {
      const path = safe(() => findMovePath(oppObsState.fen, state.fen, 1));
      if (Array.isArray(path) && path.length === 1) {
        const mover = parseFen(oppObsState.fen)?.turn;
        const after = applyMove(oppObsState.fen, path[0]);
        if (after && mover && mover !== orient && state.userTurn) {
          lastOppMoveRec = {
            fenBefore: oppObsState.fen,
            uci: path[0],
            san: sanOf(oppObsState.fen, path[0]) || path[0],
            keyAfter: positionKey(after) || after,
          };
        } else {
          lastOppMoveRec = null;
        }
        oppObsState = { fen: state.fen, key: curKey, moves: state.moves.slice(), orient, userTurn: Boolean(state.userTurn) };
        return;
      }
      if (!placementSame && placementSquareDiff(prevPlacement, curPlacement) <= 8) {
        return;
      }
    }

    oppObsState = { fen: state.fen, key: curKey, moves: state.moves.slice(), orient, userTurn: Boolean(state.userTurn) };
    lastOppMoveRec = recoverMidgameOppMove(state, curKey, orient);
  };
  const syncOppIntent = (state = lastState) => {
    if (state && !disabled && active && board) {
      recordOppMoveTransition(state);
    }
    if (!isOppIntentModeAllowed() || !state || !state.fen || !state.userTurn || !Array.isArray(state.moves) || state.moves.length === 0) {
      if (lastOppIntentSig !== null || panel.getOppIntent?.()) clearOppIntentDisplay();
      return;
    }
    const curKey = positionKey(state.fen) || state.fen;
    if (!lastOppMoveRec || lastOppMoveRec.keyAfter !== curKey) {
      if (lastOppIntentSig !== null || panel.getOppIntent?.()) clearOppIntentDisplay();
      return;
    }
    const res = safe(() => explainOpponentMove(lastOppMoveRec.fenBefore, lastOppMoveRec.uci, { lang: currentLang }));
    if (!res?.text) {
      if (lastOppIntentSig !== null || panel.getOppIntent?.()) clearOppIntentDisplay();
      return;
    }
    const sig = `${lastOppMoveRec.fenBefore}|${lastOppMoveRec.uci}|${currentLang}`;
    if (sig === lastOppIntentSig && panel.getOppIntent?.()) return;
    lastOppIntentSig = sig;
    try {
      panel.setOppIntent({
        fenBefore: lastOppMoveRec.fenBefore,
        uci: lastOppMoveRec.uci,
        san: res.san,
        text: res.text,
      });
    } catch { /* ignore */ }
  };
  const isPointHintRevealed = (state = lastState) => (
    !disabled && active && coachingModeReady && coachingMode === 'point'
    && !pointHintLoading && pointHintKey !== null && Boolean(state?.userTurn) && curPosKey(state) === pointHintKey
  );
  const isFullHintRenderAllowed = (state = lastState) => isSuggestionAllowed() || isPointHintRevealed(state);
  const effectiveHintLevel = () => (coachingMode === 'point' ? 'full' : hintLevel);
  const effectiveHintReady = () => (coachingMode === 'point' ? true : hintLevelReady);
  const shouldShowPointHintBtn = (state = lastState, isActive = active) => (
    !disabled
    && isActive
    && coachingModeReady
    && coachingMode === 'point'
    && Boolean(state?.userTurn)
    && Boolean(curPosKey(state))
    && (pointHintLoading || curPosKey(state) !== pointHintKey)
  );
  const syncPointHintButton = (state = lastState, isActive = active) => {
    if (disabled) return;
    const visible = shouldShowPointHintBtn(state, isActive);
    try { panel.setPointHintButton({ visible, loading: visible && pointHintLoading }); } catch { /* ignore */ }
  };

  const syncBanner = (isActive) => {
    if (!isActive || disabled || !coachingModeReady || (coachingMode !== 'full' && coachingMode !== 'mastermind' && coachingMode !== 'point')) {
      bannerGen++;
      const b = findBanner(doc);
      if (b) { try { b.remove(); } catch { /* ignore */ } }
      bannerAttempted = false;
      return;
    }
    if (bannerAttempted || findBanner(doc)) return;
    bannerAttempted = true;
    const my = ++bannerGen;
    Promise.resolve(maybeShowBanner({ doc, storage, lang: currentLang })).then((b) => {
      if (!b) return;
      if (!isBlunderAllowed() || my !== bannerGen) {
        try { b.remove(); } catch { /* ignore */ }
      } else {
        try { updateBannerLang(doc, currentLang); } catch { /* ignore */ }
      }
    }).catch(() => {});
  };

  const send = (m) => { try { return Promise.resolve(api.runtime.sendMessage(m)); } catch (e) { return Promise.reject(e); } };
  let suggestions = null;
  let useAi = false;
  let modeTouched = false;
  let currentOpening = DEFAULT_OPENING;
  let openingTouched = false;
  let controlsFoldManual = false;
  let hintLevel = DEFAULT_HINT_LEVEL;
  let hintLevelReady = typeof storage?.get !== 'function';
  let hintLevelTouched = false;

  const aiCache = new Map();
  const getCachedAi = (k) => aiCache.get(k);
  const cachePendingAi = (k, promise) => {
    if (!aiCache.has(k)) {
      if (aiCache.size >= 32) aiCache.delete(aiCache.keys().next().value);
      aiCache.set(k, { status: 'pending', promise });
    }
  };
  const cacheDoneAi = (k, result) => {
    if (!aiCache.has(k) && aiCache.size >= 32) aiCache.delete(aiCache.keys().next().value);
    aiCache.set(k, { status: 'done', result });
  };

  const computeBarStatus = () => {
    if (!coachingModeReady) return t('panel.ready', {}, currentLang);
    if (coachingMode === 'disabled') return t('panel.disabled', {}, currentLang);
    if (coachingMode === 'post_game') {
      return active ? t('panel.postGameRecording', {}, currentLang) : t('panel.postGameReady', {}, currentLang);
    }
    if (coachingMode === 'point') return t('panel.pointCoaching', {}, currentLang);
    if (active && lastState && !lastState.userTurn) return t('panel.waiting', {}, currentLang);
    return (active && suggestions?.hasResult && hintLevelReady) ? '' : t('panel.ready', {}, currentLang);
  };
  const updateBar = (visible, status = '') => {
    barActive = !!visible;
    panel.setBarVisible(visible, status);
  };

  const setOpening = (id, { resetOverride = true } = {}) => {
    const o = normalizeOpening(id);
    const hadOverride = resetOverride && bookOverrideKey !== null;
    if (resetOverride) bookOverrideKey = null;
    if (o === currentOpening) {
      if (hadOverride && isSuggestionAllowed()) suggestions?.redraw();
      return o;
    }
    currentOpening = o;
    panel.setOpening(o);
    if (isSuggestionAllowed()) suggestions?.redraw();
    return o;
  };
  const setHintLevel = (lvl, { redraw = true } = {}) => {
    const next = normalizeHintLevel(lvl);
    const changed = next !== hintLevel;
    hintLevel = next;
    panel.setHintLevel(next);
    if (changed) refreshBlunderBanner();
    if (redraw && changed && isSuggestionAllowed() && (!lastState || lastState.userTurn)) {
      if (suggestions?.hasResult) suggestions.redraw();
      else if (isMastermind() && lastState?.userTurn) syncVision(lastState);
    } else if (redraw && changed && isMastermind() && lastState?.userTurn) {
      syncVision(lastState);
    }
    return next;
  };
  const cancelPostGame = ({ clearUi = false } = {}) => {
    postGameEpoch++;
    const wasRunning = postGameActive;
    postGameActive = false;
    if (clearUi) {
      lastFeedbackData = null;
      try { panel.setRecap(null); } catch { /* ignore */ }
    }
    if (wasRunning) {
      stopLoadedEngine(() => disabled || (!active && !postGameActive));
    }
  };

  function refreshPostGameOnLangChange() {
    if (disabled || !board || coachingMode === 'disabled') return;
    if (postGameActive && lastFeedbackData?.loading) {
      const { completed = 0, total = 0 } = lastFeedbackData;
      try {
        panel.setRecap({
          loading: true,
          title: t('recap.feedbackTitle', {}, currentLang),
          progressText: total > 0
            ? t('recap.analyzingProgress', { completed, total }, currentLang)
            : t('recap.analyzing', {}, currentLang),
        });
      } catch { /* ignore */ }
      return;
    }
    if (!panel.getRecap?.()) return;
    if (coachingMode !== 'post_game') {
      const nextRecap = buildRecap(recorder.snapshot(), { lang: currentLang });
      if (nextRecap) {
        try { panel.setRecap(nextRecap); } catch { /* ignore */ }
      }
      return;
    }
    if (lastFeedbackData?.history) {
      const recap = buildRecap(lastFeedbackData.history, { lang: currentLang });
      if (recap) {
        const aiHit = lastFeedbackData.llmByLang?.[currentLang];
        const takeaway = aiHit || buildEngineTakeaway(recap, { lang: currentLang });
        try {
          panel.setRecap({
            ...recap,
            title: t('recap.feedbackTitle', {}, currentLang),
            takeaway,
            ...(aiHit ? { takeawaySource: 'llm' } : {}),
          });
        } catch { /* ignore */ }
      }
    }
  }

  function setLang(nextLang, { redraw = true } = {}) {
    const l = normalizeLang(nextLang);
    const changed = l !== currentLang;
    currentLang = l;
    try { panel.setLang(l); } catch { /* ignore */ }
    try { evalBar.setLang(l); } catch { /* ignore */ }
    try { suggestions?.setLang(l, { redraw: false }); } catch { /* ignore */ }
    if (disabled || !changed) return l;
    try { updateBannerLang(doc, l); } catch { /* ignore */ }
    if (liveShown) {
      try { panel.setWarning(t('panel.liveWarning', {}, l)); } catch { /* ignore */ }
    }
    refreshBlunderBanner();
    syncOppIntent(lastState);
    if (redraw) {
      if (board && isSuggestionAllowed()) {
        lastThreatSig = null;
        syncThreats(lastState);
        if (!lastState || lastState.userTurn) suggestions?.redraw();
        else if (isMastermind() && visionResult) syncVision(lastState);
      } else if (board && isPointHintRevealed() && pointHintResult && pointHintResult.key === curPosKey(lastState)) {
        lastThreatSig = null;
        renderPointHint(pointHintResult.res, pointHintResult.fen, lastState);
      }
      if (board && barActive) {
        try { updateBar(true, computeBarStatus()); } catch { /* ignore */ }
      }
      refreshPostGameOnLangChange();
    }
    return l;
  }

  function beginModeSwitch(id) {
    const prevMode = suggestions.getMode();
    const targetMode = normalizeMode(id);
    modeReevalGen++;
    if (!board || !active || !coachingModeReady) return { prevMode, targetMode, wasBook: false };
    const curKey = curPosKey(lastState) || displayedSuggestion?.key || null;
    const wasBook = Boolean(curKey && displayedSuggestion?.isBook && displayedSuggestion.key === curKey);
    if (wasBook) bookOverrideKey = curKey;
    return { prevMode, targetMode, wasBook };
  }

  let panelPosTouched = false;
  const recorder = createGameRecorder();
  const panel = createPanel({
    doc,
    getBoard: () => board,
    setTimer,
    clearTimer,
    onPositionChange: (pos) => {
      if (disabled) return;
      panelPosTouched = true;
      if (pos) savePanelPos(pos, storage);
      else clearPanelPos(storage);
    },
    coachingModes: coachingModeList(currentLang),
    getCoachingModes: (l) => coachingModeList(l),
    getCoachingMode: () => coachingMode,
    onCoachingModeChange: (mode) => {
      if (disabled) return;
      coachingModeTouched = true;
      coachingModeReady = true;
      const next = normalizeCoachingMode(mode);
      applyCoachingSetting(next);
      saveCoachingMode(next, storage);
    },
    modes: modeList(currentLang),
    getModes: (l) => modeList(l),
    getMode: () => suggestions?.getMode(),
    onModeChange: (id) => { if (disabled) return; modeTouched = true; const switchCtx = beginModeSwitch(id); let startedUpgrade = false; modeReevalInFlight = true; try { suggestions.setMode(id); saveMode(id, storage); startedUpgrade = reevalForModeSwitch(id, switchCtx); } finally { modeReevalInFlight = false; } if (!startedUpgrade && isMastermind() && lastState?.userTurn) syncVision(lastState); },
    openings: openingList(currentLang),
    getOpenings: (l) => openingList(l),
    getOpening: () => currentOpening,
    onOpeningChange: (id) => { if (disabled) return; openingTouched = true; setOpening(id); saveOpening(id, storage); },
    hintLevels: hintLevelList(currentLang),
    getHintLevels: (l) => hintLevelList(l),
    getHintLevel: () => hintLevel,
    onHintLevelChange: (id) => {
      if (disabled) return;
      hintLevelTouched = true;
      const wasReady = hintLevelReady;
      const prev = hintLevel;
      hintLevelReady = true;
      const next = setHintLevel(id, { redraw: true });
      if (!wasReady && next === prev) {
        refreshBlunderBanner();
        if (isSuggestionAllowed() && (!lastState || lastState.userTurn)) suggestions?.redraw();
      }
      if (next === 'piece') aiPrewarmEpoch++;
      else prewarmCachedBgAi(lastState);
      saveHintLevel(id, storage);
    },
    onControlsFoldChange: (folded) => {
      if (disabled) return;
      controlsFoldManual = true;
      panel.setControlsFolded(folded);
    },
    onPointHintRequest: () => { requestPointHint(); },
    onVisionBranchHover: (branchNum) => {
      if (disabled || !board || !isMastermind() || !visionActive || !visionBranches.length) return;
      const next = Number.isFinite(branchNum) && branchNum >= 1 ? Math.floor(branchNum) : null;
      if (next === visionHighlight) return;
      visionHighlight = next;
      const flipped = orientation(lastState?.className || board.className || '') === 'b';
      const sigKey = visionPosKey || visionResult?.key || '';
      const phase = visionPhase === 'plan' ? 'plan' : 'vision';
      lastVisionRenderSig = `${phase}|${sigKey}|${flipped ? 'b' : 'w'}|${currentLang}|${visionHighlight ?? ''}`;
      try { drawVisionBranches(board, visionBranches, doc, { flipped, highlightBranch: visionHighlight, phase }); } catch { /* ignore */ }
    },
    lang: currentLang,
    getLang: () => currentLang,
    onLangChange: (l) => {
      if (disabled) return;
      langTouched = true;
      setLang(l, { redraw: true });
      saveLang(l, storage);
    },
    onRecapDismiss: () => { lastFeedbackData = null; recorder.reset(); cancelPostGame({ clearUi: false }); },
    openOptions: () => send({ type: 'chessmate:openOptions' }).catch(() => {}),
  });
  const flow = createPanelFlow({
    panel,
    getLang: () => currentLang,
    instantExplain: explainMove,
    shouldUseAi: () => useAi && coachingModeReady && (coachingMode === 'full' || coachingMode === 'mastermind' || isPointHintRevealed()),
    explain: (input) => requestRationale(input, { sendMessage: send, fallback: fallbackText }),
  });

  // Fair-play safeguard: live game against a person => prominent, non-dismissable warning when enabled in Options (default off; warning only, never disables).
  let liveWarningOn = DEFAULT_LIVE_WARNING;
  let liveWarningReady = typeof storage?.get !== 'function';
  let liveWarningTouched = false;
  let liveShown = null;
  const syncLive = (isActive = active) => {
    let live = false;
    if (isActive && !disabled && coachingModeReady && (coachingMode === 'full' || coachingMode === 'mastermind' || coachingMode === 'point') && liveWarningReady && liveWarningOn) {
      try { live = isLiveGameVsPerson(loc); } catch { /* unknown location: no warning */ }
    }
    if (live === liveShown) return;
    liveShown = live;
    panel.setWarning(live ? t('panel.liveWarning', {}, currentLang) : null);
  };

  // One cached MultiPV analysis per position; switching mode, opening, or hint level re-renders from it without re-analysing.
  let blunder = null; // live blunder verdict (user's or opponent's), see blunder.js
  let pointOk = null; // latest okay-move feedback in 'point' mode: { mover, san, ply }
  let lastPointPly = 0;
  let altAppraisal = null; // latest alternative-move appraisal in 'full' / 'mastermind' mode
  let lastFullFeedbackPly = 0;
  const recommendedByKey = new Map();
  const rememberRecommended = (rec) => {
    if (!rec?.key) return;
    recommendedByKey.delete(rec.key);
    recommendedByKey.set(rec.key, rec);
    while (recommendedByKey.size > 16) {
      const oldest = recommendedByKey.keys().next().value;
      recommendedByKey.delete(oldest);
    }
  };
  const clearRecommended = (keepKey = null) => {
    if (!keepKey) {
      recommendedByKey.clear();
      return;
    }
    const kept = recommendedByKey.get(keepKey);
    recommendedByKey.clear();
    if (kept) recommendedByKey.set(keepKey, kept);
  };
  let blunderOn = true;
  let blunderReady = typeof storage?.get !== 'function';
  let blunderTouched = false;
  const isPointCoaching = () => !disabled && active && coachingModeReady && coachingMode === 'point';
  const isLiveGameActive = () => Boolean(board && safe(() => evaluateGameState(doc, loc, { board, win, now }).active));
  const isBgPrecomputeAllowed = () => !disabled && active && coachingModeReady && coachingMode !== 'disabled' && isLiveGameActive();
  const canRunEngine = () => !disabled && coachingModeReady && (
    (active && coachingMode !== 'disabled' && isLiveGameActive())
    || (postGameActive && coachingMode === 'post_game')
  );
  engineGuard = canRunEngine;

  let bgUserGen = 0;
  let bgUserKey = null;
  let bgUserOrient = null;
  let bgUserPath = null;
  let bgOppGen = 0;
  let bgOppKey = null;
  let bgOppOrient = null;
  let bgOppPath = null;
  let bgOppInFlightKey = null;
  let ponderGen = 0;
  let ponderKey = null;
  let ponderOrient = null;
  let ponderPath = null;
  let aiPrewarmEpoch = 0;

  const stateOrient = (state = lastState) => (state ? orientation(state.className || board?.className || '') : null);
  const hasOppScopeChanged = (state) => {
    const key = curPosKey(state);
    const orient = stateOrient(state);
    const path = safePathname(loc);
    if (!key) return true;
    if (bgOppKey && (bgOppKey !== key || (bgOppOrient && bgOppOrient !== orient) || (bgOppPath && bgOppPath !== path))) return true;
    if (ponderKey && (ponderKey !== key || (ponderOrient && ponderOrient !== orient) || (ponderPath && ponderPath !== path))) return true;
    if (visionInFlightPhase === 'vision' && visionInFlightKey && visionInFlightKey !== key) return true;
    return false;
  };
  const hasUserScopeChanged = (state) => {
    const key = curPosKey(state);
    const orient = stateOrient(state);
    const path = safePathname(loc);
    if (!key) return true;
    if (bgUserKey && (bgUserKey !== key || (bgUserOrient && bgUserOrient !== orient) || (bgUserPath && bgUserPath !== path))) return true;
    return false;
  };

  function cancelPonder() {
    ponderGen++;
    ponderKey = null;
    ponderOrient = null;
    ponderPath = null;
    try { scheduler.cancelTag?.('ponder'); } catch { /* ignore */ }
  }

  function cancelBgPrecompute({ dropUser = true, dropOpp = true, dropPonder = dropOpp, clearAi = false } = {}) {
    if (clearAi) {
      aiPrewarmEpoch++;
      try { aiCache.clear(); } catch { /* ignore */ }
    }
    if (dropUser) {
      bgUserGen++;
      bgUserKey = null;
      bgUserOrient = null;
      bgUserPath = null;
      try { scheduler.cancelTag?.('bg-user'); } catch { /* ignore */ }
    }
    if (dropOpp) {
      bgOppGen++;
      bgOppKey = null;
      bgOppOrient = null;
      bgOppPath = null;
      bgOppInFlightKey = null;
      try { scheduler.cancelTag?.('bg-opp'); } catch { /* ignore */ }
    }
    if (dropPonder) {
      cancelPonder();
    }
  }

  function computeExplainContext(res, fen) {
    if (!res?.best || !fen) return null;
    const curKey = positionKey(fen) || fen;
    const take = shouldOverrideOppBlunder(curKey)
      ? applyMode('orthodox', res, fen, { lang: currentLang }) : null;
    const book = (!hasHardOppBlunder(curKey) && bookOverrideKey !== curKey)
      ? lookupOpeningMove(currentOpening, fen, res?.lines, { lang: currentLang }) : null;
    const isBook = !!(book && !book.outOfBook);
    if (isBook) return { isBook: true };
    const sel = take || applyMode(suggestions.getMode(), res, fen, { lang: currentLang });
    if (!sel?.move) return null;
    const selMatchesLine = Boolean(sel.line && moveUciStr(sel.line.best) === moveUciStr(sel.move));
    const mateVal = Number.isFinite(sel.mate) ? sel.mate : (selMatchesLine && Number.isFinite(sel.line.mate) ? sel.line.mate : null);
    const matePv = Array.isArray(sel.pv) && sel.pv.length ? sel.pv : (selMatchesLine && Array.isArray(sel.line.pv) ? sel.line.pv : []);
    const suppressMate = !take && Boolean(sel.suppressMate) && !(mateVal != null && mateVal <= 0);
    const explainRes = suppressMate
      ? { ...res, eval: undefined, evalCp: sel.evalCp, mate: null, pv: matePv, suppressMate: true }
      : { ...res, evalCp: sel.evalCp, mate: mateVal, pv: matePv };
    const moveKey = `${curKey}|${moveUciStr(sel.move)}|${sel.effectiveMode || 'orthodox'}|${suppressMate ? 'nomate' : 'mate'}|${currentLang}`;
    return { isBook: false, sel, explainRes, moveKey, lang: currentLang };
  }

  function prewarmAiForResult(res, fen) {
    if (!useAi || !hintLevelReady || hintLevel === 'piece' || !isBgPrecomputeAllowed() || !res?.best || !fen) return;
    const ctx = computeExplainContext(res, fen);
    if (!ctx || ctx.isBook || !ctx.moveKey) return;
    if (aiCache.has(ctx.moveKey)) return;
    const epoch = aiPrewarmEpoch;
    const input = { ...ctx.explainRes, best: ctx.sel.move, fen, mode: ctx.sel.effectiveMode, idea: ctx.sel.idea, lang: ctx.lang };
    let instantText = '';
    try { instantText = explainMove(input); } catch { instantText = ''; }
    const p = requestRationale(input, { sendMessage: send, fallback: fallbackText });
    cachePendingAi(ctx.moveKey, p);
    p.then((r) => {
      if (epoch !== aiPrewarmEpoch || hintLevel === 'piece' || !isBgPrecomputeAllowed()) {
        if (aiCache.get(ctx.moveKey)?.promise === p) aiCache.delete(ctx.moveKey);
        return;
      }
      if (r && r.source === 'llm' && r.text) cacheDoneAi(ctx.moveKey, { text: r.text, source: 'llm' });
      else if (r && r.source === 'engine' && !r.reason) cacheDoneAi(ctx.moveKey, { text: instantText, source: 'engine' });
      else if (r) cacheDoneAi(ctx.moveKey, { text: instantText, source: 'fallback', reason: r.reason });
    }).catch(() => {
      if (aiCache.get(ctx.moveKey)?.promise === p) aiCache.delete(ctx.moveKey);
    });
  }

  function extractPonderTargets(oppFen, oppRes) {
    const lines = Array.isArray(oppRes?.lines) && oppRes.lines.length
      ? oppRes.lines.slice(0, 3)
      : (oppRes?.best ? [{ best: oppRes.best }] : []);
    const targets = [];
    const seenKeys = new Set();
    for (const line of lines) {
      const moveObj = line?.best || line;
      const uci = moveUciStr(moveObj) || (typeof line?.pv?.[0] === 'string' ? line.pv[0] : '');
      if (!uci) continue;
      const nextFen = applyMove(oppFen, uci);
      if (!nextFen) continue;
      const nextKey = positionKey(nextFen) || nextFen;
      if (seenKeys.has(nextKey)) continue;
      seenKeys.add(nextKey);
      let moves = [];
      try { moves = legalMoves(nextFen); } catch { moves = []; }
      if (!moves || moves.length === 0) continue;
      targets.push({ fen: nextFen, key: nextKey });
      if (targets.length >= 3) break;
    }
    return targets;
  }

  function prewarmCachedBgAi(state = lastState) {
    if (!useAi || !hintLevelReady || hintLevel === 'piece' || !isBgPrecomputeAllowed() || !state?.fen) return;
    if (state.userTurn) {
      if (!isSuggestionAllowed()) {
        const hit = scheduler.lookup(state.fen, MAX_MULTIPV)?.res;
        if (hit?.best) prewarmAiForResult(hit, state.fen);
      }
      return;
    }
    const oppHit = (visionResult?.key === curPosKey(state) ? visionResult.res : null)
      || scheduler.lookup(state.fen, 3)?.res;
    if (!oppHit) return;
    for (const target of extractPonderTargets(state.fen, oppHit)) {
      const hit = scheduler.lookup(target.fen, MAX_MULTIPV)?.res;
      if (hit?.best) prewarmAiForResult(hit, target.fen);
    }
  }

  function precomputeUserTurn(state = lastState) {
    if (!isBgPrecomputeAllowed() || !board || !state || !state.userTurn || !state.fen) return;
    const fen = state.fen;
    const key = positionKey(fen) || fen;
    const orient = stateOrient(state);
    const path = safePathname(loc);
    if (!key) return;
    const cached = scheduler.lookup(fen, MAX_MULTIPV);
    if (cached?.res && cached.res.best) {
      bgUserGen++;
      bgUserKey = key;
      bgUserOrient = orient;
      bgUserPath = path;
      if (scoreOf(cached.res) && coachingMode !== 'post_game') {
        lastEvalSnapshot = { fen, key, res: cached.res };
        syncEvalBar(state);
      }
      if (useAi) prewarmAiForResult(cached.res, fen);
      return;
    }
    if (bgUserKey === key && bgUserOrient === orient && bgUserPath === path) return;
    const myUserGen = ++bgUserGen;
    bgUserKey = key;
    bgUserOrient = orient;
    bgUserPath = path;
    scheduler.get(fen, { movetime: 800, multipv: MAX_MULTIPV, priority: 'low', tag: 'bg-user', dropOnPreempt: true })
      .then((res) => {
        if (myUserGen !== bgUserGen) return;
        const freshState = board ? safe(() => readState(board, doc)) : null;
        const freshActive = isLiveGameActive();
        if (!isBgPrecomputeAllowed() || !freshActive || !freshState?.userTurn || curPosKey(freshState) !== key || stateOrient(freshState) !== orient || safePathname(loc) !== path) {
          bgUserKey = null;
          bgUserOrient = null;
          bgUserPath = null;
          return;
        }
        if (!res || !res.best) {
          bgUserKey = null;
          bgUserOrient = null;
          bgUserPath = null;
          return;
        }
        if (scoreOf(res) && coachingMode !== 'post_game') {
          lastEvalSnapshot = { fen, key, res };
          syncEvalBar(freshState);
        }
        if (useAi) prewarmAiForResult(res, fen);
      })
      .catch(() => {
        if (myUserGen !== bgUserGen) return;
        bgUserKey = null;
        bgUserOrient = null;
        bgUserPath = null;
      });
  }

  async function runSpeculativePonder(oppFen, oppRes, myOppKey) {
    if (!isBgPrecomputeAllowed() || !board || !oppFen || !oppRes || !myOppKey) return;
    const curState = safe(() => readState(board, doc)) || lastState;
    const myOppOrient = stateOrient(curState);
    const myOppPath = safePathname(loc);
    if (!curState || curState.userTurn || curPosKey(curState) !== myOppKey) return;
    if (ponderKey === myOppKey && ponderOrient === myOppOrient && ponderPath === myOppPath) return;
    cancelPonder();
    const myPonderGen = ++ponderGen;
    ponderKey = myOppKey;
    ponderOrient = myOppOrient;
    ponderPath = myOppPath;
    const targets = extractPonderTargets(oppFen, oppRes);
    for (const target of targets) {
      const stillValid = () => {
        if (myPonderGen !== ponderGen || !isBgPrecomputeAllowed() || !board) return false;
        if (safePathname(loc) !== myOppPath) return false;
        const cur = safe(() => readState(board, doc)) || lastState;
        return Boolean(cur && !cur.userTurn && curPosKey(cur) === myOppKey && stateOrient(cur) === myOppOrient);
      };
      if (!stillValid()) {
        if (myPonderGen === ponderGen) {
          ponderKey = null;
          ponderOrient = null;
          ponderPath = null;
        }
        return;
      }
      const cached = scheduler.lookup(target.fen, MAX_MULTIPV);
      if (cached?.res && cached.res.best) {
        if (useAi) prewarmAiForResult(cached.res, target.fen);
        continue;
      }
      try {
        const res = await scheduler.get(target.fen, {
          movetime: 800,
          multipv: MAX_MULTIPV,
          priority: 'low',
          tag: 'ponder',
          dropOnPreempt: true,
        });
        if (!stillValid()) {
          if (myPonderGen === ponderGen) {
            ponderKey = null;
            ponderOrient = null;
            ponderPath = null;
          }
          return;
        }
        if (useAi && res?.best) prewarmAiForResult(res, target.fen);
      } catch (e) {
        if (myPonderGen === ponderGen) {
          ponderKey = null;
          ponderOrient = null;
          ponderPath = null;
        }
        if (!stillValid()) return;
        if (e && (e.name === 'AbortError' || e.name === 'DroppedError')) return;
      }
    }
  }

  function scheduleOppPredictionAndPonder(state = lastState) {
    if (!isBgPrecomputeAllowed() || !board || !state || state.userTurn || !state.fen) return;
    const fen = state.fen;
    const oppKey = curPosKey(state);
    const orient = stateOrient(state);
    const path = safePathname(loc);
    if (!oppKey) return;
    const cached = scheduler.lookup(fen, 3);
    if (cached?.res && (cached.res.best || cached.res.lines?.length)) {
      bgOppGen++;
      bgOppKey = oppKey;
      bgOppOrient = orient;
      bgOppPath = path;
      bgOppInFlightKey = null;
      if (scoreOf(cached.res) && coachingMode !== 'post_game') {
        lastEvalSnapshot = { fen, key: oppKey, res: cached.res };
        syncEvalBar(state);
      }
      runSpeculativePonder(fen, cached.res, oppKey);
      return;
    }
    if (bgOppKey === oppKey && bgOppOrient === orient && bgOppPath === path) return;
    const myOppGen = ++bgOppGen;
    bgOppKey = oppKey;
    bgOppOrient = orient;
    bgOppPath = path;
    bgOppInFlightKey = oppKey;
    scheduler.get(fen, { movetime: 700, multipv: 3, priority: 'low', tag: 'bg-opp', dropOnPreempt: true })
      .then((res) => {
        if (myOppGen !== bgOppGen) return;
        if (bgOppInFlightKey === oppKey) bgOppInFlightKey = null;
        const freshState = board ? safe(() => readState(board, doc)) : null;
        const freshActive = isLiveGameActive();
        if (!isBgPrecomputeAllowed() || !freshActive || !freshState || freshState.userTurn || curPosKey(freshState) !== oppKey || stateOrient(freshState) !== orient || safePathname(loc) !== path) {
          bgOppKey = null;
          bgOppOrient = null;
          bgOppPath = null;
          return;
        }
        if (!res || (!res.best && !res.lines?.length)) {
          bgOppKey = null;
          bgOppOrient = null;
          bgOppPath = null;
          return;
        }
        if (scoreOf(res) && coachingMode !== 'post_game') {
          lastEvalSnapshot = { fen, key: oppKey, res };
          syncEvalBar(freshState);
        }
        runSpeculativePonder(fen, res, oppKey);
      })
      .catch(() => {
        if (myOppGen !== bgOppGen) return;
        if (bgOppInFlightKey === oppKey) bgOppInFlightKey = null;
        bgOppKey = null;
        bgOppOrient = null;
        bgOppPath = null;
      });
  }

  const isSoftVerdict = (v) => (v?.severity || v?.level || v?.classification?.level) === 'soft_blunder';
  const hasHardOppBlunder = (curKey) => Boolean(
    blunder && blunder.kind === 'opp' && !isSoftVerdict(blunder) && curKey
    && (positionKey(blunder.fen) || blunder.fen) === curKey,
  );
  const shouldOverrideOppBlunder = (curKey, mode = suggestions?.getMode?.()) => (
    mode !== 'dominate' && hasHardOppBlunder(curKey)
  );
  const formatBlunderBanner = (v) => {
    if (!v) return null;
    const soft = isSoftVerdict(v);
    const variant = soft ? `${v.kind}_soft` : v.kind;
    const revealMove = ((coachingMode === 'full' || coachingMode === 'mastermind') && hintLevelReady && hintLevel === 'full') || isPointHintRevealed();
    if (v.kind === 'opp') {
      return { kind: v.kind, variant, severity: soft ? 'soft_blunder' : 'blunder', text: bannerText(v, { revealMove, lang: currentLang }) };
    }
    return {
      kind: v.kind,
      variant,
      severity: soft ? 'soft_blunder' : 'blunder',
      text: v.classification ? bannerText(v, { revealMove, lang: currentLang }) : v.text,
    };
  };
  const formatPointOkBanner = (ok) => {
    if (!ok) return null;
    return {
      kind: ok.mover === 'opp' ? 'opp' : 'user',
      variant: 'ok',
      severity: 'ok',
      text: bannerText({ variant: 'ok', kind: ok.mover, san: ok.san }, { lang: currentLang }),
    };
  };
  const formatAltAppraisalBanner = (a) => {
    if (!a) return null;
    return {
      kind: 'user',
      variant: a.variant,
      severity: a.severity,
      text: bannerText(a, { lang: currentLang }),
    };
  };
  const refreshBlunderBanner = () => {
    if (disabled) return;
    if (blunder && blunderReady && blunderOn && isBlunderAllowed()) {
      panel.setBanner(formatBlunderBanner(blunder));
      return;
    }
    if (coachingMode === 'point' && pointOk && blunderReady && blunderOn && isBlunderAllowed()) {
      panel.setBanner(formatPointOkBanner(pointOk));
      return;
    }
    if ((coachingMode === 'full' || coachingMode === 'mastermind') && altAppraisal && blunderReady && blunderOn && isSuggestionAllowed()) {
      panel.setBanner(formatAltAppraisalBanner(altAppraisal));
      return;
    }
    panel.setBanner(null);
  };
  const warmPointBaseline = (fen) => {
    if (!fen || !isPointCoaching() || !blunderReady || !blunderOn) return;
    if (scheduler.peek(fen)) {
      syncEvalBar(lastState);
      return;
    }
    if (lastState && curPosKey(lastState) === (positionKey(fen) || fen)) {
      if (lastState.userTurn) precomputeUserTurn(lastState);
      else scheduleOppPredictionAndPonder(lastState);
      return;
    }
    scheduler.get(fen, { movetime: 700, multipv: 1, priority: 'low' }).then((res) => {
      if (res && scoreOf(res) && isPointCoaching() && lastState?.fen && curPosKey(lastState) === (positionKey(fen) || fen)) {
        lastEvalSnapshot = { fen, key: curPosKey(lastState), res };
        syncEvalBar(lastState);
      }
    }).catch(() => {});
  };
  let threatAlertsOn = DEFAULT_THREAT_ALERTS;
  let threatAlertsReady = !storage;
  let threatTouched = false;
  let lastThreatSig = null;
  let threatsActive = false;

  let threatPlannerOn = DEFAULT_THREAT_PLANNER;
  let threatPlannerReady = !storage;
  let plannerTouched = false;
  let displayedSuggestion = null;
  let lastPlannedSig = null;
  let plannedActive = false;
  let lastMateSig = null;
  let mateActive = false;
  let lastTacticSig = null;
  let tacticActive = false;
  let lastPieceHintSig = null;
  let pieceHintActive = false;

  let visionGen = 0;
  let visionActive = false;
  let visionPosKey = null;
  let visionSourceKey = null;
  let visionPhase = 'vision';
  let visionInFlightKey = null;
  let visionInFlightPhase = null;
  let visionResult = null;
  let visionBranches = [];
  let visionHighlight = null;
  let lastVisionRenderSig = null;
  let lastState = null;

  const clearVisionUi = () => {
    visionGen++;
    visionPosKey = null;
    visionSourceKey = null;
    visionPhase = 'vision';
    visionInFlightKey = null;
    visionInFlightPhase = null;
    visionResult = null;
    visionBranches = [];
    visionHighlight = null;
    lastVisionRenderSig = null;
    if (!visionActive) return;
    visionActive = false;
    try { panel.setVisionBranches([]); } catch { /* ignore */ }
    if (board) { try { clearVisionBranches(board); } catch { /* ignore */ } }
  };

  const renderVision = (res, fen, state = lastState, phase = 'vision', sourceKey = null) => {
    const normPhase = phase === 'plan' ? 'plan' : 'vision';
    if (!isMastermind() || !board || (normPhase === 'vision' && state && state.userTurn)) {
      clearVisionUi();
      return;
    }
    const flipped = orientation(state?.className || board.className || '') === 'b';
    const key = positionKey(fen) || fen;
    const branches = buildVisionBranches(fen, res, { maxBranches: 3, maxPlies: VISION_MAX_PLIES, lang: currentLang, phase: normPhase });
    if (!branches.length) {
      clearVisionUi();
      return;
    }
    visionPhase = normPhase;
    visionSourceKey = sourceKey || key;
    visionBranches = branches;
    visionActive = true;
    lastVisionRenderSig = `${normPhase}|${key}|${flipped ? 'b' : 'w'}|${currentLang}|${visionHighlight ?? ''}`;
    try { panel.setVisionBranches(branches, { phase: normPhase }); } catch { /* ignore */ }
    try { drawVisionBranches(board, branches, doc, { flipped, highlightBranch: visionHighlight, phase: normPhase }); } catch { /* ignore */ }
  };

  const syncVision = (state = lastState, { allowLowSearch = true } = {}) => {
    if (!isMastermind() || !board || !state || !state.fen) {
      clearVisionUi();
      return;
    }
    const flipped = orientation(state.className || board.className || '') === 'b';

    if (!state.userTurn) {
      const key = positionKey(state.fen) || state.fen;
      if (visionResult && visionResult.key === key && visionResult.phase === 'vision') {
        visionGen++;
        visionPosKey = key;
        visionSourceKey = key;
        visionPhase = 'vision';
        visionInFlightKey = null;
        visionInFlightPhase = null;
        const sig = `vision|${key}|${flipped ? 'b' : 'w'}|${currentLang}|${visionHighlight ?? ''}`;
        if (!visionActive || sig !== lastVisionRenderSig) {
          renderVision(visionResult.res, visionResult.fen, state, 'vision', key);
        }
        runSpeculativePonder(visionResult.fen, visionResult.res, key);
        return;
      }
      const cached = scheduler.lookup(state.fen, 3);
      if (cached?.res && (cached.res.best || cached.res.lines?.length)) {
        visionGen++;
        visionPosKey = key;
        visionSourceKey = key;
        visionPhase = 'vision';
        visionInFlightKey = null;
        visionInFlightPhase = null;
        visionResult = { fen: state.fen, key, sourceKey: key, phase: 'vision', res: cached.res };
        visionHighlight = null;
        if (scoreOf(cached.res)) {
          lastEvalSnapshot = { fen: state.fen, key, res: cached.res };
          syncEvalBar(state);
        }
        renderVision(cached.res, state.fen, state, 'vision', key);
        runSpeculativePonder(state.fen, cached.res, key);
        return;
      }
      if (visionInFlightKey === key && visionInFlightPhase === 'vision') return;
      if (visionPosKey && (visionPosKey !== key || visionPhase !== 'vision' || (visionInFlightKey && visionInFlightKey !== key))) {
        clearVisionUi();
      }
      visionPosKey = key;
      visionSourceKey = key;
      visionPhase = 'vision';
      visionInFlightKey = key;
      visionInFlightPhase = 'vision';
      const myGen = ++visionGen;
      const fen = state.fen;
      scheduler.get(fen, { movetime: 350, multipv: 3, priority: 'high' })
        .then((res) => {
          if (myGen !== visionGen) return;
          const freshState = board ? safe(() => readState(board, doc)) : null;
          const freshActive = !!(board && safe(() => evaluateGameState(doc, loc, { board, win, now }).active));
          if (
            disabled
            || !active
            || !freshActive
            || !coachingModeReady
            || coachingMode !== 'mastermind'
            || !board
            || !freshState
            || freshState.userTurn
            || curPosKey(freshState) !== key
          ) {
            if (myGen === visionGen) clearVisionUi();
            return;
          }
          visionInFlightKey = null;
          visionInFlightPhase = null;
          if (!res || (!res.best && !res.lines?.length)) {
            clearVisionUi();
            return;
          }
          lastState = freshState;
          visionResult = { fen, key, sourceKey: key, phase: 'vision', res };
          visionHighlight = null;
          if (scoreOf(res)) {
            lastEvalSnapshot = { fen, key, res };
            syncEvalBar(freshState);
          }
          renderVision(res, fen, freshState, 'vision', key);
          try { updateBar(true, computeBarStatus()); panel.reposition(); } catch { /* ignore */ }
          runSpeculativePonder(fen, res, key);
        })
        .catch((e) => {
          if (myGen !== visionGen) return;
          visionInFlightKey = null;
          visionInFlightPhase = null;
          if (e && e.name !== 'AbortError' && e.name !== 'DroppedError') console.debug('[ChessMate] vision', e);
        });
      return;
    }

    const curKey = curPosKey(state);
    const lvl = effectiveHintLevel();
    const ready = effectiveHintReady();
    if (
      !ready
      || lvl !== 'full'
      || mateActive
      || tacticActive
      || !displayedSuggestion
      || displayedSuggestion.key !== curKey
      || !displayedSuggestion.move
    ) {
      clearVisionUi();
      return;
    }

    const bestUci = moveUciStr(displayedSuggestion.move);
    const fenAfterBest = bestUci ? safe(() => applyMove(state.fen, bestUci)) : null;
    let postMoves = [];
    if (fenAfterBest) {
      try { postMoves = legalMoves(fenAfterBest); } catch { postMoves = []; }
    }
    if (!fenAfterBest || !postMoves.length) {
      clearVisionUi();
      return;
    }

    const planKey = positionKey(fenAfterBest) || fenAfterBest;
    if (visionResult && visionResult.key === planKey && visionResult.phase === 'plan') {
      visionGen++;
      visionPosKey = planKey;
      visionSourceKey = curKey;
      visionPhase = 'plan';
      visionInFlightKey = null;
      visionInFlightPhase = null;
      const sig = `plan|${planKey}|${flipped ? 'b' : 'w'}|${currentLang}|${visionHighlight ?? ''}`;
      if (!visionActive || sig !== lastVisionRenderSig) {
        renderVision(visionResult.res, visionResult.fen, state, 'plan', curKey);
      }
      return;
    }

    const cached = scheduler.lookup(fenAfterBest, 3);
    if (cached?.res && (cached.res.best || cached.res.lines?.length)) {
      visionGen++;
      visionPosKey = planKey;
      visionSourceKey = curKey;
      visionPhase = 'plan';
      visionInFlightKey = null;
      visionInFlightPhase = null;
      visionResult = { fen: fenAfterBest, key: planKey, sourceKey: curKey, phase: 'plan', res: cached.res };
      visionHighlight = null;
      renderVision(cached.res, fenAfterBest, state, 'plan', curKey);
      return;
    }

    if (!allowLowSearch) {
      if (visionPosKey && (visionPosKey !== planKey || visionSourceKey !== curKey || visionPhase !== 'plan')) {
        clearVisionUi();
      }
      return;
    }

    if (visionInFlightKey === planKey && visionInFlightPhase === 'plan') return;
    if (visionPosKey && (visionPosKey !== planKey || visionSourceKey !== curKey || visionPhase !== 'plan')) {
      clearVisionUi();
    }
    visionPosKey = planKey;
    visionSourceKey = curKey;
    visionPhase = 'plan';
    visionInFlightKey = planKey;
    visionInFlightPhase = 'plan';
    const myGen = ++visionGen;
    scheduler.get(fenAfterBest, { movetime: 350, multipv: 3, priority: 'low' })
      .then((res) => {
        if (myGen !== visionGen) return;
        const freshState = board ? safe(() => readState(board, doc)) : null;
        const freshActive = !!(board && safe(() => evaluateGameState(doc, loc, { board, win, now }).active));
        if (
          disabled
          || !active
          || !freshActive
          || !coachingModeReady
          || coachingMode !== 'mastermind'
          || !effectiveHintReady()
          || effectiveHintLevel() !== 'full'
          || mateActive
          || tacticActive
          || !board
          || !freshState
          || !freshState.userTurn
          || curPosKey(freshState) !== curKey
          || !displayedSuggestion
          || displayedSuggestion.key !== curKey
          || moveUciStr(displayedSuggestion.move) !== bestUci
        ) {
          if (myGen === visionGen) clearVisionUi();
          return;
        }
        visionInFlightKey = null;
        visionInFlightPhase = null;
        if (!res || (!res.best && !res.lines?.length)) {
          clearVisionUi();
          return;
        }
        lastState = freshState;
        visionResult = { fen: fenAfterBest, key: planKey, sourceKey: curKey, phase: 'plan', res };
        visionHighlight = null;
        renderVision(res, fenAfterBest, freshState, 'plan', curKey);
        try { updateBar(true, computeBarStatus()); panel.reposition(); } catch { /* ignore */ }
      })
      .catch((e) => {
        if (myGen !== visionGen) return;
        visionInFlightKey = null;
        visionInFlightPhase = null;
        if (e && e.name !== 'AbortError' && e.name !== 'DroppedError') console.debug('[ChessMate] vision plan', e);
      });
  };

  const clearPieceHintUi = () => {
    lastPieceHintSig = null;
    if (!pieceHintActive) return;
    pieceHintActive = false;
    if (board) { try { clearPieceHint(board); } catch { /* ignore */ } }
  };

  const clearMateUi = () => {
    lastMateSig = null;
    if (!mateActive) return;
    mateActive = false;
    try { panel.setMateSequence(null); } catch { /* ignore */ }
    if (board) { try { clearMateSequence(board); } catch { /* ignore */ } }
  };

  const clearTacticUi = () => {
    lastTacticSig = null;
    if (!tacticActive) return;
    tacticActive = false;
    try { panel.setTacticSequence(null); } catch { /* ignore */ }
    if (board) { try { clearTacticSequence(board); } catch { /* ignore */ } }
  };

  const clearPlannedUi = () => {
    lastPlannedSig = null;
    if (!plannedActive) return;
    plannedActive = false;
    try { panel.setPlannedThreats([]); } catch { /* ignore */ }
    if (board) { try { clearPlannedThreats(board); } catch { /* ignore */ } }
  };

  const moveUciStr = (m) => (!m ? '' : typeof m === 'string' ? m : `${m.from || ''}${m.to || ''}${m.promotion || ''}`);

  const syncPieceHint = (state = lastState) => {
    if (!isSuggestionAllowed() || !hintLevelReady || hintLevel !== 'piece' || !board || !displayedSuggestion || (state && !state.userTurn)) {
      clearPieceHintUi();
      return;
    }
    const flipped = orientation(state?.className || board.className || '') === 'b';
    const fromSq = formatPieceHint(displayedSuggestion.fen, displayedSuggestion.move, { lang: currentLang }).from;
    const sig = `${displayedSuggestion.fen}|${fromSq || ''}|${flipped ? 'b' : 'w'}`;
    if (sig === lastPieceHintSig) return;
    lastPieceHintSig = sig;
    if (fromSq) {
      pieceHintActive = true;
      drawPieceHint(board, fromSq, doc, { flipped });
    } else {
      pieceHintActive = false;
      clearPieceHint(board);
    }
  };

  const syncMateSequence = (state = lastState) => {
    const lvl = effectiveHintLevel();
    const ready = effectiveHintReady();
    if (!isFullHintRenderAllowed(state) || !ready || lvl === 'piece' || !board || !displayedSuggestion || (state && !state.userTurn)) {
      clearMateUi();
      return;
    }
    const { fen, move, pv, mate, suppressMate } = displayedSuggestion;
    if (suppressMate || !Number.isFinite(mate) || mate <= 0) {
      clearMateUi();
      return;
    }
    const flipped = orientation(state?.className || board.className || '') === 'b';
    const pvSig = Array.isArray(pv) ? pv.join(',') : '';
    const sig = `${fen}|${mate}|${moveUciStr(move)}|${pvSig}|${flipped ? 'b' : 'w'}|${lvl}|${currentLang}`;
    if (sig === lastMateSig) return;
    lastMateSig = sig;
    const seq = buildMateSequence(fen, { mate, pv, best: move }, { lang: currentLang });
    if (lvl === 'principle') {
      clearMateSequence(board);
      const badgeOnly = seq || { mateIn: Math.floor(mate), summary: t('mate.summary', { n: Math.floor(mate) }, currentLang), steps: [], lineText: '' };
      mateActive = true;
      panel.setMateSequence(badgeOnly, { hideLine: true });
      return;
    }
    if (seq) {
      mateActive = true;
      panel.setMateSequence(seq, { hideLine: false });
      drawMateSequence(board, seq, doc, { flipped });
    } else {
      mateActive = false;
      panel.setMateSequence(null);
      clearMateSequence(board);
    }
  };

  const syncTacticSequence = (state = lastState) => {
    const lvl = effectiveHintLevel();
    const ready = effectiveHintReady();
    if (!isFullHintRenderAllowed(state) || !ready || lvl !== 'full' || !board || !displayedSuggestion || (state && !state.userTurn)) {
      clearTacticUi();
      return;
    }
    const { fen, move, pv, evalCp, mate, rawMate, suppressMate, isBook } = displayedSuggestion;
    const actualMate = Number.isFinite(rawMate) ? rawMate : mate;
    if (isBook || (Number.isFinite(actualMate) && actualMate !== 0)) {
      clearTacticUi();
      return;
    }
    const flipped = orientation(state?.className || board.className || '') === 'b';
    const pvSig = Array.isArray(pv) ? pv.join(',') : '';
    const cpSig = Number.isFinite(evalCp) ? String(evalCp) : '';
    const sig = `${fen}|${moveUciStr(move)}|${cpSig}|${pvSig}|${flipped ? 'b' : 'w'}|${lvl}|${currentLang}`;
    if (sig === lastTacticSig) return;
    lastTacticSig = sig;
    const seq = buildTacticSequence(fen, { best: move, pv, evalCp, mate: actualMate, suppressMate }, { lang: currentLang });
    if (seq) {
      tacticActive = true;
      panel.setTacticSequence(seq);
      drawTacticSequence(board, seq, doc, { flipped });
    } else {
      tacticActive = false;
      panel.setTacticSequence(null);
      clearTacticSequence(board);
    }
  };

  const syncPlannedThreats = (state = lastState) => {
    const hasForcedMate = Number.isFinite(displayedSuggestion?.mate) && displayedSuggestion.mate > 0;
    const lvl = effectiveHintLevel();
    const ready = effectiveHintReady();
    if (!isFullHintRenderAllowed(state) || !ready || lvl !== 'full' || !threatPlannerReady || !threatPlannerOn || !board || !displayedSuggestion || hasForcedMate || tacticActive || (state && !state.userTurn)) {
      clearPlannedUi();
      return;
    }
    const { fen, move, pv } = displayedSuggestion;
    const flipped = orientation(state?.className || board.className || '') === 'b';
    const sig = `${fen}|${moveUciStr(move)}|${flipped ? 'b' : 'w'}|${currentLang}`;
    if (sig === lastPlannedSig) return;
    lastPlannedSig = sig;
    const planned = detectPlantedThreats(fen, move, { max: 2, pv, lang: currentLang });
    if (planned.length) {
      plannedActive = true;
      panel.setPlannedThreats(planned);
      drawPlannedThreats(board, planned, doc, { flipped });
    } else {
      plannedActive = false;
      panel.setPlannedThreats([]);
      clearPlannedThreats(board);
    }
  };

  suggestions = createSuggestionController({
    lang: currentLang,
    render: (sel, res, fen) => {
      if (!board || !isSuggestionAllowed() || !hintLevelReady) return;
      // Opponent just hard-blundered: show (and emphasise) the engine's best move for non-Dominate modes; in Dominate keep widening move & suppressMate intact.
      // Soft opponent blunders show the teal ?! board mark + teal banner without forcing the giant pulsing gold arrow override.
      const curKey = positionKey(fen) || fen;
      const take = shouldOverrideOppBlunder(curKey)
        ? applyMode('orthodox', res, fen, { lang: currentLang }) : null;
      const cachedAnalysis = suggestions.getCached()?.res || res;
      const book = (!hasHardOppBlunder(curKey) && bookOverrideKey !== curKey) ? lookupOpeningMove(currentOpening, fen, cachedAnalysis?.lines, { lang: currentLang }) : null;
      const isBook = !!(book && !book.outOfBook);
      if (take) sel = take;
      const move = isBook ? book.move : sel.move;
      const selMatchesLine = !isBook && sel.line && moveUciStr(sel.line.best) === moveUciStr(sel.move);
      const mateVal = isBook ? null : (Number.isFinite(sel.mate) ? sel.mate : (selMatchesLine && Number.isFinite(sel.line.mate) ? sel.line.mate : null));
      const matePv = isBook ? [] : (Array.isArray(sel.pv) && sel.pv.length ? sel.pv : (selMatchesLine && Array.isArray(sel.line.pv) ? sel.line.pv : []));
      const evalCpVal = isBook ? null : (Number.isFinite(sel.evalCp) ? sel.evalCp : (selMatchesLine && Number.isFinite(sel.line.evalCp) ? sel.line.evalCp : null));
      const suppressMate = !isBook && !take && Boolean(sel.suppressMate) && !(mateVal != null && mateVal <= 0);

      displayedSuggestion = {
        fen,
        key: curKey,
        move,
        isBook,
        pv: isBook ? null : matePv,
        mate: suppressMate ? null : mateVal,
        rawMate: mateVal,
        evalCp: evalCpVal,
        suppressMate,
      };
      const recUci = moveUciStr(move);
      if (curKey && recUci) {
        const recSan = (isBook && typeof book?.san === 'string' && book.san.trim()) || sanOf(fen, recUci) || recUci;
        rememberRecommended({ uci: recUci, san: recSan, fen, key: curKey });
      }
      lastPlannedSig = null;
      lastMateSig = null;
      lastTacticSig = null;
      lastPieceHintSig = null;

      if (hintLevel === 'piece') {
        removeArrow(board);
        clearMateUi();
        clearTacticUi();
        clearPlannedUi();
        clearVisionUi();
        syncPieceHint();
        const pieceHint = formatPieceHint(fen, move, { lang: currentLang });
        flow.show(move, res, fen, {
          heading: pieceHint.heading,
          hideBody: true,
          hideBadge: true,
          skipAi: true,
          lang: currentLang,
        });
        return;
      }

      clearPieceHintUi();

      const explainRes = suppressMate
        ? { ...res, eval: undefined, evalCp: sel.evalCp, mate: null, pv: matePv, suppressMate: true }
        : { ...res, evalCp: sel.evalCp, mate: mateVal, pv: matePv };

      if (hintLevel === 'principle') {
        removeArrow(board);
        if (isBook) {
          flow.show(book.move, res, fen, {
            source: 'book',
            san: book.san,
            badge: t('book.badge', { name: book.openingLabel }, currentLang),
            text: book.note,
            heading: t('hint.ideaHeading', {}, currentLang),
            lang: currentLang,
            formatText: (txt) => formatPrincipleHint(txt, { fen, move: book.move, lang: currentLang }),
          });
        } else {
          const moveKey = `${positionKey(fen) || fen}|${moveUciStr(sel.move)}|${sel.effectiveMode || 'orthodox'}|${suppressMate ? 'nomate' : 'mate'}|${currentLang}`;
          const cachedAi = getCachedAi(moveKey);
          flow.show(
            sel.move,
            explainRes,
            fen,
            {
              mode: sel.effectiveMode,
              idea: sel.idea,
              note: sel.note,
              heading: t('hint.ideaHeading', {}, currentLang),
              lang: currentLang,
              formatText: (txt) => formatPrincipleHint(txt, { fen, move: sel.move, lang: currentLang }),
              cachedResult: cachedAi?.status === 'done' ? cachedAi.result : undefined,
              explainOverride: cachedAi?.status === 'pending' ? (() => cachedAi.promise) : undefined,
              onExplainStart: (p) => cachePendingAi(moveKey, p),
              onResult: (r) => cacheDoneAi(moveKey, r),
            },
          );
        }
        syncMateSequence();
        syncTacticSequence();
        syncPlannedThreats();
        clearVisionUi();
        return;
      }

      if (isBook) {
        updateArrow(board, book.move, doc, { emphasis: false });
        flow.show(book.move, res, fen, {
          source: 'book',
          san: book.san,
          badge: t('book.badge', { name: book.openingLabel }, currentLang),
          text: book.note,
          lang: currentLang,
        });
        syncMateSequence();
        syncTacticSequence();
        syncPlannedThreats();
        syncVision(lastState, { allowLowSearch: !modeReevalInFlight });
        return;
      }

      updateArrow(board, sel.move, doc, { emphasis: !!take }); // arrow first; the rationale never delays it
      const moveKey = `${positionKey(fen) || fen}|${moveUciStr(sel.move)}|${sel.effectiveMode || 'orthodox'}|${suppressMate ? 'nomate' : 'mate'}|${currentLang}`;
      const cachedAi = getCachedAi(moveKey);
      flow.show(
        sel.move,
        explainRes,
        fen,
        {
          mode: sel.effectiveMode,
          idea: sel.idea,
          note: sel.note,
          lang: currentLang,
          cachedResult: cachedAi?.status === 'done' ? cachedAi.result : undefined,
          explainOverride: cachedAi?.status === 'pending' ? (() => cachedAi.promise) : undefined,
          onExplainStart: (p) => cachePendingAi(moveKey, p),
          onResult: (r) => cacheDoneAi(moveKey, r),
        },
      );
      syncMateSequence();
      syncTacticSequence();
      syncPlannedThreats();
      syncVision(lastState, { allowLowSearch: !modeReevalInFlight });
    },
    onClear: () => {
      modeReevalGen++;
      bookOverrideKey = null;
      displayedSuggestion = null;
      clearPieceHintUi();
      clearMateUi();
      clearTacticUi();
      clearPlannedUi();
      if (!lastState || lastState.userTurn) clearVisionUi();
      flow.clear();
      if (board) { removeArrow(board); clearPieceHint(board); clearMateSequence(board); clearTacticSequence(board); clearPlannedThreats(board); }
    },
    onMode: (m) => panel.setMode(m),
  });

  const clearThreatUi = () => {
    lastThreatSig = null;
    if (!threatsActive) return;
    threatsActive = false;
    try { panel.setThreats([]); } catch { /* ignore */ }
    if (board) { try { clearThreats(board); } catch { /* ignore */ } }
  };

  const syncThreats = (state = lastState) => {
    if (!isFullHintRenderAllowed(state) || !threatAlertsReady || !threatAlertsOn || !board || !state || !state.userTurn || !state.fen) {
      clearThreatUi();
      return;
    }
    const flipped = orientation(state.className || '') === 'b';
    const lastOppMove = inferLastOppTo(state.fen, state.moves);
    const sig = `${state.fen}|${flipped ? 'b' : 'w'}|${lastOppMove?.to || ''}|${currentLang}`;
    if (sig === lastThreatSig) return;
    lastThreatSig = sig;
    const threats = detectOpponentThreats(state.fen, { max: 2, lastOppMove, lang: currentLang });
    if (threats.length) {
      threatsActive = true;
      panel.setThreats(threats);
      drawThreats(board, threats, doc, { flipped });
    } else {
      threatsActive = false;
      panel.setThreats([]);
      clearThreats(board);
    }
  };

  // Storage is best-effort (may be missing/erroring in incognito or after the extension was reloaded): never throws, never retried.
  const safe = (fn) => { try { return fn(); } catch { return undefined; } };
  try {
    loadMode(storage).then((m) => {
      if (m && !disabled && !modeTouched) {
        suggestions.setMode(m);
        if (board && isPointHintRevealed() && pointHintResult && pointHintResult.key === curPosKey(lastState)) {
          renderPointHint(pointHintResult.res, pointHintResult.fen, lastState);
        }
      }
    }).catch(() => {});
  } catch { /* storage unavailable */ } // persisted mode (default Orthodox)
  try { loadOpening(storage).then((o) => { if (o && !disabled && !openingTouched) setOpening(o, { resetOverride: false }); }).catch(() => {}); } catch { /* storage unavailable */ } // persisted opening (default Any)
  try { loadLang(storage).then((l) => { if (l && !disabled && !langTouched) setLang(l, { redraw: true }); }).catch(() => {}); } catch { /* storage unavailable */ }
  Promise.resolve(safe(() => loadHintLevel(storage))).then((lvl) => {
    const wasReady = hintLevelReady;
    const prev = hintLevel;
    hintLevelReady = true;
    if (disabled) return;
    if (!hintLevelTouched && lvl) setHintLevel(lvl, { redraw: false });
    if (hintLevel === 'piece') aiPrewarmEpoch++;
    if (!wasReady || hintLevel !== prev) refreshBlunderBanner();
    if (isSuggestionAllowed() && (!lastState || lastState.userTurn) && (!wasReady || hintLevel !== prev)) {
      suggestions?.redraw();
      if (suggestions.hasResult) updateBar(true, computeBarStatus());
    }
    if (hintLevel !== 'piece') prewarmCachedBgAi(lastState);
  }).catch(() => {
    const wasReady = hintLevelReady;
    hintLevelReady = true;
    if (!disabled && !wasReady) refreshBlunderBanner();
    if (!disabled && isSuggestionAllowed() && (!lastState || lastState.userTurn) && !wasReady) {
      suggestions?.redraw();
      if (suggestions.hasResult) updateBar(true, computeBarStatus());
    }
    if (!disabled) prewarmCachedBgAi(lastState);
  });
  try {
    getSettings(storage).then((s) => {
      if (!s || disabled) return;
      const prevUseAi = useAi;
      useAi = Boolean(s.useAi);
      if (useAi && !prevUseAi && isBgPrecomputeAllowed() && lastState?.fen) {
        prewarmCachedBgAi(lastState);
        if (!lastState.userTurn && ponderKey !== curPosKey(lastState)) {
          if (isMastermind()) syncVision(lastState);
          else scheduleOppPredictionAndPonder(lastState);
        }
      }
    }).catch(() => {});
  } catch { /* storage unavailable */ }
  try { loadPanelPos(storage).then((pos) => { if (pos && !disabled && !panelPosTouched) panel.setCustomPosition(pos); }).catch(() => {}); } catch { /* storage unavailable */ }
  // onChanged handlers only READ: they never write storage, so they cannot loop.
  safe(() => api?.storage?.onChanged?.addListener?.((ch, area) => {
    if (disabled || area !== 'local') return;
    if (ch?.[PANEL_POS_KEY]) safe(() => {
      panelPosTouched = true;
      panel.setCustomPosition(normalizePanelPos(ch[PANEL_POS_KEY].newValue));
    });
    if (ch?.[LANG_KEY]) safe(() => { langTouched = true; setLang(normalizeLang(ch[LANG_KEY].newValue), { redraw: true }); });
    if (ch?.[MODE_KEY]) safe(() => {
      modeTouched = true;
      const next = normalizeMode(ch[MODE_KEY].newValue);
      if (next === suggestions.getMode()) return;
      modeReevalGen++;
      suggestions.setMode(next);
      if (board && isPointHintRevealed() && pointHintResult && pointHintResult.key === curPosKey(lastState)) {
        renderPointHint(pointHintResult.res, pointHintResult.fen, lastState);
      }
    });
    if (ch?.[OPENING_KEY]) safe(() => { openingTouched = true; setOpening(normalizeOpening(ch[OPENING_KEY].newValue)); });
    if (ch?.[HINT_LEVEL_KEY]) safe(() => {
      hintLevelTouched = true;
      const wasReady = hintLevelReady;
      const prev = hintLevel;
      hintLevelReady = true;
      const next = setHintLevel(normalizeHintLevel(ch[HINT_LEVEL_KEY].newValue), { redraw: true });
      if (!wasReady && next === prev) {
        refreshBlunderBanner();
        if (isSuggestionAllowed() && (!lastState || lastState.userTurn)) suggestions?.redraw();
      }
      if (next === 'piece') aiPrewarmEpoch++;
      else prewarmCachedBgAi(lastState);
    });
    if (ch?.[SETTINGS_KEY]) safe(() => {
      useAi = Boolean(ch[SETTINGS_KEY].newValue?.useAi);
      aiPrewarmEpoch++;
      aiCache.clear();
      if (useAi && isBgPrecomputeAllowed() && lastState?.fen) {
        prewarmCachedBgAi(lastState);
        if (!lastState.userTurn && ponderKey !== curPosKey(lastState)) {
          if (isMastermind()) syncVision(lastState);
          else scheduleOppPredictionAndPonder(lastState);
        }
      }
    });
    if (ch?.[THREAT_ALERTS_KEY]) safe(() => {
      threatTouched = true;
      threatAlertsReady = true;
      threatAlertsOn = normalizeThreatAlerts(ch[THREAT_ALERTS_KEY].newValue);
      if (!threatAlertsOn) clearThreatUi();
      else if (isFullHintRenderAllowed() && lastState && lastState.userTurn) syncThreats(lastState);
    });
    if (ch?.[THREAT_PLANNER_KEY]) safe(() => {
      plannerTouched = true;
      threatPlannerReady = true;
      threatPlannerOn = normalizeThreatPlanner(ch[THREAT_PLANNER_KEY].newValue);
      if (!threatPlannerOn) clearPlannedUi();
      else if (isFullHintRenderAllowed() && lastState && lastState.userTurn && displayedSuggestion) syncPlannedThreats(lastState);
    });
    if (ch?.[COACHING_MODE_KEY]) safe(() => {
      coachingModeTouched = true;
      coachingModeReady = true;
      applyCoachingSetting(normalizeCoachingMode(ch[COACHING_MODE_KEY].newValue));
    });
    else if (ch?.[FEEDBACK_MODE_KEY]) safe(() => {
      coachingModeTouched = true;
      coachingModeReady = true;
      applyCoachingSetting(normalizeFeedbackMode(ch[FEEDBACK_MODE_KEY].newValue) ? 'post_game' : 'full');
    });
    if (ch?.[LIVE_WARNING_KEY]) safe(() => {
      liveWarningTouched = true;
      liveWarningReady = true;
      liveWarningOn = normalizeLiveWarning(ch[LIVE_WARNING_KEY].newValue);
      syncLive(active);
    });
    if (ch?.[EVAL_BAR_KEY]) safe(() => {
      evalBarTouched = true;
      evalBarReady = true;
      evalBarOn = normalizeEvalBar(ch[EVAL_BAR_KEY].newValue);
      syncEvalBar(lastState);
    });
    if (ch?.[HEATMAP_KEY]) safe(() => {
      heatmapTouched = true;
      heatmapReady = true;
      heatmapOn = normalizeHeatmapEnabled(ch[HEATMAP_KEY].newValue);
      syncHeatmap(lastState);
    });
  }));

  const showVerdict = (v) => {
    if (disabled) return;
    if (v && coachingMode === 'point' && Number.isFinite(v.gamePly) && v.gamePly < lastPointPly) return;
    if (v && (coachingMode === 'full' || coachingMode === 'mastermind') && Number.isFinite(v.ply) && v.ply < lastFullFeedbackPly) return;
    const prev = blunder;
    blunder = v && blunderReady && blunderOn && isBlunderAllowed() ? v : null;
    if (blunder) {
      if (coachingMode === 'point') {
        pointOk = null;
        if (Number.isFinite(blunder.gamePly)) lastPointPly = Math.max(lastPointPly, blunder.gamePly);
      } else if (coachingMode === 'full' || coachingMode === 'mastermind') {
        altAppraisal = null;
        if (Number.isFinite(blunder.ply)) lastFullFeedbackPly = Math.max(lastFullFeedbackPly, blunder.ply);
      }
    }
    refreshBlunderBanner();
    if (board) {
      if (blunder) showBlunderMarks(board, { kind: blunder.kind, severity: blunder.severity || blunder.level || 'blunder', markKind: blunder.markKind, square: blunder.move.to }, doc);
      else clearBlunderMarks(board);
    }
    const hadHardOpp = !!(prev && prev.kind === 'opp' && !isSoftVerdict(prev));
    const hasHardOpp = !!(blunder && blunder.kind === 'opp' && !isSoftVerdict(blunder));
    if (hadHardOpp || hasHardOpp) {
      if (isSuggestionAllowed()) suggestions.redraw(); // arrow emphasis on/off
      else if (isPointHintRevealed() && pointHintResult && pointHintResult.key === curPosKey(lastState)) {
        renderPointHint(pointHintResult.res, pointHintResult.fen, lastState);
      }
    }
  };

  const clearBlunderUi = () => {
    pointOk = null;
    altAppraisal = null;
    try { tracker.clearVerdict(); } catch { /* ignore */ }
    showVerdict(null);
  };

  const tracker = createBlunderTracker({
    peek: (fen) => scheduler.peek(fen),
    request: (fen) => {
      if (!isBlunderAllowed() || !blunderReady || !blunderOn) return Promise.reject(Object.assign(new Error('inactive'), { name: 'AbortError' }));
      const hit = scheduler.lookup(fen, 1);
      if (hit?.res && scoreOf(hit.res)) return Promise.resolve(hit.res);
      const fKey = positionKey(fen) || fen;
      if (isMastermind() && visionInFlightKey === fKey && visionInFlightPhase === 'vision') {
        return scheduler.get(fen, { movetime: 350, multipv: 1, priority: 'low' });
      }
      return scheduler.get(fen, { movetime: 700, multipv: 1, priority: 'low' });
    },
    enabled: () => isBlunderAllowed(),
    alertsEnabled: () => isBlunderAllowed() && blunderReady && blunderOn,
    getMode: () => suggestions?.getMode?.() || null,
    onReset: (baseline) => {
      pointOk = null;
      lastPointPly = 0;
      altAppraisal = null;
      lastFullFeedbackPly = 0;
      blunder = null;
      lastEvalSnapshot = null;
      clearRecommended(baseline?.fen ? (positionKey(baseline.fen) || baseline.fen) : null);
      if (!disabled) {
        refreshBlunderBanner();
        syncEvalBar(lastState);
      }
      if (baseline?.fen) warmPointBaseline(baseline.fen);
    },
    onVerdict: showVerdict,
    onMoveJudged: (entry) => {
      if (!isBlunderAllowed()) return;
      recorder.recordMove(entry);
      if (entry?.fenAfter && entry?.after && (entry.after.cp != null || entry.after.mate != null)) {
        const afterKey = positionKey(entry.fenAfter) || entry.fenAfter;
        const stmAfter = negate({ cp: entry.after.cp ?? null, mate: entry.after.mate ?? null });
        if (stmAfter && (!lastState?.fen || curPosKey(lastState) === afterKey || !scheduler.peek(lastState.fen))) {
          lastEvalSnapshot = { fen: entry.fenAfter, key: afterKey, res: { evalCp: stmAfter.cp, mate: stmAfter.mate } };
          syncEvalBar(lastState);
        }
      }
      const entryKey = entry?.fenBefore ? (positionKey(entry.fenBefore) || entry.fenBefore) : null;
      const rec = entry?.mover === 'user' && entryKey ? recommendedByKey.get(entryKey) : null;
      if (entry?.mover === 'user' && entryKey) recommendedByKey.delete(entryKey);
      if (coachingMode === 'point' && entry && Number.isFinite(entry.ply) && entry.ply >= lastPointPly) {
        lastPointPly = entry.ply;
        if (entry.classification === 'blunder' || entry.classification === 'soft_blunder') {
          pointOk = null;
        } else {
          pointOk = { mover: entry.mover === 'opp' ? 'opp' : 'user', san: entry.san || '', ply: entry.ply };
          try { tracker.clearVerdict(); } catch { /* ignore */ }
          blunder = null;
          if (board) { try { clearBlunderMarks(board); } catch { /* ignore */ } }
          refreshBlunderBanner();
        }
        return;
      }
      if ((coachingMode === 'full' || coachingMode === 'mastermind') && blunderReady && blunderOn && entry?.mover === 'user') {
        const entryPly = Number.isFinite(entry.trackerPly) ? entry.trackerPly : entry.ply;
        if (Number.isFinite(entryPly) && tracker.ply - entryPly < 2 && entryPly >= lastFullFeedbackPly) {
          if (entry.classification === 'blunder' || entry.classification === 'soft_blunder') {
            altAppraisal = null;
            lastFullFeedbackPly = Math.max(lastFullFeedbackPly, entryPly);
          } else if (rec) {
            const appraisal = appraiseAlternativeMove(entry, rec, { lang: currentLang });
            if (appraisal) {
              altAppraisal = appraisal;
              lastFullFeedbackPly = Math.max(lastFullFeedbackPly, entryPly);
              try { tracker.clearVerdict(); } catch { /* ignore */ }
              blunder = null;
              if (board) { try { clearBlunderMarks(board); } catch { /* ignore */ } }
              refreshBlunderBanner();
            } else if (altAppraisal) {
              altAppraisal = null;
              refreshBlunderBanner();
            }
          }
        }
      }
    },
    onError: (e) => console.debug('[ChessMate] blunder', e),
  });

  const onBlunderReady = () => {
    if (disabled) return;
    refreshBlunderBanner();
    if (blunderReady && blunderOn && isBlunderAllowed()) {
      try { tracker.flushCached?.({ allowRequest: true }); } catch { /* ignore */ }
      if (isPointCoaching() && lastState?.fen) warmPointBaseline(lastState.fen);
    }
  };
  Promise.resolve(safe(() => loadBlunderEnabled(storage))).then((v) => {
    blunderReady = true;
    if (disabled) return;
    if (!blunderTouched && typeof v === 'boolean') blunderOn = v;
    if (!blunderOn) clearBlunderUi();
    else onBlunderReady();
  }).catch(() => {
    blunderReady = true;
    onBlunderReady();
  });
  Promise.resolve(safe(() => loadThreatAlerts(storage))).then((v) => {
    threatAlertsReady = true;
    if (disabled) return;
    if (!threatTouched && typeof v === 'boolean') threatAlertsOn = v;
    if (!threatAlertsOn) clearThreatUi();
    else if (isFullHintRenderAllowed() && lastState && lastState.userTurn) syncThreats(lastState);
  }).catch(() => {
    threatAlertsReady = true;
    if (!disabled && threatAlertsOn && isFullHintRenderAllowed() && lastState && lastState.userTurn) syncThreats(lastState);
  });
  Promise.resolve(safe(() => loadThreatPlanner(storage))).then((v) => {
    threatPlannerReady = true;
    if (disabled) return;
    if (!plannerTouched && typeof v === 'boolean') threatPlannerOn = v;
    if (!threatPlannerOn) clearPlannedUi();
    else if (isFullHintRenderAllowed() && lastState && lastState.userTurn && displayedSuggestion) syncPlannedThreats(lastState);
  }).catch(() => {
    threatPlannerReady = true;
    if (!disabled && threatPlannerOn && isFullHintRenderAllowed() && lastState && lastState.userTurn && displayedSuggestion) syncPlannedThreats(lastState);
  });
  Promise.resolve(safe(() => loadLiveWarning(storage))).then((v) => {
    liveWarningReady = true;
    if (disabled) return;
    if (!liveWarningTouched) liveWarningOn = normalizeLiveWarning(v);
    syncLive(active);
  }).catch(() => {
    liveWarningReady = true;
    if (!disabled) syncLive(active);
  });
  Promise.resolve(safe(() => loadEvalBar(storage))).then((v) => {
    evalBarReady = true;
    if (disabled) return;
    if (!evalBarTouched && typeof v === 'boolean') evalBarOn = v;
    syncEvalBar(lastState);
  }).catch(() => {
    evalBarReady = true;
    if (!disabled) syncEvalBar(lastState);
  });
  Promise.resolve(safe(() => loadHeatmapEnabled(storage))).then((v) => {
    heatmapReady = true;
    if (disabled) return;
    if (!heatmapTouched && typeof v === 'boolean') heatmapOn = v;
    syncHeatmap(lastState);
  }).catch(() => {
    heatmapReady = true;
    if (!disabled) syncHeatmap(lastState);
  });
  safe(() => api?.storage?.onChanged?.addListener?.((ch, area) => {
    if (disabled || area !== 'local') return;
    if (ch?.[BLUNDER_KEY]) {
      blunderTouched = true;
      blunderReady = true;
      blunderOn = normalizeBlunderEnabled(ch[BLUNDER_KEY].newValue);
      if (!blunderOn) clearBlunderUi();
      else onBlunderReady();
    }
  }));

  const controller = createTurnController({
    getState: () => (lastState = readState(board, doc)),
    peek: (fen) => (isSuggestionAllowed() ? (scheduler.lookup(fen, MAX_MULTIPV)?.res || null) : null),
    analyze: (fen) => {
      if (!isSuggestionAllowed()) return Promise.reject(Object.assign(new Error('inactive'), { name: 'AbortError' }));
      const cached = scheduler.lookup(fen, MAX_MULTIPV);
      if (cached?.res && cached.res.best) return Promise.resolve(cached.res);
      return scheduler.get(fen, { movetime: 1000, multipv: MAX_MULTIPV, priority: 'high' });
    },
    onArrow: (best, res, fen) => {
      if (board && isSuggestionAllowed()) {
        if (displayedSuggestion && (positionKey(displayedSuggestion.fen) || displayedSuggestion.fen) !== (positionKey(fen) || fen)) {
          modeReevalGen++;
          bookOverrideKey = null;
        }
        if (res && scoreOf(res)) {
          lastEvalSnapshot = { fen, key: positionKey(fen) || fen, res };
        }
        suggestions.setResult(res, fen);
        syncEvalBar(lastState);
        try { tracker.flushCached?.(); } catch { /* ignore */ }
      }
    },
    onClear: () => suggestions.clear(),
    onError: (e) => { if (e && e.name !== 'AbortError' && e.name !== 'DroppedError') console.debug('[ChessMate]', e); },
    setTimer, clearTimer, now,
  });

  function clearPreMoveAssist() {
    modeReevalGen++;
    bookOverrideKey = null;
    displayedSuggestion = null;
    clearThreatUi();
    clearPieceHintUi();
    clearMateUi();
    clearTacticUi();
    clearPlannedUi();
    try { controller.reset(); } catch { /* ignore */ }
    try { flow.clear(); } catch { /* ignore */ }
    try {
      panel.setThreats([]);
      panel.setPlannedThreats([]);
      panel.setMateSequence(null);
      panel.setTacticSequence(null);
      panel.clear();
    } catch { /* ignore */ }
    if (board) {
      try { removeArrow(board); } catch { /* ignore */ }
      try { clearThreats(board); } catch { /* ignore */ }
      try { clearPlannedThreats(board); } catch { /* ignore */ }
      try { clearMateSequence(board); } catch { /* ignore */ }
      try { clearTacticSequence(board); } catch { /* ignore */ }
      try { clearPieceHint(board); } catch { /* ignore */ }
    }
  }

  function clearPointHint({ clearDisplay = true, state = lastState, isActive = active } = {}) {
    pointHintGen++;
    modeReevalGen++;
    bookOverrideKey = null;
    const hadState = pointHintKey !== null || pointHintLoading || pointHintResult !== null;
    pointHintKey = null;
    pointHintLoading = false;
    pointHintResult = null;
    if (clearDisplay && (hadState || displayedSuggestion || threatsActive || plannedActive || mateActive || tacticActive || pieceHintActive)) {
      clearPreMoveAssist();
    }
    if (!disabled) {
      refreshBlunderBanner();
      syncPointHintButton(state, isActive);
    }
  }

  function renderPointHint(res, fen, state = lastState) {
    if (!board || !res?.best || !isPointHintRevealed(state)) return;
    const take = shouldOverrideOppBlunder(positionKey(fen) || fen);
    const sel = applyMode(take ? 'orthodox' : suggestions.getMode(), res, fen, { lang: currentLang });
    if (!sel) return;
    const move = sel.move;
    const selMatchesLine = !!(sel.line && moveUciStr(sel.line.best) === moveUciStr(sel.move));
    const mateVal = Number.isFinite(sel.mate) ? sel.mate : (selMatchesLine && Number.isFinite(sel.line.mate) ? sel.line.mate : null);
    const matePv = Array.isArray(sel.pv) && sel.pv.length ? sel.pv : (selMatchesLine && Array.isArray(sel.line.pv) ? sel.line.pv : []);
    const evalCpVal = Number.isFinite(sel.evalCp) ? sel.evalCp : (selMatchesLine && Number.isFinite(sel.line.evalCp) ? sel.line.evalCp : null);
    const suppressMate = !take && Boolean(sel.suppressMate) && !(mateVal != null && mateVal <= 0);

    displayedSuggestion = {
      fen,
      key: positionKey(fen) || fen,
      move,
      isBook: false,
      pv: matePv,
      mate: suppressMate ? null : mateVal,
      rawMate: mateVal,
      evalCp: evalCpVal,
      suppressMate,
    };
    lastPlannedSig = null;
    lastMateSig = null;
    lastTacticSig = null;
    lastPieceHintSig = null;
    clearPieceHintUi();

    updateArrow(board, move, doc, { emphasis: take });
    const explainRes = suppressMate
      ? { ...res, eval: undefined, evalCp: sel.evalCp, mate: null, pv: matePv, suppressMate: true }
      : { ...res, evalCp: sel.evalCp, mate: mateVal, pv: matePv };
    const moveKey = `${positionKey(fen) || fen}|${moveUciStr(move)}|${sel.effectiveMode || 'orthodox'}|${suppressMate ? 'nomate' : 'mate'}|${currentLang}`;
    const cachedAi = getCachedAi(moveKey);
    flow.show(
      move,
      explainRes,
      fen,
      {
        mode: sel.effectiveMode,
        idea: sel.idea,
        note: sel.note,
        lang: currentLang,
        cachedResult: cachedAi?.status === 'done' ? cachedAi.result : undefined,
        explainOverride: cachedAi?.status === 'pending' ? (() => cachedAi.promise) : undefined,
        onExplainStart: (p) => cachePendingAi(moveKey, p),
        onResult: (r) => cacheDoneAi(moveKey, r),
      },
    );
    syncThreats(state);
    syncMateSequence(state);
    syncTacticSequence(state);
    syncPlannedThreats(state);
    refreshBlunderBanner();
  }

  function reevalForModeSwitch(id, switchCtx = {}) {
    if (disabled || !active || !board || !coachingModeReady) return false;
    const preActive = !!safe(() => evaluateGameState(doc, loc, { board, win, now }).active);
    const curState = safe(() => readState(board, doc)) || lastState;
    if (!preActive || !curState || !curState.userTurn || !curState.fen) return false;

    const inFull = isSuggestionAllowed() && suggestions.hasResult;
    const inPoint = isPointHintRevealed(curState) && pointHintResult && pointHintResult.res?.best;
    if (!inFull && !inPoint) return false;

    const fullCached = inFull ? suggestions.getCached() : null;
    const cachedFen = inFull ? fullCached?.fen : pointHintResult?.fen;
    let cachedRes = inFull ? fullCached?.res : pointHintResult?.res;
    if (!cachedFen || !cachedRes?.best) return false;

    const curKey = curPosKey(curState) || positionKey(cachedFen) || cachedFen;
    if ((positionKey(cachedFen) || cachedFen) !== curKey) return false;
    if (inPoint && pointHintResult.key !== curKey) return false;

    const targetMode = normalizeMode(id);
    if (inFull && switchCtx.wasBook && switchCtx.prevMode === targetMode) {
      suggestions.redraw();
    }

    const wideHit = scheduler.lookup(cachedFen, WIDE_MULTIPV);
    if (wideHit?.res?.best && wideHit.res !== cachedRes) {
      cachedRes = wideHit.res;
      if (inFull) {
        suggestions.setResult(wideHit.res, cachedFen);
      } else {
        pointHintResult = { key: curKey, fen: cachedFen, res: wideHit.res };
        lastState = curState;
        renderPointHint(wideHit.res, cachedFen, curState);
      }
    } else if (inPoint) {
      lastState = curState;
      renderPointHint(cachedRes, cachedFen, curState);
    }

    if (targetMode === DEFAULT_MODE) return false;

    const hardOppBlunder = shouldOverrideOppBlunder(curKey, targetMode);
    if (hardOppBlunder) return false;

    if (wideHit) return false;

    const cachedLinesLen = Array.isArray(cachedRes.lines) && cachedRes.lines.length ? cachedRes.lines.length : 1;
    let totalLegal = 0;
    try { totalLegal = legalMoves(cachedFen).length; } catch { totalLegal = cachedLinesLen; }
    if (totalLegal <= cachedLinesLen) return false;

    const myGen = ++modeReevalGen;
    const expectedCoaching = coachingMode;
    scheduler.get(cachedFen, { movetime: 1000, multipv: WIDE_MULTIPV, priority: 'high' })
      .then((wideRes) => {
        const freshState = board ? safe(() => readState(board, doc)) : null;
        const freshActive = !!(board && safe(() => evaluateGameState(doc, loc, { board, win, now }).active));
        if (
          myGen !== modeReevalGen
          || disabled
          || !active
          || !freshActive
          || !coachingModeReady
          || coachingMode !== expectedCoaching
          || !board
          || !freshState?.userTurn
          || curPosKey(freshState) !== curKey
          || suggestions.getMode() !== targetMode
        ) {
          return;
        }
        if (expectedCoaching === 'full' || expectedCoaching === 'mastermind') {
          if (!suggestions.hasResult) return;
          const latestCached = suggestions.getCached();
          if (!latestCached || (positionKey(latestCached.fen) || latestCached.fen) !== curKey) return;
        } else if (expectedCoaching === 'point') {
          if (!isPointHintRevealed(freshState) || pointHintResult?.key !== curKey) return;
        } else {
          return;
        }
        if (!wideRes || !wideRes.best) {
          if (expectedCoaching === 'mastermind') syncVision(freshState);
          return;
        }
        const asyncHardBlunder = shouldOverrideOppBlunder(curKey, targetMode);
        if (asyncHardBlunder) {
          if (expectedCoaching === 'mastermind') syncVision(freshState);
          return;
        }

        lastState = freshState;
        if (scoreOf(wideRes)) {
          lastEvalSnapshot = { fen: cachedFen, key: curKey, res: wideRes };
        }
        if (expectedCoaching === 'full' || expectedCoaching === 'mastermind') {
          suggestions.setResult(wideRes, cachedFen);
        } else {
          pointHintResult = { key: curKey, fen: cachedFen, res: wideRes };
          renderPointHint(wideRes, cachedFen, freshState);
          try { syncPointHintButton(freshState, freshActive); } catch { /* ignore */ }
        }
        syncEvalBar(freshState);
        try { updateBar(true, computeBarStatus()); panel.reposition(); } catch { /* ignore */ }
      })
      .catch((e) => {
        if (myGen !== modeReevalGen) return;
        if (!disabled && active && coachingModeReady && coachingMode === 'mastermind' && lastState?.userTurn) {
          syncVision(lastState);
        }
        if (e && e.name !== 'AbortError' && e.name !== 'DroppedError') console.debug('[ChessMate]', e);
      });
    return true;
  }

  async function requestPointHint() {
    if (disabled || !active || !coachingModeReady || coachingMode !== 'point' || !board || pointHintLoading) return;
    const preActive = !!(board && safe(() => evaluateGameState(doc, loc, { board, win, now }).active));
    const state = safe(() => readState(board, doc));
    if (!preActive || !state || !state.userTurn || !state.fen) {
      clearPointHint({ clearDisplay: false, state, isActive: preActive });
      try { panel.reposition(); } catch { /* ignore */ }
      return;
    }
    const curKey = curPosKey(state);
    if (!curKey || pointHintKey === curKey) return;

    const fen = state.fen;
    const cached = scheduler.lookup(fen, MAX_MULTIPV);
    if (cached?.res && cached.res.best) {
      lastState = state;
      pointHintGen++;
      pointHintKey = curKey;
      pointHintLoading = false;
      pointHintResult = { key: curKey, fen, res: cached.res };
      if (scoreOf(cached.res)) {
        lastEvalSnapshot = { fen, key: curKey, res: cached.res };
      }
      syncPointHintButton(state, preActive);
      renderPointHint(cached.res, fen, state);
      syncEvalBar(state);
      try { tracker.flushCached?.(); } catch { /* ignore */ }
      updateBar(true, computeBarStatus());
      panel.reposition();
      return;
    }

    lastState = state;
    const myGen = ++pointHintGen;
    pointHintKey = curKey;
    pointHintLoading = true;
    pointHintResult = null;
    syncPointHintButton(state, preActive);
    panel.reposition();

    try {
      const res = await scheduler.get(fen, { movetime: 1000, multipv: MAX_MULTIPV, priority: 'high' });
      const freshState = board ? safe(() => readState(board, doc)) : null;
      const freshActive = !!(board && safe(() => evaluateGameState(doc, loc, { board, win, now }).active));
      if (
        myGen !== pointHintGen
        || disabled
        || !active
        || !freshActive
        || !coachingModeReady
        || coachingMode !== 'point'
        || !board
        || !freshState?.userTurn
        || curPosKey(freshState) !== curKey
      ) {
        if (myGen === pointHintGen && (!freshActive || !freshState?.userTurn || curPosKey(freshState) !== curKey)) {
          clearPointHint({ state: freshState, isActive: freshActive });
        }
        return;
      }
      if (!res || !res.best) {
        clearPointHint({ state: freshState, isActive: freshActive });
        return;
      }
      lastState = freshState;
      pointHintLoading = false;
      pointHintResult = { key: curKey, fen, res };
      if (scoreOf(res)) {
        lastEvalSnapshot = { fen, key: curKey, res };
      }
      syncPointHintButton(freshState, freshActive);
      renderPointHint(res, fen, freshState);
      syncEvalBar(freshState);
      try { tracker.flushCached?.(); } catch { /* ignore */ }
      updateBar(true, computeBarStatus());
      panel.reposition();
    } catch (e) {
      if (myGen !== pointHintGen) return;
      if (e && e.name !== 'AbortError' && e.name !== 'DroppedError') console.debug('[ChessMate]', e);
      const freshState = board ? safe(() => readState(board, doc)) : null;
      const freshActive = !!(board && safe(() => evaluateGameState(doc, loc, { board, win, now }).active));
      clearPointHint({ state: freshState, isActive: freshActive });
    }
  }

  function clearAssistUiOnly({ clearRecap = false } = {}) {
    pointHintGen++;
    modeReevalGen++;
    bookOverrideKey = null;
    pointHintKey = null;
    pointHintLoading = false;
    pointHintResult = null;
    lastEvalSnapshot = null;
    try { evalBar.hide(); } catch { /* ignore */ }
    clearHeatmapUi();
    try { panel.setPointHintButton({ visible: false, loading: false }); } catch { /* ignore */ }
    clearPreMoveAssist();
    clearVisionUi();
    pointOk = null;
    lastPointPly = 0;
    altAppraisal = null;
    lastFullFeedbackPly = 0;
    clearRecommended();
    blunder = null;
    syncBanner(false);
    syncLive(false);
    try { tracker.reset(); } catch { /* ignore */ }
    try {
      panel.setWarning(null);
      panel.setBanner(null);
      resetOppIntentState();
      if (clearRecap) {
        lastFeedbackData = null;
        panel.setRecap(null);
      }
    } catch { /* ignore */ }
    if (board) {
      try { clearBlunderMarks(board); } catch { /* ignore */ }
    }
  }

  function clearAllAssist({ stopEngine = true, clearRecap = false, resetRecorded = false } = {}) {
    cancelBgPrecompute({ clearAi: clearRecap || resetRecorded });
    clearAssistUiOnly({ clearRecap });
    try { scheduler.clear(); } catch { /* ignore */ }
    if (resetRecorded) {
      recordedMoves = [];
      try { recorder.reset(); } catch { /* ignore */ }
    }
    if (stopEngine) {
      const myEpoch = ++activeEpoch;
      stopLoadedEngine(() => disabled || (!postGameActive && (!active || !coachingModeReady || coachingMode === 'disabled') && activeEpoch === myEpoch));
    }
  }

  function applyCoachingSetting(next) {
    const mode = normalizeCoachingMode(next);
    const prev = coachingMode;
    const changed = mode !== prev;
    coachingMode = mode;
    if (changed) {
      modeReevalGen++;
      bookOverrideKey = null;
    }
    try { panel.setCoachingMode(mode); } catch { /* ignore */ }
    if (disabled) return;
    if (mode === 'disabled') {
      cancelBgPrecompute({ clearAi: true });
      cancelPostGame({ clearUi: true });
      clearAllAssist({ stopEngine: true, clearRecap: true, resetRecorded: true });
      if (board && (active || barActive)) {
        try {
          updateBar(true, computeBarStatus());
          panel.reposition();
        } catch { /* ignore */ }
      }
      return;
    }
    if (mode === 'post_game') {
      if (active && board) {
        clearAssistUiOnly({ clearRecap: false });
        const cur = safe(() => readState(board, doc)) || lastState;
        if (cur) lastState = cur;
        if (lastState && Array.isArray(lastState.moves)) {
          recordedMoves = lastState.moves.slice();
          recordedOrient = orientation(lastState.className || '');
        }
        if (lastState?.userTurn) {
          cancelBgPrecompute({ dropUser: hasUserScopeChanged(lastState), dropOpp: true });
          precomputeUserTurn(lastState);
        } else if (lastState && !lastState.userTurn) {
          cancelBgPrecompute({ dropUser: true, dropOpp: hasOppScopeChanged(lastState) });
          scheduleOppPredictionAndPonder(lastState);
        } else {
          cancelBgPrecompute({ dropUser: true, dropOpp: true });
        }
      } else {
        cancelBgPrecompute({ clearAi: !postGameActive });
        clearAllAssist({ stopEngine: !postGameActive, clearRecap: changed && !postGameActive, resetRecorded: !active });
      }
      if (board && (active || barActive)) {
        try {
          updateBar(true, computeBarStatus());
          panel.reposition();
        } catch { /* ignore */ }
      }
      return;
    }
    if (changed && (prev === 'post_game' || postGameActive || panel.getRecap?.()?.loading)) {
      cancelPostGame({ clearUi: true });
    } else if (postGameActive || panel.getRecap?.()?.loading) {
      cancelPostGame({ clearUi: true });
    } else {
      cancelPostGame({ clearUi: false });
    }
    if (mode === 'point') {
      altAppraisal = null;
      lastFullFeedbackPly = 0;
      clearVisionUi();
      if (changed) {
        clearPointHint({ clearDisplay: true });
        clearPreMoveAssist();
        clearRecommended();
      }
      refreshBlunderBanner();
      if (active && board) {
        lastState = safe(() => readState(board, doc)) || lastState;
        syncBanner(true);
        syncLive(true);
        if (lastState) {
          if (lastState.userTurn) {
            cancelBgPrecompute({ dropUser: hasUserScopeChanged(lastState), dropOpp: true });
            precomputeUserTurn(lastState);
          } else {
            cancelBgPrecompute({ dropUser: true, dropOpp: hasOppScopeChanged(lastState) });
            scheduleOppPredictionAndPonder(lastState);
          }
          tracker.observe({ fen: lastState.fen, moves: lastState.moves, orient: orientation(lastState.className) });
        } else {
          cancelBgPrecompute({ dropUser: true, dropOpp: true });
        }
        syncPointHintButton(lastState);
        syncEvalBar(lastState);
        syncHeatmap(lastState);
        syncOppIntent(lastState);
        try { updateBar(true, computeBarStatus()); panel.reposition(); } catch { /* ignore */ }
      } else if (board && (active || barActive)) {
        cancelBgPrecompute({ dropUser: true, dropOpp: true });
        syncPointHintButton(null);
        syncEvalBar(null);
        syncHeatmap(null);
        syncOppIntent(null);
        try { updateBar(true, computeBarStatus()); panel.reposition(); } catch { /* ignore */ }
      } else {
        cancelBgPrecompute({ dropUser: true, dropOpp: true });
        syncPointHintButton(null);
        syncEvalBar(null);
        syncHeatmap(null);
        syncOppIntent(null);
      }
      return;
    }
    clearPointHint({ clearDisplay: true });
    pointOk = null;
    if (mode !== 'mastermind') clearVisionUi();
    if (active && board) {
      const cur = safe(() => readState(board, doc)) || lastState;
      if (cur) lastState = cur;
      if (lastState?.userTurn) {
        cancelBgPrecompute({ dropUser: hasUserScopeChanged(lastState), dropOpp: true });
      } else if (lastState) {
        cancelBgPrecompute({ dropUser: true, dropOpp: hasOppScopeChanged(lastState) });
      } else {
        cancelBgPrecompute({ dropUser: true, dropOpp: true });
      }
      refreshBlunderBanner();
      syncBanner(true);
      syncLive(true);
      const prevRenderedFen = suggestions.getCached()?.fen;
      controller.notify();
      if (lastState) {
        if (changed && lastState.userTurn && suggestions?.hasResult && prevRenderedFen === lastState.fen) {
          const cached = suggestions.getCached();
          if (cached && (positionKey(cached.fen) || cached.fen) === curPosKey(lastState)) {
            suggestions.redraw();
          }
        }
        if (!lastState.userTurn) {
          if (mode === 'mastermind') {
            syncVision(lastState);
          } else {
            clearVisionUi();
            scheduleOppPredictionAndPonder(lastState);
          }
        } else if (visionPhase === 'vision' || (visionSourceKey && visionSourceKey !== curPosKey(lastState))) {
          clearVisionUi();
        }
        tracker.observe({ fen: lastState.fen, moves: lastState.moves, orient: orientation(lastState.className) });
        if (altAppraisal && Number.isFinite(altAppraisal.trackerPly) && tracker.ply - altAppraisal.trackerPly >= 2) {
          altAppraisal = null;
          refreshBlunderBanner();
        }
        const openingPhase = isOpeningPhase(lastState.fen, lastState.moves?.length);
        panel.setOpeningVisible(openingPhase);
        if (!controlsFoldManual) panel.setControlsFolded(!openingPhase);
      } else {
        clearVisionUi();
      }
      syncThreats(lastState);
      syncPieceHint(lastState);
      syncMateSequence(lastState);
      syncTacticSequence(lastState);
      if (lastState?.userTurn) syncVision(lastState);
      syncPlannedThreats(lastState);
      syncEvalBar(lastState);
      syncHeatmap(lastState);
      syncOppIntent(lastState);
      try { updateBar(true, computeBarStatus()); panel.reposition(); } catch { /* ignore */ }
    } else if (board && (active || barActive)) {
      clearVisionUi();
      try {
        refreshBlunderBanner();
        syncEvalBar(null);
        syncHeatmap(null);
        syncOppIntent(null);
        if (changed) {
          panel.setOpeningVisible(true);
          if (!controlsFoldManual) panel.setControlsFolded(false);
        }
        updateBar(true, computeBarStatus());
        panel.reposition();
      } catch { /* ignore */ }
    } else {
      clearVisionUi();
      syncEvalBar(null);
      syncHeatmap(null);
      syncOppIntent(null);
    }
  }

  Promise.resolve(safe(() => loadCoachingMode(storage))).then((v) => {
    coachingModeReady = true;
    if (disabled) return;
    if (!coachingModeTouched) applyCoachingSetting(v);
  }).catch(() => {
    coachingModeReady = true;
    if (!disabled && !coachingModeTouched) applyCoachingSetting(DEFAULT_COACHING_MODE);
  });

  function runPostGameFeedback(moves, orient) {
    if (disabled || coachingMode !== 'post_game' || !board) return;
    const positions = buildGamePositions(moves, orient);
    const userPlies = positions.filter((p) => p.mover === 'user').length;
    if (userPlies < 2) {
      cancelPostGame({ clearUi: true });
      deactivate({ keepBar: !!board, keepRecap: false });
      return;
    }
    const myPost = ++postGameEpoch;
    postGameActive = true;
    lastFeedbackData = { loading: true, completed: 0, total: 0, history: null, llmByLang: {} };
    deactivate({ keepBar: !!board, keepRecap: true });
    if (disabled || coachingMode !== 'post_game' || !board || myPost !== postGameEpoch) {
      if (myPost === postGameEpoch) postGameActive = false;
      return;
    }
    try {
      panel.setRecap({
        loading: true,
        title: t('recap.feedbackTitle', {}, currentLang),
        progressText: t('recap.analyzing', {}, currentLang),
      });
    } catch { /* ignore */ }

    Promise.resolve().then(async () => {
      try {
        const startLang = currentLang;
        const recap = await analyzeCompletedGame(moves, orient, {
          lang: startLang,
          analyze: (fen, o) => {
            const cancelled = () => disabled || coachingMode !== 'post_game' || !board || myPost !== postGameEpoch;
            if (cancelled()) {
              return Promise.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
            }
            return analyzeWithTimeout(fen, { ...o, isCancelled: cancelled });
          },
          onProgress: ({ completed, total }) => {
            if (disabled || coachingMode !== 'post_game' || !board || myPost !== postGameEpoch) return;
            if (lastFeedbackData) {
              lastFeedbackData.completed = completed;
              lastFeedbackData.total = total;
            }
            try {
              panel.setRecap({
                loading: true,
                title: t('recap.feedbackTitle', {}, currentLang),
                progressText: total > 0
                  ? t('recap.analyzingProgress', { completed, total }, currentLang)
                  : t('recap.analyzing', {}, currentLang),
              });
            } catch { /* ignore */ }
          },
          onHistory: (history) => {
            if (lastFeedbackData) lastFeedbackData.history = history;
          },
          isCancelled: () => disabled || coachingMode !== 'post_game' || !board || myPost !== postGameEpoch,
        });
        if (disabled || coachingMode !== 'post_game' || !board || myPost !== postGameEpoch) return;
        if (!recap) {
          lastFeedbackData = null;
          panel.setRecap(null);
          return;
        }
        if (lastFeedbackData) lastFeedbackData.loading = false;
        const renderedRecap = currentLang !== startLang && lastFeedbackData?.history
          ? (buildRecap(lastFeedbackData.history, { lang: currentLang }) || recap)
          : recap;
        const renderedTakeaway = currentLang !== startLang
          ? buildEngineTakeaway(renderedRecap, { lang: currentLang })
          : renderedRecap.takeaway;
        const card = { ...renderedRecap, takeaway: renderedTakeaway, title: t('recap.feedbackTitle', {}, currentLang) };
        panel.setRecap(card);
        if (useAi && coachingMode === 'post_game' && myPost === postGameEpoch) {
          const reqLang = currentLang;
          const aiRes = await requestPostGameCoaching(renderedRecap, {
            sendMessage: send,
            fallback: buildEngineTakeaway,
            lang: reqLang,
          });
          if (disabled || coachingMode !== 'post_game' || !board || myPost !== postGameEpoch || !panel.getRecap?.()) return;
          if (aiRes && aiRes.source === 'llm' && aiRes.text) {
            if (lastFeedbackData) lastFeedbackData.llmByLang[reqLang] = aiRes.text;
            if (currentLang === reqLang) {
              panel.setRecap({ ...card, takeaway: aiRes.text, takeawaySource: 'llm' });
            }
          }
        }
      } catch {
        if (!disabled && myPost === postGameEpoch) {
          lastFeedbackData = null;
          try { panel.setRecap(null); } catch { /* ignore */ }
        }
      } finally {
        if (myPost === postGameEpoch) {
          postGameActive = false;
          if (disabled || !active) {
            stopLoadedEngine(() => disabled || (!active && !postGameActive));
          }
        }
      }
    });
  }

  function deactivate({ keepBar = false, keepRecap = false } = {}) {
    const myEpoch = ++activeEpoch;
    const wasActive = active;
    active = false;
    lastState = null;
    lastEvalSnapshot = null;
    cancelBgPrecompute({ clearAi: true });
    try { evalBar.hide(); } catch { /* ignore */ }
    displayedSuggestion = null;
    pointHintGen++;
    modeReevalGen++;
    bookOverrideKey = null;
    pointHintKey = null;
    pointHintLoading = false;
    pointHintResult = null;
    pointOk = null;
    lastPointPly = 0;
    altAppraisal = null;
    lastFullFeedbackPly = 0;
    clearRecommended();
    blunder = null;
    if (wasActive || !keepBar) controlsFoldManual = false;
    syncBanner(false);
    syncLive(false);
    clearThreatUi();
    clearPieceHintUi();
    clearMateUi();
    clearTacticUi();
    clearPlannedUi();
    clearVisionUi();
    clearHeatmapUi();
    if (!keepRecap) {
      lastFeedbackData = null;
      recorder.reset();
    }
    try { controller.reset(); } catch { /* ignore */ }
    try { tracker.reset(); } catch { /* ignore */ }
    try { scheduler.clear(); } catch { /* ignore */ }
    try { flow.clear(); } catch { /* ignore */ }
    try {
      panel.setPointHintButton({ visible: false, loading: false });
      panel.setWarning(null);
      panel.setBanner(null);
      resetOppIntentState();
      panel.setThreats([]);
      panel.setPlannedThreats([]);
      panel.setMateSequence(null);
      panel.setTacticSequence(null);
      if (!keepRecap) panel.setRecap(null);
      panel.clear();
    } catch { /* ignore */ }
    if (keepBar && !disabled && board) {
      try {
        if (wasActive) panel.setControlsFolded(false);
        panel.setOpeningVisible(true);
        updateBar(true, computeBarStatus());
        panel.reposition();
      } catch { /* ignore */ }
    } else {
      try { updateBar(false); panel.setControlsFolded(false); panel.setOpeningVisible(true); } catch { /* ignore */ }
    }
    if (board) {
      try { removeArrow(board); } catch { /* ignore */ }
      try { clearBlunderMarks(board); } catch { /* ignore */ }
      try { clearThreats(board); } catch { /* ignore */ }
      try { clearPlannedThreats(board); } catch { /* ignore */ }
      try { clearMateSequence(board); } catch { /* ignore */ }
      try { clearTacticSequence(board); } catch { /* ignore */ }
      try { clearPieceHint(board); } catch { /* ignore */ }
      try { clearVisionBranches(board); } catch { /* ignore */ }
      try { clearBoardHeat(board); } catch { /* ignore */ }
    }
    stopLoadedEngine(() => disabled || (!active && !postGameActive && activeEpoch === myEpoch));
  }

  // Diagnostics helper exposed on window / defaultView (non-sensitive only).
  const diagFn = () => formatDiagnostics(doc, loc, { board, win, now, disabled });
  if (doc?.defaultView && typeof doc.defaultView === 'object') {
    try { doc.defaultView.__chessmateDiag = diagFn; } catch { /* ignore */ }
  }
  if (typeof window !== 'undefined' && window !== doc?.defaultView) {
    try { window.__chessmateDiag = diagFn; } catch { /* ignore */ }
  }
  if (typeof globalThis !== 'undefined' && globalThis !== doc?.defaultView) {
    try { globalThis.__chessmateDiag = diagFn; } catch { /* ignore */ }
  }

  // Watchdog: if ChessMate itself keeps a tick over budget, stop everything for this tab and tell the user.
  function showNotice(why) {
    try {
      const n = doc.createElement('div');
      n.setAttribute(NOTICE_ATTR, '');
      n.setAttribute('role', 'status');
      Object.assign(n.style, { position: 'fixed', bottom: '12px', right: '12px', zIndex: '2147483002', maxWidth: '320px', padding: '8px 12px', borderRadius: '6px',
        background: 'rgba(30,29,27,0.96)', color: '#f4f4f4', font: '12px/1.4 system-ui, sans-serif', border: '1px solid #ffd479', pointerEvents: 'none' });
      n.textContent = t('notice.paused', { why }, currentLang);
      (doc.body || doc.documentElement).appendChild(n);
    } catch { /* notice is best-effort */ }
  }
  const watchdog = createWatchdog({ ...(opts.watchdog || {}), onTrip: (why) => {
    disabled = true;
    console.warn('[ChessMate] disabled for this tab:', why);
    try { cancelPostGame({ clearUi: true }); } catch { /* ignore */ }
    try { watcher && watcher.stop(); } catch { /* ignore */ } // stop() detaches: clears arrow, marks, panel flow
    try { deactivate({ keepBar: false }); } catch { /* ignore */ }
    try { panel.destroy(); } catch { /* ignore */ }
    try { evalBar.destroy(); } catch { /* ignore */ }
    showNotice(why);
  } });

  watcher = watchBoard({
    doc, delay: notifyDelay, setTimer, clearTimer, win,
    getPath: () => safePathname(loc),
    onError: (e) => console.debug('[ChessMate] tick', e),
    attach: (b) => {
      board = b;
      controlsFoldManual = false;
      cancelBgPrecompute({ clearAi: true });
      pointHintGen++;
      modeReevalGen++;
      bookOverrideKey = null;
      pointHintKey = null;
      pointHintLoading = false;
      pointHintResult = null;
      altAppraisal = null;
      lastFullFeedbackPly = 0;
      lastEvalSnapshot = null;
      try { evalBar.hide(); } catch { /* ignore */ }
      clearRecommended();
      try { panel.setPointHintButton({ visible: false, loading: false }); } catch { /* ignore */ }
      try { panel.setControlsFolded(false); panel.setOpeningVisible(true); } catch { /* ignore */ }
      lastThreatSig = null;
      threatsActive = false;
      displayedSuggestion = null;
      lastPlannedSig = null;
      plannedActive = false;
      lastMateSig = null;
      mateActive = false;
      lastTacticSig = null;
      tacticActive = false;
      lastPieceHintSig = null;
      pieceHintActive = false;
      lastHeatmapSig = null;
      heatmapActive = false;
      try { clearBoardHeat(b); } catch { /* ignore */ }
      visionGen++;
      visionActive = false;
      visionPosKey = null;
      visionSourceKey = null;
      visionPhase = 'vision';
      visionInFlightKey = null;
      visionInFlightPhase = null;
      visionResult = null;
      visionBranches = [];
      visionHighlight = null;
      lastVisionRenderSig = null;
      modeReevalInFlight = false;
      lastFeedbackData = null;
      recorder.reset();
      recordedMoves = [];
      recordedOrient = 'w';
      cancelPostGame({ clearUi: true });
      tracker.reset();
      controller.reset();
    },
    detach: (b) => {
      cancelPostGame({ clearUi: true });
      deactivate({ keepBar: false });
      try { evalBar.destroy(); } catch { /* ignore */ }
      lastHeatmapSig = null;
      heatmapActive = false;
      try { clearBlunderMarks(b); removeArrow(b); clearThreats(b); clearPlannedThreats(b); clearMateSequence(b); clearTacticSequence(b); clearPieceHint(b); clearVisionBranches(b); clearBoardHeat(b); } catch { /* ignore */ }
      board = null;
    },
    onIdle: () => {
      if (disabled) return;
      const ev = evaluateGameState(doc, loc, { board: null, win, now });
      logGameState(doc, ev);
      cancelPostGame({ clearUi: true });
      deactivate({ keepBar: false });
    },
    notify: () => {
      if (disabled) return;
      watchdog.measure(() => {
        lastState = null;
        const ev = evaluateGameState(doc, loc, { board, win, now });
        logGameState(doc, ev);
        if (!ev.active) {
          cancelBgPrecompute({ clearAi: true });
          const isGameOver = Array.isArray(ev.reasons) && ev.reasons.includes('neg:game-over');
          if (!coachingModeReady || coachingMode === 'disabled') {
            cancelPostGame({ clearUi: true });
            recordedMoves = [];
            recorder.reset();
            deactivate({ keepBar: !!board, keepRecap: false });
            return;
          }
          if (coachingMode === 'post_game') {
            if (active && isGameOver && !disabled && board) {
              const domState = safe(() => readState(board, doc));
              const movesForReview = (domState?.moves?.length || 0) >= recordedMoves.length
                ? (domState?.moves || []).slice()
                : recordedMoves.slice();
              const orientForReview = domState?.className ? orientation(domState.className) : recordedOrient;
              runPostGameFeedback(movesForReview, orientForReview);
              return;
            }
            if (!isGameOver) {
              cancelPostGame({ clearUi: true });
              recordedMoves = [];
              recorder.reset();
              deactivate({ keepBar: !!board, keepRecap: false });
              return;
            }
            const keepRecap = !disabled && !!board && (postGameActive || !!panel.getRecap?.());
            deactivate({ keepBar: !!board, keepRecap });
            return;
          }
          let nextRecap = null;
          let keepRecap = false;
          if (active && isGameOver && !disabled && board) {
            nextRecap = buildRecap(recorder.snapshot(), { lang: currentLang });
            keepRecap = !!nextRecap;
          } else if (!active && isGameOver && !disabled && board && panel.getRecap?.()) {
            keepRecap = true;
          }
          if (!isGameOver) recorder.reset();
          deactivate({ keepBar: !!board, keepRecap });
          if (nextRecap && !disabled && board) {
            try { panel.setRecap(nextRecap); } catch { /* ignore */ }
          }
          return;
        }
        if (!active) {
          cancelPostGame({ clearUi: true });
          activeEpoch++;
          recorder.reset();
          recordedMoves = [];
          controlsFoldManual = false;
        }
        active = true;
        if (!coachingModeReady || coachingMode === 'disabled') {
          cancelBgPrecompute({ clearAi: coachingMode === 'disabled' });
          lastState = null;
          clearAllAssist({ stopEngine: !postGameActive, clearRecap: true, resetRecorded: coachingMode === 'disabled' });
          updateBar(true, computeBarStatus());
          panel.reposition();
          return;
        }
        if (coachingMode === 'post_game') {
          lastState = safe(() => readState(board, doc)) || null;
          if (lastState && Array.isArray(lastState.moves)) {
            recordedMoves = lastState.moves.slice();
            recordedOrient = orientation(lastState.className || '');
          }
          clearAssistUiOnly({ clearRecap: false });
          if (lastState?.userTurn) {
            cancelBgPrecompute({ dropUser: hasUserScopeChanged(lastState), dropOpp: true });
            precomputeUserTurn(lastState);
          } else if (lastState && !lastState.userTurn) {
            cancelBgPrecompute({ dropUser: true, dropOpp: hasOppScopeChanged(lastState) });
            scheduleOppPredictionAndPonder(lastState);
          } else {
            cancelBgPrecompute({ dropUser: true, dropOpp: true });
          }
          updateBar(true, computeBarStatus());
          panel.reposition();
          return;
        }
        if (coachingMode === 'point') {
          syncBanner(true);
          syncLive(true);
          lastState = safe(() => readState(board, doc)) || null;
          const curKey = curPosKey(lastState);
          const myTurn = Boolean(lastState?.userTurn);
          if (pointHintKey !== null || pointHintLoading) {
            if (!myTurn || !curKey || curKey !== pointHintKey) {
              clearPointHint();
            }
          } else if (displayedSuggestion || threatsActive || plannedActive || mateActive || tacticActive || pieceHintActive) {
            clearPreMoveAssist();
          }
          if (lastState) {
            if (lastState.userTurn) {
              cancelBgPrecompute({ dropUser: hasUserScopeChanged(lastState), dropOpp: true });
              precomputeUserTurn(lastState);
            } else {
              cancelBgPrecompute({ dropUser: true, dropOpp: hasOppScopeChanged(lastState) });
              scheduleOppPredictionAndPonder(lastState);
            }
            tracker.observe({ fen: lastState.fen, moves: lastState.moves, orient: orientation(lastState.className) });
          } else {
            cancelBgPrecompute({ dropUser: true, dropOpp: true });
          }
          syncPointHintButton(lastState);
          syncEvalBar(lastState);
          syncHeatmap(lastState);
          syncOppIntent(lastState);
          updateBar(true, computeBarStatus());
          panel.reposition();
          return;
        }
        const preState = safe(() => readState(board, doc)) || null;
        if (preState?.userTurn) {
          cancelBgPrecompute({ dropUser: hasUserScopeChanged(preState), dropOpp: true });
        } else if (preState) {
          cancelBgPrecompute({ dropUser: true, dropOpp: hasOppScopeChanged(preState) });
        } else {
          cancelBgPrecompute({ dropUser: true, dropOpp: true });
        }
        syncBanner(true);
        syncLive(true);
        controller.notify();
        if (lastState) {
          if (!lastState.userTurn) {
            if (isMastermind()) {
              syncVision(lastState);
            } else {
              clearVisionUi();
              scheduleOppPredictionAndPonder(lastState);
            }
          } else if (visionPhase === 'vision' || (visionSourceKey && visionSourceKey !== curPosKey(lastState))) {
            clearVisionUi();
          }
          tracker.observe({ fen: lastState.fen, moves: lastState.moves, orient: orientation(lastState.className) });
          if (altAppraisal && Number.isFinite(altAppraisal.trackerPly) && tracker.ply - altAppraisal.trackerPly >= 2) {
            altAppraisal = null;
            refreshBlunderBanner();
          }
          const openingPhase = isOpeningPhase(lastState.fen, lastState.moves?.length);
          panel.setOpeningVisible(openingPhase);
          if (!controlsFoldManual) panel.setControlsFolded(!openingPhase);
        } else {
          clearVisionUi();
        }
        syncThreats(lastState);
        syncPieceHint(lastState);
        syncMateSequence(lastState);
        syncTacticSequence(lastState);
        if (lastState?.userTurn) syncVision(lastState);
        syncPlannedThreats(lastState);
        syncEvalBar(lastState);
        syncHeatmap(lastState);
        syncOppIntent(lastState);
        updateBar(true, computeBarStatus());
        panel.reposition();
      });
    },
  });
  if (disabled && watcher) {
    try { watcher.stop(); } catch { /* ignore */ }
  }
  return watcher;
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') { try { start(); } catch (e) { console.warn('[ChessMate] failed to start', e); } }
