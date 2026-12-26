import type { ToolRecord } from "@multi-agent/types";
import { MAX_SKILL_INSTRUCTIONS_BYTES, enforceSchema, sanitizePreviewText, utf8ByteLength, type JsonSchema } from "@multi-agent/types";
import { toolExecutorFactory } from "./toolExecutorFactory";
import type { ToolExecutorFactory } from "./toolExecutorFactory";
import { boundJsonValue, boundedBytesFromEnvironment } from "../runtime/boundedValue";
import type { CredentialGateway } from "../security/credentialGateway";
import { mcpManagedPolicy } from "./mcpManagedPolicy";
import type { StudioCallContext, StudioToolRuntimeAdapter } from "./studioToolContracts";
import { STUDIO_TASK_LEGACY, studioFailure } from "./studioToolContracts";
import { isBuiltInReadSkillTool, isProtectedStudioTool } from "./studioToolCatalog";

import { ToolPolicyError } from "./errors";
export { ToolPolicyError } from "./errors";

export interface ToolIdempotencyStore {
  get(key: string): Promise<Record<string, unknown> | undefined> | (Record<string, unknown> | undefined);
  set(key: string, value: Record<string, unknown>): Promise<void> | void;
}

class InMemoryToolIdempotencyStore implements ToolIdempotencyStore {
  private readonly values = new Map<string, Record<string, unknown>>();
  get(key: string) { return this.values.get(key); }
  set(key: string, value: Record<string, unknown>) {
    if (this.values.size >= 10_000 && !this.values.has(key)) this.values.delete(this.values.keys().next().value!);
    this.values.set(key, structuredClone(value));
  }
}

export type AgentToolRuntime = Pick<ToolRuntime, "execute"> & Partial<Pick<ToolRuntime, "discoverStudioTools" | "handlesStudioTool" | "releaseStudioStep">>;

/** Server-side tool boundary: impact policy and timeout apply before category dispatch. */
export class ToolRuntime {
  constructor(
    private readonly timeoutMs = configuredTimeout(),
    private readonly allowSideEffects = process.env.TOOL_ALLOW_SIDE_EFFECTS === "true",
    private readonly executors: Pick<ToolExecutorFactory, "create"> = toolExecutorFactory,
    private readonly maxOutputBytes = boundedBytesFromEnvironment(process.env.TOOL_MAX_OUTPUT_BYTES, 256 * 1024),
    private readonly credentialGateway?: CredentialGateway,
    private readonly idempotency: ToolIdempotencyStore = new InMemoryToolIdempotencyStore(),
    private readonly studio?: StudioToolRuntimeAdapter,
  ) {}
  handlesStudioTool(tool: ToolRecord): boolean {
    return this.studio?.handles(tool) ?? isProtectedStudioTool(tool);
  }

  async discoverStudioTools(tools: ToolRecord[], context: StudioCallContext): Promise<ToolRecord[]> {
    return this.studio ? this.studio.discover(tools, context) : tools.filter((tool) => !isProtectedStudioTool(tool));
  }

  releaseStudioStep(context: StudioCallContext): void {
    this.studio?.releaseStep?.(context);
  }

