import { agyArgs, applyCodexReasoningEffortArgs, sessionCommandArgs } from "../src/agents/runtime/cliAgentExecutor";
import {
  createAgentRecord,
  isValidModelId,
  isValidProviderId,
  isValidReasoningEffortValue,
  reasoningEffortOptions,
  validateAgent,
  validateAgentNodeStepConfig,
} from "@multi-agent/types";
import { ChatOpenAI } from "@langchain/openai";
import { LLMFactory } from "../src/agents/core/llmFactory";

test("OpenAI agents forward low reasoning effort to the model request", () => {
  const backend = { type: "api" as const, provider: "openai", model: "gpt-5.6-luna", settings: { reasoningEffort: "low" as const } };
  const agent = createAgentRecord({ name: "Luna", backend });
  expect(validateAgent(agent)).toEqual([]);
  const model = new LLMFactory().getModel("openai", { model: backend.model, settings: backend.settings, apiKey: "test-key" }) as ChatOpenAI;
  expect(model.invocationParams({}).reasoning_effort).toBe("low");
});

test("reasoningEffortOptions preserves built-in defaults", () => {
  expect(reasoningEffortOptions({ type: "api", provider: "openai", model: "gpt-5" })).toEqual(["low", "medium", "high"]);
  expect(reasoningEffortOptions({ type: "cli", provider: "codex" })).toEqual(["low", "medium", "high"]);
  expect(reasoningEffortOptions({ type: "cli", provider: "agy", model: "neon" })).toEqual(["low", "medium", "high", "xhigh"]);
  expect(reasoningEffortOptions({ type: "cli", provider: "agy" })).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
  expect(reasoningEffortOptions({ type: "cli", provider: "cursor" })).toEqual([]);
});

test("valid custom providers, models, and reasoning effort slugs are accepted at agent and step levels", () => {
  const customApiAgent = createAgentRecord({
    name: "Custom API",
    backend: {
      type: "api",
      provider: "my-custom-provider",
      model: "org/model:v2@latest",
      settings: { reasoningEffort: "ultra-1" },
    },
  });
  expect(validateAgent(customApiAgent)).toEqual([]);

  const stepIssues = validateAgentNodeStepConfig({
    agent: customApiAgent,
    registryTools: [],
    nodeConfig: {
      agentId: customApiAgent.id,
      modelSettingsOverride: { reasoningEffort: "deep_think:2" },
    },
  });
  expect(stepIssues).toEqual([]);

  const customCliAgent = createAgentRecord({
    name: "Custom CLI",
    backend: {
      type: "cli",
      provider: "my-cli",
      model: "custom-model-v1",
      settings: { reasoningEffort: "max" },
    },
  });
  expect(validateAgent(customCliAgent)).toEqual([]);
});

test("cursor accepts custom reasoning effort slug without enum rejection", () => {
  expect(
    validateAgent(
      createAgentRecord({
        backend: { type: "cli", provider: "cursor", settings: { reasoningEffort: "low" } },
      }),
    ),
  ).toEqual([]);
});

test.each([
  "",
  " ",
  "low high",
  "-leading-dash",
  "bad\nvalue",
  "bad\x00value",
  "a".repeat(65),
])("invalid reasoning effort %j is rejected consistently at agent and step level", (bad) => {
  expect(isValidReasoningEffortValue(bad)).toBe(false);
  const agent = createAgentRecord({
    name: "Bad Effort",
    backend: { type: "api", provider: "openai", model: "gpt-5", settings: { reasoningEffort: bad } },
  });
  expect(validateAgent(agent).some((e) => e.includes("reasoningEffort"))).toBe(true);

  const goodAgent = createAgentRecord({
    name: "Good Agent",
    backend: { type: "api", provider: "openai", model: "gpt-5" },
  });
  const stepIssues = validateAgentNodeStepConfig({
    agent: goodAgent,
    registryTools: [],
    nodeConfig: {
      agentId: goodAgent.id,
      modelSettingsOverride: { reasoningEffort: bad },
    },
  });
  expect(stepIssues.some((i) => i.path === "modelSettingsOverride.reasoningEffort")).toBe(true);
});

test("provider and model ID helpers reject whitespace, control chars, and oversized strings", () => {
  expect(isValidProviderId("my-provider_1")).toBe(true);
  expect(isValidProviderId("")).toBe(false);
  expect(isValidProviderId("bad provider")).toBe(false);
  expect(isValidProviderId("a".repeat(129))).toBe(false);

  expect(isValidModelId("org/model:tag@1")).toBe(true);
  expect(isValidModelId("")).toBe(false);
  expect(isValidModelId("bad model")).toBe(false);
  expect(isValidModelId("bad\nmodel")).toBe(false);
  expect(isValidModelId("a".repeat(129))).toBe(false);
});

test.each(["low", "medium", "high", "xhigh"] as const)("Neon accepts %s effort on new and resumed sessions", (reasoningEffort) => {
  const backend = {
    type: "cli" as const, provider: "agy", model: "neon", settings: { reasoningEffort },
    args: ["--effort", "high", "--effort=low", "--sandbox"],
  };
  expect(validateAgent(createAgentRecord({ backend }))).toEqual([]);
  for (const id of [undefined, "session-id"]) {
    const { args } = sessionCommandArgs(backend, "local", id);
    expect(args.slice(args.indexOf("--effort"))).toEqual([
      "--effort", reasoningEffort, "--sandbox", "--model", "neon", ...(id ? ["--conversation", id] : []),
    ]);
  }
});

test("Antigravity defaults preserve manual effort flags", () => {
  expect(agyArgs(undefined)).not.toContain("--effort");
  expect(agyArgs(["--effort=low"])).toContain("--effort=low");
});

test("custom reasoning effort is tolerated safely in agyArgs and applyCodexReasoningEffortArgs", () => {
  // Valid custom slug on agy: ignored safely (does not crash or inject unknown flags).
  const agyCustom = agyArgs(["--sandbox"], "custom-effort-1");
  expect(agyCustom).not.toContain("custom-effort-1");
  expect(agyCustom).toContain("--sandbox");

  // Hostile value on agy: never reaches argv.
  const agyHostile = agyArgs(["--sandbox"], "--injected evil");
  expect(agyHostile).not.toContain("--injected evil");

  // Codex known effort forwarded as expected.
  const codexKnown = applyCodexReasoningEffortArgs(
    { type: "cli", provider: "codex", settings: { reasoningEffort: "high" } },
    ["exec"],
  );
  expect(codexKnown).toEqual(["exec", "-c", 'model_reasoning_effort="high"']);

  // Codex hostile effort never reaches argv.
  const codexHostile = applyCodexReasoningEffortArgs(
    { type: "cli", provider: "codex", settings: { reasoningEffort: "--evil value" } },
    ["exec"],
  );
  expect(codexHostile).toEqual(["exec"]);

  // Codex valid custom effort is safely ignored without crashing.
  const codexCustom = applyCodexReasoningEffortArgs(
    { type: "cli", provider: "codex", settings: { reasoningEffort: "ultra-1" } },
    ["exec"],
  );
  expect(codexCustom).toEqual(["exec"]);
});
