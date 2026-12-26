import { fileURLToPath } from 'node:url';
import { findPython } from '../system/paths.js';
import type { Engine, GenerationEvent, GenerationRequest } from './engine.js';
import { WorkerProcess } from './worker-process.js';

const WORKER_SCRIPT = fileURLToPath(
  new URL('../../python/worker.py', import.meta.url),
);

export interface MlxEngineOptions {
  /** A Hugging Face model name or a local folder. Must be downloaded already. */
  model: string;
  /** Program and arguments that start the worker. Replaced in tests. */
  command?: [string, ...string[]];
}

/**
 * Runs a real model in a separate Python process.
 *
 * If the process crashes, the open requests fail and the next one starts a new
 * process. Requests made at the same time take turns, token by token. Put a
 * Scheduler in front to decide who goes first.
 */
export class MlxEngine implements Engine {
  readonly #command: [string, ...string[]];
  #worker: WorkerProcess | null = null;
  #closed = false;

  constructor({ model, command }: MlxEngineOptions) {
    this.#command = command ?? [findPython(), WORKER_SCRIPT, model];
  }

  /** Loads the model now, so that problems show up before the first request. */
  async start(): Promise<void> {
    await this.#readyWorker();
  }

  async *generate(
    request: GenerationRequest,
    signal: AbortSignal,
  ): AsyncGenerator<GenerationEvent> {
    const worker = await this.#readyWorker();
    yield* worker.generate(request, signal);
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
