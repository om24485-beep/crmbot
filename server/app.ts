import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { z, ZodError } from "zod";
import { CRM_ACTION_OPS } from "../shared/ui";
import { bus } from "./bus";
import { config } from "./config";
import * as crm from "./crm/repo";
import { all, get, run } from "./db";
import { decide, listApprovals } from "./agent/approvals";
import { existingComputer } from "./agent/computer";
import {
  createConversation,
  deleteConversation,
  getConversation,
  getMessages,
  getProvider,
  listConversations,
  renameConversation,
  sendMessage,
  stopRun,
} from "./agent/runner";
import { TOOLS, TOOL_BY_NAME } from "./agent/tools";
import { createMission, deleteMission, listMissions, runMission, updateMission } from "./autopilot";
import { portalRouter } from "./demo-portal/routes";
import { getSettings, updateSettings } from "./settings";

type Handler = (req: Request, res: Response) => unknown;
const h =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    try {
      const out = fn(req, res);
      if (out instanceof Promise) out.catch(next);
    } catch (err) {
      next(err);
    }
  };

const intParam = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new crm.ValidationError(`invalid id ${String(v)}`);
  return n;
};

const optNum = (v: unknown) => (v === undefined || v === "" ? undefined : Number(v));
const optStr = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

const USER = crm.USER;

/** Mutations made from the UI go through the same validated tool handlers the agent uses. */
function runToolAsUser(name: string, args: unknown) {
  const spec = TOOL_BY_NAME.get(name);
  if (!spec) throw new crm.ValidationError(`unknown operation ${name}`);
  const input = spec.schema.parse(args);
  return spec.handler(input as never, {
    conversationId: "",
    actor: USER,
    emit: (e) => bus.publish(e),
    computer: () => {
      throw new Error("not available");
    },
    toolUseId: "",
  });
}

const ACTION_TO_TOOL: Record<(typeof CRM_ACTION_OPS)[number], string> = {
  update_deal: "update_deal",
  update_contact: "update_contact",
  update_company: "update_company",
  complete_task: "complete_task",
  create_task: "create_task",
  log_activity: "log_activity",
  create_contact: "create_contact",
  create_deal: "create_deal",
};

/** Coerce form strings ("42", "") into the types the tool schemas expect. */
function coerceArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const numeric = new Set(["id", "value", "probability", "score", "company_id", "contact_id", "deal_id"]);
  for (const [k, v] of Object.entries(args)) {
    if (v === "" || v === null || v === undefined) continue;
    if (numeric.has(k) && typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) out[k] = Number(v);
    else if (k === "tags" && typeof v === "string") out[k] = v.split(",").map((t) => t.trim()).filter(Boolean);
    else out[k] = v;
  }
  return out;
}

