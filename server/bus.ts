import { EventEmitter } from "node:events";
import type { AgentEvent } from "../shared/events";

/** In-process pub/sub for everything the browser needs to hear about. */
class Bus {
  private emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(0);
  }
  publish(event: AgentEvent): void {
    this.emitter.emit("event", event);
  }
  subscribe(fn: (event: AgentEvent) => void): () => void {
    this.emitter.on("event", fn);
    return () => this.emitter.off("event", fn);
  }
}

export const bus = new Bus();

export function dataChanged(...entities: string[]): void {
  bus.publish({ type: "data_changed", entities });
}
