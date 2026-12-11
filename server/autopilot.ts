/**
 * Autopilot: missions are standing goals the agent runs on its own, on demand
 * or on a schedule. Each run gets its own conversation so you can watch it,
 * steer it, or approve what it asks for.
 */
import { all, get, now, run } from "./db";
import { bus } from "./bus";
import { publicBaseUrl } from "./config";
import { getSettings } from "./settings";
import { createConversation, isRunning, sendMessage } from "./agent/runner";

export interface Mission {
  id: number;
  name: string;
  goal: string;
  interval_minutes: number | null;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string | null;
  last_conversation_id: string | null;
  created_at: string;
  running?: boolean;
}

function decorate(m: Mission): Mission {
  return { ...m, running: m.last_conversation_id ? isRunning(m.last_conversation_id) : false };
}

export function listMissions(): Mission[] {
  return all<Mission>(`SELECT * FROM missions ORDER BY id`).map(decorate);
}

export function getMission(id: number): Mission | undefined {
  const m = get<Mission>(`SELECT * FROM missions WHERE id = ?`, id);
  return m ? decorate(m) : undefined;
}

function nextRun(intervalMinutes: number | null, from = Date.now()): string | null {
  return intervalMinutes ? new Date(from + intervalMinutes * 60_000).toISOString() : null;
}

export function createMission(input: { name: string; goal: string; interval_minutes?: number | null; enabled?: boolean }): Mission {
  const name = input.name.trim();
  const goal = input.goal.trim();
  if (!name || !goal) throw new Error("name and goal are required");
  const interval = input.interval_minutes && input.interval_minutes > 0 ? Math.max(5, Math.round(input.interval_minutes)) : null;
  const { lastInsertRowid } = run(
    `INSERT INTO missions (name, goal, interval_minutes, enabled, next_run_at, created_at) VALUES (?,?,?,?,?,?)`,
    name,
    goal,
    interval,
    input.enabled ? 1 : 0,
    nextRun(interval),
    now(),
  );
  bus.publish({ type: "mission_updated", missionId: lastInsertRowid });
  return getMission(lastInsertRowid)!;
}

export function updateMission(
  id: number,
  patch: { name?: string; goal?: string; interval_minutes?: number | null; enabled?: boolean },
): Mission {
  const m = getMission(id);
  if (!m) throw new Error("mission not found");
  const interval =
    patch.interval_minutes === undefined
      ? m.interval_minutes
      : patch.interval_minutes && patch.interval_minutes > 0
        ? Math.max(5, Math.round(patch.interval_minutes))
        : null;
  const enabled = patch.enabled === undefined ? m.enabled : patch.enabled ? 1 : 0;
  const scheduleChanged = interval !== m.interval_minutes || (enabled && !m.enabled);
  run(
    `UPDATE missions SET name = ?, goal = ?, interval_minutes = ?, enabled = ?, next_run_at = ? WHERE id = ?`,
    patch.name?.trim() || m.name,
    patch.goal?.trim() || m.goal,
    interval,
    enabled,
    scheduleChanged ? nextRun(interval) : m.next_run_at,
    id,
  );
  bus.publish({ type: "mission_updated", missionId: id });
  return getMission(id)!;
}

export function deleteMission(id: number): void {
  run(`DELETE FROM missions WHERE id = ?`, id);
  bus.publish({ type: "mission_updated", missionId: id });
}

export function runMission(id: number): { conversationId: string } {
  const m = getMission(id);
  if (!m) throw new Error("mission not found");
  if (m.running) throw new Error("This mission is already running");
  const conv = createConversation({
    title: `${m.name} · ${new Date().toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
    source: "mission",
    missionId: m.id,
    missionName: m.name,
  });
  run(
    `UPDATE missions SET last_run_at = ?, next_run_at = ?, last_conversation_id = ? WHERE id = ?`,
    now(),
    nextRun(m.interval_minutes),
    conv.id,
    id,
  );
  const goal = m.goal.replaceAll("{portal_url}", `${publicBaseUrl()}/portal/`);
  sendMessage(conv.id, `Mission: ${m.name}\n\n${goal}`);
  bus.publish({ type: "mission_updated", missionId: id });
  return { conversationId: conv.id };
}

/** Run every enabled, scheduled mission that is due. */
export function tick(at = Date.now()): number[] {
  if (!getSettings().autopilot_enabled) return [];
  const started: number[] = [];
  for (const m of listMissions()) {
    if (!m.enabled || !m.interval_minutes || m.running) continue;
    if (m.next_run_at && Date.parse(m.next_run_at) > at) continue;
    try {
      runMission(m.id);
      started.push(m.id);
    } catch (err) {
      console.error(`[autopilot] mission ${m.id} failed to start:`, (err as Error).message);
    }
  }
  return started;
}
