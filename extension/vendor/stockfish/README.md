# Vendored Stockfish

- Package: npm `stockfish` 19.0.1 (Stockfish.js by Chess.com, based on Stockfish), build `stockfish-19-lite-single`.
- Single-threaded lite NNUE build (~1.8 MB wasm): no SharedArrayBuffer / COOP-COEP needed.
- Files are unmodified copies of `bin/stockfish-19-lite-single.{js,wasm}`.
- License: **GPLv3** (see COPYING.txt). Source: https://github.com/nmrugg/stockfish.js and https://github.com/official-stockfish/Stockfish.
  Distributing this extension requires GPLv3-compatible licensing/source availability.
- The worker script reads the wasm URL from `location.hash` (see `blobWorkerFactory` in src/engine.js).
