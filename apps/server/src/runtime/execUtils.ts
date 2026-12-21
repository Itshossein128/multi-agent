import type { NodeRetryPolicy } from "@multi-agent/types";

export function abortError(): Error {
  const error = new Error("Execution cancelled");
  error.name = "AbortError";
  return error;
}

export function abortableDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  if (delayMs <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, delayMs);
    const onAbort = () => { clearTimeout(timer); reject(abortError()); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function combineSignals(parent?: AbortSignal, branch?: AbortSignal): AbortSignal | undefined {
  if (parent && branch) return AbortSignal.any([parent, branch]);
  return parent ?? branch;
}

export function retryDelay(policy: Required<NodeRetryPolicy>, failedAttempt: number, maximum: number): number {
  return Math.min(maximum, Math.round(policy.backoffMs * policy.backoffMultiplier ** (failedAttempt - 1)));
}

export function isGraphInterrupt(error: unknown): boolean {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : "";
  return name === "GraphInterrupt" || name === "GraphBubbleUp" || String(error).includes("GraphInterrupt");
}

export function asToolInput(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : { value }; }

/**
 * Extract a JSON object that carries routing/branch fields from free-form agent text.
 * Supports raw JSON objects as well as Markdown fenced ```json ... ``` blocks.
 */
export function coerceBranchCarrier(value: unknown, valueField?: string): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return value;
  const trimmed = value.trim();

  const candidates: string[] = [];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const inner = match[1]?.trim();
    if (inner && inner.startsWith("{") && inner.endsWith("}")) {
      candidates.unshift(inner);
    }
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    candidates.push(trimmed.slice(start, end + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      if (valueField && typeof record[valueField] === "string") return parsed;
      if (typeof record.branch === "string" || typeof record.branchKey === "string") return parsed;
      if (typeof record.next === "string" || typeof record.nextAction === "string") return parsed;
      if (typeof record.convergeStatus === "string" || typeof record.qaStatus === "string") return parsed;
      if (typeof record.verdict === "string") {
        const verdict = record.verdict.toLowerCase();
        if (verdict === "approve" || verdict === "approved") return { ...record, branch: "approved" };
        if (verdict === "reject" || verdict === "rejected") return { ...record, branch: "rejected" };
      }
      if (typeof record.status === "string") return parsed;
    } catch {
      /* try next candidate */
    }
  }
  return value;
}

export function branchValue(value: Record<string, unknown>, field?: string): string | undefined {
  const raw = field ? value[field] : value.branch ?? value.branchKey ?? value.verdict ?? value.status;
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "passed" || normalized === "success" || normalized === "successful") return "pass";
  if (normalized === "failed" || normalized === "error" || normalized === "blocked") return "fail";
  if (normalized === "approve") return "approved";
  if (normalized === "reject") return "rejected";
  return normalized;
}

