import type {
  Engine,
  Generation,
  GenerationEvent,
  GenerationRequest,
} from '../engines/engine.js';
import type { MemoryPressure } from '../system/memory-monitor.js';
import { PRIORITIES, type Priority } from './priority.js';

/**
 * - `QUEUED`: waiting for its first turn. Uses no model memory.
 * - `RUNNING`: producing tokens.
 * - `SUSPENDED`: paused partway. Its context stays in memory.
 * - `EVICTED`: paused, with its context saved to disk to free memory.
 * - `DONE`, `CANCELLED`, `FAILED`: finished.
 */
export type TaskState =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUSPENDED'
  | 'EVICTED'
  | 'DONE'
  | 'CANCELLED'
  | 'FAILED';

export interface TaskOptions {
  /** Default: interactive. */
  priority?: Priority;
  /** Above this much context memory, the task is the first to be evicted. */
  softCapMB?: number;
  onState?: (state: TaskState) => void;
}

/** Something that runs tasks: a Scheduler, or several behind one door. */
export interface TaskRunner {
  generate(
    request: GenerationRequest,
    signal: AbortSignal,
    options?: TaskOptions,
  ): AsyncIterable<GenerationEvent>;
  setMemoryPressure(level: MemoryPressure): void;
}

export interface SchedulerOptions {
  /** How many tasks may hold model memory at once. */
  maxInMemory?: number;
  /** How many equally urgent tasks may run together. Default: maxInMemory. */
  maxBatch?: number;
  /** How much context memory all tasks may use together. Default: no limit. */
  maxContextMB?: number;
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
  /** What the caller asked for, even if the task was promoted since. */
  isBackground: boolean;
  softCapMB: number;
  /** Set at the first turn. */
  generation: Generation | null;
  events: AsyncIterator<GenerationEvent> | null;
  inMemory: boolean;
  /** The size of its context, in memory or on disk. */
  contextMB: number;
  /** False once we know that its context cannot be moved out of memory. */
  evictable: boolean;
  /** Produced, but not yet collected by the caller. */
  buffer: GenerationEvent[];
  failure: { error: unknown } | null;
  /** Tells the caller that there is something new to look at. */
  notify: () => void;
}

const INTERACTIVE = PRIORITIES.indexOf('interactive');
const MAX_BUFFERED_EVENTS = 32;

/**
 * Shares one engine between many tasks. Equally urgent tasks run together, as
 * a group, if there is enough memory: each is slower than alone, but all of
 * them finish earlier. Less urgent tasks wait, or they would slow the others.
 *
 * After every token it checks who should run next, so an urgent task takes
 * over within one token. Paused tasks later continue where they stopped.
 * If too many tasks are in memory, the least urgent one is moved to disk.
 *
 * When the Mac runs low on memory (see setMemoryPressure), only one task runs
 * and stays in memory. At "warn", background tasks wait until they are
 * promoted. At "critical", they wait until the pressure is over.
 *
 * The engine may have several models. They take turns: only tasks that use the
 * same model can compute together.
 *
 * A scheduler is itself an Engine, so it fits wherever an engine does.
 */
export class Scheduler implements Engine, TaskRunner {
  readonly #engine: Engine;
  readonly #maxInMemory: number;
  readonly #maxBatch: number;
  readonly #maxContextMB: number;
  readonly #promoteAfterMs: number;
  readonly #tasks = new Set<Task>(); // in order of arrival
  readonly #running = new Set<Task>();
  #looping = false;
  #pressure: MemoryPressure = 'normal';
  #promotionTimer: NodeJS.Timeout | undefined;

  constructor(engine: Engine, options: SchedulerOptions = {}) {
    this.#engine = engine;
    this.#maxInMemory = options.maxInMemory ?? 4;
    this.#maxBatch = options.maxBatch ?? this.#maxInMemory;
    this.#maxContextMB = options.maxContextMB ?? Infinity;
    this.#promoteAfterMs = options.promoteAfterMs ?? 30_000;
  }

  get memoryPressure(): MemoryPressure {
    return this.#pressure;
  }

