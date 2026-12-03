# Architecture

```
chess.com page --(content script)--> board.js: DOM -> FEN
                                          |
                                          v
                                  engine (Stockfish WASM, worker) -> best move + eval + PV
                                          |
                                          v
                                  explainer.js -> instant 1-sentence tactical/positional why (<=25w, default)
                                          | (optional, if useAi=true)
                                          v
                                  coach (LLM) -> 1-sentence AI rationale (<=25 words)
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

## Instant engine explainer & LLM rationale (M3 / issue #26)
Import DAG (zero cycles): `san.js` -> `explainer.js` -> `rationale.js` -> `panel.js` / `content.js`.

- `extension/src/explainer.js`: pure deterministic tactical & positional explainer (`explainMove`, `sanitize`, `IDEAS`, `MAX_WORDS = 25`, `MAX_CHARS = 180`). Inspects `{ fen, best, pv, evalCp, mate, lines, mode, idea }` plus legal replies (`legalMoves`/`applyMove`) to detect checkmate, mate-in-N, getting mated, prevents-mate, discovered/double checks, forks (excluding false-positive hangs), undefended/favorable captures & PV material gain, pins/skewers, saving an attacked piece, checks with threats, promotions/passed pawn pushes, MultiPV only-moves (`>=150` cp gap), vibe-specific `IDEAS` (`gimmicky`, `aggressive`, `defensive`, `solid`), and opening/endgame positional principles (castling, development, centre control, open/semi-open file rooks, endgame king activity). Every output passes `sanitize()` (`<= 25` words, `<= 180` chars, 1 direct sentence).
- `extension/src/rationale.js`: re-exports `MAX_WORDS`, `MAX_CHARS`, `sanitize`, and `fallbackText = explainMove`.
```js
import { createRationaleService } from './rationale.js';
const svc = createRationaleService();            // defaults: chrome.storage.local settings + global fetch
const { text, source } = await svc.explain({ fen, best, pv, evalCp, mate, lines });
```
- **Opt-in AI (`useAi`, default `false`)**: `DEFAULT_SETTINGS.useAi` is `false` (undefined `useAi` in saved storage normalizes to `false`). When `useAi` is `false`, `createRationaleService().explain()` returns `{ text: explainMove(input), source: 'engine' }` immediately with zero network requests. When `useAi` is `true`, it queries the configured provider (`openai`, `anthropic`, or `gemini`, default Gemini model `gemini-flash-lite-latest` with `thinkingLevel: 'low'`) and falls back to `{ text: explainMove(input), source: 'fallback', reason }` on missing key, HTTP error, empty reply, or 8s timeout.
- Settings (`getSettings`/`saveSettings`, key `SETTINGS_KEY = 'chessmate.settings'`) are edited on the options page (`src/options.html`). The API key is sent only in request headers and is never logged or put in errors/text.

## Side panel & Always-Reachable Control Bar (M3 / issues #26, #35, #37, #43)
- `extension/src/panel.js`: `createPanel` (fixed-position 260px div, `BAR_HEIGHT = 158` including modes, opening selector, and hint ladder rows, `pointer-events:none` except the control bar buttons/pills/select/options link, obstacle-aware `choosePanelPosition` avoiding `.new-game-index-component`, `.bot-selection-component`, `.create-game-component`, `.lobby-setup`, `.game-over-modal-component`, `.board-modal-container`, and primary `Start Game` / `Choose` buttons, falling back to bottom-right/corner when narrow and accounting for sticky warning/banner heights), `createPanelFlow` (renders `instantExplain(input)` immediately with `Source: Engine`—never flashes `"Thinking…"`—and only invokes `explain(...)` in the background when `shouldUseAi()` is `true`, upgrading smoothly to `Source: AI` or keeping the engine text on error/no-key; supports `formatText`/`cachedResult`/`explainOverride`/`skipAi` for progressive disclosure without extra LLM calls; or renders book moves immediately with `Source: Opening Book` and skips LLM calls; generation counter drops stale async results), `requestRationale` (messages the service worker, preserves `'engine'`/`'llm'`/`'fallback'`). All text via `textContent`.
- **Always-reachable compact bar (`setBarVisible(visible, status)`)**: whenever a chess board is present on chess.com, `content.js` keeps a minimal compact bar (`CHESSMATE` header + status badge + collapse `–/+` toggle + 3+2 wrapped Vibe pills + grouped `Opening` `<select>` row + 3-pill `Hint` radiogroup `Piece | Idea | Arrow`) visible even pre-game (`Ready`), on the opponent's turn (`Waiting for opponent…`, while preserving any active user-blunder banner / live-game warning), and post-game (`Ready`). The #22 fail-closed gate remains strict: when `isGameActive === false`, zero Stockfish workers load, zero engine/LLM analysis runs, zero arrows/blunder marks/M4 banners appear, and the move heading / `Why` body stay empty and hidden (`data-chessmate-state="bar"`).
- `content.js`: loads `useAi` (`SETTINGS_KEY`), active Vibe (`MODE_KEY`), selected Opening (`OPENING_KEY`, guarded by `openingTouched`), and Hint level (`HINT_LEVEL_KEY`, guarded by `hintLevelTouched` + `hintLevelReady` anti-flash gate), and subscribes to `storage.onChanged` for cross-tab sync. Maintains a bounded `aiCache` (max 32 entries) so live Hint level toggles re-render immediately from cached analysis with zero extra Stockfish/LLM calls. `onArrow(best,res,fen)` renders overlays according to `hintLevel` (`piece` origin ring vs `principle` clear vs `full` arrow), then `flow.show` displays either the active Opening book recommendation (`Book · <Opening Name>` badge, `Source: Opening Book`) or the Vibe/engine explanation (`Source: Engine` / `Source: AI`); `onClear` hides the move/Why suggestion while keeping the control bar (and any active user blunder banner) visible.
- `extension/src/background.js` (manifest `background.service_worker`, `type: module`): pure `handleMessage(msg,{service,openOptions})` for `chessmate:explain` / `chessmate:openOptions`; runs `createRationaleService` outside the page so chess.com CORS/CSP can't block the LLM fetch when `useAi` is enabled. The API key stays in the worker.

## Opening pattern selector & built-in book (issue #37)
- `extension/src/openings.js`: `OPENINGS` registry (`any` default `Any (Engine)`, 8 White openings/gambits: `italian`, `queens-gambit`, `london`, `kings-gambit`, `fried-liver`, `ruy-lopez`, `vienna`, `english`, and 6 Black defenses/gambits: `sicilian`, `caro-kann`, `french`, `kings-indian`, `petrov`, `scandinavian`). Each opening's verified UCI lines are compiled at load time via `applyMove` from `START_FEN` into `Map<positionKey, { uci, san, note, openingId, openingLabel }>` so transpositions match automatically, with every note `<= 25` words / `<= 180` chars (1 direct sentence).
- `lookupOpeningMove(openingId, fen, analysisLines?)`: normalizes ids safely via `Object.hasOwn` (`normalizeOpening`), checks color match (`pos.turn === def.side`) and move legality (`legalMoves(fen)`), and runs a Stockfish MultiPV tactical safety guard (`top.mate > 0`, book move `mate <= 0` or loss `> 150 cp` vs rank-1, or `>= 5` scored lines omitting the book move with tail `mate <= 0` or `> 150 cp` below rank-1 -> `{ outOfBook: true, reason: 'tactical-override' }`) so ChessMate never suggests blundering into a trap or missing forced mate.
- Priority in `content.js`: active opponent-blunder capture (`blunder.kind === 'opp'`) always overrides the opening book; otherwise in-book moves show the book arrow + SAN + `Book · <Opening Name>` badge + opening plan (`Source: Opening Book`) with zero unnecessary LLM calls, while out-of-book positions, opposite colors, and tactical overrides fall back seamlessly to the active Vibe. Persisted under `OPENING_KEY = 'chessmate.opening'` (`loadOpening`/`saveOpening`), listed in `manifest.json` `web_accessible_resources`.

## Suggestion vibes (issues #16, #35)
- `extension/src/modes.js`: `MODES` registry (`orthodox`, `gimmicky`, `aggressive`, `defensive`, `solid`), each `{id,label,title,multipv,select(res,fen)}`. `applyMode(id,res,fen)` returns `{mode,effectiveMode,move,line,evalCp,mate,pv,fallback,fallbackReason,note,idea,tags,lossCp}`. `createSuggestionController` caches the current MultiPV=5 result (`getCached()`) so switching Vibe or Opening during the user's turn re-renders immediately with zero re-analysis, while switching pre-game or during the opponent's turn persists to `chrome.storage.local` (`chessmate.mode` / `chessmate.opening`) and takes effect on the next user turn.
- `engine.js`: `analyze(fen,{multipv})` sets UCI MultiPV and returns `lines` (the last complete iteration: `{best,evalCp,mate,pv,depth,multipv}`). `content.js` requests MultiPV 5 / 1000 ms so all 5 vibes share one search.
- Deterministic vibe scorers (`selectByVibe`):
  - **Orthodox**: Stockfish rank-1 move.
  - **Gimmicky** (`gimmickScore`, `<= 50 cp` loss): offbeat-but-sound ideas (flank pawns, quiet levers, rim/odd knight hops, fianchetto, rook lifts, queen/king manoeuvres).
  - **Aggressive** (`aggressiveScore`, `<= 50 cp` loss): checks, promotions, active captures, direct threats, enemy king-zone attacks, pawn breaks/storms, forward piece pressure.
  - **Defensive** (`defensiveScore`, `<= 50 cp` loss): castling, rescuing attacked pieces, reinforcing/blocking threats, eliminating attackers, prophylaxis (`a3`/`h3`/`b3`/`g3`), king shelter, safe retreats.
  - **Solid** (`solidScore`, `<= 40 cp` loss): safe minor-piece development, central control, sturdy pawn structure, castling, simplifying equal trades when ahead/equal (`topEvalCp >= -30`), piece coordination while avoiding flank lunges or weakening castled king cover.
  - Guardrails & tie-breaks: never crosses `+-300 cp` decisive boundary, never picks mate drops, verifies move legality, breaks ties deterministically (`score` desc -> `lossCp` asc -> lexicographic `uci`), and falls back cleanly to rank-1 (`effectiveMode: 'orthodox'`, `fallback: true`, `fallbackReason` in `'no-alternatives' | 'forced-mate' | 'single-move' | 'no-sound-alternative'`) with a concise note when no sound matching alternative exists.
- `rationale.js`/`panel.js`: `VIBE_PROMPTS` supplies tailored system instructions and 3 few-shot examples per vibe (hard cap `<= 25` words / `<= 180` chars). The 5-pill `radiogroup` and `Opening` `<select>` sit outside the collapsible body and fit cleanly within `260px`.

## Blunder detector (issue #18, tuned #33)
- `san.js` gained a legal move generator (`legalMoves`, `applyMove`, `findMovePath`, `positionKey`; perft-verified) so the move just played is attributed from two consecutive FENs (1-2 plies) rather than parsed from the DOM.
- `analysis.js`: `createAnalysisScheduler` in front of the engine: per-position cache (64, LRU, key = placement + side to move; scoreless results never cached), in-flight de-dup, `high` priority (the user's-turn MultiPV 5 / 1000 ms) preempts any `low` job (even on the same FEN if stronger opts are requested; preempted jobs re-check cache before re-running, `maxLow = 8`).
- `blunder.js`: `winProb` (Lichess logistic 0.00368208), `classify` (win-prob drop from the mover's POV: inaccuracy >= 10 %, mistake >= 15 %, blunder >= 20 % — plus `lossCp >= 200` with `drop >= 10 %` and post-move eval `< +400 cp` for non-mate positions; mate = +-(10000-n) cp; never flagged when both evals are >= 700 cp on the same side), `createBlunderTracker` (judges a move only if the new FEN follows the last one by 1-2 legal plies *and* the move list grew accordingly; syncs move list on lag catch-up; prevents older-ply verdicts from overwriting newer ones; retries transient `DroppedError`; resets on new game / takeback / flip / jumps; stale judgements dropped by epoch). The "after" eval of the user's move is read from its line in the earlier MultiPV result when present, so the extra analysis is only needed for moves outside the top 5. A user verdict lives 2 plies, an opponent verdict 1. Setting `chessmate.blunderAlerts` (default on).
- `overlay.js`: `showBlunderMarks`/`clearBlunderMarks` (own `<g data-chessmate-marks>`; arrow lives in `<g data-chessmate-arrow>`; SMIL animations, none with `prefers-reduced-motion`; auto-fade 8 s), `updateArrow(..., {emphasis})`. `panel.js`: `setBanner({kind,text})` (user = red solid/warning icon, opponent = green dashed/target icon; banner can show while there is no suggestion).
- `content.js` wires scheduler -> tracker -> overlay/panel; an opponent verdict (matched via `positionKey`) forces the orthodox best move (emphasised arrow) for that position.

## Opponent threat indicator (issue #39)
- `extension/src/threats.js` (listed in `manifest.json` `web_accessible_resources`): pure, deterministic, 0ms `detectOpponentThreats(fen, { max = 2, lastOppMove } = {})` running on the user's turn. Reports:
  1. **Already in check** (`kind: 'check'`): reports checking attacker(s) directly and skips null-move analysis.
  2. **Mate-in-1 threat** (`kind: 'mate'`): flips side-to-move (clearing `ep` to `-`), evaluates legal opponent moves (including underpromotions) via `san.js` `legalMoves`/`applyMove`, and flags immediate checkmates (`<= 20` words).
  3. **Active fork** (`kind: 'fork'`): opponent pieces legally attacking `>= 2` user pieces that are higher-value than the attacker or legally undefended.
  4. **Hanging piece / winning capture** (`kind: 'hanging'` / `'capture'`): legal opponent captures targeting undefended user pieces (0 legal recaptures, respecting pins) or strictly higher-value defended targets; skips equal/losing trades against defended pieces so normal openings never spam alerts.
- `extension/src/overlay.js`: `drawThreats(boardEl, threats, doc, opts)` / `clearThreats(boardEl)` and `createOverlayController` draw dashed crimson (`#ef4444`, `stroke-dasharray: 4 3`, opacity ~`0.78`, thinner than the green best-move arrow) arrows + dashed target rings on an isolated `<g data-chessmate-threats>` layer (with subtle pulse on `mate` unless `prefers-reduced-motion`). Layer cleanup via `hasAnyLayer` ensures primary move arrow, blunder marks, and threats never clobber one another.
- `extension/src/panel.js` & `options.html` / `options.js` / `settings-ui.js`: `setThreats(threats)` renders a compact 1-line `THREAT` callout (`data-chessmate-threat`, `<= 20` words + `(+1 more)` when 2 threats) accounted for in `place()` and preserved across `clear()` (so engine retries / `best: null` stay synced with the SVG layer until explicitly cleared via `setThreats([])` / `clearThreatUi()` / `deactivate()`). Setting `THREAT_ALERTS_KEY = 'chessmate.threatAlerts'` (`DEFAULT_THREAT_ALERTS = true`) is live-applied in `content.js` via `chrome.storage.onChanged` (with `threatAlertsReady = !storage` startup flash guard), while respecting the #22 fail-closed gate and clearing on opponent's turn.

