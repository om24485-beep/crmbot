import { describe, expect, it } from "vitest";
import { isAllowedUrl, toPlaywrightKey } from "../server/agent/computer";
import { countNodes, RenderUIInput } from "../shared/ui";
import { fillTemplate } from "../shared/template";
import { toolDefinitions } from "../server/agent/tools";

describe("computer key mapping", () => {
  it.each([
    ["Return", "Enter"],
    ["ctrl+s", "Control+s"],
    ["ctrl+shift+t", "Control+Shift+t"],
    ["Page_Down", "PageDown"],
    ["BackSpace", "Backspace"],
    ["super+l", "Meta+l"],
    ["F5", "F5"],
    ["Escape", "Escape"],
    ["a", "a"],
  ])("%s -> %s", (input, expected) => {
    expect(toPlaywrightKey(input)).toBe(expected);
  });
});

describe("browser URL guard", () => {
  it("allows http(s) and blocks other schemes", () => {
    expect(isAllowedUrl("https://example.com/x")).toBe(true);
    expect(isAllowedUrl("http://127.0.0.1:3100/portal/")).toBe(true);
    expect(isAllowedUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedUrl("chrome://settings")).toBe(false);
    expect(isAllowedUrl("not a url")).toBe(false);
  });
});

describe("generative UI schema", () => {
  const layout = {
    type: "stack",
    children: [
      { type: "heading", text: "Pipeline" },
      { type: "grid", columns: 2, children: [{ type: "metric", label: "Open", value: 10, format: "currency" }] },
      { type: "card", title: "Deals", children: [{ type: "table", columns: [{ key: "title", label: "Deal" }], rows: [{ title: "A" }] }] },
      { type: "buttons", buttons: [{ label: "Go", action: { type: "prompt", prompt: "do it" } }] },
    ],
  };

  it("accepts a nested layout and counts nodes", () => {
    const parsed = RenderUIInput.parse({ title: "Dash", layout });
    expect(countNodes(parsed.layout)).toBe(7);
  });

  it("rejects unknown components and unsafe actions", () => {
    expect(RenderUIInput.safeParse({ layout: { type: "iframe", src: "x" } }).success).toBe(false);
    expect(
      RenderUIInput.safeParse({
        layout: { type: "buttons", buttons: [{ label: "x", action: { type: "crm", op: "drop_everything", args: {} } }] },
      }).success,
    ).toBe(false);
  });

  it("fills row templates", () => {
    expect(fillTemplate({ id: "{id}", note: "Deal {title}" }, { id: 7, title: "Big" })).toEqual({ id: 7, note: "Deal Big" });
  });

  it("exposes render_ui with a self-contained JSON schema", () => {
    const def = toolDefinitions().find((t) => t.name === "render_ui")!;
    const text = JSON.stringify(def.input_schema);
    expect(text).toContain("kanban");
    expect(text).not.toMatch(/"\$ref":"(?!#)/);
  });
});
