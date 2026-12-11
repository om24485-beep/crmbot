/**
 * CRM data access. Every mutation goes through `audited()` so the user can see
 * (and undo) exactly what the agent or a UI action changed.
 */
import { all, get, now, readonlyDb, run, tx, type Row, type SqlParam } from "../db";
import { dataChanged } from "../bus";

export type Actor = { actor: "user" | "agent"; conversationId?: string | null };
export const USER: Actor = { actor: "user" };

export const STAGES = ["lead", "qualified", "proposal", "negotiation", "won", "lost"] as const;
export type Stage = (typeof STAGES)[number];
export const OPEN_STAGES: Stage[] = ["lead", "qualified", "proposal", "negotiation"];
export const STAGE_PROBABILITY: Record<Stage, number> = {
  lead: 10,
  qualified: 25,
  proposal: 50,
  negotiation: 75,
  won: 100,
  lost: 0,
};
export const CONTACT_STATUSES = ["lead", "prospect", "customer", "churned"] as const;
export const ACTIVITY_TYPES = ["note", "email", "call", "meeting", "task"] as const;

export const ENTITY_TABLES = {
  contact: "contacts",
  company: "companies",
  deal: "deals",
  activity: "activities",
} as const;
export type Entity = keyof typeof ENTITY_TABLES;

/** Columns that callers may set, per entity. Anything else is rejected. */
const WRITABLE: Record<Entity, readonly string[]> = {
  contact: [
    "first_name",
    "last_name",
    "email",
    "phone",
    "title",
    "company_id",
    "status",
    "score",
    "tags",
    "source",
    "owner",
    "last_contacted_at",
    "notes",
  ],
  company: ["name", "domain", "industry", "size", "city", "notes"],
  deal: [
    "title",
    "company_id",
    "contact_id",
    "value",
    "currency",
    "stage",
    "probability",
    "close_date",
    "owner",
    "next_step",
  ],
  activity: ["type", "subject", "body", "contact_id", "company_id", "deal_id", "due_at", "completed_at"],
};

export class NotFoundError extends Error {}
export class ValidationError extends Error {}

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString();
}

