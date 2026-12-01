import { createOverlay, updateArrow, removeArrow } from './overlay.js';
import { createPanel, createPanelFlow, requestRationale } from './panel.js';
import { fallbackText } from './rationale.js';
import { maybeShowBanner } from './fairplay.js';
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
  const panel = createPanel({ doc, getBoard: () => board, openOptions: () => send({ type: 'chessmate:openOptions' }).catch(() => {}) });
  const flow = createPanelFlow({
    panel,
    explain: (input) => requestRationale(input, { sendMessage: send, fallback: fallbackText }),
  });
  const controller = createTurnController({
    getState: () => readState(board, doc),
    analyze: async (fen) => (await getEngine()).analyze(fen, { movetime: 800 }),
    onArrow: (best, res, fen) => {
      if (!board) return;
      updateArrow(board, best, doc); // arrow first; the rationale never delays it
      flow.show(best, res, fen);
    },
    onClear: () => { flow.clear(); if (board) removeArrow(board); },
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