## Threat planner (issue #27)
- `extension/src/threats.js`: pure, deterministic, 0ms-class `detectPlantedThreats(fen, move, { max = 2, pv } = {})` evaluates the position right after applying `move` via `san.js` `applyMove` -> `afterFen`. Returns `[]` on immediate checkmate/stalemate or invalid/illegal inputs; otherwise uses null-move legal-attack analysis from the mover's perspective (comparing against pre-existing threats in `fen` so unrelated existing attacks are never repeated, skipping equal/losing defended trades, and filtering out attackers on `from` that the opponent can immediately capture profitably or neutrally in `afterFen` via legal captures + SEE unless a mate threat remains forced) to surface up to `max` newly created threats (`mate` > `fork` > `hanging`/`capture`, each `<= 20` words).
- `extension/src/overlay.js`: `drawPlannedThreats(boardEl, threats, doc, opts)` / `clearPlannedThreats(boardEl)` and `createOverlayController` render dashed violet (`#a855f7`, `stroke-dasharray: 3 3`, `stroke-width: 1.4`, opacity `0.80`) arrows + dotted violet diamond target indicators on an isolated `<g data-chessmate-planned-threats>` layer (flip-aware, `pointer-events: none`, `prefers-reduced-motion`-aware, and independent of primary green arrows, crimson opponent threats, blunder marks, and mate sequences).
- `extension/src/panel.js`, `options.html` / `options.js` / `settings-ui.js`, & `content.js`: `setPlannedThreats(list)` renders a compact 1-line violet `PLANTS` callout (`data-chessmate-planned`, cleared on `panel.clear()`, height accounted for in `place()`, MutationObserver-idempotent), updating immediately when switching Vibe or Opening. Setting `THREAT_PLANNER_KEY = 'chessmate.threatPlanner'` (`DEFAULT_THREAT_PLANNER = true`, `#threatPlanner` in Options) is live-applied via `chrome.storage.onChanged` with `threatPlannerReady = !storage` to avoid any startup flash when stored `false`, and respects the #22 fail-closed gate (and is suppressed while a forced mate sequence `mate > 0` is active).

