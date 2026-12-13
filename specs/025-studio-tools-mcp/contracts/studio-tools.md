# Studio Tool Contracts

## Discovery and transport

The canonical names are the model-visible names. An assigned, enabled Studio operation is advertised only when the current runtime context and effective grant permit it. Use a fixed catalog ID distinct from the call name. Build discoverable descriptions and strict JSON schemas from a single code-owned descriptor per operation, using the existing Studio validator. See the [discovery input schemas](input-schemas.json). Treat the examples below as semantic fixtures. The model never supplies the tenant, actor, run, policy, internal route, or credentials.

Use the same safe projection for MCP and ReAct. Redact known secret material from fields that users author, and record only allowlisted identifiers and safe outcomes in execution logs. The current MCP bridge uses `tools/list` and `tools/call`. For each Studio call it serializes the whole application result as one JSON text item and sets MCP `isError` on a failed application result. An invalid transport frame continues to use protocol errors. A known Studio operation attempted without permission returns the structured permission outcome even if it is absent from discovery. An in-process caller receives the same result object. ReAct records the same safe JSON as its tool observation. Transport success and a domain success are distinct outcome fields.

## Inputs and output fields

All identifiers are nonblank strings. IDs returned by Studio are stable. Revisions are opaque tokens to copy from a prior result. For writes, `requestId` is a nonblank caller-generated string (at most 200 characters), reused with the same arguments for the same logical write. Input schemas reject unknown fields and do not accept ownership, credentials, permission claims, or lifecycle options. Canonical statuses are `backlog`, `ready`, `queued`, `running`, `blocked`, `waiting_for_human`, `completed`, `failed`, and `cancelled`. Define accepted aliases from the shared board mapping.

| Name | Model-visible description | Required fields | Optional fields | Success `data` |
| --- | --- | --- | --- | --- |
| `task_get` | Read a task's current board status and revision by ID. Request comments when needed. | `taskId` | `includeComments` (false), `commentLimit` (1–50, default 20), `commentOffset` (default 0, nonnegative). Use page controls with comments enabled. | `task` detail projection with `taskId`, `title`, `status`, `revision`, and visible board fields. With comments enabled, include `comments` and `commentsNextOffset` when more results exist. |
| `task_create` | Create one persistent Studio board task in an existing project. Use the same request ID to retry. | `requestId`, `title`, `projectId`; `workspaceId` when its project has explicit active workspaces. | `description`, `priority`, `status`, `parentTaskId`, `dependencyTaskIds`, `workflowId`, `primaryAgentId`, `additionalAgentIds`. | `taskId`, `status`, `revision`, `projectId`, `workspaceId` (null for implicit workspace). |
| `task_transition` | Move a task's card using the revision you observed. This is a board action. | `requestId`, `taskId`, `targetStatus`, `expectedRevision`. | `reason`, at most 500 characters. | `taskId`, `status`, `revision`, `changed`. |
| `task_list` | List visible board tasks with optional status, project, workspace or assignee filters. | None. | `status`, `projectId`, `workspaceId`, `assigneeId`, `offset` (0), `limit` (1–100, default 20). | `tasks` with `taskId`, `title`, `status`, `revision`, and visible association identifiers. Include `total` and `nextOffset` when more matches remain. |
| `task_bulk_create` | Create one batch of tasks. Either every item is saved or the batch fails. | `requestId`, `tasks` (1–100 items). Each uses the single-create fields except the per-item `requestId`. | The optional fields for each task match single create. | `tasks`, an ordered array of the single-create results, and `createdCount`. |
| `task_assign` | Set a task's primary and optional additional assignees to existing agents. | `requestId`, `taskId`, `primaryAgentId`. | `additionalAgentIds`. Deduplicate and place primary first. | `taskId`, `primaryAgentId`, `assignedAgentIds`, `status`, `revision`. |
| `task_comment_add` | Post a comment on a Studio task as the invoking agent. | `requestId`, `taskId`, `content`. Trim before applying the 10,000-character limit. | None. | `commentId`, `taskId`, safe `content`, `authorAgentId`, authorized `mentionAgentIds`, and `createdAt`. |
| `agent_create` | Register a persistent Studio agent that users can assign work to later. | `requestId`, `name`. | `description`, `instructions`, `executionProfile`, `toolGrants`. | `agentId`, `name`, and `toolGrants` containing the effective approved grants. |

