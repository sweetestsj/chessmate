import { createOverlay, updateArrow, removeArrow } from './overlay.js';
import { readState, createTurnController, watchBoard } from './turn.js';

// TODO(M4): fair-play warning placeholder (chess.com fair-play policy). Not implemented yet.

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
  let board = null;
  const controller = createTurnController({
    getState: () => readState(board, doc),
    analyze: async (fen) => (await getEngine()).analyze(fen, { movetime: 800 }),
    onArrow: (best) => board && updateArrow(board, best, doc),
    onClear: () => board && removeArrow(board),
    onError: (e) => console.debug('[ChessMate]', e),
  });
  return watchBoard({
    doc,
    attach: (b) => { board = b; controller.reset(); createOverlay(b, doc); },
    detach: (b) => { controller.reset(); removeArrow(b); board = null; },
    notify: () => {
      // our own overlay mutations re-trigger the observer; the FEN dedupe makes that a no-op.
      controller.notify();
    },
  });
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') start();
