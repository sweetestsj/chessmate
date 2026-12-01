import { createOverlay, updateArrow, removeArrow } from './overlay.js';
import { createPanel, createPanelFlow, requestRationale } from './panel.js';
import { fallbackText } from './rationale.js';
import { maybeShowBanner } from './fairplay.js';
import { MODE_KEY, modeList, loadMode, saveMode, normalizeMode, createSuggestionController, MAX_MULTIPV } from './modes.js';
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
  suggestions = createSuggestionController({
    render: (sel, res, fen) => {
      if (!board) return;
      updateArrow(board, sel.move, doc); // arrow first; the rationale never delays it
      flow.show(sel.move, { ...res, evalCp: sel.evalCp, mate: sel.mate, pv: sel.pv }, fen, { mode: sel.effectiveMode, idea: sel.idea, note: sel.note });
    },
    onClear: () => { flow.clear(); if (board) removeArrow(board); },
    onMode: (m) => panel.setMode(m),
  });
  loadMode(storage).then((m) => suggestions.setMode(m)); // persisted mode (default Orthodox); re-renders if a result is already shown
  globalThis.chrome?.storage?.onChanged?.addListener?.((ch, area) => { if (area === 'local' && ch[MODE_KEY]) suggestions.setMode(normalizeMode(ch[MODE_KEY].newValue)); });
  const controller = createTurnController({
    getState: () => readState(board, doc),
    analyze: async (fen) => (await getEngine()).analyze(fen, { movetime: 1000, multipv: MAX_MULTIPV }),
    onArrow: (best, res, fen) => { if (board) suggestions.setResult(res, fen); },
    onClear: () => suggestions.clear(),
    onError: (e) => console.debug('[ChessMate]', e),
  });
  return watchBoard({
    doc,
    attach: (b) => { board = b; controller.reset(); createOverlay(b, doc); },
    detach: (b) => { controller.reset(); removeArrow(b); flow.clear(); board = null; },
    notify: () => {
      // our own overlay mutations re-trigger the observer; the FEN dedupe makes that a no-op.
      controller.notify();
      panel.reposition();
    },
  });
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') start();
