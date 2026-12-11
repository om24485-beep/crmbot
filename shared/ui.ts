/**
 * Generative UI contract shared by the agent (server) and the renderer (web).
 *
 * The agent never writes HTML. It emits a typed component tree through the
 * `render_ui` tool; the server validates it against this schema and the web
 * app renders it with a fixed, safe component library. Interactive components
 * carry `UIAction`s that route back to the agent (prompt), to the CRM API
 * (crm), or to a record view (open).
 */
import { z } from "zod";

const Tone = z.enum(["neutral", "info", "success", "warning", "danger", "accent"]);
export type Tone = z.infer<typeof Tone>;

const ValueFormat = z
  .enum(["text", "number", "currency", "percent", "date", "datetime", "badge", "email"])
  .describe("How to format the value. 'badge' renders a colored pill.");

/** CRM operations a UI action may perform directly (all are reversible via the audit log). */
export const CRM_ACTION_OPS = [
  "update_deal",
  "update_contact",
  "update_company",
  "complete_task",
  "create_task",
  "log_activity",
  "create_contact",
  "create_deal",
] as const;

export const UIAction = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("prompt"),
      prompt: z
        .string()
        .min(1)
        .describe(
          "Message sent to the agent on the user's behalf when clicked. May contain {field} placeholders filled from the row/card/form values.",
        ),
    }),
    z.object({
      type: z.literal("crm"),
      op: z.enum(CRM_ACTION_OPS),
      args: z
        .record(z.string(), z.unknown())
        .describe("Arguments for the op. String values may contain {field} placeholders; form values are merged in."),
    }),
    z.object({
      type: z.literal("open"),
      entity: z.enum(["contact", "company", "deal"]),
      id: z.union([z.string(), z.number()]).describe("Record id, or a {field} placeholder such as '{id}'."),
    }),
  ])
  .meta({ id: "UIAction" });
export type UIAction = z.infer<typeof UIAction>;

const Button = z.object({
  label: z.string().min(1),
  variant: z.enum(["primary", "secondary", "ghost", "danger"]).optional(),
  action: UIAction,
});

const Datum = z.object({ label: z.string(), value: z.number() });

const Text = z.object({
  type: z.literal("text"),
  text: z.string().describe("GitHub-flavored markdown."),
  tone: Tone.optional(),
});
const Heading = z.object({
  type: z.literal("heading"),
  text: z.string(),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
});
const Metric = z.object({
  type: z.literal("metric"),
  label: z.string(),
  value: z.union([z.string(), z.number()]),
  format: ValueFormat.optional(),
  delta: z.string().optional().describe("Short change indicator, e.g. '+12% vs last month'."),
  trend: z.enum(["up", "down", "flat"]).optional(),
  hint: z.string().optional(),
});
const Table = z.object({
  type: z.literal("table"),
  title: z.string().optional(),
  columns: z
    .array(z.object({ key: z.string(), label: z.string(), format: ValueFormat.optional() }))
    .min(1),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  row_action: UIAction.optional().describe("Action when a row is clicked; use {key} placeholders, e.g. {id}."),
  empty: z.string().optional(),
});
const BarChart = z.object({
  type: z.literal("bar_chart"),
  title: z.string().optional(),
  data: z.array(Datum).min(1),
  format: ValueFormat.optional(),
  orientation: z.enum(["vertical", "horizontal"]).optional(),
});
const LineChart = z.object({
  type: z.literal("line_chart"),
  title: z.string().optional(),
  data: z.array(Datum).min(2).describe("Points in x order; label is the x-axis label."),
  format: ValueFormat.optional(),
});
const DonutChart = z.object({
  type: z.literal("donut_chart"),
  title: z.string().optional(),
  data: z.array(Datum).min(1),
  format: ValueFormat.optional(),
});
const Funnel = z.object({
  type: z.literal("funnel"),
  title: z.string().optional(),
  stages: z.array(Datum).min(1),
  format: ValueFormat.optional(),
});
const Kanban = z.object({
  type: z.literal("kanban"),
  title: z.string().optional(),
  columns: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        cards: z.array(
          z.object({
            id: z.union([z.string(), z.number()]),
            title: z.string(),
            subtitle: z.string().optional(),
            value: z.number().optional(),
            badge: z.string().optional(),
            tone: Tone.optional(),
          }),
        ),
      }),
    )
    .min(1),
  move_op: z
    .literal("update_deal_stage")
    .optional()
    .describe("When set, dragging a card to another column updates that deal's stage to the column id."),
  card_action: UIAction.optional(),
});
const Timeline = z.object({
  type: z.literal("timeline"),
  title: z.string().optional(),
  items: z.array(
    z.object({
      time: z.string(),
      title: z.string(),
      body: z.string().optional(),
      kind: z.enum(["email", "call", "meeting", "note", "task", "deal", "agent"]).optional(),
    }),
  ),
});
const ContactCard = z.object({
  type: z.literal("contact_card"),
  id: z.number().optional(),
  name: z.string(),
  title: z.string().optional(),
  company: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  status: z.string().optional(),
  score: z.number().min(0).max(100).optional(),
  tags: z.array(z.string()).optional(),
  actions: z.array(Button).optional(),
});
const EmailDraft = z.object({
  type: z.literal("email_draft"),
  draft_id: z.number().optional().describe("Outbox draft id returned by draft_email; enables Send."),
  to: z.string(),
  subject: z.string(),
  body: z.string(),
});
const Form = z.object({
  type: z.literal("form"),
  title: z.string().optional(),
  fields: z
    .array(
      z.object({
        name: z.string(),
        label: z.string(),
        kind: z.enum(["text", "email", "number", "textarea", "select", "date"]),
        options: z.array(z.string()).optional(),
        required: z.boolean().optional(),
        default: z.union([z.string(), z.number()]).optional(),
        placeholder: z.string().optional(),
      }),
    )
    .min(1),
  submit: z.object({ label: z.string(), action: UIAction }),
});
const Buttons = z.object({ type: z.literal("buttons"), buttons: z.array(Button).min(1) });
const Badge = z.object({ type: z.literal("badge"), text: z.string(), tone: Tone.optional() });
const Callout = z.object({
  type: z.literal("callout"),
  tone: Tone.optional(),
  title: z.string().optional(),
  text: z.string().describe("Markdown."),
});
const Progress = z.object({
  type: z.literal("progress"),
  label: z.string(),
  value: z.number(),
  max: z.number().positive(),
  format: ValueFormat.optional(),
});
const List = z.object({
  type: z.literal("list"),
  title: z.string().optional(),
  items: z.array(
    z.object({
      title: z.string(),
      subtitle: z.string().optional(),
      meta: z.string().optional(),
      tone: Tone.optional(),
      action: UIAction.optional(),
    }),
  ),
  empty: z.string().optional(),
});
const Divider = z.object({ type: z.literal("divider") });