function toParam(v: unknown): SqlParam {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string" || typeof v === "bigint") return v;
  if (Array.isArray(v) || typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function parseRow<T extends Row>(row: T | undefined): T | undefined {
  if (!row) return row;
  if (typeof row.tags === "string") {
    try {
      (row as Row).tags = JSON.parse(row.tags as string);
    } catch {
      (row as Row).tags = [];
    }
  }
  return row;
}

export function snapshot(entity: Entity, id: number): Row | undefined {
  return get(`SELECT * FROM ${ENTITY_TABLES[entity]} WHERE id = ?`, id);
}

function recordAudit(
  entity: Entity,
  id: number,
  action: "create" | "update" | "delete",
  before: Row | undefined,
  after: Row | undefined,
  who: Actor,
  summary: string,
): void {
  run(
    `INSERT INTO audit_log (entity, entity_id, action, before, after, actor, conversation_id, summary, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    entity,
    id,
    action,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
    who.actor,
    who.conversationId ?? null,
    summary,
    now(),
  );
}

function label(entity: Entity, row: Row | undefined): string {
  if (!row) return `${entity}`;
  switch (entity) {
    case "contact":
      return `${row.first_name} ${row.last_name}`.trim();
    case "company":
      return String(row.name);
    case "deal":
      return String(row.title);
    case "activity":
      return String(row.subject);
  }
}

function pickWritable(entity: Entity, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (!WRITABLE[entity].includes(k)) throw new ValidationError(`Field '${k}' cannot be set on ${entity}`);
    out[k] = v;
  }
  return out;
}

function assertRefs(fields: Record<string, unknown>): void {
  const refs: [string, Entity][] = [
    ["company_id", "company"],
    ["contact_id", "contact"],
    ["deal_id", "deal"],
  ];
  for (const [field, entity] of refs) {
    const v = fields[field];
    if (v !== undefined && v !== null && !snapshot(entity, Number(v))) {
      throw new ValidationError(`${field} ${v} does not exist`);
    }
  }
}

export function insertRecord(entity: Entity, fields: Record<string, unknown>, who: Actor): Row {
  const clean = pickWritable(entity, fields);
  assertRefs(clean);
  const ts = now();
  const cols = Object.keys(clean);
  const extra: Record<string, string> = { created_at: ts };
  if (entity !== "activity") extra.updated_at = ts;
  if (entity === "deal") extra.stage_changed_at = ts;
  const allCols = [...cols, ...Object.keys(extra)];
  const values = [...cols.map((c) => toParam(clean[c])), ...Object.values(extra)];
  if (entity === "activity" && !("actor" in clean)) {
    allCols.push("actor");
    values.push(who.actor);
  }
  const { lastInsertRowid } = run(
    `INSERT INTO ${ENTITY_TABLES[entity]} (${allCols.join(",")}) VALUES (${allCols.map(() => "?").join(",")})`,
    ...values,
  );
  const after = snapshot(entity, lastInsertRowid)!;
  recordAudit(entity, lastInsertRowid, "create", undefined, after, who, `Created ${entity} “${label(entity, after)}”`);
  dataChanged(entity);
  return parseRow(after)!;
}

export function updateRecord(entity: Entity, id: number, patch: Record<string, unknown>, who: Actor): Row {
  const before = snapshot(entity, id);
  if (!before) throw new NotFoundError(`${entity} ${id} not found`);
  const clean = pickWritable(entity, patch);
  assertRefs(clean);
  const cols = Object.keys(clean);
  if (cols.length === 0) return parseRow({ ...before })!;
  const sets = cols.map((c) => `${c} = ?`);
  const values = cols.map((c) => toParam(clean[c]));
  if (entity !== "activity") {
    sets.push("updated_at = ?");
    values.push(now());
  }
  if (entity === "deal" && clean.stage !== undefined && clean.stage !== before.stage) {
    sets.push("stage_changed_at = ?");
    values.push(now());
  }
  run(`UPDATE ${ENTITY_TABLES[entity]} SET ${sets.join(", ")} WHERE id = ?`, ...values, id);
  const after = snapshot(entity, id)!;
  const changed = cols.filter((c) => JSON.stringify(before[c]) !== JSON.stringify(after[c]));
  recordAudit(
    entity,
    id,
    "update",
    before,
    after,
    who,
    `Updated ${entity} “${label(entity, after)}”${changed.length ? ` (${changed.join(", ")})` : ""}`,
  );
  dataChanged(entity);
  return parseRow(after)!;
}

export function deleteRecord(entity: Entity, id: number, who: Actor): Row {
  const before = snapshot(entity, id);
  if (!before) throw new NotFoundError(`${entity} ${id} not found`);
  run(`DELETE FROM ${ENTITY_TABLES[entity]} WHERE id = ?`, id);
  recordAudit(entity, id, "delete", before, undefined, who, `Deleted ${entity} “${label(entity, before)}”`);
  dataChanged(entity);
  return parseRow(before)!;
}

// ---------------------------------------------------------------- audit / undo

export interface AuditEntry {
  id: number;
  entity: Entity;
  entity_id: number;
  action: "create" | "update" | "delete";
  actor: string;
  conversation_id: string | null;
  summary: string;
  created_at: string;
  undone_at: string | null;
}

export function listAudit(opts: { limit?: number; conversationId?: string } = {}): AuditEntry[] {
  const limit = Math.min(opts.limit ?? 50, 500);
  if (opts.conversationId) {
    return all<AuditEntry>(
      `SELECT id, entity, entity_id, action, actor, conversation_id, summary, created_at, undone_at
       FROM audit_log WHERE conversation_id = ? ORDER BY id DESC LIMIT ?`,
      opts.conversationId,
      limit,
    );
  }
  return all<AuditEntry>(
    `SELECT id, entity, entity_id, action, actor, conversation_id, summary, created_at, undone_at
     FROM audit_log ORDER BY id DESC LIMIT ?`,
    limit,
  );
}

export function undoAudit(auditId: number): { summary: string } {
  const entry = get<Row>(`SELECT * FROM audit_log WHERE id = ?`, auditId);
  if (!entry) throw new NotFoundError(`audit entry ${auditId} not found`);
  if (entry.undone_at) throw new ValidationError("This change was already undone");
  const entity = entry.entity as Entity;
  const table = ENTITY_TABLES[entity];
  const id = Number(entry.entity_id);
  const before = entry.before ? (JSON.parse(String(entry.before)) as Row) : undefined;
  return tx(() => {
    const later = get<Row>(
      `SELECT id FROM audit_log WHERE entity = ? AND entity_id = ? AND id > ? AND undone_at IS NULL LIMIT 1`,
      entity,
      id,
      auditId,
    );
    if (later) throw new ValidationError("A later change to this record exists; undo that one first");
    if (entry.action === "create") {
      run(`DELETE FROM ${table} WHERE id = ?`, id);
    } else if (entry.action === "update" && before) {
      const cols = Object.keys(before).filter((c) => c !== "id");
      run(
        `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
        ...cols.map((c) => toParam(before[c])),
        id,
      );
    } else if (entry.action === "delete" && before) {
      const cols = Object.keys(before);
      // Drop references to rows that no longer exist so the restore cannot fail on a foreign key.
      for (const [field, ref] of [
        ["company_id", "company"],
        ["contact_id", "contact"],
        ["deal_id", "deal"],
      ] as const) {
        if (before[field] != null && !snapshot(ref, Number(before[field]))) before[field] = null;
      }
      run(
        `INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
        ...cols.map((c) => toParam(before[c])),
      );
    }
    run(`UPDATE audit_log SET undone_at = ? WHERE id = ?`, now(), auditId);
    dataChanged(entity);
    return { summary: `Undid: ${entry.summary}` };
  });
}

// ---------------------------------------------------------------- companies

export function listCompanies(opts: { query?: string; industry?: string; limit?: number } = {}): Row[] {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (opts.query) {
    where.push("(c.name LIKE ? OR c.domain LIKE ?)");
    params.push(`%${opts.query}%`, `%${opts.query}%`);
  }
  if (opts.industry) {
    where.push("c.industry LIKE ?");
    params.push(`%${opts.industry}%`);
  }
  params.push(Math.min(opts.limit ?? 50, 500));
  return all(
    `SELECT c.*,
       (SELECT COUNT(*) FROM contacts WHERE company_id = c.id) AS contact_count,
       (SELECT COUNT(*) FROM deals WHERE company_id = c.id AND stage NOT IN ('won','lost')) AS open_deals,
       (SELECT COALESCE(SUM(value),0) FROM deals WHERE company_id = c.id AND stage NOT IN ('won','lost')) AS open_value,
       (SELECT COALESCE(SUM(value),0) FROM deals WHERE company_id = c.id AND stage = 'won') AS won_value
     FROM companies c ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY c.name LIMIT ?`,
    ...params,
  );
}

export function getCompany(id: number): Row {
  const company = get(`SELECT * FROM companies WHERE id = ?`, id);
  if (!company) throw new NotFoundError(`company ${id} not found`);
  return {
    ...company,
    contacts: all(`SELECT * FROM contacts WHERE company_id = ? ORDER BY last_name`, id).map((r) => parseRow(r)),
    deals: all(`SELECT * FROM deals WHERE company_id = ? ORDER BY updated_at DESC`, id),
    activities: all(`SELECT * FROM activities WHERE company_id = ? ORDER BY created_at DESC LIMIT 25`, id),
  };
}

// ---------------------------------------------------------------- contacts

export interface ContactFilter {
  query?: string;
  status?: string;
  company_id?: number;
  tag?: string;
  min_score?: number;
  not_contacted_days?: number;
  sort?: "score" | "recent" | "name" | "last_contacted";
  limit?: number;
}

export function listContacts(f: ContactFilter = {}): Row[] {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (f.query) {
    where.push(
      "(ct.first_name || ' ' || ct.last_name LIKE ? OR ct.email LIKE ? OR ct.title LIKE ? OR co.name LIKE ?)",
    );
    const q = `%${f.query}%`;
    params.push(q, q, q, q);
  }
  if (f.status) {
    where.push("ct.status = ?");
    params.push(f.status);
  }
  if (f.company_id) {
    where.push("ct.company_id = ?");
    params.push(f.company_id);
  }
  if (f.tag) {
    where.push("EXISTS (SELECT 1 FROM json_each(ct.tags) WHERE value = ?)");
    params.push(f.tag);
  }
  if (f.min_score !== undefined) {
    where.push("ct.score >= ?");
    params.push(f.min_score);
  }
  if (f.not_contacted_days !== undefined) {
    where.push("(ct.last_contacted_at IS NULL OR ct.last_contacted_at < ?)");
    params.push(daysAgo(f.not_contacted_days));
  }
  const order = {
    score: "ct.score DESC",
    recent: "ct.created_at DESC",
    name: "ct.last_name, ct.first_name",
    last_contacted: "ct.last_contacted_at IS NULL DESC, ct.last_contacted_at ASC",
  }[f.sort ?? "name"];
  params.push(Math.min(f.limit ?? 50, 500));
  return all(
    `SELECT ct.*, co.name AS company_name
     FROM contacts ct LEFT JOIN companies co ON co.id = ct.company_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY ${order} LIMIT ?`,
    ...params,
  ).map((r) => parseRow(r)!);
}

export function getContact(id: number): Row {
  const contact = parseRow(
    get(
      `SELECT ct.*, co.name AS company_name FROM contacts ct LEFT JOIN companies co ON co.id = ct.company_id WHERE ct.id = ?`,
      id,
    ),
  );
  if (!contact) throw new NotFoundError(`contact ${id} not found`);
  return {
    ...contact,
    deals: all(`SELECT * FROM deals WHERE contact_id = ? ORDER BY updated_at DESC`, id),
    activities: all(`SELECT * FROM activities WHERE contact_id = ? ORDER BY created_at DESC LIMIT 25`, id),
    open_tasks: all(
      `SELECT * FROM activities WHERE contact_id = ? AND type = 'task' AND completed_at IS NULL ORDER BY due_at`,
      id,
    ),
    emails: all(`SELECT * FROM outbox WHERE contact_id = ? ORDER BY created_at DESC LIMIT 10`, id),
  };
}

export function findContactByEmail(email: string): Row | undefined {
  return parseRow(get(`SELECT * FROM contacts WHERE lower(email) = lower(?)`, email));
}

// ---------------------------------------------------------------- deals

export interface DealFilter {
  id?: number;
  stage?: string;
  open_only?: boolean;
  owner?: string;
  company_id?: number;
  contact_id?: number;
  stale_days?: number;
  min_value?: number;
  closing_within_days?: number;
  query?: string;
  limit?: number;
}

export function listDeals(f: DealFilter = {}): Row[] {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (f.id !== undefined) {
    where.push("d.id = ?");
    params.push(f.id);
  }
  if (f.stage) {
    where.push("d.stage = ?");
    params.push(f.stage);
  }
  if (f.open_only) where.push("d.stage NOT IN ('won','lost')");
  if (f.owner) {
    where.push("d.owner LIKE ?");
    params.push(`%${f.owner}%`);
  }
  if (f.company_id) {
    where.push("d.company_id = ?");
    params.push(f.company_id);
  }
  if (f.contact_id) {
    where.push("d.contact_id = ?");
    params.push(f.contact_id);
  }
  if (f.min_value !== undefined) {
    where.push("d.value >= ?");
    params.push(f.min_value);
  }
  if (f.query) {
    where.push("(d.title LIKE ? OR co.name LIKE ?)");
    params.push(`%${f.query}%`, `%${f.query}%`);
  }
  if (f.closing_within_days !== undefined) {
    where.push("d.close_date IS NOT NULL AND d.close_date <= ? AND d.stage NOT IN ('won','lost')");
    params.push(new Date(Date.now() + f.closing_within_days * 86_400_000).toISOString().slice(0, 10));
  }
  if (f.stale_days !== undefined) {
    where.push(`d.stage NOT IN ('won','lost') AND COALESCE(
        (SELECT MAX(a.created_at) FROM activities a WHERE a.deal_id = d.id), d.stage_changed_at) < ?`);
    params.push(daysAgo(f.stale_days));
  }
  params.push(Math.min(f.limit ?? 100, 500));
  return all(
    `SELECT d.*, co.name AS company_name,
       TRIM(COALESCE(ct.first_name,'') || ' ' || COALESCE(ct.last_name,'')) AS contact_name,
       ct.email AS contact_email,
       COALESCE((SELECT MAX(a.created_at) FROM activities a WHERE a.deal_id = d.id), d.stage_changed_at) AS last_activity_at
     FROM deals d
     LEFT JOIN companies co ON co.id = d.company_id
     LEFT JOIN contacts ct ON ct.id = d.contact_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY d.value DESC LIMIT ?`,
    ...params,
  );
}

export function getDeal(id: number): Row {
  const deal = listDeals({ id, limit: 1 })[0];
  if (!deal) throw new NotFoundError(`deal ${id} not found`);
  return {
    ...deal,
    activities: all(`SELECT * FROM activities WHERE deal_id = ? ORDER BY created_at DESC LIMIT 25`, id),
  };
}

export function updateDeal(id: number, patch: Record<string, unknown>, who: Actor): Row {
  const next = { ...patch };
  if (typeof next.stage === "string" && next.probability === undefined) {
    next.probability = STAGE_PROBABILITY[next.stage as Stage];
  }
  return updateRecord("deal", id, next, who);
}

export function createDeal(fields: Record<string, unknown>, who: Actor): Row {
  const stage = (fields.stage as Stage | undefined) ?? "lead";
  return insertRecord(
    "deal",
    { ...fields, stage, probability: fields.probability ?? STAGE_PROBABILITY[stage] },
    who,
  );
}

// ---------------------------------------------------------------- activities & tasks

export function logActivity(fields: Record<string, unknown>, who: Actor): Row {
  const row = insertRecord("activity", fields, who);
  const contactId = fields.contact_id as number | undefined;
  if (contactId && ["email", "call", "meeting"].includes(String(fields.type))) {
    // Touching a contact is not an "edit" worth an undo entry of its own.
    run(`UPDATE contacts SET last_contacted_at = ? WHERE id = ?`, now(), contactId);
  }
  return row;
}

export function listTasks(opts: { status?: "open" | "overdue" | "done" | "all"; due_within_days?: number; contact_id?: number; limit?: number } = {}): Row[] {
  const where = ["a.type = 'task'"];
  const params: SqlParam[] = [];
  const status = opts.status ?? "open";
  if (status === "open") where.push("a.completed_at IS NULL");
  if (status === "done") where.push("a.completed_at IS NOT NULL");
  if (status === "overdue") {
    where.push("a.completed_at IS NULL AND a.due_at IS NOT NULL AND a.due_at < ?");
    params.push(now());
  }
  if (opts.due_within_days !== undefined) {
    where.push("a.due_at IS NOT NULL AND a.due_at <= ?");
    params.push(new Date(Date.now() + opts.due_within_days * 86_400_000).toISOString());
  }
  if (opts.contact_id) {
    where.push("a.contact_id = ?");
    params.push(opts.contact_id);
  }
  params.push(Math.min(opts.limit ?? 100, 500));
  return all(
    `SELECT a.*, TRIM(COALESCE(ct.first_name,'') || ' ' || COALESCE(ct.last_name,'')) AS contact_name,
       d.title AS deal_title, co.name AS company_name
     FROM activities a
     LEFT JOIN contacts ct ON ct.id = a.contact_id
     LEFT JOIN deals d ON d.id = a.deal_id
     LEFT JOIN companies co ON co.id = a.company_id
     WHERE ${where.join(" AND ")}
     ORDER BY a.completed_at IS NOT NULL, a.due_at IS NULL, a.due_at LIMIT ?`,
    ...params,
  );
}

export function completeTask(id: number, who: Actor): Row {
  const task = snapshot("activity", id);
  if (!task || task.type !== "task") throw new NotFoundError(`task ${id} not found`);
  return updateRecord("activity", id, { completed_at: now() }, who);
}

// ---------------------------------------------------------------- email outbox

export function draftEmail(
  fields: { contact_id?: number | null; deal_id?: number | null; to: string; subject: string; body: string },
  who: Actor,
): Row {
  if (fields.contact_id && !snapshot("contact", fields.contact_id)) {
    throw new ValidationError(`contact ${fields.contact_id} does not exist`);
  }
  if (fields.deal_id && !snapshot("deal", fields.deal_id)) {
    throw new ValidationError(`deal ${fields.deal_id} does not exist`);
  }
  const { lastInsertRowid } = run(
    `INSERT INTO outbox (contact_id, deal_id, to_email, subject, body, status, conversation_id, created_at)
     VALUES (?,?,?,?,?, 'draft', ?, ?)`,
    fields.contact_id ?? null,
    fields.deal_id ?? null,
    fields.to,
    fields.subject,
    fields.body,
    who.conversationId ?? null,
    now(),
  );
  dataChanged("outbox");
  return get(`SELECT * FROM outbox WHERE id = ?`, lastInsertRowid)!;
}

export function updateDraft(id: number, patch: { subject?: string; body?: string; to?: string }): Row {
  const draft = get(`SELECT * FROM outbox WHERE id = ?`, id);
  if (!draft) throw new NotFoundError(`draft ${id} not found`);
  if (draft.status !== "draft") throw new ValidationError(`email ${id} is already ${draft.status}`);
  run(
    `UPDATE outbox SET subject = ?, body = ?, to_email = ? WHERE id = ?`,
    patch.subject ?? String(draft.subject),
    patch.body ?? String(draft.body),
    patch.to ?? String(draft.to_email),
    id,
  );
  dataChanged("outbox");
  return get(`SELECT * FROM outbox WHERE id = ?`, id)!;
}

/**
 * "Sends" an email: marks it sent and logs it on the timeline. Delivery is
 * simulated; wire an SMTP/ESP client here to deliver for real.
 */
export function sendEmail(id: number, who: Actor): Row {
  const draft = get(`SELECT * FROM outbox WHERE id = ?`, id);
  if (!draft) throw new NotFoundError(`email ${id} not found`);
  if (draft.status !== "draft") throw new ValidationError(`email ${id} is already ${draft.status}`);
  return tx(() => {
    run(`UPDATE outbox SET status = 'sent', sent_at = ? WHERE id = ?`, now(), id);
    const contact = draft.contact_id ? snapshot("contact", Number(draft.contact_id)) : undefined;
    logActivity(
      {
        type: "email",
        subject: String(draft.subject),
        body: String(draft.body),
        contact_id: draft.contact_id ?? undefined,
        deal_id: draft.deal_id ?? undefined,
        company_id: contact?.company_id ?? undefined,
      },
      who,
    );
    dataChanged("outbox");
    return get(`SELECT * FROM outbox WHERE id = ?`, id)!;
  });
}

export function listOutbox(status?: string): Row[] {
  return status
    ? all(`SELECT * FROM outbox WHERE status = ? ORDER BY created_at DESC LIMIT 100`, status)
    : all(`SELECT * FROM outbox ORDER BY created_at DESC LIMIT 100`);
}

export function discardDraft(id: number): void {
  const r = run(`UPDATE outbox SET status = 'discarded' WHERE id = ? AND status = 'draft'`, id);
  if (!r.changes) throw new NotFoundError(`draft ${id} not found`);
  dataChanged("outbox");
}

// ---------------------------------------------------------------- analytics

export function pipelineSummary(): Row {
  const byStage = STAGES.map((stage) => {
    const r = get<{ n: number; total: number; weighted: number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(value),0) AS total, COALESCE(SUM(value * probability / 100.0),0) AS weighted
       FROM deals WHERE stage = ?`,
      stage,
    )!;
    return { stage, count: r.n, value: r.total, weighted_value: Math.round(r.weighted) };
  });
  const open = byStage.filter((s) => OPEN_STAGES.includes(s.stage as Stage));
  const won = byStage.find((s) => s.stage === "won")!;
  const lost = byStage.find((s) => s.stage === "lost")!;
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const wonThisMonth = get<{ v: number; n: number }>(
    `SELECT COALESCE(SUM(value),0) AS v, COUNT(*) AS n FROM deals WHERE stage = 'won' AND stage_changed_at >= ?`,
    monthStart.toISOString(),
  )!;
  const closed = won.count + lost.count;
  return {
    stages: byStage,
    open_deal_count: open.reduce((n, s) => n + s.count, 0),
    open_pipeline_value: open.reduce((n, s) => n + s.value, 0),
    weighted_pipeline_value: open.reduce((n, s) => n + s.weighted_value, 0),
    won_value_total: won.value,
    won_this_month: { value: wonThisMonth.v, count: wonThisMonth.n },
    win_rate_percent: closed ? Math.round((won.count / closed) * 100) : null,
    average_open_deal_size: open.reduce((n, s) => n + s.count, 0)
      ? Math.round(open.reduce((n, s) => n + s.value, 0) / open.reduce((n, s) => n + s.count, 0))
      : 0,
    stale_deals_14d: listDeals({ stale_days: 14 }).length,
    overdue_tasks: listTasks({ status: "overdue" }).length,
  };
}

