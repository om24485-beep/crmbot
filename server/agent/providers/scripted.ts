/**
 * Offline demo planner, used when no Anthropic credentials are configured.
 *
 * It is NOT a language model: it matches a handful of intents with regular
 * expressions and replays fixed tool plans through the exact same agent loop,
 * tools, approvals and generative UI as Claude does. That keeps the product
 * fully explorable (and testable) without an API key, and the UI labels it
 * clearly as "Demo mode".
 */
import type { UINode } from "../../../shared/ui";
import { publicBaseUrl } from "../../config";
import type { BetaContentBlock, BetaContentBlockParam, BetaMessage, BetaMessageParam, ModelProvider, TurnCallbacks, TurnRequest } from "./types";

type Call = { name: string; input: Record<string, unknown> };
type Step = { text?: string; calls?: Call[] };
type Results = Map<string, unknown>; // tool name -> parsed JSON result (latest); "error:<name>" -> error text

interface Intent {
  id: string;
  match: RegExp;
  /** Returns the step for this point in the plan, or null when done. */
  plan: (step: number, results: Results, userText: string) => Step | null;
}

const money = (n: unknown) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
const STAGE_TITLES: Record<string, string> = {
  lead: "Lead",
  qualified: "Qualified",
  proposal: "Proposal",
  negotiation: "Negotiation",
  won: "Won",
  lost: "Lost",
};

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);

function suggestions(): UINode {
  return {
    type: "buttons",
    buttons: [
      { label: "Pipeline dashboard", variant: "secondary", action: { type: "prompt", prompt: "Show me the pipeline dashboard" } },
      { label: "Follow up on stale deals", variant: "secondary", action: { type: "prompt", prompt: "Draft follow-ups for stale deals" } },
      { label: "My open tasks", variant: "secondary", action: { type: "prompt", prompt: "Show my open tasks" } },
      { label: "Top leads", variant: "secondary", action: { type: "prompt", prompt: "Show my top leads" } },
      { label: "Open the partner portal", variant: "secondary", action: { type: "prompt", prompt: "Open the partner portal in the browser" } },
    ],
  };
}

