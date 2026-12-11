import type { Server } from "node:http";
import { config } from "./config";
import { closeDb, openDb } from "./db";
import { seedIfEmpty } from "./db/seed";
import { createApp } from "./app";
import { expireOrphanedApprovals } from "./agent/approvals";
import { reapIdleComputers, shutdownBrowsers } from "./agent/computer";
import { getProvider } from "./agent/runner";
import { tick } from "./autopilot";

export interface Running {
  server: Server;
  url: string;
  close: () => Promise<void>;
}

export async function start(opts: { port?: number; dbPath?: string; seed?: boolean } = {}): Promise<Running> {
  openDb(opts.dbPath ?? config.dbPath);
  if (opts.seed ?? config.seed) {
    if (seedIfEmpty()) console.log("[crm] seeded sample data");
  }
  const expired = expireOrphanedApprovals();
  if (expired) console.log(`[crm] expired ${expired} pending approvals from a previous run`);

  const app = createApp();
  const port = opts.port ?? config.port;
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(port, config.host, () => resolve(s));
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${config.host}:${actualPort}`;

  const autopilot = setInterval(() => {
    try {
      tick();
    } catch (err) {
      console.error("[autopilot]", err);
    }
  }, config.autopilotTickMs);
  const reaper = setInterval(() => void reapIdleComputers(), 60_000);

  return {
    server,
    url,
    close: async () => {
      clearInterval(autopilot);
      clearInterval(reaper);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await shutdownBrowsers();
      closeDb();
    },
  };
}

const isMain = process.argv[1] && /server[\\/]main\.ts$/.test(process.argv[1]);
if (isMain) {
  start()
    .then(({ url, close }) => {
      console.log(`[crm] Duet CRM running at ${url}`);
      console.log(`[crm] agent: ${getProvider().label}`);
      const shutdown = () => void close().then(() => process.exit(0));
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
