import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Approval, StoredMessage } from "../../../shared/events";
import type { UINode } from "../../../shared/ui";
import { api, type ConversationDetail } from "../lib/api";
import { ConversationContext, useApp } from "../lib/app-context";
import { useEvents } from "../lib/events";
import { cx } from "../lib/format";
import { ApprovalCard } from "./ApprovalCard";
import { GenUISurface, Markdown } from "./genui/Renderer";
import { ToolSteps, type ToolStep } from "./ToolSteps";

type Block = Record<string, unknown> & { type: string };

type Item =
  | { kind: "user"; key: string; text: string; interjection?: boolean }
  | { kind: "mission"; key: string; name: string; goal: string }
  | { kind: "note"; key: string; text: string }
  | { kind: "text"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string }
  | { kind: "steps"; key: string; steps: ToolStep[] }
  | { kind: "ui"; key: string; title?: string; layout?: UINode; state: "pending" | "ok" | "error"; error?: string };

const INTERJECTION = "[Message from the user while you were working]\n";

function resultOf(block: Block): NonNullable<ToolStep["result"]> {
  const content = block.content;
  const parts = typeof content === "string" ? [{ type: "text", text: content }] : ((content as Block[] | undefined) ?? []);
  return {
    isError: Boolean(block.is_error),
    text: parts.flatMap((p) => (p.type === "text" ? [String(p.text)] : [])).join("\n"),
    images: parts.flatMap((p) => {
      const src = p.source as { type?: string; data?: string; media_type?: string } | undefined;
      return p.type === "image" && src?.type === "base64" && src.data ? [{ data: src.data, mediaType: src.media_type ?? "image/png" }] : [];
    }),
  };
}

export function buildItems(messages: StoredMessage[], live: Record<string, string>): Item[] {
  const results = new Map<string, NonNullable<ToolStep["result"]>>();
  for (const m of messages) {
    if (m.role !== "user") continue;
    for (const b of m.content as Block[]) if (b.type === "tool_result") results.set(String(b.tool_use_id), resultOf(b));
  }
  const items: Item[] = [];
  let steps: ToolStep[] | null = null;
  const flush = () => {
    steps = null;
  };
  for (const m of messages) {
    const blocks = m.content as Block[];
    if (m.role === "user") {
      blocks.forEach((b, i) => {
        if (b.type !== "text") return;
        const text = String(b.text);
        const key = `${m.id}-${i}`;
        if (text.startsWith("Mission: ")) {
          const [first, ...rest] = text.split("\n");
          items.push({ kind: "mission", key, name: first.replace("Mission: ", ""), goal: rest.join("\n").trim() });
        } else if (text.startsWith("[System note")) {
          items.push({ kind: "note", key, text: text.replace(/^\[System note:\s*/, "").replace(/\]$/, "") });
        } else if (text.startsWith(INTERJECTION)) {
          flush();
          items.push({ kind: "user", key, text: text.slice(INTERJECTION.length), interjection: true });
        } else {
          flush();
          items.push({ kind: "user", key, text, interjection: blocks.some((x) => x.type === "tool_result") });
        }
      });
      continue;
    }
    blocks.forEach((b, i) => {
      const key = `${m.id}-${i}`;
      if (b.type === "thinking" && String(b.thinking ?? "").trim()) {
        items.push({ kind: "thinking", key, text: String(b.thinking) });
      } else if (b.type === "text" && String(b.text ?? "").trim()) {
        flush();
        items.push({ kind: "text", key, text: String(b.text) });
      } else if (b.type === "fallback") {
        const from = (b.from as { model?: string } | undefined)?.model;
        const to = (b.to as { model?: string } | undefined)?.model;
        items.push({ kind: "note", key, text: `${from ?? "The model"} declined; ${to ?? "a fallback model"} continued.` });
      } else if (b.type === "tool_use") {
        const id = String(b.id);
        const res = results.get(id);
        if (b.name === "render_ui") {
          flush();
          const input = (b.input ?? {}) as { title?: string; layout?: UINode };
          items.push({
            kind: "ui",
            key,
            title: input.title,
            layout: input.layout,
            state: res ? (res.isError ? "error" : "ok") : "pending",
            error: res?.isError ? res.text : undefined,
          });
          return;
        }
        if (!steps) {
          steps = [];
          items.push({ kind: "steps", key, steps });
        }
        steps.push({
          id,
          name: String(b.name),
          input: (b.input ?? {}) as Record<string, unknown>,
          computer: b.toolset_name === "computer",
          result: res,
          liveStatus: live[id],
        });
      }
    });
  }
  return items;
}

class Boundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(err: Error) {
    return { error: err.message };
  }
  render() {
    if (this.state.error) return <div className="callout tone-warning">This view could not be displayed ({this.state.error}).</div>;
    return this.props.children;
  }
}

function Composer({ running, onSend, onStop }: { running: boolean; onSend: (t: string) => Promise<void>; onStop: () => void }) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    await onSend(t);
  };
  return (
    <div className="composer">
      <textarea
        ref={ref}
        value={text}
        rows={Math.min(8, Math.max(1, text.split("\n").length))}
        placeholder={running ? "Steer Duet while it works — your message reaches it at the next step…" : "Ask Duet to analyse, update, draft, or go do something…"}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="composer-actions">
        {running && (
          <button className="btn btn-danger-ghost" onClick={onStop} title="Stop the agent">
            ■ Stop
          </button>
        )}
        <button className="btn btn-primary" disabled={!text.trim()} onClick={() => void send()}>
          {running ? "Steer" : "Send"}
        </button>
      </div>
    </div>
  );
}

export function Chat({ conversationId }: { conversationId: string }) {
  const { toast, health } = useApp();
  const [conv, setConv] = useState<ConversationDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [draft, setDraft] = useState({ text: "", thinking: "" });
  const [live, setLive] = useState<Record<string, string>>({});
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const load = useCallback(async () => {
    try {
      const c = await api.get<ConversationDetail>(`/api/conversations/${conversationId}`);
      setConv(c);
      setMissing(false);
    } catch {
      setMissing(true);
    }
    const pending = await api.get<Approval[]>("/api/approvals?status=pending").catch(() => []);
    setApprovals(pending.filter((a) => a.conversationId === conversationId));
  }, [conversationId]);

  useEffect(() => {
    setConv(null);
    setDraft({ text: "", thinking: "" });
    setLive({});
    setError(null);
    stick.current = true;
    void load();
  }, [load]);

  useEvents((e) => {
    if ("conversationId" in e && e.conversationId !== conversationId) return;
    switch (e.type) {
      case "message_appended":
        setConv((c) => (c && !c.messages.some((m) => m.id === e.message.id) ? { ...c, messages: [...c.messages, e.message] } : c));
        if (e.message.role === "assistant") setDraft({ text: "", thinking: "" });
        break;
      case "text_delta":
        setDraft((d) => ({ ...d, text: d.text + e.text }));
        break;
      case "thinking_delta":
        setDraft((d) => ({ ...d, thinking: d.thinking + e.text }));
        break;
      case "tool_call":
      case "tool_result":
        setLive((l) => ({ ...l, [e.toolUseId]: e.status }));
        break;
      case "run_started":
        setError(null);
        setConv((c) => (c ? { ...c, status: "running" } : c));
        break;
      case "run_finished":
        setDraft({ text: "", thinking: "" });
        setConv((c) => (c ? { ...c, status: "idle" } : c));
        if (e.stopReason === "refusal") setError("The model declined to continue this request.");
        break;
      case "run_error":
        setError(e.message);
        break;
      case "conversation_updated":
        if (e.conversation.id === conversationId) setConv((c) => (c ? { ...c, ...e.conversation } : c));
        break;
      case "approval_requested":
        if (e.approval.conversationId === conversationId) setApprovals((a) => [...a.filter((x) => x.id !== e.approval.id), e.approval]);
        break;
      case "approval_resolved":
        setApprovals((a) => a.filter((x) => x.id !== e.approval.id));
        break;
    }
  });

  const items = useMemo(() => {
    // Pending approvals are authoritative for "waiting", even if the live event was missed.
    const waiting = Object.fromEntries(approvals.map((a) => [a.toolUseId, "awaiting_approval"]));
    return buildItems(conv?.messages ?? [], { ...live, ...waiting });
  }, [conv?.messages, live, approvals]);
  const running = conv?.status === "running";

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, draft, approvals]);

  if (missing) return <div className="empty-state">This conversation no longer exists.</div>;
  if (!conv) return <div className="empty-state"><span className="spinner" /></div>;

  return (
    <ConversationContext.Provider value={conversationId}>
      <div className="chat">
        <header className="chat-head">
          <div className="chat-title">
            {conv.source === "mission" && <span className="badge tone-accent">mission</span>}
            <h2>{conv.title}</h2>
          </div>
          <div className="row gap-sm">
            {health && <span className={cx("badge", health.provider === "anthropic" ? "tone-success" : "tone-warning")} title={health.providerLabel}>{health.provider === "anthropic" ? health.model : "demo mode"}</span>}
            {running ? (
              <span className="working"><span className="pulse" /> Working</span>
            ) : (
              <span className="muted small">Idle</span>
            )}
          </div>
        </header>
        <div
          className="chat-scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
          }}
        >
          <div className="chat-inner">
            {items.map((it) => {
              switch (it.kind) {
                case "user":
                  return (
                    <div key={it.key} className="msg user">
                      {it.interjection && <div className="msg-tag">steered while working</div>}
                      <div className="bubble">{it.text}</div>
                    </div>
                  );
                case "mission":
                  return (
                    <div key={it.key} className="mission-card">
                      <div className="mission-kicker">✦ Autonomous mission</div>
                      <div className="mission-name">{it.name}</div>
                      <div className="muted">{it.goal}</div>
                    </div>
                  );
                case "note":
                  return <div key={it.key} className="sys-note">{it.text}</div>;
                case "thinking":
                  return (
                    <details key={it.key} className="thinking">
                      <summary>Reasoning</summary>
                      <Markdown text={it.text} />
                    </details>
                  );
                case "text":
                  return (
                    <div key={it.key} className="msg assistant">
                      <Markdown text={it.text} />
                    </div>
                  );
                case "steps":
                  return <ToolSteps key={it.key} steps={it.steps} onImage={setLightbox} />;
                case "ui":
                  if (it.state === "pending") return <div key={it.key} className="surface pending"><span className="spinner" /> Rendering view…</div>;
                  if (it.state === "error" || !it.layout) return <div key={it.key} className="sys-note">A view failed validation and was not shown{it.error ? `: ${it.error.slice(0, 160)}` : ""}.</div>;
                  return (
                    <Boundary key={it.key}>
                      <GenUISurface title={it.title} layout={it.layout} />
                    </Boundary>
                  );
              }
            })}
            {draft.thinking && running && (
              <details className="thinking live" open>
                <summary>Thinking…</summary>
                <Markdown text={draft.thinking} />
              </details>
            )}
            {draft.text && (
              <div className="msg assistant streaming">
                <Markdown text={draft.text} />
              </div>
            )}
            {running && !draft.text && !draft.thinking && (
              <div className="typing"><span /><span /><span /></div>
            )}
            {approvals.map((a) => <ApprovalCard key={a.id} approval={a} />)}
            {error && <div className="callout tone-danger"><strong>Run stopped</strong><div>{error}</div></div>}
          </div>
        </div>
        <Composer
          running={running}
          onSend={async (text) => {
            stick.current = true;
            try {
              const r = await api.post<{ queued: boolean }>(`/api/conversations/${conversationId}/messages`, { text });
              if (r.queued) toast("Duet will see this at its next step.", "info");
            } catch (err) {
              toast((err as Error).message, "danger");
            }
          }}
          onStop={() => void api.post(`/api/conversations/${conversationId}/stop`)}
        />
      </div>
      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="Screenshot" />
        </div>
      )}
    </ConversationContext.Provider>
  );
}
