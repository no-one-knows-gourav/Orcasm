import type { Engine, GenerationEvent, GenerationRequest } from '../engines/engine.js';
import { PRIORITIES, type Priority } from './priority.js';

/**
 * - `QUEUED`: waiting for its first turn. Uses no model memory.
 * - `RUNNING`: producing tokens.
 * - `SUSPENDED`: paused partway. Its context stays in memory.
 * - `DONE`, `CANCELLED`, `FAILED`: finished.
 */
export type TaskState =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUSPENDED'
  | 'DONE'
  | 'CANCELLED'
  | 'FAILED';

export interface TaskOptions {
  /** Default: interactive. */
  priority?: Priority;
  onState?: (state: TaskState) => void;
}

export interface SchedulerOptions {
  /** How many tasks may hold model memory at once. */
  maxInMemory?: number;
  /** A background task that waited this long is treated as interactive. */
  promoteAfterMs?: number;
}

interface Task {
  request: GenerationRequest;
  signal: AbortSignal;
  onState: (state: TaskState) => void;
  state: TaskState;
  /** Position in PRIORITIES. Higher is more urgent. */
  level: number;
  waitingSince: number;
  /** Set at the first turn. From then on, the task uses model memory. */
  events: AsyncIterator<GenerationEvent> | null;
  /** Produced, but not yet collected by the caller. */
  buffer: GenerationEvent[];
  failure: { error: unknown } | null;
  /** Tells the caller that there is something new to look at. */
  notify: () => void;
}

const INTERACTIVE = PRIORITIES.indexOf('interactive');
const MAX_BUFFERED_EVENTS = 32;

/**
 * Shares one engine between many tasks. One task runs at a time.
 *
 * After every token it checks who should run next, so an urgent task takes
 * over within one token. The paused task later continues where it stopped.
 * A scheduler is itself an Engine, so it fits wherever an engine does.
 */
export class Scheduler implements Engine {
  readonly #engine: Engine;
  readonly #maxInMemory: number;
  readonly #promoteAfterMs: number;
  readonly #tasks = new Set<Task>(); // in order of arrival
  #current: Task | null = null;
  #looping = false;

  constructor(engine: Engine, options: SchedulerOptions = {}) {
    this.#engine = engine;
    this.#maxInMemory = options.maxInMemory ?? 4;
    this.#promoteAfterMs = options.promoteAfterMs ?? 30_000;
  }

  async *generate(
    request: GenerationRequest,
    signal: AbortSignal,
    options: TaskOptions = {},
  ): AsyncGenerator<GenerationEvent> {
    const callerLeft = new AbortController();
    const task: Task = {
      request,
      signal: AbortSignal.any([signal, callerLeft.signal]),
      onState: options.onState ?? (() => {}),
      state: 'QUEUED',
      level: PRIORITIES.indexOf(options.priority ?? 'interactive'),
      waitingSince: Date.now(),
      events: null,
      buffer: [],
      failure: null,
      notify: () => {},
    };
    task.signal.addEventListener('abort', () => this.#wake());
    this.#tasks.add(task);
    task.onState('QUEUED');
    this.#wake();

    try {
      while (true) {
        const event = task.buffer.shift();
        if (event) {
          this.#wake(); // there is room in the buffer again
          yield event;
          if (event.type === 'done') return;
        } else if (task.failure) {
          throw task.failure.error;
        } else {
          await new Promise<void>((resolve) => (task.notify = resolve));
        }
      }
    } finally {
      callerLeft.abort();
    }
  }

  /** Starts the loop if it is not running already. */
  #wake(): void {
    if (this.#looping) return;
    this.#looping = true;
    void this.#loop();
  }

  async #loop(): Promise<void> {
    while (true) {
      const next = this.#pickNext();
      if (this.#current && this.#current !== next) this.#pause(this.#current);
      this.#current = next;
      if (!next) break;
      await this.#runOneStep(next);
    }
    this.#looping = false;
  }

  #pickNext(): Task | null {
    this.#promoteWaitingTasks();
    let best: Task | null = null;
    for (const task of this.#tasks) {
      if (this.#canRun(task) && (!best || this.#goesBefore(task, best))) best = task;
    }
    return best;
  }

  #canRun(task: Task): boolean {
    if (task.signal.aborted) return true; // needs one more step to clean up
    if (task.buffer.length >= MAX_BUFFERED_EVENTS) return false; // slow reader
    if (task.events) return true;
    const inMemory = [...this.#tasks].filter((t) => t.events).length;
    return inMemory < this.#maxInMemory;
  }

  #goesBefore(a: Task, b: Task): boolean {
    // Cancelled tasks finish at once and free their memory.
    if (a.signal.aborted !== b.signal.aborted) return a.signal.aborted;
    if (a.level !== b.level) return a.level > b.level;
    // Equals do not interrupt each other. Switching back and forth would only
    // make all of them finish late.
    if (a === this.#current || b === this.#current) return a === this.#current;
    return a.waitingSince < b.waitingSince;
  }

  // Without this, a steady stream of urgent work could make a background task
  // wait forever. The promotion is permanent, or the task would lose its turn
  // again after a single token. It never reaches "critical".
  #promoteWaitingTasks(): void {
    const now = Date.now();
    for (const task of this.#tasks) {
      const waited = task === this.#current ? 0 : now - task.waitingSince;
      if (task.level < INTERACTIVE && waited >= this.#promoteAfterMs) {
        task.level = INTERACTIVE;
      }
    }
  }

  #pause(task: Task): void {
    if (!this.#tasks.has(task)) return; // it has finished
    task.waitingSince = Date.now();
    this.#setState(task, 'SUSPENDED');
  }

  async #runOneStep(task: Task): Promise<void> {
    try {
      if (!task.events && task.signal.aborted) {
        // Cancelled before its first turn, so the engine never hears of it.
        this.#finish(task, 'CANCELLED');
        task.buffer.push({
          type: 'done',
          reason: 'cancelled',
          promptTokens: 0,
          completionTokens: 0,
        });
        return;
      }
      task.events ??= this.#engine
        .generate(task.request, task.signal)
        [Symbol.asyncIterator]();
      this.#setState(task, 'RUNNING');

      const { value: event, done } = await task.events.next();
      if (done) throw new Error('The engine stopped without a "done" event');
      if (event.type === 'done') {
        await task.events.return?.(); // lets the engine clean up
        this.#finish(task, event.reason === 'cancelled' ? 'CANCELLED' : 'DONE');
      }
      task.buffer.push(event);
    } catch (error) {
      task.failure = { error };
      this.#finish(task, 'FAILED');
    } finally {
      task.notify();
    }
  }

  #finish(task: Task, state: TaskState): void {
    this.#tasks.delete(task);
    this.#setState(task, state);
  }

  #setState(task: Task, state: TaskState): void {
    if (task.state === state) return;
    task.state = state;
    try {
      task.onState(state);
    } catch (error) {
      // A faulty callback must not stop the loop that serves everyone else.
      task.failure ??= { error };
    }
  }
}
