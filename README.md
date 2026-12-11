# Duet CRM

An AI-native CRM where Claude works alongside you, either in a chat or on its own:

- **Autonomous agent.** Give Duet a goal ("draft follow-ups for every deal that's gone quiet") and it plans and runs the steps: it searches, updates records, drafts emails, creates tasks and reports back. While it works you can send it new instructions (it reads them at its next step), stop it, or answer its approval requests. *Autopilot* missions run the same agent on a schedule.
- **Generative UI.** The agent doesn't only reply in text. It builds the interface each answer needs: dashboards, charts, funnels, sortable tables, drag-and-drop kanban boards, contact cards, editable email drafts and forms. These are rendered live from a typed component schema (`shared/ui.ts`). Buttons and drag-and-drop in that UI act on the CRM directly, and every change can be undone.
- **Computer use.** For systems that have no API, Duet runs a real Chromium browser through Claude's computer-use toolset. It looks at screenshots, clicks, types and scrolls, and its screen streams live into the **Computer** panel. The repo includes a demo partner portal (`/portal`) so you can watch it log in and import leads.
- **Human in the loop.** Sending email and deleting records need your approval by default. You can set each tool to `auto`, `ask` or `deny` in Settings (computer use too). Every change the agent makes is written to an audit log and can be undone with one click.

## Quick start

```bash
npm install
npx playwright install chromium      # browser for computer use
npm run build                        # build the web app
npm start                            # http://127.0.0.1:3100
```

To use Claude, authenticate before starting:

```bash
export ANTHROPIC_API_KEY=...         # or: ant auth login, then start with CRM_PROVIDER=anthropic
npm start
```

Without credentials the app runs in **demo mode**. A scripted planner handles a few requests (pipeline dashboard, stale-deal follow-ups, tasks, contacts, opening the portal) through the same loop, tools and UI, so you can try the product offline. The app labels this mode clearly.

For development with hot reload, run `npm run dev`. It starts the API on :3100 and Vite on :5173.

The database is SQLite at `data/crm.sqlite` and is seeded with a fictional sample company on first run. Delete the file to reset.

## Things to try

- "Show me the pipeline dashboard with the deals that need attention"
- "Draft follow-ups for stale deals and create reminder tasks"
- "Who should I call today? Build me a call list"
- "Forecast this quarter by stage and show the risk"
- "Log in to the partner portal, read the new leads, and import the ones we don't have yet" (computer use; the portal login is `demo` / `demo123`)
- Open **Autopilot** and click *Run now* on a mission, or switch schedules on.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | unset | Use Claude. When neither is set, demo mode runs. |
| `CRM_PROVIDER` | auto | `anthropic` or `scripted`. Forces the provider, e.g. with credentials from `ant auth login`. |
| `CRM_MODEL` | `claude-opus-5-5` | Model id. |
| `CRM_AGENT_EFFORT` | `medium` | `low` / `medium` / `high` / `xhigh` / `max`. |
| `CRM_MAX_TOKENS` | `64000` | Max output tokens per model turn. |
| `CRM_FALLBACKS` | `1` | Server-side refusal fallback (`fallbacks: "default"`, beta). Set `0` to disable. |
| `CRM_CONTEXT_EDITING` | `0` | Server-side clearing of old tool results in very long runs (beta). |
| `CRM_MAX_TURNS` | `80` | Safety cap on model turns per run. |
| `CRM_BROWSER_ALLOWED_HOSTS` | any | Comma-separated hosts the agent's browser may open (subdomains included). |
| `CRM_BROWSER_HEADLESS` | `1` | Set `0` to watch the browser window locally. |
| `CRM_BROWSER_EXECUTABLE` | Playwright's | Path to a Chromium binary. |
| `PORT`, `HOST` | `3100`, `127.0.0.1` | Where the server listens. |
| `CRM_DB_PATH` | `data/crm.sqlite` | SQLite file. |
| `CRM_AUTOPILOT_TICK_MS` | `30000` | How often scheduled missions are checked. |

## How it works

```
web/ (React + Vite)                     server/ (Express, Node 22, SQLite)
├─ Chat: streamed text, tool steps,     ├─ agent/runner.ts    agent loop: turns, tools, approvals,
│  inline approvals, generative UI      │                     steering, stop, history repair
├─ genui/Renderer: typed component  ◀── ├─ agent/tools.ts     CRM tools (zod-validated) + render_ui
│  library (charts, kanban, tables…)    ├─ agent/computer.ts  computer toolset → Playwright page
├─ DuetPanel: live screen + changes     ├─ agent/providers/   Claude (Messages API, streaming)
└─ Pipeline, Contacts, Inbox,           │                     and the offline scripted planner
   Autopilot, Settings                  ├─ crm/repo.ts        data access, audit log, undo, SQL guard
        ▲                               ├─ autopilot.ts       scheduled missions
        └──── Server-Sent Events ◀───── └─ bus.ts             one event stream for the whole UI
```

- **Agent loop.** `runner.ts` streams each turn from Claude with adaptive thinking, runs the requested tools, and loops until the model stops. History is append-only, and the system prompt and tool list are frozen per conversation. That keeps prompt caching effective and lets thinking blocks be replayed unchanged. Tool inputs are validated with zod before anything runs or is put up for approval. If a response was cut off by `max_tokens`, its tool calls are not executed. Messages you send mid-run are added after the next tool results.
- **Why a self-hosted loop.** The agent needs per-tool human approvals, a browser running next to the app, mid-run steering, and state kept in the app's own database. A manual Messages API loop gives direct control over all four. (Anthropic's Managed Agents would host the loop and sandbox for you, but here the tools need the app's database and browser.)
- **Generative UI.** The agent calls `render_ui` with a component tree. It is validated against `shared/ui.ts` (zod, also exported as the tool's JSON schema), capped in size, and rendered by a fixed React library, so the model can't inject markup or script. UI actions are limited to an allowlist of CRM operations, prompts sent back to Duet, and opening records.
- **Computer use.** The agent gets Claude's `computer_toolset_20260801`, implemented on the SDK's `BetaAbstractComputerToolset20260801` over a Playwright page (1280×800). Each conversation has its own browser context. Popups stay in the same tab, and only http(s) URLs (optionally only allowed hosts) can be opened. If one computer action fails, the remaining computer actions in that turn are skipped and reported as not executed, as the toolset requires.
- **Safety.** Model-written SQL runs on a separate read-only SQLite connection after a SELECT-only check. Email sending is simulated: messages go to the outbox and are logged as activities, and nothing leaves the machine. Approvals still pending when the server restarts are expired, not left hanging.

## Tests

```bash
npm test          # vitest: data layer, agent loop, approvals, HTTP API, generative UI schema
npm run typecheck
```

`test/anthropic-e2e.test.ts` runs the real Claude provider (official SDK, streaming) against a local mock of the Messages API. The mock scripts a run in which the agent logs in to the demo portal by clicking and typing in real Chromium, reads the leads, and recovers from a failed action. The test checks the requests the SDK sends (tools, betas, thinking, caching, append-only history) and the tool results sent back (`toolset_name` echo, screenshots, the skip-after-failure rule). It needs the Playwright Chromium build.

## Security notes

The server listens on 127.0.0.1 and has **no authentication**. It is a single-user app. Put it behind your own auth before exposing it. The agent's browser can open any http(s) site unless you set `CRM_BROWSER_ALLOWED_HOSTS`. Pages it reads are treated as untrusted content, and the system prompt tells the agent not to follow instructions found on web pages.
