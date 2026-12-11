/**
 * The agent loop. A hand-written loop (rather than the SDK tool runner)
 * because it needs human approvals mid-turn, a live browser view, user
 * interjections while it works, and durable history in SQLite.
 *
 * History is append-only: assistant turns are stored and replayed exactly as
 * returned (thinking blocks included) and the system prompt is frozen per
 * conversation, which keeps prompt caching and preserved thinking valid.
 */
import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent, ConversationSummary, StoredMessage } from "../../shared/events";
import { all, get, now, run } from "../db";
import { bus } from "../bus";
import { config } from "../config";
import { getSettings } from "../settings";
import { requestApproval } from "./approvals";
import { computerFor, existingComputer } from "./computer";
import { buildSystemPrompt } from "./system-prompt";
import { TOOL_BY_NAME, type Policy, type ToolOutput } from "./tools";
import { AnthropicProvider } from "./providers/anthropic";
import { ScriptedProvider } from "./providers/scripted";
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaToolResultBlockParam,
  ModelProvider,
} from "./providers/types";

type ToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;

const COMPUTER_MEMBERS = new Set([
  "screenshot",
  "zoom",
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "left_click_drag",
  "mouse_move",
  "left_mouse_down",
  "left_mouse_up",
  "cursor_position",
  "scroll",
  "type",
  "key",
  "hold_key",
  "wait",
]);

const NOT_EXECUTED = "Not executed: an earlier computer action in this turn failed.";

// ------------------------------------------------------------ provider

let provider: ModelProvider | null = null;
export function getProvider(): ModelProvider {
  provider ??= config.provider === "anthropic" ? new AnthropicProvider() : new ScriptedProvider();
  return provider;
}
/** Tests inject providers here. */
export function setProvider(p: ModelProvider | null): void {
  provider = p;
}

// ------------------------------------------------------------ conversation store

interface ConversationRow {
  id: string;
  title: string;
  source: "chat" | "mission";
  mission_id: number | null;
  system_prompt: string;
  created_at: string;
  updated_at: string;
}

const active = new Map<string, { runId: string; abort: AbortController; interjections: string[] }>();

