/**
 * @jest-environment jsdom
 */
import { act } from "react";
import {
  createAgentRecord,
  createToolRecord,
  type McpDiscoverResponse,
  type McpImportToolsResponse,
  type McpServerSummary,
} from "@multi-agent/types";
import {
  createWorkflowService,
  workflowService,
} from "../apps/web/src/services/workflowService";
import { McpServerImportPanel } from "../apps/web/src/components/tools/McpServerImportPanel";
import { ToolTestPanel } from "../apps/web/src/components/tools/ToolTestPanel";
import { AgentToolsPanel } from "../apps/web/src/components/agents/AgentResources";
import { renderUi, setInputValue, setSelectValue } from "./renderUi";

function findButton(container: HTMLElement, textMatch: string | RegExp): HTMLButtonElement {
  const buttons = Array.from(container.querySelectorAll("button"));
  const found = buttons.find((btn) =>
    typeof textMatch === "string"
      ? (btn.textContent ?? "").includes(textMatch)
      : textMatch.test(btn.textContent ?? ""),
  );
  if (!found) {
    throw new Error(`Button matching ${String(textMatch)} not found`);
  }
  return found;
}

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("MCP Registry & Agent Tools UI", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = "";
  });

  describe("workflowService MCP endpoints", () => {
    test("calls the exact REST paths and payloads for list, discover, and import", async () => {
      const calls: Array<{ url: string; method: string; body?: string }> = [];
      const fakeFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? init.body : undefined;
        calls.push({ url, method, body });
        const payload = url.endsWith("/mcp/servers")
          ? { servers: [] }
          : url.endsWith("/discover")
            ? { alias: "bookstack", tools: [] }
            : { alias: "bookstack", created: [], existing: [] };
        return {
          ok: true,
          status: 200,
          json: async () => payload,
        } as unknown as Response;
      }) as unknown as typeof fetch;

      const storageMap = new Map<string, string>([
        ["agent-studio.workspace-imported.v1", "1"],
      ]);
      const service = createWorkflowService({
        apiUrl: "http://execution.test",
        fetch: fakeFetch,
        storage: {
          getItem: (k) => storageMap.get(k) ?? null,
          setItem: (k, v) => {
            storageMap.set(k, v);
          },
          removeItem: (k) => {
            storageMap.delete(k);
          },
        },
      });

      await service.listMcpServers();
      await service.discoverMcpServerTools("bookstack");
      await service.importMcpServerTools("bookstack", {
        tools: [{ name: "search_pages", description: "Search docs" }],
        assignToAgentId: "agent-1",
      });

      expect(calls).toEqual([
        { url: "http://execution.test/studio/mcp/servers", method: "GET", body: undefined },
        {
          url: "http://execution.test/studio/mcp/servers/bookstack/discover",
          method: "POST",
          body: "{}",
        },
        {
          url: "http://execution.test/studio/mcp/servers/bookstack/import",
          method: "POST",
          body: JSON.stringify({
            tools: [{ name: "search_pages", description: "Search docs" }],
            assignToAgentId: "agent-1",
          }),
        },
      ]);
    });
  });

  describe("McpServerImportPanel", () => {
    const sampleServers: McpServerSummary[] = [
      {
        alias: "bookstack",
        configured: true,
        registeredToolCount: 1,
        registeredTools: [
          { id: "tool-existing", name: "list_books", toolName: "list_books", enabled: true },
        ],
      },
      {
        alias: "legacy-mcp",
        configured: false,
        registeredToolCount: 2,
        registeredTools: [],
      },
    ];

    const sampleDiscover: McpDiscoverResponse = {
      alias: "bookstack",
      tools: [
        {
          name: "list_books",
          description: "List all documentation books.",
          inputSchema: { type: "object", properties: { count: { type: "number" } } },
          alreadyRegisteredToolId: "tool-existing",
        },
        {
          name: "search_pages",
          description: "Search BookStack pages by query.",
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number" },
            },
          },
        },
        {
          name: "get_page",
          description: "Fetch a single page by ID.",
          inputSchema: {
            type: "object",
            properties: { page_id: { type: "number" } },
          },
        },
      ],
    };

    test("loads servers, discovers tools, selects subset, imports with assignToAgentId, and calls onImported", async () => {
      const agentA = createAgentRecord({ name: "Docs Researcher" });
      const agentB = createAgentRecord({ name: "Code Reviewer" });

      const listSpy = jest
        .spyOn(workflowService, "listMcpServers")
        .mockResolvedValue({ servers: sampleServers });
      const discoverSpy = jest
        .spyOn(workflowService, "discoverMcpServerTools")
        .mockResolvedValue(sampleDiscover);
      const createdTool = createToolRecord({
        name: "search_pages",
        category: "mcp",
        configuration: { server: "bookstack", tool: "search_pages" },
      });
      const existingTool = createToolRecord({
        name: "list_books",
        category: "mcp",
        configuration: { server: "bookstack", tool: "list_books" },
      });
      const importResponse: McpImportToolsResponse = {
        alias: "bookstack",
        created: [createdTool],
        existing: [existingTool],
        assignedAgentId: agentA.id,
        assignedAgentTools: [createdTool.id, existingTool.id],
      };
      const importSpy = jest
        .spyOn(workflowService, "importMcpServerTools")
        .mockResolvedValue(importResponse);
      const onImported = jest.fn();

      const view = await renderUi(
        <McpServerImportPanel agents={[agentA, agentB]} onImported={onImported} />,
      );
      await flushMicrotasks();

      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(view.container.textContent).toContain("bookstack");
      expect(view.container.textContent).toContain("Configured");
      expect(view.container.textContent).toContain("legacy-mcp");
      expect(view.container.textContent).toContain("Registered only");
      expect(view.container.textContent).toContain("1 registered tool");
      expect(view.container.textContent).toContain("2 registered tools");

      // Select bookstack and discover tools
      const bookstackBtn = findButton(view.container, "bookstack");
      await act(async () => {
        bookstackBtn.click();
      });
      const discoverBtn = findButton(view.container, "Discover tools");
      await act(async () => {
        discoverBtn.click();
      });
      await flushMicrotasks();

      expect(discoverSpy).toHaveBeenCalledWith("bookstack");
      expect(view.container.textContent).toContain("Already registered");
      expect(view.container.textContent).toContain("Inputs: query, limit");
      expect(view.container.textContent).toContain("Search BookStack pages by query.");

      // Pre-selects only unregistered tools (search_pages, get_page), not list_books
      const listBooksCb = view.container.querySelector<HTMLInputElement>(
        'input[aria-label="Select list_books"]',
      )!;
      const searchPagesCb = view.container.querySelector<HTMLInputElement>(
        'input[aria-label="Select search_pages"]',
      )!;
      const getPageCb = view.container.querySelector<HTMLInputElement>(
        'input[aria-label="Select get_page"]',
      )!;
      expect(listBooksCb.checked).toBe(false);
      expect(searchPagesCb.checked).toBe(true);
      expect(getPageCb.checked).toBe(true);

      // Deselect get_page so only search_pages is selected
      await act(async () => {
        getPageCb.click();
      });
      expect(getPageCb.checked).toBe(false);

      // Choose agent to attach to
      const agentSelect = view.container.querySelector<HTMLSelectElement>(
        'select[aria-label="Attach imported tools to Agent"]',
      )!;
      expect(agentSelect.options[0].textContent).toContain("None — register in library only");
      await setSelectValue(agentSelect, agentA.id);

      // Click Import selected
      const importBtn = findButton(view.container, /Import selected/);
      await act(async () => {
        importBtn.click();
      });
      await flushMicrotasks();

      expect(importSpy).toHaveBeenCalledWith("bookstack", {
        tools: [
          {
            name: "search_pages",
            description: "Search BookStack pages by query.",
            inputSchema: sampleDiscover.tools[1].inputSchema,
          },
        ],
        assignToAgentId: agentA.id,
      });
      expect(onImported).toHaveBeenCalledWith(importResponse);
      expect(view.container.textContent).toContain("Created 1, matched 1 existing");
      expect(view.container.textContent).toContain("Docs Researcher");

      await view.unmount();
    });

    test("handles discovery and import errors cleanly and supports custom alias when none listed", async () => {
      jest.spyOn(workflowService, "listMcpServers").mockResolvedValue({ servers: [] });
      const discoverSpy = jest
        .spyOn(workflowService, "discoverMcpServerTools")
        .mockRejectedValueOnce(new Error("MCP server 'github' is not configured"))
        .mockResolvedValueOnce({
          alias: "github",
          tools: [
            {
              name: "list_issues",
              description: "List GitHub issues",
              inputSchema: { type: "object", properties: { repo: { type: "string" } } },
            },
          ],
        });
      jest
        .spyOn(workflowService, "importMcpServerTools")
        .mockRejectedValueOnce(new Error("Agent not found"));

      const view = await renderUi(<McpServerImportPanel />);
      await flushMicrotasks();

      expect(view.container.textContent).toContain("TOOL_MCP_<ALIAS>_URL");

      // Enter custom alias and trigger failing discovery
      const aliasInput = view.container.querySelector<HTMLInputElement>(
        'input[aria-label="MCP server alias"]',
      )!;
      await setInputValue(aliasInput, "github");
      await act(async () => {
        findButton(view.container, "Discover tools").click();
      });
      await flushMicrotasks();

      expect(discoverSpy).toHaveBeenCalledWith("github");
      const discoverAlert = view.container.querySelector('[role="alert"]');
      expect(discoverAlert?.textContent).toContain("MCP server 'github' is not configured");

      // Retry discovery -> succeeds, then import -> fails
      await act(async () => {
        findButton(view.container, "Discover tools").click();
      });
      await flushMicrotasks();

      expect(view.container.textContent).toContain("list_issues");

      await act(async () => {
        findButton(view.container, /Import selected/).click();
      });
      await flushMicrotasks();

      const importAlert = view.container.querySelector('[role="alert"]');
      expect(importAlert?.textContent).toContain("Agent not found");

      await view.unmount();
    });
  });

  describe("AgentToolsPanel", () => {
    test("displays MCP server badge on assigned tools, bulk-attaches MCP server, and supports individual assign/remove", async () => {
      const mcpToolAssigned = createToolRecord({
        name: "BookStack Search",
        category: "mcp",
        description: "Search BookStack pages",
        configuration: { server: "bookstack", tool: "search_pages" },
      });
      const mcpToolGithub1 = createToolRecord({
        name: "List Issues",
        category: "mcp",
        description: "List repository issues",
        configuration: { server: "github", tool: "list_issues" },
      });
      const mcpToolGithub2 = createToolRecord({
        name: "Create PR",
        category: "mcp",
        description: "Create a pull request",
        configuration: { server: "github", tool: "create_pr" },
      });
      const fnTool = createToolRecord({
        name: "Format JSON",
        category: "function",
        description: "Pretty-print JSON",
      });

      const allTools = [mcpToolAssigned, mcpToolGithub1, mcpToolGithub2, fnTool];
      const baseAgent = createAgentRecord({ name: "Builder" });
      baseAgent.tools = [mcpToolAssigned.id];

      const changes: string[][] = [];
      const view = await renderUi(
        <AgentToolsPanel
          agent={baseAgent}
          tools={allTools}
          editing={true}
          onChange={(next) => {
            changes.push(next);
          }}
        />,
      );

      // Assigned MCP tool displays MCP · bookstack badge and mcp tool name
      expect(view.container.textContent).toContain("MCP · bookstack");
      expect(view.container.textContent).toContain("mcp:search_pages");

      // Bulk-attach all unassigned tools from github MCP server in one click
      const mcpSelect = view.container.querySelector<HTMLSelectElement>(
        '[data-testid="assign-mcp-server-select"]',
      )!;
      expect(mcpSelect).not.toBeNull();
      expect(mcpSelect.textContent).toContain("github (2 tools)");

      await setSelectValue(mcpSelect, "github");
      const attachBtn = findButton(view.container, "Attach MCP server");
      await act(async () => {
        attachBtn.click();
      });

      expect(changes[0]).toEqual([mcpToolAssigned.id, mcpToolGithub1.id, mcpToolGithub2.id]);

      // Individual tool assign
      const individualSelect = Array.from(view.container.querySelectorAll("select")).find(
        (sel) => sel.getAttribute("data-testid") !== "assign-mcp-server-select",
      )!;
      await setSelectValue(individualSelect, fnTool.id);
      await act(async () => {
        findButton(view.container, "Assign tool").click();
      });
      expect(changes[1]).toEqual([mcpToolAssigned.id, fnTool.id]);

      // Remove assigned tool
      await act(async () => {
        findButton(view.container, "Remove BookStack Search").click();
      });
      expect(changes[2]).toEqual([]);

      await view.unmount();
    });
  });

  describe("ToolTestPanel", () => {
    test("describes ToolRuntime supported categories including mcp", async () => {
      const tool = createToolRecord({
        name: "MCP Tool",
        category: "mcp",
        configuration: { server: "bookstack", tool: "search_pages" },
      });
      const view = await renderUi(<ToolTestPanel tool={tool} dirty={false} />);
      expect(view.container.textContent).toContain(
        "Runs the tool through the server's ToolRuntime (supported categories: function, http, database, search, mcp; unimplemented categories report an explicit error).",
      );
      await view.unmount();
    });
  });
});