/** Deterministic, model-free signals for the home screen. */
export function insights(): Row[] {
  const out: Row[] = [];
  for (const d of listDeals({ stale_days: 14, limit: 5 })) {
    const days = Math.floor((Date.now() - Date.parse(String(d.last_activity_at))) / 86_400_000);
    out.push({
      kind: "stale_deal",
      severity: Number(d.value) >= 50_000 ? "high" : "medium",
      title: `${d.title} has gone quiet`,
      detail: `No activity for ${days} days · ${d.stage} · $${Math.round(Number(d.value)).toLocaleString("en-US")}`,
      prompt: `Deal #${d.id} "${d.title}" has had no activity for ${days} days. Review it, draft a tailored follow-up email to the contact, and create a follow-up task.`,
      entity: "deal",
      id: d.id,
    });
  }
  for (const t of listTasks({ status: "overdue", limit: 5 })) {
    out.push({
      kind: "overdue_task",
      severity: "medium",
      title: `Overdue: ${t.subject}`,
      detail: `${t.contact_name || t.company_name || "No contact"} · due ${String(t.due_at).slice(0, 10)}`,
      prompt: `Task #${t.id} "${t.subject}" is overdue. Help me handle it: suggest the next action, and reschedule or complete it.`,
      entity: t.contact_id ? "contact" : null,
      id: t.contact_id ?? null,
    });
  }
  for (const c of listContacts({ status: "lead", min_score: 75, not_contacted_days: 7, sort: "score", limit: 4 })) {
    out.push({
      kind: "hot_lead",
      severity: "high",
      title: `Hot lead waiting: ${c.first_name} ${c.last_name}`,
      detail: `Score ${c.score} · ${c.title ?? ""}${c.company_name ? ` at ${c.company_name}` : ""} · not contacted recently`,
      prompt: `${c.first_name} ${c.last_name} (contact #${c.id}) is a hot lead (score ${c.score}) we haven't contacted recently. Research what we know, then draft a personalised first-touch email and create a call task.`,
      entity: "contact",
      id: c.id,
    });
  }
  for (const d of listDeals({ closing_within_days: 14, limit: 4 })) {
    out.push({
      kind: "closing_soon",
      severity: "medium",
      title: `Closing soon: ${d.title}`,
      detail: `Target close ${d.close_date} · ${d.stage} · $${Math.round(Number(d.value)).toLocaleString("en-US")}`,
      prompt: `Deal #${d.id} "${d.title}" is due to close on ${d.close_date}. Assess the risk and give me a close plan with concrete next steps.`,
      entity: "deal",
      id: d.id,
    });
  }
  const rank = { high: 0, medium: 1, low: 2 } as Record<string, number>;
  return out.sort((a, b) => rank[String(a.severity)] - rank[String(b.severity)]);
}

