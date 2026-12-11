/** Pipeline, contacts, companies and tasks: classic CRM views, built from the same component library the agent uses. */
import { useEffect, useMemo, useState } from "react";
import type { UINode } from "../../../shared/ui";
import { UINodeView } from "../components/genui/Renderer";
import { api, type Row } from "../lib/api";
import { useApp } from "../lib/app-context";
import { useDataVersion } from "../lib/events";
import { cx, formatValue } from "../lib/format";

const STAGES = ["lead", "qualified", "proposal", "negotiation", "won", "lost"];
const title = (s: string) => s[0].toUpperCase() + s.slice(1);

function PageHead({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <div className="muted">{subtitle}</div>}
      </div>
      <div className="row gap-sm">{children}</div>
    </header>
  );
}

function AskButton({ prompt, label = "✦ Ask Duet" }: { prompt: string; label?: string }) {
  const { ask } = useApp();
  return (
    <button className="btn btn-secondary" onClick={() => void ask(prompt)}>
      {label}
    </button>
  );
}

export function Pipeline() {
  const v = useDataVersion(["deal", "activity"]);
  const [deals, setDeals] = useState<Row[]>([]);
  const [summary, setSummary] = useState<Row | null>(null);
  useEffect(() => {
    api.get<Row[]>("/api/deals").then(setDeals).catch(() => {});
    api.get<Row>("/api/pipeline").then(setSummary).catch(() => {});
  }, [v]);
  const staleIds = useMemo(
    () => new Set(deals.filter((d) => !["won", "lost"].includes(String(d.stage)) && Date.now() - Date.parse(String(d.last_activity_at)) > 14 * 86_400_000).map((d) => d.id)),
    [deals],
  );
  const layout: UINode = {
    type: "stack",
    children: [
      ...(summary
        ? [
            {
              type: "grid" as const,
              columns: 4,
              children: [
                { type: "metric" as const, label: "Open pipeline", value: Number(summary.open_pipeline_value), format: "currency" as const, hint: `${summary.open_deal_count} ${Number(summary.open_deal_count) === 1 ? "deal" : "deals"}` },
                { type: "metric" as const, label: "Weighted", value: Number(summary.weighted_pipeline_value), format: "currency" as const },
                { type: "metric" as const, label: "Avg open deal", value: Number(summary.average_open_deal_size), format: "currency" as const },
                { type: "metric" as const, label: "Stale (14d+)", value: Number(summary.stale_deals_14d), trend: Number(summary.stale_deals_14d) ? ("down" as const) : ("flat" as const), hint: "no recent activity" },
              ],
            },
          ]
        : []),
      {
        type: "kanban",
        move_op: "update_deal_stage",
        card_action: { type: "open", entity: "deal", id: "{id}" },
        columns: STAGES.map((s) => ({
          id: s,
          title: title(s),
          cards: deals
            .filter((d) => d.stage === s)
            .map((d) => ({
              id: Number(d.id),
              title: String(d.title),
              subtitle: [d.company_name, d.close_date ? `close ${formatValue(d.close_date, "date")}` : null].filter(Boolean).join(" · "),
              value: Number(d.value),
              ...(staleIds.has(d.id) ? { badge: "stale", tone: "warning" as const } : {}),
            })),
        })),
      },
    ],
  };
  return (
    <div className="page">
      <PageHead title="Pipeline" subtitle="Drag deals between stages. Every move is logged and undoable.">
        <AskButton prompt="Review my pipeline: which deals are at risk and what should I do about each? Show it as a prioritised plan." label="✦ Review risks" />
      </PageHead>
      <UINodeView node={layout} />
    </div>
  );
}

