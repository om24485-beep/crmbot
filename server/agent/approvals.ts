/**
 * Human-in-the-loop approvals. A tool call that needs approval parks the agent
 * loop on a promise; the user resolves it from the UI (or the run is stopped).
 */
import type { Approval } from "../../shared/events";
import { all, get, now, run } from "../db";
import { bus } from "../bus";

export interface Decision {
  approved: boolean;
  note?: string;
}

const waiters = new Map<number, (d: Decision) => void>();

function toApproval(row: Record<string, unknown>): Approval {
  return {
    id: Number(row.id),
    conversationId: String(row.conversation_id),
    toolUseId: String(row.tool_use_id),
    toolName: String(row.tool_name),
    input: JSON.parse(String(row.input)) as Record<string, unknown>,
    reason: String(row.reason),
    status: row.status as Approval["status"],
    createdAt: String(row.created_at),
    decidedAt: (row.decided_at as string | null) ?? null,
    note: (row.note as string | null) ?? null,
  };
}

export function getApproval(id: number): Approval | undefined {
  const row = get(`SELECT * FROM approvals WHERE id = ?`, id);
  return row ? toApproval(row) : undefined;
}

export function listApprovals(status?: Approval["status"]): Approval[] {
  const rows = status
    ? all(`SELECT * FROM approvals WHERE status = ? ORDER BY id DESC LIMIT 200`, status)
    : all(`SELECT * FROM approvals ORDER BY id DESC LIMIT 200`);
  return rows.map(toApproval);
}

export function requestApproval(
  req: { conversationId: string; toolUseId: string; toolName: string; input: unknown; reason: string },
  signal: AbortSignal,
): Promise<Decision> {
  const { lastInsertRowid: id } = run(
    `INSERT INTO approvals (conversation_id, tool_use_id, tool_name, input, reason, status, created_at)
     VALUES (?,?,?,?,?, 'pending', ?)`,
    req.conversationId,
    req.toolUseId,
    req.toolName,
    JSON.stringify(req.input ?? {}),
    req.reason,
    now(),
  );
  bus.publish({ type: "approval_requested", approval: getApproval(id)! });
  return new Promise<Decision>((resolve) => {
    const onAbort = () => decide(id, { approved: false, note: "Run stopped before a decision was made" });
    waiters.set(id, (d) => {
      signal.removeEventListener("abort", onAbort);
      resolve(d);
    });
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function decide(id: number, decision: Decision): Approval {
  const existing = getApproval(id);
  if (!existing) throw new Error(`approval ${id} not found`);
  if (existing.status !== "pending") throw new Error(`approval ${id} is already ${existing.status}`);
  run(
    `UPDATE approvals SET status = ?, note = ?, decided_at = ? WHERE id = ?`,
    decision.approved ? "approved" : "denied",
    decision.note ?? null,
    now(),
    id,
  );
  const updated = getApproval(id)!;
  bus.publish({ type: "approval_resolved", approval: updated });
  const waiter = waiters.get(id);
  waiters.delete(id);
  waiter?.(decision);
  return updated;
}

/** After a restart nothing is waiting on old approvals: close them out. */
export function expireOrphanedApprovals(): number {
  return run(
    `UPDATE approvals SET status = 'denied', note = 'Expired: the server restarted', decided_at = ? WHERE status = 'pending'`,
    now(),
  ).changes;
}