export function createApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  // ---------------------------------------------------------------- meta
  app.get("/api/health", (_req, res) => {
    const p = getProvider();
    res.json({ ok: true, provider: p.name, providerLabel: p.label, model: p.name === "anthropic" ? config.model : null });
  });

  app.get("/api/events", (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`retry: 2000\n\n`);
    const unsubscribe = bus.subscribe((event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const ping = setInterval(() => res.write(`: ping\n\n`), 20_000);
    req.on("close", () => {
      clearInterval(ping);
      unsubscribe();
    });
  });

  // ---------------------------------------------------------------- conversations
  app.get("/api/conversations", h((_req, res) => res.json(listConversations())));
  app.post(
    "/api/conversations",
    h((req, res) => {
      const body = z.object({ title: z.string().max(120).optional(), message: z.string().optional() }).parse(req.body ?? {});
      const conv = createConversation({ title: body.title });
      if (body.message?.trim()) sendMessage(conv.id, body.message);
      res.status(201).json(getConversation(conv.id));
    }),
  );
  app.get(
    "/api/conversations/:id",
    h((req, res) => {
      const conv = getConversation(String(req.params.id));
      if (!conv) throw new crm.NotFoundError("conversation not found");
      res.json({ ...conv, messages: getMessages(conv.id) });
    }),
  );
  app.patch(
    "/api/conversations/:id",
    h((req, res) => {
      const { title } = z.object({ title: z.string().min(1).max(120) }).parse(req.body);
      res.json(renameConversation(String(req.params.id), title));
    }),
  );
  app.delete(
    "/api/conversations/:id",
    h((req, res) => {
      deleteConversation(String(req.params.id));
      res.status(204).end();
    }),
  );
  app.post(
    "/api/conversations/:id/messages",
    h((req, res) => {
      const { text } = z.object({ text: z.string().min(1).max(20_000) }).parse(req.body);
      res.status(202).json(sendMessage(String(req.params.id), text));
    }),
  );
  app.post(
    "/api/conversations/:id/stop",
    h((req, res) => res.json({ stopped: stopRun(String(req.params.id)) })),
  );
  app.get(
    "/api/conversations/:id/screen",
    h(async (req, res) => {
      const frame = await existingComputer(String(req.params.id))?.currentFrame();
      res.json(frame ?? null);
    }),
  );

  // ---------------------------------------------------------------- approvals
  app.get(
    "/api/approvals",
    h((req, res) => res.json(listApprovals(optStr(req.query.status) as "pending" | undefined))),
  );
  app.post(
    "/api/approvals/:id",
    h((req, res) => {
      const body = z.object({ approved: z.boolean(), note: z.string().max(1000).optional() }).parse(req.body);
      res.json(decide(intParam(req.params.id), body));
    }),
  );

  // ---------------------------------------------------------------- CRM reads
  app.get("/api/pipeline", h((_req, res) => res.json(crm.pipelineSummary())));
  app.get("/api/insights", h((_req, res) => res.json(crm.insights())));
  app.get("/api/search", h((req, res) => res.json(crm.search(String(req.query.q ?? ""), 8))));
  app.get(
    "/api/contacts",
    h((req, res) =>
      res.json(
        crm.listContacts({
          query: optStr(req.query.q),
          status: optStr(req.query.status),
          company_id: optNum(req.query.company_id),
          tag: optStr(req.query.tag),
          sort: optStr(req.query.sort) as crm.ContactFilter["sort"],
          limit: optNum(req.query.limit) ?? 500,
        }),
      ),
    ),
  );
  app.get("/api/contacts/:id", h((req, res) => res.json(crm.getContact(intParam(req.params.id)))));
  app.get(
    "/api/companies",
    h((req, res) => res.json(crm.listCompanies({ query: optStr(req.query.q), limit: optNum(req.query.limit) ?? 500 }))),
  );
  app.get("/api/companies/:id", h((req, res) => res.json(crm.getCompany(intParam(req.params.id)))));
  app.get(
    "/api/deals",
    h((req, res) =>
      res.json(crm.listDeals({ stage: optStr(req.query.stage), query: optStr(req.query.q), limit: optNum(req.query.limit) ?? 500 })),
    ),
  );
  app.get("/api/deals/:id", h((req, res) => res.json(crm.getDeal(intParam(req.params.id)))));
  app.get(
    "/api/tasks",
    h((req, res) => res.json(crm.listTasks({ status: (optStr(req.query.status) as "open") ?? "open", limit: 500 }))),
  );
  app.get("/api/outbox", h((req, res) => res.json(crm.listOutbox(optStr(req.query.status)))));

  // ---------------------------------------------------------------- CRM writes (as the user)
  app.post(
    "/api/actions",
    h(async (req, res) => {
      const body = z
        .object({ op: z.enum(CRM_ACTION_OPS), args: z.record(z.string(), z.unknown()) })
        .parse(req.body);
      const lastAudit = () => get<{ id: number }>(`SELECT MAX(id) AS id FROM audit_log`)?.id ?? 0;
      const before = lastAudit();
      const out = await runToolAsUser(ACTION_TO_TOOL[body.op], coerceArgs(body.args));
      if (out.isError) throw new crm.ValidationError(typeof out.content === "string" ? out.content : out.summary);
      const after = lastAudit();
      // Offer undo only when this action produced exactly one audited change.
      res.json({ ok: true, summary: out.summary, auditId: after === before + 1 ? after : null });
    }),
  );
  app.delete(
    "/api/records/:entity/:id",
    h((req, res) => {
      const entity = z.enum(["contact", "company", "deal", "activity"]).parse(req.params.entity);
      crm.deleteRecord(entity, intParam(req.params.id), USER);
      res.status(204).end();
    }),
  );
  app.patch(
    "/api/outbox/:id",
    h((req, res) => {
      const body = z
        .object({ subject: z.string().min(1).optional(), body: z.string().min(1).optional(), to: z.string().email().optional() })
        .parse(req.body);
      res.json(crm.updateDraft(intParam(req.params.id), body));
    }),
  );
  app.post("/api/outbox/:id/send", h((req, res) => res.json(crm.sendEmail(intParam(req.params.id), USER))));
  app.delete(
    "/api/outbox/:id",
    h((req, res) => {
      crm.discardDraft(intParam(req.params.id));
      res.status(204).end();
    }),
  );

  // ---------------------------------------------------------------- audit
  app.get(
    "/api/audit",
    h((req, res) => res.json(crm.listAudit({ limit: optNum(req.query.limit) ?? 100, conversationId: optStr(req.query.conversation_id) }))),
  );
  app.post("/api/audit/:id/undo", h((req, res) => res.json(crm.undoAudit(intParam(req.params.id)))));

  // ---------------------------------------------------------------- missions
  const MissionBody = z.object({
    name: z.string().min(1).max(120),
    goal: z.string().min(1).max(5000),
    interval_minutes: z.number().int().min(0).max(60 * 24 * 30).nullable().optional(),
    enabled: z.boolean().optional(),
  });
  app.get("/api/missions", h((_req, res) => res.json(listMissions())));
  app.post("/api/missions", h((req, res) => res.status(201).json(createMission(MissionBody.parse(req.body)))));
  app.patch(
    "/api/missions/:id",
    h((req, res) => res.json(updateMission(intParam(req.params.id), MissionBody.partial().parse(req.body)))),
  );
  app.delete(
    "/api/missions/:id",
    h((req, res) => {
      deleteMission(intParam(req.params.id));
      res.status(204).end();
    }),
  );
  app.post("/api/missions/:id/run", h((req, res) => res.status(202).json(runMission(intParam(req.params.id)))));

  // ---------------------------------------------------------------- settings & memory
  app.get(
    "/api/settings",
    h((_req, res) =>
      res.json({
        settings: getSettings(),
        tools: TOOLS.map((t) => ({ name: t.name, category: t.category, defaultPolicy: t.defaultPolicy, description: t.description.split("\n")[0] })),
      }),
    ),
  );
  app.patch(
    "/api/settings",
    h((req, res) => {
      const body = z
        .object({
          tool_policies: z.record(z.string(), z.enum(["auto", "ask", "deny"])).optional(),
          computer_policy: z.enum(["auto", "ask", "deny"]).optional(),
          autopilot_enabled: z.boolean().optional(),
          user_name: z.string().max(60).optional(),
        })
        .parse(req.body);
      res.json(updateSettings(body));
    }),
  );
  app.get("/api/memories", h((_req, res) => res.json(all(`SELECT * FROM memories ORDER BY id DESC`))));
  app.delete(
    "/api/memories/:id",
    h((req, res) => {
      run(`DELETE FROM memories WHERE id = ?`, intParam(req.params.id));
      res.status(204).end();
    }),
  );

  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

  // ---------------------------------------------------------------- demo portal + web app
  app.use("/portal", portalRouter());

  const dist = path.resolve(process.cwd(), "web", "dist");
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: "1h" }));
    app.get(/^\/(?!api\/|portal\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      return res.status(400).json({ error: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    }
    if (err instanceof crm.NotFoundError) return res.status(404).json({ error: err.message });
    if (err instanceof crm.ValidationError) return res.status(400).json({ error: err.message });
    const message = err instanceof Error ? err.message : String(err);
    if (/not found/i.test(message)) return res.status(404).json({ error: message });
    if (/already|must|required|invalid|empty|stop the run/i.test(message)) return res.status(409).json({ error: message });
    console.error("[http]", err);
    res.status(500).json({ error: message });
  });

  return app;
}