export function Contacts() {
  const v = useDataVersion(["contact", "company"]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (status) params.set("status", status);
      params.set("sort", "score");
      api.get<Row[]>(`/api/contacts?${params}`).then(setRows).catch(() => {});
    }, 150);
    return () => clearTimeout(t);
  }, [q, status, v]);
  const table: UINode = {
    type: "table",
    row_action: { type: "open", entity: "contact", id: "{id}" },
    empty: "No contacts match.",
    columns: [
      { key: "name", label: "Name" },
      { key: "company", label: "Company" },
      { key: "title", label: "Title" },
      { key: "status", label: "Status", format: "badge" },
      { key: "score", label: "Score", format: "number" },
      { key: "email", label: "Email", format: "email" },
      { key: "last_contacted_at", label: "Last contacted", format: "date" },
    ],
    rows: rows.map((c) => ({
      id: Number(c.id),
      name: `${c.first_name} ${c.last_name}`.trim(),
      company: (c.company_name as string) ?? null,
      title: (c.title as string) ?? null,
      status: String(c.status),
      score: Number(c.score),
      email: (c.email as string) ?? null,
      last_contacted_at: (c.last_contacted_at as string) ?? null,
    })),
  };
  return (
    <div className="page">
      <PageHead title="Contacts" subtitle={`${rows.length} people`}>
        <AskButton prompt="Score and segment my contacts: who are my best-fit leads right now and why? Suggest next steps for the top 5." />
        <button className="btn btn-primary" onClick={() => setCreating((c) => !c)}>+ New contact</button>
      </PageHead>
      {creating && (
        <div className="card">
          <UINodeView
            node={{
              type: "form",
              title: "New contact",
              fields: [
                { name: "first_name", label: "First name", kind: "text", required: true },
                { name: "last_name", label: "Last name", kind: "text" },
                { name: "email", label: "Email", kind: "email" },
                { name: "title", label: "Title", kind: "text" },
                { name: "company_name", label: "Company", kind: "text", placeholder: "Existing or new company" },
                { name: "status", label: "Status", kind: "select", options: ["lead", "prospect", "customer", "churned"], default: "lead" },
              ],
              submit: { label: "Create contact", action: { type: "crm", op: "create_contact", args: {} } },
            }}
          />
        </div>
      )}
      <div className="filters">
        <input className="search" placeholder="Search name, email, title, company…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg">
          {["", "lead", "prospect", "customer", "churned"].map((s) => (
            <button key={s} className={cx(status === s && "active")} onClick={() => setStatus(s)}>{s ? title(s) : "All"}</button>
          ))}
        </div>
      </div>
      <UINodeView node={table} />
    </div>
  );
}

export function Companies() {
  const v = useDataVersion(["company", "deal", "contact"]);
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState("");
  useEffect(() => {
    api.get<Row[]>(`/api/companies${q ? `?q=${encodeURIComponent(q)}` : ""}`).then(setRows).catch(() => {});
  }, [q, v]);
  return (
    <div className="page">
      <PageHead title="Companies" subtitle={`${rows.length} accounts`}>
        <AskButton prompt="Which accounts have the most expansion potential? Rank them with evidence from deals and activity." />
      </PageHead>
      <div className="filters">
        <input className="search" placeholder="Search companies…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <UINodeView
        node={{
          type: "table",
          row_action: { type: "open", entity: "company", id: "{id}" },
          columns: [
            { key: "name", label: "Company" },
            { key: "industry", label: "Industry" },
            { key: "city", label: "City" },
            { key: "contact_count", label: "Contacts", format: "number" },
            { key: "open_deals", label: "Open deals", format: "number" },
            { key: "open_value", label: "Open value", format: "currency" },
            { key: "won_value", label: "Won", format: "currency" },
          ],
          rows: rows.map((c) => ({
            id: Number(c.id),
            name: String(c.name),
            industry: (c.industry as string) ?? null,
            city: (c.city as string) ?? null,
            contact_count: Number(c.contact_count),
            open_deals: Number(c.open_deals),
            open_value: Number(c.open_value),
            won_value: Number(c.won_value),
          })),
        }}
      />
    </div>
  );
}

export function Tasks() {
  const v = useDataVersion(["activity"]);
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    api.get<Row[]>("/api/tasks?status=open").then(setRows).catch(() => {});
  }, [v]);
  const now = new Date().toISOString();
  const weekAhead = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const groups: [string, Row[], "danger" | "warning" | "neutral"][] = [
    ["Overdue", rows.filter((t) => t.due_at && String(t.due_at) < now), "danger"],
    ["This week", rows.filter((t) => t.due_at && String(t.due_at) >= now && String(t.due_at) <= weekAhead), "warning"],
    ["Later", rows.filter((t) => !t.due_at || String(t.due_at) > weekAhead), "neutral"],
  ];
  return (
    <div className="page">
      <PageHead title="Tasks" subtitle="Click a task to mark it done.">
        <AskButton prompt="Look at my overdue and upcoming tasks. Plan my day: what should I do first, what can you do for me now (drafts, updates), and what can be rescheduled?" label="✦ Plan my day" />
      </PageHead>
      <div className="gu-stack gap-lg">
        {groups.map(([label, list, tone]) => (
          <UINodeView
            key={label}
            node={{
              type: "list",
              title: `${label} · ${list.length}`,
              empty: "Nothing here",
              items: list.map((t) => ({
                title: String(t.subject),
                subtitle: [t.contact_name, t.deal_title].filter(Boolean).join(" · ") || undefined,
                meta: t.due_at ? formatValue(t.due_at, "date") : "no date",
                tone,
                action: { type: "crm", op: "complete_task", args: { id: Number(t.id) } },
              })),
            }}
          />
        ))}
      </div>
    </div>
  );
}

export { PageHead, AskButton };
