import { createOverlay, updateArrow, removeArrow, showBlunderMarks, clearBlunderMarks } from './overlay.js';
import { createPanel, createPanelFlow, requestRationale } from './panel.js';
import { fallbackText } from './rationale.js';
import { maybeShowBanner } from './fairplay.js';
import { MODE_KEY, modeList, loadMode, saveMode, normalizeMode, applyMode, createSuggestionController, MAX_MULTIPV } from './modes.js';
import { createAnalysisScheduler } from './analysis.js';
import { BLUNDER_KEY, loadBlunderEnabled, normalizeBlunderEnabled, createBlunderTracker } from './blunder.js';
import { orientation } from './board.js';
import { readState, createTurnController, watchBoard } from './turn.js';


// Engine is owned by engine.js (createEngine({workerFactory})). Loaded lazily so a missing
// engine never breaks overlay/turn wiring.
let enginePromise = null;
function getEngine() {
  if (!enginePromise) {
    enginePromise = import('./engine.js').then(async (m) => m.createEngine({
      workerFactory: await m.prepareBlobWorkerFactory(),
    }));
  }
  return enginePromise;
}

// Single scheduler in front of the engine: caches per position, the user's-turn analysis (high) preempts blunder back-fill (low).
const scheduler = createAnalysisScheduler({
  analyze: async (fen, o) => (await getEngine()).analyze(fen, o),
  stop: () => { enginePromise && enginePromise.then((e) => e.stop()).catch(() => {}); },
});

export function start(doc = document) {
  maybeShowBanner({ doc }).catch(() => {}); // warning only; never blocks or disables anything
  let board = null;
  const send = (m) => chrome.runtime.sendMessage(m);
  let suggestions = null;
  const storage = globalThis.chrome?.storage?.local;
  const panel = createPanel({ doc, getBoard: () => board, modes: modeList(), getMode: () => suggestions?.getMode(),
    onModeChange: (id) => { suggestions.setMode(id); saveMode(id, storage); }, openOptions: () => send({ type: 'chessmate:openOptions' }).catch(() => {}) });
  const flow = createPanelFlow({
    panel,
    explain: (input) => requestRationale(input, { sendMessage: send, fallback: fallbackText }),
  });
  // One cached MultiPV analysis per position; switching mode re-renders from it without re-analysing.
  let blunder = null; // live blunder verdict (user's or opponent's), see blunder.js
  let blunderOn = true;
  suggestions = createSuggestionController({
    render: (sel, res, fen) => {
      if (!board) return;
      // Opponent just blundered: always show (and emphasise) the engine's best move, whatever the mode, so the gain is taken.
      const take = blunder && blunder.kind === 'opp' && blunder.fen === fen ? applyMode('orthodox', res, fen) : null;
      if (take) sel = take;
      updateArrow(board, sel.move, doc, { emphasis: !!take }); // arrow first; the rationale never delays it
      flow.show(sel.move, { ...res, evalCp: sel.evalCp, mate: sel.mate, pv: sel.pv }, fen, { mode: sel.effectiveMode, idea: sel.idea, note: sel.note });
    },
    onClear: () => { flow.clear(); if (board) removeArrow(board); },
    onMode: (m) => panel.setMode(m),
  });
  loadMode(storage).then((m) => suggestions.setMode(m)); // persisted mode (default Orthodox); re-renders if a result is already shown
  globalThis.chrome?.storage?.onChanged?.addListener?.((ch, area) => { if (area === 'local' && ch[MODE_KEY]) suggestions.setMode(normalizeMode(ch[MODE_KEY].newValue)); });
  const showVerdict = (v) => {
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
    enabled: () => blunderOn,
    onVerdict: showVerdict,
    onError: (e) => console.debug('[ChessMate] blunder', e),
  });
  loadBlunderEnabled(storage).then((v) => { blunderOn = v; if (!v) tracker.reset(); });
  globalThis.chrome?.storage?.onChanged?.addListener?.((ch, area) => {
    if (area === 'local' && ch[BLUNDER_KEY]) { blunderOn = normalizeBlunderEnabled(ch[BLUNDER_KEY].newValue); if (!blunderOn) tracker.reset(); }
  });
  let lastState = null;
  const controller = createTurnController({
    getState: () => (lastState = readState(board, doc)),
    analyze: (fen) => scheduler.get(fen, { movetime: 1000, multipv: MAX_MULTIPV, priority: 'high' }),
    onArrow: (best, res, fen) => { if (board) suggestions.setResult(res, fen); },
    onClear: () => suggestions.clear(),
    onError: (e) => console.debug('[ChessMate]', e),
  });
  return watchBoard({
    doc,
    attach: (b) => { board = b; tracker.reset(); controller.reset(); createOverlay(b, doc); },
    detach: (b) => { controller.reset(); tracker.reset(); clearBlunderMarks(b); removeArrow(b); flow.clear(); board = null; },
    notify: () => {
      // our own overlay mutations re-trigger the observer; the FEN dedupe makes that a no-op.
      lastState = null;
      controller.notify();
      if (lastState) tracker.observe({ fen: lastState.fen, moves: lastState.moves, orient: orientation(lastState.className) });
      panel.reposition();
    },
  });
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') start();