const INTENTS: Intent[] = [
  {
    id: "help",
    match: /^\s*(hi|hello|hey|help|what can you do|start)\b/i,
    plan: (step) =>
      step === 0
        ? {
            text: "Hi! I'm running in **demo mode** (no Anthropic API key configured), so I follow scripted plans for a few common requests. Add `ANTHROPIC_API_KEY` to unlock the full autonomous agent.",
            calls: [
              {
                name: "render_ui",
                input: {
                  title: "Try one of these",
                  layout: {
                    type: "card",
                    title: "What I can do in demo mode",
                    children: [
                      { type: "text", text: "Each button runs a real multi-step plan against your CRM data and renders the result here." },
                      suggestions(),
                    ],
                  },
                },
              },
            ],
          }
        : null,
  },
  {
    id: "pipeline",
    match: /pipeline|forecast|dashboard|overview|how are we doing|revenue/i,
    plan: (step, results) => {
      if (step === 0) {
        return {
          text: "Pulling the pipeline numbers and open deals.",
          calls: [
            { name: "pipeline_summary", input: {} },
            { name: "list_deals", input: { limit: 100 } },
          ],
        };
      }
      if (step === 1) {
        const s = (results.get("pipeline_summary") ?? {}) as Row;
        const stages = rows(s.stages);
        const deals = rows(results.get("list_deals"));
        const layout: UINode = {
          type: "stack",
          children: [
            {
              type: "grid",
              columns: 4,
              children: [
                { type: "metric", label: "Open pipeline", value: Number(s.open_pipeline_value ?? 0), format: "currency", hint: `${s.open_deal_count} open deals` },
                { type: "metric", label: "Weighted forecast", value: Number(s.weighted_pipeline_value ?? 0), format: "currency" },
                { type: "metric", label: "Win rate", value: s.win_rate_percent == null ? "—" : `${s.win_rate_percent}%` },
                {
                  type: "metric",
                  label: "Needs attention",
                  value: Number(s.stale_deals_14d ?? 0),
                  hint: `stale deals · ${s.overdue_tasks} overdue tasks`,
                  trend: Number(s.stale_deals_14d) > 0 ? "down" : "flat",
                },
              ],
            },
            {
              type: "grid",
              columns: 2,
              children: [
                {
                  type: "funnel",
                  title: "Open pipeline by stage",
                  format: "currency",
                  stages: stages.filter((x) => !["won", "lost"].includes(String(x.stage))).map((x) => ({ label: STAGE_TITLES[String(x.stage)], value: Number(x.value) })),
                },
                {
                  type: "bar_chart",
                  title: "Deals per stage",
                  data: stages.map((x) => ({ label: STAGE_TITLES[String(x.stage)], value: Number(x.count) })),
                },
              ],
            },
            {
              type: "kanban",
              title: "Deals — drag to move stage",
              move_op: "update_deal_stage",
              card_action: { type: "open", entity: "deal", id: "{id}" },
              columns: ["lead", "qualified", "proposal", "negotiation", "won", "lost"].map((stage) => ({
                id: stage,
                title: STAGE_TITLES[stage],
                cards: deals
                  .filter((d) => d.stage === stage)
                  .map((d) => ({ id: Number(d.id), title: String(d.title), subtitle: String(d.company_name ?? ""), value: Number(d.value) })),
              })),
            },
          ],
        };
        return { calls: [{ name: "render_ui", input: { title: "Pipeline dashboard", layout } }] };
      }
      if (step === 2) {
        const s = (results.get("pipeline_summary") ?? {}) as Row;
        return {
          text: `Open pipeline is **${money(s.open_pipeline_value)}** (${money(s.weighted_pipeline_value)} weighted). ${s.stale_deals_14d} deals have gone quiet for 14+ days — say "draft follow-ups for stale deals" and I'll handle them.`,
        };
      }
      return null;
    },
  },
  {
    id: "stale",
    match: /stale|follow[\s-]?ups?|gone (quiet|cold)|quiet deals|re-?engage/i,
    plan: (step, results) => {
      if (step === 0) return { text: "Looking for open deals with no activity in the last 14 days.", calls: [{ name: "list_deals", input: { stale_days: 14, limit: 3 } }] };
      const deals = rows(results.get("list_deals")).filter((d) => d.contact_id);
      if (step === 1) {
        if (deals.length === 0) return { text: "Good news: no open deals have been quiet for 14+ days." };
        const due = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
        const calls: Call[] = [];
        for (const d of deals) {
          const first = String(d.contact_name ?? "").split(" ")[0] || "there";
          calls.push({
            name: "draft_email",
            input: {
              contact_id: d.contact_id,
              deal_id: d.id,
              subject: `Picking up on ${String(d.title).split("—").pop()?.trim()}`,
              body: `Hi ${first},\n\nIt's been a little while since we last spoke about ${String(d.title).split("—").pop()?.trim()}. Last time, our next step was: ${d.next_step ?? "to reconnect"}.\n\nWould 20 minutes this week work to pick that up and make sure we're still aligned on timing?\n\nBest,\nAlex`,
            },
          });
          calls.push({ name: "create_task", input: { subject: `Follow up: ${d.title}`, due_at: due, deal_id: d.id, contact_id: d.contact_id } });
        }
        return { text: `Found ${deals.length} quiet deals. Drafting a follow-up and a reminder task for each.`, calls };
      }
      if (step === 2) {
        const drafts = rows(results.get("draft_email:all"));
        const layout: UINode = {
          type: "stack",
          children: [
            { type: "callout", tone: "info", title: "Nothing has been sent", text: "Review each draft, edit if needed, and press **Send** — sending asks for your approval." },
            ...drafts.map(
              (r): UINode => ({ type: "email_draft", draft_id: Number(r.draft_id), to: String(r.to), subject: String(r.subject), body: String(r.body ?? "") }),
            ),
          ],
        };
        return { calls: [{ name: "render_ui", input: { title: "Follow-up drafts", layout } }] };
      }
      if (step === 3) return { text: "Drafts are ready for review above, and each deal has a follow-up task due in two days." };
      return null;
    },
  },
  {
    id: "tasks",
    match: /\btasks?\b|to-?dos?|overdue|due today/i,
    plan: (step, results) => {
      if (step === 0) return { calls: [{ name: "list_tasks", input: { status: "open" } }] };
      if (step === 1) {
        const tasks = rows(results.get("list_tasks"));
        const nowIso = new Date().toISOString();
        return {
          calls: [
            {
              name: "render_ui",
              input: {
                title: "Open tasks",
                layout: {
                  type: "list",
                  empty: "No open tasks 🎉",
                  items: tasks.map((t) => ({
                    title: String(t.subject),
                    subtitle: [t.contact_name, t.deal_title].filter(Boolean).join(" · "),
                    meta: t.due_at ? `due ${String(t.due_at).slice(0, 10)}` : "no due date",
                    tone: t.due_at && String(t.due_at) < nowIso ? "danger" : "neutral",
                    action: { type: "crm", op: "complete_task", args: { id: Number(t.id) } },
                  })),
                },
              },
            },
          ],
        };
      }
      if (step === 2) {
        const n = rows(results.get("list_tasks")).filter((t) => t.due_at && String(t.due_at) < new Date().toISOString()).length;
        return { text: `${n} of these are overdue (in red). Click a task to mark it done.` };
      }
      return null;
    },
  },
  {
    id: "contacts",
    match: /contacts?|leads?|people|prospects?|customers?/i,
    plan: (step, results, text) => {
      const status = /\bleads?\b/i.test(text) ? "lead" : /customers?/i.test(text) ? "customer" : /prospects?/i.test(text) ? "prospect" : undefined;
      if (step === 0) return { calls: [{ name: "list_contacts", input: { ...(status ? { status } : {}), sort: "score", limit: 25 } }] };
      if (step === 1) {
        const list = rows(results.get("list_contacts"));
        return {
          calls: [
            {
              name: "render_ui",
              input: {
                title: status ? `Top ${status}s by score` : "Contacts by score",
                layout: {
                  type: "table",
                  row_action: { type: "open", entity: "contact", id: "{id}" },
                  columns: [
                    { key: "name", label: "Name" },
                    { key: "company", label: "Company" },
                    { key: "title", label: "Title" },
                    { key: "status", label: "Status", format: "badge" },
                    { key: "score", label: "Score", format: "number" },
                    { key: "last_contacted_at", label: "Last contacted", format: "date" },
                  ],
                  rows: list.map((c) => ({
                    id: Number(c.id),
                    name: `${c.first_name} ${c.last_name}`,
                    company: (c.company_name as string) ?? null,
                    title: (c.title as string) ?? null,
                    status: String(c.status),
                    score: Number(c.score),
                    last_contacted_at: (c.last_contacted_at as string) ?? null,
                  })),
                },
              },
            },
          ],
        };
      }
      if (step === 2) return { text: "Click any row to open the contact." };
      return null;
    },
  },
  {
    id: "browser",
    match: /portal|browser|website|web page|import/i,
    plan: (step, results) => {
      if (step === 0) return { text: "Opening the partner portal in my browser.", calls: [{ name: "browser_navigate", input: { url: `${publicBaseUrl()}/portal/` } }] };
      const failure = results.get("error:browser_navigate") ?? results.get("error:browser_read_page");
      if (failure) return step <= 2 ? { text: `I couldn't operate the browser: ${String(failure).replace(/^Error:\s*/, "")}` } : null;
      if (step === 1) return { calls: [{ name: "browser_read_page", input: {} }] };
      if (step === 2) {
        const page = (results.get("browser_read_page") ?? {}) as Row;
        return {
          text: `The portal is open on my screen (see the **Computer** panel): “${page.title ?? "partner portal"}”. In demo mode I stop here — with an Anthropic API key, I log in, read the leads table and import new leads into the CRM by clicking and typing through the site myself.`,
        };
      }
      return null;
    },
  },
];

