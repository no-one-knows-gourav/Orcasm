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
 * The model handles one request at a time, so others wait in line. If the
 * process crashes, that request fails and the next one starts a new process.
 */
export class MlxEngine implements Engine {
  readonly #command: [string, ...string[]];
  #worker: WorkerProcess | null = null;
  #lastInLine: Promise<void> = Promise.resolve();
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
    const leaveLine = await this.#waitInLine();
    try {
      if (signal.aborted) {
        yield { type: 'done', reason: 'cancelled', promptTokens: 0, completionTokens: 0 };
        return;
      }
      const worker = await this.#readyWorker();
      yield* worker.generate(request, signal);
    } finally {
      leaveLine();
    }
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

  // Each caller waits for the promise of the caller before it.
  async #waitInLine(): Promise<() => void> {
    const previous = this.#lastInLine;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#lastInLine = promise;
    await previous;
    return resolve;
  }
}
