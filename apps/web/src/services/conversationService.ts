import type {
  ConversationDetailResponse,
  ResolveConversationApprovalRequest,
  RunConversationsResponse,
  StartFreshConversationRequest,
  StartFreshConversationResponse,
  SubmitConversationMessageRequest,
  SubmitConversationMessageResponse,
} from "@multi-agent/types";
import { executionApiBase } from "@/lib/orgRoute";
import { requestJson } from "./requestJson";

function request<T>(path: string, init?: RequestInit): Promise<T> {
  return requestJson<T>(path, init, { apiUrl: executionApiBase() });
}

function runConversationsBase(runId: string): string {
  return `/runs/${encodeURIComponent(runId)}/conversations`;
}

export const conversationService = {
  listRunConversations(runId: string) {
    return request<RunConversationsResponse>(runConversationsBase(runId));
  },

  getConversation(runId: string, conversationId: string) {
    return request<ConversationDetailResponse>(
      `${runConversationsBase(runId)}/${encodeURIComponent(conversationId)}`,
    );
  },

  submitConversationMessage(
    runId: string,
    conversationId: string,
    body: SubmitConversationMessageRequest,
  ) {
    const submissionId = body.submissionId?.trim();
    return request<SubmitConversationMessageResponse>(
      `${runConversationsBase(runId)}/${encodeURIComponent(conversationId)}/messages`,
      {
        method: "POST",
        headers: submissionId ? { "Idempotency-Key": submissionId } : undefined,
        body: JSON.stringify(body),
      },
    );
  },

  startFreshConversation(runId: string, body: StartFreshConversationRequest) {
    return request<StartFreshConversationResponse>(`${runConversationsBase(runId)}/fresh`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  resolveConversationApproval(
    runId: string,
    conversationId: string,
    exchangeId: string,
    approvalId: string,
    body: ResolveConversationApprovalRequest,
  ) {
    return request<{ approval: unknown; exchange: unknown }>(
      `${runConversationsBase(runId)}/${encodeURIComponent(conversationId)}/exchanges/${encodeURIComponent(exchangeId)}/approvals/${encodeURIComponent(approvalId)}/resolve`,
      { method: "POST", body: JSON.stringify(body) },
    );
  },

  cancelConversationExchange(runId: string, conversationId: string, exchangeId: string) {
    return request<{ exchange: unknown }>(
      `${runConversationsBase(runId)}/${encodeURIComponent(conversationId)}/exchanges/${encodeURIComponent(exchangeId)}/cancel`,
      { method: "POST" },
    );
  },

  eventsUrl(runId: string, conversationId: string, afterSequence = 0) {
    const base = executionApiBase();
    return `${base}${runConversationsBase(runId)}/${encodeURIComponent(conversationId)}/events?sequence=${Math.max(0, afterSequence)}`;
  },
};