import type { ToolRecord } from "@multi-agent/types";
import { STUDIO_OPERATIONS, STUDIO_TASK_LEGACY, type StudioOperation } from "./studioToolContracts";

const descriptors = [
  {
    "name": "task_get",
    "description": "Read a task's current board status and revision by ID. Request comments when needed.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "taskId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "includeComments": {
          "type": "boolean",
          "default": false
        },
        "commentLimit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 50,
          "default": 20
        },
        "commentOffset": {
          "type": "integer",
          "minimum": 0,
          "default": 0
        }
      },
      "required": [
        "taskId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "task_create",
    "description": "Create one persistent Studio board task in an existing project. Use the same request ID to retry.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "requestId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Use a fresh ID for a new action. Repeat this exact ID and input after lost or retryable responses.",
          "pattern": "\\S"
        },
        "title": {
          "type": "string",
          "minLength": 1,
          "pattern": "\\S",
          "maxLength": 200
        },
        "projectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "workspaceId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Required when the project has explicit active workspaces.",
          "pattern": "\\S"
        },
        "description": {
          "type": "string",
          "maxLength": 2000
        },
        "priority": {
          "type": "string",
          "enum": [
            "high",
            "medium",
            "low"
          ],
          "default": "medium"
        },
        "status": {
          "type": "string",
          "enum": [
            "backlog",
            "ready",
            "queued",
            "running",
            "blocked",
            "waiting_for_human",
            "cancelled",
            "todo",
            "planning",
            "in_progress",
            "waiting_tool",
            "review",
            "in_review",
            "paused"
          ],
          "default": "backlog"
        },
        "parentTaskId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "dependencyTaskIds": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "pattern": "\\S"
          },
          "maxItems": 100
        },
        "workflowId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "primaryAgentId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "additionalAgentIds": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "pattern": "\\S"
          },
          "maxItems": 31
        }
      },
      "required": [
        "requestId",
        "title",
        "projectId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "task_transition",
    "description": "Move a task's card using the revision you observed. This is a board action.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "requestId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Use a fresh ID for a new action. Repeat this exact ID and input after lost or retryable responses.",
          "pattern": "\\S"
        },
        "taskId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "targetStatus": {
          "type": "string",
          "enum": [
            "backlog",
            "ready",
            "queued",
            "running",
            "blocked",
            "waiting_for_human",
            "completed",
            "failed",
            "cancelled",
            "todo",
            "planning",
            "in_progress",
            "waiting_tool",
            "review",
            "in_review",
            "done",
            "paused"
          ]
        },
        "expectedRevision": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Opaque revision returned by a previous task result.",
          "pattern": "\\S"
        },
        "reason": {
          "type": "string",
          "maxLength": 500
        }
      },
      "required": [
        "requestId",
        "taskId",
        "targetStatus",
        "expectedRevision"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "task_list",
    "description": "List visible board tasks with optional status, project, workspace or assignee filters.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "status": {
          "type": "string",
          "enum": [
            "backlog",
            "ready",
            "queued",
            "running",
            "blocked",
            "waiting_for_human",
            "completed",
            "failed",
            "cancelled",
            "todo",
            "planning",
            "in_progress",
            "waiting_tool",
            "review",
            "in_review",
            "done",
            "paused"
          ]
        },
        "projectId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "workspaceId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "assigneeId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "offset": {
          "type": "integer",
          "minimum": 0,
          "default": 0
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100,
          "default": 20
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "task_bulk_create",
    "description": "Create one batch of tasks. Either every item is saved or the batch fails.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "requestId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Use a fresh ID for a new action. Repeat this exact ID and input after lost or retryable responses.",
          "pattern": "\\S"
        },
        "tasks": {
          "type": "array",
          "minItems": 1,
          "maxItems": 100,
          "items": {
            "type": "object",
            "properties": {
              "title": {
                "type": "string",
                "minLength": 1,
                "pattern": "\\S",
                "maxLength": 200
              },
              "projectId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "pattern": "\\S"
              },
              "workspaceId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "Required when the project has explicit active workspaces.",
                "pattern": "\\S"
              },
              "description": {
                "type": "string",
                "maxLength": 2000
              },
              "priority": {
                "type": "string",
                "enum": [
                  "high",
                  "medium",
                  "low"
                ],
                "default": "medium"
              },
              "status": {
                "type": "string",
                "enum": [
                  "backlog",
                  "ready",
                  "queued",
                  "running",
                  "blocked",
                  "waiting_for_human",
                  "cancelled",
                  "todo",
                  "planning",
                  "in_progress",
                  "waiting_tool",
                  "review",
                  "in_review",
                  "paused"
                ],
                "default": "backlog"
              },
              "parentTaskId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "pattern": "\\S"
              },
              "dependencyTaskIds": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200,
                  "pattern": "\\S"
                },
                "maxItems": 100
              },
              "workflowId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "pattern": "\\S"
              },
              "primaryAgentId": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "pattern": "\\S"
              },
              "additionalAgentIds": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 200,
                  "pattern": "\\S"
                },
                "maxItems": 31
              }
            },
            "required": [
              "title",
              "projectId"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "requestId",
        "tasks"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "task_assign",
    "description": "Set a task's primary and optional additional assignees to existing agents.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "requestId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Use a fresh ID for a new action. Repeat this exact ID and input after lost or retryable responses.",
          "pattern": "\\S"
        },
        "taskId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "primaryAgentId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "additionalAgentIds": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "pattern": "\\S"
          },
          "maxItems": 31
        }
      },
      "required": [
        "requestId",
        "taskId",
        "primaryAgentId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "task_comment_add",
    "description": "Post a comment on a Studio task as the invoking agent.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "requestId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Use a fresh ID for a new action. Repeat this exact ID and input after lost or retryable responses.",
          "pattern": "\\S"
        },
        "taskId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "pattern": "\\S"
        },
        "content": {
          "type": "string",
          "minLength": 1,
          "pattern": "\\S",
          "description": "Nonblank comment. The limit is 10,000 characters after trimming."
        }
      },
      "required": [
        "requestId",
        "taskId",
        "content"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "agent_create",
    "description": "Register a persistent Studio agent that users can assign work to later.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "requestId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "Use a fresh ID for a new action. Repeat this exact ID and input after lost or retryable responses.",
          "pattern": "\\S"
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "pattern": "\\S"
        },
        "description": {
          "type": "string"
        },
        "instructions": {
          "type": "string"
        },
        "executionProfile": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "An approved Studio provider/model profile. Omit to use the permitted default.",
          "pattern": "\\S"
        },
        "toolGrants": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "toolName": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "An eligible tool's discoverable name for which you have delegation authority.",
                "pattern": "\\S"
              },
              "accessLevel": {
                "type": "string",
                "enum": [
                  "read",
                  "write"
                ]
              },
              "resourceScope": {
                "description": "Defaults to the selected tool's organization-level scope. Provide a narrower scope when required.",
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "const": "organization"
                      }
                    },
                    "required": [
                      "kind"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "const": "project"
                      },
                      "projectId": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200,
                        "pattern": "\\S"
                      }
                    },
                    "required": [
                      "kind",
                      "projectId"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "const": "workspace"
                      },
                      "workspaceId": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200,
                        "pattern": "\\S"
                      }
                    },
                    "required": [
                      "kind",
                      "workspaceId"
                    ],
                    "additionalProperties": false
                  }
                ]
              }
            },
            "required": [
              "toolName",
              "accessLevel"
            ],
            "additionalProperties": false
          },
          "description": "Explicit invocation grants. Omit for an agent with no initial grants."
        }
      },
      "required": [
        "requestId",
        "name"
      ],
      "additionalProperties": false
    }
  }
];

