/**
 * Renders agent-authored UI trees (see shared/ui.ts) with a fixed component
 * library. The agent never ships markup; it only picks components and data.
 */
import { useContext, useEffect, useMemo, useState, type DragEvent, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { fillTemplate } from "../../../../shared/template";
import type { UIAction, UIButton, UINode } from "../../../../shared/ui";
import { api, type Row } from "../../lib/api";
import { ConversationContext, useApp } from "../../lib/app-context";
import { badgeTone, cx, formatValue, initials, type Format } from "../../lib/format";
import { BarChart, DonutChart, Funnel, LineChart } from "./charts";

// ---------------------------------------------------------------- actions

export function useRunAction() {
  const { ask, openRecord, toast } = useApp();
  const conversationId = useContext(ConversationContext);
  return async (action: UIAction, ctx: Record<string, unknown> = {}, formValues?: Record<string, unknown>) => {
    const all = { ...ctx, ...(formValues ?? {}) };
    if (action.type === "prompt") {
      let prompt = fillTemplate(action.prompt, all);
      if (formValues && !/\{\w+\}/.test(action.prompt)) {
        const lines = Object.entries(formValues)
          .filter(([, v]) => v !== "" && v !== undefined)
          .map(([k, v]) => `- ${k}: ${String(v)}`);
        if (lines.length) prompt += `\n\n${lines.join("\n")}`;
      }
      await ask(prompt, conversationId);
      return;
    }
    if (action.type === "open") {
      const id = Number(fillTemplate(action.id, all));
      if (Number.isFinite(id) && id > 0) openRecord(action.entity, id);
      else toast("That item has no record to open.", "danger");
      return;
    }
    const args = { ...(formValues ?? {}), ...fillTemplate(action.args, all) };
    try {
      const r = await api.post<{ summary: string; auditId: number | null }>("/api/actions", { op: action.op, args });
      toast(r.summary, "success", r.auditId ? { label: "Undo", run: () => void undo(r.auditId!) } : undefined);
    } catch (err) {
      toast((err as Error).message, "danger");
    }
    async function undo(id: number) {
      try {
        const r = await api.post<{ summary: string }>(`/api/audit/${id}/undo`);
        toast(r.summary, "info");
      } catch (err) {
        toast((err as Error).message, "danger");
      }
    }
  };
}

function ActionButton({ button, ctx }: { button: UIButton; ctx?: Record<string, unknown> }) {
  const run = useRunAction();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={cx("btn", `btn-${button.variant ?? "secondary"}`)}
      disabled={busy}
      onClick={async (e) => {
        e.stopPropagation();
        setBusy(true);
        try {
          await run(button.action, ctx);
        } finally {
          setBusy(false);
        }
      }}
    >
      {button.label}
    </button>
  );
}

// ---------------------------------------------------------------- components

function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function Cell({ value, format }: { value: unknown; format?: Format }) {
  if (format === "badge" && value !== null && value !== undefined && value !== "") {
    return <span className={cx("badge", `tone-${badgeTone(String(value))}`)}>{String(value)}</span>;
  }
  if (format === "email" && typeof value === "string") return <a href={`mailto:${value}`} onClick={(e) => e.stopPropagation()}>{value}</a>;
  return <>{formatValue(value, format ?? "text")}</>;
}

