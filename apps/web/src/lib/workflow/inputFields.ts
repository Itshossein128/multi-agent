import { validateAgainstSchema, type JsonSchema } from "@multi-agent/types";

export const fieldTypes = ["string", "number", "integer", "boolean"] as const;
export type FieldType = typeof fieldTypes[number];
export type SchemaField = { name: string; type: FieldType; required: boolean };

function object(value: unknown): value is JsonSchema {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Only offer visual editing when a round trip preserves every constraint.
export function readFields(schema: JsonSchema): SchemaField[] | null {
  if (!Object.keys(schema).length) return [];
  if (schema.type !== "object" || Object.keys(schema).some(k => !["type", "properties", "required", "additionalProperties"].includes(k))) return null;
  const { properties = {}, required = [] } = schema;
  if (!object(properties) || !Array.isArray(required) || required.some(k => !Object.hasOwn(properties, k))) return null;
  const fields: SchemaField[] = [];
  for (const [name, spec] of Object.entries(properties)) {
    if (!object(spec) || Object.keys(spec).length !== 1 || !fieldTypes.includes(spec.type as FieldType)) return null;
    fields.push({ name, type: spec.type as FieldType, required: required.includes(name) });
  }
  return fields;
}

export function writeFields(schema: JsonSchema, fields: SchemaField[]): JsonSchema {
  return {
    ...schema, type: "object",
    properties: Object.fromEntries(fields.map(f => [f.name, { type: f.type }])),
    required: fields.filter(f => f.required).map(f => f.name),
  };
}

export function buildRunInput(schema: JsonSchema, values: Record<string, string>) {
  const fields = readFields(schema);
  if (!fields) throw new Error("Use JSON for this schema.");
  const entries: [string, unknown][] = [];
  for (const field of fields) {
    const value = Object.hasOwn(values, field.name) ? values[field.name] : "";
    if (!value.trim()) {
      if (field.required) throw new Error(`Enter a value for ${field.name}.`);
      continue;
    }
    if (field.type === "boolean" && !["true", "false"].includes(value)) throw new Error(`Choose true or false for ${field.name}.`);
    const typed = field.type === "string" ? value : field.type === "boolean" ? value === "true" : Number(value);
    if (typeof typed === "number" && (!Number.isFinite(typed) || (field.type === "integer" && !Number.isSafeInteger(typed)))) {
      throw new Error(`Enter a valid ${field.type} for ${field.name}.`);
    }
    entries.push([field.name, typed]);
  }
  return Object.fromEntries(entries);
}

export function checkRunInput(schema: JsonSchema, input: Record<string, unknown>) {
  const issue = validateAgainstSchema(schema, input).issues[0];
  if (issue) throw new Error(`${issue.path} — ${issue.message}`);
}
