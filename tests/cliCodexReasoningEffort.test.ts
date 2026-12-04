import { createAgentRecord, migrateAgentRecord, validateAgent } from "@multi-agent/types";
import {
  applyCodexReasoningEffortArgs,
  CliAgentExecutor,
  sessionCommandArgs,
  stripCodexReasoningEffortArgs,
} from "../src/agents/runtime/cliAgentExecutor";

describe("CLI Codex reasoning effort", () => {
  test("validateAgent accepts typed low/medium/high for CLI Codex and rejects invalid values", () => {
    for (const reasoningEffort of ["low", "medium", "high"] as const) {
      const agent = createAgentRecord({
        backend: {
          type: "cli",
          provider: "codex",
          model: "gpt-6.1-terra",
          settings: { reasoningEffort },
        },
      });
      expect(validateAgent(agent)).toEqual([]);
    }

    expect(
      validateAgent(
        createAgentRecord({
          backend: {
            type: "cli",
            provider: "codex",
            settings: { reasoningEffort: "extreme" as "low" },
          },
        }),
      ),
    ).toContain("Invalid or unsupported model setting: reasoningEffort.");

    expect(
      validateAgent(
        createAgentRecord({
          backend: {
            type: "cli",
            provider: "claude-code",
            settings: { reasoningEffort: "low" },
          },
        }),
      ),
    ).toContain("Invalid or unsupported model setting: reasoningEffort.");

    expect(
      validateAgent(
        createAgentRecord({
          backend: {
            type: "cli",
            provider: "codex",
            settings: { temperature: 0.2 },
          },
        }),
      ),
    ).toContain("Invalid or unsupported model setting: temperature.");
  });

  test("save/load round-trip keeps model and reasoningEffort; Provider default clears the setting", () => {
    const saved = createAgentRecord({
      name: "agent-pga-docs-discovery",
      backend: {
        type: "cli",
        provider: "codex",
        model: "gpt-6.1-terra",
        settings: { reasoningEffort: "low" },
      },
    });
    expect(validateAgent(saved)).toEqual([]);

    const reloaded = migrateAgentRecord(JSON.parse(JSON.stringify(saved)));
    expect(reloaded.backend).toMatchObject({
      type: "cli",
      provider: "codex",
      model: "gpt-6.1-terra",
      settings: { reasoningEffort: "low" },
    });

    const cleared = migrateAgentRecord({
      ...reloaded,
      backend: {
        ...reloaded.backend,
        type: "cli" as const,
        provider: "codex",
        settings: undefined,
      },
    });
    expect(cleared.backend.type === "cli" && cleared.backend.settings).toBeFalsy();
    expect(validateAgent(cleared)).toEqual([]);
  });

  test("strip and apply inject a single -c override before stdin and prefer the structured field", () => {
    const withDuplicate = [
      "exec",
      "--skip-git-repo-check",
      "-c",
      'model_reasoning_effort="medium"',
      "--json",
      "-c",
      'model_reasoning_effort="high"',
      "-",
    ];
    expect(stripCodexReasoningEffortArgs(withDuplicate)).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--json",
      "-",
    ]);

    const backend = {
      type: "cli" as const,
      provider: "codex" as const,
      model: "gpt-6.1-terra",
      args: ["--json", "-c", 'model_reasoning_effort="high"'],
      settings: { reasoningEffort: "low" as const },
    };
    expect(applyCodexReasoningEffortArgs(backend, [
      "exec",
      "--skip-git-repo-check",
      "--json",
      "-c",
      'model_reasoning_effort="high"',
      "--model",
      "gpt-6.1-terra",
      "-",
    ])).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--json",
      "--model",
      "gpt-6.1-terra",
      "-c",
      'model_reasoning_effort="low"',
      "-",
    ]);

    expect(applyCodexReasoningEffortArgs(
      { type: "cli", provider: "codex", args: ["--json", "-c", 'model_reasoning_effort="medium"'] },
      ["exec", "--skip-git-repo-check", "--json", "-c", 'model_reasoning_effort="medium"', "-"],
    )).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--json",
      "-c",
      'model_reasoning_effort="medium"',
      "-",
    ]);
  });

  test("session start/resume argv place reasoning effort before the final stdin argument", () => {
    const backend = {
      type: "cli" as const,
      provider: "codex" as const,
      model: "gpt-6.1-terra",
      args: ["--json", "-c", 'model_reasoning_effort="high"'],
      settings: { reasoningEffort: "low" as const },
    };

    expect(sessionCommandArgs(backend, "local").args).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--json",
      "--model",
      "gpt-6.1-terra",
      "-c",
      'model_reasoning_effort="low"',
      "-",
    ]);

    expect(sessionCommandArgs(backend, "local", "sess-123").args).toEqual([
      "exec",
      "resume",
      "--skip-git-repo-check",
      "--json",
      "--model",
      "gpt-6.1-terra",
      "-c",
      'model_reasoning_effort="low"',
      "sess-123",
      "-",
    ]);
  });

  test("normal Codex execution uses structured reasoning effort even when host-style args already set it", async () => {
    const start = jest.fn(async (..._args: any[]) => ({ workerId: "w1", runId: "r" }));
    const wait = jest.fn(async () => ({ code: 0, stdout: "ok", stderr: "", reason: "completed" }));
    const workerRuntime = { start, wait, cleanup: jest.fn() } as any;

    const agent = createAgentRecord({
      backend: {
        type: "cli",
        provider: "codex",
        model: "gpt-6.1-terra",
        // Simulate post-host-profile merge: profile owns executable/args, agent keeps settings.
        executable: "codex",
        args: ["--json", "-c", 'model_reasoning_effort="medium"'],
        settings: { reasoningEffort: "low" },
      },
    });
    agent.executionPolicy = {
      shell: "restricted",
      filesystem: "read",
      network: true,
      workspaceRoot: "/workspace",
      allowedCommands: ["codex"],
    };

    for await (const _event of new CliAgentExecutor(workerRuntime, {
      enabled: true,
      workerMode: "local",
      allowedExecutables: ["codex"],
      workspaceRoots: ["/workspace"],
      maxOutputBytes: 4096,
    }).execute({ agent, input: "discover", runId: "r", nodeId: "n" })) {
      /* drain */
    }

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "exec",
          "--skip-git-repo-check",
          "--json",
          "--model",
          "gpt-6.1-terra",
          "-c",
          'model_reasoning_effort="low"',
          "-",
        ],
      }),
      undefined,
      expect.any(String),
      undefined,
    );
    const launched = start.mock.calls[0][0] as { args: string[] };
    expect(launched.args.filter((arg, index) => arg === "-c" && launched.args[index + 1]?.startsWith("model_reasoning_effort="))).toHaveLength(1);
  });

  test("without structured effort, host/profile CLI args keep their model_reasoning_effort", async () => {
    const start = jest.fn(async (..._args: any[]) => ({ workerId: "w1", runId: "r" }));
    const wait = jest.fn(async () => ({ code: 0, stdout: "ok", stderr: "", reason: "completed" }));
    const workerRuntime = { start, wait, cleanup: jest.fn() } as any;

    const agent = createAgentRecord({
      backend: {
        type: "cli",
        provider: "codex",
        model: "gpt-6.1-terra",
        args: ["--json", "-c", 'model_reasoning_effort="medium"'],
      },
    });
    agent.executionPolicy = {
      shell: "restricted",
      filesystem: "read",
      network: true,
      workspaceRoot: "/workspace",
      allowedCommands: ["codex"],
    };

    for await (const _event of new CliAgentExecutor(workerRuntime, {
      enabled: true,
      workerMode: "local",
      allowedExecutables: ["codex"],
      workspaceRoots: ["/workspace"],
      maxOutputBytes: 4096,
    }).execute({ agent, input: "discover", runId: "r", nodeId: "n" })) {
      /* drain */
    }

    const launched = start.mock.calls[0][0] as { args: string[] };
    expect(launched.args).toContain('model_reasoning_effort="medium"');
    expect(launched.args).not.toContain('model_reasoning_effort="low"');
  });
});
