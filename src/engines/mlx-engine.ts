import { fileURLToPath } from 'node:url';
import { CONTEXTS_FOLDER, findPython } from '../system/paths.js';
import type {
  Engine,
  Generation,
  GenerationEvent,
  GenerationRequest,
} from './engine.js';
import { WorkerProcess } from './worker-process.js';

const WORKER_SCRIPT = fileURLToPath(
  new URL('../../python/worker.py', import.meta.url),
);

export interface MlxEngineOptions {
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
export class MlxEngine implements Engine {
  readonly #command: [string, ...string[]];
  #worker: WorkerProcess | null = null;
  #closed = false;

  constructor(options: MlxEngineOptions) {
    const { model, command, contextsFolder = CONTEXTS_FOLDER } = options;
    this.#command = command ?? [findPython(), WORKER_SCRIPT, model, contextsFolder];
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