export const READ_SKILL_CALL_NAME = "read_skill" as const;
export const READ_SKILL_TOOL_ID = "studio:read_skill" as const;

export function studioToolId(name: string): string {
  return `studio:${name}`;
}

export function studioOperation(id: string): StudioOperation | undefined {
  return STUDIO_OPERATIONS.find((operation) => studioToolId(operation) === id);
}

export function isBuiltInReadSkillTool(id: string): boolean {
  return id === READ_SKILL_TOOL_ID;
}

export function normalizedToolCallName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^[^a-zA-Z_]+/, "_").slice(0, 64) || "tool";
}

export function isReservedStudioCallName(name: string): boolean {
  const normalized = normalizedToolCallName(name).toLowerCase();
  if (normalized === READ_SKILL_CALL_NAME) return true;
  return STUDIO_OPERATIONS.some((operation) => operation === normalized);
}

export function readSkillToolDescriptor(): ToolRecord {
  return {
    id: READ_SKILL_TOOL_ID,
    name: READ_SKILL_CALL_NAME,
    description:
      "Read the full markdown instructions for one enabled reusable skill listed in the Available Skills catalog.",
    category: "function",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["slug"],
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description: "The slug of one of the available skills listed in the Available Skills catalog.",
        },
      },
    },
    outputSchema: { type: "object" },
    enabled: true,
    impact: "read-only",
    executionPolicy: { requiresApproval: false, idempotency: "optional", retryable: true },
    configuration: {},
    metadata: {},
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    isSystem: true,
  };
}

export function isProtectedStudioTool(tool: Pick<ToolRecord, "id" | "name">): boolean {
  return Boolean(studioOperation(tool.id)) || tool.name === STUDIO_TASK_LEGACY;
}

export function studioToolDescriptor(id: string): ToolRecord | undefined {
  const descriptor = descriptors.find((entry) => studioToolId(entry.name) === id);
  if (!descriptor) return undefined;
  const read = descriptor.name === "task_get" || descriptor.name === "task_list";
  return {
    id,
    name: descriptor.name,
    description: descriptor.description,
    category: "function",
    inputSchema: structuredClone(descriptor.inputSchema),
    outputSchema: { type: "object" },
    enabled: true,
    impact: read ? "read-only" : "write",
    executionPolicy: { requiresApproval: false, idempotency: "optional", retryable: true },
    configuration: {},
    metadata: {},
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    isSystem: true,
  };
}

export function studioToolCatalog(operations: readonly StudioOperation[] = STUDIO_OPERATIONS): ToolRecord[] {
  return operations.map((operation) => studioToolDescriptor(studioToolId(operation))!);
}
