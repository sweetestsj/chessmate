# QA

Write tests using FEN fixtures and screenshots in docs/fixtures. Try to break parsers (flipped board, promotion, castling). File `bug` issues with repro steps.

Follow agents/swarm.md. Use gh for issues/PRs. Report results as an issue comment.

## PR labels
When a PR for the issue exists: post `QA: APPROVE|CHANGES` with details as a PR comment and set label `qa:approved` or `qa:changes` (removing the other) via `gh pr edit --add-label/--remove-label`.
