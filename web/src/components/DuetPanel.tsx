import { useEffect, useState } from "react";
import { api, type AuditEntry } from "../lib/api";
import { useApp } from "../lib/app-context";
import { useDataVersion, useEvents } from "../lib/events";
import { cx, relativeTime } from "../lib/format";

interface Frame {
  data: string;
  mediaType: string;
  caption: string;
  url?: string;
  at: number;
}

function ComputerView({ conversationId }: { conversationId: string }) {
  const [frames, setFrames] = useState<Frame[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    setFrames([]);
    setSelected(null);
    setRunning(false);
    api
      .get<{ status?: string }>(`/api/conversations/${conversationId}`)
      .then((c) => setRunning(c.status === "running"))
      .catch(() => {});
    api
      .get<Omit<Frame, "at"> | null>(`/api/conversations/${conversationId}/screen`)
      .then((f) => f && setFrames((fs) => (fs.length ? fs : [{ ...f, at: Date.now() }])))
      .catch(() => {});
  }, [conversationId]);

  useEvents((e) => {
    if (!("conversationId" in e) || e.conversationId !== conversationId) return;
    if (e.type === "run_started") setRunning(true);
    if (e.type === "run_finished" || e.type === "run_error") setRunning(false);
    if (e.type !== "screenshot") return;
    setFrames((fs) => [...fs.slice(-39), { data: e.data, mediaType: e.mediaType, caption: e.caption, url: e.url, at: Date.now() }]);
    setSelected(null);
  });

  const current = selected !== null ? frames[selected] : frames[frames.length - 1];
  if (!current) {
    return (
      <div className="panel-empty">
        <div className="panel-empty-icon">🖥️</div>
        <p>Duet's screen appears here live when it uses the computer — opening pages, clicking, typing.</p>
        <p className="muted small">Try: “Log in to the partner portal and import the new leads.”</p>
      </div>
    );
  }
  return (
    <div className="computer">
      <div className="screen">
        <div className="screen-bar">
          <span className="dots"><i /><i /><i /></span>
          <span className="screen-url">{current.url ?? ""}</span>
          {selected === null && running && <span className="live-dot">LIVE</span>}
        </div>
        <img src={`data:${current.mediaType};base64,${current.data}`} alt={current.caption} />
      </div>
      <div className="screen-caption">
        <strong>{current.caption}</strong> <span className="muted">· {relativeTime(new Date(current.at).toISOString())}</span>
      </div>
      {frames.length > 1 && (
        <div className="filmstrip">
          {frames.map((f, i) => (
            <button
              key={f.at + i}
              className={cx("film", (selected ?? frames.length - 1) === i && "active")}
              onClick={() => setSelected(i === frames.length - 1 ? null : i)}
              title={f.caption}
            >
              <img src={`data:${f.mediaType};base64,${f.data}`} alt={f.caption} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AuditList({ conversationId, limit = 100 }: { conversationId?: string; limit?: number }) {
  const { toast } = useApp();
  const v = useDataVersion();
  const [rows, setRows] = useState<AuditEntry[]>([]);
  useEffect(() => {
    const q = conversationId ? `?conversation_id=${conversationId}&limit=${limit}` : `?limit=${limit}`;
    api.get<AuditEntry[]>(`/api/audit${q}`).then(setRows).catch(() => setRows([]));
  }, [conversationId, limit, v]);
  if (rows.length === 0) {
    return <div className="panel-empty"><p>{conversationId ? "Changes Duet makes in this conversation show up here, each one undoable." : "No changes yet."}</p></div>;
  }
  return (
    <ul className="audit">
      {rows.map((r) => (
        <li key={r.id} className={cx(r.undone_at && "undone")}>
          <span className={cx("audit-dot", `a-${r.action}`)} />
          <div className="audit-main">
            <div>{r.summary}</div>
            <div className="muted small">
              {r.actor === "agent" ? "✦ Duet" : "You"} · {relativeTime(r.created_at)}
              {r.undone_at && " · undone"}
            </div>
          </div>
          {!r.undone_at && (
            <button
              className="btn btn-ghost small"
              onClick={async () => {
                try {
                  const res = await api.post<{ summary: string }>(`/api/audit/${r.id}/undo`);
                  toast(res.summary, "info");
                } catch (err) {
                  toast((err as Error).message, "danger");
                }
              }}
            >
              Undo
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function DuetPanel({ conversationId }: { conversationId: string }) {
  const [tab, setTab] = useState<"computer" | "changes">("computer");
  const [newFrame, setNewFrame] = useState(false);
  useEvents((e) => {
    if (e.type === "screenshot" && e.conversationId === conversationId && tab !== "computer") setNewFrame(true);
  });
  return (
    <aside className="duet-panel">
      <div className="tabs">
        <button className={cx(tab === "computer" && "active")} onClick={() => { setTab("computer"); setNewFrame(false); }}>
          Computer {newFrame && <span className="dot" />}
        </button>
        <button className={cx(tab === "changes" && "active")} onClick={() => setTab("changes")}>
          Changes
        </button>
      </div>
      <div className="panel-body">
        {tab === "computer" ? <ComputerView conversationId={conversationId} /> : <AuditList conversationId={conversationId} />}
      </div>
    </aside>
  );
}
