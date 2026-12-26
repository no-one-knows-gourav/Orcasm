import type { Graph } from '../graph/graph.js';
import { runWithEvents } from '../runtime/run-with-events.js';
import type { MediaOpener } from '../media/open-media.js';
import type { TaskRunner } from '../scheduler/scheduler.js';
import type { MemoryPressure } from '../system/memory-monitor.js';
import type { SessionEvent, TimedEvent } from '../runtime/events.js';

export interface SessionOptions {
  graph: Graph;
  scheduler: TaskRunner;
  /** The project folder that agents work in. */
  folder: string;
  /** Files that no agent may change. */
  protect?: string[];
  /** See RunOptions. */
  openMedia?: MediaOpener;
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
  #addToRun: ((event: SessionEvent) => void) | null = null;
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
    this.#addToRun?.({ type: 'pressure', level });
  }

  /** Never throws. */
  async #execute(prompt: string, signal: AbortSignal): Promise<void> {
    const { graph, scheduler, folder, protect, openMedia } = this.#options;
    let end: TimedEvent | null = null;
    try {
      await runWithEvents(graph, {
        scheduler,
        folder,
        protect,
        openMedia,
        prompt,
        signal,
        nextGateId: () => ++this.#lastGateId,
        onStart: (add) => {
          this.#addToRun = add;
          if (this.#pressure !== 'normal') add({ type: 'pressure', level: this.#pressure });
        },
        // The "end" is announced below, when a new run can be started.
        onEvent: (event) => (event.type === 'end' ? (end = event) : this.#add(event)),
        onApproval: async (_request, id) => {
          const { promise, resolve } = Promise.withResolvers<boolean>();
          this.#openGates.set(id, resolve);
          const approved = await promise;
          this.#openGates.delete(id);
          return approved;
        },
      });
    } catch {
      // The "end" event says what went wrong.
    }
    this.#openGates.clear();
    this.#addToRun = null;
    this.#run = null;
    if (end) this.#add(end);
  }

  #add(event: TimedEvent): void {
    this.events.push(event);
    this.#options.onEvent?.(event);
    this.#changed.resolve();
    this.#changed = Promise.withResolvers();
  }
}
