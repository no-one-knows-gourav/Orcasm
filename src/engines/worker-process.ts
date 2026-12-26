import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { encodeMessage, readMessages, type Message } from '../transport/ndjson.js';
import {
  InvalidRequestError,
  type Generation,
  type GenerationEvent,
  type GenerationRequest,
} from './engine.js';

const KILL_AFTER_MS = 3_000;
const ERROR_OUTPUT_LENGTH = 2_000;
const STARTUP_ID = 0; // the worker's first message, sent once it has loaded

/**
 * One running worker program. We write messages to its standard input and
 * read messages from its standard output. See python/worker_base.py.
 */
export class WorkerProcess {
  /** Resolves once the model is loaded. */
  readonly ready: Promise<void>;
  /** False once the process has failed or was closed. */
  usable = true;

  readonly #child: ChildProcessWithoutNullStreams;
  readonly #exited: Promise<void>;
  // Who is waiting for a reply, by generation id.
  readonly #waiting = new Map<number, PromiseWithResolvers<Message>>();
  // Generations that want their next token, until the message is sent.
  #wantNext: number[] = [];
  #errorOutput = '';
  #ending = '';
  #lastId = STARTUP_ID;

  constructor([program, ...args]: [string, ...string[]]) {
    this.#child = spawn(program, args, {
      // Never contact the internet: only use models that are already here.
      env: { ...process.env, HF_HUB_OFFLINE: '1' },
    });
    this.#exited = new Promise((resolve) => this.#child.on('close', () => resolve()));

    this.#child.on('exit', (code, signal) => {
      this.#ending = signal ? ` by ${signal}` : code ? ` with exit code ${code}` : '';
    });
    this.#child.stderr.setEncoding('utf8').on('data', (text: string) => {
      this.#errorOutput = (this.#errorOutput + text).slice(-ERROR_OUTPUT_LENGTH);
    });
    // Error listeners, so that a missing program or a dead worker cannot
    // crash us. #readReplies() notices the ended output and reports it.
    this.#child.on('error', (error) => (this.#errorOutput += error.message));
    this.#child.stdin.on('error', () => {});

    this.ready = this.#waitUntilReady();
    this.ready.catch(() => {}); // whoever awaits `ready` still gets the error
    void this.#readReplies();
  }

  /** Several generations may be open. Each works only when asked for more. */
  generate(request: GenerationRequest, signal: AbortSignal): Generation {
    const id = ++this.#lastId;
    return Object.assign(this.#events(id, request, signal), {
      evict: () => this.#evict(id),
    });
  }

  async *#events(
    id: number,
    request: GenerationRequest,
    signal: AbortSignal,
  ): AsyncGenerator<GenerationEvent> {
    const cancel = () => this.#send({ type: 'cancel', id });

    this.#send({ type: 'start', id, ...request });
    signal.addEventListener('abort', cancel);
    if (signal.aborted) cancel();

    let finished = false;
    try {
      while (!finished) {
        const reply = await this.#next(id);
        finished = reply.type !== 'token';
        yield toEvent(reply);
      }
    } finally {
      signal.removeEventListener('abort', cancel);
      // The caller left early, so let the worker free the memory.
      if (!finished && this.usable) {
        cancel();
        await this.#next(id).catch(() => {});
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
    const message = await this.#replyTo(STARTUP_ID);
    if (message.type === 'ready') return;
    await this.close();
    throw new Error(String(message.message));
  }

  async #evict(id: number): Promise<boolean> {
    const reply = this.#replyTo(id);
    this.#send({ type: 'evict', id });
    return (await reply).succeeded === true;
  }

  /**
   * Whoever asks at the same time goes into one message, and the worker then
   * computes their tokens together. That is much faster than one by one.
   */
  #next(id: number): Promise<Message> {
    if (this.#wantNext.length === 0) {
      setImmediate(() => {
        this.#send({ type: 'next', ids: this.#wantNext });
        this.#wantNext = [];
      });
    }
    this.#wantNext.push(id);
    return this.#replyTo(id);
  }

  #replyTo(id: number): Promise<Message> {
    if (!this.usable) return Promise.reject(this.#stoppedError());
    const waiting = Promise.withResolvers<Message>();
    this.#waiting.set(id, waiting);
    return waiting.promise;
  }

  #send(message: Message): void {
    if (this.usable) this.#child.stdin.write(encodeMessage(message));
  }

  /** Hands each reply to whoever waits for it, until the process ends. */
  async #readReplies(): Promise<void> {
    try {
      for await (const message of readMessages(this.#child.stdout)) {
        const id = message.id as number;
        const waiting = this.#waiting.get(id);
        this.#waiting.delete(id);
        waiting?.resolve(message);
      }
    } catch (error) {
      this.#errorOutput += String(error);
    }
    this.usable = false;
    this.#child.kill();
    await this.#exited;
    for (const { reject } of this.#waiting.values()) reject(this.#stoppedError());
    this.#waiting.clear();
  }

  #stoppedError(): Error {
    return new Error(`The model's process was stopped${this.#ending}. ${this.#errorOutput}`.trim());
  }
}

function toEvent({ id, ...message }: Message): GenerationEvent {
  if (message.type === 'error') {
    const text = String(message.message);
    throw message.invalidRequest ? new InvalidRequestError(text) : new Error(text);
  }
  return message as GenerationEvent; // from our own worker, so we trust it
}
