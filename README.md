# ChessMate

A Chrome extension that coaches you on chess.com: on each of your turns it overlays a
suggested move arrow on the board and shows a brief, educational rationale in the empty
space beside it.

- **Board reading:** parsed from the chess.com DOM (piece elements -> FEN), no vision needed.
- **Move choice:** Stockfish (WASM) picks the move; an LLM only *explains* it.
- **Built by an agent swarm:** see [`agents/`](agents/swarm.md).

> **Fair play:** engine assistance in rated games violates chess.com's fair-play policy.
> Use ChessMate vs bots, in analysis, or in unrated learning games. The extension ships
> with a "learning mode" toggle (see docs/architecture.md).

## Develop
```
cd extension && npm test
```
Load `extension/` as an unpacked extension in `chrome://extensions`.