Task creation applies Studio's existing title, description, association, and dependency rules including the 200-character title and 2,000-character description caps. It defaults to `medium` priority and `backlog` status. Additional assignees require a supplied or resolved primary and must be authorized. References that fail visibility checks produce the same result as absent references. If the project uses an implicit workspace, an explicitly supplied reference still passes visibility checks. A task detail projection can include approved board description, priority, assignee IDs, and visible relations. Omit runtime data, hidden references, unrestricted metadata, and secrets.

A `toolGrants` entry contains `toolName`, `accessLevel` (`read` or `write` as supported by the tool), and optional `resourceScope`. Scope is `{ "kind": "organization" }`, `{ "kind": "project", "projectId": "…" }`, or `{ "kind": "workspace", "workspaceId": "…" }`. An omitted scope requests the organization's maximum scope supported by that tool, so a caller with only narrower delegation must supply the narrower scope. Grants target explicit named operations with their supported access level. The organization can also explicitly approve a validated, existing data-only read tool for organization-scoped delegation. Recheck the tool's approved definition at discovery and invocation. Requesting delegation requires authority for every requested grant, and grants have no implicit admin or onward delegation rights. A configured `executionProfile` selects an approved provider/model combination. Use the permitted Studio default if omitted. For successful creation, return approved names, access levels, and scopes with no backend config or secrets.

### Authorization matrix

| Operation | Invocation authority | Further checks |
| --- | --- | --- |
| `task_get`, `task_list` | Read tasks | Task/filter scope, associations and visible comments. |
| `task_create`, `task_bulk_create` | Create tasks | All relationships in scope. Assign tasks authority is also required on every item requesting assignees. |
| `task_transition` | Transition tasks | Target access and a current observed revision. Applicable transition and dependency validation. |
| `task_assign` | Assign tasks | Task in scope and all target agents already eligible for assignment. |
| `task_comment_add` | Comment on tasks | Scope of task and actor. Resolve mentions from authorized active agents. |
| `agent_create` | Create agents | Allowlisted profile, trusted active human owner, and explicit delegation for every requested grant. |

## Outcomes

A success is `{ "ok": true, "data": { … } }`. A failure is `{ "ok": false, "error": { "code": "…", "message": "…", "retryable": false, "details": { … } } }`. `details` appears when there is approved recovery information. Replays return the original success body. Trace replay separately in operator audit.

| Error `code` | Details and recovery |
| --- | --- |
| `INVALID_INPUT` | Safe `field`, and for batches the zero-based `itemIndex` if known. Correct the inputs before calling again. |
| `PERMISSION_DENIED` | No resource details. Covers a hidden known tool, missing trusted authority, or an operation grant that no longer applies. |
| `RESOURCE_UNAVAILABLE` | Static message and identical shape for missing and inaccessible records. Provides no foreign IDs, status, ownership or naming details. |
| `INVALID_TRANSITION` | `currentStatus`, `currentRevision`, and `allowedTransitions` for a visible task. Select a legal target. |
| `DEPENDENCY_BLOCKED` | Same recovery fields for a move. Include only visible blocker IDs if useful. For create, return the relevant field and authorized dependency details without a task revision. |
| `BOARD_CONFLICT` | Current visible status, revision and allowed transitions. Read again and reassess. Use a fresh request ID for changed intent. |
| `GRANT_NOT_DELEGABLE` | A safe field or `grantIndex`. Unknown, inaccessible, excessive and prohibited grants receive the same public error category. Omit the foreign record details. |
| `REQUEST_CONFLICT` | The scope already uses the request ID for different inputs, or a requested legacy alias already exists in scope. Choose a new request ID or safe legacy alias for a new action. |
| `TEMPORARILY_UNAVAILABLE` | `retryable: true` for temporary or unresolved writes. Retry with original `requestId` and input. Durable execution disabled in the active runtime is a nonretryable setup condition for that run. |

Example authorized stale move:

```json
{
  "ok": false,
  "error": {
    "code": "BOARD_CONFLICT",
    "message": "The task changed. Review its current status before moving it.",
    "retryable": false,
    "details": {
      "currentStatus": "ready",
      "currentRevision": "rev-2",
      "allowedTransitions": ["backlog", "queued", "running", "cancelled"]
    }
  }
}
```

