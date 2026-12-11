/**
 * The agent's custom tools. Each tool has one zod schema that is both the
 * JSON Schema sent to Claude and the runtime validator for what comes back.
 */
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import { RenderUIInput, countNodes } from "../../shared/ui";
import * as crm from "../crm/repo";
import { all, now, run } from "../db";
import type { AgentEvent } from "../../shared/events";
import type { BrowserComputer } from "./computer";

export type Policy = "auto" | "ask" | "deny";

export interface ToolContext {
  conversationId: string;
  actor: crm.Actor;
  emit: (event: AgentEvent) => void;
  computer: () => BrowserComputer;
  toolUseId: string;
}

export interface ToolOutput {
  content: string | Anthropic.Beta.Messages.BetaToolResultBlockParam["content"];
  summary: string;
  isError?: boolean;
}

export interface ToolSpec<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  defaultPolicy: Policy;
  category: "read" | "write" | "outbound" | "destructive" | "ui" | "browser" | "memory";
  /** One line shown to the user when approval is needed. */
  describe?: (input: z.infer<S>) => string;
  handler: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolOutput> | ToolOutput;
}

function tool<S extends z.ZodType>(spec: ToolSpec<S>): ToolSpec<S> {
  return spec;
}

const MAX_RESULT_CHARS = 40_000;
export function json(value: unknown): string {
  const text = JSON.stringify(value, (_k, v) => (v === null ? undefined : v));
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}… [truncated ${text.length - MAX_RESULT_CHARS} chars; narrow the query]`;
}

const id = z.number().int().positive();
const optId = id.optional();
const isoDate = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "must be an ISO date (YYYY-MM-DD) or datetime")
  .describe("ISO date (YYYY-MM-DD) or datetime");

function normaliseDue(s: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T17:00:00.000Z` : new Date(s).toISOString();
}

const ContactFields = {
  first_name: z.string().min(1),
  last_name: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  title: z.string().optional(),
  company_id: optId,
  status: z.enum(crm.CONTACT_STATUSES).optional(),
  score: z.number().int().min(0).max(100).optional().describe("Lead score 0-100"),
  tags: z.array(z.string()).optional(),
  source: z.string().optional(),
  owner: z.string().optional(),
  notes: z.string().optional(),
};

const DealFields = {
  title: z.string().min(1),
  company_id: optId,
  contact_id: optId,
  value: z.number().min(0).optional(),
  currency: z.string().length(3).optional(),
  stage: z.enum(crm.STAGES).optional(),
  probability: z.number().int().min(0).max(100).optional().describe("Defaults from stage when omitted"),
  close_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("YYYY-MM-DD"),
  owner: z.string().optional(),
  next_step: z.string().optional(),
};

const CompanyFields = {
  name: z.string().min(1),
  domain: z.string().optional(),
  industry: z.string().optional(),
  size: z.string().optional(),
  city: z.string().optional(),
  notes: z.string().optional(),
};

function resolveCompany(input: { company_id?: number; company_name?: string }, ctx: ToolContext): number | undefined {
  if (input.company_id) return input.company_id;
  if (!input.company_name) return undefined;
  const match = all<{ id: number }>(`SELECT id FROM companies WHERE lower(name) = lower(?)`, input.company_name)[0];
  if (match) return match.id;
  return Number(crm.insertRecord("company", { name: input.company_name }, ctx.actor).id);
}

