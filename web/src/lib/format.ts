export type Format = "text" | "number" | "currency" | "percent" | "date" | "datetime" | "badge" | "email";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const compactCurrency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function formatValue(v: unknown, format: Format = "text", compact = false): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (format) {
    case "currency": {
      const n = Number(v);
      if (Number.isNaN(n)) return String(v);
      return compact && Math.abs(n) >= 10_000 ? compactCurrency.format(n) : currency.format(n);
    }
    case "number": {
      const n = Number(v);
      return Number.isNaN(n) ? String(v) : number.format(n);
    }
    case "percent": {
      const n = Number(v);
      if (Number.isNaN(n)) return String(v);
      return `${number.format(n <= 1 && n >= -1 && n !== 0 ? n * 100 : n)}%`;
    }
    case "date":
      return formatDate(String(v));
    case "datetime":
      return formatDate(String(v), true);
    default:
      return String(v);
  }
}

export function formatDate(s: string | null | undefined, withTime = false): string {
  if (!s) return "—";
  const d = new Date(s.length === 10 ? `${s}T12:00:00Z` : s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

export function relativeTime(s: string | null | undefined): string {
  if (!s) return "never";
  const diff = Date.now() - Date.parse(s);
  if (Number.isNaN(diff)) return s;
  const future = diff < 0;
  const abs = Math.abs(diff);
  const units: [number, string][] = [
    [86_400_000 * 365, "y"],
    [86_400_000 * 30, "mo"],
    [86_400_000 * 7, "w"],
    [86_400_000, "d"],
    [3_600_000, "h"],
    [60_000, "m"],
  ];
  for (const [ms, label] of units) {
    if (abs >= ms) {
      const n = Math.floor(abs / ms);
      return future ? `in ${n}${label}` : `${n}${label} ago`;
    }
  }
  return future ? "soon" : "just now";
}

const BADGE_TONES: Record<string, string> = {
  lead: "info",
  prospect: "accent",
  customer: "success",
  churned: "danger",
  qualified: "info",
  proposal: "accent",
  negotiation: "warning",
  won: "success",
  lost: "danger",
  draft: "neutral",
  sent: "success",
  high: "danger",
  medium: "warning",
  low: "neutral",
};
export function badgeTone(text: string): string {
  return BADGE_TONES[text.toLowerCase()] ?? "neutral";
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