Use byte-aware page construction and a 256 KiB serialized Studio result ceiling. An output that cannot fit is resolved before writing or finalizing a receipt, with a safe invalid-input result and a smaller-batch suggestion where applicable. A list or comment page may contain fewer entries than requested, in which case return its next offset. Never truncate a typed JSON document. Limit the serialized Studio request to 1 MiB across CLI and in-process calls. The MCP request limit stays at its current bound. Apply shorter configured limits only if the chosen operation can produce or replay a complete typed response under them.

## Legacy interface

Keep existing registry tool IDs, `studio_task_tool`, the supported flat and `params` argument shapes, and the `success`, `action`, `data` or `error`, and `timestamp` envelope. Keep historical tool-specific safe data fields and aliases such as `data.task.id`. Use the same authorization and domain logic as below.

| Legacy `action` | Canonical operation | Translation |
| --- | --- | --- |
| `get_task` | `task_get` | Resolve legacy ID references within the organization. Comments default to included. Keep the legacy result complete within the byte budget unless the caller asks for a page. Return a continuation for larger results. |
| `query_tasks` | `task_list` | Translate the legacy assignee filter and keep limit/offset behavior. |
| `create_task` | `task_create` | Map `id` or `taskId` to a scoped creation alias, infer required association only when authorized and unambiguous. |
| `bulk_create_tasks` | `task_bulk_create` | Translate per-item fields, preserve `count` and `createdCount`, and commit all items together. |
| `update_task_status` | `task_transition` | Translate `newStatus` and `reason`. Use supplied revision or the trusted same-step task observation. Apply the established alias mapping. |
| `assign_task` | `task_assign` | Translate the legacy primary and array fields. Resolve a supported legacy agent name only when it uniquely identifies an accessible agent, and use stable IDs for the resulting assignment. |
| `add_task_comment` | `task_comment_add` | Retain approved metadata. Ignore author overrides and attribute the comment to the active agent. |

Legacy responses retain `UNAUTHORIZED_ACTION`, `TASK_NOT_FOUND`, `INVALID_STATUS_TRANSITION`, `DEPENDENCY_BLOCKED`, and `BOARD_CONFLICT` where they apply safely. A foreign task ID and an unused ID both have the same legacy not-found result. Add optional `requestId` in the legacy envelope. For clients without it, correlate redelivery to the same trusted runtime dispatch occurrence. A new call is a new intent unless it carries the logical ID. Never derive invocation identity by hashing inputs alone.

## Studio REST and runtime seams

| Entry point | Mapping and compatibility |
| --- | --- |
| `GET /studio/tasks`, `GET /studio/tasks/:id`, `GET /studio/tasks/:id/comments` | Current human routes retain their response shapes with additive task revision. Serve scoped data via the shared domain reads. |
| `POST /studio/tasks`, `PATCH/PUT /studio/tasks/:id`, `POST /studio/tasks/:id/comments` | Reuse the same domain validations and side effects within REST-specific status/response handling. The board client sends `expectedRevision` with status edits and reports a typed conflict before refreshing. A legacy REST status update without an observed revision must obtain one on conflict before a move commits. Preserve separate lifecycle routes and inline project creation for the UI. |
| `POST /studio/agents` | Reuse common supported creation validation and persistence. Continue existing manual authorizations. Any assigned protected Studio tool still requires effective policy to discover or invoke it. |
| Existing Studio web writes | Use an optional `Idempotency-Key` for supported writes, mapped to the same logical key under the authenticated human subject. Reuse the key on transport retry of one action. Independent actions have independent keys. |
| `GET/PUT /studio/agents/:id/studio-tool-policy` | Organization owner/admin provisioning through existing Studio authentication and `agent_org.manage`. GET returns saved invoke/delegate rules and version. PUT replaces approved policy entries with an observed version, validates local tool and scope references, and records the change. A missing target has the ordinary unavailable response. A default agent save, duplicate, import, or model call cannot set policy. |
| Local Studio operation adapter | Called by `ToolRuntime` with a server-established context and raw business input. The adapter authorizes, validates, maps errors, and returns the structured outcome after operation commit. It receives no HTTP credentials from the model. |
