import {
  CapabilityDiscoveryService,
  mergeCustomModels,
  mergeCustomProviders,
} from "../src/agents/runtime/capabilityDiscovery";

describe("CapabilityDiscoveryService", () => {
  test("container mode returns curated defaults with worker message and no host paths", async () => {
    const runner = jest.fn();
    const service = new CapabilityDiscoveryService({
      env: {
        CLI_WORKER_MODE: "container",
        CLI_AGENT_ALLOWED_EXECUTABLES: "/usr/local/bin/agy,/opt/secret/custom",
      },
      cliRunner: runner,
    });

    const providers = await service.discoverProviders("cli");
    expect(providers.providers.every((p) => p.source === "curated")).toBe(true);
    expect(JSON.stringify(providers)).not.toContain("/usr/local/bin");
    expect(JSON.stringify(providers)).not.toContain("/opt/secret");

    const models = await service.discoverModels({ type: "cli", provider: "agy" });
    expect(models.source).toBe("curated");
    expect(models.message).toContain("worker image");
    expect(runner).not.toHaveBeenCalled();
  });

  test("rejects non-allowlisted executables without spawning", async () => {
    const runner = jest.fn();
    const service = new CapabilityDiscoveryService({
      env: {
        CLI_WORKER_MODE: "local",
        CLI_AGENT_ALLOWED_EXECUTABLES: "agy",
      },
      cliRunner: runner,
    });

    const result = await service.discoverModels({
      type: "cli",
      provider: "agy",
      executable: "malicious-bin",
    });
    expect(result.source).toBe("curated");
    expect(result.message).toContain("allowlist");
    expect(runner).not.toHaveBeenCalled();
  });

  test("handles timeout and auth failures with safe fixed messages and no secret leaks", async () => {
    const secret = "sk-live-super-secret-value-999999";
    const service = new CapabilityDiscoveryService({
      env: {
        CLI_WORKER_MODE: "local",
        CLI_AGENT_ALLOWED_EXECUTABLES: "agy,agent",
        CURSOR_API_KEY: secret,
        PATH: process.env.PATH,
      },
      cliRunner: async (file, args) => {
        if (file.includes("agy") || args[0] === "models") {
          return { stdout: "", stderr: `fatal auth error token=${secret}`, error: { killed: false, code: 1 } };
        }
        return { stdout: "", stderr: "", error: { killed: true, signal: "SIGTERM" } };
      },
    });

    const result = await service.discoverModels({ type: "cli", provider: "cursor" });
    expect(result.source).toBe("curated");
    expect(result.message).toContain("Authentication required");
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  test("API provider discovery reports credential presence without exposing secret values", async () => {
    const secret = "sk-openai-never-expose-123456";
    const service = new CapabilityDiscoveryService({
      env: {
        OPENAI_API_KEY: secret,
      },
      fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "gpt-5" }, { id: "gpt-4.1" }] }), { status: 200 }),
    });

    const providers = await service.discoverProviders("api");
    const openai = providers.providers.find((p) => p.id === "openai");
    const anthropic = providers.providers.find((p) => p.id === "anthropic");
    expect(openai?.available).toBe(true);
    expect(openai?.source).toBe("live");
    expect(anthropic?.available).toBe(false);
    expect(JSON.stringify(providers)).not.toContain(secret);

    const models = await service.discoverModels({ type: "api", provider: "openai" });
    expect(models.source).toBe("live");
    expect(models.models.map((m) => m.id)).toEqual(["gpt-5", "gpt-4.1"]);
    expect(JSON.stringify(models)).not.toContain(secret);
  });

  test("local discovery respects origin allowlist and caches within TTL with refresh bypass", async () => {
    let clock = 1000;
    const fetchMock = jest.fn(async () =>
      new Response(JSON.stringify({ models: [{ name: "llama3.3" }] }), { status: 200 }),
    );
    const service = new CapabilityDiscoveryService({
      env: {
        LOCAL_AGENT_ALLOWED_ORIGINS: "http://127.0.0.1:11434",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => clock,
      cacheTtlMs: 60_000,
    });

    const disallowed = await service.discoverModels({
      type: "local",
      provider: "ollama",
      baseUrl: "http://evil.example.com:11434",
    });
    expect(disallowed.source).toBe("curated");
    expect(disallowed.message).toContain("not allowed");
    expect(fetchMock).not.toHaveBeenCalled();

    const first = await service.discoverModels({ type: "local", provider: "ollama" });
    expect(first.source).toBe("live");
    expect(first.models.map((m) => m.id)).toEqual(["llama3.3"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Cached within TTL
    clock += 10_000;
    const second = await service.discoverModels({ type: "local", provider: "ollama" });
    expect(second.models.map((m) => m.id)).toEqual(["llama3.3"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // refresh=true bypasses cache
    await service.discoverModels({ type: "local", provider: "ollama", refresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("mergeCustomProviders and mergeCustomModels deduplicate preferring existing entries", () => {
    const providers = mergeCustomProviders(
      {
        type: "cli",
        providers: [{ id: "agy", backendType: "cli", available: true, source: "live" }],
      },
      [
        { id: "1", kind: "provider", value: "agy" },
        { id: "2", kind: "provider", value: "my-cli" },
      ],
    );
    expect(providers.providers.map((p) => `${p.id}:${p.source}`)).toEqual(["agy:live", "my-cli:manual"]);

    const models = mergeCustomModels(
      {
        type: "cli",
        provider: "agy",
        models: [{ id: "neon", source: "live" }],
        reasoningEfforts: [{ value: "high", source: "curated" }],
        source: "live",
        fetchedAt: "2026-12-22T00:00:00.000Z",
      },
      [
        { id: "1", kind: "model", provider: "agy", value: "neon" },
        { id: "2", kind: "model", provider: "agy", value: "custom-model" },
        { id: "3", kind: "reasoningEffort", provider: "agy", value: "ultra-1" },
      ],
    );
    expect(models.models.map((m) => `${m.id}:${m.source}`)).toEqual(["neon:live", "custom-model:manual"]);
    expect(models.reasoningEfforts.map((e) => `${e.value}:${e.source}`)).toEqual(["high:curated", "ultra-1:manual"]);
    expect(models.source).toBe("mixed");
  });

  test("agy discovery forwards proxy env vars, parses live helium models, and includes helium in curated fallback", async () => {
    let seenEnv: Record<string, string | undefined> | undefined;
    let seenTimeout: number | undefined;
    const service = new CapabilityDiscoveryService({
      env: {
        CLI_WORKER_MODE: "local",
        CLI_AGENT_ALLOWED_EXECUTABLES: "agy",
        CLI_AGY_LOCAL_PROXY: "http://127.0.0.1:2080",
        NO_PROXY: "127.0.0.1,localhost",
        PATH: process.env.PATH,
      },
      cliRunner: async (_file, _args, options) => {
        seenEnv = options.env;
        seenTimeout = options.timeoutMs;
        return {
          stdout: [
            "gemini-4-neon-high\tGemini Neon (High)",
            "gemini-helium-high\tGemini Helium (High)",
            "gemini-helium-medium\tGemini Helium (Medium)",
          ].join("\n"),
          stderr: "",
        };
      },
    });

    const live = await service.discoverModels({ type: "cli", provider: "agy" });
    expect(live.models.map((m) => m.id)).toEqual([
      "gemini-4-neon-high",
      "gemini-helium-high",
      "gemini-helium-medium",
    ]);
    expect(seenEnv?.HTTPS_PROXY).toBe("http://127.0.0.1:2080");
    expect(seenEnv?.NO_PROXY).toBe("127.0.0.1,localhost");
    expect(seenTimeout).toBeGreaterThanOrEqual(15_000);

    const curatedOnly = new CapabilityDiscoveryService({
      env: { CLI_WORKER_MODE: "container" },
    });
    const fallback = await curatedOnly.discoverModels({ type: "cli", provider: "agy" });
    expect(fallback.models.map((m) => m.id)).toEqual(
      expect.arrayContaining([
        "gemini-helium-low",
        "gemini-helium-medium",
        "gemini-helium-high",
        "gemini-helium-xhigh",
      ]),
    );
  });

  test("codex discovery reads local CODEX_HOME models_cache.json with live models and reasoning efforts", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cache-test-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "models_cache.json"),
        JSON.stringify({
          models: [
            {
              slug: "gpt-6.3-astra",
              display_name: "GPT-6.3-Astra",
              visibility: "list",
              supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }, { effort: "xhigh" }],
            },
            {
              slug: "internal-hidden-model",
              display_name: "Hidden",
              visibility: "hide",
            },
          ],
        }),
      );
      const service = new CapabilityDiscoveryService({
        env: {
          CLI_WORKER_MODE: "local",
          CLI_AGENT_ALLOWED_EXECUTABLES: "codex",
          CODEX_HOME: tmpDir,
          PATH: process.env.PATH,
        },
      });
      const result = await service.discoverModels({ type: "cli", provider: "codex" });
      if (result.source === "live") {
        expect(result.models.map((m) => m.id)).toEqual(["gpt-6.3-astra"]);
        expect(result.models[0]?.reasoningEfforts).toEqual(["low", "medium", "high", "xhigh"]);
        expect(result.message).toBeNull();
      } else {
        // When codex binary is absent in CI, curated fallback still includes codex models.
        expect(result.models.map((m) => m.id)).toContain("gpt-6.3-astra");
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
