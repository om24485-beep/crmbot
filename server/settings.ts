import { get, run } from "./db";
import type { Policy } from "./agent/tools";

export interface Settings {
  /** Per-tool overrides of the default approval policy. */
  tool_policies: Record<string, Policy>;
  /** Policy for every computer-use action (screenshot, click, type...). */
  computer_policy: Policy;
  /** Whether scheduled missions run automatically. */
  autopilot_enabled: boolean;
  /** Display name used in UI greetings and email sign-offs. */
  user_name: string;
}

export const DEFAULT_SETTINGS: Settings = {
  tool_policies: {},
  computer_policy: "auto",
  autopilot_enabled: false,
  user_name: "Alex",
};

export function getSettings(): Settings {
  const row = get<{ value: string }>(`SELECT value FROM settings WHERE key = 'app'`);
  if (!row) return structuredClone(DEFAULT_SETTINGS);
  try {
    return { ...structuredClone(DEFAULT_SETTINGS), ...(JSON.parse(row.value) as Partial<Settings>) };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

const POLICIES: Policy[] = ["auto", "ask", "deny"];

export function updateSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings() };
  if (patch.tool_policies) {
    for (const [k, v] of Object.entries(patch.tool_policies)) {
      if (!POLICIES.includes(v)) throw new Error(`Invalid policy ${v} for ${k}`);
    }
    next.tool_policies = { ...patch.tool_policies };
  }
  if (patch.computer_policy !== undefined) {
    if (!POLICIES.includes(patch.computer_policy)) throw new Error(`Invalid computer policy`);
    next.computer_policy = patch.computer_policy;
  }
  if (patch.autopilot_enabled !== undefined) next.autopilot_enabled = Boolean(patch.autopilot_enabled);
  if (typeof patch.user_name === "string" && patch.user_name.trim()) next.user_name = patch.user_name.trim().slice(0, 60);
  run(
    `INSERT INTO settings (key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    JSON.stringify(next),
  );
  return next;
}
