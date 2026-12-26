import { totalmem } from 'node:os';
import type {
  Engine,
  EngineTarget,
  Generation,
  GenerationEvent,
  GenerationRequest,
} from '../engines/engine.js';
import { FakeEngine } from '../engines/fake-engine.js';
import { findModelProblem } from '../engines/find-model.js';
import { isWorkerTarget, WorkerEngine } from '../engines/worker-engine.js';
import type { Graph } from '../graph/graph.js';
import { Scheduler, type TaskOptions, type TaskRunner } from '../scheduler/scheduler.js';
import type { MemoryPressure } from '../system/memory-monitor.js';

/** A model on a certain part of the chip. */
export interface ModelChoice {
  target: EngineTarget;
  model: string;
}

/** An engine that has to be loaded first and closed at the end. */
export interface LoadableEngine extends Engine {
  start(): Promise<void>;
  close(): Promise<void>;
}

export interface ModelPoolOptions {
  /** How much memory the contexts on one part of the chip may use together. */
  maxContextMB?: number;
  /** Called before a model is loaded, which can take a while. */
  onLoading?: (choice: ModelChoice) => void;
  /** Replaced in tests, and for trying a team without a model. */
  createEngine?: (choice: ModelChoice) => LoadableEngine;
}

// Leave most of the memory to the models themselves and to other apps.
export const CONTEXT_SHARE_OF_MEMORY = 1 / 4;

/**
 * Has several models ready, and sends every request to the right one.
 *
 * The GPU and the Neural Engine work independently, so each has a scheduler
 * of its own, and agents on different ones can run at the same time. Models on
 * the same part of the chip take turns.
 */
export class ModelPool implements TaskRunner {
  readonly #options: ModelPoolOptions;
  readonly #models = new Map<string, { engine: LoadableEngine; loaded: Promise<void> }>();
  readonly #schedulers = new Map<EngineTarget, Scheduler>();
  #pressure: MemoryPressure = 'normal';
  #loading: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(options: ModelPoolOptions = {}) {
    this.#options = options;
  }

  /**
   * Loads what is not loaded yet, one after the other: two at once would need
   * the most memory at the same moment. Simple mistakes, such as a model that
   * is not on this Mac, are thrown before anything is loaded.
   */
  async load(choices: Iterable<ModelChoice>): Promise<void> {
    const { createEngine = createWorkerEngine, onLoading } = this.#options;
    if (this.#closed) throw new Error('The models were closed');
    const wanted = new Map([...choices].map((choice) => [keyOf(choice), choice]));
    const missing = [...wanted].filter(([key]) => !this.#models.has(key));
    const engines = missing.map(([key, choice]) => ({ key, choice, engine: createEngine(choice) }));

    for (const { key, choice, engine } of engines) {
      const loaded = this.#loading.then(async () => {
        if (this.#closed) throw new Error('The models were closed');
        onLoading?.(choice);
        await engine.start();
      });
      this.#models.set(key, { engine, loaded });
      loaded.catch(() => this.#models.delete(key)); // so that it can be tried again
      this.#loading = loaded.catch(() => {});
    }
    await Promise.all([...wanted.keys()].map((key) => this.#models.get(key)?.loaded));
  }

  generate(
    request: GenerationRequest,
    signal: AbortSignal,
    options?: TaskOptions,
  ): AsyncIterable<GenerationEvent> {
    const { target, model } = request;
    if (!target || !model) throw new Error('A request needs an engine and a model');
    this.#engineFor({ target, model }); // fails now, not after waiting for a turn
    return this.#schedulerFor(target).generate(request, signal, options);
  }

  setMemoryPressure(level: MemoryPressure): void {
    this.#pressure = level;
    for (const scheduler of this.#schedulers.values()) scheduler.setMemoryPressure(level);
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#models.values()].map(({ engine }) => engine.close()));
  }

  #engineFor(choice: ModelChoice): LoadableEngine {
    const entry = this.#models.get(keyOf(choice));
    if (!entry) throw new Error(`The model ${choice.model} is not loaded for ${choice.target}`);
    return entry.engine;
  }

  #schedulerFor(target: EngineTarget): Scheduler {
    let scheduler = this.#schedulers.get(target);
    if (!scheduler) {
      const engine: Engine = {
        generate: (request, signal): Generation =>
          this.#engineFor({ target, model: request.model! }).generate(request, signal),
      };
      scheduler = new Scheduler(engine, {
        maxContextMB:
          this.#options.maxContextMB ?? (totalmem() / 1e6) * CONTEXT_SHARE_OF_MEMORY,
        // The Neural Engine computes one answer at a time. Taking turns would
        // only make all of them finish late.
        maxBatch: target === 'ane-coreml' ? 1 : undefined,
      });
      scheduler.setMemoryPressure(this.#pressure);
      this.#schedulers.set(target, scheduler);
    }
    return scheduler;
  }
}

const keyOf = ({ target, model }: ModelChoice) => `${target} ${model}`;

/** The models that a team needs. */
export function modelsOf(graph: Graph): ModelChoice[] {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  return agents.map(({ engine, model }) => ({ target: engine, model }));
}

/** Pretends to be a model. */
export function createFakeEngine(tokenDelayMs: number): LoadableEngine {
  const engine = new FakeEngine(tokenDelayMs);
  return {
    start: async () => {},
    close: async () => {},
    generate: (request, signal) => engine.generate(request, signal),
  };
}

function createWorkerEngine({ target, model }: ModelChoice): LoadableEngine {
  if (!isWorkerTarget(target)) throw new Error(`The engine "${target}" is not supported yet`);
  const problem = findModelProblem(target, model);
  if (problem) throw new Error(problem);
  return new WorkerEngine({ target, model });
}
