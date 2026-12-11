/**
 * End to end: the real agent loop and AnthropicProvider (official SDK,
 * streaming) against a local mock of POST /v1/messages, with the computer
 * toolset driving a real Chromium page that logs in to the demo portal.
 *
 * Needs the Playwright Chromium build (npx playwright install chromium).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { start, type Running } from "../server/main";
import { AnthropicProvider } from "../server/agent/providers/anthropic";
import { createConversation, getMessages, sendMessage, setProvider, waitForIdle } from "../server/agent/runner";
import { bus } from "../server/bus";
import { config } from "../server/config";

type Block = Record<string, unknown>;
interface Recorded {
  body: Record<string, unknown>;
  headers: http.IncomingHttpHeaders;
}

let app: Running;
let mock: http.Server;
let mockUrl: string;
const requests: Recorded[] = [];
let turns: ((body: Record<string, unknown>) => { content: Block[]; stop_reason: string })[] = [];

function sse(res: http.ServerResponse, content: Block[], stop_reason: string): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", {
    type: "message_start",
    message: {
      id: `msg_${requests.length}`,
      type: "message",
      role: "assistant",
      model: config.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 50 },
    },
  });
  content.forEach((block, index) => {
    if (block.type === "text") {
      send("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
    } else if (block.type === "thinking") {
      send("content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } });
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: block.thinking } });
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "signature_delta", signature: block.signature } });
    } else if (block.type === "tool_use") {
      const { input, ...start } = block;
      send("content_block_start", { type: "content_block_start", index, content_block: { ...start, input: {} } });
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
    }
    send("content_block_stop", { type: "content_block_stop", index });
  });
  send("message_delta", { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 42 } });
  send("message_stop", { type: "message_stop" });
  res.end();
}

const computer = (id: string, name: string, input: Block = {}): Block => ({ type: "tool_use", id, name, input, toolset_name: "computer" });
const tool = (id: string, name: string, input: Block = {}): Block => ({ type: "tool_use", id, name, input });

function resultsOf(rec: Recorded): Block[] {
  const messages = rec.body.messages as { role: string; content: Block[] }[];
  const last = messages.at(-1)!;
  expect(last.role).toBe("user");
  return last.content.filter((b) => b.type === "tool_result");
}

function textOf(result: Block): string {
  const c = result.content;
  if (typeof c === "string") return c;
  return (c as Block[]).map((b) => (b.type === "text" ? String(b.text) : "")).join(" ");
}

beforeAll(async () => {
  app = await start({ port: 0, dbPath: ":memory:", seed: true });
  mock = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.startsWith("/v1/messages")) {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(raw) as Record<string, unknown>;
      requests.push({ body, headers: req.headers });
      const next = turns.shift() ?? (() => ({ content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" }));
      const { content, stop_reason } = next(body);
      sse(res, content, stop_reason);
    });
  });
  await new Promise<void>((r) => mock.listen(0, "127.0.0.1", () => r()));
  mockUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
  setProvider(new AnthropicProvider(new Anthropic({ apiKey: "test-key", baseURL: mockUrl, maxRetries: 0 })));
});

afterAll(async () => {
  setProvider(null);
  await app?.close();
  await new Promise<void>((r) => mock?.close(() => r()));
});

describe("Claude agent with computer use (mock API, real browser)", () => {
  it("logs in to the partner portal by clicking and typing, reads the leads, and recovers from a failed action", async () => {
    const portal = `${app.url}/portal/`;

    // Measure where the login fields render at the agent's screen size.
    const browser = await chromium.launch(config.browser.executablePath ? { executablePath: config.browser.executablePath } : {});
    const page = await browser.newPage({ viewport: { width: config.browser.width, height: config.browser.height } });
    await page.goto(portal);
    const centre = async (sel: string) => {
      const b = (await page.locator(sel).boundingBox())!;
      return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)];
    };
    const user = await centre("#username");
    const pass = await centre("#password");
    await browser.close();

    turns = [
      () => ({
        stop_reason: "tool_use",
        content: [
          { type: "thinking", thinking: "Open the portal first.", signature: "sig-1" },
          { type: "text", text: "Opening the portal." },
          tool("n1", "browser_navigate", { url: portal }),
        ],
      }),
      () => ({
        stop_reason: "tool_use",
        content: [
          computer("c1", "left_click", { coordinate: user }),
          computer("c2", "type", { text: "demo" }),
          computer("c3", "left_click", { coordinate: pass }),
          computer("c4", "type", { text: "demo123" }),
          computer("c5", "key", { text: "Return" }),
        ],
      }),
      () => ({
        stop_reason: "tool_use",
        content: [computer("c6", "wait", { duration: 1 }), computer("c7", "screenshot"), tool("r1", "browser_read_page")],
      }),
      () => ({
        stop_reason: "tool_use",
        content: [computer("c8", "left_click", { coordinate: [5000, 5000] }), computer("c9", "screenshot")],
      }),
      () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "Signed in and read 6 leads." }] }),
    ];

    const frames: string[] = [];
    const off = bus.subscribe((e) => {
      if (e.type === "screenshot") frames.push(e.caption);
    });
    const conv = createConversation();
    sendMessage(conv.id, "Log in to the partner portal and read the new leads");
    await waitForIdle(conv.id, 60_000);
    off();

    expect(requests).toHaveLength(5);

    // --- request shape
    const first = requests[0];
    expect(first.body.model).toBe(config.model);
    expect(first.body.stream).toBe(true);
    expect(first.body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(first.body.output_config).toEqual({ effort: config.effort });
    expect(first.body.cache_control).toEqual({ type: "ephemeral" });
    expect(first.body.fallbacks).toBe("default");
    expect(String(first.headers["anthropic-beta"])).toContain("server-side-fallback-2026-07-01");
    expect(typeof first.body.system).toBe("string");
    const tools = first.body.tools as Block[];
    expect(tools.at(-1)).toEqual({ type: "computer_toolset_20260801" });
    for (const t of tools.slice(0, -1)) {
      expect(t.eager_input_streaming).toBe(true);
      expect(t.input_schema).toBeTruthy();
    }
    expect(tools.map((t) => t.name)).toContain("render_ui");
    // Tools and system prompt are byte-identical on every request (prompt caching).
    for (const r of requests) {
      expect(JSON.stringify(r.body.tools)).toBe(JSON.stringify(first.body.tools));
      expect(r.body.system).toBe(first.body.system);
    }
    // History is append-only: every request extends the previous one.
    for (let i = 1; i < requests.length; i++) {
      const prev = requests[i - 1].body.messages as unknown[];
      const cur = requests[i].body.messages as unknown[];
      expect(JSON.stringify(cur.slice(0, prev.length))).toBe(JSON.stringify(prev));
    }

    // --- thinking block replayed unchanged
    const replayed = (requests[1].body.messages as { role: string; content: Block[] }[])[1];
    expect(replayed.role).toBe("assistant");
    expect(replayed.content[0]).toEqual({ type: "thinking", thinking: "Open the portal first.", signature: "sig-1" });

    // --- browser_navigate returned a screenshot
    const [nav] = resultsOf(requests[1]);
    expect(nav.is_error).toBeUndefined();
    expect((nav.content as Block[]).some((b) => b.type === "image")).toBe(true);
    expect(nav.toolset_name).toBeUndefined();

    // --- login actions all succeeded and echo toolset_name
    const login = resultsOf(requests[2]);
    expect(login.map((r) => r.tool_use_id)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
    for (const r of login) {
      expect(r.toolset_name).toBe("computer");
      expect(r.is_error, textOf(r)).toBeFalsy();
    }

    // --- we are on the leads page
    const [wait, shot, read] = resultsOf(requests[3]);
    expect(wait.toolset_name).toBe("computer");
    expect(shot.toolset_name).toBe("computer");
    const image = (shot.content as Block[]).find((b) => b.type === "image") as { source: { media_type: string; data: string } };
    expect(image.source.media_type).toMatch(/^image\//);
    expect(image.source.data.length).toBeGreaterThan(1000);
    expect(read.toolset_name).toBeUndefined();
    const pageText = textOf(read);
    expect(pageText).toContain("New leads");
    expect(pageText).toContain("Felix Schneider");

    // --- a failed computer action skips the rest of that turn's computer actions
    const [bad, skipped] = resultsOf(requests[4]);
    expect(bad.is_error).toBe(true);
    expect(textOf(bad)).toMatch(/outside/);
    expect(skipped.is_error).toBe(true);
    expect(textOf(skipped)).toMatch(/Not executed/);
    expect(skipped.toolset_name).toBe("computer");

    // --- live frames were streamed to the UI, and the answer was stored
    expect(frames.length).toBeGreaterThan(3);
    const last = getMessages(conv.id).at(-1)!;
    expect(last.role).toBe("assistant");
    expect(JSON.stringify(last.content)).toContain("Signed in and read 6 leads.");
  });

  it("surfaces API errors as a run error without crashing", async () => {
    const errors: string[] = [];
    const off = bus.subscribe((e) => {
      if (e.type === "run_error") errors.push(e.message);
    });
    const failing = http.createServer((_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad request from mock" } }));
    });
    await new Promise<void>((r) => failing.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(failing.address() as AddressInfo).port}`;
    setProvider(new AnthropicProvider(new Anthropic({ apiKey: "test-key", baseURL: url, maxRetries: 0 })));
    try {
      const conv = createConversation();
      sendMessage(conv.id, "hello");
      await waitForIdle(conv.id, 10_000);
    } finally {
      off();
      await new Promise<void>((r) => failing.close(() => r()));
    }
    expect(errors.join(" ")).toMatch(/bad request from mock/);
  });
});
