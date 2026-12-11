import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { start, type Running } from "../server/main";
import { waitForIdle } from "../server/agent/runner";

let app: Running;

async function call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(app.url + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, data: data as T };
}

beforeAll(async () => {
  app = await start({ port: 0, dbPath: ":memory:", seed: true });
});
afterAll(async () => app?.close());

describe("HTTP API", () => {
  it("reports health in demo mode", async () => {
    const { data } = await call("GET", "/api/health");
    expect(data).toMatchObject({ ok: true, provider: "scripted" });
  });

  it("serves CRM reads", async () => {
    expect((await call("GET", "/api/pipeline")).data.open_deal_count).toBeGreaterThan(0);
    expect((await call("GET", "/api/contacts?limit=5")).data).toHaveLength(5);
    expect((await call("GET", "/api/deals?stage=won")).data.every((d: any) => d.stage === "won")).toBe(true);
    expect((await call("GET", "/api/insights")).data.length).toBeGreaterThan(0);
    expect((await call("GET", "/api/contacts/999999")).status).toBe(404);
    expect((await call("GET", "/api/nope")).status).toBe(404);
  });

  it("applies UI actions as the user, with one-step undo", async () => {
    const deal = (await call("GET", "/api/deals?stage=lead")).data[0];
    const r = await call("POST", "/api/actions", { op: "update_deal", args: { id: deal.id, stage: "proposal" } });
    expect(r.status).toBe(200);
    expect(r.data.auditId).toBeGreaterThan(0);
    expect((await call("GET", `/api/deals/${deal.id}`)).data.stage).toBe("proposal");
    const audit = (await call("GET", "/api/audit")).data[0];
    expect(audit.actor).toBe("user");
    expect((await call("POST", `/api/audit/${r.data.auditId}/undo`)).status).toBe(200);
    expect((await call("GET", `/api/deals/${deal.id}`)).data.stage).toBe("lead");
  });

  it("rejects invalid actions", async () => {
    expect((await call("POST", "/api/actions", { op: "drop_database", args: {} })).status).toBe(400);
    expect((await call("POST", "/api/actions", { op: "update_deal", args: { id: 1, stage: "imaginary" } })).status).toBe(400);
  });

  it("runs a conversation end to end and exposes its messages", async () => {
    const { status, data } = await call("POST", "/api/conversations", { message: "Show me the pipeline dashboard" });
    expect(status).toBe(201);
    await waitForIdle(data.id, 20_000);
    const detail = (await call("GET", `/api/conversations/${data.id}`)).data;
    expect(detail.messages.length).toBeGreaterThan(2);
    expect(detail.status).toBe("idle");
    expect((await call("GET", "/api/conversations")).data.some((c: any) => c.id === data.id)).toBe(true);
    expect((await call("DELETE", `/api/conversations/${data.id}`)).status).toBeLessThan(300);
  });

  it("manages settings and missions", async () => {
    const s = await call("PATCH", "/api/settings", { tool_policies: { update_deal: "ask" }, computer_policy: "ask" });
    expect(s.data.tool_policies.update_deal).toBe("ask");
    expect((await call("PATCH", "/api/settings", { computer_policy: "sometimes" })).status).toBe(400);
    await call("PATCH", "/api/settings", { tool_policies: {}, computer_policy: "auto" });

    const m = await call("POST", "/api/missions", { name: "Test mission", goal: "Show me the pipeline dashboard" });
    expect(m.status).toBe(201);
    const run = await call("POST", `/api/missions/${m.data.id}/run`);
    expect(run.status).toBe(202);
    await waitForIdle(run.data.conversationId, 20_000);
    const missions = (await call("GET", "/api/missions")).data;
    expect(missions.find((x: any) => x.id === m.data.id).last_conversation_id).toBe(run.data.conversationId);
    expect((await call("POST", "/api/missions/999999/run")).status).toBe(404);
  });

  it("streams events over SSE", async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${app.url}/api/events`, { signal: ctrl.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    await call("POST", "/api/actions", { op: "log_activity", args: { type: "note", subject: "SSE check" } });
    let text = "";
    const deadline = Date.now() + 5000;
    while (!text.includes("data_changed") && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    expect(text).toContain("data_changed");
  });

  it("serves the demo partner portal behind a login", async () => {
    expect((await call("GET", "/portal/leads")).status).toBe(302);
    const login = await fetch(`${app.url}/portal/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "username=demo&password=demo123",
      redirect: "manual",
    });
    expect(login.status).toBe(302);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const leads = await fetch(`${app.url}/portal/leads`, { headers: { cookie } });
    expect(await leads.text()).toContain("New leads");
  });
});
