import { useState } from "react";
import { cx } from "../lib/format";

export interface ToolStep {
  id: string;
  name: string;
  input: Record<string, unknown>;
  computer: boolean;
  /** undefined while running */
  result?: { isError: boolean; text: string; images: { data: string; mediaType: string }[] };
  liveStatus?: string;
}

const LABELS: Record<string, string> = {
  search_crm: "Searched CRM",
  list_contacts: "Listed contacts",
  get_contact: "Opened contact",
  create_contact: "Created contact",
  update_contact: "Updated contact",
  list_companies: "Listed companies",
  get_company: "Opened company",
  create_company: "Created company",
  update_company: "Updated company",
  list_deals: "Listed deals",
  get_deal: "Opened deal",
  create_deal: "Created deal",
  update_deal: "Updated deal",
  log_activity: "Logged activity",
  create_task: "Created task",
  complete_task: "Completed task",
  list_tasks: "Listed tasks",
  pipeline_summary: "Analysed pipeline",
  query_crm_sql: "Ran analysis query",
  draft_email: "Drafted email",
  send_email: "Sent email",
  delete_record: "Deleted record",
  save_memory: "Saved memory",
  browser_navigate: "Opened page",
  browser_read_page: "Read page",
  screenshot: "Took screenshot",
  zoom: "Zoomed in",
  left_click: "Clicked",
  right_click: "Right-clicked",
  middle_click: "Middle-clicked",
  double_click: "Double-clicked",
  triple_click: "Triple-clicked",
  left_click_drag: "Dragged",
  mouse_move: "Moved mouse",
  left_mouse_down: "Mouse down",
  left_mouse_up: "Mouse up",
  cursor_position: "Read cursor",
  scroll: "Scrolled",
  type: "Typed",
  key: "Pressed key",
  hold_key: "Held key",
  wait: "Waited",
};

/** Present-tense labels for actions that have not (or not yet) happened. */
const PENDING_LABELS: Record<string, string> = {
  send_email: "Send email",
  delete_record: "Delete record",
  update_deal: "Update deal",
  update_contact: "Update contact",
  update_company: "Update company",
  create_contact: "Create contact",
  create_deal: "Create deal",
  create_company: "Create company",
};

function detail(step: ToolStep): string {
  const i = step.input ?? {};
  const coord = Array.isArray(i.coordinate) ? ` (${(i.coordinate as number[]).join(", ")})` : "";
  switch (step.name) {
    case "type":
      return ` “${String(i.text ?? "").slice(0, 40)}”`;
    case "key":
    case "hold_key":
      return ` ${String(i.text ?? "")}`;
    case "scroll":
      return ` ${String(i.scroll_direction ?? "")}${coord}`;
    case "browser_navigate":
      return ` ${String(i.url ?? "")}`;
    case "search_crm":
      return ` “${String(i.query ?? "")}”`;
    case "draft_email":
      return i.subject ? ` “${String(i.subject)}”` : "";
    case "create_task":
      return i.subject ? ` “${String(i.subject)}”` : "";
    case "update_deal":
      return i.stage ? ` → ${String(i.stage)}` : "";
    case "query_crm_sql":
      return "";
    default:
      return coord;
  }
}

function icon(step: ToolStep): string {
  if (step.computer) return "🖱";
  if (step.name.startsWith("browser_")) return "🌐";
  if (/^(list|get|search|pipeline|query)/.test(step.name)) return "⌕";
  if (/email/.test(step.name)) return "✉";
  if (/task/.test(step.name)) return "☑";
  if (/memory/.test(step.name)) return "✦";
  return "✎";
}

function StepRow({ step, onImage }: { step: ToolStep; onImage: (src: string) => void }) {
  const [open, setOpen] = useState(false);
  const status = step.result ? (step.result.isError ? "error" : "ok") : step.liveStatus === "awaiting_approval" ? "waiting" : "running";
  return (
    <div className={cx("step", `step-${status}`)}>
      <button className="step-row" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="step-icon">{icon(step)}</span>
        <span className="step-label">
          {(status === "ok" ? undefined : PENDING_LABELS[step.name]) ?? LABELS[step.name] ?? step.name}
          <span className="step-detail">{detail(step)}</span>
        </span>
        <span className="step-status">
          {status === "running" ? <span className="spinner" /> : status === "waiting" ? "awaiting approval" : status === "error" ? "failed" : "✓"}
        </span>
      </button>
      {step.result?.images.length ? (
        <div className="step-shots">
          {step.result.images.map((img, i) => {
            const src = `data:${img.mediaType};base64,${img.data}`;
            return <img key={i} src={src} alt="Screenshot" onClick={() => onImage(src)} />;
          })}
        </div>
      ) : null}
      {open && (
        <div className="step-body">
          <div className="step-section">Input</div>
          <pre>{JSON.stringify(step.input, null, 2)}</pre>
          {step.result && (
            <>
              <div className="step-section">{step.result.isError ? "Error" : "Result"}</div>
              <pre>{step.result.text.length > 4000 ? `${step.result.text.slice(0, 4000)}…` : step.result.text || "OK"}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ToolSteps({ steps, onImage }: { steps: ToolStep[]; onImage: (src: string) => void }) {
  const running = steps.some((s) => !s.result);
  const failed = steps.filter((s) => s.result?.isError).length;
  const [open, setOpen] = useState(false);
  const expanded = open || running || steps.length <= 2;
  const shots = steps.flatMap((s) => s.result?.images ?? []);
  return (
    <div className="steps">
      {!expanded ? (
        <button className="steps-summary" onClick={() => setOpen(true)}>
          <span className="step-icon">⚙</span>
          {steps.length} steps · {Array.from(new Set(steps.map((s) => LABELS[s.name] ?? s.name))).slice(0, 3).join(", ")}
          {steps.length > 3 ? "…" : ""}
          {failed > 0 && <span className="tone-text-danger"> · {failed} failed</span>}
          {shots.length > 0 && <span className="muted"> · {shots.length} screenshots</span>}
          <span className="chev">▸</span>
        </button>
      ) : (
        <>
          {steps.length > 2 && !running && (
            <button className="steps-summary open" onClick={() => setOpen(false)}>
              <span className="step-icon">⚙</span>
              {steps.length} steps <span className="chev">▾</span>
            </button>
          )}
          {steps.map((s) => <StepRow key={s.id} step={s} onImage={onImage} />)}
        </>
      )}
    </div>
  );
}