## Mate-in-X visuals (issue #28)
- `extension/src/mate.js` (listed in `manifest.json` `web_accessible_resources`): pure `buildMateSequence(fen, { mate, pv, best }, { maxPlies = 7 } = {})` activates only when `Number.isFinite(mate) && mate > 0` with a valid FEN and non-empty legal PV (returning `null` on `mate <= 0`, bad FEN, empty PV, or mismatched `best`). Walks legal PV plies via `san.js` `applyMove`/`moveFacts`/`legalMoves` up to `Math.min(pv.length, maxPlies, mate * 2 - 1)`, stopping cleanly at illegal moves or checkmate, and returns `{ mateIn, steps: [{ ply, side: 'user'|'opp', from, to, promotion, san, uci, opacity }], summary: 'Mate in X', lineText }` with progressively dimmed follow-up opacities (`0.55 -> 0.42 -> 0.32 -> 0.24 -> 0.2 -> 0.17`).
- `extension/src/overlay.js`: `drawMateSequence(boardEl, sequence, doc, opts)` / `clearMateSequence(boardEl)` and `createOverlayController` render an isolated `<g data-chessmate-mate-seq>` layer (`hasAnyLayer` & `clear()` aware, `pointer-events: none`, flip-aware, `prefers-reduced-motion`-aware). Step 1 renders an optional pulsing `'1'` circle badge without duplicating `<g data-chessmate-arrow>`; follow-up steps (`ply >= 2`) render progressively dimmed numbered arrows (solid dimmed green `#2f9e44` for user moves, dashed dimmed slate `#94a3b8` for opponent replies, numbered circles `2, 3, ...`), isolated across all 6 SVG layers.
- `extension/src/panel.js` & `content.js`: `setMateSequence(seq)` / `getMateSequence()` renders a green-accented `MATE IN X` badge (`[data-chessmate-mate-badge]`) + compact SAN preview line (`[data-chessmate-mate-line]`, cleared on `panel.clear()`, height accounted for in `place()`, MutationObserver-idempotent, preserved across async AI upgrades). `content.js` draws the mate sequence when `mate > 0` (suppressing redundant `planned-threats` while `mate > 0` is active) and clears cleanly on opponent turn, move change, and `#22` inactive states.

