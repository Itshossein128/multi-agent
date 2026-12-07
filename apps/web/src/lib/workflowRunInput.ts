import type {
  InputNodeConfig,
  InputNodeFormatSettings,
  WorkflowDefaultInputFormat,
  WorkflowDefinition,
  WorkflowInputFormat,
} from "@multi-agent/types";

export type WorkflowRunInputMode = "text" | "json";

export type ExtendedInputNodeConfig = InputNodeConfig & InputNodeFormatSettings;

export interface ResolvedInputNodeFormatConfig {
  inputKey: string;
  description: string;
  acceptedFormats: WorkflowInputFormat;
  defaultFormat: WorkflowDefaultInputFormat;
  textPlaceholder: string;
  jsonSample: string;
  hasInputSchema: boolean;
}

/**
 * Resolve normalized input format configuration from a workflow definition's
 * Input node. Backwards-compatible with legacy definitions that omit format
 * fields (defaults to accepting both Text and JSON, starting in Text mode).
 */
export function resolveInputNodeFormatConfig(
  definition: Pick<WorkflowDefinition, "nodes"> | null | undefined,
): ResolvedInputNodeFormatConfig {
  const inputNode = definition?.nodes.find((node) => node.type === "input");
  const config = (inputNode?.config ?? {}) as Partial<ExtendedInputNodeConfig>;
  const inputKey =
    typeof config.inputKey === "string" && config.inputKey.trim()
      ? config.inputKey.trim()
      : "input";
  const description = typeof config.description === "string" ? config.description : "";
  const acceptedFormats: WorkflowInputFormat =
    config.acceptedFormats === "text" ||
    config.acceptedFormats === "json" ||
    config.acceptedFormats === "both"
      ? config.acceptedFormats
      : "both";
  const defaultFormat: WorkflowDefaultInputFormat =
    acceptedFormats === "text"
      ? "text"
      : acceptedFormats === "json"
        ? "json"
        : config.defaultFormat === "json"
          ? "json"
          : "text";
  const textPlaceholder =
    typeof config.textPlaceholder === "string" ? config.textPlaceholder.trim() : "";
  const jsonSample =
    typeof config.jsonSample === "string" ? config.jsonSample.trim() : "";
  const hasInputSchema = Boolean(
    inputNode?.contract?.inputSchema &&
      Object.keys(inputNode.contract.inputSchema).length > 0,
  );

  return {
    inputKey,
    description,
    acceptedFormats,
    defaultFormat,
    textPlaceholder,
    jsonSample,
    hasInputSchema,
  };
}

/** Format a short human-readable label for an input format mode. */
export function formatInputModeLabel(format: WorkflowInputFormat): string {
  if (format === "text") return "Text";
  if (format === "json") return "JSON";
  return "Text & JSON";
}

/** Text mode wraps into `{ [inputKey]: value }` (default `"input"`); JSON mode parses a JSON object. */
export function parseWorkflowRunInput(
  value: string,
  mode: WorkflowRunInputMode,
  options?: { inputKey?: string },
): Record<string, unknown> {
  if (mode === "text") {
    const key = options?.inputKey?.trim() || "input";
    return { [key]: value };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Run input must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Run input must be a JSON object with named fields.");
  }
  return parsed as Record<string, unknown>;
}

/** Validate a JSON object sample string; returns null when valid or empty. */
export function validateJsonObjectSample(value: string): string | null {
  if (!value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "Must be a JSON object (e.g. {\"key\": \"value\"}).";
    }
    return null;
  } catch {
    return "Must be valid JSON syntax.";
  }
}
