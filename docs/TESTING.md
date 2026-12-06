# Manual testing (owner)

Automated: `cd extension && npm test` (node only; no browser). Everything below is browser-only and was **unverified** in M2/M3/M4 PRs.

## 0. Before you start
1. Clone the repo: `git clone https://github.com/sweetestsj/chessmate.git && cd chessmate`
2. Install Node.js (only needed for the automated tests): `brew install node` (macOS/Homebrew) or download it from https://nodejs.org.
3. Optional sanity check: `cd extension && npm test` (node only, no browser needed).
4. Load the extension in Chrome (details in section 1): `chrome://extensions` -> Developer mode -> **Load unpacked** -> select the **`extension/`** folder (the one containing `manifest.json`), **not** the repo root.

## Getting a Gemini API key (free tier available)
1. Go to https://aistudio.google.com/apikey and sign in with a Google account.
2. Click **Create API key** (pick or create a project) and copy the key.
3. In ChessMate's options page enter:
   - **Provider:** Google Gemini
   - **Endpoint:** leave empty (the built-in Gemini endpoint is used)
   - **Model:** leave empty for the default (`gemini-flash-lite-latest`), or type another Gemini model id
   - **API key:** paste the key, then **Save** (expect "Saved.")
4. Keep the key private; it is stored only in `chrome.storage.local` and sent only to Google in a request header.

Default models when Model is blank: OpenAI `gpt-6-luna`, Anthropic `claude-haiku-5-5`, Gemini `gemini-flash-lite-latest` (a Google alias for the newest Flash-Lite model; pin e.g. `gemini-3.8-flash` if you want a fixed model).

