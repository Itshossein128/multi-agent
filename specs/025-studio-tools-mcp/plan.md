# Implementation Plan: Studio Tools for Agents via MCP

**Spec Kit branch** `025-studio-tools-mcp`

**Git checkout** `develop`

**Date** 2026-12-13

**Spec** [Studio Tools for Agents via MCP](spec.md)

## Summary

Ship the seven board tools as P1, beginning with create, get, and transition in a live local Codex run. Ship persistent `agent_create` as P2 on the same invocation, authorization, replay, and audit foundation. Existing Studio pages, the CLI bridge, and the in-process agent runtime share the operation logic and records. Preserve saved board configurations through an action adapter at the same authorization boundary.

## Technical Context

| Area | Plan |
| --- | --- |
| Language and dependencies | Node.js 20+, TypeScript 5.7, pnpm 10.17, existing Hono routes, `pg`, Studio domain types and schema enforcement, Codex stdio bridge, and in-process ReAct binding. |
| Storage | PostgreSQL through the existing Studio store and migrations for durable receipts, scoped grants, and task revisions. Reuse the trigger outbox and organization audit. In-memory parity for deterministic unit tests. PostgreSQL required for release verification and for the durable agent mutation path. |
| Tests | Jest for contract, service, runtime, tenancy, and two-connection PostgreSQL tests. Studio UI parity through existing Playwright conventions plus a real local Codex provider run. |
| Targets | Same Studio server and web clients. Existing local Codex worker bridge and in-process tool-capable runtime. |
| Performance and bounds | Keep the existing tool timeout and generic output policy. Bound typed Studio replies before serialization and commit. Cap list and batch at 100, page task summaries, and avoid per-row authorization round trips for list. Keep database transactions short and avoid holding locks while invoking providers. |
| Release constraints | Deny by default, authorize snapshot and current state, persist before reporting success, protect UI and agent status writes, and reuse Studio records and effects. Local Codex availability and PostgreSQL are release-test prerequisites. |
| Scope | P1 covers seven board contracts and the saved multiplexed tool. P2 covers ordinary agent creation with explicit delegation. Both can run on the shared foundation independently. |

## Constitution Check

**Before research** — The repository constitution contains unresolved template placeholders and no ratified principles to enforce. Use the feature's architectural constraints and the repository's existing tenant, persistence, and validation boundaries as design gates.

| Gate | Phase 1 result |
| --- | --- |
| Use one Studio operation implementation per equivalent action | Pass. REST, MCP, local runtime, and the legacy adapter share application operations. |
| Keep tool identity and resource access server-authoritative | Pass. Current run, selected agent, grants, delegation, and organization context are checked before execution or replay. |
| Preserve durable behavior and existing saved configurations | Pass. Receipts and required effects commit together, task revisions fence stale writes, and legacy actions retain their compatibility envelope. |
| Keep the existing deployment shape | Pass. The feature adds Studio modules and migrations within the current server and workspace packages. |
| Verify using live run entry points and the normal UI | Pass at design review. The [quickstart](quickstart.md) defines provider, database, and UI gates. Execution remains part of implementation verification. |

## Project Structure

### Documentation

| Artifact | Purpose |
| --- | --- |
| [research.md](research.md) | Repository findings and decisions resolved before design. |
| [data-model.md](data-model.md) | Persistent records, access relationships, revisions, and transaction invariants. |
| [contracts/studio-tools.md](contracts/studio-tools.md) | Tool schemas and envelopes, compatibility rules, and REST/local boundary. |
| [quickstart.md](quickstart.md) | Verification setup and acceptance runs. |

### Source code

| Location | Responsibility |
| --- | --- |
| `src/tools/` and `packages/types/src/index.ts` | Define code-owned Studio tool descriptors, operation and grant types, structured outcomes, and the typed runtime dispatch dependency. Retain the legacy adapter surface. |
| `src/agents/runtime/` | Carry trusted invocation context to the runtime, filter model discovery, and render results through the CLI bridge and ReAct. Preserve generic tool behavior. |
| `apps/server/src/api/studio/` and `apps/server/src/studio/` | Implement shared Studio operation handlers, policy checks, task and agent domain reuse, and composition for the runtime and REST routes. |
| `apps/server/src/runtime/` and `apps/server/src/compiler/workflowCompiler.ts` | Validate run membership, selected actor and step, current grants, and safe workflow tool-node attribution. Carry revision preconditions to writers that update task status. |
| `src/studio/contracts.ts`, `src/studio/infrastructure/`, `infrastructure/studio/migrations/` | Extend store boundaries and persistence for receipts, policies, legacy aliases, and revisioned task writes. Reuse the organization transaction and outbox. |
| `apps/web/src/` | Send observed revision on status-bearing board edits, refresh on conflicts, and use existing task and agent views. |
| `tests/` and `apps/web/` end-to-end coverage | Prove boundary contracts, tenant isolation, committed replay, event counts, saved configuration behavior, and UI visibility. |

**Structure decision** — Domain services stay in the server and receive the transaction-scoped Studio store. The root runtime depends on an injected operation handler interface, so it can invoke Studio operations without importing server services.

## Implementation Sequence

1. **Shared foundation** — Introduce reserved catalog IDs and the typed dispatch seam, validated run and operation context, the scoped grant policy, and the durable mutation wrapper. Wire the wrappers around shared domain operations and expose safe operator audit. Keep other tool categories on their current execution path. Dispatch protected Studio calls and replay reauthorization before the runtime's generic result cache. For Studio writes, use policy approval issued by the server after operation authorization and any applicable workflow approval. Leave the global side-effect flag unchanged.
2. **P1 core** — Reuse task preparation and reads from `TaskService`. Add strict create persistence and board CAS with store-owned revisions. Propagate revisions through UI get/list and status-bearing writes. Verify create → get → transition through live MCP, ReAct, and the board before expanding the board catalog.
3. **P1 completion** — Add scoped list, batch create, assignment, and comments. Move comment behavior out of the route into shared application logic. Translate the saved board tool's seven actions, intersect legacy rights with current restrictions, and prove its request and observation handling. Exercise one-time assignment and comment effects. Update old expectations for intentional behavior changes, including indistinguishable foreign IDs and create-only legacy actions.
4. **P2** — Split `AgentService.create` into reusable validation/preparation and insert-only persistence for the supported tool path. Add agent creation permission and per-grant delegation policy. Persist record, effective grants, receipt, and committed audit together. Verify the authorized owner can find and assign the new agent. Use an existing eligible data-only tool to prove P2 independently of P1.
5. **Release verification** — Run the acceptance matrix, including PostgreSQL restart and failure injection, revocation after discovery, concurrent UI/agent writes, and a real provider run. Use the current migration runner before starting the feature build. Apply additive revisions, policy and receipt migrations on an isolated database and verify the scoped deployment roles.

## Planning Verification

Spec Kit resolved the active feature and all design artifacts. All eight input descriptors passed representative fixture checks using the existing schema validator. The six existing bridge, ReAct, legacy board, and board-state suites passed 102 tests. The [quickstart](quickstart.md) defines the feature acceptance runs for the implementation phase.

## Requirement Traceability

| Requirements | Design and verification |
| --- | --- |
| FR-001–FR-007 | P1 core and completion, the task contracts, revision and outbox invariants, and quickstart P1 matrix. |
| FR-008–FR-010 | P2, agent contract, delegation and ownership invariants, and quickstart P2 matrix. |
| FR-011–FR-014 | Shared foundation, trusted invocation and replay boundaries, audit, and the cross-path regression matrix. |
