import { createEmptyDefinition, createNode } from "@multi-agent/types";
import { buildRunInput, checkRunInput, readFields, writeFields } from "../apps/web/src/lib/workflow/inputFields";
import { validateWorkflow } from "../apps/web/src/lib/workflow/validation";

const position = { x: 0, y: 0 };
const input = createNode("input", position);
const output = createNode("output", position);
const schema = writeFields({ additionalProperties: false }, [
  { name: "topic", type: "string", required: true },
  { name: "count", type: "integer", required: true },
  { name: "publish", type: "boolean", required: false },
  { name: "weight", type: "number", required: false },
]);
test("visual fields round trip and preserve false, zero and optional omissions", () => {
  expect(writeFields(schema, readFields(schema)!)).toEqual(schema);
  expect(buildRunInput(schema, { topic: "خبر", count: "0", publish: "false" }))
    .toEqual({ topic: "خبر", count: 0, publish: false });
  expect(() => buildRunInput(schema, { topic: "abc", count: "1.5" })).toThrow("integer");
  expect(() => buildRunInput(schema, { count: "1" })).toThrow("topic");
});

test("advanced schemas keep their constraints and validate raw objects", () => {
  const inputSchema = { type: "object", properties: { name: { type: "string", minLength: 2 } } };
  expect(readFields(inputSchema)).toBeNull();
  expect(() => checkRunInput(inputSchema, { name: "x" })).toThrow("name");
  expect(() => checkRunInput(inputSchema, { name: "ok" })).not.toThrow();
});

test("editor blocks invalid portals before execution", () => {
  const definition = { ...createEmptyDefinition(), nodes: [input, output, createNode("output", position)] };
  const errors = validateWorkflow(definition, []).filter(i => i.severity === "error");
  expect(errors.map(i => i.code)).toContain("INVALID_OUTPUT_COUNT");
  const invalid = { ...input, config: { inputKey: " ", description: "" } };
  expect(validateWorkflow({ ...definition, nodes: [invalid] }, []).map(i => i.code))
    .toEqual(expect.arrayContaining(["INVALID_INPUT_KEY", "INVALID_OUTPUT_COUNT"]));
});