function formatCliQuestionOptions(rawOptions: unknown): string {
  if (!rawOptions || typeof rawOptions !== "object") return "";
  if (Array.isArray(rawOptions)) {
    const lines = rawOptions
      .map((item) => {
        if (typeof item === "string" && item.trim()) return `  - ${item.trim()}`;
        if (!item || typeof item !== "object" || Array.isArray(item)) return "";
        const opt = item as Record<string, unknown>;
        const optId =
          typeof opt.id === "string" && opt.id.trim()
            ? opt.id.trim()
            : typeof opt.key === "string" && opt.key.trim()
              ? opt.key.trim()
              : "";
        const optLabel =
          typeof opt.label === "string" && opt.label.trim()
            ? opt.label.trim()
            : typeof opt.title === "string" && opt.title.trim()
              ? opt.title.trim()
              : typeof opt.description === "string" && opt.description.trim()
                ? opt.description.trim()
                : typeof opt.text === "string" && opt.text.trim()
                  ? opt.text.trim()
                  : "";
        const optSource =
          typeof opt.source === "string" && opt.source.trim() && opt.source.trim() !== optLabel
            ? ` (${opt.source.trim()})`
            : "";
        if (!optId && !optLabel) return "";
        return optId && optLabel
          ? `  - ${optId}: ${optLabel}${optSource}`
          : `  - ${optLabel || optId}${optSource}`;
      })
      .filter(Boolean);
    return lines.join("\n");
  }
  return Object.entries(rawOptions as Record<string, unknown>)
    .map(([k, v]) => `  - ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("\n");
}

function normalizeSingleCliQuestion(
  obj: Record<string, unknown>,
  fallbackIndex: number,
): { id: string; prompt: string; required?: boolean; missingField?: string } | null {
  const rawPrompt =
    typeof obj.prompt === "string" && obj.prompt.trim()
      ? obj.prompt.trim()
      : typeof obj.question === "string" && obj.question.trim()
        ? obj.question.trim()
        : typeof obj.text === "string" && obj.text.trim()
          ? obj.text.trim()
          : typeof obj.human_decision_required === "string" && obj.human_decision_required.trim()
            ? obj.human_decision_required.trim()
            : "";
  if (!rawPrompt) return null;

  let prompt = rawPrompt;
  const optionLines = formatCliQuestionOptions(obj.options);
  if (optionLines) prompt = `${prompt}\nOptions:\n${optionLines}`;
  if (typeof obj.recommendedOption === "string" && obj.recommendedOption.trim()) {
    const recReason =
      typeof obj.recommendationReason === "string" && obj.recommendationReason.trim()
        ? ` — ${obj.recommendationReason.trim()}`
        : "";
    prompt = `${prompt}\nRecommended: ${obj.recommendedOption.trim()}${recReason}`;
  }
  if (typeof obj.answerFormat === "string" && obj.answerFormat.trim()) {
    prompt = `${prompt}\nAnswer format: ${obj.answerFormat.trim()}`;
  }

  const fromHumanDecisionField =
    !(typeof obj.prompt === "string" && obj.prompt.trim()) &&
    !(typeof obj.question === "string" && obj.question.trim()) &&
    !(typeof obj.text === "string" && obj.text.trim()) &&
    typeof obj.human_decision_required === "string" &&
    Boolean(obj.human_decision_required.trim());

  const rawId =
    typeof obj.id === "string" && obj.id.trim()
      ? obj.id.trim()
      : typeof obj.questionId === "string" && obj.questionId.trim()
        ? obj.questionId.trim()
        : typeof obj.question_id === "string" && obj.question_id.trim()
          ? obj.question_id.trim()
          : typeof obj.requirementId === "string" && obj.requirementId.trim()
            ? obj.requirementId.trim()
            : typeof obj.requirement_id === "string" && obj.requirement_id.trim()
              ? obj.requirement_id.trim()
              : fromHumanDecisionField
                ? "human-decision"
                : `Q${fallbackIndex}`;
  const missingField =
    typeof obj.missingField === "string" && obj.missingField.trim()
      ? obj.missingField.trim().slice(0, 128)
      : typeof obj.requirement_id === "string" && obj.requirement_id.trim()
        ? obj.requirement_id.trim().slice(0, 128)
        : typeof obj.requirementId === "string" && obj.requirementId.trim()
          ? obj.requirementId.trim().slice(0, 128)
          : undefined;
  return {
    id: rawId.slice(0, 64),
    prompt: prompt.slice(0, 2000),
    required: typeof obj.required === "boolean" ? obj.required : true,
    ...(missingField ? { missingField } : {}),
  };
}

function normalizeCliClarificationQuestions(
  rawQuestions: unknown,
  fallbackRecord?: Record<string, unknown>,
): Array<{
  id: string;
  prompt: string;
  required?: boolean;
  missingField?: string;
}> {
  const questions: Array<{ id: string; prompt: string; required?: boolean; missingField?: string }> = [];
  if (Array.isArray(rawQuestions)) {
    for (let i = 0; i < rawQuestions.length && questions.length < 20; i++) {
      const item = rawQuestions[i];
      if (typeof item === "string" && item.trim()) {
        questions.push({ id: `Q${i + 1}`, prompt: item.trim().slice(0, 2000), required: true });
        continue;
      }
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const normalized = normalizeSingleCliQuestion(item as Record<string, unknown>, questions.length + 1);
      if (normalized) questions.push(normalized);
    }
  }
  if (questions.length === 0 && fallbackRecord) {
    const single = normalizeSingleCliQuestion(fallbackRecord, 1);
    if (single) questions.push(single);
  }
  return questions;
}

function normalizeNeedsHumanRecord(record: Record<string, unknown>, rawValue: unknown): Record<string, unknown> {
  const questions = normalizeCliClarificationQuestions(record.questions, record);
  const reasonSource =
    record.reason ??
    record.required_input ??
    record.requiredInput ??
    record.blocker ??
    record.whyItMatters ??
    record.notes ??
    record.message ??
    record.summary ??
    record.question ??
    record.human_decision_required;
  const reason =
    typeof reasonSource === "string" && reasonSource.trim()
      ? reasonSource.trim().slice(0, 2000)
      : "Agent requested human clarification or decision before proceeding.";
  const purpose =
    record.purpose === "approval" || record.purpose === "clarification"
      ? record.purpose
      : questions.length > 0
        ? "clarification"
        : "approval";
  const contractVersion =
    Number.isInteger(record.contractVersion) && (record.contractVersion as number) >= 1
      ? (record.contractVersion as number)
      : 1;
  return {
    contractVersion,
    status: "needs_human",
    value: rawValue,
    needsHuman: {
      reason,
      purpose,
      ...(questions.length > 0 ? { questions } : {}),
    },
  };
}

/**
 * Extract a structured NodeResultEnvelope (especially `needs_human` or `blocked`)
 * from CLI agent string outputs that wrap JSON inside Markdown prose/code fences,
 * or from plain `needs_human` objects that carry top-level clarification fields
 * (`question`, `questions`, `options`, `reason`, etc.) without a `needsHuman` wrapper.
 */
export function extractStructuredResultEnvelope(value: unknown, repairGrokWrapper = false): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (
      record.status === "needs_human" &&
      record.needsHuman === undefined &&
      (record.contractVersion === undefined || (Number.isInteger(record.contractVersion) && (record.contractVersion as number) >= 1)) &&
      (record.branch === undefined || typeof record.branch === "string") &&
      record.error === undefined &&
      record.diagnostics === undefined
    ) {
      const hasCliNeedsHumanFields =
        Array.isArray(record.questions) ||
        typeof record.question === "string" ||
        typeof record.prompt === "string" ||
        typeof record.human_decision_required === "string" ||
        typeof record.reason === "string" ||
        typeof record.required_input === "string" ||
        typeof record.requiredInput === "string" ||
        typeof record.blocker === "string" ||
        typeof record.whyItMatters === "string";
      if (hasCliNeedsHumanFields) {
        return normalizeNeedsHumanRecord(record, value);
      }
    }
    return value;
  }
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;

  const candidates: Array<{ text: string; allowGrokRepair: boolean }> = [];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let fenceCount = 0;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    fenceCount += 1;
    const inner = match[1]?.trim();
    if (inner && inner.startsWith("{") && inner.endsWith("}")) {
      candidates.unshift({ text: inner, allowGrokRepair: false });
    }
  }
  if (candidates.length === 1 && fenceCount === 1 && trimmed.endsWith("```") && trimmed.split("```").length === 3) {
    candidates[0].allowGrokRepair = true;
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    candidates.push({ text: trimmed, allowGrokRepair: fenceCount === 0 });
  } else if (trimmed.endsWith("}")) {
    // CLI agents (such as Grok in text mode) often emit progress lines before
    // the final unfenced JSON envelope. Scan line-start `{` positions from the
    // end so we extract only a trailing standalone JSON object, never inline prose.
    const lineStarts: number[] = [];
    const lineBraceRegex = /(?:^|\r?\n)[ \t]*\{/g;
    let braceMatch: RegExpExecArray | null;
    while ((braceMatch = lineBraceRegex.exec(trimmed)) !== null) {
      lineStarts.push(braceMatch.index + braceMatch[0].length - 1);
    }
    for (let i = lineStarts.length - 1; i >= 0; i -= 1) {
      candidates.push({
        text: trimmed.slice(lineStarts[i]).trim(),
        allowGrokRepair: fenceCount === 0,
      });
    }
  }

  for (const { text: candidate, allowGrokRepair } of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      // Some Grok CLI replies close the complete value but omit the envelope's
      // final brace. Never guess fields, repair inner data, or infer a decision.
      if (!repairGrokWrapper || !allowGrokRepair) continue;
      try {
        const repaired = JSON.parse(candidate + "}");
        if (repaired?.contractVersion !== 1 || repaired.status !== "success" ||
            Object.keys(repaired).length !== 3 || !repaired.value ||
            typeof repaired.value !== "object" || Array.isArray(repaired.value)) continue;
        parsed = repaired;
      } catch {
        continue;
      }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const status = typeof record.status === "string" ? record.status.trim() : "";

    if (status === "needs_human") {
      if (record.needsHuman && typeof record.needsHuman === "object" && !Array.isArray(record.needsHuman)) {
        return { ...record, ...(record.value === undefined ? { value } : {}) };
      }
      return normalizeNeedsHumanRecord(record, value);
    }

    if (
      status === "blocked" &&
      (record.error !== undefined ||
        typeof record.reason === "string" ||
        typeof record.required_input === "string" ||
        typeof record.blocked_stage === "string")
    ) {
      if (record.error && typeof record.error === "object" && !Array.isArray(record.error)) {
        return { ...record, ...(record.value === undefined ? { value } : {}) };
      }
      const msgSource =
        record.reason ??
        record.required_input ??
        record.notes ??
        record.message ??
        "Agent reported that execution is blocked.";
      return {
        contractVersion: 1,
        status: "blocked",
        value,
        error: {
          code: "AGENT_BLOCKED",
          message: typeof msgSource === "string" && msgSource.trim() ? msgSource.trim().slice(0, 500) : "Agent reported that execution is blocked.",
          retryable: false,
        },
      };
    }

    if (record.contractVersion !== undefined && status) {
      return record;
    }
  }

  return value;
}
