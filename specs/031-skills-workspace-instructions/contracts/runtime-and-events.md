# Runtime, Tool, Context & Event Contracts

**Feature**: `031-skills-workspace-instructions`  
**Date**: 2026-12-26  
**Spec**: [spec.md](../spec.md) | **Research**: [research.md](../research.md)

---

## 1. Built-In Server-Owned `read_skill` Capability Contract

### Tool Definition
- **Tool ID**: `"studio:read_skill"`
- **Function Call Name**: `"read_skill"` (added to `isReservedStudioCallName` in `src/tools/studioToolCatalog.ts` and enforced in `src/agents/runtime/toolBinding.ts` so user tools cannot shadow it)
- **Category**: `"function"`
- **Impact**: `"read-only"`
- **Execution Policy**: `{ requiresApproval: false, idempotency: "optional", retryable: true }`
- **System Flag**: `isSystem: true`
- **Human Approval Gate**: **NEVER** triggered (`impact === "read-only"` and `requiresApproval === false`)
- **Step Budget**: Every model turn invoking `read_skill` counts as 1 step toward `effectiveStep.maxToolSteps` (default `5`, range `1–10`)

### Binding Rules (Backend & Mode Matrix)

| Agent Backend | Explicit `executionMode` | Effective Enabled Skills | Derived Mode | `skill_catalog` Injected? | `read_skill` Bound? | Skill Provenance |
| --- | --- | --- | --- | --- | --- | --- |
| `api` | `undefined` (`Auto`) | `>= 1` (even if `activeTools: []` or `agent.tools: []`) | `"react"` | Yes (compact catalog) | Yes | `available_on_demand` |
| `api` | `"react"` | `>= 1` | `"react"` | Yes (compact catalog) | Yes | `available_on_demand` |
| `api` | `"single_turn"` | `>= 1` | `"single_turn"` | No | No | `not_loaded_by_backend` |
| `api` | any | `0` (`activeSkills: []` or none attached/enabled) | Existing rule | No | No | `disabled` / none |
| `local` | any | `>= 1` | `"single_turn"` | No | No | `not_loaded_by_backend` |
| `cli` (`codex`, `claude-code`, `agy`, `cursor`, `grok`) | any | `>= 1` | Existing CLI | No (never in v1) | No (never in `resolvedTools` / Codex MCP) | `not_loaded_by_backend` |

### Input Schema
```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["slug"],
  "properties": {
    "slug": {
      "type": "string",
      "minLength": 1,
      "maxLength": 64,
      "description": "The slug of one of the available skills listed in the Available Skills catalog."
    }
  }
}
```

### Server Authorization & Fail-Closed Output Contract
When invoked during an API ReAct step:
1. Resolve `authorizedSkills` exclusively from the trusted server-side run/step snapshot (filtered to `tenantId === caller.tenantId || skill.isSystem`, `skill.enabled === true`, and `effectiveStep.skillIds.includes(skill.id)`). Never read arbitrary DB skills outside the step snapshot and never trust caller-supplied skill text or tenant claims.
2. Match `input.slug` against `authorizedSkills`.
3. **If missing, disabled, excluded by step `activeSkills`, or belonging to another tenant**:
   Return an indistinguishable fail-closed error envelope:
   ```json
   {
     "ok": false,
     "error": {
       "code": "RESOURCE_UNAVAILABLE",
       "message": "Requested skill is unavailable for this step.",
       "retryable": false
     }
   }
   ```
4. **If authorized**:
   Return bounded (≤ 64 KB), secret-redacted (`sanitizePreviewText`) instructions:
   ```json
   {
     "ok": true,
     "data": {
       "id": "skill_01...",
       "slug": "code-review-checklist",
       "name": "Code Review Checklist",
       "version": 2,
       "instructions": "# Code Review Checklist\n...",
       "byteSize": 1842,
       "truncated": false
     }
   }
   ```