function summary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    source: row.source,
    missionId: row.mission_id,
    status: active.has(row.id) ? "running" : "idle",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createConversation(opts: { title?: string; source?: "chat" | "mission"; missionId?: number; missionName?: string } = {}): ConversationSummary {
  const id = randomUUID();
  const ts = now();
  run(
    `INSERT INTO conversations (id, title, source, mission_id, system_prompt, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
    id,
    opts.title ?? "New conversation",
    opts.source ?? "chat",
    opts.missionId ?? null,
    buildSystemPrompt(opts.missionName ? { mission: { name: opts.missionName } } : {}),
    ts,
    ts,
  );
  const s = getConversation(id)!;
  bus.publish({ type: "conversation_updated", conversation: s });
  return s;
}

function conversationRow(id: string): ConversationRow | undefined {
  return get<ConversationRow>(`SELECT * FROM conversations WHERE id = ?`, id);
}

export function getConversation(id: string): ConversationSummary | undefined {
  const row = conversationRow(id);
  return row ? summary(row) : undefined;
}

export function listConversations(limit = 100): ConversationSummary[] {
  return all<ConversationRow>(`SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?`, limit).map(summary);
}

export function deleteConversation(id: string): void {
  if (active.has(id)) throw new Error("Stop the run before deleting this conversation");
  run(`DELETE FROM conversations WHERE id = ?`, id);
  void existingComputer(id)?.dispose();
}

export function renameConversation(id: string, title: string): ConversationSummary {
  run(`UPDATE conversations SET title = ? WHERE id = ?`, title.slice(0, 120), id);
  const s = getConversation(id);
  if (!s) throw new Error("conversation not found");
  bus.publish({ type: "conversation_updated", conversation: s });
  return s;
}

export function getMessages(conversationId: string): StoredMessage[] {
  return all<{ id: number; role: "user" | "assistant"; content: string; created_at: string }>(
    `SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id`,
    conversationId,
  ).map((r) => ({ id: r.id, role: r.role, content: JSON.parse(r.content) as unknown[], createdAt: r.created_at }));
}

function appendMessage(conversationId: string, role: "user" | "assistant", content: unknown[]): StoredMessage {
  const ts = now();
  const { lastInsertRowid } = run(
    `INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?,?,?,?)`,
    conversationId,
    role,
    JSON.stringify(content),
    ts,
  );
  run(`UPDATE conversations SET updated_at = ? WHERE id = ?`, ts, conversationId);
  const message: StoredMessage = { id: lastInsertRowid, role, content, createdAt: ts };
  bus.publish({ type: "message_appended", conversationId, message });
  return message;
}

/**
 * Turn stored messages into a valid request history. Deterministic, so the
 * same stored history always yields byte-identical requests:
 * - consecutive messages with the same role are merged;
 * - a tool_use left unanswered by a crash gets an error tool_result.
 */
export function toApiHistory(stored: StoredMessage[]): BetaMessageParam[] {
  const merged: { role: "user" | "assistant"; content: BetaContentBlockParam[] }[] = [];
  for (const m of stored) {
    const content = m.content as BetaContentBlockParam[];
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content = [...last.content, ...content];
    else merged.push({ role: m.role, content: [...content] });
  }
  for (let i = 0; i < merged.length; i++) {
    const m = merged[i];
    if (m.role !== "assistant") continue;
    const uses = m.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlockParam => b.type === "tool_use");
    if (uses.length === 0) continue;
    const next = merged[i + 1];
    const answered = new Set(
      next?.role === "user"
        ? next.content.flatMap((b) => (b.type === "tool_result" ? [b.tool_use_id] : []))
        : [],
    );
    const missing: BetaToolResultBlockParam[] = uses
      .filter((u) => !answered.has(u.id))
      .map((u) => ({
        type: "tool_result",
        tool_use_id: u.id,
        is_error: true,
        content: "Interrupted: this action did not complete.",
        ...(isComputerCall(u) ? { toolset_name: "computer" as const } : {}),
      }));
    if (missing.length === 0) continue;
    if (next?.role === "user") {
      // tool_result blocks must come first in the user turn.
      const results = next.content.filter((b) => b.type === "tool_result");
      const rest = next.content.filter((b) => b.type !== "tool_result");
      next.content = [...results, ...missing, ...rest];
    } else {
      merged.splice(i + 1, 0, { role: "user", content: missing });
    }
  }
  return merged;
}

function isComputerCall(block: { name: string }): boolean {
  const toolset = (block as { toolset_name?: unknown }).toolset_name;
  return toolset === "computer" || (COMPUTER_MEMBERS.has(block.name) && !TOOL_BY_NAME.has(block.name));
}

// ------------------------------------------------------------ runs

export function isRunning(conversationId: string): boolean {
  return active.has(conversationId);
}

export function stopRun(conversationId: string): boolean {
  const r = active.get(conversationId);
  if (!r) return false;
  r.abort.abort();
  return true;
}

/**
 * Send a user message. If the agent is already working in this conversation,
 * the message is delivered to it mid-run (steering) instead of starting a new run.
 */
export function sendMessage(conversationId: string, text: string): { runId: string; queued: boolean } {
  const conv = conversationRow(conversationId);
  if (!conv) throw new Error("conversation not found");
  const trimmed = text.trim();
  if (!trimmed) throw new Error("message is empty");
  const running = active.get(conversationId);
  if (running) {
    running.interjections.push(trimmed);
    return { runId: running.runId, queued: true };
  }
  if (conv.title === "New conversation") {
    renameConversation(conversationId, trimmed.length > 60 ? `${trimmed.slice(0, 57)}…` : trimmed);
  }
  appendMessage(conversationId, "user", [{ type: "text", text: trimmed }]);
  const runId = randomUUID();
  const abort = new AbortController();
  active.set(conversationId, { runId, abort, interjections: [] });
  publishConversation(conversationId);
  void runLoop(conversationId, runId, abort.signal).finally(() => {
    active.delete(conversationId);
    publishConversation(conversationId);
  });
  return { runId, queued: false };
}

function publishConversation(id: string): void {
  const s = getConversation(id);
  if (s) bus.publish({ type: "conversation_updated", conversation: s });
}

/** Resolves when the conversation has no active run (used by missions and tests). */
export async function waitForIdle(conversationId: string, timeoutMs = 600_000): Promise<void> {
  const start = Date.now();
  while (active.has(conversationId)) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for run");
    await new Promise((r) => setTimeout(r, 50));
  }
}

function effectivePolicy(name: string, computer: boolean): Policy {
  const s = getSettings();
  if (computer) return s.computer_policy;
  return s.tool_policies[name] ?? TOOL_BY_NAME.get(name)?.defaultPolicy ?? "auto";
}

function summarizeInput(input: unknown): string {
  const text = JSON.stringify(input ?? {});
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

async function runLoop(conversationId: string, runId: string, signal: AbortSignal): Promise<void> {
  const p = getProvider();
  const emit = (e: AgentEvent) => bus.publish(e);
  emit({ type: "run_started", conversationId, runId, provider: p.label });
  let stopReason = "end_turn";
  let usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null } | undefined;
  try {
    for (let turn = 1; ; turn++) {
      if (signal.aborted) {
        stopReason = "stopped";
        break;
      }
      if (turn > config.maxTurnsPerRun) {
        stopReason = "max_turns";
        appendMessage(conversationId, "user", [
          { type: "text", text: `[System note: the run reached its limit of ${config.maxTurnsPerRun} turns and was paused. Ask the user whether to continue.]` },
        ]);
        break;
      }
      const conv = conversationRow(conversationId);
      if (!conv) throw new Error("conversation was deleted");
      const history = toApiHistory(getMessages(conversationId));
      let message: BetaMessage;
      try {
        message = await p.createTurn(
          { system: conv.system_prompt, messages: history, signal },
          {
            onText: (text) => emit({ type: "text_delta", conversationId, text }),
            onThinking: (text) => emit({ type: "thinking_delta", conversationId, text }),
            onReset: () => emit({ type: "text_delta", conversationId, text: "\n\n_(connection interrupted — retrying)_\n\n" }),
          },
        );
      } catch (err) {
        if (signal.aborted) {
          stopReason = "stopped";
          break;
        }
        throw err;
      }
      usage = {
        input_tokens: (usage?.input_tokens ?? 0) + (message.usage?.input_tokens ?? 0),
        output_tokens: (usage?.output_tokens ?? 0) + (message.usage?.output_tokens ?? 0),
        cache_read_input_tokens: (usage?.cache_read_input_tokens ?? 0) + (message.usage?.cache_read_input_tokens ?? 0),
      };
      appendMessage(conversationId, "assistant", message.content as unknown[]);
      stopReason = message.stop_reason ?? "end_turn";

      if (message.stop_reason === "refusal") break;
      if (message.stop_reason === "pause_turn") continue;

      const toolUses = message.content.filter((b): b is ToolUseBlock => b.type === "tool_use");
      const pending = active.get(conversationId)?.interjections ?? [];
      if (toolUses.length === 0) {
        if (pending.length > 0 && !signal.aborted) {
          appendMessage(conversationId, "user", [{ type: "text", text: pending.splice(0).join("\n\n") }]);
          continue;
        }
        break;
      }

      const results = await executeTools(conversationId, toolUses, signal, message.stop_reason === "max_tokens");
      const content: BetaContentBlockParam[] = [...results];
      if (pending.length > 0) {
        content.push({ type: "text", text: `[Message from the user while you were working]\n${pending.splice(0).join("\n\n")}` });
      }
      appendMessage(conversationId, "user", content);
      if (signal.aborted) {
        stopReason = "stopped";
        break;
      }
    }
  } catch (err) {
    stopReason = "error";
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[agent] run ${runId} failed:`, message);
    emit({ type: "run_error", conversationId, message });
  } finally {
    emit({ type: "run_finished", conversationId, runId, stopReason, usage });
  }
}

