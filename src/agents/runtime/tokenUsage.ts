function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Keep missing counts distinct from explicit zeroes when pricing a model response. */
export function readTokenUsage(usage: Record<string, unknown> = {}) {
  const inputTokens =
    tokenCount(usage.input_tokens) ?? tokenCount(usage.inputTokens) ??
    tokenCount(usage.prompt_tokens) ?? tokenCount(usage.promptTokens);
  const outputTokens =
    tokenCount(usage.output_tokens) ?? tokenCount(usage.outputTokens) ??
    tokenCount(usage.completion_tokens) ?? tokenCount(usage.completionTokens);
  const totalTokens = tokenCount(usage.total_tokens) ?? tokenCount(usage.totalTokens) ??
    (inputTokens !== undefined || outputTokens !== undefined
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : undefined);
  return { inputTokens, outputTokens, totalTokens };
}
