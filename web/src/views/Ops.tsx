/** Inbox (approvals + outbox), Autopilot (missions), Activity (audit log) and Settings. */
import { useEffect, useState } from "react";
import type { Approval } from "../../../shared/events";
import { ApprovalCard } from "../components/ApprovalCard";
import { AuditList } from "../components/DuetPanel";
import { UINodeView } from "../components/genui/Renderer";
import { api, type Mission, type Row } from "../lib/api";
import { useApp } from "../lib/app-context";
import { useDataVersion, useEvents } from "../lib/events";
import { cx, relativeTime } from "../lib/format";
import { PageHead } from "./Records";

export function Inbox() {
  const v = useDataVersion(["outbox"]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [outbox, setOutbox] = useState<Row[]>([]);
  const [tab, setTab] = useState<"draft" | "sent">("draft");
  const loadApprovals = () => api.get<Approval[]>("/api/approvals?status=pending").then(setApprovals).catch(() => {});
  useEffect(() => {
    void loadApprovals();
  }, []);
  useEffect(() => {
    api.get<Row[]>(`/api/outbox?status=${tab}`).then(setOutbox).catch(() => {});
  }, [v, tab]);
  useEvents((e) => {
    if (e.type === "approval_requested" || e.type === "approval_resolved") void loadApprovals();
  });
  return (
    <div className="page">
      <PageHead title="Inbox" subtitle="Everything waiting on you: approvals Duet asked for, and email drafts." />
      <section className="gu-stack gap-md">
        <h3 className="section-title">Approvals {approvals.length > 0 && <span className="count">{approvals.length}</span>}</h3>
        {approvals.length === 0 && <div className="empty">No pending approvals. Duet will ask here before sending email or deleting records.</div>}
        {approvals.map((a) => <ApprovalCard key={a.id} approval={a} showConversationLink />)}
      </section>
      <section className="gu-stack gap-md">
        <div className="row between">
          <h3 className="section-title">Outbox</h3>
          <div className="seg">
            <button className={cx(tab === "draft" && "active")} onClick={() => setTab("draft")}>Drafts</button>
            <button className={cx(tab === "sent" && "active")} onClick={() => setTab("sent")}>Sent</button>
          </div>
        </div>
        {outbox.length === 0 && <div className="empty">{tab === "draft" ? "No drafts. Ask Duet to draft follow-ups." : "Nothing sent yet."}</div>}
        <div className="outbox-grid">
          {outbox.map((d) => (
            <UINodeView key={d.id as number} node={{ type: "email_draft", draft_id: Number(d.id), to: String(d.to_email), subject: String(d.subject), body: String(d.body) }} />
          ))}
        </div>
        {tab === "sent" && <p className="muted small">Sending is simulated: emails are marked sent and logged on the timeline. Connect an email provider in <code>server/crm/repo.ts → sendEmail</code> to deliver them.</p>}
      </section>
    </div>
  );
}

function MissionCard({ m, onChange }: { m: Mission; onChange: () => void }) {
  const { navigate, toast } = useApp();
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(m.goal);
  const [name, setName] = useState(m.name);
  const [interval, setInterval] = useState(m.interval_minutes ? String(m.interval_minutes) : "");
  const patch = async (body: Record<string, unknown>) => {
    try {
      await api.patch(`/api/missions/${m.id}`, body);
      onChange();
    } catch (err) {
      toast((err as Error).message, "danger");
    }
  };
  return (
    <div className={cx("mission", m.running && "running")}>
      <div className="mission-top">
        <div>
          <div className="mission-title">{m.running && <span className="pulse" />} {m.name}</div>
          <div className="muted small">
            {m.interval_minutes ? `Every ${m.interval_minutes >= 60 ? `${+(m.interval_minutes / 60).toFixed(1)}h` : `${m.interval_minutes}m`}` : "On demand"}
            {m.last_run_at ? ` · last run ${relativeTime(m.last_run_at)}` : " · never run"}
            {m.enabled && m.next_run_at ? ` · next ${relativeTime(m.next_run_at)}` : ""}
          </div>
        </div>
        <div className="row gap-sm">
          {m.interval_minutes ? (
            <label className="switch" title="Run on schedule">
              <input type="checkbox" checked={Boolean(m.enabled)} onChange={(e) => void patch({ enabled: e.target.checked })} />
              <span />
            </label>
          ) : null}
          <button
            className="btn btn-primary small"
            disabled={m.running}
            onClick={async () => {
              try {
                const r = await api.post<{ conversationId: string }>(`/api/missions/${m.id}/run`);
                navigate(`/chat/${r.conversationId}`);
              } catch (err) {
                toast((err as Error).message, "danger");
              }
            }}
          >
            {m.running ? "Running…" : "Run now"}
          </button>
        </div>
      </div>
      {editing ? (
        <div className="gu-stack gap-sm">
          <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Mission name" />
          <textarea value={goal} rows={4} onChange={(e) => setGoal(e.target.value)} aria-label="Goal" />
          <label className="row gap-sm small">
            Repeat every <input style={{ width: 90 }} type="number" min={0} value={interval} onChange={(e) => setInterval(e.target.value)} /> minutes (empty = on demand)
          </label>
          <div className="row gap-sm">
            <button
              className="btn btn-primary small"
              onClick={async () => {
                await patch({ name, goal, interval_minutes: interval ? Number(interval) : null });
                setEditing(false);
              }}
            >
              Save
            </button>
            <button className="btn btn-ghost small" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <p className="mission-goal">{m.goal}</p>
      )}
      <div className="row gap-sm">
        {m.last_conversation_id && <button className="btn btn-ghost small" onClick={() => navigate(`/chat/${m.last_conversation_id}`)}>Open last run →</button>}
        {!editing && <button className="btn btn-ghost small" onClick={() => setEditing(true)}>Edit</button>}
        <button
          className="btn btn-ghost small"
          onClick={async () => {
            if (!window.confirm(`Delete mission “${m.name}”?`)) return;
            await api.del(`/api/missions/${m.id}`);
            onChange();
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

export function Autopilot() {
  const { toast } = useApp();
  const [missions, setMissions] = useState<Mission[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: "", goal: "", interval: "" });
  const load = () => {
    api.get<Mission[]>("/api/missions").then(setMissions).catch(() => {});
    api.get<{ settings: { autopilot_enabled: boolean } }>("/api/settings").then((s) => setEnabled(s.settings.autopilot_enabled)).catch(() => {});
  };
  useEffect(load, []);
  useEvents((e) => {
    if (e.type === "mission_updated" || (e.type === "conversation_updated" && e.conversation.source === "mission")) load();
  });
  return (
    <div className="page">
      <PageHead title="Autopilot" subtitle="Standing missions Duet runs on its own — on a schedule or on demand. Each run is a conversation you can watch, steer and approve.">
        <label className="switch-label">
          <span>{enabled ? "Schedules on" : "Schedules paused"}</span>
          <span className="switch">
            <input
              type="checkbox"
              checked={enabled}
              onChange={async (e) => {
                await api.patch("/api/settings", { autopilot_enabled: e.target.checked });
                setEnabled(e.target.checked);
              }}
            />
            <span />
          </span>
        </label>
        <button className="btn btn-primary" onClick={() => setCreating((c) => !c)}>+ New mission</button>
      </PageHead>
      {creating && (
        <div className="card gu-stack gap-sm">
          <input placeholder="Name, e.g. Weekly churn watch" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <textarea rows={4} placeholder="Goal: what should Duet do each run, and what should it hand back?" value={form.goal} onChange={(e) => setForm({ ...form, goal: e.target.value })} />
          <label className="row gap-sm small">
            Repeat every <input style={{ width: 90 }} type="number" min={0} value={form.interval} onChange={(e) => setForm({ ...form, interval: e.target.value })} /> minutes (empty = on demand)
          </label>
          <div>
            <button
              className="btn btn-primary"
              disabled={!form.name.trim() || !form.goal.trim()}
              onClick={async () => {
                try {
                  await api.post("/api/missions", { name: form.name, goal: form.goal, interval_minutes: form.interval ? Number(form.interval) : null, enabled: Boolean(form.interval) });
                  setForm({ name: "", goal: "", interval: "" });
                  setCreating(false);
                  load();
                } catch (err) {
                  toast((err as Error).message, "danger");
                }
              }}
            >
              Create mission
            </button>
          </div>
        </div>
      )}
      <div className="missions">
        {missions.map((m) => <MissionCard key={m.id} m={m} onChange={load} />)}
      </div>
    </div>
  );
}

export function Activity() {
  return (
    <div className="page">
      <PageHead title="Activity" subtitle="Every change to CRM data — by you or by Duet — with one-click undo." />
      <div className="card">
        <AuditList limit={300} />
      </div>
    </div>
  );
}

interface ToolInfo {
  name: string;
  category: string;
  defaultPolicy: "auto" | "ask" | "deny";
  description: string;
}

export function Settings() {
  const { toast, health } = useApp();
  const [settings, setSettings] = useState<{ tool_policies: Record<string, string>; computer_policy: string; user_name: string } | null>(null);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [memories, setMemories] = useState<Row[]>([]);
  const load = () => {
    api.get<{ settings: typeof settings; tools: ToolInfo[] }>("/api/settings").then((r) => {
      setSettings(r.settings);
      setTools(r.tools);
    });
    api.get<Row[]>("/api/memories").then(setMemories).catch(() => {});
  };
  useEffect(load, []);
  const save = async (patch: Record<string, unknown>) => {
    try {
      const s = await api.patch<typeof settings>("/api/settings", patch);
      setSettings(s);
      toast("Settings saved", "success");
    } catch (err) {
      toast((err as Error).message, "danger");
    }
  };
  if (!settings) return <div className="page"><span className="spinner" /></div>;
  const policyOptions = ["auto", "ask", "deny"];
  return (
    <div className="page">
      <PageHead title="Settings" />
      <div className="card gu-stack gap-md">
        <h3>Agent</h3>
        <div className="kv"><span className="kv-label">Model</span><span className="kv-value">{health?.providerLabel ?? "—"}</span></div>
        <label className="row gap-sm">
          <span className="kv-label">Your name</span>
          <input defaultValue={settings.user_name} onBlur={(e) => e.target.value !== settings.user_name && void save({ user_name: e.target.value })} />
        </label>
      </div>
      <div className="card gu-stack gap-md">
        <h3>Permissions</h3>
        <p className="muted">Choose what Duet may do on its own (auto), what needs your approval (ask), and what is off (deny). Every data change is logged and undoable either way.</p>
        <table className="gu-table">
          <thead>
            <tr><th>Capability</th><th>Policy</th></tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Computer use</strong><div className="muted small">Screenshots, clicks, typing and scrolling in Duet's browser</div></td>
              <td>
                <div className="seg">
                  {policyOptions.map((p) => (
                    <button key={p} className={cx(settings.computer_policy === p && "active")} onClick={() => void save({ computer_policy: p })}>{p}</button>
                  ))}
                </div>
              </td>
            </tr>
            {tools
              .filter((t) => t.category !== "ui")
              .map((t) => {
                const current = settings.tool_policies[t.name] ?? t.defaultPolicy;
                return (
                  <tr key={t.name}>
                    <td>
                      <code>{t.name}</code> <span className="badge tone-neutral">{t.category}</span>
                      <div className="muted small">{t.description}</div>
                    </td>
                    <td>
                      <div className="seg">
                        {policyOptions.map((p) => (
                          <button
                            key={p}
                            className={cx(current === p && "active")}
                            onClick={() => void save({ tool_policies: { ...settings.tool_policies, [t.name]: p } })}
                          >
                            {p}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
      <div className="card gu-stack gap-md">
        <h3>Memory</h3>
        <p className="muted">Facts and preferences Duet saved. They're included in new conversations.</p>
        {memories.length === 0 && <div className="empty">Nothing yet. Tell Duet things like “always sign emails as Alex”.</div>}
        <ul className="memories">
          {memories.map((m) => (
            <li key={m.id as number}>
              <span>{String(m.text)}</span>
              <button className="btn btn-ghost small" onClick={async () => { await api.del(`/api/memories/${m.id}`); load(); }}>Forget</button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
