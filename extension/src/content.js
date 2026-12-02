import { createOverlay, updateArrow, removeArrow, showBlunderMarks, clearBlunderMarks } from './overlay.js';
import { createPanel, createPanelFlow, requestRationale } from './panel.js';
import { fallbackText } from './rationale.js';
import { maybeShowBanner } from './fairplay.js';
import { MODE_KEY, modeList, loadMode, saveMode, normalizeMode, applyMode, createSuggestionController, MAX_MULTIPV } from './modes.js';
import { createAnalysisScheduler } from './analysis.js';
import { BLUNDER_KEY, loadBlunderEnabled, normalizeBlunderEnabled, createBlunderTracker } from './blunder.js';
import { orientation } from './board.js';
import { readState, createTurnController, watchBoard } from './turn.js';
import { createWatchdog, isLiveGameVsPerson, LIVE_WARNING_TEXT } from './guard.js';

export const NOTICE_ATTR = 'data-chessmate-notice';
const ENGINE_TIMEOUT_MS = 20000; // a search that never answers (worker blocked/crashed) must not wedge every later analysis


// Engine is owned by engine.js (createEngine({workerFactory})). Loaded lazily so a missing
// engine never breaks overlay/turn wiring.
// Load failures are retried at most 3 times with exponential cooldown (never in a tight loop).
let enginePromise = null;
const engineFail = { n: 0, until: 0 };
function getEngine() {
  if (enginePromise) return enginePromise;
  if (engineFail.n >= 3 || Date.now() < engineFail.until) return Promise.reject(new Error('engine unavailable'));
  const p = import('./engine.js').then(async (m) => m.createEngine({
    workerFactory: await m.prepareBlobWorkerFactory(),
  }));
  enginePromise = p;
  p.catch(() => { if (enginePromise === p) enginePromise = null; engineFail.n++; engineFail.until = Date.now() + 2000 * 2 ** engineFail.n; });
  return p;
}
async function analyzeWithTimeout(fen, o) {
  const engine = await getEngine();
  let timer;
  try {
    return await Promise.race([
      engine.analyze(fen, o),
      new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('engine timeout'), { name: 'TimeoutError' })), ENGINE_TIMEOUT_MS); }),
    ]);
  } catch (e) {
    if (e && e.name === 'TimeoutError') { // engine wedged: throw it away so the next attempt builds a fresh one (bounded by engineFail)
      try { engine.dispose(); } catch { /* ignore */ }
      if (enginePromise) { enginePromise = null; engineFail.n++; engineFail.until = Date.now() + 2000 * 2 ** engineFail.n; }
    }
    throw e;
  } finally { clearTimeout(timer); }
}

// Single scheduler in front of the engine: caches per position, the user's-turn analysis (high) preempts blunder back-fill (low).
const scheduler = createAnalysisScheduler({
  analyze: analyzeWithTimeout,
});

/**
 * Wire everything up. `opts` is for tests: { setTimer, clearTimer, now, loc, storage, notifyDelay, watchdog, chromeApi }.
 * Freeze protection (issue #20): the observer is throttled (notifyDelay, default 120ms), ignores our own nodes and
 * clock ticks, every tick is timed by a watchdog that switches ChessMate off for the tab (with a small notice) if it
 * keeps overrunning, and all storage/messaging failures are swallowed (no retry loops).
 */
/** Test hook: replace/reset the shared engine promise and its failure counters. */
export function __resetEngine(p = null) { enginePromise = p; engineFail.n = 0; engineFail.until = 0; }

