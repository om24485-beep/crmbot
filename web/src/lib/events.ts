import { useEffect, useRef, useState } from "react";
import type { AgentEvent } from "../../../shared/events";

type Listener = (e: AgentEvent) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;
let connected = false;
const statusListeners = new Set<(c: boolean) => void>();

function ensureSource(): void {
  if (source) return;
  source = new EventSource("/api/events");
  source.onopen = () => {
    connected = true;
    statusListeners.forEach((l) => l(true));
  };
  source.onerror = () => {
    connected = false;
    statusListeners.forEach((l) => l(false));
  };
  source.onmessage = (msg) => {
    let event: AgentEvent;
    try {
      event = JSON.parse(msg.data) as AgentEvent;
    } catch {
      return;
    }
    listeners.forEach((l) => l(event));
  };
}

export function subscribe(fn: Listener): () => void {
  ensureSource();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Subscribe to server events for the component's lifetime (handler may change freely). */
export function useEvents(handler: Listener): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe((e) => ref.current(e)), []);
}

export function useConnection(): boolean {
  const [c, setC] = useState(connected);
  useEffect(() => {
    ensureSource();
    statusListeners.add(setC);
    return () => {
      statusListeners.delete(setC);
    };
  }, []);
  return c;
}

/** A counter that bumps whenever CRM data changes server-side; use as an effect dependency to refetch. */
export function useDataVersion(entities?: string[]): number {
  const [v, setV] = useState(0);
  const key = entities?.join(",");
  useEvents((e) => {
    if (e.type !== "data_changed") return;
    if (!key || e.entities.some((x) => key.split(",").includes(x))) setV((n) => n + 1);
  });
  return v;
}
