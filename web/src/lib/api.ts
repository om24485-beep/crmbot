import type { Approval, ConversationSummary, StoredMessage } from "../../../shared/events";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const msg = (data as { error?: string } | undefined)?.error ?? `${res.status} ${res.statusText}`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body?: unknown) => request<T>("POST", url, body ?? {}),
  patch: <T>(url: string, body: unknown) => request<T>("PATCH", url, body),
  del: (url: string) => request<void>("DELETE", url),
};

export type Row = Record<string, unknown>;

export interface Health {
  ok: boolean;
  provider: "anthropic" | "scripted";
  providerLabel: string;
  model: string | null;
}

export interface ConversationDetail extends ConversationSummary {
  messages: StoredMessage[];
}

export interface Mission {
  id: number;
  name: string;
  goal: string;
  interval_minutes: number | null;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string | null;
  last_conversation_id: string | null;
  running?: boolean;
}

export interface AuditEntry {
  id: number;
  entity: string;
  entity_id: number;
  action: "create" | "update" | "delete";
  actor: string;
  conversation_id: string | null;
  summary: string;
  created_at: string;
  undone_at: string | null;
}

export interface Insight {
  kind: string;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  prompt: string;
  entity: "contact" | "deal" | "company" | null;
  id: number | null;
}

export type { Approval, ConversationSummary, StoredMessage };

/** Start a new conversation with a first message; returns its id. */
export async function startConversation(message: string): Promise<string> {
  const conv = await api.post<ConversationSummary>("/api/conversations", { message });
  return conv.id;
}
