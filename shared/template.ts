// Dependency-free so the browser bundle does not pull in zod.
/** Replace {key} placeholders in strings (deeply) with values from `ctx`. */
export function fillTemplate<T>(value: T, ctx: Record<string, unknown>): T {
  if (typeof value === "string") {
    const whole = /^\{(\w+)\}$/.exec(value);
    if (whole && whole[1] in ctx) return ctx[whole[1]] as T;
    return value.replace(/\{(\w+)\}/g, (m, k: string) =>
      k in ctx && ctx[k] !== null && ctx[k] !== undefined ? String(ctx[k]) : m,
    ) as T;
  }
  if (Array.isArray(value)) return value.map((v) => fillTemplate(v, ctx)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = fillTemplate(v, ctx);
    return out as T;
  }
  return value;
}