export function start(doc = document, opts = {}) {
  const { setTimer = setTimeout, clearTimer = clearTimeout, notifyDelay = 120, now = () => Date.now() } = opts;
  const loc = opts.loc || globalThis.location;
  const api = opts.chromeApi || globalThis.chrome;
  const storage = opts.storage !== undefined ? opts.storage : api?.storage?.local;
  let disabled = false;
  let watcher = null;
  maybeShowBanner({ doc, storage }).catch(() => {}); // warning only; never blocks or disables anything
  let board = null;
  const send = (m) => { try { return Promise.resolve(api.runtime.sendMessage(m)); } catch (e) { return Promise.reject(e); } };
  let suggestions = null;
  const panel = createPanel({ doc, getBoard: () => board, modes: modeList(), getMode: () => suggestions?.getMode(),
    onModeChange: (id) => { suggestions.setMode(id); saveMode(id, storage); }, openOptions: () => send({ type: 'chessmate:openOptions' }).catch(() => {}) });
  const flow = createPanelFlow({
    panel,
    explain: (input) => requestRationale(input, { sendMessage: send, fallback: fallbackText }),
  });
  // Fair-play safeguard: live game against a person => prominent, non-dismissable warning (warning only, never disables).
  let liveShown = null;
  const syncLive = () => {
    let live = false;
    try { live = isLiveGameVsPerson(loc); } catch { /* unknown location: no warning */ }
    if (live === liveShown) return;
    liveShown = live;
    panel.setWarning(live ? LIVE_WARNING_TEXT : null);
  };
  syncLive();
  // One cached MultiPV analysis per position; switching mode re-renders from it without re-analysing.
  let blunder = null; // live blunder verdict (user's or opponent's), see blunder.js
  let blunderOn = true;
  suggestions = createSuggestionController({
    render: (sel, res, fen) => {
      if (!board || disabled) return;
      // Opponent just blundered: always show (and emphasise) the engine's best move, whatever the mode, so the gain is taken.
      const take = blunder && blunder.kind === 'opp' && blunder.fen === fen ? applyMode('orthodox', res, fen) : null;
      if (take) sel = take;
      updateArrow(board, sel.move, doc, { emphasis: !!take }); // arrow first; the rationale never delays it
      flow.show(sel.move, { ...res, evalCp: sel.evalCp, mate: sel.mate, pv: sel.pv }, fen, { mode: sel.effectiveMode, idea: sel.idea, note: sel.note });
    },
    onClear: () => { flow.clear(); if (board) removeArrow(board); },
    onMode: (m) => panel.setMode(m),
  });
  // Storage is best-effort (may be missing/erroring in incognito or after the extension was reloaded): never throws, never retried.
  const safe = (fn) => { try { return fn(); } catch { return undefined; } };
  try { loadMode(storage).then((m) => { if (m && !disabled) suggestions.setMode(m); }).catch(() => {}); } catch { /* storage unavailable */ } // persisted mode (default Orthodox)
  // onChanged handlers only READ: they never write storage, so they cannot loop.
  safe(() => api?.storage?.onChanged?.addListener?.((ch, area) => { if (!disabled && area === 'local' && ch?.[MODE_KEY]) safe(() => suggestions.setMode(normalizeMode(ch[MODE_KEY].newValue))); }));
  const showVerdict = (v) => {
    if (disabled) return;
    const prev = blunder;
    blunder = v && blunderOn ? v : null;
    panel.setBanner(blunder ? { kind: blunder.kind, text: blunder.text } : null);
    if (board) {
      if (blunder) showBlunderMarks(board, { kind: blunder.kind, square: blunder.move.to }, doc);
      else clearBlunderMarks(board);
    }
    if ((prev && prev.kind === 'opp') || (blunder && blunder.kind === 'opp')) suggestions.redraw(); // arrow emphasis on/off
  };
  const tracker = createBlunderTracker({
    peek: (fen) => scheduler.peek(fen),
    request: (fen) => scheduler.get(fen, { movetime: 700, multipv: 1, priority: 'low' }),
    enabled: () => blunderOn && !disabled,
    onVerdict: showVerdict,
    onError: (e) => console.debug('[ChessMate] blunder', e),
  });
  Promise.resolve(safe(() => loadBlunderEnabled(storage))).then((v) => { if (typeof v === 'boolean') { blunderOn = v; if (!v) tracker.reset(); } }).catch(() => {});
  safe(() => api?.storage?.onChanged?.addListener?.((ch, area) => {
    if (area === 'local' && ch?.[BLUNDER_KEY]) { blunderOn = normalizeBlunderEnabled(ch[BLUNDER_KEY].newValue); if (!blunderOn) tracker.reset(); }
  }));
  let lastState = null;
  const controller = createTurnController({
    getState: () => (lastState = readState(board, doc)),
    analyze: (fen) => scheduler.get(fen, { movetime: 1000, multipv: MAX_MULTIPV, priority: 'high' }),
    onArrow: (best, res, fen) => { if (board && !disabled) suggestions.setResult(res, fen); },
    onClear: () => suggestions.clear(),
    onError: (e) => console.debug('[ChessMate]', e),
    setTimer, clearTimer, now,
  });

  // Watchdog: if ChessMate itself keeps a tick over budget, stop everything for this tab and tell the user.
  function showNotice(why) {
    try {
      const n = doc.createElement('div');
      n.setAttribute(NOTICE_ATTR, '');
      n.setAttribute('role', 'status');
      Object.assign(n.style, { position: 'fixed', bottom: '12px', right: '12px', zIndex: '2147483002', maxWidth: '320px', padding: '8px 12px', borderRadius: '6px',
        background: 'rgba(30,29,27,0.96)', color: '#f4f4f4', font: '12px/1.4 system-ui, sans-serif', border: '1px solid #ffd479', pointerEvents: 'none' });
      n.textContent = `ChessMate paused on this tab: it was slowing the page down (${why}). Reload the page to try again.`;
      (doc.body || doc.documentElement).appendChild(n);
    } catch { /* notice is best-effort */ }
  }
  const watchdog = createWatchdog({ ...(opts.watchdog || {}), onTrip: (why) => {
    disabled = true;
    console.warn('[ChessMate] disabled for this tab:', why);
    try { watcher && watcher.stop(); } catch { /* ignore */ } // stop() detaches: clears arrow, marks, panel flow
    try { tracker.reset(); controller.reset(); scheduler.clear(); } catch { /* ignore */ }
    try { panel.destroy(); } catch { /* ignore */ }
    showNotice(why);
  } });

  watcher = watchBoard({
    doc, delay: notifyDelay, setTimer, clearTimer,
    onError: (e) => console.debug('[ChessMate] tick', e),
    attach: (b) => { board = b; tracker.reset(); controller.reset(); createOverlay(b, doc); },
    detach: (b) => { controller.reset(); tracker.reset(); clearBlunderMarks(b); removeArrow(b); flow.clear(); board = null; },
    notify: () => {
      if (disabled) return;
      watchdog.measure(() => {
        lastState = null;
        syncLive();
        controller.notify();
        if (lastState) tracker.observe({ fen: lastState.fen, moves: lastState.moves, orient: orientation(lastState.className) });
        panel.reposition();
      });
    },
  });
  return watcher;
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') { try { start(); } catch (e) { console.warn('[ChessMate] failed to start', e); } }
