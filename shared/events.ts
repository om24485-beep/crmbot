/** Server -> browser events, delivered over Server-Sent Events. */
import type { UINode } from "./ui";

export type ToolStatus = "running" | "ok" | "error" | "awaiting_approval" | "denied";

export type AgentEvent =
  | { type: "run_started"; conversationId: string; runId: string; provider: string }
  | { type: "text_delta"; conversationId: string; text: string }
  | { type: "thinking_delta"; conversationId: string; text: string }
  | { type: "tool_call"; conversationId: string; toolUseId: string; name: string; input: unknown; status: ToolStatus }
  | {
      type: "tool_result";
      conversationId: string;
      toolUseId: string;
      name: string;
      status: ToolStatus;
      summary: string;
    }
  | { type: "ui"; conversationId: string; toolUseId: string; title?: string; layout: UINode }
  | { type: "screenshot"; conversationId: string; data: string; mediaType: string; caption: string; url?: string }
  | { type: "message_appended"; conversationId: string; message: StoredMessage }
  | { type: "approval_requested"; approval: Approval }
  | { type: "approval_resolved"; approval: Approval }
  | {
      type: "run_finished";
      conversationId: string;
      runId: string;
      stopReason: string;
      usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null };
    }
  | { type: "run_error"; conversationId: string; message: string }
  | { type: "data_changed"; entities: string[] }
  | { type: "conversation_updated"; conversation: ConversationSummary }
  | { type: "mission_updated"; missionId: number };

export interface StoredMessage {
  id: number;
  role: "user" | "assistant";
  content: unknown[];
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  source: "chat" | "mission";
  missionId: number | null;
  status: "idle" | "running";
  createdAt: string;
  updatedAt: string;
}

export interface Approval {
  id: number;
  conversationId: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
  reason: string;
  status: "pending" | "approved" | "denied";
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
}
