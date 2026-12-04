import {
  createAgentRecord,
  createToolRecord,
  type AgentRecord,
  type McpDiscoverResponse,
  type McpImportToolsResponse,
  type McpServerSummary,
  type ToolRecord,
} from "@multi-agent/types";
import { createStudioRouter } from "../apps/server/src/api/studio";
import { StudioToolService } from "../apps/server/src/api/studio/toolService";
import { permissionsForRole } from "../apps/server/src/auth/organizationPermissions";
import {
  createInternalPrincipalAssertion,
  verifyInternalPrincipalAssertion,
  type AuthenticatedPrincipal,
} from "../src/auth/internalPrincipal";
import {
  EnvironmentCredentialGateway,
  type CredentialGateway,
  type CredentialGatewayRequest,
} from "../src/security/credentialGateway";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import {
  McpConfigurationError,
  McpUpstreamError,
  discoverMcpServerTools,
  listConfiguredMcpServerAliases,
} from "../src/tools/mcpToolExecutor";

const TEST_SECRET = "mcp-discovery-test-secret";

const ownerPrincipal: AuthenticatedPrincipal = {
  userId: "owner-1",
  tenantId: "org-alpha",
  organizationId: "org-alpha",
  permissions: permissionsForRole("owner"),
};

const memberPrincipal: AuthenticatedPrincipal = {
  userId: "member-1",
  tenantId: "org-alpha",
  organizationId: "org-alpha",
  permissions: permissionsForRole("member"),
};

const viewerPrincipal: AuthenticatedPrincipal = {
  userId: "viewer-1",
  tenantId: "org-alpha",
  organizationId: "org-alpha",
  permissions: permissionsForRole("viewer"),
};

const otherOrgPrincipal: AuthenticatedPrincipal = {
  userId: "other-owner",
  tenantId: "org-beta",
  organizationId: "org-beta",
  permissions: permissionsForRole("owner"),
};

function makeGateway(secret = "super-secret-mcp-token"): {
  gateway: CredentialGateway;
  issued: CredentialGatewayRequest[];
  consumed: CredentialGatewayRequest[];
} {
  const issued: CredentialGatewayRequest[] = [];
  const consumed: CredentialGatewayRequest[] = [];
  const gateway: CredentialGateway = {
    issue: async (request) => {
      issued.push(request);
      return { leaseId: `lease-${issued.length}`, expiresAt: Date.now() + 30_000 };
    },
    consume: async (_lease, request) => {
      consumed.push(request);
      return secret;
    },
  };
  return { gateway, issued, consumed };
}

function authHeaders(principal?: AuthenticatedPrincipal): HeadersInit {
  if (!principal) return { "Content-Type": "application/json" };
  return {
    "Content-Type": "application/json",
    "X-Multi-Agent-Principal": createInternalPrincipalAssertion(principal, TEST_SECRET),
  };
}