  /** Call this when macOS reports a new level. Takes effect within one token. */
  setMemoryPressure(level: MemoryPressure): void {
    this.#pressure = level;
    this.#wake();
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
      isBackground: options.priority === 'background',
      softCapMB: options.softCapMB ?? Infinity,
      generation: null,
      events: null,
      inMemory: false,
      contextMB: 0,
      evictable: true,
      buffer: [],
      failure: null,
      notify: () => {},
    };
    task.signal.addEventListener('abort', () => this.#wake());
    task.onState('QUEUED'); // if this throws, the task was never added
    this.#tasks.add(task);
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
    clearTimeout(this.#promotionTimer);
    void this.#loop();
  }

  async #loop(): Promise<void> {
    while (true) {
      // Cancelled tasks finish at once and free their memory.
      const cancelled = [...this.#tasks].filter((task) => task.signal.aborted);
      if (cancelled.length > 0) {
        await Promise.all(cancelled.map((task) => this.#runOneStep(task)));
        continue;
      }

      let group = this.#pickGroup(() => true);
      const first = group[0];
      this.#pauseAllExcept(group);

      const memoryNeeded = first ? !this.#fits([first]) : this.#pressure !== 'normal';
      if (memoryNeeded) {
        const victim = this.#pickVictim(first);
        if (victim) {
          await this.#evict(victim);
          continue; // much may have changed in the meantime, so look again
        }
        // Nothing can be moved, so make do with what is in memory already.
        group = this.#pickGroup((task) => task.inMemory || this.#fits([task]));
        this.#pauseAllExcept(group);
      }
      if (group.length === 0) break;
      for (const task of group) this.#running.add(task);
      await Promise.all(group.map((task) => this.#runOneStep(task)));
    }
    this.#looping = false;
    this.#wakeAtNextPromotion();
  }

  // Under pressure, background tasks may wait although nothing is running.
  // Then no token comes along to make us look at the clock.
  #wakeAtNextPromotion(): void {
    if (this.#pressure !== 'warn') return;
    const times = [...this.#tasks]
      .filter((task) => task.level < INTERACTIVE)
      .map((task) => task.waitingSince + this.#promoteAfterMs - Date.now());
    if (times.length === 0) return;
    this.#promotionTimer = setTimeout(() => this.#wake(), Math.max(1, Math.min(...times)));
  }

  /** The most urgent task, and those that can run together with it. */
  #pickGroup(allowed: (task: Task) => boolean): Task[] {
    this.#promoteWaitingTasks();
    const [first, ...others] = [...this.#tasks]
      .filter((task) => this.#canRun(task) && allowed(task))
      .sort((a, b) => this.#compare(a, b));
    if (!first) return [];
    const group = [first];
    for (const task of others) {
      if (task.level !== first.level || group.length >= this.#maxBatch) break;
      const sameModel = task.request.model === first.request.model;
      if (sameModel && this.#fits([...group, task])) group.push(task);
    }
    return group;
  }

  #canRun(task: Task): boolean {
    // A slow reader. It may continue once half of the buffer is empty: joining
    // and leaving a group takes time, so it should not happen for every token.
    const limit = this.#running.has(task) ? MAX_BUFFERED_EVENTS : MAX_BUFFERED_EVENTS / 2;
    if (task.buffer.length >= limit) return false;
    if (this.#pressure === 'warn') return task.level >= INTERACTIVE;
    if (this.#pressure === 'critical') return !task.isBackground;
    return true;
  }

  /** Could this group run now, without moving anything out of memory? */
  #fits(group: Task[]): boolean {
    const others = [...this.#tasks].filter((t) => t.inMemory && !group.includes(t));
    const count = group.length + others.length;
    if (count === 1) return true; // there is nothing better to do
    if (this.#pressure !== 'normal') return false;
    // In a group, every context takes as much memory as the largest one.
    const largestMB = Math.max(...group.map((task) => task.contextMB));
    const totalMB = others.reduce((sum, t) => sum + t.contextMB, largestMB * group.length);
    return count <= this.#maxInMemory && totalMB <= this.#maxContextMB;
  }

  /**
   * Prefers tasks above their soft cap, then the least urgent, then the one
   * that has been paused for the longest time.
   */
  #pickVictim(next: Task | undefined): Task | null {
    const candidates = [...this.#tasks].filter(
      (task) => task.inMemory && task.evictable && task !== next,
    );
    const aboveCap = (task: Task) => Number(task.contextMB > task.softCapMB);
    candidates.sort(
      (a, b) =>
        aboveCap(b) - aboveCap(a) ||
        a.level - b.level ||
        a.waitingSince - b.waitingSince,
    );
    return candidates[0] ?? null;
  }

  async #evict(task: Task): Promise<void> {
    try {
      task.evictable = (await task.generation?.evict?.()) ?? false;
    } catch {
      task.evictable = false; // its next step will report what is wrong
    }
    if (!task.evictable) return;
    task.inMemory = false;
    this.#setState(task, 'EVICTED');
  }

  /** Sorts tasks: whoever should run first comes first. */
  #compare(a: Task, b: Task): number {
    return (
      b.level - a.level ||
      // Equals do not interrupt each other. Switching back and forth would only
      // make all of them finish late.
      Number(this.#running.has(b)) - Number(this.#running.has(a)) ||
      // Prefer what is loaded already over loading something else.
      Number(b.inMemory) - Number(a.inMemory) ||
      a.waitingSince - b.waitingSince
    );
  }

  // Without this, a steady stream of urgent work could make a background task
  // wait forever. The promotion is permanent, or the task would lose its turn
  // again after a single token. It never reaches "critical".
  #promoteWaitingTasks(): void {
    const now = Date.now();
    for (const task of this.#tasks) {
      const waited = this.#running.has(task) ? 0 : now - task.waitingSince;
      if (task.level < INTERACTIVE && waited >= this.#promoteAfterMs) {
        task.level = INTERACTIVE;
      }
    }
  }

  #pauseAllExcept(group: Task[]): void {
    for (const task of this.#running) {
      if (group.includes(task)) continue;
      this.#running.delete(task);
      task.waitingSince = Date.now();
      this.#setState(task, 'SUSPENDED');
    }
  }

  async #runOneStep(task: Task): Promise<void> {
    try {
      if (!task.generation && task.signal.aborted) {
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
      task.generation ??= this.#engine.generate(task.request, task.signal);
      task.events ??= task.generation[Symbol.asyncIterator]();
      if (!task.signal.aborted) {
        task.inMemory = true; // the engine loads an evicted context by itself
        this.#setState(task, 'RUNNING');
      }

      const { value: event, done } = await task.events.next();
      if (done) throw new Error('The engine stopped without a "done" event');
      if (event.type === 'token') {
        task.contextMB = event.contextMB ?? 0;
        if (event.text === '') return; // nothing to tell the caller
      } else {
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
    this.#running.delete(task);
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
