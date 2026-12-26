import { setTimeout as sleep } from 'node:timers/promises';
import type { Engine, GenerationEvent, GenerationRequest } from './engine.js';

/** Repeats the last message word by word. For trying things without a model. */
export class FakeEngine implements Engine {
  readonly #tokenDelayMs: number;

  constructor(tokenDelayMs: number) {
    this.#tokenDelayMs = tokenDelayMs;
  }

  async *generate(
    request: GenerationRequest,
    signal: AbortSignal,
  ): AsyncGenerator<GenerationEvent> {
    const prompt = request.messages.at(-1)?.content ?? '';
    const tokens = splitWords(`You said: ${prompt}`);
    const promptTokens = splitWords(prompt).length;

    let completionTokens = 0;
    let reason: 'stop' | 'length' | 'cancelled' = 'stop';
    for (const text of tokens) {
      if (signal.aborted) {
        reason = 'cancelled';
        break;
      }
      if (completionTokens === request.maxTokens) {
        reason = 'length';
        break;
      }
      await sleep(this.#tokenDelayMs); // pretend to compute
      completionTokens++;
      yield { type: 'token', text };
    }
    yield { type: 'done', reason, promptTokens, completionTokens };
  }
}

// Each word keeps the spaces after it, so joining them restores the text.
function splitWords(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}
