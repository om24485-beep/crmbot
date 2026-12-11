/**
 * The agent's "computer": a Chromium page driven through Claude's computer
 * use toolset (computer_toolset_20260801). Each conversation gets its own
 * browser context, so sessions, cookies and screens never leak between runs.
 *
 * Coordinates arrive in screenshot pixels. Screenshots are taken at the
 * viewport size (1280x800 by default), which is within the model's image
 * limits, so no scaling is needed.
 */
import { BetaAbstractComputerToolset20260801 } from "@anthropic-ai/sdk/helpers/beta/toolsets";
import type Anthropic from "@anthropic-ai/sdk";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { config } from "../config";

type Shot = { data: string; mediaType: "image/jpeg" | "image/png" };
export type Frame = { data: string; mediaType: string; caption: string; url: string };

const KEY_ALIASES: Record<string, string> = {
  return: "Enter",
  enter: "Enter",
  kpenter: "Enter",
  esc: "Escape",
  escape: "Escape",
  backspace: "Backspace",
  tab: "Tab",
  space: "Space",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  pageup: "PageUp",
  pagedown: "PageDown",
  prior: "PageUp",
  next: "PageDown",
  home: "Home",
  end: "End",
  ctrl: "Control",
  control: "Control",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  super: "Meta",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  win: "Meta",
  windows: "Meta",
  capslock: "CapsLock",
  minus: "-",
  plus: "+",
  equal: "=",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  apostrophe: "'",
  grave: "`",
  bracketleft: "[",
  bracketright: "]",
};

/** Translate an xdotool-style key name ("Return", "ctrl+s", "Page_Down") to Playwright's. */
export function toPlaywrightKey(combo: string): string {
  return combo
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const norm = part.toLowerCase().replace(/[_\s-]/g, "");
      if (KEY_ALIASES[norm]) return KEY_ALIASES[norm];
      if (/^f\d{1,2}$/.test(norm)) return norm.toUpperCase();
      if (part.length === 1) return part;
      return part[0].toUpperCase() + part.slice(1);
    })
    .join("+");
}

function modifiers(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .split("+")
    .map((m) => toPlaywrightKey(m))
    .filter((m) => ["Shift", "Control", "Alt", "Meta"].includes(m));
}

let sharedBrowser: Promise<Browser> | null = null;
function browser(): Promise<Browser> {
  sharedBrowser ??= chromium
    .launch({ headless: config.browser.headless, executablePath: config.browser.executablePath })
    .catch((err) => {
      sharedBrowser = null;
      throw new Error(
        `Could not start Chromium (${(err as Error).message.split("\n")[0]}). Run "npx playwright install chromium".`,
      );
    });
  return sharedBrowser;
}

export function isAllowedUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(url.protocol)) return false;
  const allowed = config.browser.allowedHosts;
  if (allowed.length === 0) return true;
  const host = url.hostname.toLowerCase();
  return allowed.some((h) => host === h || host.endsWith(`.${h}`));
}

export class BrowserComputer extends BetaAbstractComputerToolset20260801 {
  readonly width = config.browser.width;
  readonly height = config.browser.height;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private cursor = { x: 0, y: 0 };
  lastUsed = Date.now();

  constructor(private onFrame?: (frame: Frame) => void) {
    // The SDK asks for a confirm hook on keyboard members. Approval is decided
    // earlier, in the agent loop, by the workspace's computer-use policy
    // (Settings → Computer use: auto / ask / deny), so by the time a call
    // reaches the toolset it has already been allowed.
    super({ confirm: () => true });
  }

