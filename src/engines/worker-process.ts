import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { encodeMessage, readMessages, type Message } from '../transport/ndjson.js';
import {
  InvalidRequestError,
  type GenerationEvent,
  type GenerationRequest,
} from './engine.js';

const KILL_AFTER_MS = 3_000;
const ERROR_OUTPUT_LENGTH = 2_000;

/**
 * One running worker program. We write messages to its standard input and
 * read messages from its standard output. See python/worker.py.
 */
export class WorkerProcess {
  /** Resolves once the model is loaded. */
  readonly ready: Promise<void>;
  /** False once the process has failed or was closed. */
  usable = true;

  readonly #child: ChildProcessWithoutNullStreams;
  readonly #messages: AsyncGenerator<Message>;
  readonly #exited: Promise<void>;
  #errorOutput = '';
  #lastId = 0;

  constructor([program, ...args]: [string, ...string[]]) {
    this.#child = spawn(program, args, {
      // Never contact the internet: only use models that are already here.
      env: { ...process.env, HF_HUB_OFFLINE: '1' },
    });
    this.#messages = readMessages(this.#child.stdout);
    this.#exited = new Promise((resolve) => this.#child.on('close', () => resolve()));

    this.#child.stderr.setEncoding('utf8').on('data', (text: string) => {
      this.#errorOutput = (this.#errorOutput + text).slice(-ERROR_OUTPUT_LENGTH);
    });
    // Error listeners, so that a missing program or a dead worker cannot
    // crash us. #next() notices the ended output and reports the problem.
    this.#child.on('error', (error) => (this.#errorOutput += error.message));
    this.#child.stdin.on('error', () => {});

    this.ready = this.#waitUntilReady();
    this.ready.catch(() => {}); // whoever awaits `ready` still gets the error
  }

  /** Only one generation may run at a time. */
  async *generate(
    request: GenerationRequest,
    signal: AbortSignal,
  ): AsyncGenerator<GenerationEvent> {
    // The id lets the worker ignore a cancel that arrives after the end.
    const id = ++this.#lastId;
    const cancel = () => this.#send({ type: 'cancel', id });

    this.#send({ type: 'generate', id, ...request });
    signal.addEventListener('abort', cancel);
    if (signal.aborted) cancel();

    let finished = false;
    try {
      while (!finished) {
        const message = await this.#next();
        finished = message.type !== 'token';
        yield toEvent(message);
      }
    } finally {
      signal.removeEventListener('abort', cancel);
      // The caller left early. Stop the worker and skip what it still sends,
      // so that the next request does not receive leftovers.
      if (!finished && this.usable) {
        cancel();
        await this.#skipToEnd();
      }
    }
  }

  async close(): Promise<void> {
    this.usable = false;
    this.#child.stdin.end(); // the worker exits when its input ends
    const timer = setTimeout(() => this.#child.kill('SIGKILL'), KILL_AFTER_MS);
    await this.#exited;
    clearTimeout(timer);
  }

  async #waitUntilReady(): Promise<void> {
    const message = await this.#next();
    if (message.type === 'ready') return;
    await this.close();
    throw new Error(String(message.message));
  }

  async #skipToEnd(): Promise<void> {
    try {
      while ((await this.#next()).type === 'token');
    } catch {
      // The worker died. The next request will start a new one.
    }
  }

  #send(message: Message): void {
    if (this.usable) this.#child.stdin.write(encodeMessage(message));
  }

  async #next(): Promise<Message> {
    let problem = '';
    try {
      const { done, value } = await this.#messages.next();
      if (!done) return value;
    } catch (error) {
      problem = String(error);
    }
    this.usable = false;
    this.#child.kill();
    await this.#exited;
    throw new Error(`Model process stopped. ${problem}${this.#errorOutput}`.trim());
  }
}

function toEvent(message: Message): GenerationEvent {
  if (message.type === 'error') {
    const text = String(message.message);
    throw message.invalidRequest ? new InvalidRequestError(text) : new Error(text);
  }
  return message as GenerationEvent; // from our own worker, so we trust it
}
