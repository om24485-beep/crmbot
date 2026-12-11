import type Anthropic from "@anthropic-ai/sdk";

export type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
export type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
export type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export interface TurnRequest {
  system: string;
  messages: BetaMessageParam[];
  signal: AbortSignal;
}

export interface TurnCallbacks {
  onText: (delta: string) => void;
  onThinking: (delta: string) => void;
  /** A turn is being re-issued; discard any partial output already shown. */
  onReset: () => void;
}

export interface ModelProvider {
  readonly name: "anthropic" | "scripted";
  /** Human readable label for the UI. */
  readonly label: string;
  createTurn(req: TurnRequest, cb: TurnCallbacks): Promise<BetaMessage>;
}
