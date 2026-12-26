import {
  createRequest,
  InvalidRequestError,
  type GenerationRequest,
} from '../engines/engine.js';

export interface ChatRequest {
  model: string;
  stream: boolean;
  includeUsage: boolean;
  stops: string[];
  generation: GenerationRequest;
}

/** Translates the body of an OpenAI chat request into our own terms. */
export function parseChatRequest(json: string): ChatRequest {
  const body = parseObject(json);
  rejectUnsupported(body);

  if (typeof body.model !== 'string') {
    throw new InvalidRequestError('model must be a string');
  }
  const streamOptions = body.stream_options as { include_usage?: unknown } | null | undefined;
  return {
    model: body.model,
    stream: body.stream === true,
    includeUsage: streamOptions?.include_usage === true,
    stops: parseStops(body.stop),
    generation: createRequest({
      messages: Array.isArray(body.messages)
        ? body.messages.map(convertMessage)
        : body.messages,
      maxTokens: body.max_completion_tokens ?? body.max_tokens,
      temperature: body.temperature,
      topP: body.top_p,
    }),
  };
}

function parseObject(json: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new InvalidRequestError('The request body is not valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidRequestError('The request body must be a JSON object');
  }
  return value as Record<string, unknown>;
}

// Ignoring these would give the caller a wrong answer without any warning.
function rejectUnsupported(body: Record<string, unknown>): void {
  const format = body.response_format as { type?: unknown } | null | undefined;
  const unsupported = {
    tools: Array.isArray(body.tools) && body.tools.length > 0,
    n: (body.n ?? 1) !== 1,
    response_format: (format?.type ?? 'text') !== 'text',
    logprobs: body.logprobs === true,
  };
  for (const [name, used] of Object.entries(unsupported)) {
    if (used) throw new InvalidRequestError(`Orcasm does not support "${name}" yet`);
  }
}

function convertMessage(message: unknown): unknown {
  const { role, content } = (message ?? {}) as { role?: unknown; content?: unknown };
  return {
    role: role === 'developer' ? 'system' : role, // OpenAI's newer name for it
    content: Array.isArray(content) ? content.map(partText).join('') : content,
  };
}

function partText(part: unknown): string {
  const { type, text } = (part ?? {}) as { type?: unknown; text?: unknown };
  if (type !== 'text' || typeof text !== 'string') {
    throw new InvalidRequestError('Only text content is supported');
  }
  return text;
}

function parseStops(stop: unknown): string[] {
  const stops: unknown[] = Array.isArray(stop) ? stop : [stop ?? []].flat();
  if (!stops.every((s): s is string => typeof s === 'string' && s !== '')) {
    throw new InvalidRequestError('stop must be text or a list of texts');
  }
  return stops;
}