/** Most specific first: "import portal leads" is a browser task, not a contact list. */
const INTENT_ORDER = ["help", "browser", "stale", "pipeline", "tasks", "contacts"];

const FALLBACK: Intent = {
  id: "search",
  match: /.*/,
  plan: (step, results, text) => {
    const query = text.replace(/^(find|search( for)?|look up|show( me)?|who is)\s+/i, "").replace(/[?.!]+$/, "").trim();
    if (step === 0) return { calls: [{ name: "search_crm", input: { query: query.slice(0, 80) || text.slice(0, 80) } }] };
    if (step === 1) {
      const r = (results.get("search_crm") ?? {}) as Row;
      const contacts = rows(r.contacts);
      const companies = rows(r.companies);
      const deals = rows(r.deals);
      if (contacts.length + companies.length + deals.length === 0) {
        return {
          calls: [
            {
              name: "render_ui",
              input: {
                layout: {
                  type: "card",
                  title: `Nothing matched “${query}”`,
                  children: [
                    { type: "text", text: "In demo mode I understand a few requests. Try one of these, or add an Anthropic API key for the full agent." },
                    suggestions(),
                  ],
                },
              },
            },
          ],
        };
      }
      const children: UINode[] = [];
      if (contacts.length)
        children.push({
          type: "list",
          title: "Contacts",
          items: contacts.map((c) => ({ title: `${c.first_name} ${c.last_name}`, subtitle: [c.title, c.company_name].filter(Boolean).join(" · "), meta: String(c.status), action: { type: "open", entity: "contact", id: Number(c.id) } })),
        });
      if (companies.length)
        children.push({
          type: "list",
          title: "Companies",
          items: companies.map((c) => ({ title: String(c.name), subtitle: String(c.industry ?? ""), meta: `${c.contact_count} contacts`, action: { type: "open", entity: "company", id: Number(c.id) } })),
        });
      if (deals.length)
        children.push({
          type: "list",
          title: "Deals",
          items: deals.map((d) => ({ title: String(d.title), subtitle: String(d.company_name ?? ""), meta: `${d.stage} · ${money(d.value)}`, action: { type: "open", entity: "deal", id: Number(d.id) } })),
        });
      return { calls: [{ name: "render_ui", input: { title: `Results for “${query}”`, layout: { type: "grid", columns: Math.min(children.length, 3), children } } }] };
    }
    return null;
  },
};

