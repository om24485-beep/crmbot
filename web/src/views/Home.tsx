import { useEffect, useState } from "react";
import type { UINode } from "../../../shared/ui";
import { UINodeView } from "../components/genui/Renderer";
import { api, type ConversationSummary, type Insight, type Row } from "../lib/api";
import { useApp } from "../lib/app-context";
import { useDataVersion } from "../lib/events";
import { cx, relativeTime } from "../lib/format";

const QUICK = [
  { label: "Pipeline dashboard", prompt: "Show me the pipeline dashboard with the deals that need attention." },
  { label: "Draft follow-ups for stale deals", prompt: "Draft follow-ups for stale deals and create reminder tasks." },
  { label: "Import partner portal leads", prompt: "Log in to the partner portal, read the new leads, and import the ones we don't have yet." },
  { label: "Who should I call today?", prompt: "Who are the 5 most important people for me to call today, and why? Show them as cards with a reason and a call task button." },
  { label: "Forecast this quarter", prompt: "Build me a forecast for deals closing in the next 90 days, with best/likely/worst case and the risks." },
];

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function Home() {
  const { ask, health, navigate, openRecord } = useApp();
  const v = useDataVersion();
  const [insights, setInsights] = useState<Insight[]>([]);
  const [summary, setSummary] = useState<Row | null>(null);
  const [recent, setRecent] = useState<ConversationSummary[]>([]);
  const [name, setName] = useState("");
  const [text, setText] = useState("");

  useEffect(() => {
    api.get<Insight[]>("/api/insights").then(setInsights).catch(() => {});
    api.get<Row>("/api/pipeline").then(setSummary).catch(() => {});
  }, [v]);
  useEffect(() => {
    api.get<ConversationSummary[]>("/api/conversations").then((c) => setRecent(c.slice(0, 6))).catch(() => {});
    api.get<{ settings: { user_name: string } }>("/api/settings").then((s) => setName(s.settings.user_name)).catch(() => {});
  }, []);

  const metrics: UINode | null = summary
    ? {
        type: "grid",
        columns: 4,
        children: [
          { type: "metric", label: "Open pipeline", value: Number(summary.open_pipeline_value), format: "currency", hint: `${summary.open_deal_count} ${Number(summary.open_deal_count) === 1 ? "deal" : "deals"}` },
          { type: "metric", label: "Weighted forecast", value: Number(summary.weighted_pipeline_value), format: "currency" },
          { type: "metric", label: "Won this month", value: Number((summary.won_this_month as Row).value), format: "currency", hint: `${(summary.won_this_month as Row).count} ${Number((summary.won_this_month as Row).count) === 1 ? "deal" : "deals"}` },
          { type: "metric", label: "Win rate", value: summary.win_rate_percent == null ? "—" : `${summary.win_rate_percent}%`, hint: `${summary.stale_deals_14d} stale · ${summary.overdue_tasks} overdue` },
        ],
      }
    : null;

  const submit = () => {
    const t = text.trim();
    if (t) void ask(t);
  };

  return (
    <div className="page home">
      <section className="hero">
        <div className="hero-kicker">
          <span className="duet-mark" /> Duet · {health ? (health.provider === "anthropic" ? `Claude ${health.model}` : "demo mode") : "connecting…"}
        </div>
        <h1>
          {greeting()}
          {name ? `, ${name}` : ""}. What should we get done?
        </h1>
        <div className="hero-input">
          <textarea
            value={text}
            rows={2}
            placeholder="e.g. “Find every customer we haven't talked to in 30 days and draft check-ins”"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button className="btn btn-primary" disabled={!text.trim()} onClick={submit}>Go ↵</button>
        </div>
        <div className="chips">
          {QUICK.map((q) => (
            <button key={q.label} className="chip" onClick={() => void ask(q.prompt)}>{q.label}</button>
          ))}
        </div>
        {health?.provider === "scripted" && (
          <div className="callout tone-warning small">
            <strong>Demo mode.</strong> No Anthropic API key is configured, so a scripted planner handles a few requests (pipeline, follow-ups, tasks, contacts, portal). Set <code>ANTHROPIC_API_KEY</code> and restart for the full autonomous agent.
          </div>
        )}
      </section>

      {metrics && <UINodeView node={metrics} />}

      <div className="home-grid">
        <section className="card">
          <header className="card-head">
            <h3>✦ Duet noticed</h3>
            <span className="muted small">{insights.length} signals</span>
          </header>
          {insights.length === 0 && <div className="empty">All clear — nothing needs attention.</div>}
          <div className="insights">
            {insights.map((i, idx) => (
              <div key={idx} className={cx("insight", `sev-${i.severity}`)}>
                <div className="insight-main" onClick={() => i.entity && i.id && openRecord(i.entity, i.id)}>
                  <div className="insight-title">{i.title}</div>
                  <div className="muted small">{i.detail}</div>
                </div>
                <button className="btn btn-secondary small" onClick={() => void ask(i.prompt)}>Let Duet handle it</button>
              </div>
            ))}
          </div>
        </section>
        <section className="card">
          <header className="card-head">
            <h3>Recent runs</h3>
            <button className="btn btn-ghost small" onClick={() => navigate("/autopilot")}>Autopilot →</button>
          </header>
          {recent.length === 0 && <div className="empty">No conversations yet.</div>}
          <ul className="recent">
            {recent.map((c) => (
              <li key={c.id} onClick={() => navigate(`/chat/${c.id}`)}>
                <span className={cx("status-dot", c.status === "running" && "running")} />
                <span className="recent-title">{c.source === "mission" ? "✦ " : ""}{c.title}</span>
                <span className="muted small">{relativeTime(c.updatedAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