## 1. Load the extension
1. Open `chrome://extensions`, enable **Developer mode** (top right).
2. Click **Load unpacked** and select the repo's `extension/` folder.
3. Confirm ChessMate 0.1.0 appears with no errors. Open **Errors**/**service worker** inspector to watch for problems. After code changes press the reload icon.

## 2. Configure (options page)
1. On the extension card: **Details -> Extension options** (opens a tab).
2. Check the red fair-play notice and green learning-mode notice are always visible.
3. Default state: **Use AI (LLM) for explanations** is **unchecked** (instant engine-backed explanations are used by default) and **Show live-game fair-play warning in widget** is **unchecked** (`chessmate.liveWarning = false`). Saving with no API key succeeds cleanly with `"Saved."` and no missing-key warning.
4. Optional AI opt-in: check **Use AI (LLM) for explanations**, pick a provider, optionally a model (blank = default), paste your API key, **Save**. Expect `"Saved."`.
5. Validation: endpoint `http://example.com` -> "Not saved" with a field error; key with a space -> error; **Use AI** checked with empty key -> saved with a warning that instant engine explanations stay active until a key is added.
6. Custom endpoint (e.g. `https://openrouter.ai/api/v1/chat/completions`): Chrome shows a **permissions prompt** for that single host. Allow -> "Saved."; Deny -> warning that calls will fail. Built-in provider hosts and empty endpoint must NOT prompt.
7. Reload the options page: values persist.

## 3. Verification checklist on chess.com
Use an **unrated** game vs computer or a puzzle/analysis board (don't use engine help in rated games).

Banner (M4) & live-game widget warning option (issue #54)
- [ ] On first visit to an `https://www.chess.com/*` page a red fair-play banner shows at the top.
- [ ] Click **I understand**: it disappears; reload and open another chess.com tab: it stays gone.
- [ ] Clear it again: DevTools -> Application -> Extension storage, or `chrome.storage.local.remove('chessmate.fairplayDismissed')` in the service worker console; banner returns.
- [ ] Banner does not cover/break move buttons badly; nothing is disabled when it shows.
- [ ] **Widget warning off by default (`#liveWarning` unchecked):** on a live human game (`/game/live/<id>` / `/live`), the ChessMate widget renders cleanly with **no** red live-game warning box inside the panel, while the permanent red fair-play reminder remains visible on the Options page.
- [ ] **Widget warning opt-in & live toggle (`#liveWarning` checked):** checking **Show live-game fair-play warning in widget** in Options immediately shows the non-dismissable red warning inside the widget on active live human games (localized in English / 한국어, never on `/play/computer`, `/analysis`, `/puzzles`, lobby/game-over, or when `"I'll play myself"` Self-play mode is active); unchecking immediately removes it without reload or startup flash.

Board parsing (M1/M2)
- [ ] Game vs computer as White and as Black (flipped board): no console errors from ChessMate.
- [ ] Move-list selector (`MOVE_SELECTOR` in `board.js`) finds moves; FEN (see `[ChessMate]` debug logs) matches the position, incl. castling/en passant.

Engine + overlay (M2)
- [ ] Stockfish WASM loads under chess.com's CSP (blob worker; no CSP errors in the page console, `Refused to ...`). If it fails, note the exact error.
- [ ] On your turn an arrow appears on the best move, aligned with squares, on both orientations; not on opponent's turn.
- [ ] Arrow clears/updates after each move; survives board re-render, resize, new game (MutationObserver loop doesn't spin CPU).
- [ ] Clicks on pieces pass through the overlay (pointer-events none).

Panel + Instant Engine / Opt-in LLM (M3 / issue #26)
- [ ] Side panel appears right of the board (or bottom-right if narrow) and renders the move + engine-backed explanation **immediately** alongside the arrow (never flashes `"Thinking…"`).
- [ ] Default (`Use AI` unchecked): source line reads cleanly **`Source: Engine`** (no `"add an API key"` nag), and zero LLM network/messaging calls happen.
- [ ] With `Use AI` checked + valid API key: engine explanation appears immediately on turn, then upgrades smoothly in the background to `Source: AI` (explanation <= 180 chars / <= 25 words; request visible in the service worker Network tab, key only in headers, never in page console).
- [ ] With `Use AI` checked + wrong key / offline: panel keeps the instant engine explanation and updates the source line cleanly without crashing.
- [ ] Rapid moves: stale AI explanations don't overwrite the newer position.
- [ ] Each provider you have a key for (OpenAI, Anthropic, Gemini) works when `Use AI` is enabled.

"Why this move" panel (issue #12 / #26)
- [ ] Heading shows the move in SAN (e.g. `Nf3`, `O-O`, `Qxf7#`), not coordinates; a "Why" label and 1 punchy sentence (<= 25 words) follow.
- [ ] Tactical & positional accuracy (default Engine mode): test positions with checkmate (`Delivers checkmate immediately.`), mate-in-N (`Forces checkmate in N moves.`), knight fork, undefended piece capture, pin/skewer, saving an attacked piece, and quiet opening moves (development/castling/centre space).
- [ ] With `Use AI` checked and a Gemini key: text is 1 crisp, direct sentence (**<= 25 words**, ideally 10–20 words) stating the concrete board effect or chess principle—no generic intros ("This move...", "This follows the principle of..."), no vague filler ("prepare for action"), no markdown, no other moves mentioned.
- [ ] Source line says `Source: AI`; if the call fails it says e.g. `Source: Engine · AI error: HTTP 404 ... · check options` (never shows the key). If `Use AI` is checked with no key it says `Source: Engine · no API key · add an API key in options`.
- [ ] Placement on the play-bots page: panel sits beside the board in the free area of the right column (below the bot chat bubble/"Play Bots" header, around/below the move list, above the bottom buttons). It does NOT cover the chat bubble, header, move list, or buttons. Check at a few window widths/zoom levels; when too narrow it moves to the bottom-right corner, never over the board.
- [ ] Collapse button (–/+) hides/shows the text; the rest of the page stays clickable (clicks pass through the panel except the button/link).
- [ ] Verify the Gemini default model (`gemini-flash-lite-latest`, `thinkingLevel: low`) responds when `Use AI` is enabled; a custom model name in options works.

## Troubleshooting Gemini (HTTP 404 / empty answers)
Models get retired (e.g. `gemini-2.5-flash` now returns 404 "no longer available to new users"). Check what **your** key can use. Replace `PASTE_REAL_KEY_HERE` with your key (don't paste it into issues or chat):
```bash
# list models your key can call generateContent on
curl -s -H "x-goog-api-key: PASTE_REAL_KEY_HERE" "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200" \
  | jq -r '.models[] | select(.supportedGenerationMethods | index("generateContent")) | .name'

# test one model exactly as ChessMate calls it (Gemini 3.x: thinkingLevel low; 3.8 Flash rejects "minimal")
curl -s -H "x-goog-api-key: PASTE_REAL_KEY_HERE" -H "content-type: application/json" \
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent" \
  -d '{"contents":[{"role":"user","parts":[{"text":"Say hi in 5 words."}]}],"generationConfig":{"maxOutputTokens":1024,"thinkingConfig":{"thinkingLevel":"low"}}}' | jq .
```
Then put a listed model id in options -> Model. A 404 shows the provider's message in the panel's source line. Empty answers (`empty response (MAX_TOKENS)`) mean hidden thinking ate the output budget.

Always-reachable Control Bar + 6-Vibe selector (issues #16, #35, #55, #67, #76)
- [ ] A compact ChessMate control bar (`CHESSMATE` header + status badge + collapse `–/+` button + `Play mode` title label above 6 Vibe pills: **Orthodox | Defensive | Aggressive | Chaotic | Gimmicky | Dominate** in a symmetric 3×2 grid inside 260px with 0px extra height) is reachable whenever a chess.com board is present — including pre-game lobby, bot-picker, opponent's turn, and game-over states. Default after a fresh install is **Orthodox**, and any legacy stored `'solid'` preference migrates automatically to **Defensive**.
- [ ] **Pre-game / inactive state (`Ready`):** switching Vibes works and persists to `chessmate.mode` in `chrome.storage.local`, while Stockfish worker load, engine search, LLM calls, arrows, blunder marks, live-game warning, and move/Why body remain **strictly zero/hidden**, and the bar does NOT cover `Start Game`, bot **Choose**, or **Rematch** controls.
- [ ] **Opponent's turn (`Waiting for opponent…`):** move heading, `Why` body, and best-move arrow hide cleanly while the compact Vibe bar (and any active `Your blunder` banner / live-game warning) stays visible; clicking a Vibe persists immediately without triggering engine/LLM work.
- [ ] **Orthodox:** arrow + heading show Stockfish's top move.
- [ ] **Defensive / Aggressive / Chaotic / Gimmicky / Dominate:** arrow, SAN heading, and 1-sentence `Why` text match the chosen vibe within soundness guardrails (`<= 50 cp` loss for Defensive/Aggressive/Gimmicky/Dominate in close positions, `<= 65 cp` loss for Chaotic, never crossing `+-300 cp` decisive boundary or dropping forced mate):
  - **Defensive (`수비적`):** merges Defensive & Solid heuristics — favors castling, rescuing/defending attacked pieces, prophylaxis (`a3`/`h3`), king shelter, safe minor development, central control, and low-risk simplifications when ahead/equal (`topEvalCp >= -30`).
  - **Aggressive:** favors checks, captures, pawn breaks/storms, direct threats, and king-zone attacks.
  - **Chaotic (`혼돈`):** favors simultaneous tactical threats (multi-target attacks, forks, pins/skewers, checks/discovered checks, planted mates, king-ring attacks, and sharp pawn tension) while penalizing dull equal queen trades (`<= 65 cp` soundness budget).
  - **Gimmicky:** favors sound offbeat moves (flank pawns, knight hops/rim, fianchetto, rook lifts).
  - **Dominate (`압도`):** maximizes material advantage and promotes pawns to Queens (`promotion === 'q'`, strictly beating non-promoting pawn captures), advances passed / friendly pawns, and makes safe positive-SEE captures/blocker clears; when comfortably winning (`>= +350 cp`, `>= +300 cp` on immediate mate, or `mate > 0`) and either enemy non-king pieces or friendly pawns remain (`hasDominationTargets`), never recommends immediate checkmate (`mate === 1`) whenever any safe non-mating, non-stalemating move preserves a comfortable winning margin, in strict priority order: **Queen promotion > safe positive-SEE enemy capture > safe friendly pawn push > safe winning non-mating move** (`>= +300 cp` or `mate >= 2`, falling back to safe non-mating piece moves via `legalMoves` even when `myMaterialDiff < 5` or `lines.length === 1` if no promo/capture/pawn-push passes, while guarding against stalemates, opponent promotions/checks/mates, hanging pieces / `worstCaseMatDiff < 3`, 50-move draws, and drops below `+300 cp`), sets `suppressMate: true` whenever avoiding mate with targets remaining so `MATE IN X` / dimmed mate arrows / `"Forced mate in the position"` stay hidden, and still delivers checkmate once only a lone enemy king and 0 friendly pawns remain (`!hasDominationTargets`), `legal.length === 1`, or all non-mates throw away the win. Also suppresses user-move mate-skipping / `>= +300 cp` edge-keeping blunder banners & marks (`??`/`?`/`missed forced mate`) in Dominate mode while still catching stalemates (including terminal `legalMoves === 0`), `< +300 cp` collapses, opponent blunders, and mate-skips in Orthodox/other modes.
- [ ] **Same-turn Play mode switching & `MultiPV=10` re-evaluation (issue #72):** clicking any Play mode on your turn re-renders immediately at `0 ms` from cached lines (no `"Thinking…"` delay; instant engine `Why` updates synchronously, AI reloads in background only if `Use AI` is enabled), overrides any active Opening Book suggestion for the remainder of that turn (`bookOverrideKey`, automatically resetting on the next move/turn, game end, or explicit `Opening` selection), and—when switching to a non-`Orthodox` mode (`Defensive` / `Aggressive` / `Chaotic` / `Gimmicky` / `Dominate`) on a position not yet searched at `MultiPV=10` with more legal moves remaining—automatically upgrades the search via a cancellable `MultiPV=10 / 1000 ms` pass and updates the arrow, SAN heading, `WHY`, `PLANTS`, and `MATE IN X` if a better-fitting sound move exists in ranks 6–10. Switching back to `Orthodox` or clicking another Play mode on the same turn reuses the `MultiPV=10` cache with **0** extra Stockfish calls, while moving a piece, ending the game, switching coaching modes, or clicking pre-game / opponent's turn / `Disabled` / `Post-game` cancels/keeps `0` extra Stockfish calls.
- [ ] When no sound vibe-matching alternative exists (forced mate without domination targets in `Dominate`, forced mate in non-`Dominate` modes, single legal move, or alternatives exceed soundness bounds), the panel falls back to Stockfish rank-1 plus a concise fallback note (`"... showing the best move"`).
- [ ] Reload the page / restart the browser: the chosen Vibe persists (`chessmate.mode`), and a second chess.com tab syncs automatically.
- [ ] Panel clicks: Vibe pills, Opening `<select>`, and collapse/options controls are clickable (`pointer-events: auto`), while the rest of the container lets clicks pass through to chess.com (`pointer-events: none`).

Opening pattern selector (issue #37, auto-hide #44)
- [ ] The compact `Opening` `<select>` row sits cleanly inside the `260px` control bar (grouped into `Any (Engine)`, `White` openings/gambits, and `Black` defenses/gambits), hides cleanly when the bar is collapsed, and persists to `chessmate.opening` across reloads and tabs.
- [ ] **Pre-game / inactive state (`Ready`):** picking an opening (e.g. `Italian Game` or `Sicilian Defense`) persists immediately while Stockfish, LLM calls, arrows, and blunder marks remain strictly zero/hidden.
- [ ] **In-book moves:** when playing the matching color and position (including transpositions like `1. e4 Nc6 2. Nf3 e5`), ChessMate draws the book move arrow, displays the SAN heading + `Book · <Opening Name>` badge + `<= 25`-word opening plan, and shows `Source: Opening Book` (zero LLM calls even with `Use AI` enabled).
- [ ] **Instant live switching:** switching between `Any (Engine)` and a matching opening on your turn re-renders immediately from cached analysis with zero extra engine searches.
- [ ] **Fallbacks & priorities:** out-of-book lines, opposite color openings, tactical/mate overrides (`mate > 0` or `> 150 cp` book loss), and active opponent-blunder captures override/fall back seamlessly to Stockfish/Vibe (or the emphasised blunder capture).
- [ ] **Auto-hide past opening phase (#44):** `Opening` stays visible pre-game/lobby/game-over, during moves 1–5 (`movesCount < 10`), and on deeper in-book lines (e.g. Fried Liver move 6), automatically hides once past move 5 and out of book (or with `< 24` pieces in an endgame) on both turns with tight panel positioning, and re-shows cleanly on game over, lobby return, or a new game.
- [ ] **Secondary controls auto-fold & `–/+` toggle (M5.3 / issue #56):**
  - Pre-game/lobby and during the opening phase (moves 1–5 or in-book), secondary rows below `Play mode` (`Opening`, `Hint`, `"I'll play myself"`) start expanded with a compact `–` toggle button beside `Play mode` (`aria-expanded="true"`, localized EN/KO tooltip).
  - Once past move 5 and out of book (`!isOpeningPhase(fen, moves.length)`, or `< 24` pieces), secondary rows automatically fold (`+`, `aria-expanded="false"`) while keeping `Play mode` (`–/+` toggle + 6 Play mode pills) visible and compact.
  - Clicking `–` / `+` manually toggles secondary controls (`+` unfolds `Hint` and `"I'll play myself"` while keeping `Opening` hidden past the opening phase) and remembers your manual choice for the rest of that game without snapping back on subsequent moves.
  - In `"I'll play myself"` (`Self-play`) mode, the `"I'll play myself"` toggle pill remains reachable regardless of fold state.
  - On game over (`neg:game-over`), lobby return, or starting a new game, the manual override resets and the **full box** (`Play mode` + `Opening` + `Hint` + `"I'll play myself"`) expands automatically.

Opponent threat indicator (issue #39)
- [ ] **0ms detection on your turn:** when the opponent threatens mate-in-1 (e.g. Scholar's mate `Qh5` eyeing `f7`), an active fork, an undefended piece/pawn, a lower-value-attacker winning capture, or has you in check, dashed crimson (`#ef4444`) arrow(s) + target ring appear on the board alongside a compact 1-line `THREAT` callout in the panel **immediately** (before Stockfish finishes).
- [ ] **No overlap / coexistence:** threat arrows render on an isolated `<g data-chessmate-threats>` layer (thinner, dashed red) that coexists cleanly with the primary green best-move arrow and blunder marks without clobbering them, on both normal and flipped boards, with `pointer-events: none`.
- [ ] **Zero false spam:** normal starting/opening moves (`1. e4 e5 2. Nf3 Nc6`), defended equal/losing trades (`Bb5` vs defended `Nc6`, `Bc4` eyeing king-defended `f7`), and pinned opponent pieces trigger **no** threat alerts.
- [ ] **Turn & inactive gating (#22):** threats clear immediately on the opponent's turn and remain strictly off in the lobby, bot-picker, and game-over states.
- [ ] **Options toggle:** `Opponent threat alerts` in Options defaults **ON** (`chessmate.threatAlerts`), persists across reloads, and toggling it **OFF** immediately removes active threat arrows and the panel `THREAT` callout on open chess.com tabs.

Threat planner (issue #27)
- [ ] **Planted follow-up threats on board & panel:** when the suggested move sets up a concrete future threat (e.g. `Qh5` planting `Qxf7#`, a knight jump planting a fork or attacking an undefended piece, or a discovered attack unblocking a bishop/rook), dashed violet (`#a855f7`) arrow(s) + dotted violet diamond target marker(s) render alongside the green primary arrow and a compact 1-line violet `PLANTS` callout in the panel (`<= 2` threats).
- [ ] **No clutter / checkmate suppression:** immediate checkmate moves, quiet moves with no concrete threat, pre-existing unrelated attacks, and equal/losing trades against defended pieces show **no** violet arrows or `PLANTS` callout.
- [ ] **Instant Vibe / Opening updates:** switching Vibe or Opening updates the violet planned-threat arrow(s) and `PLANTS` callout immediately for the newly displayed move without re-running Stockfish.
- [ ] **Layer isolation, orientation & gating:** `<g data-chessmate-planned-threats>` coexists cleanly with `<g data-chessmate-arrow>`, `<g data-chessmate-threats>`, `<g data-chessmate-marks>`, and `<g data-chessmate-mate-seq>` on both White and Black (flipped) boards with `pointer-events: none`, and clears on opponent's turn and inactive `#22` states (lobby, bot-picker, game over).
- [ ] **Options toggle:** `Threat planner (show planted future threats)` in Options defaults **ON** (`chessmate.threatPlanner`), persists across reloads (no startup flash when stored `false`), and toggling it **OFF** immediately clears the violet layer and `PLANTS` callout on open chess.com tabs.

Mate-in-X visuals (issue #28)
- [ ] **Confirmed forced mate detection (`mate > 0`):** when Stockfish finds a forced mate in 1, 2, 3, ..., the panel displays a crisp green `MATE IN X` badge alongside the compact SAN preview line (e.g. `1. Qxd8+ Qxd8 2. Re8+ Qxe8 3. Rxe8#`), preserved across background AI rationale upgrades.
- [ ] **Dimmed numbered board sequence:** `<g data-chessmate-mate-seq>` draws an optional `1` badge on the bright primary move arrow plus progressively dimmed numbered follow-up arrows (`ply >= 2`, e.g. `0.55 -> 0.42 -> 0.32 -> 0.24`, capped up to 7 plies): dimmed green solid arrows for your moves and dimmed slate dashed arrows for opponent replies.
- [ ] **Redundant callout suppression:** while `mate > 0` is active, redundant violet `planned-threats` arrows and the `PLANTS` panel callout are suppressed cleanly (re-enabling automatically on subsequent non-mate moves).
- [ ] **Orientation, reduced motion, 5-layer isolation & gating:** works on both White and flipped Black boards with `pointer-events: none`, suppresses SMIL pulse animations under OS `prefers-reduced-motion`, coexists with `<g data-chessmate-arrow>`, `<g data-chessmate-marks>`, `<g data-chessmate-threats>`, and `<g data-chessmate-planned-threats>`, and clears cleanly on opponent's turn, move change, or inactive `#22` game-over/lobby states.

Multi-turn tactical gain sequences (M7.9 / issue #83)
- [ ] **Validated 3–5 ply material-gain detection (`gain >= +2`, non-mate):** on sharp multi-turn tactics (forks, deflections, discovered attacks/checks, winning exchanges, promotions settling at `>= +2` material points across 3–5 PV plies), the panel displays a compact amber `TACTIC +X` (`전술 +X` in KO, tooltip-synced per `#80`, preserved across async AI upgrades) badge + SAN preview line alongside `<g data-chessmate-tactic-seq>`. Quiet opening moves, 1-ply simple captures, equal trades, immediate recaptures, and negative horizon mirages never trigger `TACTIC +X`.
- [ ] **Distinct amber visual scheme (different from Mate-in-X):** step 1 draws a rounded amber square `1` marker (`data-chessmate-tactic-marker="1"`, `#d97706`, pulsing gently unless `prefers-reduced-motion`) over the primary arrow without duplicating it; follow-up steps render progressively dimmed (`0.55 -> 0.42 -> 0.32 -> 0.24`) solid amber/gold user arrows (`#f59e0b`) and dashed slate opponent reply arrows (`#94a3b8`) with rounded square badges (`2, 3, ...`) on an isolated 7th SVG layer (`pointer-events: none`, flip-aware).
- [ ] **Precedence, Hint Ladder, Coaching modes & EN/KO:** `MATE IN X` (`mate > 0`) always takes precedence over `TACTIC +X`; when a full tactical sequence is displayed, redundant violet `planned-threats` and `PLANTS` are suppressed (restoring cleanly on subsequent non-tactic turns). Displays ONLY in `full` hint level (`Arrow`) — never leaking lines in `Piece` or `Idea` (`principle`), hidden pre-move in `Point coaching` (revealed on clicking `Hint next move`), strictly hidden in `Post-game` / `Disabled` and `#22` lobby/game-over states, and updates live on `EN <-> 한국어` toggle with **0** extra Stockfish calls (`test/tactic.test.js`).

Hint Ladder (issue #43)
- [ ] **3-pill `Hint` radiogroup in compact bar (`Piece | Idea | Arrow`):** fits cleanly in the 260px panel bar with `pointer-events: auto`, survives chess.com DOM re-renders (MO-idempotent), and remains selectable pre-game and on opponent's turn while strictly preserving `#22` gating (zero Stockfish/LLM/overlay when inactive).
- [ ] **`Piece` level (`Move your knight` / `Castle` / `Move your pawn`):** highlights ONLY the origin square (`<g data-chessmate-piece-hint>`) on the board (no arrow, no destination, flip-aware), sets panel heading without leaking destination squares or SAN, and hides the `WHY` body, `PLANTS` line, and `MATE IN X` SAN line.
- [ ] **`Idea` level (`Hint · Idea`):** clears both the move arrow and origin ring (`<g data-chessmate-arrow>`, `<g data-chessmate-piece-hint>`, `<g data-chessmate-planned-threats>`, `<g data-chessmate-mate-seq>`), renders spoiler-free strategic guidance (`formatPrincipleHint`, <= 25 words, 1 sentence, redacted square/SAN tokens, works for both Engine/AI and Opening Book), shows the `MATE IN X` badge without the SAN line when `mate > 0`, and hides `PLANTS`.
- [ ] **`Arrow` level (`full`, default):** restores full overlay arrow, SAN heading, `WHY` explanation, `PLANTS` callout, and `MATE IN X` badge + SAN line.
- [ ] **Zero-recompute switching, persistence & anti-flash startup:** toggling `Piece -> Idea -> Arrow -> Piece` on a turn re-renders immediately from cached analysis with zero extra Stockfish/LLM calls, persists via `chessmate.hintLevel` across page reloads and `storage.onChanged`, and never flashes the full arrow on load when `Piece` or `Idea` is stored.

Post-game 3-moment recap (issue #50)
- [ ] **Real game over (`>= 2` scored user moves):** when a played game finishes (checkmate, resignation, draw, timeout — `neg:game-over`), the panel expands a compact `POST-GAME RECAP` card showing accuracy % + estimated rating pill (`~Elo`) and up to 3 concise turning points (**Biggest blunder**, **Missed opportunity**, **Best move**, `<= 20` words each), positioned clear of chess.com's game-over modal.
- [ ] **Fail-closed post-game invariant (`#22`):** after game over, zero Stockfish searches, zero LLM calls, zero board arrows/blunder marks, and zero live warnings run — the recap is computed purely from in-game evaluations already recorded.
- [ ] **No fake recaps on aborts / lobby:** 0-move / 1-move aborts (`< 2` scored user moves) and direct navigation back to the lobby show NO recap card.
- [ ] **Dismiss & reset:** clicking `×` dismisses the recap card immediately (`pointer-events: auto`), and starting a rematch/new game or clearing game-over back to the lobby clears the recap and resets the move recorder.

"I'll play myself" — Post-game feedback mode (issue #29, M6.2 / #61)
- [ ] **Toggle & persistence:** select **Post-game feedback** (`경기 후 피드백`) in the panel's top-level `Coaching` `<select>` (`pointer-events: auto`) or Options (`#coachingMode`, `chessmate.coachingMode`, backwards-compatibly migrating legacy `chessmate.feedbackMode: true` -> `'post_game'`), surviving reloads and syncing across tabs via `storage.onChanged` with zero startup flash.
- [ ] **Strict zero live help during active play:** while enabled during a game (including live rated games), status reads **`Post-game · Recording`** (`경기 후 피드백 · 기록 중`), Play mode/Opening/Hint rows hide cleanly (keeping the top-level selector reachable), and **zero** Stockfish workers load, **zero** arrows/piece hints/threats/planned threats/mate sequences/blunder marks appear, **zero** live-game fair-play red warnings or banners show, and **zero** LLM calls occur.
- [ ] **Post-game Stockfish + optional Gemini coaching:** when a played game (`>= 2` user moves) ends (`neg:game-over`), the card shows **`Analyzing game…`** progress, sequentially evaluates unique FENs (`<= N+1` calls, max 80 plies), and renders **`POST-GAME FEEDBACK`** with accuracy `%`, perceived rating (`~XXXX`), 1-sentence deterministic coaching takeaway (upgraded to 1–2 concise sentences via Gemini if `Use AI` + API key are enabled), and up to 3 turning points.
- [ ] **Abort, lobby & mid-analysis cancel:** `< 2`-move aborts and lobby/direct navigation show NO feedback card; clicking `×`, starting a new game, or switching Coaching mode mid-analysis cancels Stockfish immediately and leaves no stale card.

Top-level Coaching Mode selector (M6.2 / issue #61)
- [ ] **Always-accessible `<select>` under header:** compact `Coaching` / `코칭 모드` `<select>` (`Full overlay` | `Point coaching` | `Post-game feedback` | `Disabled`) renders directly under the panel header (`[data-chessmate-coaching-row]`) across all modes and stays reachable when secondary controls fold (`–`/`+`), with matching `#coachingMode` `<select>` in Options (`chessmate.coachingMode`, EN & KO).
- [ ] **`Full overlay` (default):** full existing behavior (`Play mode`, `Opening`, `Hint`, `–/+` auto-fold, live Stockfish/arrows/hints/threats/blunders/recap).
- [ ] **`Point coaching` (M6.3):** independent play with zero pre-move assistance (`WHY`, arrows, piece hints, threats, planned threats, mate-in-X, LLM) + per-move Stockfish feedback after every user & opponent move (`Ok` / `Soft blunder` / `Blunder`) and post-game 3-moment recap.
- [ ] **`Post-game feedback`:** exact zero-live-assistance recording + post-game Stockfish/Gemini review flow (`Post-game · Recording` / `Post-game · Ready`).
- [ ] **`Disabled`:** strictly **0** Stockfish worker loads/searches, **0** overlays/arrows/hints/threats/blunders, **0** LLM calls, **0** live warnings/banners, and **0** post-game analysis/recap; hides move heading, `WHY`, `Play mode`, `Opening`, `Hint`, `–/+`, threats, banners, and recap, leaving ONLY header + Coaching `<select>` + `Disabled` (`꺼짐`) status. Switching to `Disabled` mid-game or mid-post-game immediately stops the worker and clears everything.
- [ ] **Anti-flash & migration:** legacy `chessmate.feedbackMode: true` migrates to `'post_game'`; deferred startup storage prevents live arrows/warnings from flashing before `coachingModeReady` resolves; `storage.onChanged` ignores stale `feedbackMode: false` clobber when `coachingMode` is updated simultaneously.

Point coaching (M6.3 / issue #62)
- [ ] **Independent play before a move:** in `Point coaching` (`포인트 코칭`), play `0` suggestion arrows, `0` piece hints, `0` `WHY` text/heading, `0` opponent threats, `0` planned threats, `0` mate-in-X overlays, `0` live LLM calls, and keep `Play mode` / `Opening` / `Hint` / `–/+` hidden; Stockfish only runs `multipv: 1` for move evaluation.
- [ ] **Every move judged starting on Move 1:** baseline FEN warms at game start (both normal and flipped orientation, and when `blunderReady` resolves asynchronously); every user and opponent move emits feedback:
  - Okay / inaccuracy move -> calm emerald `'ok'` banner (`✓ Okay move (<SAN>)` / `✓ Opponent played okay (<SAN>)` and KO equivalents) with **0** board marks (and immediately clears any previous move's board mark).
  - Soft blunder -> `?` amber dashed (user) / `?!` teal dashed (opp) board mark + matching amber/teal banner.
  - Hard blunder -> `??` red circle (user) / `!` gold-green diamond (opp) board mark + matching red/green banner.
  - Opponent blunders/slips withhold `: <SAN>` so the user finds the punish independently.
- [ ] **Live transitions, language toggle & recap:** `EN <-> 한국어` immediately re-renders active `ok` / `soft_blunder` / `blunder` banners with **0** extra Stockfish calls; `point -> full` clears `'ok'`, reveals `: <SAN>`, and starts full suggestions; `full -> point` strips all pre-move overlays/`WHY` and hides `: <SAN>`; `point -> disabled` / `point -> post_game` stops Stockfish and clears all banners/marks; `neg:game-over` shows the post-game 3-moment recap using recorded evaluations.
- [ ] **One-shot `'Hint next move'` button (`다음 수 힌트`, issue #66):**
  - Compact action button (`[data-chessmate-point-hint]`) shows **only** in `Point coaching` during an active game on the user's turn while expanded and unrevealed; hidden pre-game, collapsed, opponent's turn, game-over, and in `Full overlay` / `Post-game only` / `Disabled`.
  - Before click, `Point coaching` remains 100% independent (`0` arrows, `0` threats/planned-threats/mate-seq/`WHY`, `0` `MultiPV=5`, `0` LLM calls).
  - Clicking triggers high-priority Stockfish (`MultiPV=5`), enters disabled `'Analyzing…'` / `'분석 중…'` loading state (ignoring double-clicks), renders **full guidance** (arrow, SAN heading, `WHY` + optional AI, opponent `THREAT`, planned `PLANTS`, `MATE IN X` sequence, `: <SAN>` reveal on active opponent blunder/slip), and hides the button for the rest of that turn.
  - Playing a move, opponent turn, game-over, or mode switch clears/cancels active or in-flight hints cleanly (discarding stale responses) and restores the button on the next user turn; live `EN <-> 한국어` toggle re-renders active one-shot hints with `0` extra Stockfish calls, and switching Play mode while a one-shot hint is revealed re-renders at `0 ms` and runs the cancellable `MultiPV=10` upgrade search if not yet cached.

Alternative move appraisal (M7.2 / issue #75)
- [ ] **Exact recommended move:** playing the active recommended move (`playedUci === recommendedUci`, whether Orthodox, non-Orthodox Vibe, or Opening Book) produces **0** alternative-appraisal banner and **0** board marks.
- [ ] **Alternative in Full overlay mode (`blunderAlerts` on):**
  - Equal / strong alternative (`classification === null`) -> calm green `'alt_good'` banner (`✓ Alternative (<SAN>): strong choice — on par with <bestSAN>!` / KO `✓ 대안 수 (<SAN>): 좋은 선택 — <bestSAN>에 버금가는 수입니다!`) comparing against the exact recommended `<bestSAN>` shown on that turn, with **0** board marks.
  - Small inaccuracy (`inaccuracy`) -> calm slate-blue `'alt_inaccuracy'` banner (`💡 Alternative (<SAN>): playable, slightly less accurate than <bestSAN>.` / KO `💡 대안 수 (<SAN>): 둘 만한 수이지만 <bestSan>보다 정확도가 약간 떨어집니다.`) with **0** board marks.
  - Soft blunder (`soft_blunder`) / hard blunder (`blunder`) -> existing amber `?` / red `??` blunder banner & mark (no alt banner).
- [ ] **Engine efficiency & timing:** moves inside cached MultiPV top 5/10 reuse cached evaluation (**0** extra Stockfish calls); moves outside top 5/10 schedule a single `priority: 'low'` evaluation that tolerates normal fast opponent replies while discarding stale results once the user moves again or an opponent blunder takes priority. Appraisals remain visible across one opponent reply and clear immediately on the user's next turn move or any blunder.
- [ ] **Localization, modes & layout:** `EN <-> 한국어` updates active appraisal banners live with **0** extra Stockfish calls (`MutationObserver`-idempotent); panel placement `place()` accounts for banner height cleanly; `point`, `post_game`, `disabled`, and `blunderAlerts: false` never emit or display Full-overlay alternative appraisals, and leaving `'full'` clears active appraisal state cleanly.

Eval bar (M7.4 / issue #77)
- [ ] **Sleek outer-edge bar & zero extra engine calls:** a thin (`9 px`) vertical White/Black evaluation bar (`[data-chessmate-evalbar]`, `pointer-events: none`) renders cleanly along the left (or right fallback) outer edge of the board, updating purely from Stockfish's already-cached evaluation (`0` extra engine calls), with a compact White-POV label (`+1.4`, `-0.8`, `0.0`, `M3`, `-M2`) anchored on the winning side and smooth `height` transitions respecting `prefers-reduced-motion`.
- [ ] **Flip-aware orientation:** the player's side is always at the bottom (`orient === 'w'` -> White bottom / Black top; `orient === 'b'` -> Black bottom / White top), flipping immediately when the board flips with `0` extra Stockfish calls.
- [ ] **#22 & coaching mode gating:** strictly hidden in `#22` inactive states (lobby, bot-picker, game over) and in `disabled` and `post_game` (zero-live-help) coaching modes; updates cleanly in `full` and `point` coaching modes.
- [ ] **Options toggle & anti-flash:** `Show eval bar` (`평가 막대 표시`) in Options defaults **ON** (`chessmate.evalBar`), localizes in EN & KO, persists across reloads, syncs live across tabs via `storage.onChanged`, and never flashes on startup when stored `false`.

Draggable widget header (M7.5 / issue #78)
- [ ] **Pointer/mouse drag & button exclusion:** dragging the `CHESSMATE` header (`[data-chessmate-header]`, `cursor: grab` / `grabbing`, ignoring clicks on `EN | 한국어` and collapse `–/+`) smoothly repositions the widget within viewport bounds (`clampPanelPos`) so it can never be dragged off-screen, while keeping empty widget padding pass-through (`pointer-events: none` on root).
- [ ] **Persistence & cross-tab sync:** custom position saves to `chessmate.panelPos` (`{ left, top }`) in `chrome.storage.local`, restores on reload, and syncs live across tabs via `storage.onChanged`.
- [ ] **Double-click reset & resize safety:** double-clicking the header (outside header buttons; localized EN/KO tooltip) clears `chessmate.panelPos` and snaps immediately back to smart auto-placement (`choosePanelPosition`); shrinking/resizing the browser window re-clamps the widget safely inside the viewport with zero MutationObserver runaway.

1-Click Copy FEN & Analysis ↗ on Post-Game moments (M7.6 / issue #79, #92)
- [ ] **Post-Game Recap & Feedback actions:** every turning-point moment in both `POST-GAME RECAP` and `POST-GAME FEEDBACK` carries `fenBefore` and renders `[Copy FEN]` (`FEN 복사`) first with `[Analysis ↗]` (`분석 ↗`, linking to `https://www.chess.com/analysis?fen=<encoded>`, `target="_blank"`, `rel="noopener noreferrer"`, localized new-tab tooltip) right next to it (`pointer-events: auto`, height accounted in `place()`).
- [ ] **Safe clipboard write & confirmation:** clicking `Copy FEN` copies `fenBefore` cleanly (using `navigator.clipboard.writeText` with `<textarea>` + `execCommand('copy')` fallback), displays brief `Copied!` / `복사됨!` feedback, restores automatically, and triggers **0** extra Stockfish/LLM calls.

Hover tooltips for truncated widget text (M7.7 / issue #80)
- [ ] **Full-text tooltips across all widget elements:** hovering over any truncatable or hoverable element — header status badge, Opening book badge (`Book · …`), move heading, `WHY` / note / source line, `Play mode` / `Opening` / `Hint` selectors & labels, `THREAT` / `PLANTS` callouts (including `(+N more)` details), `MATE IN X` SAN line, blunder/appraisal/ok banners, fair-play warning, and recap/feedback lines — reveals the full untruncated text via `title` (`pointer-events: auto` on text nodes without breaking header drag or board pass-through).
- [ ] **Dynamic updates, clearing & MO idempotency:** `title` attributes update live on `EN <-> 한국어` switches, clear cleanly when text is empty/hidden/collapsed, and trigger **0** extra MutationObserver mutations on repeated renders.

Language toggle — English / Korean (한국어, issue #46)
- [ ] **Header `EN | 한국어` toggle & 0px bar height:** compact `EN | 한국어` button sits beside `–` in the panel header with **0px** added vertical bar height (`pointer-events: auto`), and `#lang` `<select>` sits in Options (`chessmate.lang`, default `en`).
- [ ] **Live re-render with zero extra engine calls:** toggling `EN | 한국어` mid-turn updates panel headers/status (`Ready`/`준비됨`, `Waiting for opponent…`/`상대 수 대기 중…`), `Play mode`/`플레이 모드` label + 6 Play mode vibes (`정석`, `수비적`, `공격적`, `혼돈`, `변칙`, `압도`), Hint Ladder (`기물`, `아이디어`, `화살표`), 14 Opening labels & book plans, `"I'll play myself"` (`혼자 두기`), instant engine explanations (`이유` / `출처: 엔진`), `THREAT`/`위협`, `PLANTS`/`노림수`, `MATE IN X`/`X수 메이트`, blunder banners, and post-game recap/feedback **immediately** with zero extra Stockfish calls, syncing across tabs via `storage.onChanged`.
- [ ] **Gate & AI language:** pre-game `#22` fail-closed gate and `feedbackMode` zero-live-help hold identically in Korean; optional LLM prompts (`useAi`) instruct concise Korean replies while preserving SAN notation.

Blunder detector (issue #18, tuned #33, soft blunders M6.1 / #60)
Safe way to test: play an **unrated** game vs a chess.com bot (Computer) and *deliberately* hang a piece (~3+ pawns) for hard blunders or drop ~1.5 pawns / an exchange for soft blunders (e.g. as White 1.d4 d5 2.Nf3 Nf6 3.Bf4 c5 4.e3 Nc6 5.c3 Qb6 6.Bd3?! leaving b2 poisoned). To see opponent blunders, play a weak bot (Beginner/Easy) and watch for both major piece drops and ~1.5-pawn tactical/strategic slips. Do not use this in rated games.
- [ ] Tuned thresholds (`blunder.js`): win-probability drop cut-offs are **7% inaccuracy / 12% soft blunder (`soft_blunder`) / 20% hard blunder (`blunder`)** (under Lichess logistic `k = 0.00368208`), PLUS centipawn-loss triggers: hard blunder (`lossCp >= 200`, `drop >= 10%`, post-move eval `< +400 cp`) and soft blunder (`SOFT_BLUNDER_CP = 110`, `drop >= 8%`, post-move eval `< +450 cp`) so ~1–2 pawn tactical/strategic slips are caught without false alarms on quiet ~20–60 cp opening moves. Already-decided positions (`>= +700 cp` or `<= -700 cp` both before and after) remain suppressed.
- [ ] Options page has "Blunder alerts" (checkbox, **on** by default); toggling persists across reload and takes effect immediately on open chess.com tabs (marks/banner disappear when switched off).
- [ ] **Your hard blunder (A)**: after you hang a minor piece, rook, or queen (or allow/miss mate and lose material) the destination square of your move gets a red/orange tinted square with a solid border, a round red badge with `??`, it flashes and the badge shakes; the panel shows a red solid banner with a warning sign and concise tactical reason (e.g. `"Blunder: you lost ~8.4 pawns, better was Nc6 — hung your queen on g5"`, `"Blunder: allows mate in 2, better was Kg1"`, or `"Blunder: missed forced mate, better was Qxd8#"`). Banner stays while the opponent replies, disappears when you move again. Marks fade after ~8 s.
- [ ] **Your soft blunder (A-soft)**: after you lose ~1–2 pawns or an exchange/strategic edge, the destination square gets an amber tinted square with a dashed amber border and a round amber `?` badge (gentle fade-in, no aggressive shake); the panel shows an amber dashed `⚠` banner (`Soft blunder: lost ~X pawns, better was <SAN>` / KO `경미한 실수: ~X 폰 손실, 최선수는 <SAN>`, appending concrete tactical causes like `— allows a fork` / `— allows a pin` / `— loses the exchange` when applicable).
- [ ] **Opponent hard blunder (B)**: after the bot hangs a bishop/knight/queen (even on a fast reply after you played a move outside Stockfish's top-5), its destination square gets a gold-tinted square with a green target ring and a green diamond badge with `!`, glow pulse; the panel shows a green dashed banner with a target icon and concise cause (e.g. `"Opponent blundered! Take the gain: Bxg5 — left their queen undefended"`, or `"Opponent blundered! Find the winning move — left their queen undefended"` when `revealMove: false`); the best-move arrow is thicker, gold-outlined and pulses, and forces the Orthodox best move even in non-Orthodox Vibes.
- [ ] **Opponent soft blunder (B-soft)**: after the bot makes a ~1–2 pawn tactical/strategic slip, its destination square gets a soft teal tinted square with a dashed teal ring and a teal diamond `?!` badge (subtle pulse); the panel shows a teal dashed `⚡` banner (`Opponent slipped! Press the edge: <SAN> — <reason>` / KO `상대 실수! 이점을 잡으세요: <SAN> — <reason>`, respecting Hint Ladder / `Point coaching` `revealMove` redaction with zero target square or SAN spoilers) **without** forcing the giant pulsing gold-outlined arrow or overriding your active Vibe/Opening.

Concise blunder explanations (M7.8 / issue #81)
- [ ] **Deterministic 0ms "why it's a blunder" reasons:** both hard and soft blunder banners (for **both** user and opponent) explain *why* in `<= 12` words (`allows mate in N` / `N수 메이트 허용`, `missed forced mate` / `메이트 기회 놓침`, `hung your queen on g5` / `left their queen undefended` / `퀸을 무방비로 노출`, `allows a fork` / `포크 허용`, `allows a pin` / `allows a skewer`, `allows discovered check`, `loses the bishop/rook` / `loses an exchange`, `drops ~N pawns` / `약 N폰 손실`) using already-available Stockfish evaluations/PVs and static geometry (`0` extra engine calls).
- [ ] **Strict `revealMove: false` spoiler protection & live toggles:** in `Point coaching` (before `Hint next move` reveal) and `Piece` / `Idea` Hint Ladder modes, blunder reasons never leak exact punish SANs or target squares (e.g. `hung your queen` omits `on g5`, opponent hangs say `left their queen undefended`, forks/mates omit squares); toggling `EN <-> 한국어` updates active blunder explanations live with **0** extra Stockfish calls, keeping wrapped banners within `place()` viewport bounds cleanly (`test/blunder-why.test.js` + `test/blunder-real.test.js`).
- [ ] All four mark & banner styles (A, A-soft, B, B-soft) are distinguishable **without colour** (circle `??` + shake vs dashed border + `?` fade vs solid ring + diamond `!` vs dashed ring + diamond `?!`; solid vs dashed banner borders; `⚠` vs `🎯` vs `⚡`). Check with a grayscale/colour-blind filter.
- [ ] Flip the board (play as Black): marks land on the correct squares for all four kinds, banner kinds are not swapped (your move = A/A-soft, bot's move = B/B-soft).
- [ ] Normal quiet opening moves (~20–60 cp), small inaccuracies (~70–100 cp), and moves in an already won/lost game (|eval| >= ~7 pawns both before and after) show no blunder marks or banners.
- [ ] **Dominate blunder suppression (#96):** In **Dominate** play mode (`dominate`), skipping a forced checkmate or choosing a widening move while maintaining a comfortable winning margin (`>= +300 cp` or `mate > 0`, not stalemate, not allowing mate) shows **no** blunder/soft-blunder/inaccuracy alerts, `"missed forced mate"`, or `??`/`?` marks (and non-recommended `>= +300 cp` alternatives show at most calm `'alt_good'` without scolding); stalemates, `< +300 cp` drops, allowing mate, opponent blunders, and mate-skips in Orthodox/all other play modes still flag normally.
- [ ] No false flags: reload the page mid-game, start a new game, resign, take back a move, or flip the board: no blunder banner appears from those events.
- [ ] Marks never block clicks/drags on the board (pointer-events none); the suggestion arrow and the marks coexist.
- [ ] OS "Reduce motion" on: marks and banners are static (no shake/flash/pulse) but still differ in shape/colour/icon.
- [ ] CPU stays calm: one extra ~0.7 s analysis only when your move was outside the engine's top 5; when a fast opponent reply triggers a high-priority turn analysis on the same position, the low backfill is preempted and reuses the high-priority cache instead of re-searching.
- [ ] Console (`[ChessMate]`) has no errors; with the engine failing nothing is flagged.
- [ ] Post-game recap (`recap.js` / `feedback.js`) counts `soft_blunder` cleanly in `mistakes` and factors it into estimated rating.
- Not verifiable offline: chess.com DOM class names/animations, SMIL animations on the live board, real timing against bots.

Report failures as GitHub issues (label `bug`) with console output and the chess.com URL type (computer/puzzle/analysis).

## Tab freeze / "Page Unresponsive" check (issue #20)
1. Reload the extension (`chrome://extensions` -> reload) and, for incognito, make sure **Allow in Incognito** is on.
2. In an incognito window open a live game (`chess.com/game/<id>`) and play a move (e.g. c2-c4). The tab must stay responsive; by default the panel shows no red live-game warning box, and if **Show live-game fair-play warning in widget** is enabled in Options the panel shows the red **"Live game vs a person: engine help violates chess.com fair-play policy"** warning (not dismissable; warning-only, ChessMate is not disabled).
3. On `/play/computer` and on analysis/puzzles/review pages the red warning must not appear.
4. If ChessMate ever slows the tab it switches itself off and shows "ChessMate paused on this tab ..." (bottom-right); reload to retry.

If the tab still freezes, capture one of:
- **Performance profile:** DevTools (F12) -> *Performance* -> record, play c2-c4, stop after ~5 s (or after Chrome shows the dialog: click *Wait*, then stop). Save with the *Save profile* arrow and attach the `.json`. Look for a long task whose bottom-up shows `chrome-extension://.../src/*.js`.
- **Console output:** DevTools -> *Console*, set the context dropdown ("top") to *ChessMate* if listed, enable *Preserve log* and *Verbose* levels, reproduce, copy everything containing `[ChessMate]`.
- If DevTools itself hangs: `chrome://extensions` -> disable ChessMate for incognito, reproduce (should not hang), re-enable and retry with `chrome://inspect/#pages` open to attach.

## Active-game gate & SPA lifecycle (issue #22, #35)
- [ ] **Lobby (`/play/online`, `/play`):** preview board shows `Opponent` / `Player`, time-control selector, and `Start Game` — only the compact Vibe control bar (`Ready`) is shown without overlapping site controls; NO ChessMate arrow, NO move heading/`Why` card, NO blunder marks, NO M4 banner, NO Stockfish or LLM activity.
- [ ] **Vs-computer pre-game (`/play/computer` bot-selection screen):** before clicking **Choose** / **Play**, only the compact Vibe control bar (`Ready`) appears; NO arrow, NO move suggestion, NO Stockfish/LLM activity. Once the bot game actually starts (at move 0 or mid-game), suggestions expand (and NO red live-game warning).
- [ ] **Live game move 0 (before White's 1st move):** once a live game starts (e.g. `/game/live/<id>` with running clock / **Abort** button and without lobby setup UI), move 1 recommendation (`e4`, etc.) appears for White in the active Vibe.
- [ ] **Analysis & puzzles (`/analysis`, `/puzzles`):** suggestions and panel appear while studying positions/puzzles (no false blocks from the left navigation bar `Play` / `Puzzles` links).
- [ ] **Game over / aborted:** as soon as a game ends (checkmate, resignation, draw, **Game Aborted**, **Rematch** / **New 10 min** modal), the arrow, blunder marks, M4 banner, move suggestion, and live-game warning clear immediately, leaving only the compact Vibe bar (`Ready`, positioned clear of the modal).
- [ ] **SPA navigation (`lobby -> game -> game over -> lobby`):** ChessMate activates when a game starts and collapses cleanly back to the `Ready` control bar when returning to the lobby without requiring a page reload.

### Running `window.__chessmateDiag()` in Chrome DevTools
1. Open DevTools (`F12`) -> **Console** tab.
2. Switch the execution context dropdown (defaults to `top`) to **`ChessMate`** (content script isolated world).
3. Run `window.__chessmateDiag()` (and enable *Verbose* logs to see `[ChessMate] game-active: <bool> reasons=[...]`).
4. Paste the JSON output into bug reports (contains `pathname`, `active`, `reasons`, `signals`, `board`, and short sanitized `candidates` — never API keys, storage, or full page text).

### Mastermind Coaching Mode & Superhuman Vision (M7.10 / issue #84, #92)
- [ ] **Defaults preserved:** Fresh install keeps Coaching Mode = `Full overlay` (`full`) and Play Mode = `Orthodox` (`orthodox`).
- [ ] **Coaching mode selector:** Both the floating panel (`Coaching mode` / `코칭 모드`) and Options page (`options.html`) list `Mastermind` (`마스터마인드`) alongside `Full overlay`, `Point coaching`, `Post-game feedback`, and `Disabled`.
- [ ] **Opponent's turn (`SUPERHUMAN VISION` / `슈퍼휴먼 비전`):** Runs a single shared fast `MultiPV = 3` search (`movetime: 350`, `priority: 'high'`) and draws up to 3 crisp 1-ply opponent reply branches (`maxPlies: 1` default) with dashed opponent arrows, likelihood-tier thickness/opacity (`#1` > `#2` > `#3`), user-POV outcome colors (emerald/gold winning edge, cyan/blue steady advantage, rose/amber sharp counterplay), and numbered `1`/`2`/`3` markers (`data-chessmate-vision-phase="vision"`).
- [ ] **Your turn (`ENEMY PLAN` / `상대 예상 응수` transition & cache hit):** As soon as the enemy's turn ends, stale enemy-turn arrows clear immediately. Once your recommended move (`best`) resolves under Hint Ladder `Arrow` (`full`) with no active `MATE IN X` or `TACTIC +X`, Mastermind runs/reuses a single cancellable `MultiPV = 3` (`movetime: 350`, `priority: 'low'`) search on `applyMove(fen, best)` (provided legal opponent replies exist) and previews the top 3 presumed enemy next moves (`data-chessmate-vision-phase="plan"`). Playing `best` gives an instant `0 ms` cache hit on opponent's turn with **0** extra Stockfish calls; playing an alternative clears the old plan cleanly; switching Play Mode / Vibe re-syncs to the new `best`.
- [ ] **Spoiler safety & precedence:** Never searches or renders `ENEMY PLAN` under `Piece` (`piece`) or `Idea` (`principle`) Hint Ladder levels or outside `Mastermind`, nor when `MATE IN X` or `TACTIC +X` is active.
- [ ] **Panel chips, hover spotlight, EN <-> 한국어 & cleanup gating:** Both `SUPERHUMAN VISION` (`슈퍼휴먼 비전`) and `ENEMY PLAN` (`상대 예상 응수`) render up to 3 compact branch chips (`1. …Nc6 (+0.8)`, etc.). Hovering/focusing a chip spotlights that branch on the board and dims siblings; `EN <-> 한국어` toggles update badge/ARIA/tooltips with **0** extra Stockfish calls; `panel.result`/`panel.clear` preserve active `ENEMY PLAN`; Vision clears cleanly on turn transitions without resolved `best`, game end / `#22` inactive lobby states, or switching away from `Mastermind`.

### Always-on Background Precomputation & Top-3 Speculative Pondering (issue #94)
- [ ] **Active-mode background precompute (`mastermind`, `full`, `point`, `post_game`):** During active play (`active && coachingMode !== 'disabled'`), ChessMate precomputes the user's turn at `MultiPV = 5` (and pre-warms `aiCache` when `useAi` is enabled) even in `Point coaching` and `Post-game feedback` — while keeping **0** live suggestion arrows, `WHY` rationale, threats, planned threats, mate/tactic overlays, piece hints, and red fair-play warnings hidden in `point`/`post_game`.
- [ ] **All-mode opponent prediction + sequential speculative pondering:** On the opponent's turn across all 4 active coaching modes, ChessMate runs `MultiPV = 3` prediction (`movetime: 700`, low priority outside `mastermind`; `movetime: 350`, high priority inside `mastermind`) and then sequentially ponders the resulting user-turn positions `[fen1, fen2, fen3]` at `MultiPV = 5` (`movetime: 800`, low priority, skipping duplicates and terminal checkmate/stalemate positions), keeping Vision SVG/panel UI strictly restricted to `Mastermind`.
- [ ] **Instant `0 ms` cache hits & mode switches (`test/precompute.test.js`):** Playing predicted opponent move #1, #2, or #3 renders the move arrow + rationale (and pre-warmed AI rationale when `useAi: true`) in `0 ms` with **0** new Stockfish/LLM calls; toggling `point`/`post_game` -> `full`/`mastermind` (user turn), `full`/`point`/`post_game` -> `mastermind` (opponent turn), or clicking `Hint next move` in `point` mode renders immediately with **0** extra Stockfish calls.
- [ ] **Clean preemption, cancellation & strict `#22` / `disabled` dormancy:** Unpredicted opponent moves or mid-ponder switches to `disabled` / `neg:game-over` immediately preempt/cancel running and queued ponder/AI jobs (`scheduler.cancelTag('ponder')`, `dropOnPreempt: true`, bumped `ponderGen`/`aiPrewarmEpoch`) with zero stale UI overwrites, zero cache poisoning, and zero unhandled `DroppedError` rejections; `disabled` and `#22` inactive lobby/game-over states stay strictly dormant (**0** workers, **0** engine calls, **0** LLM calls, **0** overlays).

