import { useEffect, useState } from "react";
import type { UINode } from "../../../shared/ui";
import { api, type Row } from "../lib/api";
import { useApp, type Entity } from "../lib/app-context";
import { useDataVersion } from "../lib/events";
import { badgeTone, cx, formatValue, initials, relativeTime } from "../lib/format";
import { UINodeView } from "./genui/Renderer";

const STAGES = ["lead", "qualified", "proposal", "negotiation", "won", "lost"];
const STATUSES = ["lead", "prospect", "customer", "churned"];

function timeline(activities: Row[]): UINode {
  return {
    type: "timeline",
    items: activities.map((a) => ({
      time: String(a.created_at).slice(0, 10),
      title: `${a.subject}${a.type === "task" ? (a.completed_at ? " (done)" : a.due_at ? ` (due ${String(a.due_at).slice(0, 10)})` : "") : ""}${a.actor === "agent" ? " · ✦ Duet" : ""}`,
      body: (a.body as string) || undefined,
      kind: a.type as "note",
    })),
  };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="kv">
      <span className="kv-label">{label}</span>
      <span className="kv-value">{children}</span>
    </div>
  );
}

function NoteBox({ entity, id, extra }: { entity: Entity; id: number; extra?: Record<string, unknown> }) {
  const { toast } = useApp();
  const [text, setText] = useState("");
  const key = entity === "contact" ? "contact_id" : entity === "company" ? "company_id" : "deal_id";
  return (
    <div className="notebox">
      <textarea placeholder="Log a note, call summary or meeting outcome…" value={text} rows={2} onChange={(e) => setText(e.target.value)} />
      <div className="row gap-sm">
        {(["note", "call", "meeting"] as const).map((type) => (
          <button
            key={type}
            className="btn btn-secondary small"
            disabled={!text.trim()}
            onClick={async () => {
              const [subject, ...rest] = text.trim().split("\n");
              try {
                await api.post("/api/actions", {
                  op: "log_activity",
                  args: { type, subject: subject.slice(0, 120), body: rest.join("\n") || undefined, [key]: id, ...extra },
                });
                setText("");
                toast(`Logged ${type}`, "success");
              } catch (err) {
                toast((err as Error).message, "danger");
              }
            }}
          >
            Log {type}
          </button>
        ))}
      </div>
    </div>
  );
}

function Select({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <select className="inline-select" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => (
        <option key={o} value={o}>{o}</option>
      ))}
    </select>
  );
}

