import { beforeAll, describe, expect, it } from "vitest";
import { all, get, openDb } from "../server/db";
import { seedIfEmpty } from "../server/db/seed";
import * as crm from "../server/crm/repo";

const agent: crm.Actor = { actor: "agent", conversationId: null };

beforeAll(() => {
  openDb(":memory:");
  expect(seedIfEmpty()).toBe(true);
  expect(seedIfEmpty()).toBe(false);
});

describe("seed data", () => {
  it("has a realistic pipeline", () => {
    const s = crm.pipelineSummary();
    expect(Number(s.open_deal_count)).toBeGreaterThan(10);
    expect(Number(s.open_pipeline_value)).toBeGreaterThan(0);
    expect(crm.listDeals({ stale_days: 14 }).length).toBeGreaterThan(0);
    expect(crm.listTasks({ status: "overdue" }).length).toBeGreaterThan(0);
  });

  it("produces insights with actionable prompts", () => {
    const list = crm.insights();
    expect(list.length).toBeGreaterThan(3);
    for (const i of list) expect(typeof i.prompt).toBe("string");
  });
});

describe("writes, audit and undo", () => {
  it("moves a deal stage, sets probability, and can be undone", () => {
    const deal = crm.listDeals({ stage: "qualified" })[0];
    const id = Number(deal.id);
    const updated = crm.updateDeal(id, { stage: "negotiation" }, agent);
    expect(updated.stage).toBe("negotiation");
    expect(updated.probability).toBe(crm.STAGE_PROBABILITY.negotiation);

    const entry = crm.listAudit({ limit: 1 })[0];
    expect(entry.entity).toBe("deal");
    expect(entry.entity_id).toBe(id);
    expect(entry.actor).toBe("agent");

    crm.undoAudit(entry.id);
    const restored = crm.getDeal(id);
    expect(restored.stage).toBe("qualified");
    expect(restored.probability).toBe(deal.probability);
    expect(() => crm.undoAudit(entry.id)).toThrow();
  });

  it("refuses to undo a change that a later change built on", () => {
    const deal = crm.listDeals({ stage: "proposal" })[0];
    const id = Number(deal.id);
    crm.updateDeal(id, { value: 1234 }, agent);
    const first = crm.listAudit({ limit: 1 })[0];
    crm.updateDeal(id, { value: 5678 }, crm.USER);
    expect(() => crm.undoAudit(first.id)).toThrow(/later/i);
    const second = crm.listAudit({ limit: 1 })[0];
    crm.undoAudit(second.id);
    crm.undoAudit(first.id);
    expect(crm.getDeal(id).value).toBe(deal.value);
  });

  it("undoes a create by deleting, and a delete by restoring", () => {
    const c = crm.insertRecord("contact", { first_name: "Test", last_name: "Person", email: "t.person@example.test" }, agent);
    const created = crm.listAudit({ limit: 1 })[0];
    expect(created.action).toBe("create");
    crm.undoAudit(created.id);
    expect(() => crm.getContact(Number(c.id))).toThrow(crm.NotFoundError);

    const victim = crm.listContacts({ limit: 1 })[0];
    crm.deleteRecord("contact", Number(victim.id), crm.USER);
    const deleted = crm.listAudit({ limit: 1 })[0];
    crm.undoAudit(deleted.id);
    expect(crm.getContact(Number(victim.id)).email).toBe(victim.email);
  });

  it("rejects unknown fields and stages", () => {
    const id = Number(crm.listDeals({ limit: 1 })[0].id);
    expect(() => crm.updateDeal(id, { stage: "imaginary" }, agent)).toThrow();
    expect(() => crm.updateRecord("deal", id, { nonsense: 1 }, agent)).toThrow(crm.ValidationError);
  });
});

describe("activities and email", () => {
  it("logging an activity updates last_contacted_at", () => {
    const contact = crm.listContacts({ limit: 1 })[0];
    crm.logActivity({ type: "call", subject: "Quick check-in", contact_id: contact.id }, agent);
    const after = crm.getContact(Number(contact.id));
    expect(String(after.last_contacted_at) >= String(contact.last_contacted_at ?? "")).toBe(true);
  });

  it("drafts, sends (simulated) and logs an email activity", () => {
    const contact = crm.listContacts({ limit: 1 })[0];
    const draft = crm.draftEmail({ contact_id: Number(contact.id), to: String(contact.email), subject: "Hello", body: "Hi there" }, agent);
    expect(draft.status).toBe("draft");
    const sent = crm.sendEmail(Number(draft.id), agent);
    expect(sent.status).toBe("sent");
    expect(() => crm.sendEmail(Number(draft.id), agent)).toThrow();
    const emails = all(`SELECT * FROM activities WHERE type = 'email' AND contact_id = ?`, Number(contact.id));
    expect(emails.length).toBeGreaterThan(0);
  });
});

describe("read-only SQL", () => {
  it("runs SELECT and WITH queries", () => {
    const r = crm.runReadOnlySql("SELECT stage, COUNT(*) AS n FROM deals GROUP BY stage");
    expect(r.columns).toEqual(["stage", "n"]);
    expect(r.rows.length).toBeGreaterThan(0);
    const w = crm.runReadOnlySql("WITH x AS (SELECT 1 AS a) SELECT a FROM x");
    expect(w.rows[0].a).toBe(1);
  });

  it.each([
    "DELETE FROM deals",
    "UPDATE deals SET amount = 0",
    "SELECT 1; DELETE FROM deals",
    "DROP TABLE deals",
    "WITH x AS (SELECT 1) DELETE FROM deals",
    "PRAGMA writable_schema = 1",
    "ATTACH DATABASE 'x.db' AS x",
  ])("rejects %s", (sql) => {
    expect(() => crm.runReadOnlySql(sql)).toThrow();
    expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM deals")!.n).toBeGreaterThan(0);
  });

  it("caps row counts", () => {
    const r = crm.runReadOnlySql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) SELECT i FROM n");
    expect(r.rows.length).toBe(200);
    expect(r.truncated).toBe(true);
  });
});

describe("search", () => {
  it("finds contacts, companies and deals", () => {
    const r = crm.search("Pinecrest");
    expect(JSON.stringify(r)).toContain("Pinecrest");
  });
});