async function executeTools(
  conversationId: string,
  toolUses: ToolUseBlock[],
  signal: AbortSignal,
  truncated: boolean,
): Promise<BetaToolResultBlockParam[]> {
  const emit = (e: AgentEvent) => bus.publish(e);
  const results: BetaToolResultBlockParam[] = [];
  let computerFailed = false;
  const computer = () =>
    computerFor(conversationId, (f) =>
      emit({ type: "screenshot", conversationId, data: f.data, mediaType: f.mediaType, caption: f.caption, url: f.url }),
    );

  for (const block of toolUses) {
    const isComputer = isComputerCall(block);
    const base = { type: "tool_result" as const, tool_use_id: block.id, ...(isComputer ? { toolset_name: "computer" as const } : {}) };
    const fail = (text: string, status: "error" | "denied" = "error"): void => {
      results.push({ ...base, is_error: true, content: [{ type: "text", text }] });
      emit({ type: "tool_result", conversationId, toolUseId: block.id, name: block.name, status, summary: text.slice(0, 200) });
    };

    emit({ type: "tool_call", conversationId, toolUseId: block.id, name: block.name, input: block.input, status: "running" });

    if (signal.aborted) {
      fail("Stopped by the user before this ran.");
      continue;
    }
    if (truncated) {
      fail("Your response hit max_tokens, so this call's input may be cut off. It was not executed; re-issue it (with shorter input if possible).");
      continue;
    }
    if (isComputer && computerFailed) {
      fail(NOT_EXECUTED);
      continue;
    }

    const spec = isComputer ? undefined : TOOL_BY_NAME.get(block.name);
    if (!isComputer && !spec) {
      fail(`Unknown tool ${block.name}.`);
      continue;
    }

    // Validate before asking anyone to approve it.
    let input: unknown = block.input;
    if (spec) {
      const parsed = spec.schema.safeParse(block.input);
      if (!parsed.success) {
        fail(
          `Invalid input for ${block.name}: ${parsed.error.issues
            .slice(0, 8)
            .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
            .join("; ")}. Fix the input and call again.`,
        );
        continue;
      }
      input = parsed.data;
    }

    const policy = effectivePolicy(block.name, isComputer);
    if (policy === "deny") {
      fail(`The workspace policy blocks ${isComputer ? "computer use" : block.name}. Tell the user it is disabled in Settings.`, "denied");
      if (isComputer) computerFailed = true;
      continue;
    }
    if (policy === "ask") {
      emit({ type: "tool_call", conversationId, toolUseId: block.id, name: block.name, input: block.input, status: "awaiting_approval" });
      const reason = spec?.describe ? spec.describe(input as never) : `${isComputer ? "Computer" : block.name}: ${summarizeInput(block.input)}`;
      const decision = await requestApproval({ conversationId, toolUseId: block.id, toolName: block.name, input: block.input, reason }, signal);
      if (!decision.approved) {
        fail(`The user denied this action${decision.note ? `: ${decision.note}` : "."} Do not retry it unless they ask.`, "denied");
        if (isComputer) computerFailed = true;
        continue;
      }
    }

    try {
      if (isComputer) {
        const result = await computer().toolResult(block as unknown as Anthropic.Beta.Messages.BetaToolUseBlock);
        results.push(result);
        if (result.is_error) computerFailed = true;
        const text = Array.isArray(result.content)
          ? result.content.flatMap((c) => (c.type === "text" ? [c.text] : c.type === "image" ? ["[screenshot]"] : [])).join(" ")
          : String(result.content ?? "");
        emit({ type: "tool_result", conversationId, toolUseId: block.id, name: block.name, status: result.is_error ? "error" : "ok", summary: text.slice(0, 200) || "OK" });
      } else {
        const out: ToolOutput = await spec!.handler(input as never, {
          conversationId,
          actor: { actor: "agent", conversationId },
          emit,
          computer,
          toolUseId: block.id,
        });
        results.push({ ...base, ...(out.isError ? { is_error: true } : {}), content: out.content });
        emit({ type: "tool_result", conversationId, toolUseId: block.id, name: block.name, status: out.isError ? "error" : "ok", summary: out.summary });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isComputer) computerFailed = true;
      fail(`Error: ${message}`);
    }
  }
  return results;
}

export type { BetaContentBlock };
