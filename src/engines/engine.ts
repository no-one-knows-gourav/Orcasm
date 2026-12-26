export type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type GenerationRequest = {
  messages: ChatMessage[];
  maxTokens: number;
  /** 0 always picks the likeliest token. Higher values are more varied. */
  temperature: number;
  /** Only consider the likeliest tokens that together reach this share. */
  topP: number;
  /** Fail instead of using more context than this. Default: the model's limit. */
  maxContextTokens?: number;
};

export type GenerationEvent =
  | { type: 'token'; text: string }
  | {
      type: 'done';
      /** "length" means that maxTokens or the model's own limit was reached. */
      reason: 'stop' | 'length' | 'cancelled';
      promptTokens: number;
      completionTokens: number;
    };

/** Something that can generate text. */
export interface Engine {
  /**
   * Yields any number of "token" events, then exactly one "done" event.
   * When `signal` is aborted, it stops at the next token boundary and still
   * yields "done". Failures are thrown.
   *
   * Work happens only while the caller waits for the next event. Not asking
   * for one pauses the generation, and others can run in the meantime.
   */
  generate(
    request: GenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<GenerationEvent>;
}

/** The caller asked for something impossible. Retrying will not help. */
export class InvalidRequestError extends Error {}

const ROLES: unknown[] = ['system', 'user', 'assistant'];
const DEFAULT_MAX_TOKENS = 2048;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_TOP_P = 1;

/** Checks untrusted input and fills in defaults for whatever is missing. */
export function createRequest(input: Record<string, unknown>): GenerationRequest {
  if (!Array.isArray(input.messages) || input.messages.length === 0) {
    throw new InvalidRequestError('messages must be a non-empty array');
  }
  const messages = input.messages.map((message: unknown): ChatMessage => {
    const { role, content } = (message ?? {}) as Partial<ChatMessage>;
    if (!ROLES.includes(role) || typeof content !== 'string') {
      throw new InvalidRequestError(
        `Each message needs a role (${ROLES.join(', ')}) and text content`,
      );
    }
    return { role: role as ChatMessage['role'], content };
  });

  const maxTokens = input.maxTokens ?? DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(maxTokens) || (maxTokens as number) < 1) {
    throw new InvalidRequestError('max tokens must be a positive whole number');
  }
  return {
    messages,
    maxTokens: maxTokens as number,
    temperature: numberBetween('temperature', input.temperature ?? DEFAULT_TEMPERATURE, 0, 2),
    topP: numberBetween('top_p', input.topP ?? DEFAULT_TOP_P, 0, 1),
  };
}

function numberBetween(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !(value >= min && value <= max)) {
    throw new InvalidRequestError(`${name} must be between ${min} and ${max}`);
  }
  return value;
}