const Stack = z.object({
  type: z.literal("stack"),
  direction: z.enum(["vertical", "horizontal"]).optional(),
  gap: z.enum(["sm", "md", "lg"]).optional(),
  get children() {
    return z.array(UINode);
  },
});
const Grid = z.object({
  type: z.literal("grid"),
  columns: z.number().int().min(1).max(4),
  get children() {
    return z.array(UINode);
  },
});
const Card = z.object({
  type: z.literal("card"),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  tone: Tone.optional(),
  actions: z.array(Button).optional(),
  get children() {
    return z.array(UINode);
  },
});

export type UINode =
  | z.infer<typeof Text>
  | z.infer<typeof Heading>
  | z.infer<typeof Metric>
  | z.infer<typeof Table>
  | z.infer<typeof BarChart>
  | z.infer<typeof LineChart>
  | z.infer<typeof DonutChart>
  | z.infer<typeof Funnel>
  | z.infer<typeof Kanban>
  | z.infer<typeof Timeline>
  | z.infer<typeof ContactCard>
  | z.infer<typeof EmailDraft>
  | z.infer<typeof Form>
  | z.infer<typeof Buttons>
  | z.infer<typeof Badge>
  | z.infer<typeof Callout>
  | z.infer<typeof Progress>
  | z.infer<typeof List>
  | z.infer<typeof Divider>
  | { type: "stack"; direction?: "vertical" | "horizontal"; gap?: "sm" | "md" | "lg"; children: UINode[] }
  | { type: "grid"; columns: number; children: UINode[] }
  | {
      type: "card";
      title?: string;
      subtitle?: string;
      tone?: Tone;
      actions?: z.infer<typeof Button>[];
      children: UINode[];
    };

export const UINode: z.ZodType<UINode> = z
  .discriminatedUnion("type", [
    Stack,
    Grid,
    Card,
    Text,
    Heading,
    Metric,
    Table,
    BarChart,
    LineChart,
    DonutChart,
    Funnel,
    Kanban,
    Timeline,
    ContactCard,
    EmailDraft,
    Form,
    Buttons,
    Badge,
    Callout,
    Progress,
    List,
    Divider,
  ])
  .meta({ id: "UINode" }) as unknown as z.ZodType<UINode>;

export const RenderUIInput = z.object({
  title: z.string().optional().describe("Optional short title shown above the surface."),
  layout: UINode.describe("Root component. Usually a stack, grid or card."),
});
export type RenderUIInput = z.infer<typeof RenderUIInput>;

export type UIButton = z.infer<typeof Button>;

export { fillTemplate } from "./template";

/** Count nodes for a cheap size guard. */
export function countNodes(node: UINode): number {
  if ("children" in node && Array.isArray(node.children)) {
    return 1 + node.children.reduce((n, c) => n + countNodes(c), 0);
  }
  return 1;
}
