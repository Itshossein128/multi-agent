/**
 * Classify provider resume failures for Agent Conversations (Feature 024).
 *
 * Returns:
 * - "SESSION_UNAVAILABLE" — missing/expired/unknown provider session (never auto-fallback)
 * - "SESSION_BUSY" — session locked/in-use elsewhere (conversation stays continuable)
 * - null — not a resume-session classification (generic execution failure)
 */

export type SessionResumeErrorKind = "SESSION_UNAVAILABLE" | "SESSION_BUSY";

const SESSION_UNAVAILABLE_PATTERNS: RegExp[] = [
  /\bsession\s+not\s+found\b/i,
  /\bthread\s+not\s+found\b/i,
  /\bunknown\s+(?:thread|session)\b/i,
  /\bno\s+such\s+session\b/i,
  /\bsession\s+(?:id\s+)?(?:missing|expired|invalid|unknown)\b/i,
  /\bconversation\s+not\s+found\b/i,
  /\bresume\s+(?:failed|error).*(?:session|thread|conversation)\b/i,
  /\bcould\s+not\s+(?:find|load|resume)\s+(?:the\s+)?(?:session|thread|conversation)\b/i,
  /\bmissing\s+worker\s+session\b/i,
  /\bsession\s+directory\s+(?:missing|not\s+found)\b/i,
];

const SESSION_BUSY_PATTERNS: RegExp[] = [
  /\bsession\s+(?:is\s+)?(?:busy|locked|in[- ]use)\b/i,
  /\bthread\s+(?:is\s+)?(?:busy|locked|in[- ]use)\b/i,
  /\balready\s+(?:in\s+use|locked)\b/i,
  /\banother\s+process\s+(?:holds|owns|has)\s+(?:the\s+)?(?:session|lock)\b/i,
];

const RESUME_CAPABLE_PROVIDERS = new Set(["codex", "claude-code", "agy", "cursor", "grok"]);

export function isResumeCapableCliProvider(provider: string | undefined | null): boolean {
  return typeof provider === "string" && RESUME_CAPABLE_PROVIDERS.has(provider);
}

/**
 * Inspect stderr/stdout/error text (and optional exit code) from a CLI/API resume attempt.
 * Prefer stderr, then stdout, then the Error message.
 */
export function classifySessionResumeError(input: {
  provider?: string;
  stderr?: string;
  stdout?: string;
  message?: string;
  exitCode?: number | null;
  missingWorkerSessionState?: boolean;
}): SessionResumeErrorKind | null {
  if (input.missingWorkerSessionState) {
    return "SESSION_UNAVAILABLE";
  }

  const haystack = [input.stderr, input.stdout, input.message]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join("\n");

  if (!haystack) return null;

  // Busy takes precedence when both match — operator can retry without marking unavailable.
  for (const pattern of SESSION_BUSY_PATTERNS) {
    if (pattern.test(haystack)) return "SESSION_BUSY";
  }
  for (const pattern of SESSION_UNAVAILABLE_PATTERNS) {
    if (pattern.test(haystack)) return "SESSION_UNAVAILABLE";
  }

  return null;
}
