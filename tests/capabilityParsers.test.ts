import {
  classifyCliFailure,
  deriveEffortsFromModelId,
  messageForCliFailure,
  parseAgentModels,
  parseAgyModels,
  parseLmStudioModels,
  parseOllamaTags,
} from "../src/agents/runtime/capabilityDiscovery/parsers";

describe("capabilityDiscovery parsers", () => {
  test("parseAgyModels parses tab-separated lines, ignores status lines, preserves full IDs, and derives efforts", () => {
    const stdout = [
      "Fetching available models...",
      "Loading cache",
      "gemini-3-pro-high\tGemini 3 Pro (High)",
      "gemini-4-neon-low\tGemini 4 Neon (Low)",
      "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
      "neon\tNeon Default",
      "gemini-3-pro-high\tDuplicate Should Be Ignored",
      "line without tab",
      "",
    ].join("\n");

    expect(parseAgyModels(stdout)).toEqual([
      { id: "gemini-3-pro-high", label: "Gemini 3 Pro (High)", reasoningEfforts: ["high"], source: "live" },
      { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)", reasoningEfforts: ["low"], source: "live" },
      { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)", reasoningEfforts: ["xhigh"], source: "live" },
      { id: "neon", label: "Neon Default", source: "live" },
    ]);
  });

  test("deriveEffortsFromModelId extracts trailing effort suffix only", () => {
    expect(deriveEffortsFromModelId("gpt-5-medium")).toEqual(["medium"]);
    expect(deriveEffortsFromModelId("model-xhigh")).toEqual(["xhigh"]);
    expect(deriveEffortsFromModelId("neon")).toEqual([]);
    expect(deriveEffortsFromModelId("high-model")).toEqual([]);
  });

  test("parseAgentModels handles plain IDs, bullets, and ignores prose/headers", () => {
    const stdout = [
      "Available models:",
      "- auto (default)",
      "* composer-2.5 - Composer 2.5",
      "gpt-5\tGPT 5",
      "Please run agent login first",
    ].join("\n");

    expect(parseAgentModels(stdout)).toEqual([
      { id: "auto", source: "live" },
      { id: "composer-2.5", label: "Composer 2.5", source: "live" },
      { id: "gpt-5", label: "GPT 5", source: "live" },
    ]);
  });

  test("classifyCliFailure maps auth errors, timeouts, unknown commands without leaking stderr", () => {
    expect(classifyCliFailure(new Error("exit 1"), "Error: Not authenticated. Set CURSOR_API_KEY=sk-secret-123456", "")).toBe("auth_required");
    expect(messageForCliFailure("auth_required")).not.toContain("sk-secret");

    expect(classifyCliFailure({ killed: true, signal: "SIGTERM" }, "", "")).toBe("timeout");
    expect(classifyCliFailure(new Error("exit 1"), "error: unknown command 'models'", "")).toBe("unknown_command");
    expect(classifyCliFailure({ code: "ENOENT" }, "", "")).toBe("not_found");
  });

  test("parseOllamaTags and parseLmStudioModels extract model IDs safely", () => {
    expect(
      parseOllamaTags({
        models: [
          { name: "llama3.3:latest" },
          { model: "qwen2.5-coder:14b" },
          { name: "llama3.3:latest" },
          null,
        ],
      }),
    ).toEqual([
      { id: "llama3.3:latest", source: "live" },
      { id: "qwen2.5-coder:14b", source: "live" },
    ]);

    expect(
      parseLmStudioModels({
        data: [
          { id: "qwen2.5-coder-14b" },
          { id: "deepseek-r1" },
          { id: "qwen2.5-coder-14b" },
          {},
        ],
      }),
    ).toEqual([
      { id: "qwen2.5-coder-14b", source: "live" },
      { id: "deepseek-r1", source: "live" },
    ]);

    expect(parseOllamaTags(null)).toEqual([]);
    expect(parseLmStudioModels({})).toEqual([]);
  });
});