  private async ensurePage(): Promise<Page> {
    this.lastUsed = Date.now();
    if (this.page && !this.page.isClosed()) return this.page;
    const b = await browser();
    this.context = await b.newContext({
      viewport: { width: this.width, height: this.height },
      deviceScaleFactor: 1,
    });
    // Block non-http(s) and disallowed hosts for every request the page makes.
    await this.context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank" || isAllowedUrl(url)) {
        return route.continue();
      }
      return route.abort("blockedbyclient");
    });
    this.page = await this.context.newPage();
    this.page.on("popup", async (popup) => {
      // Keep the agent on a single screen: follow popups in the main page.
      const url = popup.url();
      await popup.close().catch(() => {});
      if (url && url !== "about:blank" && isAllowedUrl(url)) await this.page?.goto(url).catch(() => {});
    });
    await this.page.setContent(
      `<html><body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#0f1115;color:#9aa3b2">
       <div style="text-align:center"><div style="font-size:42px">🖥️</div><p>Agent browser ready.<br/>Use browser_navigate to open a page.</p></div></body></html>`,
    );
    return this.page;
  }

  private async settle(page: Page): Promise<void> {
    await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(200);
  }

  private async capture(type: "jpeg" | "png" = "jpeg", clip?: { x: number; y: number; width: number; height: number }): Promise<Shot> {
    const page = await this.ensurePage();
    const buf = await page.screenshot({ type, quality: type === "jpeg" ? 72 : undefined, clip, timeout: 15000 });
    return { data: buf.toString("base64"), mediaType: type === "jpeg" ? "image/jpeg" : "image/png" };
  }

  private async frame(caption: string, shot?: Shot): Promise<void> {
    if (!this.onFrame || !this.page) return;
    try {
      const s = shot ?? (await this.capture());
      this.onFrame({ data: s.data, mediaType: s.mediaType, caption, url: this.page.url() });
    } catch {
      /* the live view is best effort */
    }
  }

  private point(coordinate: Array<number> | null | undefined): { x: number; y: number } {
    if (!coordinate) return this.cursor;
    if (coordinate.length !== 2 || coordinate.some((n) => !Number.isFinite(n))) {
      throw new Error(`coordinate must be [x, y]; got ${JSON.stringify(coordinate)}`);
    }
    const x = Math.round(coordinate[0]);
    const y = Math.round(coordinate[1]);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      throw new Error(`coordinate (${x}, ${y}) is outside the ${this.width}x${this.height} screen`);
    }
    return { x, y };
  }

  private async withModifiers<T>(page: Page, text: string | null | undefined, fn: () => Promise<T>): Promise<T> {
    const mods = modifiers(text);
    for (const m of mods) await page.keyboard.down(m);
    try {
      return await fn();
    } finally {
      for (const m of mods.reverse()) await page.keyboard.up(m);
    }
  }

  private async click(
    input: { coordinate?: Array<number> | null; text?: string | null },
    button: "left" | "right" | "middle",
    clickCount: number,
    label: string,
  ): Promise<void> {
    const page = await this.ensurePage();
    const p = this.point(input.coordinate);
    await this.withModifiers(page, input.text, async () => {
      await page.mouse.click(p.x, p.y, { button, clickCount });
    });
    this.cursor = p;
    await this.settle(page);
    void this.frame(`${label} at (${p.x}, ${p.y})`);
  }

  // ----------------------------------------------------------- toolset members

  protected async screenshot(): Promise<Shot> {
    await this.ensurePage();
    const shot = await this.capture();
    void this.frame("Screenshot", shot);
    return shot;
  }

  protected async zoom(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerZoomInput): Promise<Shot> {
    const [x0, y0, x1, y1] = input.region.map((n) => Math.round(n));
    if ([x0, y0, x1, y1].some((n) => !Number.isFinite(n)) || x1 <= x0 || y1 <= y0) {
      throw new Error(`region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0`);
    }
    const clip = {
      x: Math.max(0, x0),
      y: Math.max(0, y0),
      width: Math.min(this.width, x1) - Math.max(0, x0),
      height: Math.min(this.height, y1) - Math.max(0, y0),
    };
    if (clip.width <= 0 || clip.height <= 0) throw new Error("region is outside the screen");
    return this.capture("png", clip);
  }

  protected async left_click(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerLeftClickInput): Promise<void> {
    await this.click(input, "left", 1, "Click");
  }
  protected async right_click(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerRightClickInput): Promise<void> {
    await this.click(input, "right", 1, "Right-click");
  }
  protected async middle_click(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerMiddleClickInput): Promise<void> {
    await this.click(input, "middle", 1, "Middle-click");
  }
  protected async double_click(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerDoubleClickInput): Promise<void> {
    await this.click(input, "left", 2, "Double-click");
  }
  protected async triple_click(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerTripleClickInput): Promise<void> {
    await this.click(input, "left", 3, "Triple-click");
  }

  protected async left_click_drag(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerLeftClickDragInput): Promise<void> {
    const page = await this.ensurePage();
    const from = this.point(input.start_coordinate);
    const to = this.point(input.coordinate);
    await this.withModifiers(page, input.text, async () => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.mouse.up();
    });
    this.cursor = to;
    await this.settle(page);
    void this.frame(`Drag (${from.x}, ${from.y}) → (${to.x}, ${to.y})`);
  }

  protected async mouse_move(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerMouseMoveInput): Promise<void> {
    const page = await this.ensurePage();
    const p = this.point(input.coordinate);
    await page.mouse.move(p.x, p.y);
    this.cursor = p;
  }

  protected async left_mouse_down(): Promise<void> {
    const page = await this.ensurePage();
    await page.mouse.down();
  }

  protected async left_mouse_up(): Promise<void> {
    const page = await this.ensurePage();
    await page.mouse.up();
    await this.settle(page);
  }

  protected async cursor_position(): Promise<{ x: number; y: number }> {
    return { ...this.cursor };
  }

  protected async scroll(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerScrollInput): Promise<void> {
    const page = await this.ensurePage();
    const p = input.coordinate ? this.point(input.coordinate) : this.cursor.x || this.cursor.y ? this.cursor : { x: this.width / 2, y: this.height / 2 };
    const amount = Math.max(1, Math.min(50, Math.round(input.scroll_amount))) * 100;
    const delta = {
      up: [0, -amount],
      down: [0, amount],
      left: [-amount, 0],
      right: [amount, 0],
    }[input.scroll_direction];
    if (!delta) throw new Error(`unknown scroll_direction ${input.scroll_direction}`);
    await page.mouse.move(p.x, p.y);
    this.cursor = { x: Math.round(p.x), y: Math.round(p.y) };
    await this.withModifiers(page, input.text, () => page.mouse.wheel(delta[0], delta[1]));
    await page.waitForTimeout(250);
    void this.frame(`Scroll ${input.scroll_direction}`);
  }

  protected async type_(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerTypeInput): Promise<void> {
    const page = await this.ensurePage();
    await page.keyboard.type(input.text, { delay: 8 });
    await this.settle(page);
    void this.frame(`Type “${input.text.length > 40 ? `${input.text.slice(0, 40)}…` : input.text}”`);
  }

  protected async key(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerKeyInput): Promise<void> {
    const page = await this.ensurePage();
    const combo = toPlaywrightKey(input.text);
    const repeat = Math.max(1, Math.min(100, input.repeat ?? 1));
    for (let i = 0; i < repeat; i++) await page.keyboard.press(combo);
    await this.settle(page);
    void this.frame(`Key ${combo}${repeat > 1 ? ` ×${repeat}` : ""}`);
  }

  protected async hold_key(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerHoldKeyInput): Promise<string | void> {
    const page = await this.ensurePage();
    const keys = toPlaywrightKey(input.text).split("+");
    const seconds = Math.max(0, Math.min(30, input.duration));
    for (const k of keys) await page.keyboard.down(k);
    await page.waitForTimeout(seconds * 1000);
    for (const k of keys.reverse()) await page.keyboard.up(k);
    if (input.duration > 30) return "Held for 30s (the maximum this screen supports).";
  }

  protected async wait(_ctx: unknown, input: Anthropic.Beta.Messages.BetaComputerWaitInput): Promise<string | void> {
    const page = await this.ensurePage();
    const seconds = Math.max(0, Math.min(30, input.duration));
    await page.waitForTimeout(seconds * 1000);
    if (input.duration > 30) return "Waited 30s (the maximum this screen supports).";
  }

  // ----------------------------------------------------------- browser helpers

  async navigate(url: string): Promise<{ url: string; title: string; shot: Shot }> {
    if (!isAllowedUrl(url)) throw new Error(`Navigation to ${url} is not allowed (http/https only; see CRM_BROWSER_ALLOWED_HOSTS)`);
    const page = await this.ensurePage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(300);
    const shot = await this.capture();
    void this.frame(`Open ${url}`, shot);
    return { url: page.url(), title: await page.title(), shot };
  }

  async readPage(): Promise<{ url: string; title: string; text: string; links: { text: string; href: string }[] }> {
    const page = await this.ensurePage();
    const data = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll("a[href]"))
        .slice(0, 80)
        .map((a) => ({ text: (a.textContent ?? "").trim().slice(0, 80), href: (a as HTMLAnchorElement).href }));
      return { text: document.body?.innerText ?? "", links };
    });
    const text = data.text.length > 30000 ? `${data.text.slice(0, 30000)}… [truncated]` : data.text;
    return { url: page.url(), title: await page.title(), text, links: data.links };
  }

  async currentFrame(): Promise<Frame | null> {
    if (!this.page || this.page.isClosed()) return null;
    const s = await this.capture();
    return { data: s.data, mediaType: s.mediaType, caption: "Current screen", url: this.page.url() };
  }

  async dispose(): Promise<void> {
    await this.context?.close().catch(() => {});
    this.context = null;
    this.page = null;
    await this.close().catch(() => {});
  }
}

const computers = new Map<string, BrowserComputer>();

export function computerFor(conversationId: string, onFrame?: (frame: Frame) => void): BrowserComputer {
  let c = computers.get(conversationId);
  if (!c) {
    c = new BrowserComputer(onFrame);
    computers.set(conversationId, c);
  }
  return c;
}

export function existingComputer(conversationId: string): BrowserComputer | undefined {
  return computers.get(conversationId);
}

/** Close browser contexts idle for more than `idleMs`. */
export async function reapIdleComputers(idleMs = 20 * 60_000): Promise<void> {
  for (const [id, c] of computers) {
    if (Date.now() - c.lastUsed > idleMs) {
      computers.delete(id);
      await c.dispose();
    }
  }
}

export async function shutdownBrowsers(): Promise<void> {
  for (const c of computers.values()) await c.dispose();
  computers.clear();
  if (sharedBrowser) {
    const b = await sharedBrowser.catch(() => null);
    sharedBrowser = null;
    await b?.close().catch(() => {});
  }
}

export type { Shot };