function blocks(m: BetaMessageParam | undefined): BetaContentBlockParam[] {
  if (!m || m.content === undefined || m.content === null) return [];
  return typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
}

function textOf(m: BetaMessageParam | undefined): string {
  return blocks(m)
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("\n");
}

function hasToolResults(m: BetaMessageParam): boolean {
  return blocks(m).some((b) => b.type === "tool_result");
}

/** Reconstruct the current request, plan step and tool results from history. */
export function planState(messages: BetaMessageParam[]): { userText: string; step: number; results: Results } {
  let start = messages.length - 1;
  while (start > 0 && !(messages[start].role === "user" && !hasToolResults(messages[start]))) start--;
  const userText = textOf(messages[start]);
  const results: Results = new Map();
  const nameById = new Map<string, string>();
  let step = 0;
  for (const m of messages.slice(start + 1)) {
    if (m.role === "assistant") {
      step++;
      for (const b of blocks(m)) if (b.type === "tool_use") nameById.set(b.id, b.name);
    } else {
      for (const b of blocks(m)) {
        if (b.type !== "tool_result") continue;
        const name = nameById.get(b.tool_use_id);
        if (!name) continue;
        const raw = typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("");
        if (b.is_error) {
          results.set(`error:${name}`, raw);
          continue;
        }
        let parsed: unknown = raw;
        try {
          parsed = JSON.parse(raw);
        } catch {
          /* not JSON */
        }
        results.set(name, parsed);
        const allKey = `${name}:all`;
        const list = (results.get(allKey) as unknown[] | undefined) ?? [];
        list.push(parsed);
        results.set(allKey, list);
      }
    }
  }
  // Keep drafted bodies around for the UI step (the tool result only echoes id/subject).
  const drafts = results.get("draft_email:all") as Row[] | undefined;
  if (drafts) {
    const inputs: Row[] = [];
    for (const m of messages.slice(start + 1)) {
      if (m.role === "assistant") {
        for (const b of blocks(m)) if (b.type === "tool_use" && b.name === "draft_email") inputs.push(b.input as Row);
      }
    }
    results.set(
      "draft_email:all",
      drafts.filter((d) => d && typeof d === "object" && "draft_id" in d).map((d, i) => ({ ...d, body: inputs[i]?.body })),
    );
  }
  return { userText, step, results };
}

let counter = 0;
const uid = (p: string) => `${p}_demo${Date.now().toString(36)}${(counter++).toString(36)}`;

export class ScriptedProvider implements ModelProvider {
  readonly name = "scripted" as const;
  readonly label = "Demo mode (scripted planner — add ANTHROPIC_API_KEY for Claude)";

  async createTurn(req: TurnRequest, cb: TurnCallbacks): Promise<BetaMessage> {
    const { userText, step, results } = planState(req.messages);
    const intent = INTENT_ORDER.map((id) => INTENTS.find((i) => i.id === id)!).find((i) => i.match.test(userText)) ?? FALLBACK;
    const planned = intent.plan(step, results, userText);
    const content: BetaContentBlock[] = [];
    if (planned?.text) {
      for (const chunk of planned.text.match(/.{1,24}(\s|$)|.+/g) ?? [planned.text]) {
        if (req.signal.aborted) throw new Error("aborted");
        cb.onText(chunk);
        await new Promise((r) => setTimeout(r, 12));
      }
      content.push({ type: "text", text: planned.text, citations: null } as BetaContentBlock);
    }
    for (const call of planned?.calls ?? []) {
      content.push({ type: "tool_use", id: uid("toolu"), name: call.name, input: call.input } as BetaContentBlock);
    }
    if (content.length === 0) content.push({ type: "text", text: "Done.", citations: null } as BetaContentBlock);
    const hasCalls = (planned?.calls?.length ?? 0) > 0;
    return {
      id: uid("msg"),
      type: "message",
      role: "assistant",
      model: "demo-scripted",
      content,
      stop_reason: hasCalls ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    } as unknown as BetaMessage;
  }
}