function Table({ node }: { node: Extract<UINode, { type: "table" }> }) {
  const run = useRunAction();
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const rows = useMemo(() => {
    if (!sort) return node.rows;
    return [...node.rows].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (x === y) return 0;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [node.rows, sort]);
  return (
    <div className="gu-table-wrap">
      {node.title && <div className="gu-subtitle">{node.title}</div>}
      <table className="gu-table">
        <thead>
          <tr>
            {node.columns.map((c) => (
              <th
                key={c.key}
                className={cx(["number", "currency", "percent"].includes(c.format ?? "") && "num")}
                onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: 1 }))}
              >
                {c.label}
                {sort?.key === c.key ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={node.columns.length} className="empty">{node.empty ?? "No rows"}</td>
            </tr>
          )}
          {rows.map((r, i) => (
            <tr key={i} className={cx(node.row_action && "clickable")} onClick={() => node.row_action && void run(node.row_action, r)}>
              {node.columns.map((c) => (
                <td key={c.key} className={cx(["number", "currency", "percent"].includes(c.format ?? "") && "num")}>
                  <Cell value={r[c.key]} format={c.format} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Kanban({ node }: { node: Extract<UINode, { type: "kanban" }> }) {
  const run = useRunAction();
  const { toast } = useApp();
  const [columns, setColumns] = useState(node.columns);
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => setColumns(node.columns), [node.columns]);

  const onDrop = async (e: DragEvent, colId: string) => {
    e.preventDefault();
    setOver(null);
    const payload = e.dataTransfer.getData("application/x-card");
    if (!payload) return;
    const { cardId, from } = JSON.parse(payload) as { cardId: string | number; from: string };
    if (from === colId) return;
    const prev = columns;
    const card = prev.find((c) => c.id === from)?.cards.find((c) => String(c.id) === String(cardId));
    if (!card) return;
    setColumns(
      prev.map((c) =>
        c.id === from ? { ...c, cards: c.cards.filter((x) => String(x.id) !== String(cardId)) } : c.id === colId ? { ...c, cards: [card, ...c.cards] } : c,
      ),
    );
    try {
      const r = await api.post<{ summary: string; auditId: number | null }>("/api/actions", {
        op: "update_deal",
        args: { id: Number(cardId), stage: colId },
      });
      toast(r.summary, "success", r.auditId ? { label: "Undo", run: () => void api.post(`/api/audit/${r.auditId}/undo`).then(() => setColumns(prev)) } : undefined);
    } catch (err) {
      setColumns(prev);
      toast((err as Error).message, "danger");
    }
  };

  return (
    <div className="kanban-wrap">
      {node.title && <div className="gu-subtitle">{node.title}</div>}
      <div className="kanban">
        {columns.map((col) => {
          const total = col.cards.reduce((s, c) => s + (c.value ?? 0), 0);
          return (
            <div
              key={col.id}
              className={cx("kanban-col", over === col.id && "over", `stage-${col.id}`)}
              onDragOver={(e) => {
                if (!node.move_op) return;
                e.preventDefault();
                setOver(col.id);
              }}
              onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
              onDrop={(e) => node.move_op && void onDrop(e, col.id)}
            >
              <div className="kanban-head">
                <span>{col.title}</span>
                <span className="kanban-count">{col.cards.length}</span>
              </div>
              {total > 0 && <div className="kanban-total">{formatValue(total, "currency", true)}</div>}
              <div className="kanban-cards">
                {col.cards.map((card) => (
                  <div
                    key={card.id}
                    className={cx("kanban-card", card.tone && `tone-border-${card.tone}`, node.card_action && "clickable")}
                    draggable={Boolean(node.move_op)}
                    onDragStart={(e) => e.dataTransfer.setData("application/x-card", JSON.stringify({ cardId: card.id, from: col.id }))}
                    onClick={() => node.card_action && void run(node.card_action, card as unknown as Record<string, unknown>)}
                  >
                    <div className="kanban-card-title">{card.title}</div>
                    {card.subtitle && <div className="kanban-card-sub">{card.subtitle}</div>}
                    <div className="kanban-card-foot">
                      {card.value !== undefined && <span className="kanban-value">{formatValue(card.value, "currency", true)}</span>}
                      {card.badge && <span className={cx("badge", `tone-${card.tone ?? badgeTone(card.badge)}`)}>{card.badge}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const TIMELINE_ICONS: Record<string, string> = { email: "✉", call: "☎", meeting: "◷", note: "✎", task: "☑", deal: "◆", agent: "✦" };

function EmailDraft({ node }: { node: Extract<UINode, { type: "email_draft" }> }) {
  const run = useRunAction();
  const { toast } = useApp();
  const [subject, setSubject] = useState(node.subject);
  const [body, setBody] = useState(node.body);
  const [status, setStatus] = useState<"draft" | "sent" | "discarded" | "unknown">(node.draft_id ? "unknown" : "draft");
  const [busy, setBusy] = useState(false);
  const dirty = subject !== node.subject || body !== node.body;

  useEffect(() => {
    if (!node.draft_id) return;
    api
      .get<Row[]>("/api/outbox")
      .then((rows) => {
        const row = rows.find((r) => r.id === node.draft_id);
        if (row) {
          setStatus(row.status as "draft");
          setSubject(String(row.subject));
          setBody(String(row.body));
        } else setStatus("draft");
      })
      .catch(() => setStatus("draft"));
  }, [node.draft_id]);

  const save = async () => {
    if (!node.draft_id) return;
    await api.patch(`/api/outbox/${node.draft_id}`, { subject, body });
  };

  return (
    <div className={cx("email", status === "sent" && "sent")}>
      <div className="email-head">
        <span className="email-label">To</span>
        <span className="email-to">{node.to}</span>
        <span className={cx("badge", `tone-${status === "sent" ? "success" : status === "discarded" ? "danger" : "neutral"}`)}>
          {status === "unknown" ? "…" : status}
        </span>
      </div>
      <input className="email-subject" value={subject} disabled={status !== "draft"} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" />
      <textarea className="email-body" value={body} disabled={status !== "draft"} rows={Math.min(14, Math.max(5, body.split("\n").length + 1))} onChange={(e) => setBody(e.target.value)} aria-label="Body" />
      {status === "draft" && (
        <div className="row gap-sm">
          {node.draft_id && (
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                if (!window.confirm(`Send this email to ${node.to}?`)) return;
                setBusy(true);
                try {
                  if (dirty) await save();
                  await api.post(`/api/outbox/${node.draft_id}/send`);
                  setStatus("sent");
                  toast(`Email sent to ${node.to}`, "success");
                } catch (err) {
                  toast((err as Error).message, "danger");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Send
            </button>
          )}
          {node.draft_id && dirty && (
            <button
              className="btn btn-secondary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await save();
                  toast("Draft saved", "success");
                } catch (err) {
                  toast((err as Error).message, "danger");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save edits
            </button>
          )}
          <button
            className="btn btn-ghost"
            onClick={() =>
              void run({
                type: "prompt",
                prompt: `Revise the email draft${node.draft_id ? ` #${node.draft_id}` : ""} to ${node.to} (subject “${subject}”): make it `,
              })
            }
          >
            ✦ Revise with Duet
          </button>
        </div>
      )}
    </div>
  );
}

function Form({ node }: { node: Extract<UINode, { type: "form" }> }) {
  const run = useRunAction();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const values: Record<string, unknown> = {};
    for (const f of node.fields) {
      const v = data.get(f.name);
      if (v === null || v === "") continue;
      values[f.name] = f.kind === "number" ? Number(v) : String(v);
    }
    setBusy(true);
    try {
      await run(node.submit.action, {}, values);
      setDone(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="gu-form" onSubmit={onSubmit}>
      {node.title && <div className="gu-subtitle">{node.title}</div>}
      <div className="gu-form-grid">
        {node.fields.map((f) => (
          <label key={f.name} className={cx("field", f.kind === "textarea" && "wide")}>
            <span>
              {f.label}
              {f.required && <em> *</em>}
            </span>
            {f.kind === "textarea" ? (
              <textarea name={f.name} required={f.required} defaultValue={f.default as string} placeholder={f.placeholder} rows={4} />
            ) : f.kind === "select" ? (
              <select name={f.name} required={f.required} defaultValue={f.default as string}>
                {!f.required && <option value="">—</option>}
                {(f.options ?? []).map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            ) : (
              <input name={f.name} type={f.kind} required={f.required} defaultValue={f.default} placeholder={f.placeholder} step={f.kind === "number" ? "any" : undefined} />
            )}
          </label>
        ))}
      </div>
      <div className="row gap-sm">
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Working…" : node.submit.label}</button>
        {done && <span className="muted">Submitted ✓</span>}
      </div>
    </form>
  );
}

function ContactCard({ node }: { node: Extract<UINode, { type: "contact_card" }> }) {
  const { openRecord } = useApp();
  return (
    <div className={cx("contact-card", Boolean(node.id) && "clickable")} onClick={() => node.id && openRecord("contact", node.id)}>
      <div className="avatar lg">{initials(node.name)}</div>
      <div className="contact-card-main">
        <div className="contact-card-name">
          {node.name}
          {node.status && <span className={cx("badge", `tone-${badgeTone(node.status)}`)}>{node.status}</span>}
        </div>
        <div className="muted">{[node.title, node.company].filter(Boolean).join(" · ")}</div>
        <div className="contact-card-meta">
          {node.email && <a href={`mailto:${node.email}`} onClick={(e) => e.stopPropagation()}>{node.email}</a>}
          {node.phone && <span>{node.phone}</span>}
        </div>
        {node.tags && node.tags.length > 0 && (
          <div className="tags">{node.tags.map((t) => <span key={t} className="tag">{t}</span>)}</div>
        )}
        {node.actions && node.actions.length > 0 && (
          <div className="row gap-sm wrap" style={{ marginTop: 10 }}>
            {node.actions.map((b, i) => <ActionButton key={i} button={b} ctx={{ id: node.id }} />)}
          </div>
        )}
      </div>
      {node.score !== undefined && (
        <div className="score" title="Lead score">
          <svg viewBox="0 0 36 36" width={52} height={52}>
            <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--line)" strokeWidth="3" />
            <circle cx="18" cy="18" r="15.5" fill="none" stroke={node.score >= 75 ? "var(--success)" : node.score >= 50 ? "var(--warning)" : "var(--danger)"} strokeWidth="3" strokeDasharray={`${(node.score / 100) * 97.4} 97.4`} transform="rotate(-90 18 18)" strokeLinecap="round" />
            <text x="18" y="22" textAnchor="middle" className="score-text">{node.score}</text>
          </svg>
        </div>
      )}
    </div>
  );
}

export function UINodeView({ node }: { node: UINode }) {
  const run = useRunAction();
  switch (node.type) {
    case "stack":
      return (
        <div className={cx("gu-stack", node.direction === "horizontal" && "horizontal", `gap-${node.gap ?? "md"}`)}>
          {node.children.map((c, i) => <UINodeView key={i} node={c} />)}
        </div>
      );
    case "grid":
      return (
        <div className="gu-grid" style={{ ["--cols" as string]: Math.min(Math.max(node.columns, 1), 4) }}>
          {node.children.map((c, i) => <UINodeView key={i} node={c} />)}
        </div>
      );
    case "card":
      return (
        <section className={cx("gu-card", node.tone && `tone-border-${node.tone}`)}>
          {(node.title || node.actions) && (
            <header className="gu-card-head">
              <div>
                {node.title && <h3>{node.title}</h3>}
                {node.subtitle && <div className="muted">{node.subtitle}</div>}
              </div>
              {node.actions && <div className="row gap-sm">{node.actions.map((b, i) => <ActionButton key={i} button={b} />)}</div>}
            </header>
          )}
          <div className="gu-stack gap-md">{node.children.map((c, i) => <UINodeView key={i} node={c} />)}</div>
        </section>
      );
    case "heading": {
      const Tag = (`h${node.level ?? 2}` as "h2");
      return <Tag className="gu-heading">{node.text}</Tag>;
    }
    case "text":
      return (
        <div className={cx(node.tone && node.tone !== "neutral" && `tone-text-${node.tone}`)}>
          <Markdown text={node.text} />
        </div>
      );
    case "metric":
      return (
        <div className="metric">
          <div className="metric-label">{node.label}</div>
          <div className="metric-value">{typeof node.value === "number" ? formatValue(node.value, node.format ?? "number", true) : node.value}</div>
          {(node.delta || node.hint) && (
            <div className="metric-foot">
              {node.delta && <span className={cx("delta", node.trend && `trend-${node.trend}`)}>{node.trend === "up" ? "▲ " : node.trend === "down" ? "▼ " : ""}{node.delta}</span>}
              {node.hint && <span className="muted">{node.hint}</span>}
            </div>
          )}
        </div>
      );
    case "table":
      return <Table node={node} />;
    case "bar_chart":
      return (
        <figure className="gu-chart">
          {node.title && <figcaption>{node.title}</figcaption>}
          <BarChart data={node.data} format={node.format} orientation={node.orientation} />
        </figure>
      );
    case "line_chart":
      return (
        <figure className="gu-chart">
          {node.title && <figcaption>{node.title}</figcaption>}
          <LineChart data={node.data} format={node.format} />
        </figure>
      );
    case "donut_chart":
      return (
        <figure className="gu-chart">
          {node.title && <figcaption>{node.title}</figcaption>}
          <DonutChart data={node.data} format={node.format} />
        </figure>
      );
    case "funnel":
      return (
        <figure className="gu-chart">
          {node.title && <figcaption>{node.title}</figcaption>}
          <Funnel stages={node.stages} format={node.format} />
        </figure>
      );
    case "kanban":
      return <Kanban node={node} />;
    case "timeline":
      return (
        <div className="timeline">
          {node.title && <div className="gu-subtitle">{node.title}</div>}
          {node.items.map((it, i) => (
            <div className="timeline-item" key={i}>
              <span className={cx("timeline-icon", `kind-${it.kind ?? "note"}`)}>{TIMELINE_ICONS[it.kind ?? "note"]}</span>
              <div className="timeline-body">
                <div className="timeline-title">
                  {it.title} <span className="muted">· {formatValue(it.time, /^\d{4}-\d{2}-\d{2}/.test(it.time) ? "date" : "text")}</span>
                </div>
                {it.body && <div className="timeline-text">{it.body}</div>}
              </div>
            </div>
          ))}
        </div>
      );
    case "contact_card":
      return <ContactCard node={node} />;
    case "email_draft":
      return <EmailDraft node={node} />;
    case "form":
      return <Form node={node} />;
    case "buttons":
      return (
        <div className="row gap-sm wrap">
          {node.buttons.map((b, i) => <ActionButton key={i} button={b} />)}
        </div>
      );
    case "badge":
      return <span className={cx("badge", `tone-${node.tone ?? badgeTone(node.text)}`)}>{node.text}</span>;
    case "callout":
      return (
        <div className={cx("callout", `tone-${node.tone ?? "info"}`)}>
          {node.title && <strong>{node.title}</strong>}
          <Markdown text={node.text} />
        </div>
      );
    case "progress": {
      const pct = Math.max(0, Math.min(100, (node.value / node.max) * 100));
      return (
        <div className="progress">
          <div className="progress-head">
            <span>{node.label}</span>
            <span className="muted">
              {formatValue(node.value, node.format ?? "number", true)} / {formatValue(node.max, node.format ?? "number", true)}
            </span>
          </div>
          <div className="progress-track"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
        </div>
      );
    }
    case "list":
      return (
        <div className="gu-list">
          {node.title && <div className="gu-subtitle">{node.title}</div>}
          {node.items.length === 0 && <div className="empty">{node.empty ?? "Nothing here"}</div>}
          {node.items.map((it, i) => (
            <div
              key={i}
              className={cx("gu-list-item", it.action && "clickable", it.tone && `tone-border-${it.tone}`)}
              onClick={() => it.action && void run(it.action, it as unknown as Record<string, unknown>)}
            >
              <div className="gu-list-main">
                <div className="gu-list-title">{it.title}</div>
                {it.subtitle && <div className="muted small">{it.subtitle}</div>}
              </div>
              {it.meta && <div className={cx("gu-list-meta", it.tone && `tone-text-${it.tone}`)}>{it.meta}</div>}
            </div>
          ))}
        </div>
      );
    case "divider":
      return <hr className="divider" />;
    default:
      return <div className="callout tone-warning">Unsupported component</div>;
  }
}

export function GenUISurface({ title, layout }: { title?: string; layout: UINode }) {
  return (
    <div className="surface">
      {title && <div className="surface-title">{title}</div>}
      <UINodeView node={layout} />
    </div>
  );
}

export { Markdown };
