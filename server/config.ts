import path from "node:path";

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

const hasAnthropicCredentials = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

export type ProviderName = "anthropic" | "scripted";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

const efforts: Effort[] = ["low", "medium", "high", "xhigh", "max"];
const requestedEffort = (process.env.CRM_AGENT_EFFORT ?? "medium") as Effort;

export const config = {
  port: envInt("PORT", 3100),
  host: process.env.HOST ?? "127.0.0.1",
  dbPath: process.env.CRM_DB_PATH ?? path.resolve(process.cwd(), "data", "crm.sqlite"),
  /** "anthropic" when credentials exist (or forced), otherwise the offline scripted planner. */
  provider: ((process.env.CRM_PROVIDER as ProviderName | undefined) ??
    (hasAnthropicCredentials ? "anthropic" : "scripted")) as ProviderName,
  model: process.env.CRM_MODEL ?? "claude-opus-5-5",
  effort: efforts.includes(requestedEffort) ? requestedEffort : "medium",
  maxTokens: envInt("CRM_MAX_TOKENS", 64000),
  /** Server-side refusal fallback (beta). On by default; set CRM_FALLBACKS=0 to disable. */
  fallbacks: envBool("CRM_FALLBACKS", true),
  /** Server-side clearing of old tool results (beta). Off by default. */
  contextEditing: envBool("CRM_CONTEXT_EDITING", false),
  /** Safety valve on model turns per run. */
  maxTurnsPerRun: envInt("CRM_MAX_TURNS", 80),
  /** Optional override for the API base URL (used by tests against a mock server). */
  anthropicBaseURL: process.env.CRM_ANTHROPIC_BASE_URL,
  browser: {
    width: envInt("CRM_BROWSER_WIDTH", 1280),
    height: envInt("CRM_BROWSER_HEIGHT", 800),
    headless: envBool("CRM_BROWSER_HEADLESS", true),
    executablePath: process.env.CRM_BROWSER_EXECUTABLE || undefined,
    /** Comma-separated host allowlist for navigation. Empty = any http(s) host. */
    allowedHosts: (process.env.CRM_BROWSER_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  },
  autopilotTickMs: envInt("CRM_AUTOPILOT_TICK_MS", 30_000),
  seed: envBool("CRM_SEED", true),
};

export function publicBaseUrl(): string {
  return process.env.CRM_PUBLIC_URL ?? `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${config.port}`;
}
