import { CONVERSATION_DEFAULTS } from "@multi-agent/types";

export interface ConversationRuntimeConfig {
  maxMessageChars: number;
  maxPendingPerConversation: number;
  retentionDays: number;
  contextSeedMaxBytes: number;
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (!value?.trim()) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function conversationRuntimeConfigFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): ConversationRuntimeConfig {
  return {
    maxMessageChars: positiveInt(env.CONVERSATION_MAX_MESSAGE_CHARS, CONVERSATION_DEFAULTS.maxMessageChars),
    maxPendingPerConversation: positiveInt(
      env.CONVERSATION_MAX_PENDING_PER_CONVERSATION ?? env.CONVERSATION_MAX_PENDING,
      CONVERSATION_DEFAULTS.maxPendingPerConversation,
    ),
    retentionDays: positiveInt(
      env.CONVERSATION_SESSION_RETENTION_DAYS,
      CONVERSATION_DEFAULTS.retentionDays,
    ),
    contextSeedMaxBytes: positiveInt(
      env.CONVERSATION_CONTEXT_SEED_MAX_BYTES,
      CONVERSATION_DEFAULTS.contextSeedMaxBytes,
    ),
  };
}

let activeConfig: ConversationRuntimeConfig = conversationRuntimeConfigFromEnvironment();

/** Called once at process startup (execution server). */
export function setConversationRuntimeConfig(config: ConversationRuntimeConfig): void {
  activeConfig = config;
}

export function getConversationRuntimeConfig(): ConversationRuntimeConfig {
  return activeConfig;
}