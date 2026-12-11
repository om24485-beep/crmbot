import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { openDb } from "../server/db";
import { seedIfEmpty } from "../server/db/seed";
import * as crm from "../server/crm/repo";
import { bus } from "../server/bus";
import { listApprovals, decide } from "../server/agent/approvals";
import {
  createConversation,
  getMessages,
  sendMessage,
  setProvider,
  stopRun,
  toApiHistory,
  waitForIdle,
} from "../server/agent/runner";
import { ScriptedProvider } from "../server/agent/providers/scripted";
import type { BetaMessage, BetaMessageParam, ModelProvider, TurnRequest } from "../server/agent/providers/types";
import type { StoredMessage } from "../shared/events";

beforeAll(() => {
  openDb(":memory:");
  seedIfEmpty();
});

afterEach(() => setProvider(null));

type Block = Record<string, unknown>;

function message(content: Block[], stop_reason: string = content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"): BetaMessage {
  return {
    id: `msg_${Math.random().toString(36).slice(2)}`,
    type: "message",
    role: "assistant",
    model: "test-model",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  } as unknown as BetaMessage;
}

/** A provider that plays back one turn per request, recording every request it saw. */
class FakeProvider implements ModelProvider {
  readonly name = "scripted" as const;
  readonly label = "Fake";
  requests: TurnRequest[] = [];
  constructor(private turns: ((req: TurnRequest) => BetaMessage | Promise<BetaMessage>)[]) {}
  async createTurn(req: TurnRequest): Promise<BetaMessage> {
    this.requests.push({ ...req, messages: structuredClone(req.messages) });
    const next = this.turns.shift();
    if (!next) return message([{ type: "text", text: "Done." }]);
    return next(req);
  }
}

function toolResults(messages: BetaMessageParam[]): Block[] {
  return messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as unknown as Block[]) : [])).filter((b) => b.type === "tool_result");
}

function resultText(block: Block): string {
  const c = block.content;
  return typeof c === "string" ? c : (c as Block[]).map((x) => String(x.text ?? "")).join(" ");
}