export function search(query: string, limit = 8): Row {
  return {
    contacts: listContacts({ query, limit }),
    companies: listCompanies({ query, limit }),
    deals: listDeals({ query, limit }),
  };
}

const FORBIDDEN_SQL = /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint|release)\b/i;

/** Read-only analytical SQL for the agent. */
export function runReadOnlySql(sql: string, maxRows = 200): { columns: string[]; rows: Row[]; truncated: boolean } {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(trimmed)) throw new ValidationError("Only SELECT / WITH queries are allowed");
  if (trimmed.includes(";")) throw new ValidationError("Only a single statement is allowed");
  if (FORBIDDEN_SQL.test(trimmed.replace(/'[^']*'/g, "''"))) {
    throw new ValidationError("Query contains a write or schema keyword");
  }
  const stmt = readonlyDb().prepare(trimmed);
  const rows: Row[] = [];
  let truncated = false;
  for (const row of stmt.iterate() as Iterable<Row>) {
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    rows.push(row);
  }
  const columns = rows[0] ? Object.keys(rows[0]) : stmt.columns().map((c) => c.name);
  return { columns, rows, truncated };
}

export const SCHEMA_DESCRIPTION = `Tables (SQLite):
- companies(id, name, domain, industry, size, city, notes, created_at, updated_at)
- contacts(id, first_name, last_name, email, phone, title, company_id→companies, status['lead','prospect','customer','churned'], score 0-100, tags JSON array, source, owner, last_contacted_at, notes, created_at, updated_at)
- deals(id, title, company_id, contact_id, value, currency, stage['lead','qualified','proposal','negotiation','won','lost'], probability 0-100, close_date YYYY-MM-DD, owner, next_step, stage_changed_at, created_at, updated_at)
- activities(id, type['note','email','call','meeting','task'], subject, body, contact_id, company_id, deal_id, due_at, completed_at, actor['user','agent'], created_at)
- outbox(id, contact_id, deal_id, to_email, subject, body, status['draft','sent','discarded'], created_at, sent_at)
Timestamps are ISO-8601 UTC strings.`;