export function RecordDrawer() {
  const { record, closeRecord, ask, openRecord, toast } = useApp();
  const v = useDataVersion();
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!record) return;
    setError(null);
    const path = record.entity === "company" ? "companies" : `${record.entity}s`;
    api
      .get<Row>(`/api/${path}/${record.id}`)
      .then(setData)
      .catch((err) => {
        setData(null);
        setError((err as Error).message);
      });
  }, [record, v]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRecord();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeRecord]);

  if (!record) return null;

  const update = async (op: "update_contact" | "update_deal" | "update_company", args: Record<string, unknown>) => {
    try {
      const r = await api.post<{ summary: string; auditId: number | null }>("/api/actions", { op, args: { id: record.id, ...args } });
      toast(r.summary, "success", r.auditId ? { label: "Undo", run: () => void api.post(`/api/audit/${r.auditId}/undo`) } : undefined);
    } catch (err) {
      toast((err as Error).message, "danger");
    }
  };

  let body: React.ReactNode = <div className="empty-state"><span className="spinner" /></div>;
  if (error) body = <div className="empty-state">{error}</div>;
  else if (data && Number(data.id) === record.id) {
    if (record.entity === "contact") {
      const name = `${data.first_name} ${data.last_name}`.trim();
      const deals = (data.deals as Row[]) ?? [];
      body = (
        <>
          <div className="drawer-hero">
            <div className="avatar xl">{initials(name)}</div>
            <div>
              <h2>{name}</h2>
              <div className="muted">
                {[data.title, data.company_name].filter(Boolean).join(" · ")}
              </div>
              <div className="row gap-sm" style={{ marginTop: 6 }}>
                <Select value={String(data.status)} options={STATUSES} onChange={(s) => void update("update_contact", { status: s })} />
                <span className="badge tone-neutral">score {String(data.score)}</span>
              </div>
            </div>
          </div>
          <div className="drawer-actions">
            <button className="btn btn-primary" onClick={() => void ask(`Research ${name} (contact #${record.id}) using everything in the CRM and recommend the next best action. Then draft it for me.`)}>✦ Next best action</button>
            <button className="btn btn-secondary" onClick={() => void ask(`Draft a short, personalised follow-up email to ${name} (contact #${record.id}) based on our history, and show it for review.`)}>✦ Draft email</button>
            <button className="btn btn-secondary" onClick={() => void ask(`Summarise our relationship with ${name} (contact #${record.id}): history, open deals, risks, and open tasks.`)}>✦ Brief me</button>
          </div>
          <div className="kv-grid">
            <Field label="Email">{data.email ? <a href={`mailto:${data.email}`}>{String(data.email)}</a> : "—"}</Field>
            <Field label="Phone">{String(data.phone ?? "—")}</Field>
            <Field label="Owner">{String(data.owner ?? "—")}</Field>
            <Field label="Source">{String(data.source ?? "—")}</Field>
            <Field label="Last contacted">{data.last_contacted_at ? relativeTime(String(data.last_contacted_at)) : "never"}</Field>
            <Field label="Company">
              {data.company_id ? <a onClick={() => openRecord("company", Number(data.company_id))}>{String(data.company_name)}</a> : "—"}
            </Field>
          </div>
          {Array.isArray(data.tags) && data.tags.length > 0 && <div className="tags">{(data.tags as string[]).map((t) => <span className="tag" key={t}>{t}</span>)}</div>}
          <NoteBox entity="contact" id={record.id} extra={{ company_id: data.company_id ?? undefined }} />
          {deals.length > 0 && (
            <section>
              <h4>Deals</h4>
              <UINodeView
                node={{
                  type: "list",
                  items: deals.map((d) => ({ title: String(d.title), meta: `${d.stage} · ${formatValue(d.value, "currency", true)}`, action: { type: "open", entity: "deal", id: Number(d.id) } })),
                }}
              />
            </section>
          )}
          <section>
            <h4>Timeline</h4>
            {((data.activities as Row[]) ?? []).length ? <UINodeView node={timeline(data.activities as Row[])} /> : <div className="empty">No activity yet.</div>}
          </section>
        </>
      );
    } else if (record.entity === "deal") {
      body = (
        <>
          <div className="drawer-hero">
            <div className="avatar xl deal">◆</div>
            <div>
              <h2>{String(data.title)}</h2>
              <div className="muted">{[data.company_name, data.contact_name].filter(Boolean).join(" · ")}</div>
              <div className="row gap-sm" style={{ marginTop: 6 }}>
                <Select value={String(data.stage)} options={STAGES} onChange={(s) => void update("update_deal", { stage: s })} />
                <span className="badge tone-neutral">{String(data.probability)}%</span>
              </div>
            </div>
          </div>
          <div className="drawer-actions">
            <button className="btn btn-primary" onClick={() => void ask(`Give me a close plan for deal #${record.id} "${data.title}": risks, stakeholders, and the next 3 concrete steps. Create the tasks.`)}>✦ Close plan</button>
            <button className="btn btn-secondary" onClick={() => void ask(`Draft a follow-up email for deal #${record.id} "${data.title}" to its contact that moves it to the next stage.`)}>✦ Draft follow-up</button>
          </div>
          <div className="kv-grid">
            <Field label="Value">{formatValue(data.value, "currency")}</Field>
            <Field label="Close date">{formatValue(data.close_date, "date")}</Field>
            <Field label="Owner">{String(data.owner ?? "—")}</Field>
            <Field label="Last activity">{relativeTime(String(data.last_activity_at))}</Field>
            <Field label="Contact">{data.contact_id ? <a onClick={() => openRecord("contact", Number(data.contact_id))}>{String(data.contact_name)}</a> : "—"}</Field>
            <Field label="Company">{data.company_id ? <a onClick={() => openRecord("company", Number(data.company_id))}>{String(data.company_name)}</a> : "—"}</Field>
          </div>
          {data.next_step ? <div className="callout tone-info"><strong>Next step</strong><div>{String(data.next_step)}</div></div> : null}
          <NoteBox entity="deal" id={record.id} extra={{ contact_id: data.contact_id ?? undefined, company_id: data.company_id ?? undefined }} />
          <section>
            <h4>Timeline</h4>
            {((data.activities as Row[]) ?? []).length ? <UINodeView node={timeline(data.activities as Row[])} /> : <div className="empty">No activity yet.</div>}
          </section>
        </>
      );
    } else {
      const contacts = (data.contacts as Row[]) ?? [];
      const deals = (data.deals as Row[]) ?? [];
      body = (
        <>
          <div className="drawer-hero">
            <div className="avatar xl company">{initials(String(data.name))}</div>
            <div>
              <h2>{String(data.name)}</h2>
              <div className="muted">{[data.industry, data.size && `${data.size} employees`, data.city].filter(Boolean).join(" · ")}</div>
              {data.domain ? <div className="muted small">{String(data.domain)}</div> : null}
            </div>
          </div>
          <div className="drawer-actions">
            <button className="btn btn-primary" onClick={() => void ask(`Give me an account brief for ${data.name} (company #${record.id}): relationship health, open opportunities, key people, risks and expansion ideas.`)}>✦ Account brief</button>
          </div>
          <NoteBox entity="company" id={record.id} />
          <section>
            <h4>People · {contacts.length}</h4>
            <UINodeView
              node={{
                type: "list",
                empty: "No contacts",
                items: contacts.map((c) => ({ title: `${c.first_name} ${c.last_name}`, subtitle: String(c.title ?? ""), meta: String(c.status), action: { type: "open", entity: "contact", id: Number(c.id) } })),
              }}
            />
          </section>
          <section>
            <h4>Deals · {deals.length}</h4>
            <UINodeView
              node={{
                type: "list",
                empty: "No deals",
                items: deals.map((d) => ({ title: String(d.title), meta: `${d.stage} · ${formatValue(d.value, "currency", true)}`, tone: d.stage === "won" ? "success" : d.stage === "lost" ? "danger" : "neutral", action: { type: "open", entity: "deal", id: Number(d.id) } })),
              }}
            />
          </section>
          <section>
            <h4>Timeline</h4>
            {((data.activities as Row[]) ?? []).length ? <UINodeView node={timeline(data.activities as Row[])} /> : <div className="empty">No activity yet.</div>}
          </section>
        </>
      );
    }
  }

  return (
    <div className="drawer-backdrop" onClick={closeRecord}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`${record.entity} details`}>
        <div className="drawer-top">
          <span className={cx("badge", `tone-${badgeTone(record.entity === "deal" ? "proposal" : record.entity === "contact" ? "lead" : "customer")}`)}>{record.entity}</span>
          <button className="btn btn-ghost" onClick={closeRecord} aria-label="Close">✕</button>
        </div>
        <div className="drawer-body">{body}</div>
      </aside>
    </div>
  );
}
