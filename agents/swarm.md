# Agent Swarm

Mirrors the fairwork swarm, running as Antigravity cloud subagents instead of local LLMs.
**GitHub issues + labels are the shared state.** Every agent: read the issue, do its role, update labels/comments.

## Label state machine
`status:ready` -> `in-progress` -> `in-review` -> `done` ; defects get `bug`; new work gets `feature`.

## Roles
| Role | File | Owns |
|---|---|---|
| Orchestrator | orchestrator.md | triage, milestones, labels, assigning work |
| Architect | architect.md | specs, design, docs |
| Extension Dev | extension-dev.md | DOM parser, overlay, UI |
| Engine/Coach Dev | engine-coach-dev.md | Stockfish WASM, LLM rationale |
| QA | qa.md | tests, fixtures, bug filing |
| Reviewer | reviewer.md | PR review, CI, merge readiness |
| Merger | merger (subagent) | gated squash-merge after all approvals + green CI |

## Running
Invoke a role as a subagent with its prompt file plus an issue number, e.g.
"Act as agents/extension-dev.md on issue #3". Run the Orchestrator first to pick `status:ready` issues.

## Rules for all agents
- Work on a feature branch, open a PR; never push to `main`.
- Small PRs, tests included, `npm test` must pass.
- Don't merge or close issues unless your role is Merger (or explicitly authorized).

## Merge governance (human-on-the-loop by default)
Flow per issue:
1. Dev implements on branch `issue-<n>-<slug>` with tests, opens a non-draft PR (`Closes #<n>`), comments summary, and labels the issue `in-review`.
2. Reviewer reviews the PR diff and QA runs/extends adversarial tests; each (a) posts an explicit `Reviewer: APPROVE|CHANGES` or `QA: APPROVE|CHANGES` comment on the PR (and brief verdict on the issue), and (b) sets exactly one of their labels on the PR: `reviewer:approved` / `reviewer:changes`, `qa:approved` / `qa:changes` (removing the opposite label).
3. Dev addresses `:changes`; loop until both approve.
4. **Default (human-on-the-loop):** Once a PR passes all 5 gates (`state == OPEN`, `isDraft == false`, both `reviewer:approved` and `qa:approved`, zero `:changes` labels, mergeable + green CI `test`), the `merger` subagent (`flash`) squash-merges the PR, deletes the branch, marks linked issue(s) `done`, and reports the merge summary to the owner (sweetestsj).
5. **Opt-in human-in-the-loop:** When the owner asks to review before merge (e.g. "don't auto-merge" or "hold for review"), `merger` is skipped and the Orchestrator presents the approved, green-CI PR for the owner to merge.

## Fair play
Rated-game use shows a warning only (no auto-disable).
