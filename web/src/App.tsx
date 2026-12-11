import { useEffect, useRef, useState } from "react";
import type { Approval } from "../../shared/events";
import { Chat } from "./components/Chat";
import { DuetPanel } from "./components/DuetPanel";
import { RecordDrawer } from "./components/RecordDrawer";
import { api, type ConversationSummary, type Row } from "./lib/api";
import { AppProvider, useApp, type Route } from "./lib/app-context";
import { useConnection, useEvents } from "./lib/events";
import { cx, relativeTime } from "./lib/format";
import { Home } from "./views/Home";
import { Activity, Autopilot, Inbox, Settings } from "./views/Ops";
import { Companies, Contacts, Pipeline, Tasks } from "./views/Records";

const NAV: { view: Route["view"]; label: string; icon: string }[] = [
  { view: "home", label: "Home", icon: "◎" },
  { view: "pipeline", label: "Pipeline", icon: "▦" },
  { view: "contacts", label: "Contacts", icon: "☺" },
  { view: "companies", label: "Companies", icon: "▣" },
  { view: "tasks", label: "Tasks", icon: "☑" },
  { view: "inbox", label: "Inbox", icon: "✉" },
  { view: "autopilot", label: "Autopilot", icon: "✦" },
  { view: "activity", label: "Activity", icon: "↺" },
  { view: "settings", label: "Settings", icon: "⚙" },
];

function Sidebar() {
  const { route, navigate } = useApp();
  const connected = useConnection();
  const [convs, setConvs] = useState<ConversationSummary[]>([]);
  const [pending, setPending] = useState(0);
  const loadPending = () => api.get<Approval[]>("/api/approvals?status=pending").then((a) => setPending(a.length)).catch(() => {});

  useEffect(() => {
    api.get<ConversationSummary[]>("/api/conversations").then(setConvs).catch(() => {});
    void loadPending();
  }, []);
  useEvents((e) => {
    if (e.type === "conversation_updated") {
      setConvs((cs) => [e.conversation, ...cs.filter((c) => c.id !== e.conversation.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    }
    if (e.type === "message_appended") {
      setConvs((cs) => cs.map((c) => (c.id === e.conversationId ? { ...c, updatedAt: e.message.createdAt } : c)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    }
    if (e.type === "approval_requested" || e.type === "approval_resolved") void loadPending();
  });

  return (
    <nav className="sidebar">
      <div className="brand" onClick={() => navigate("/")}>
        <span className="duet-mark" />
        <span>Duet</span>
        <span className="brand-sub">CRM</span>
      </div>
      <button className="btn btn-primary new-chat" onClick={() => navigate("/")}>+ New task for Duet</button>
      <div className="nav">
        {NAV.map((n) => (
          <a key={n.view} className={cx("nav-item", route.view === n.view && "active")} href={`#/${n.view === "home" ? "" : n.view}`}>
            <span className="nav-icon">{n.icon}</span>
            {n.label}
            {n.view === "inbox" && pending > 0 && <span className="count">{pending}</span>}
          </a>
        ))}
      </div>
      <div className="conv-head">Conversations</div>
      <div className="conv-list">
        {convs.length === 0 && <div className="muted small pad">No conversations yet.</div>}
        {convs.slice(0, 40).map((c) => (
          <a key={c.id} href={`#/chat/${c.id}`} className={cx("conv", route.view === "chat" && route.id === c.id && "active")} title={c.title}>
            <span className={cx("status-dot", c.status === "running" && "running")} />
            <span className="conv-title">{c.source === "mission" ? "✦ " : ""}{c.title}</span>
            <span className="conv-time">{relativeTime(c.updatedAt).replace(" ago", "")}</span>
          </a>
        ))}
      </div>
      <div className={cx("conn", connected ? "ok" : "bad")}>{connected ? "● Live" : "○ Reconnecting…"}</div>
    </nav>
  );
}

function CommandBar() {
  const { ask, openRecord } = useApp();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Row | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 0);
    else {
      setQ("");
      setResults(null);
    }
  }, [open]);
  useEffect(() => {
    if (q.trim().length < 2) return setResults(null);
    const t = setTimeout(() => api.get<Row>(`/api/search?q=${encodeURIComponent(q.trim())}`).then(setResults).catch(() => {}), 120);
    return () => clearTimeout(t);
  }, [q]);

  if (!open) {
    return (
      <button className="cmd-trigger" onClick={() => setOpen(true)}>
        <span>✦ Ask Duet or search…</span>
        <kbd>⌘K</kbd>
      </button>
    );
  }
  const hits: { label: string; sub: string; entity: "contact" | "company" | "deal"; id: number }[] = results
    ? [
        ...((results.contacts as Row[]) ?? []).map((c) => ({ label: `${c.first_name} ${c.last_name}`, sub: String(c.company_name ?? c.title ?? "contact"), entity: "contact" as const, id: Number(c.id) })),
        ...((results.companies as Row[]) ?? []).map((c) => ({ label: String(c.name), sub: String(c.industry ?? "company"), entity: "company" as const, id: Number(c.id) })),
        ...((results.deals as Row[]) ?? []).map((d) => ({ label: String(d.title), sub: `${d.stage} deal`, entity: "deal" as const, id: Number(d.id) })),
      ].slice(0, 8)
    : [];
  return (
    <div className="cmd-backdrop" onClick={() => setOpen(false)}>
      <div className="cmd" onClick={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={q}
          placeholder="Ask Duet to do something, or search records…"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && q.trim()) {
              setOpen(false);
              void ask(q.trim());
            }
          }}
        />
        <div className="cmd-list">
          {q.trim() && (
            <button
              className="cmd-item primary"
              onClick={() => {
                setOpen(false);
                void ask(q.trim());
              }}
            >
              ✦ Ask Duet: “{q.trim()}” <kbd>↵</kbd>
            </button>
          )}
          {hits.map((h) => (
            <button
              key={`${h.entity}-${h.id}`}
              className="cmd-item"
              onClick={() => {
                setOpen(false);
                openRecord(h.entity, h.id);
              }}
            >
              <span>{h.label}</span>
              <span className="muted small">{h.sub}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={cx("toast", `tone-${t.tone}`)}>
          <span>{t.text}</span>
          {t.action && (
            <button
              className="btn btn-ghost small"
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="toast-x" onClick={() => dismissToast(t.id)} aria-label="Dismiss">✕</button>
        </div>
      ))}
    </div>
  );
}

function Main() {
  const { route } = useApp();
  if (route.view === "chat" && route.id) {
    return (
      <div className="chat-layout">
        <Chat key={route.id} conversationId={route.id} />
        <DuetPanel conversationId={route.id} />
      </div>
    );
  }
  const view = (() => {
    switch (route.view) {
      case "pipeline":
        return <Pipeline />;
      case "contacts":
        return <Contacts />;
      case "companies":
        return <Companies />;
      case "tasks":
        return <Tasks />;
      case "inbox":
        return <Inbox />;
      case "autopilot":
        return <Autopilot />;
      case "activity":
        return <Activity />;
      case "settings":
        return <Settings />;
      default:
        return <Home />;
    }
  })();
  return (
    <div className="scroll-main">
      <div className="topbar">
        <CommandBar />
      </div>
      {view}
    </div>
  );
}

export function App() {
  return (
    <AppProvider>
      <div className="app">
        <Sidebar />
        <main className="main">
          <Main />
        </main>
        <RecordDrawer />
        <Toasts />
      </div>
    </AppProvider>
  );
}
