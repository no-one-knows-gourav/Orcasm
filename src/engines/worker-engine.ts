import { fileURLToPath } from 'node:url';
import { CONTEXTS_FOLDER, findPython } from '../system/paths.js';
import type {
  Engine,
  EngineTarget,
  Generation,
  GenerationEvent,
  GenerationRequest,
} from './engine.js';
import { findModel } from './find-model.js';
import { WorkerProcess } from './worker-process.js';

/**
 * The parts of the chip that we can use, and the program for each. Models that
 * can see have another one, see below.
 */
const WORKERS = {
  'metal-gpu': 'mlx_worker.py',
  'ane-coreml': 'coreml_worker.py',
} satisfies Partial<Record<EngineTarget, string>>;

export type WorkerTarget = keyof typeof WORKERS;

export const isWorkerTarget = (target: EngineTarget): target is WorkerTarget =>
  Object.hasOwn(WORKERS, target);

export interface WorkerEngineOptions {
  target: WorkerTarget;
  /** A Hugging Face model name or a local folder. Must be downloaded already. */
  model: string;
  /** Where evicted contexts are saved. */
  contextsFolder?: string;
  /** Program and arguments that start the worker. Replaced in tests. */
  command?: [string, ...string[]];
}

/**
 * Runs a real model in a separate Python process.
 *
 * If the process crashes, the open requests fail and the next one starts a new
 * process. Generations that are asked for an event at the same time produce
 * their tokens together. Put a Scheduler in front to decide who runs.
 */
export class WorkerEngine implements Engine {
  readonly #command: [string, ...string[]];
  #worker: WorkerProcess | null = null;
  #closed = false;

  constructor(options: WorkerEngineOptions) {
    const { target, model, command, contextsFolder = CONTEXTS_FOLDER } = options;
    const worker = findModel(model)?.seesImages ? 'vision_worker.py' : WORKERS[target];
    const script = fileURLToPath(new URL(`../../python/${worker}`, import.meta.url));
    // -B: Python shall not write its own files next to our programs.
    this.#command = command ?? [findPython(), '-B', script, model, contextsFolder];
  }

  /** Loads the model now, so that problems show up before the first request. */
  async start(): Promise<void> {
    await this.#readyWorker();
  }

  generate(request: GenerationRequest, signal: AbortSignal): Generation {
    const readyWorker = () => this.#readyWorker();
    let generation: Generation | null = null; // set once the worker is ready

    async function* events(): AsyncGenerator<GenerationEvent> {
      const worker = await readyWorker();
      generation = worker.generate(request, signal);
      yield* generation;
    }
    const evict = async () => (await generation?.evict?.()) ?? false;
    return Object.assign(events(), { evict });
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#worker?.close();
  }

  async #readyWorker(): Promise<WorkerProcess> {
    if (this.#closed) throw new Error('Engine is closed');
    if (!this.#worker?.usable) this.#worker = new WorkerProcess(this.#command);
    const worker = this.#worker;
    await worker.ready;
    return worker;
  }
}