## Hint Ladder (issue #43)
- `extension/src/hints.js` (listed in `manifest.json` `web_accessible_resources`): defines `HINT_LEVEL_KEY = 'chessmate.hintLevel'`, `DEFAULT_HINT_LEVEL = 'full'`, and `HINT_LEVELS` (`piece`: `'Piece'`, `principle`: `'Idea'`, `full`: `'Arrow'`). Provides prototype-safe `normalizeHintLevel(v)`, `hintLevelList()`, `loadHintLevel(storage)`, `saveHintLevel(level, storage)`, `formatPieceHint(fen, move)` (`{ heading, from }`, e.g. `"Move your knight"`, `"Castle"`, `"Move your pawn"`, never leaking destination square or SAN, fallback `"Move this piece"`), and `formatPrincipleHint(text, { fen, move } = {})` (redacts algebraic squares, UCI moves, leading move lists, and SAN tokens into 1 crisp sentence `<= 25` words so `Idea` never spoils the move).
- `extension/src/overlay.js`: adds isolated `<g data-chessmate-piece-hint>` layer (`drawPieceHint(boardEl, square, doc, opts)` / `clearPieceHint(boardEl)` + controller methods, tracked in `hasAnyLayer` & `clear()`) rendering an emerald highlight ring on ONLY `move.from` (no arrow, no destination, flip-aware, `pointer-events: none`), isolated across all 6 SVG layers (`arrow`, `marks`, `threats`, `planned-threats`, `mate-seq`, `piece-hint`).
- `extension/src/content.js` & `extension/src/panel.js`: per-level rendering on user's turn:
  - `piece`: renders ONLY `<g data-chessmate-piece-hint>` on `move.from` (clears move arrow, planned-threats, and mate-seq); panel heading shows `formatPieceHint().heading` while hiding the `WHY` body, `PLANTS` line, and `MATE IN X` SAN line.
  - `principle`: clears move arrow, piece-hint, planned-threats, and mate-seq; panel heading shows `"Hint · Idea"` with spoiler-free `formatPrincipleHint(...)` (and `MATE IN X` badge without SAN line if `mate > 0`), hiding `PLANTS`.
  - `full` (default): full move arrow, SAN heading, `WHY`, `PLANTS`, and `MATE IN X` badge + SAN line.
- Live level switches re-render immediately from cached analysis (`displayedSuggestion` + bounded `aiCache`) with zero extra Stockfish or LLM calls, and re-sync the opponent-blunder banner (withholding `: <SAN>` whenever `hintLevel !== 'full' || !hintLevelReady`). Startup uses `hintLevelTouched` + `hintLevelReady` (`typeof storage?.get !== 'function'` bypass for stub storages) to defer rendering until `loadHintLevel(storage)` resolves so stored `piece` or `principle` modes never flash the full arrow or `: <SAN>` banner on load.

