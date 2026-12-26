import type { Graph } from '../graph/graph.js';
import { runGraph } from '../runtime/run-graph.js';
import type { Scheduler } from '../scheduler/scheduler.js';
import type { MemoryPressure } from '../system/memory-monitor.js';
import type { SessionEvent, TimedEvent } from './events.js';

export interface SessionOptions {
  graph: Graph;
  scheduler: Scheduler;
  /** The project folder that agents work in. */
  folder: string;
  /** Called for every event, for example to record it. */
  onEvent?: (event: TimedEvent) => void;
}

/** Runs a graph whenever asked to, and remembers what happened in the last run. */
export class Session {
  /** The events of the last run. A new run starts a new list. */
  events: TimedEvent[] = [];

  readonly #options: SessionOptions;
  readonly #openGates = new Map<number, (approved: boolean) => void>();
  #changed = Promise.withResolvers<void>();
  #lastGateId = 0;
  #startedAt = 0;
  #pressure: MemoryPressure = 'normal';
  #run: { stop: AbortController; finished: Promise<void> } | null = null;

  constructor(options: SessionOptions) {
    this.#options = options;
  }

  /** Resolves at the next event. */
  get changed(): Promise<void> {
    return this.#changed.promise;
  }

  /** Returns false if a run is in progress already. */
  start(prompt: string): boolean {
    if (this.#run) return false;
    this.events = [];
    this.#startedAt = performance.now();
    const stop = new AbortController();
    this.#run = { stop, finished: this.#execute(prompt, stop.signal) };
    return true;
  }

  async stop(): Promise<void> {
    this.#run?.stop.abort();
    await this.#run?.finished;
  }

  /**
   * Answers the gate event with this id. Returns false if it was answered
   * before: a late second click must not approve the next request unseen.
   */
  decide(id: number, approved: boolean): boolean {
    const answer = this.#openGates.get(id);
    answer?.(approved);
    return answer !== undefined;
  }

  setMemoryPressure(level: MemoryPressure): void {
    this.#pressure = level;
    this.#options.scheduler.setMemoryPressure(level);
    if (this.#run) this.#add({ type: 'pressure', level });
  }

  /** Never throws. */
  async #execute(prompt: string, signal: AbortSignal): Promise<void> {
    const { graph, scheduler, folder } = this.#options;
    this.#add({ type: 'start', prompt });
    if (this.#pressure !== 'normal') this.#add({ type: 'pressure', level: this.#pressure });

    let end: SessionEvent;
    try {
      const { reason } = await runGraph(graph, {
        scheduler,
        folder,
        prompt,
        signal,
        onEvent: (event) => this.#add(event),
        onGate: async (request) => {
          const node = request.gate;
          const id = ++this.#lastGateId;
          const { promise, resolve } = Promise.withResolvers<boolean>();
          this.#openGates.set(id, resolve);
          this.#add({ type: 'gate', id, node, request });
          const approved = await promise;
          this.#openGates.delete(id);
          this.#add({ type: 'decision', id, node, approved });
          return approved ? request.text : null;
        },
      });
      end = { type: 'end', reason, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      end = { type: 'end', reason: 'failed', error: message };
    }
    this.#openGates.clear();
    this.#run = null;
    this.#add(end);
  }

  #add(event: SessionEvent): void {
    const timed = { at: Math.round(performance.now() - this.#startedAt), ...event };
    this.events.push(timed);
    this.#options.onEvent?.(timed);
    this.#changed.resolve();
    this.#changed = Promise.withResolvers();
  }
}
