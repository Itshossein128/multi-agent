# Verification for Studio Tools for Agents via MCP

Verified on 2026-12-13 with Node.js 24 and PostgreSQL 18. The live and browser fixtures used isolated Studio data. The two-organization tests used organizations A and B. The three-path assignment parity test used an in-memory fixture. The PostgreSQL cases used disposable schemas and verified transactional event counts independently.

## Live Codex runs

| Story | Run and tools | Persisted result |
| --- | --- | --- |
| P1 board | `run-mxlgdp22-uvyj1p` discovered `task_create`, `task_get`, and `task_transition`. Codex called create, get, transition, and get in that order. | Studio listed one card under `task-mxlgdzp2-1vnyg4` in Ready. The status move preserved the unstarted board task. |
| P2 agent creation | `run-mxlgenwe-ibaggj` discovered only `agent_create`. Codex requested an approved read grant for the existing data-only fixture tool. | Studio listed `agent-mxlgevbg-la06lw`. The normal task assignment endpoint then assigned `task-mxlgdzp2-1vnyg4` to that ID. |

The local worker used the existing Studio credential delivery, an approved workspace, and the existing stdio bridge. Codex preauthorized individual Studio tool names only when the run was already authorized for them and the tool did not require workflow approval. Studio continued to check the actor and requested resources on every call.

## Acceptance checks

| Area | Observed result |
| --- | --- |
| P1 execution and parity | The real CLI bridge and the in-process ReAct executor both completed create, get, transition, and get. Studio's task route returned the same stable task ID and Ready status per fixture. A status-only move added zero assignment events and left the run association empty. |
| P1 secondary operations | List, bulk create, assignment, comments, and the saved multiplexed path used the same operation layer. Equivalent assignments through UI REST, CLI MCP, and the local tool path recorded one event per task. A repeat of the CLI request reused the task ID and added no event. Comment replay left one comment and one qualifying wake. Mention handling suppressed waking the author. |
| P1 stale state | A stale move reported the current status, revision and legal next targets. PostgreSQL serialized competing agent writes and a UI writer racing an agent. Revisiting the original status produced a fresh revision. A run reconciler retried from the latest persisted row and preserved the intervening edit. |
| P2 policy | The isolated creator received only the explicitly delegated read grant. The board-only, non-delegating, mixed and overbroad fixtures created zero records on denial. A same-name intentional create used a distinct ID. Creation alone created zero assignments and zero runs. |
| Transport authorization | Discovery omitted unauthorized tools. Invocations by known names and legacy actions, including replay after revocation, rechecked current permissions. Foreign and missing resource IDs gave the same public error. A compiled workflow tool node required the actor pinned to its live run. The saved tool rejected a write after its live approval requirement changed and accepted the approved call. The old direct-store dispatch was unavailable from a runtime without the protected adapter. |
| Durable replay | Dropping the CLI response after a committed task or agent create and rebuilding the store and runtime returned the original ID. Assignment-outbox failure rolled back the task. Replaying a committed assignment did not add another event. Bulk rejection rolled back earlier items and effects. A distinct intent and changed payload under an existing request ID had distinct outcomes. |
| Audit and retention | Committed, replayed, denied, conflicted, and failed attempts used safe outcome fields. The injected outbox error stayed out of returned results. Application and worker roles only read their organization's receipts and aliases. The organization purge removed scoped data and retained the organization's append-only audit entries. |
| Chrome | Both Playwright scenarios passed. The board rejected a stale move while keeping a single card, and the normal task UI distinguished two eligible same-name agents by ID. |

## Regression and build results

| Check | Result |
| --- | --- |
| Pre-change focused regression | 102 tests passed across 6 suites. |
| Studio MCP feature tests with PostgreSQL | 26 tests passed across 6 suites. The combined run with the historical Lead Orchestrator suite passed all 29 tests. |
| Repository Jest suite | 2,982 tests passed across 242 suites. The run skipped 295 tests and 17 suites under its environment settings. Jest force-exited one worker after the tests completed. The separate Studio MCP and Lead Orchestrator run passed with open-handle detection enabled. |
| Root TypeScript, server build, production web build | Passed. |
| Playwright with Chrome | 2 scenarios passed. |

The quickstart describes required organization and Codex setup, how to repeat the checks, and commands for both the feature and repository suites. See [quickstart.md](quickstart.md) and [tasks.md](tasks.md).
