# Architecture

```
chess.com page --(content script)--> board.js: DOM -> FEN
                                          |
                                          v
                                  engine (Stockfish WASM, worker) -> best move + eval + PV
                                          |
                                          v
                                  coach (LLM) -> 1-2 sentence rationale
                                          |
                                          v
                                  overlay.js: SVG arrow on board + side panel
```

## Milestones
- M0: repo, agents, CI (this scaffold)
- M1: reliable board->FEN parsing incl. side to move, castling, flipped board
- M2: Stockfish WASM integration, detect "my turn", best-move arrow overlay
- M3: LLM rationale panel (brief, concise, beginner friendly)
- M4: fair-play warning, settings, polish

## DOM notes
chess.com renders pieces as children of `wc-chess-board` / `chess-board` with classes like
`piece wp square-52` (colour+type, then file(1-8) rank(1-8)). Flipped board: element has class `flipped`.
Screenshots of reference states belong in `docs/fixtures/`.

## Fair-play
Decision: show a visible warning that engine help in rated games violates chess.com fair-play policy. No auto-disable.

### Move list / overlay DOM notes (M2)
- Move list: `.move .node-highlight-content` (live game) or `wc-simple-move-list .node`; figurine notation stores the piece letter in a child `[data-figurine]`, handled by `turn.js moveText`. Selectors unverified against live chess.com; adjust `MOVE_SELECTOR` in `turn.js`.
- Overlay: an `<svg viewBox="0 0 100 100" data-chessmate-overlay>` (pointer-events:none, 100% of the board) is appended inside the board element; squares are 12.5 units, flipped boards mirror both axes.

## Engine (M2)
`extension/src/engine.js`: pure UCI helpers (`parseInfoLine`, `parseBestMove`, `formatEval`) and `createEngine({workerFactory})`
-> `analyze(fen,{depth|movetime})`, `stop()`, `dispose()`. A new `analyze` cancels the running one (old promise rejects with
`AbortError`; the stale `bestmove` is drained before the next `position/go`). Eval is from the side to move's view.

Runtime: vendored npm `stockfish` 19.0.1 lite single-threaded build (`extension/vendor/stockfish/`, GPLv3, ~1.8 MB wasm, no
SharedArrayBuffer). Content scripts cannot spawn a cross-origin `chrome-extension://` worker from an https page, so
`prepareBlobWorkerFactory()` fetches the js + wasm through `chrome.runtime.getURL` (listed in `web_accessible_resources`),
wraps them in blob: URLs and starts `new Worker(jsBlob#<wasmBlobUrl>)` (Stockfish.js reads the wasm URL from the hash).
chess.com sends only `frame-ancestors 'self'` as CSP (checked with curl), so blob workers and wasm are allowed; the manifest
also sets `wasm-unsafe-eval` for extension pages should we move to an offscreen document later (the fallback if chess.com tightens CSP).

Loading: MV3 content scripts can't be ES modules, so `manifest.json` injects the classic `src/loader.js`, which
`import()`s `src/content.js` from the extension origin (`src/*.js` are web-accessible).
