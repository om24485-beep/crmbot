import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, startConversation, type Health } from "./api";

export type Entity = "contact" | "company" | "deal";

export interface Route {
  view: "home" | "chat" | "pipeline" | "contacts" | "companies" | "tasks" | "inbox" | "autopilot" | "activity" | "settings";
  id?: string;
}

function parseHash(): Route {
  const parts = window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const view = (parts[0] ?? "home") as Route["view"];
  const known: Route["view"][] = ["home", "chat", "pipeline", "contacts", "companies", "tasks", "inbox", "autopilot", "activity", "settings"];
  if (!known.includes(view)) return { view: "home" };
  return { view, id: parts[1] ? decodeURIComponent(parts[1]) : undefined };
}

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "success" | "danger";
  action?: { label: string; run: () => void };
}

interface AppContextValue {
  route: Route;
  navigate: (path: string) => void;
  record: { entity: Entity; id: number } | null;
  openRecord: (entity: Entity, id: number) => void;
  closeRecord: () => void;
  toasts: Toast[];
  toast: (text: string, tone?: Toast["tone"], action?: Toast["action"]) => void;
  dismissToast: (id: number) => void;
  /** Send a prompt to a conversation, or start a new one and open it. */
  ask: (prompt: string, conversationId?: string | null) => Promise<void>;
  health: Health | null;
}

const Ctx = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<Route>(parseHash);
  const [record, setRecord] = useState<{ entity: Entity; id: number } | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    api.get<Health>("/api/health").then(setHealth).catch(() => setHealth(null));
  }, []);

  const navigate = useCallback((path: string) => {
    window.location.hash = path.startsWith("#") ? path : `#${path}`;
  }, []);

  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (text: string, tone: Toast["tone"] = "info", action?: Toast["action"]) => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t.slice(-3), { id, text, tone, action }]);
      setTimeout(() => dismissToast(id), action ? 8000 : 4500);
    },
    [dismissToast],
  );

  const ask = useCallback(
    async (prompt: string, conversationId?: string | null) => {
      try {
        if (conversationId) {
          await api.post(`/api/conversations/${conversationId}/messages`, { text: prompt });
        } else {
          const id = await startConversation(prompt);
          setRecord(null);
          navigate(`/chat/${id}`);
        }
      } catch (err) {
        toast((err as Error).message, "danger");
      }
    },
    [navigate, toast],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      route,
      navigate,
      record,
      openRecord: (entity, id) => setRecord({ entity, id }),
      closeRecord: () => setRecord(null),
      toasts,
      toast,
      dismissToast,
      ask,
      health,
    }),
    [route, navigate, record, toasts, toast, dismissToast, ask, health],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}

/** The conversation a generative UI surface lives in (null outside chat). */
export const ConversationContext = createContext<string | null>(null);
