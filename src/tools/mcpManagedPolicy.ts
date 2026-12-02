import type { ToolRecord } from "@multi-agent/types";

type Environment = Readonly<Record<string, string | undefined>>;

export function mcpEnvironmentKey(alias: string, setting: string) {
  return "TOOL_MCP_" + alias.toUpperCase().replace(/[^A-Z0-9]+/g, "_") + "_" + setting;
}

export function mcpManagedPolicy(tool: ToolRecord, env: Environment = process.env) {
  if (tool.category !== "mcp") return undefined;
  const alias = String(tool.configuration.server ?? tool.configuration.provider ?? "").trim();
  if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(alias)) return undefined;
  const setting = (key: string) => env[mcpEnvironmentKey(alias, key)];
  const values = (key: string) => new Set((setting(key) ?? "").split(",").map(value => value.trim()).filter(Boolean));
  const timeoutMs = Number(setting("TIMEOUT_MS"));
  return {
    tenants: values("TENANTS"),
    tools: values("TOOLS"),
    writeTools: values("WRITE_TOOLS"),
    name: String(tool.configuration.tool ?? tool.configuration.toolName ?? ""),
    timeoutMs: Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 600_000 ? timeoutMs : undefined,
  };
}

export function isManagedMcpWrite(tool: ToolRecord) {
  const policy = mcpManagedPolicy(tool);
  return Boolean(tool.impact === "write" && policy?.tenants.size && policy.tools.has(policy.name) && policy.writeTools.has(policy.name));
}
