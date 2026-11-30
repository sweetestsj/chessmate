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

## Running
Invoke a role as a subagent with its prompt file plus an issue number, e.g.
"Act as agents/extension-dev.md on issue #3". Run the Orchestrator first to pick `status:ready` issues.

## Rules for all agents
- Work on a feature branch, open a PR; never push to `main`.
- Small PRs, tests included, `npm test` must pass.
- Don't merge or close issues unless your role says so.

## Human gate (required)
Nothing reaches `main` without the owner (sweetestsj). Flow per issue:
1. Dev implements on branch `issue-<n>-<slug>` with tests, comments summary, labels `in-review` (no PR yet).
2. Reviewer reviews the branch diff and QA runs/extends tests; each posts an explicit `APPROVE` or `CHANGES` comment on the issue.
3. Dev addresses CHANGES; loop until both approve.
4. Verdicts are visible on the PR: once the PR exists, Reviewer and QA each (a) post their verdict + comments on the PR, and (b) set exactly one of their labels on it: `reviewer:approved` / `reviewer:changes`, `qa:approved` / `qa:changes` (remove the opposite label). Re-review after fixes replaces the label. A PR is mergeable by the owner only with both `*:approved` labels.
5. Only after both APPROVE, the Orchestrator opens the PR for the owner with links to both approvals. The owner merges. Agents never merge.

## Fair play
Rated-game use shows a warning only (no auto-disable).