function makeRequest(path: string, method = "GET", body?: unknown, principal?: AuthenticatedPrincipal) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: authHeaders(principal),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function seedOrgWithRoles(store: InMemoryStudioStore) {
  const stamp = new Date().toISOString();
  await store.createOrganizationProfile(
    {
      id: "org-alpha",
      name: "Alpha Org",
      description: "",
      config: {},
      ownerId: ownerPrincipal.userId,
      status: "active",
      slug: "alpha-org",
      createdAt: stamp,
      updatedAt: stamp,
    },
    ownerPrincipal,
  );
  await store.saveMembership({
    organizationId: "org-alpha",
    userId: ownerPrincipal.userId,
    role: "owner",
    status: "active",
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
  await store.saveMembership({
    organizationId: "org-alpha",
    userId: memberPrincipal.userId,
    role: "member",
    status: "active",
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
  await store.saveMembership({
    organizationId: "org-alpha",
    userId: viewerPrincipal.userId,
    role: "viewer",
    status: "active",
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
  await store.createOrganizationProfile(
    {
      id: "org-beta",
      name: "Beta Org",
      description: "",
      config: {},
      ownerId: otherOrgPrincipal.userId,
      status: "active",
      slug: "beta-org",
      createdAt: stamp,
      updatedAt: stamp,
    },
    otherOrgPrincipal,
  );
  await store.saveMembership({
    organizationId: "org-beta",
    userId: otherOrgPrincipal.userId,
    role: "owner",
    status: "active",
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
}

describe("listConfiguredMcpServerAliases", () => {
  it("extracts sorted lowercase aliases for valid TOOL_MCP_<ALIAS>_URL entries only", () => {
    const aliases = listConfiguredMcpServerAliases({
      TOOL_MCP_GITHUB_URL: "https://mcp.github.internal/rpc",
      TOOL_MCP_MY_CRM_URL: "http://crm.internal:8080/mcp",
      TOOL_MCP_ALPHA_URL: "https://alpha.internal/mcp",
      // Non-matching / invalid entries that must be ignored:
      TOOL_MCP_GITHUB_TOKEN: "ghp_secret_should_never_appear",
      TOOL_SEARCH_WEB_URL: "https://search.internal",
      TOOL_MCP_EMPTY_URL: "",
      TOOL_MCP_WHITESPACE_URL: "   ",
      TOOL_MCP_BAD_PROTO_URL: "ftp://files.internal/mcp",
      TOOL_MCP_EMBEDDED_CREDS_URL: "https://user:pass@secret.internal/mcp",
      TOOL_MCP_MALFORMED_URL: "not-a-url",
      TOOL_MCP_123_URL: "https://numeric-start.internal/mcp",
      TOOL_MCP__LEADING_URL: "https://leading-underscore.internal/mcp",
      TOOL_MCP_DOUBLE__UNDER_URL: "https://double-underscore.internal/mcp",
    });

    expect(aliases).toEqual(["alpha", "github", "my_crm"]);
    const serialized = JSON.stringify(aliases);
    expect(serialized).not.toContain("https://");
    expect(serialized).not.toContain("ghp_secret");
    expect(serialized).not.toContain("user:pass");
  });
});

describe("discoverMcpServerTools", () => {
  it("performs Streamable HTTP JSON handshake with single-use credential lease", async () => {
    const { gateway, issued, consumed } = makeGateway("mcp-secret-token-xyz");
    const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];

    const fetchImpl = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      calls.push({ url: String(url), headers, body });

      if (body.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }), {
          status: 200,
          headers: { "content-type": "application/json", "mcp-session-id": "sess-42" },
        });
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      if (body.method === "tools/list") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                {
                  name: "search_issues",
                  description: "Search GitHub issues",
                  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
                },
                {
                  name: "get_repo",
                  description: "Fetch repository metadata",
                  inputSchema: { type: "object", properties: { owner: { type: "string" } } },
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected method: ${body.method}`);
    });

    const tools = await discoverMcpServerTools({
      alias: "github",
      gateway,
      fetchImpl,
      environment: { TOOL_MCP_GITHUB_URL: "https://github-mcp.internal/v1" },
      credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
    });

    expect(tools).toEqual([
      {
        name: "search_issues",
        description: "Search GitHub issues",
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      },
      {
        name: "get_repo",
        description: "Fetch repository metadata",
        inputSchema: { type: "object", properties: { owner: { type: "string" } } },
      },
    ]);

    expect(calls.map((c) => c.body.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(calls[0]!.headers.authorization).toBe("Bearer mcp-secret-token-xyz");
    expect(calls[1]!.headers["mcp-session-id"]).toBe("sess-42");
    expect(calls[2]!.headers["mcp-session-id"]).toBe("sess-42");
    expect(calls[1]!.body.id).toBeUndefined();

    expect(issued).toHaveLength(1);
    expect(consumed).toHaveLength(1);
    expect(issued[0]).toMatchObject({
      provider: "mcp",
      alias: "github",
      tenantId: "org-alpha",
      principalId: "owner-1",
      toolId: "mcp-discover:github",
      purpose: "mcp",
    });
    expect(issued[0]!.runId).toMatch(/^mcp-discover-/);
    expect(consumed[0]).toEqual(issued[0]);
    expect(JSON.stringify(tools)).not.toContain("mcp-secret-token-xyz");
  });

  it("supports SSE (text/event-stream) MCP responses", async () => {
    const { gateway } = makeGateway("sse-token");
    const fetchImpl = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "initialize") {
        const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } })}\n\n`;
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream", "mcp-session-id": "sse-sess-1" },
        });
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 200 });
      }
      const sse = [
        "event: message",
        `data: ${JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [{ name: "list_tickets", description: "List tickets", inputSchema: { type: "object", properties: {} } }],
          },
        })}`,
        "",
        "",
      ].join("\n");
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    });

    const tools = await discoverMcpServerTools({
      alias: "my_crm",
      gateway,
      fetchImpl,
      environment: { TOOL_MCP_MY_CRM_URL: "https://crm-mcp.internal/sse" },
      credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
      runId: "custom-discover-run",
    });

    expect(tools).toEqual([
      {
        name: "list_tickets",
        description: "List tickets",
        inputSchema: { type: "object", properties: {} },
      },
    ]);
  });

  it("paginates tools/list via nextCursor and enforces max 10 pages and max 200 tools bounds", async () => {
    const { gateway } = makeGateway("page-token");
    const cursorsSeen: Array<string | undefined> = [];

    const fetchImpl = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "initialize") {
        return new Response(JSON.stringify({ result: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 200 });
      }
      const cursor = body.params?.cursor as string | undefined;
      cursorsSeen.push(cursor);
      const pageNum = cursor ? Number(cursor.replace("page-", "")) : 0;
      const tools = Array.from({ length: 25 }, (_, idx) => ({
        name: `tool_p${pageNum}_${idx}`,
        description: `Tool ${pageNum}-${idx}`,
        inputSchema: { type: "object", properties: {} },
      }));
      return new Response(
        JSON.stringify({
          result: {
            tools,
            nextCursor: `page-${pageNum + 1}`,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const tools = await discoverMcpServerTools({
      alias: "bigserver",
      gateway,
      fetchImpl,
      environment: { TOOL_MCP_BIGSERVER_URL: "https://big.internal/mcp" },
      credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
    });

    // 25 tools/page * 8 pages = 200 tools (hits MAX_DISCOVERY_TOOLS = 200 before page 10)
    expect(tools).toHaveLength(200);
    expect(cursorsSeen).toEqual([undefined, "page-1", "page-2", "page-3", "page-4", "page-5", "page-6", "page-7"]);

    // Verify max 10 pages bound when pages have fewer tools (1 tool per page -> stops at 10 pages)
    let pageCalls = 0;
    const tenPageFetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "initialize") {
        return new Response(JSON.stringify({ result: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 200 });
      }
      pageCalls += 1;
      return new Response(
        JSON.stringify({
          result: {
            tools: [{ name: `paged_tool_${pageCalls}`, description: "ok", inputSchema: { type: "object" } }],
            nextCursor: `next-${pageCalls}`,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const tenPageTools = await discoverMcpServerTools({
      alias: "bigserver",
      gateway,
      fetchImpl: tenPageFetch,
      environment: { TOOL_MCP_BIGSERVER_URL: "https://big.internal/mcp" },
      credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
    });

    expect(pageCalls).toBe(10);
    expect(tenPageTools).toHaveLength(10);
  });

  it("sanitizes malformed tool entries, bounds description, falls back inputSchema, and deduplicates by name", async () => {
    const { gateway } = makeGateway("sanitize-token");
    const longDescription = "x".repeat(1500);

    const fetchImpl = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "initialize") {
        return new Response(JSON.stringify({ result: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 200 });
      }
      return new Response(
        JSON.stringify({
          result: {
            tools: [
              null,
              "not-an-object",
              { name: "", description: "empty name" },
              { name: "   ", description: "blank name" },
              { name: "bad\nname", description: "newline in name" },
              { name: "bad\rname", description: "cr in name" },
              { name: "bad\0name", description: "nul in name" },
              { name: "a".repeat(129), description: "too long name" },
              { name: "valid_tool", description: longDescription, inputSchema: ["not", "an", "object"] },
              { name: "valid_tool", description: "duplicate should be ignored", inputSchema: { type: "object" } },
              { name: "no_desc_tool", description: 42, inputSchema: null },
              {
                name: "trimmed_tool",
                description: "good",
                inputSchema: { type: "object", properties: { id: { type: "string" } } },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const tools = await discoverMcpServerTools({
      alias: "github",
      gateway,
      fetchImpl,
      environment: { TOOL_MCP_GITHUB_URL: "https://github-mcp.internal/rpc" },
      credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
    });

    expect(tools).toEqual([
      {
        name: "valid_tool",
        description: "x".repeat(1000),
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "no_desc_tool",
        description: "",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "trimmed_tool",
        description: "good",
        inputSchema: { type: "object", properties: { id: { type: "string" } } },
      },
    ]);
  });

  it("fails closed when server endpoint is unconfigured, invalid, or alias is unsafe", async () => {
    const { gateway, issued } = makeGateway("should-not-be-issued");
    const fetchImpl = jest.fn();

    await expect(
      discoverMcpServerTools({
        alias: "unconfigured",
        gateway,
        fetchImpl,
        environment: {},
        credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
      }),
    ).rejects.toBeInstanceOf(McpConfigurationError);

    await expect(
      discoverMcpServerTools({
        alias: "../escape",
        gateway,
        fetchImpl,
        environment: { TOOL_MCP_ESCAPE_URL: "https://mcp.internal" },
        credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
      }),
    ).rejects.toBeInstanceOf(McpConfigurationError);

    await expect(
      discoverMcpServerTools({
        alias: "github",
        gateway,
        fetchImpl,
        environment: { TOOL_MCP_GITHUB_URL: "https://user:pass@mcp.internal" },
        credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
      }),
    ).rejects.toBeInstanceOf(McpConfigurationError);

    expect(issued).toHaveLength(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("throws McpUpstreamError on upstream HTTP or JSON-RPC failure and works with EnvironmentCredentialGateway", async () => {
    const env = {
      TOOL_MCP_GITHUB_URL: "https://github-mcp.internal/rpc",
      TOOL_MCP_GITHUB_TOKEN: "env-mcp-secret",
    };
    const envGateway = new EnvironmentCredentialGateway(true, env, 10_000);
    const fetchImpl = jest.fn(async () => new Response("Internal error", { status: 500 }));

    await expect(
      discoverMcpServerTools({
        alias: "github",
        gateway: envGateway,
        fetchImpl,
        environment: env,
        credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
      }),
    ).rejects.toBeInstanceOf(McpUpstreamError);
  });
});

describe("Studio MCP server discovery & import service and HTTP routes", () => {
  const originalEnforcement = process.env.ORG_MEMBERSHIP_ENFORCEMENT;
  let store: InMemoryStudioStore;
  let environment: Record<string, string | undefined>;
  let discoverMock: jest.MockedFunction<typeof discoverMcpServerTools>;
  let app: ReturnType<typeof createStudioRouter>;
  let agent: AgentRecord;

  beforeAll(() => {
    process.env.ORG_MEMBERSHIP_ENFORCEMENT = "enforce";
  });

  afterAll(() => {
    if (originalEnforcement === undefined) delete process.env.ORG_MEMBERSHIP_ENFORCEMENT;
    else process.env.ORG_MEMBERSHIP_ENFORCEMENT = originalEnforcement;
  });

  beforeEach(async () => {
    store = new InMemoryStudioStore();
    await seedOrgWithRoles(store);

    environment = {
      TOOL_MCP_GITHUB_URL: "https://github-mcp.internal/v1",
      TOOL_MCP_GITHUB_TOKEN: "ghp_super_secret_token",
      TOOL_MCP_SLACK_URL: "https://slack-mcp.internal/v1",
    };

    discoverMock = jest.fn(async ({ alias }) => {
      if (alias === "github") {
        return [
          {
            name: "search_issues",
            description: "Search GitHub issues",
            inputSchema: { type: "object", properties: { query: { type: "string" } } },
          },
          {
            name: "create_pr",
            description: "Create pull request",
            inputSchema: { type: "object", properties: { title: { type: "string" } } },
          },
        ];
      }
      throw new McpConfigurationError(`MCP server "${alias}" has no server-configured endpoint.`);
    });

    agent = {
      ...createAgentRecord({ name: "Engineering Agent", tools: ["existing-tool-id"] }),
      id: "agent-eng",
      ownerId: ownerPrincipal.userId,
      tenantId: ownerPrincipal.tenantId,
      isSystem: false,
    };
    await store.saveAgent(agent, ownerPrincipal);

    const resolvePrincipal = (request: Request) => {
      const assertion = request.headers.get("X-Multi-Agent-Principal");
      if (!assertion) return null;
      return verifyInternalPrincipalAssertion(assertion, TEST_SECRET);
    };

    app = createStudioRouter(
      store,
      resolvePrincipal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        mcpDiscoverImpl: discoverMock,
        environment,
      },
    );
  });

  it("GET /mcp/servers returns env-configured and registered MCP servers without exposing URLs or tokens", async () => {
    const githubTool: ToolRecord = {
      ...createToolRecord({
        name: "GitHub Search Issues",
        category: "mcp",
        configuration: { server: "GitHub", tool: "search_issues" },
      }),
      id: "tool-gh-search",
      ownerId: ownerPrincipal.userId,
      tenantId: ownerPrincipal.tenantId,
      isSystem: false,
    };
    const orphanMcpTool: ToolRecord = {
      ...createToolRecord({
        name: "Legacy Jira Get",
        category: "mcp",
        configuration: { server: "jira", tool: "get_ticket" },
      }),
      id: "tool-jira-get",
      enabled: false,
      ownerId: ownerPrincipal.userId,
      tenantId: ownerPrincipal.tenantId,
      isSystem: false,
    };
    const nonMcpTool: ToolRecord = {
      ...createToolRecord({
        name: "HTTP Ping",
        category: "http",
        configuration: { url: "https://example.com" },
      }),
      id: "tool-http",
      ownerId: ownerPrincipal.userId,
      tenantId: ownerPrincipal.tenantId,
      isSystem: false,
    };
    const otherTenantTool: ToolRecord = {
      ...createToolRecord({
        name: "Beta Secret Tool",
        category: "mcp",
        configuration: { server: "beta_only", tool: "secret_op" },
      }),
      id: "tool-beta",
      ownerId: otherOrgPrincipal.userId,
      tenantId: otherOrgPrincipal.tenantId,
      isSystem: false,
    };

    await store.saveTool(githubTool, ownerPrincipal);
    await store.saveTool(orphanMcpTool, ownerPrincipal);
    await store.saveTool(nonMcpTool, ownerPrincipal);
    await store.saveTool(otherTenantTool, otherOrgPrincipal);

    const res = await app.fetch(makeRequest("/mcp/servers", "GET", undefined, ownerPrincipal));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { servers: McpServerSummary[] };
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("https://github-mcp.internal");
    expect(serialized).not.toContain("ghp_super_secret_token");
    expect(serialized).not.toContain("beta_only");

    expect(body.servers).toEqual([
      {
        alias: "github",
        configured: true,
        registeredToolCount: 1,
        registeredTools: [
          { id: "tool-gh-search", name: "GitHub Search Issues", toolName: "search_issues", enabled: true },
        ],
      },
      {
        alias: "jira",
        configured: false,
        registeredToolCount: 1,
        registeredTools: [
          { id: "tool-jira-get", name: "Legacy Jira Get", toolName: "get_ticket", enabled: false },
        ],
      },
      {
        alias: "slack",
        configured: true,
        registeredToolCount: 0,
        registeredTools: [],
      },
    ]);
  });

  it("POST /mcp/servers/:alias/discover returns discovered tools with alreadyRegisteredToolId and maps errors safely", async () => {
    const registered: ToolRecord = {
      ...createToolRecord({
        name: "github:search_issues",
        category: "mcp",
        configuration: { server: "GITHUB", tool: "search_issues" },
      }),
      id: "tool-existing-search",
      ownerId: ownerPrincipal.userId,
      tenantId: ownerPrincipal.tenantId,
      isSystem: false,
    };
    await store.saveTool(registered, ownerPrincipal);

    const okRes = await app.fetch(makeRequest("/mcp/servers/github/discover", "POST", undefined, ownerPrincipal));
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as McpDiscoverResponse;
    expect(data).toEqual({
      alias: "github",
      tools: [
        {
          name: "search_issues",
          description: "Search GitHub issues",
          inputSchema: { type: "object", properties: { query: { type: "string" } } },
          alreadyRegisteredToolId: "tool-existing-search",
        },
        {
          name: "create_pr",
          description: "Create pull request",
          inputSchema: { type: "object", properties: { title: { type: "string" } } },
        },
      ],
    });
    expect(discoverMock).toHaveBeenCalledWith(
      expect.objectContaining({
        alias: "github",
        credentialPrincipal: { tenantId: "org-alpha", principalId: "owner-1" },
      }),
    );

    // Invalid alias -> 400
    const badAliasRes = await app.fetch(makeRequest("/mcp/servers/123bad/discover", "POST", undefined, ownerPrincipal));
    expect(badAliasRes.status).toBe(400);

    // Unconfigured server -> 400 without leaking URL/token
    const unconfiguredRes = await app.fetch(makeRequest("/mcp/servers/unknown/discover", "POST", undefined, ownerPrincipal));
    expect(unconfiguredRes.status).toBe(400);
    const unconfiguredBody = await unconfiguredRes.text();
    expect(unconfiguredBody).not.toContain("https://");
    expect(unconfiguredBody).not.toContain("ghp_super_secret_token");

    // Upstream MCP failure -> 502 without leaking raw URL or secret from underlying error
    discoverMock.mockRejectedValueOnce(
      new McpUpstreamError("Upstream https://github-mcp.internal/v1 failed with Bearer ghp_super_secret_token"),
    );
    const upstreamErrRes = await app.fetch(makeRequest("/mcp/servers/github/discover", "POST", undefined, ownerPrincipal));
    expect(upstreamErrRes.status).toBe(502);
    const upstreamErrBody = await upstreamErrRes.json();
    expect(JSON.stringify(upstreamErrBody)).not.toContain("https://github-mcp.internal");
    expect(JSON.stringify(upstreamErrBody)).not.toContain("ghp_super_secret_token");
  });

  it("POST /mcp/servers/:alias/import creates tools idempotently and assigns them to an agent", async () => {
    // First import: creates 2 tools and assigns both to agent-eng
    const firstRes = await app.fetch(
      makeRequest(
        "/mcp/servers/github/import",
        "POST",
        {
          tools: [
            {
              name: "search_issues",
              displayName: "Search Issues",
              description: "Search GitHub issues",
              inputSchema: { type: "object", properties: { query: { type: "string" } } },
              impact: "read-only",
            },
            {
              name: "create_pr",
              description: "Create a pull request",
            },
          ],
          assignToAgentId: "agent-eng",
        },
        ownerPrincipal,
      ),
    );
    expect(firstRes.status).toBe(200);
    const firstBody = (await firstRes.json()) as McpImportToolsResponse;
    expect(firstBody.alias).toBe("github");
    expect(firstBody.created).toHaveLength(2);
    expect(firstBody.existing).toHaveLength(0);
    expect(firstBody.created[0]).toMatchObject({
      name: "Search Issues",
      category: "mcp",
      impact: "read-only",
      description: "Search GitHub issues",
      configuration: { server: "github", tool: "search_issues" },
      ownerId: ownerPrincipal.userId,
      tenantId: ownerPrincipal.tenantId,
      isSystem: false,
    });
    expect(firstBody.created[1]).toMatchObject({
      name: "github:create_pr",
      category: "mcp",
      impact: "external",
      configuration: { server: "github", tool: "create_pr" },
    });
    expect(firstBody.assignedAgentId).toBe("agent-eng");
    expect(firstBody.assignedAgentTools).toEqual([
      "existing-tool-id",
      firstBody.created[0]!.id,
      firstBody.created[1]!.id,
    ]);

    // Second import with 1 duplicate + 1 new tool: idempotent, no duplicates created
    const secondRes = await app.fetch(
      makeRequest(
        "/mcp/servers/github/import",
        "POST",
        {
          tools: [
            { name: "search_issues", description: "duplicate" },
            { name: "list_commits", description: "List commits" },
          ],
          assignToAgentId: "agent-eng",
        },
        ownerPrincipal,
      ),
    );
    expect(secondRes.status).toBe(200);
    const secondBody = (await secondRes.json()) as McpImportToolsResponse;
    expect(secondBody.existing).toHaveLength(1);
    expect(secondBody.existing[0]!.id).toBe(firstBody.created[0]!.id);
    expect(secondBody.created).toHaveLength(1);
    expect(secondBody.created[0]!.configuration).toEqual({ server: "github", tool: "list_commits" });
    expect(secondBody.assignedAgentTools).toEqual([
      "existing-tool-id",
      firstBody.created[0]!.id,
      firstBody.created[1]!.id,
      secondBody.created[0]!.id,
    ]);

    // Verify store persisted exactly 3 MCP tools and updated agent
    const allTools = await store.listTools(ownerPrincipal);
    expect(allTools).toHaveLength(3);
    const updatedAgent = await store.getAgent("agent-eng", ownerPrincipal);
    expect(updatedAgent?.tools).toEqual(secondBody.assignedAgentTools);
  });

  it("enforces credentials.manage permission on POST /mcp/servers/:alias/import", async () => {
    const memberRes = await app.fetch(
      makeRequest(
        "/mcp/servers/github/import",
        "POST",
        { tools: [{ name: "search_issues" }] },
        memberPrincipal,
      ),
    );
    expect(memberRes.status).toBe(403);
    const memberBody = await memberRes.json();
    expect(memberBody).toMatchObject({ code: "ORGANIZATION_PERMISSION_DENIED" });

    const viewerRes = await app.fetch(
      makeRequest(
        "/mcp/servers/github/import",
        "POST",
        { tools: [{ name: "search_issues" }] },
        viewerPrincipal,
      ),
    );
    expect(viewerRes.status).toBe(403);

    expect(await store.listTools(ownerPrincipal)).toHaveLength(0);
  });

  it("validates import payload and rolls back atomically on missing or system assignToAgentId", async () => {
    // Missing agent -> 404, zero tools saved
    const missingAgentRes = await app.fetch(
      makeRequest(
        "/mcp/servers/github/import",
        "POST",
        {
          tools: [{ name: "search_issues" }],
          assignToAgentId: "agent-does-not-exist",
        },
        ownerPrincipal,
      ),
    );
    expect(missingAgentRes.status).toBe(404);
    expect(await store.listTools(ownerPrincipal)).toHaveLength(0);

    // System agent -> 403, zero tools saved
    const systemAgent: AgentRecord = {
      ...createAgentRecord({ name: "System Agent" }),
      id: "agent-system-ro",
      isSystem: true,
    };
    await store.saveAgent(systemAgent);

    const systemAgentRes = await app.fetch(
      makeRequest(
        "/mcp/servers/github/import",
        "POST",
        {
          tools: [{ name: "search_issues" }],
          assignToAgentId: "agent-system-ro",
        },
        ownerPrincipal,
      ),
    );
    expect(systemAgentRes.status).toBe(403);
    expect(await store.listTools(ownerPrincipal)).toHaveLength(0);

    // Empty tools array -> 400
    const emptyToolsRes = await app.fetch(
      makeRequest("/mcp/servers/github/import", "POST", { tools: [] }, ownerPrincipal),
    );
    expect(emptyToolsRes.status).toBe(400);

    // More than 100 tools -> 400
    const tooManyTools = Array.from({ length: 101 }, (_, i) => ({ name: `tool_${i}` }));
    const tooManyRes = await app.fetch(
      makeRequest("/mcp/servers/github/import", "POST", { tools: tooManyTools }, ownerPrincipal),
    );
    expect(tooManyRes.status).toBe(400);

    // Direct service check: rejects embedded credentials in body
    const service = new StudioToolService(store, { mcpDiscoverImpl: discoverMock, environment });
    await expect(
      service.importMcpTools(
        "github",
        {
          tools: [{ name: "search_issues", description: "uses sk-123456789012345678901234567890" }],
        },
        ownerPrincipal,
      ),
    ).rejects.toThrow();
  });
});
