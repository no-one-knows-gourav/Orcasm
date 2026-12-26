import { setTimeout as sleep } from 'node:timers/promises';
import type { Engine } from './engine.js';

/** Repeats the prompt word by word. For trying things without a model. */
export class FakeEngine implements Engine {
  readonly #tokenDelayMs: number;

  constructor(tokenDelayMs: number) {
    this.#tokenDelayMs = tokenDelayMs;
  }

  async *generate(prompt: string, signal: AbortSignal): AsyncGenerator<string> {
    // Each match is a word together with the spaces after it.
    const tokens = `You said: ${prompt}`.match(/\S+\s*/g) ?? [];

    for (const token of tokens) {
      if (signal.aborted) return;
      await sleep(this.#tokenDelayMs); // pretend to compute
      yield token;
    }
  }
}
