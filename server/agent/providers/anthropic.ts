/**
 * Claude via the Messages API (beta namespace, for server-side refusal
 * fallbacks and context editing). One streamed request per agent turn; the
 * agent loop in runner.ts owns tool execution and approvals.
 */
import Anthropic from "@anthropic-ai/sdk";
import { config } from "../../config";
import { toolDefinitions } from "../tools";
import type { BetaMessage, ModelProvider, TurnCallbacks, TurnRequest } from "./types";

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsStreaming;

export const COMPUTER_TOOLSET: Anthropic.Beta.Messages.BetaComputerToolset20260801 = {
  type: "computer_toolset_20260801",
};

export class AnthropicProvider implements ModelProvider {
  readonly name = "anthropic" as const;
  readonly label: string;
  private client: Anthropic;

  constructor(client?: Anthropic) {
    this.client =
      client ??
      new Anthropic({
        ...(config.anthropicBaseURL ? { baseURL: config.anthropicBaseURL } : {}),
        maxRetries: 3,
      });
    this.label = `Claude (${config.model})`;
  }

  buildParams(req: TurnRequest): CreateParams {
    const betas: string[] = [];
    const params: CreateParams = {
      model: config.model,
      max_tokens: config.maxTokens,
      stream: true,
      system: req.system,
      messages: req.messages,
      tools: [...toolDefinitions(), COMPUTER_TOOLSET],
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: config.effort },
      // Automatic prompt caching: the system prompt, tools and history are a stable prefix.
      cache_control: { type: "ephemeral" },
    };
    if (config.fallbacks) {
      betas.push("server-side-fallback-2026-07-01");
      params.fallbacks = "default";
    }
    if (config.contextEditing) {
      betas.push("context-management-2025-06-27");
      params.context_management = { edits: [{ type: "clear_tool_uses_20250919" }] };
    }
    if (betas.length) params.betas = betas;
    return params;
  }

  async createTurn(req: TurnRequest, cb: TurnCallbacks): Promise<BetaMessage> {
    const params = this.buildParams(req);
    for (let attempt = 0; ; attempt++) {
      const { stream: _stream, ...body } = params;
      const stream = this.client.beta.messages.stream(body, { signal: req.signal });
      try {
        for await (const event of stream) {
          if (event.type === "content_block_delta") {
            if (event.delta.type === "text_delta") cb.onText(event.delta.text);
            else if (event.delta.type === "thinking_delta") cb.onThinking(event.delta.thinking);
          }
        }
        return await stream.finalMessage();
      } catch (err) {
        // API errors (4xx/5xx) were already retried by the SDK where that helps.
        // A dropped connection or an unparseable streamed tool input is not an
        // APIError: re-issue the same turn a couple of times.
        if (err instanceof Anthropic.APIError || req.signal.aborted || attempt >= 2) throw err;
        cb.onReset();
      }
    }
  }
}