### Compact Skill Catalog Prompt Format (`skill_catalog` Context Item)
Injected at `PRIORITY.SKILL_CATALOG = 97`:
```text
## Available Skills (On-Demand via read_skill)
You have access to the following reusable playbooks. Only short summaries are loaded here.
Call the `read_skill` tool with `{ "slug": "<slug>" }` when a task matches a skill to load its full instructions.

- `code-review-checklist` — Code Review Checklist: Structured security and regression checklist for pull request reviews.
- `sql-migration-audit` — SQL Migration Audit: Verify tenant RLS, grants, and rollback safety for schema migrations.
```
- Strictly omits full `instructions` bodies.
- Bounded to a maximum catalog byte cap (`8 KB`, safely truncating extreme counts with a count note).

---

## 2. Context Assembly Priority & Workspace Instruction Matrix

### `ContextSource` Priority Order (`src/agents/runtime/contextAssembler.ts`)

| Priority | `ContextSource` | Behavior |
| --- | --- | --- |
| `100` | `"system"` | Layer 1 — Agent Base Role Prompt (`required: true`) |
| `98` | `"workspace_instructions"` | Layer 3 — Bounded, redacted `AGENTS.md` content (API & local opt-in ONLY; NEVER CLI) |
| `97` | `"skill_catalog"` | Layer 2 — Compact skill catalog (API ReAct/Auto ONLY; NEVER CLI or `local` or `single_turn`) |
| `95` | `"step_instruction"` | Workflow step task instruction (`required: true`) |
| `91` / `90` | `"task"` | Incoming input / task prompt (`required: true`) |
| `70` | `"handoff"` | Upstream node results |
| `65` | `"working_memory"` | Working memory |
| `60` | `"runtime_state"` | Branch/runtime state |
| `50` | `"long_term_memory"` | Long-term memory |
| `40` | `"history"` | Conversation history |
| `30` | `"previous_output"` | Previous output |
| `10` | `"metadata"` | Metadata |

### Workspace Instructions (`AGENTS.md`) Runtime Matrix

| Agent Backend | `includeWorkspaceInstructions` | Workspace Binding Resolved? | Injected by Studio? | Provenance Status |
| --- | --- | --- | --- | --- |
| `api` | `false` / `undefined` (default) | Any | No | `not_loaded_by_backend` |
| `api` | `true` | Bound (`workspace` or `agent_root`) with `AGENTS.md` | Yes (bounded ≤ 32 KB aggregate, redacted, grouped per repo) | `injected_by_studio` |
| `api` | `true` | Unbound / no `AGENTS.md` / boundary error | No (records warning) | `not_loaded_by_backend` |
| `local` | `false` / `undefined` (default) | Any | No | `not_loaded_by_backend` |
| `local` | `true` | Bound with `AGENTS.md` (when `LocalAgentExecutor` reads `workspace_instructions` from `assembledContext`) | Yes (bounded ≤ 32 KB aggregate, redacted) | `injected_by_studio` |
| `cli` (`codex`, `claude-code`, `agy`, `cursor`, `grok`) | Rejected by validation if `true`; defense-in-depth ignored at runtime (never double-injected) | Bound with provider-matched files | **NEVER** | `auto_discovered_by_cli` (for files matching provider) / `not_loaded_by_backend` (for files not loaded by that provider) |

### Step Workspace Binding Precedence (Server-Resolved)
1. **Run / Task-bound workspace**: `run.taskId` -> load authoritative `task` from `studioStore` -> scan all active `WorkspaceRepositoryMembership` working copies for `task.workspaceId` (or all active project repos if implicit default workspace `task.workspaceId === null`).
2. **Optional workflow / node workspace binding**: `node.config.workspaceId` (or workflow workspace binding if configured), verified via `studioStore.getWorkspace(id, principal)`.
3. **Agent configured workspace root**: `agent.executionPolicy.workspaceRoot`, verified via `SandboxExecutionBarrier.assertWorkspaceConfinement`.
4. **Unbound**: `{ source: "unbound", repositories: [], files: [], truncatedByCaps: false, warnings: [] }`.

---

## 3. Runtime Provenance & Tool Trace Event Contracts

### 3.1 `agent.context_resolved` Event
Registered in `RunEventType` (`packages/types/src/index.ts`), `AgentExecutionEventType` (`src/agents/runtime/types.ts`), `SHARED_EVENT_TYPES` (`src/agents/runtime/mapAgentExecutionEvent.ts`), and `readableAgentText.ts`.