export const TOOLS: ToolSpec[] = [
  tool({
    name: "search_crm",
    category: "read",
    defaultPolicy: "auto",
    description:
      "Fuzzy search across contacts, companies and deals by name, email, title or company. Use first when the user names someone or something.",
    schema: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() }),
    handler: ({ query, limit }) => {
      const r = crm.search(query, limit ?? 8);
      const n = (r.contacts as unknown[]).length + (r.companies as unknown[]).length + (r.deals as unknown[]).length;
      return { content: json(r), summary: `${n} matches for “${query}”` };
    },
  }),
  tool({
    name: "list_contacts",
    category: "read",
    defaultPolicy: "auto",
    description: "List contacts with optional filters. Returns company_name, score, tags, last_contacted_at.",
    schema: z.object({
      query: z.string().optional(),
      status: z.enum(crm.CONTACT_STATUSES).optional(),
      company_id: optId,
      tag: z.string().optional(),
      min_score: z.number().int().min(0).max(100).optional(),
      not_contacted_days: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Only contacts not contacted in this many days (or never)"),
      sort: z.enum(["score", "recent", "name", "last_contacted"]).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    handler: (input) => {
      const rows = crm.listContacts(input);
      return { content: json(rows), summary: `${rows.length} contacts` };
    },
  }),
  tool({
    name: "get_contact",
    category: "read",
    defaultPolicy: "auto",
    description: "Full contact record with company, deals, recent activities, open tasks and emails.",
    schema: z.object({ id }),
    handler: ({ id }) => {
      const c = crm.getContact(id);
      return { content: json(c), summary: `${c.first_name} ${c.last_name}` };
    },
  }),
  tool({
    name: "create_contact",
    category: "write",
    defaultPolicy: "auto",
    description:
      "Create a contact. Pass company_id, or company_name to link (the company is created if it does not exist). Fails if the email already exists.",
    schema: z.object({ ...ContactFields, company_name: z.string().optional() }),
    handler: (input, ctx) => {
      if (input.email) {
        const dup = crm.findContactByEmail(input.email);
        if (dup) {
          return {
            content: `A contact with email ${input.email} already exists (id ${dup.id}). Use update_contact instead.`,
            summary: "Duplicate email",
            isError: true,
          };
        }
      }
      const { company_name, ...fields } = input;
      const company_id = resolveCompany({ company_id: fields.company_id, company_name }, ctx);
      const row = crm.insertRecord("contact", { ...fields, company_id }, ctx.actor);
      return { content: json(row), summary: `Created ${row.first_name} ${row.last_name ?? ""}`.trim() };
    },
  }),
  tool({
    name: "update_contact",
    category: "write",
    defaultPolicy: "auto",
    description: "Update fields on a contact. Only pass fields that change.",
    schema: z.object({ id, ...ContactFields, first_name: z.string().min(1).optional() }),
    handler: ({ id, ...patch }, ctx) => {
      const row = crm.updateRecord("contact", id, patch, ctx.actor);
      return { content: json(row), summary: `Updated ${row.first_name} ${row.last_name}` };
    },
  }),
  tool({
    name: "list_companies",
    category: "read",
    defaultPolicy: "auto",
    description: "List companies with contact counts and open/won deal value.",
    schema: z.object({
      query: z.string().optional(),
      industry: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    handler: (input) => {
      const rows = crm.listCompanies(input);
      return { content: json(rows), summary: `${rows.length} companies` };
    },
  }),
  tool({
    name: "get_company",
    category: "read",
    defaultPolicy: "auto",
    description: "Full company record with contacts, deals and recent activities.",
    schema: z.object({ id }),
    handler: ({ id }) => {
      const c = crm.getCompany(id);
      return { content: json(c), summary: String(c.name) };
    },
  }),
  tool({
    name: "create_company",
    category: "write",
    defaultPolicy: "auto",
    description: "Create a company (account).",
    schema: z.object(CompanyFields),
    handler: (input, ctx) => {
      const row = crm.insertRecord("company", input, ctx.actor);
      return { content: json(row), summary: `Created ${row.name}` };
    },
  }),
  tool({
    name: "update_company",
    category: "write",
    defaultPolicy: "auto",
    description: "Update fields on a company.",
    schema: z.object({ id, ...CompanyFields, name: z.string().min(1).optional() }),
    handler: ({ id, ...patch }, ctx) => {
      const row = crm.updateRecord("company", id, patch, ctx.actor);
      return { content: json(row), summary: `Updated ${row.name}` };
    },
  }),
  tool({
    name: "list_deals",
    category: "read",
    defaultPolicy: "auto",
    description:
      "List deals (sorted by value) with company, contact and last_activity_at. stale_days finds open deals with no activity for N days.",
    schema: z.object({
      stage: z.enum(crm.STAGES).optional(),
      open_only: z.boolean().optional(),
      owner: z.string().optional(),
      company_id: optId,
      contact_id: optId,
      stale_days: z.number().int().min(1).optional(),
      min_value: z.number().min(0).optional(),
      closing_within_days: z.number().int().min(0).optional(),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    handler: (input) => {
      const rows = crm.listDeals(input);
      return { content: json(rows), summary: `${rows.length} deals` };
    },
  }),
  tool({
    name: "get_deal",
    category: "read",
    defaultPolicy: "auto",
    description: "Full deal record with recent activities.",
    schema: z.object({ id }),
    handler: ({ id }) => {
      const d = crm.getDeal(id);
      return { content: json(d), summary: String(d.title) };
    },
  }),
  tool({
    name: "create_deal",
    category: "write",
    defaultPolicy: "auto",
    description: "Create a deal (opportunity). Probability defaults from the stage.",
    schema: z.object(DealFields),
    handler: (input, ctx) => {
      const row = crm.createDeal(input, ctx.actor);
      return { content: json(row), summary: `Created deal ${row.title}` };
    },
  }),
  tool({
    name: "update_deal",
    category: "write",
    defaultPolicy: "auto",
    description: "Update a deal, e.g. move stage, change value, close date or next step.",
    schema: z.object({ id, ...DealFields, title: z.string().min(1).optional() }),
    handler: ({ id, ...patch }, ctx) => {
      const row = crm.updateDeal(id, patch, ctx.actor);
      return { content: json(row), summary: `Updated ${row.title}${patch.stage ? ` → ${patch.stage}` : ""}` };
    },
  }),
  tool({
    name: "log_activity",
    category: "write",
    defaultPolicy: "auto",
    description: "Log a note, call, meeting or (already sent, external) email on the timeline.",
    schema: z.object({
      type: z.enum(["note", "call", "meeting", "email"]),
      subject: z.string().min(1),
      body: z.string().optional(),
      contact_id: optId,
      company_id: optId,
      deal_id: optId,
    }),
    handler: (input, ctx) => {
      const row = crm.logActivity(input, ctx.actor);
      return { content: json(row), summary: `Logged ${input.type}: ${input.subject}` };
    },
  }),
  tool({
    name: "create_task",
    category: "write",
    defaultPolicy: "auto",
    description: "Create a to-do with a due date, linked to a contact and/or deal.",
    schema: z.object({
      subject: z.string().min(1),
      due_at: isoDate,
      body: z.string().optional(),
      contact_id: optId,
      company_id: optId,
      deal_id: optId,
    }),
    handler: (input, ctx) => {
      const row = crm.logActivity({ ...input, type: "task", due_at: normaliseDue(input.due_at) }, ctx.actor);
      return { content: json(row), summary: `Task: ${input.subject} (due ${input.due_at.slice(0, 10)})` };
    },
  }),
  tool({
    name: "complete_task",
    category: "write",
    defaultPolicy: "auto",
    description: "Mark a task done.",
    schema: z.object({ id }),
    handler: ({ id }, ctx) => {
      const row = crm.completeTask(id, ctx.actor);
      return { content: json(row), summary: `Completed ${row.subject}` };
    },
  }),
  tool({
    name: "list_tasks",
    category: "read",
    defaultPolicy: "auto",
    description: "List tasks. status: open (default), overdue, done or all.",
    schema: z.object({
      status: z.enum(["open", "overdue", "done", "all"]).optional(),
      due_within_days: z.number().int().min(0).optional(),
      contact_id: optId,
      limit: z.number().int().min(1).max(500).optional(),
    }),
    handler: (input) => {
      const rows = crm.listTasks(input);
      return { content: json(rows), summary: `${rows.length} tasks` };
    },
  }),
  tool({
    name: "pipeline_summary",
    category: "read",
    defaultPolicy: "auto",
    description:
      "Pipeline analytics: per-stage count/value/weighted value, open and weighted pipeline, win rate, won this month, stale deals, overdue tasks.",
    schema: z.object({}),
    handler: () => ({ content: json(crm.pipelineSummary()), summary: "Pipeline summary" }),
  }),
  tool({
    name: "query_crm_sql",
    category: "read",
    defaultPolicy: "auto",
    description: `Run one read-only SQLite SELECT for analysis the other tools cannot answer (aggregations, cohorts, trends). Max 200 rows.\n${crm.SCHEMA_DESCRIPTION}`,
    schema: z.object({ sql: z.string().min(1) }),
    handler: ({ sql }) => {
      const r = crm.runReadOnlySql(sql);
      return { content: json(r), summary: `${r.rows.length} rows${r.truncated ? " (truncated)" : ""}` };
    },
  }),
  tool({
    name: "draft_email",
    category: "write",
    defaultPolicy: "auto",
    description:
      "Save an email draft to the outbox (nothing is sent). 'to' defaults to the contact's email. Returns draft_id for send_email and for the email_draft UI component.",
    schema: z.object({
      contact_id: optId,
      deal_id: optId,
      to: z.string().email().optional(),
      subject: z.string().min(1),
      body: z.string().min(1).describe("Plain text body, with greeting and sign-off."),
    }),
    handler: (input, ctx) => {
      let to = input.to;
      if (!to && input.contact_id) {
        to = (crm.getContact(input.contact_id).email as string | undefined) ?? undefined;
      }
      if (!to) return { content: "No recipient: pass 'to' or a contact_id with an email.", summary: "No recipient", isError: true };
      const row = crm.draftEmail({ ...input, to }, ctx.actor);
      return { content: json({ draft_id: row.id, to, subject: row.subject }), summary: `Draft to ${to}` };
    },
  }),
  tool({
    name: "send_email",
    category: "outbound",
    defaultPolicy: "ask",
    description:
      "Send an outbox draft. Requires the user's approval, which you request just by calling this; the user may edit the draft first. Logs the email on the timeline.",
    schema: z.object({ draft_id: id }),
    describe: ({ draft_id }) => {
      const d = crm.listOutbox().find((r) => r.id === draft_id);
      return d ? `Send “${d.subject}” to ${d.to_email}` : `Send draft #${draft_id}`;
    },
    handler: ({ draft_id }, ctx) => {
      const row = crm.sendEmail(draft_id, ctx.actor);
      return { content: json({ sent: true, id: row.id, to: row.to_email }), summary: `Sent to ${row.to_email}` };
    },
  }),
  tool({
    name: "delete_record",
    category: "destructive",
    defaultPolicy: "ask",
    description: "Delete a contact, company, deal or activity. Requires approval. Prefer updating status over deleting.",
    schema: z.object({ entity: z.enum(["contact", "company", "deal", "activity"]), id, reason: z.string().min(1) }),
    describe: ({ entity, id, reason }) => `Delete ${entity} #${id} — ${reason}`,
    handler: ({ entity, id }, ctx) => {
      const row = crm.deleteRecord(entity, id, ctx.actor);
      return { content: json({ deleted: true, entity, id }), summary: `Deleted ${entity} #${row.id}` };
    },
  }),
  tool({
    name: "save_memory",
    category: "memory",
    defaultPolicy: "auto",
    description:
      "Remember a durable fact or preference about the user or their business (e.g. 'Our fiscal year starts in April', 'Sign emails as Alex'). Applies to future conversations.",
    schema: z.object({ text: z.string().min(3).max(500) }),
    handler: ({ text }) => {
      run(`INSERT INTO memories (text, created_at) VALUES (?, ?)`, text, now());
      return { content: "Saved.", summary: `Remembered: ${text}` };
    },
  }),
  tool({
    name: "render_ui",
    category: "ui",
    defaultPolicy: "auto",
    description:
      "Show the user an interactive UI surface (dashboard, table, kanban, chart, form, email draft, contact card...) built from the component library. Prefer this over long markdown whenever the answer has structure, numbers, records or next actions. Buttons and forms can send prompts back to you or perform CRM operations. Use real ids from tool results.",
    schema: RenderUIInput,
    handler: (input, ctx) => {
      const nodes = countNodes(input.layout);
      if (nodes > 400) {
        return { content: `UI too large (${nodes} components). Summarise or paginate.`, summary: "UI too large", isError: true };
      }
      ctx.emit({ type: "ui", conversationId: ctx.conversationId, toolUseId: ctx.toolUseId, title: input.title, layout: input.layout });
      return {
        content: `Rendered to the user (${nodes} components). They can see and interact with it; do not repeat its contents in text.`,
        summary: input.title ? `Rendered “${input.title}”` : "Rendered UI",
      };
    },
  }),
  tool({
    name: "browser_navigate",
    category: "browser",
    defaultPolicy: "auto",
    description:
      "Open a URL in your browser (the screen you control with the computer tools; it has no address bar). Returns the page title and a screenshot.",
    schema: z.object({ url: z.string().url() }),
    handler: async ({ url }, ctx) => {
      const r = await ctx.computer().navigate(url);
      return {
        content: [
          { type: "text", text: `Loaded ${r.url} — “${r.title}”` },
          { type: "image", source: { type: "base64", media_type: r.shot.mediaType, data: r.shot.data } },
        ],
        summary: `Opened ${r.title || r.url}`,
      };
    },
  }),
  tool({
    name: "browser_read_page",
    category: "browser",
    defaultPolicy: "auto",
    description:
      "Return the visible text of the current browser page (and its links), which is faster and more exact than reading a screenshot for tables and long text.",
    schema: z.object({}),
    handler: async (_input, ctx) => {
      const r = await ctx.computer().readPage();
      return { content: json(r), summary: `Read ${r.title || r.url}` };
    },
  }),
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** JSON Schema for a tool, minus the $schema marker. */
export function toInputSchema(schema: z.ZodType): Anthropic.Beta.Messages.BetaTool.InputSchema {
  const js = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  return js as Anthropic.Beta.Messages.BetaTool.InputSchema;
}

let cachedDefs: Anthropic.Beta.Messages.BetaTool[] | null = null;
/** Tool definitions in a fixed order so the request prefix stays cacheable. */
export function toolDefinitions(): Anthropic.Beta.Messages.BetaTool[] {
  cachedDefs ??= TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: toInputSchema(t.schema),
    eager_input_streaming: true,
  }));
  return cachedDefs;
}
