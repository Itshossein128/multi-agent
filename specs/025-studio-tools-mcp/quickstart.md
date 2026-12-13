# Quickstart: Verify Studio Tools for Agents via MCP

Use an isolated Studio build that implements the [plan](plan.md). The [verification record](verification.md) lists the observed run, storage, and browser results.

## Prepare an isolated Studio

1. Use Node.js 20+, pnpm 10.17, and an isolated PostgreSQL Studio database. Follow the [development setup](../../docs/development.md#L15). If using the development Compose database, start it with `pnpm db:dev:up`. Set `STUDIO_STORE=postgres` and configure the isolated URL in `MEMORY_DATABASE_URL` (or `STUDIO_DATABASE_URL` where no memory URL is set). Keep database credentials in server configuration.
2. Install and start the current Studio stack.

   ```powershell
   pnpm install --frozen-lockfile
   pnpm db:migrate
   pnpm dev:all
   ```

   Open Studio at [localhost:3060](http://localhost:3060). Use an authorized account in organization A and a separate controlled fixture in B. Create an active project, one explicit workspace, a board task, and an existing eligible assignee in A. Also create an active project with an implicit workspace. Record a task ID from B and an unused ID for isolation checks.
3. For the CLI test, install the host Codex CLI and use its configured Studio credential path. Configure the execution server with `CLI_AGENT_ENABLED=true`, `CLI_WORKER_MODE=local`, a Codex entry in `CLI_AGENT_ALLOWED_EXECUTABLES`, and an approved absolute `CLI_AGENT_WORKSPACE_ROOTS` entry. Use a disposable trusted workspace and an approved provider account. Keep credentials in Studio's existing delivery mechanism. Confirm provider access through Studio diagnostics before starting the run. [Codex account configuration](../../docs/development.md#L282)
4. Create two Studio test agents, one with the local Codex CLI backend and one with an API backend in ReAct mode. Set the ReAct tool-step limit high enough for the four calls below. Assign tool IDs in the normal Studio tool picker. Use the authenticated [policy endpoint](contracts/studio-tools.md#studio-rest-and-runtime-seams) as an organization owner/admin to set the corresponding invocation and scoped delegation rules. A new protected operation requires both tool assignment and the corresponding invocation grant.
5. Keep a second read-only agent configuration, a previously saved `studio_task_tool` configuration, and a board-only configuration. Use the same organization and task fixtures across both invocation paths. Adopt a known test secret marker for the redaction assertions and inspect outputs via the tool results and authorized operator logs.

## P1 — Live board workflow

1. From Studio, start a workflow with a tool-capable agent step. Run this once using real local Codex and once using the in-process runtime. Provide project and workspace identifiers and a unique title as workflow input. Ask the agent to create a Backlog task, retrieve it with its returned ID, move it to Ready using the observed revision, and get it again. Keep internal endpoints and credentials out of the workflow input.
2. Verify that discovery exposes only the assigned, currently permitted tools. Observe the four calls and confirm each reports the same task ID. Refresh Studio. The board contains one card for that ID in Ready with matching fields. Collect a real Codex worker run ID.
3. Through Studio, create a comparable task with a primary assignee, then repeat through both runtime paths on fresh fixtures. Compare status, associations, assignee IDs and qualifying outbox records. Each new qualifying primary produces one assignment event. Reassigning the same primary, moving a card, or replaying a creation records zero additional assignment events. Confirm a status move on an unassigned task issues no Start command and creates no run.
4. On both runtimes, request a list with project, status and paging filters, bulk-create two tasks, assign one to an existing agent, and post a comment mentioning an eligible agent. Confirm IDs and UI records. A batch that includes an inaccessible or malformed item creates zero tasks or events. A comment creates the expected mention or fallback event and never wakes the author.
5. Repeat with the legacy saved tool and saved step selection. Verify the accepted action shape and envelope, and exercise an unauthorized legacy mutation. Try an unversioned legacy move after a same-step read and after a competing update. The stale attempt returns a visible conflict. Test both authorized inferred associations and a case where explicit selection is required.

## P2 — Create an agent independently

1. With only `agent_create` enabled, assign the tool to a creator and grant its independent invocation permission. Explicitly allow delegation of an available data-only read tool for this fixture. Use a permitted execution profile or the Studio default.
2. During a CLI run and an in-process run, make an `agent_create` call with a new request ID, a name, and the approved grant. Verify one new agent under the returned ID in the owner's organization list, with the approved tool. Before assigning it any work, confirm zero assignments and zero runs were caused by creation. Then use Studio's ordinary task assignment flow to select that ID.
3. Call by name from the board-only agent and from a creator that can invoke the requested tool but has no corresponding delegation grant. Check the distinct safe errors and zero new agents or grants. Repeat with a mixed allowed/disallowed grant list and with a broader scope than the delegation permits.
4. Compare a manual creation with equivalent supported inputs for defaulting, ownership, and assignability. Verify a creator that sends no grants creates an agent with none.

## Release regression matrix

| Fixture | Action and expected result |
| --- | --- |
| Read-only and revoked caller | Read a visible task, then try transition by name. Remove an existing mutation grant after listing it, and call using the cached name. Both agent transports deny the write. A fresh discovery omits it. |
| Organization and input isolation | In A, compare missing and foreign task IDs and foreign project, workspace or assignee references. Attempts to forge organization, agent or run in model arguments do not change authority. Confirm equal inaccessible-resource outcomes without foreign fields. |
| Invalid or gated move | Request Backlog → Completed. Confirm current revision and allowed targets with no change. Try a target gated by an unfinished dependency and verify safe blockers and allowed targets. |
| Conflicting transitions | Capture one revision. Race two valid targets on separate PostgreSQL connections, then repeat with the UI as one writer. Exactly one commits and the other obtains the resulting state. Change a task away and back before a stale write to check the revision still conflicts. Exercise a run-state reconciler racing the board. |
| Lost response and restart | For task and agent creation, drop delivery after the store commits. Restart the server against the same database. Reenter a valid run with the same actor and retry the original request. Verify the original ID, one durable record and the original event count. A new request ID with identical input creates another ID. Changed input under the first request ID conflicts. |
| Transaction failure | Inject a failure before commit and at a required outbox write. Verify no partial record, receipt or event, then retry the same request and verify a single complete result. Concurrent identical requests converge on the same ID. |
| Revoked replay and audit | Revoke invocation or delegation before a replay. Verify a denial and unchanged original record. Confirm committed, replayed, rejected, conflicted and failed outcomes are traceable by organization, run, agent and operation. Search results and logs for the fixture secret marker and known internal errors. Neither appears. |
| Scope and retention | Under the scoped application and worker roles, look up a receipt and legacy alias by both organization fixtures. Verify the tenant cannot read the other's row. Apply the current organization cleanup procedure in a disposable fixture and verify scoped policy, alias and receipt data follows the purge plan. |

## Test commands

Run the existing regression suites first.

```powershell
pnpm test --runInBand --runTestsByPath tests/cliMcpBridge.test.ts tests/apiAgentExecutorReAct.test.ts tests/leadOrchestratorBoardE2E.test.ts tests/studioTaskTool.test.ts tests/studioTaskToolContract.test.ts tests/taskBoardPhase2.test.ts tests/organizationStrategyAtomicity.test.ts
```

Set `MEMORY_TEST_DATABASE_URL` to an isolated test database before running the new feature suites. The PostgreSQL cases use disposable schemas and skip when that variable is unset.

```powershell
pnpm test --runInBand --testPathPattern studioMcpTools
pnpm test --runInBand
pnpm exec tsc --noEmit
pnpm --filter server build
pnpm --filter web build
$env:E2E_BASE_URL = 'http://localhost:3060'
pnpm --filter web test:e2e -- studio-tools-mcp.spec.ts
```

Run Playwright with the isolated Studio stack already running. The implementation adds the feature spec under the existing web test directory. [Playwright configuration](../../apps/web/playwright.config.ts#L3)

Save observed run IDs, returned record IDs, organization and role fixtures, commit and event counts, and UI verification in the [verification record](verification.md). Use only safe identifiers.
