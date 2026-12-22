import type { Hono } from "hono";
import {
  credentialIssues,
  isCustomCatalogKind,
  isDiscoverableBackendType,
  isValidModelId,
  isValidProviderId,
  isValidReasoningEffortValue,
  type CustomCatalogEntry,
  type CustomCatalogKind,
} from "@multi-agent/types";
import {
  CapabilityDiscoveryService,
  mergeCustomModels,
  mergeCustomProviders,
  validateLocalOriginAllowed,
  validateRequestedCliExecutable,
} from "../../../../../src/agents/runtime/capabilityDiscovery";
import type { RequestPrincipal } from "../../auth/principal";
import { ApiError, requirePrincipalPermission, type PrincipalVariables } from "../shared/http";

export interface CustomCatalogRepository {
  list(organizationId: string): Promise<CustomCatalogEntry[]>;
  add(
    organizationId: string,
    input: { kind: CustomCatalogKind; provider?: string; value: string; createdBy: string },
  ): Promise<CustomCatalogEntry>;
  remove(organizationId: string, id: string): Promise<boolean>;
}

export const MAX_CUSTOM_CATALOG_ENTRIES = 200;

/**
 * Simple in-memory custom catalog repository for tests and fallback environments.
 * Production deployments pass a PostgreSQL-backed repository.
 */
export class InMemoryCustomCatalogRepository implements CustomCatalogRepository {
  private readonly items = new Map<string, Array<CustomCatalogEntry & { organizationId: string }>>();

  async list(organizationId: string): Promise<CustomCatalogEntry[]> {
    return (this.items.get(organizationId) ?? []).map(({ organizationId: _org, ...entry }) => entry);
  }

  async add(
    organizationId: string,
    input: { kind: CustomCatalogKind; provider?: string; value: string; createdBy: string },
  ): Promise<CustomCatalogEntry> {
    const list = this.items.get(organizationId) ?? [];
    const normalizedProvider = input.provider?.trim().toLowerCase() || undefined;
    const existing = list.find(
      (item) =>
        item.kind === input.kind &&
        (item.provider?.toLowerCase() || undefined) === normalizedProvider &&
        item.value === input.value,
    );
    if (existing) {
      const { organizationId: _org, ...entry } = existing;
      return entry;
    }
    if (list.length >= MAX_CUSTOM_CATALOG_ENTRIES) {
      throw new ApiError(400, `Custom catalog limit reached (maximum ${MAX_CUSTOM_CATALOG_ENTRIES} entries per organization).`);
    }
    const created: CustomCatalogEntry & { organizationId: string } = {
      id: crypto.randomUUID(),
      organizationId,
      kind: input.kind,
      ...(normalizedProvider ? { provider: normalizedProvider } : {}),
      value: input.value,
      createdAt: new Date().toISOString(),
    };
    list.push(created);
    this.items.set(organizationId, list);
    const { organizationId: _org, ...entry } = created;
    return entry;
  }

  async remove(organizationId: string, id: string): Promise<boolean> {
    const list = this.items.get(organizationId) ?? [];
    const idx = list.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    list.splice(idx, 1);
    this.items.set(organizationId, list);
    return true;
  }
}

export interface RegisterCapabilityRoutesOptions {
  discovery?: CapabilityDiscoveryService;
  customCatalog?: CustomCatalogRepository;
  env?: Readonly<Record<string, string | undefined>>;
}

function orgIdFor(principal: RequestPrincipal): string {
  const orgId = principal.organizationId ?? principal.tenantId;
  if (!orgId) {
    throw new ApiError(400, "An active organization is required.");
  }
  return orgId;
}

function validateCustomCatalogValue(kind: CustomCatalogKind, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ApiError(400, "Value is required.");
  }
  const trimmed = value.trim();
  if (credentialIssues(trimmed).length > 0) {
    throw new ApiError(400, "Credentials cannot be stored in the custom catalog.");
  }
  if (kind === "provider" && !isValidProviderId(trimmed)) {
    throw new ApiError(400, "Provider ID must be 1–128 characters without whitespace or control characters.");
  }
  if (kind === "model" && !isValidModelId(trimmed)) {
    throw new ApiError(400, "Model ID must be 1–128 characters without whitespace or control characters.");
  }
  if (kind === "reasoningEffort" && !isValidReasoningEffortValue(trimmed)) {
    throw new ApiError(400, "Reasoning effort must be 1–64 characters matching [A-Za-z0-9][A-Za-z0-9._:-]*.");
  }
  return trimmed;
}