async function until<T>(fn: () => T | undefined, timeoutMs = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function lastRunFinished(conversationId: string): Promise<string> {
  return new Promise((resolve) => {
    const off = bus.subscribe((e) => {
      if (e.type === "run_finished" && e.conversationId === conversationId) {
        off();
        resolve(e.stopReason);
      }
    });
  });
}

describe("toApiHistory", () => {
  const m = (id: number, role: "user" | "assistant", content: Block[]): StoredMessage => ({ id, role, content, createdAt: "" });

  it("merges consecutive same-role messages", () => {
    const h = toApiHistory([
      m(1, "user", [{ type: "text", text: "a" }]),
      m(2, "user", [{ type: "text", text: "b" }]),
      m(3, "assistant", [{ type: "text", text: "c" }]),
    ]);
    expect(h).toHaveLength(2);
    expect(h[0].content).toHaveLength(2);
  });

  it("answers tool_use blocks left without results, echoing toolset_name for computer calls", () => {
    const h = toApiHistory([
      m(1, "user", [{ type: "text", text: "go" }]),
      m(2, "assistant", [
        { type: "tool_use", id: "t1", name: "list_deals", input: {} },
        { type: "tool_use", id: "t2", name: "left_click", input: { coordinate: [1, 1] }, toolset_name: "computer" },
      ]),
      m(3, "user", [{ type: "text", text: "what happened?" }]),
    ]);
    expect(h).toHaveLength(3);
    const results = (h[2].content as unknown as Block[]).filter((b) => b.type === "tool_result");
    expect(results.map((r) => r.tool_use_id)).toEqual(["t1", "t2"]);
    expect(results[0].toolset_name).toBeUndefined();
    expect(results[1].toolset_name).toBe("computer");
    // tool_results come before the text in the user turn
    expect((h[2].content as unknown as Block[])[0].type).toBe("tool_result");
  });

  it("inserts a user turn when the history ends on an unanswered tool_use", () => {
    const h = toApiHistory([
      m(1, "user", [{ type: "text", text: "go" }]),
      m(2, "assistant", [{ type: "tool_use", id: "t1", name: "list_deals", input: {} }]),
    ]);
    expect(h).toHaveLength(3);
    expect(h[2].role).toBe("user");
  });

  it("is deterministic", () => {
    const stored = [m(1, "user", [{ type: "text", text: "x" }]), m(2, "assistant", [{ type: "tool_use", id: "t", name: "a", input: {} }])];
    expect(JSON.stringify(toApiHistory(stored))).toBe(JSON.stringify(toApiHistory(stored)));
  });
});

describe("agent loop", () => {
  it("runs tools, validates inputs and feeds results back", async () => {
    const deal = crm.listDeals({ stage: "lead" })[0];
    const fake = new FakeProvider([
      () =>
        message([
          { type: "text", text: "Updating." },
          { type: "tool_use", id: "a1", name: "update_deal", input: { id: deal.id, stage: "qualified" } },
          { type: "tool_use", id: "a2", name: "update_deal", input: { id: "not-a-number" } },
          { type: "tool_use", id: "a3", name: "no_such_tool", input: {} },
        ]),
    ]);
    setProvider(fake);
    const conv = createConversation();
    sendMessage(conv.id, "Qualify the first lead");
    await waitForIdle(conv.id);

    expect(crm.getDeal(Number(deal.id)).stage).toBe("qualified");
    const results = toolResults(fake.requests[1].messages);
    expect(results).toHaveLength(3);
    expect(results[0].is_error).toBeUndefined();
    expect(results[1].is_error).toBe(true);
    expect(resultText(results[1])).toMatch(/Invalid input/);
    expect(resultText(results[2])).toMatch(/Unknown tool/);

    const audit = crm.listAudit({ conversationId: conv.id });
    expect(audit).toHaveLength(1);
    expect(audit[0].actor).toBe("agent");
  });

  it("asks for approval before sending email, and sends once approved", async () => {
    const contact = crm.listContacts({ limit: 1 })[0];
    const draft = crm.draftEmail({ contact_id: Number(contact.id), to: String(contact.email), subject: "Hi", body: "Hello" }, crm.USER);
    const fake = new FakeProvider([() => message([{ type: "tool_use", id: "s1", name: "send_email", input: { draft_id: draft.id } }])]);
    setProvider(fake);
    const conv = createConversation();
    sendMessage(conv.id, "Send it");

    const approval = await until(() => listApprovals("pending").find((a) => a.conversationId === conv.id));
    expect(approval.toolName).toBe("send_email");
    expect(crm.listOutbox("draft").some((d) => d.id === draft.id)).toBe(true);
    decide(approval.id, { approved: true });
    await waitForIdle(conv.id);

    expect(crm.listOutbox("sent").some((d) => d.id === draft.id)).toBe(true);
    const [result] = toolResults(fake.requests[1].messages);
    expect(result.is_error).toBeUndefined();
  });

  it("reports a denial to the model and does not act", async () => {
    const contact = crm.listContacts({ limit: 1 })[0];
    const draft = crm.draftEmail({ contact_id: Number(contact.id), to: String(contact.email), subject: "Hi", body: "Hello" }, crm.USER);
    const fake = new FakeProvider([() => message([{ type: "tool_use", id: "s1", name: "send_email", input: { draft_id: draft.id } }])]);
    setProvider(fake);
    const conv = createConversation();
    sendMessage(conv.id, "Send it");
    const approval = await until(() => listApprovals("pending").find((a) => a.conversationId === conv.id));
    decide(approval.id, { approved: false, note: "not yet" });
    await waitForIdle(conv.id);

    expect(crm.listOutbox("draft").some((d) => d.id === draft.id)).toBe(true);
    const [result] = toolResults(fake.requests[1].messages);
    expect(result.is_error).toBe(true);
    expect(resultText(result)).toMatch(/denied.*not yet/);
  });

  it("delivers a message sent mid-run alongside the next tool results", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fake = new FakeProvider([
      async () => {
        await gate;
        return message([{ type: "tool_use", id: "p1", name: "pipeline_summary", input: {} }]);
      },
    ]);
    setProvider(fake);
    const conv = createConversation();
    sendMessage(conv.id, "Summarise the pipeline");
    const queued = sendMessage(conv.id, "Also focus on negotiation deals");
    expect(queued.queued).toBe(true);
    release();
    await waitForIdle(conv.id);

    const last = fake.requests[1].messages.at(-1)!;
    const blocks = last.content as unknown as Block[];
    expect(blocks[0].type).toBe("tool_result");
    expect(String(blocks.at(-1)!.text)).toContain("Also focus on negotiation deals");
  });

  it("stops a run on request", async () => {
    const fake = new FakeProvider([
      (req) =>
        new Promise<BetaMessage>((_resolve, reject) => {
          req.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ]);
    setProvider(fake);
    const conv = createConversation();
    const finished = lastRunFinished(conv.id);
    sendMessage(conv.id, "Do something slow");
    await until(() => fake.requests.length > 0 || undefined);
    expect(stopRun(conv.id)).toBe(true);
    expect(await finished).toBe("stopped");
  });

  it("does not execute tool calls from a response cut off by max_tokens", async () => {
    const deal = crm.listDeals({ stage: "proposal" })[0];
    const fake = new FakeProvider([
      () => message([{ type: "tool_use", id: "m1", name: "update_deal", input: { id: deal.id, stage: "won" } }], "max_tokens"),
    ]);
    setProvider(fake);
    const conv = createConversation();
    sendMessage(conv.id, "Close it");
    await waitForIdle(conv.id);
    expect(crm.getDeal(Number(deal.id)).stage).toBe("proposal");
    const [result] = toolResults(fake.requests[1].messages);
    expect(resultText(result)).toMatch(/max_tokens/);
  });

  it("titles a new conversation from its first message", async () => {
    setProvider(new FakeProvider([]));
    const conv = createConversation();
    sendMessage(conv.id, "Find hot leads in fintech");
    await waitForIdle(conv.id);
    const { getConversation } = await import("../server/agent/runner");
    expect(getConversation(conv.id)!.title).toBe("Find hot leads in fintech");
  });
});

describe("demo mode (scripted planner)", () => {
  it("drafts follow-ups and tasks for stale deals and renders a UI", async () => {
    setProvider(new ScriptedProvider());
    const stale = crm.listDeals({ stale_days: 14 });
    const draftsBefore = crm.listOutbox("draft").length;
    const ui: unknown[] = [];
    const off = bus.subscribe((e) => {
      if (e.type === "ui") ui.push(e);
    });
    const conv = createConversation();
    sendMessage(conv.id, "Draft follow-ups for stale deals");
    await waitForIdle(conv.id);
    off();

    expect(stale.length).toBeGreaterThan(0);
    expect(crm.listOutbox("draft").length).toBeGreaterThan(draftsBefore);
    expect(ui.length).toBeGreaterThan(0);
    const msgs = getMessages(conv.id);
    const last = msgs.at(-1)!;
    expect(last.role).toBe("assistant");
    const errors = msgs.flatMap((mm) => mm.content as Block[]).filter((b) => b.type === "tool_result" && b.is_error);
    expect(errors).toEqual([]);
  });

  it("builds a pipeline dashboard", async () => {
    setProvider(new ScriptedProvider());
    const conv = createConversation();
    sendMessage(conv.id, "Show me the pipeline dashboard");
    await waitForIdle(conv.id);
    const uses = getMessages(conv.id)
      .flatMap((mm) => mm.content as Block[])
      .filter((b) => b.type === "tool_use")
      .map((b) => b.name);
    expect(uses).toContain("render_ui");
  });
});