  async execute(tool: ToolRecord, input: Record<string, unknown>, parentSignal?: AbortSignal, context?: StudioCallContext): Promise<Record<string, unknown>> {
    if (isBuiltInReadSkillTool(tool.id)) {
      return executeReadSkill(input, context);
    }
    if (this.studio?.handles(tool)) {
      const timeout = AbortSignal.timeout(this.timeoutMs);
      return this.studio.invoke(tool, input, context ?? {}, parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout);
    }
    if (isProtectedStudioTool(tool)) {
      if (tool.name === STUDIO_TASK_LEGACY) {
        const action = input.action ?? (input.params as Record<string, unknown> | undefined)?.action;
        return { success: false, action: typeof action === "string" ? action : "query_tasks",
          error: { code: "UNAUTHORIZED_ACTION", message: "The operation is not permitted." }, timestamp: new Date().toISOString() };
      }
      return studioFailure("PERMISSION_DENIED", "The operation is not permitted.");
    }
    if (this.studio && context && !await this.studio.authorizeRegularTool(tool, context)) {
      return studioFailure("PERMISSION_DENIED", "The operation is not permitted.");
    }
    if (!tool.enabled) throw new ToolPolicyError(`Tool "${tool.name}" is disabled.`);
    const policy = tool.executionPolicy ?? { requiresApproval: tool.impact !== "read-only", idempotency: tool.impact === "read-only" ? "optional" : "required", retryable: tool.impact === "read-only" } as const;
    if (tool.impact !== "read-only" && (!this.allowSideEffects && !context?.approvalGranted)) throw new ToolPolicyError(`Tool "${tool.name}" requires server approval because it is ${tool.impact}.`);
    const idempotencyKey = context?.idempotencyKey;
    if (policy.idempotency === "required" && !idempotencyKey) throw new ToolPolicyError(`Tool "${tool.name}" requires an idempotency key.`);
    const cacheKey = idempotencyKey ? `${context?.credentialPrincipal?.tenantId ?? "anonymous"}:${tool.id}:${idempotencyKey}` : undefined;
    if (cacheKey) {
      const cached = await this.idempotency.get(cacheKey);
      if (cached) return structuredClone(cached);
    }
    // Boundary: validate the declared input contract before the tool executes.
    // Stable codes make rejections machine-readable; diagnostics never echo values.
    enforceSchema(tool.inputSchema as JsonSchema, input, { code: "TOOL_INPUT_INVALID", phase: "tool input" });
    const managed = mcpManagedPolicy(tool);
    const allowedTimeout = context?.credentialPrincipal && managed?.tenants.has(context.credentialPrincipal.tenantId) &&
      managed.tools.has(managed.name) ? managed.timeoutMs : undefined;
    const deadline = AbortSignal.timeout(allowedTimeout ?? this.timeoutMs);
    const signal = parentSignal ? AbortSignal.any([parentSignal, deadline]) : deadline;
    const output = await this.executors.create(tool.category, tool.name).execute({ tool, input, signal, ...context, idempotencyKey });
    // Boundary: bound first, then validate the *bounded* output against the
    // declared output contract before it can reach events or persistence.
    const bounded = boundJsonValue(output, this.maxOutputBytes) as Record<string, unknown>;
    enforceSchema(tool.outputSchema as JsonSchema, bounded, { code: "TOOL_OUTPUT_INVALID", phase: "tool output" });
    if (cacheKey) await this.idempotency.set(cacheKey, bounded);
    return bounded;
  }
}
function configuredTimeout() { const value = Number(process.env.TOOL_MAX_DURATION_MS ?? 30_000); return Number.isInteger(value) && value >= 1_000 && value <= 60 * 60_000 ? value : 30_000; }

function executeReadSkill(input: Record<string, unknown>, context?: StudioCallContext): Record<string, unknown> {
  const rawSlug = typeof input?.slug === "string" ? input.slug.trim().toLowerCase() : "";
  if (!rawSlug || rawSlug.length > 64) {
    return studioFailure("RESOURCE_UNAVAILABLE", "Requested skill is unavailable for this step.");
  }
  const authorized = Array.isArray(context?.authorizedSkills) ? context!.authorizedSkills : [];
  const callerTenantId = context?.credentialPrincipal?.tenantId;
  const matched = authorized.find(
    (skill) =>
      skill.enabled !== false &&
      skill.slug.trim().toLowerCase() === rawSlug &&
      (skill.isSystem === true || (Boolean(callerTenantId) && Boolean(skill.tenantId) && skill.tenantId === callerTenantId)),
  );
  if (!matched) {
    return studioFailure("RESOURCE_UNAVAILABLE", "Requested skill is unavailable for this step.");
  }
  const redacted = sanitizePreviewText(matched.instructions);
  const rawBytes = utf8ByteLength(redacted);
  let instructions = redacted;
  let truncated = false;
  if (rawBytes > MAX_SKILL_INSTRUCTIONS_BYTES) {
    const buf = Buffer.from(redacted, "utf8");
    let end = MAX_SKILL_INSTRUCTIONS_BYTES;
    while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
    instructions = buf.subarray(0, end).toString("utf8");
    truncated = true;
  }
  return {
    ok: true,
    data: {
      id: matched.id,
      slug: matched.slug,
      name: matched.name,
      version: matched.version,
      instructions,
      byteSize: utf8ByteLength(instructions),
      truncated,
    },
  };
}
