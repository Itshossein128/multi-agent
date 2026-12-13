import { validateAgainstSchema } from "@multi-agent/types";
import { createStudioRouter } from "../apps/server/src/api/studio";
import { studioToolDescriptor, studioToolId } from "../src/tools/studioToolCatalog";
import { personA, studioFixture } from "./fixtures/studioMcpTools";

const tool = studioToolDescriptor(studioToolId("agent_create"))!;
const schema = tool.inputSchema;
const base = { requestId: "create-one", name: "Reviewer" };

test("agent creation accepts an empty grant set, write access, profile, and only defined scope shapes", () => {
  expect(validateAgainstSchema(schema, base).valid).toBe(true);
  expect(validateAgainstSchema(schema, { ...base, executionProfile: "openai:gpt-4o" }).valid).toBe(true);
  expect(validateAgainstSchema(schema, { ...base, toolGrants: [{ toolName: "task_create", accessLevel: "write" }] }).valid).toBe(true);
  expect(validateAgainstSchema(schema, { ...base, name: "   " }).valid).toBe(false);
  expect(validateAgainstSchema(schema, { ...base, requestId: "   " }).valid).toBe(false);
  for (const resourceScope of [{ kind: "organization" }, { kind: "project", projectId: "project" }, { kind: "workspace", workspaceId: "workspace" }]) {
    expect(validateAgainstSchema(schema, { ...base, toolGrants: [{ toolName: "task_get", accessLevel: "read", resourceScope }] }).valid).toBe(true);
  }
  expect(validateAgainstSchema(schema, { ...base, toolGrants: [{ toolName: "task_get", accessLevel: "read", resourceScope: { kind: "project" } }] }).valid).toBe(false);
  for (const field of ["agentId", "ownerId", "tenantId", "isSystem", "credentials", "backend"]) {
    expect(validateAgainstSchema(schema, { ...base, [field]: "fixture" }).valid).toBe(false);
  }
});

test("credential-bearing agent_create and idempotent POST /agents return non-retryable INVALID_INPUT / 400", async () => {
  const fixture = await studioFixture({ operations: ["agent_create"] });
  const caller = await fixture.begin("cred-check", ["agent_create"], { delegates: true });
  const secretText = "Use key sk-1234567890abcdefghijklmnop123456";
  const toolRes = await fixture.runtime.execute(
    tool,
    { requestId: "secret-agent", name: "Leaky", instructions: secretText },
    undefined,
    caller.context,
  );
  expect(toolRes).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", retryable: false } });

  const app = createStudioRouter(fixture.store, () => personA);
  const restRes = await app.request("/agents", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "secret-rest-key" },
    body: JSON.stringify({ name: "Leaky", systemPrompt: secretText }),
  });
  expect(restRes.status).toBe(400);
});