Emitted **once per attempt** right after `node.started` / context assembly (before invoking the model/CLI process), carrying `runId`, `nodeId`, `agentId`.

**Payload Schema (Redaction-Safe & `streamText`-Safe)**:
- **CRITICAL**: No top-level `content`, `text`, `output`, `delta`, or `chunk` fields; no `*Tokens` keys outside `langGraphEventAdapter.ts` allowlist (use `byteSize` and `tokenCount`!).

```json
{
  "backendType": "api",
  "provider": "openai",
  "executionMode": "react",
  "workspaceBinding": {
    "source": "workspace",
    "workspaceId": "ws_123"
  },
  "workspaceInstructions": {
    "provenance": "injected_by_studio",
    "byteSize": 2410,
    "tokenCount": 603,
    "truncated": false,
    "files": [
      {
        "kind": "agents_md",
        "repositoryId": "repo_1",
        "repositoryName": "multi-agent",
        "relativePath": "AGENTS.md",
        "sha256": "a1b2c3...",
        "byteSize": 2410,
        "provenance": "injected_by_studio",
        "discoveredForProviders": ["codex", "agy", "cursor", "grok"]
      }
    ]
  },
  "skills": {
    "provenance": "available_on_demand",
    "catalogByteSize": 312,
    "tokenCount": 78,
    "truncated": false,
    "items": [
      {
        "id": "skill_01",
        "slug": "code-review-checklist",
        "name": "Code Review Checklist",
        "version": 2,
        "provenance": "available_on_demand",
        "source": "studio"
      }
    ]
  },
  "warnings": []
}
```
- Bounded to max 32 workspace file entries and max 32 skill entries per event (fitting comfortably under `RUN_EVENT_MAX_PAYLOAD_BYTES = 64 KB`). `workspaceInstructions.truncated` is `true` if either byte content or the >32 file list was truncated; `skills.truncated` is `true` if the catalog or >32 skill list was truncated.

### 3.2 `read_skill` Standard `tool.*` Events
Emitted by `ApiAgentExecutor` during ReAct execution using existing `tool.started`, `tool.completed`, and `tool.failed` event types (correlatable by `toolCallId` in both live runs and replay):

- **`tool.started`**:
  ```json
  {
    "toolId": "studio:read_skill",
    "toolName": "read_skill",
    "toolCallId": "call_abc",
    "arguments": { "slug": "code-review-checklist" }
  }
  ```
- **`tool.completed`**:
  ```json
  {
    "toolId": "studio:read_skill",
    "toolName": "read_skill",
    "toolCallId": "call_abc",
    "durationMs": 4,
    "skill": {
      "id": "skill_01",
      "slug": "code-review-checklist",
      "version": 2,
      "ok": true,
      "byteSize": 1842,
      "truncated": false
    }
  }
  ```
- **`tool.failed`** (or denied `tool.completed` with `ok: false`):
  ```json
  {
    "toolId": "studio:read_skill",
    "toolName": "read_skill",
    "toolCallId": "call_abc",
    "durationMs": 2,
    "error": "Requested skill is unavailable for this step.",
    "skill": {
      "slug": "forbidden-skill",
      "ok": false,
      "code": "RESOURCE_UNAVAILABLE"
    }
  }
  ```

### 3.3 Inspector Projection Contract (`runCanvasProjection.ts` & `liveCanvas.types.ts`)
Both `NodeExecutionView` and `NodeExecutionAttemptView` add:
- `contextProvenance?: NodeContextProvenanceView` (parsed from the attempt's `agent.context_resolved` event)
- `invokedSkills: Array<{ slug: string; id?: string; version?: number; ok: boolean; toolCallId: string; sequence?: number }>` (extracted from `tool.completed` / `tool.failed` where `toolName === "read_skill"` or `toolId === "studio:read_skill"`)

In `NodeExecutionInspector.tsx`, the compact **"Active Instructions & Skills"** section joins `contextProvenance.skills.items` with `invokedSkills` (matched by `slug`) so skills actually invoked via `read_skill` are visually highlighted with an `"Invoked"` badge and version, while uninvoked skills remain visibly listed as `"Available (unused)"`.
