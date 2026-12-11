import { useEffect, useState } from "react";
import type { Approval } from "../../../shared/events";
import { api, type Row } from "../lib/api";
import { useApp } from "../lib/app-context";
import { cx, relativeTime } from "../lib/format";

const TITLES: Record<string, string> = {
  send_email: "Send email",
  delete_record: "Delete record",
};

export function ApprovalCard({ approval, showConversationLink = false }: { approval: Approval; showConversationLink?: boolean }) {
  const { toast, navigate } = useApp();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Row | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const draftId = approval.toolName === "send_email" ? Number(approval.input.draft_id) : null;

  useEffect(() => {
    if (!draftId) return;
    api
      .get<Row[]>("/api/outbox")
      .then((rows) => {
        const d = rows.find((r) => r.id === draftId) ?? null;
        setDraft(d);
        if (d) {
          setSubject(String(d.subject));
          setBody(String(d.body));
        }
      })
      .catch(() => setDraft(null));
  }, [draftId]);

  const decide = async (approved: boolean) => {
    setBusy(true);
    try {
      if (approved && draft && draft.status === "draft" && (subject !== draft.subject || body !== draft.body)) {
        await api.patch(`/api/outbox/${draftId}`, { subject, body });
      }
      await api.post(`/api/approvals/${approval.id}`, { approved, note: note.trim() || undefined });
    } catch (err) {
      toast((err as Error).message, "danger");
    } finally {
      setBusy(false);
    }
  };

  const pending = approval.status === "pending";
  return (
    <div className={cx("approval", !pending && "decided", approval.status)}>
      <div className="approval-head">
        <span className="approval-icon">{pending ? "⏸" : approval.status === "approved" ? "✓" : "✕"}</span>
        <div>
          <div className="approval-title">
            {pending ? "Duet needs your approval" : approval.status === "approved" ? "Approved" : "Denied"} ·{" "}
            {TITLES[approval.toolName] ?? (approval.toolName.includes("_") ? approval.toolName : `Computer: ${approval.toolName}`)}
          </div>
          <div className="muted small">
            {approval.reason} · {relativeTime(approval.createdAt)}
          </div>
        </div>
        {showConversationLink && (
          <button className="btn btn-ghost small" onClick={() => navigate(`/chat/${approval.conversationId}`)}>
            Open run →
          </button>
        )}
      </div>
      {draft && (
        <div className="approval-email">
          <div className="muted small">To {String(draft.to_email)}</div>
          <input value={subject} disabled={!pending} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" />
          <textarea value={body} disabled={!pending} rows={Math.min(12, body.split("\n").length + 1)} onChange={(e) => setBody(e.target.value)} aria-label="Body" />
        </div>
      )}
      {!draft && approval.toolName !== "send_email" && (
        <pre className="approval-input">{JSON.stringify(approval.input, null, 2)}</pre>
      )}
      {pending ? (
        <div className="approval-actions">
          <input className="note" placeholder="Optional note for Duet (e.g. why you denied)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn btn-danger-ghost" disabled={busy} onClick={() => void decide(false)}>Deny</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void decide(true)}>
            {approval.toolName === "send_email" ? "Approve & send" : "Approve"}
          </button>
        </div>
      ) : (
        approval.note && <div className="muted small">Note: {approval.note}</div>
      )}
    </div>
  );
}
