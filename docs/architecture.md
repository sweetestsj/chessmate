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