/**
 * Register read-only capability discovery routes and optional org-scoped custom
 * catalog routes. MUST be registered before `/agents/:id`.
 */
export function registerCapabilityRoutes(
  app: Hono<{ Variables: PrincipalVariables }>,
  options: RegisterCapabilityRoutesOptions = {},
): void {
  const env = options.env ?? process.env;
  const discovery = options.discovery ?? new CapabilityDiscoveryService({ env });
  const customCatalog = options.customCatalog;

  app.get("/agents/capabilities", async (c) => {
    const rawType = c.req.query("type")?.trim().toLowerCase();
    if (!isDiscoverableBackendType(rawType)) {
      throw new ApiError(400, 'Query parameter "type" must be one of: cli, api, local.');
    }
    const refresh = c.req.query("refresh") === "true";
    let result = await discovery.discoverProviders(rawType, refresh);
    if (customCatalog) {
      const principal = c.get("principal");
      const orgId = principal.organizationId ?? principal.tenantId;
      if (orgId) {
        const entries = await customCatalog.list(orgId);
        result = mergeCustomProviders(result, entries);
      }
    }
    return c.json(result);
  });

  app.get("/agents/models", async (c) => {
    const rawType = c.req.query("type")?.trim().toLowerCase();
    if (!isDiscoverableBackendType(rawType)) {
      throw new ApiError(400, 'Query parameter "type" must be one of: cli, api, local.');
    }
    const provider = c.req.query("provider")?.trim();
    if (!provider || !isValidProviderId(provider)) {
      throw new ApiError(400, 'Query parameter "provider" must be a valid provider ID.');
    }
    const baseUrl = c.req.query("baseUrl")?.trim() || undefined;
    const executable = c.req.query("executable")?.trim() || undefined;
    const refresh = c.req.query("refresh") === "true";

    if (rawType === "cli" && executable) {
      const check = validateRequestedCliExecutable(provider, executable, env);
      if (!check.ok) {
        throw new ApiError(400, check.message);
      }
    }
    if (rawType === "local" && baseUrl) {
      const check = validateLocalOriginAllowed(baseUrl, env);
      if (!check.ok) {
        throw new ApiError(400, check.message);
      }
    }

    let result = await discovery.discoverModels({
      type: rawType,
      provider,
      baseUrl,
      executable,
      refresh,
    });
    if (customCatalog) {
      const principal = c.get("principal");
      const orgId = principal.organizationId ?? principal.tenantId;
      if (orgId) {
        const entries = await customCatalog.list(orgId);
        result = mergeCustomModels(result, entries);
      }
    }
    return c.json(result);
  });

  if (customCatalog) {
    app.get("/agents/catalog/custom", async (c) => {
      const orgId = orgIdFor(c.get("principal"));
      const entries = await customCatalog.list(orgId);
      return c.json({ entries });
    });

    app.post("/agents/catalog/custom", async (c) => {
      const principal = c.get("principal");
      requirePrincipalPermission(principal, "resources.write");
      const orgId = orgIdFor(principal);
      const body = await c.req.json<{ kind?: unknown; provider?: unknown; value?: unknown }>().catch(() => ({
        kind: undefined,
        provider: undefined,
        value: undefined,
      }));
      if (!isCustomCatalogKind(body.kind)) {
        throw new ApiError(400, 'Field "kind" must be one of: provider, model, reasoningEffort.');
      }
      const value = validateCustomCatalogValue(body.kind, body.value);
      let provider: string | undefined;
      if (body.provider !== undefined && body.provider !== null && String(body.provider).trim() !== "") {
        const rawProvider = String(body.provider).trim();
        if (!isValidProviderId(rawProvider)) {
          throw new ApiError(400, "Provider ID must be 1–128 characters without whitespace or control characters.");
        }
        provider = rawProvider;
      }
      const created = await customCatalog.add(orgId, {
        kind: body.kind,
        provider,
        value,
        createdBy: principal.userId,
      });
      return c.json(created, 201);
    });

    app.delete("/agents/catalog/custom/:id", async (c) => {
      const principal = c.get("principal");
      requirePrincipalPermission(principal, "resources.write");
      const orgId = orgIdFor(principal);
      const removed = await customCatalog.remove(orgId, c.req.param("id"));
      if (!removed) {
        throw new ApiError(404, "Custom catalog entry not found.");
      }
      return c.json({ ok: true });
    });
  }
}
