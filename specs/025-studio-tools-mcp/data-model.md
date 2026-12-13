# Data Model: Studio Tools for Agents via MCP

## Existing records and new fields

| Record | Identity and relationships | Fields and invariants |
| --- | --- | --- |
| Studio task | Stable task ID and organization. New tasks belong to an active project and, where required, an active workspace in it. May reference accessible assignees, workflow, parent and dependencies. | Add a store-owned opaque `revision` to the task read model. Backfill existing rows and generate a fresh token on every actual task change. Ordinary status updates keep runtime-owned fields. Store the optional transition reason under the existing task metadata convention. |
| Task comment | Stable comment ID under a scoped task. | Trust the runtime's agent ID for agent attribution. Persist normalized content and authorized mentions with existing trigger behavior. Use existing active-agent mention resolution and suppress wakes of the commenting agent. |
| Trigger event | Existing outbox record, scoped by organization and linked to task, comment, or assignees. | Derive one event key per qualifying primary assignment from task identity and committed revision. For comments use the existing comment/recipient key. A repeated request returns its receipt without adding domain events. |
| Studio agent | Stable ID and organization with the trusted human owner, ordinary agent classification. Human owner's normal Studio list and task assignment picker resolve it. | Existing agent creation defaults, persisted approved tool IDs, and the scoped child policy. No caller-supplied ID, tenant, owner, system designation, backend credentials, raw backend settings, or execution policy escalation. Use a configured permissible provider/model profile. |

## New records

| Record | Key fields | Rules |
| --- | --- | --- |
| Studio agent tool policy | `tenantId`, `agentId`, `version`, enabled invocation grants, separate delegation grants, updater and timestamp | One current policy per organization/agent. Explicit empty policy denies invocation and delegation. Each grant records tool ID, access level and applicable scope. Delegation can only narrow within explicit authority and grants a child invocation rights. Only an authorized administrator changes policy directly. Child policy and agent record commit together. |
| Studio mutation receipt | Unique `tenantId + subjectKind + subjectId + operation + requestId`, normalized input fingerprint and version, redacted result, safe reference keys for reauthorization, commit time | The subject is the trusted agent for tool calls and the authenticated user for REST receipts. The run and step do not participate in durable uniqueness. No independently committed pending row. Domain writes, outbox, success audit and final receipt share a transaction. Store no raw model inputs. Canonical operation identity is shared by the explicit and corresponding legacy entry points. Keep receipts while this feature promises replay. Organization deletion purges scoped receipts. |
| Legacy creation alias | Unique `tenantId + alias`, task ID | Insert next to the newly created task and scope resolution to the organization. Foreign identical aliases neither block nor change resolution. Reject a same-organization alias already attached to another creation. Translate subsequent legacy references. Preserve referential checks if a previously visible task has been deleted. |
| Legacy task observation | `organization + agent + run + execution step + taskId`, observed revision and trusted observation sequence | Execution-scoped binding for results actually presented to the caller. A sole matching observation can supply the omitted revision. Require one fresh read on ambiguous or missing observations. Expire the observation with the step and never reconstruct an expected revision from current database state. |
| Mutation audit attempt | Existing organization audit event, with safe `attemptId`, actor agent, organization, run and canonical operation. | Outcomes `committed`, `replayed`, `denied`, `conflicted`, and `failed`. Record only a safe code and allowlisted correlations. Sanitize model-facing text fields before serialization and omit raw payloads from runtime traces. Store the user ID only when derived from trusted context. A successful write requires a committed audit with it. An attempt that cannot use the audit store emits the same safe fields to an operator log. |

Use tenant keys and RLS on the new durable tables. Grant the appropriate roles access in the feature migration, since older generic table grants precede these tables. Apply the existing organization deletion fence and include policy, alias, and receipt data in organization purge. Retain audit according to the existing organization audit lifecycle. Match invariants in the in-memory adapter for deterministic tests.

## Task state and concurrent operations

Use the canonical state graph and aliases from the shared Studio types. The current starting scope is Backlog by default, with existing allowed create statuses and dependency checks. The table shows canonical distinct-state moves before checks for dependencies and access. [Shared status rules](../../packages/types/src/index.ts#L1548)

| From | Candidate targets |
| --- | --- |
| Backlog | Ready, Queued, Running, Cancelled |
| Ready | Backlog, Queued, Running, Cancelled |
| Queued | Running, Ready, Cancelled, Blocked |
| Running | Blocked, Waiting for Human, Completed, Failed, Cancelled, Ready |
| Blocked | Running, Ready, Failed, Cancelled, Queued |
| Waiting for Human | Running, Completed, Failed, Cancelled |
| Completed | Ready, Backlog |
| Failed | Ready, Queued, Running, Backlog |
| Cancelled | Ready, Backlog |

1. Read the scoped current task and verify the submitted revision. If target or caller access fails, return the generic unavailable or permission outcome.
2. Lock the target and relevant dependency rows in stable order. Re-read and evaluate status, referenced dependencies, and write permissions against the locked or otherwise current state. If dependency membership changed during acquisition, retry the precondition evaluation against the new set. Queued, Running, Waiting for Human, and Completed require dependency completion under Studio rules.
3. For an exact same-status request on the current revision, record a successful unchanged outcome with the current token. For a valid change, atomically compare the submitted revision in an update-only write and persist the new state and new token. For conflict or invalid move, return the scoped current status, revision and legal distinct targets after dependency filtering.
4. Conditional writes extend to status-bearing UI saves and to background writers that update task state from a prior snapshot. A non-status patch preserves the latest status rather than saving a stale complete record. Run reconciliation re-evaluates the latest recorded run and task state on a conflict. Lifecycle commands retain their existing handling of runs. A board move changes only board state and optional reason.
5. For a transactional batch, validate all items and existing project/workspace relationships against the same staged operation, preserving input order. Any failing item aborts every insert, event, receipt, and success audit in the batch.

## Durable request sequence

1. Validate trusted context, operation permission, and input. Normalize aliases and syntax and hash the normalized caller-supplied intent. Exclude transport IDs, audit IDs, and time-dependent inferred defaults from the fingerprint.
2. Start the organization-scoped operation transaction. Use one receipt slot per canonical key, checking authorization again before applying work. On contention, wait within the operation deadline or return a structured retryable result.
3. For a matching committed receipt, recheck current operation permission and access to its safe reference keys before returning the original stored result. For a mismatched fingerprint, return a request conflict after authorization. A retry of a committed transition is resolved before applying a fresh revision check.
4. For a new request, resolve the current references and defaults, execute domain writes once, validate and bound the typed response, append required outbox records and audit, and finalize its receipt. A failure rolls back the reservation and staged effects. Return success only when the outer transaction commits.
5. Delayed retries reuse the original logical request identity in a new run, with the same authorized agent and organization. Distinct identities can create identical titles or names. A replay audit is operational trace data and does not repeat a domain effect. A revoked grant returns denial without altering the previously committed record.

## Storage and deployment notes

Use the existing Studio migration sequence after `030_workflow_memory.sql`. Extend existing task storage rather than create a separate board model. A store-generated revision column and centralized decoder prevent a JSON snapshot from supplying its own revision. Use the existing transaction machinery for all scoped writes, with a matching staging implementation for the in-memory store. A runtime invocation owns its operation transaction. REST may reuse its request scope and responds after that outer scope commits. Do not send a success response from a savepoint while its outer organization scope can still roll back.
