import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Engine, GenerationEvent } from '../engines/engine.js';
import { parseChatRequest, type ChatRequest } from './chat-request.js';
import {
  checkHost,
  HttpError,
  readBody,
  sendError,
  sendJson,
  toHttpError,
} from './helpers.js';
import { applyStopSequences } from './stop-sequences.js';

export interface OpenAIServerOptions {
  engine: Engine;
  /** The model name that clients must ask for. */
  modelId: string;
  /** Use 0 to let the system choose a free port. */
  port: number;
  /** Called when something fails. The server keeps running. */
  onError: (error: unknown) => void;
}

export interface OpenAIServer {
  /** For example http://127.0.0.1:8080/v1 */
  url: string;
  close(): Promise<void>;
}

type DoneEvent = Extract<GenerationEvent, { type: 'done' }>;

/**
 * Lets tools made for OpenAI's API use a local engine.
 * Only programs on this Mac can connect.
 */
export async function startOpenAIServer(
  options: OpenAIServerOptions,
): Promise<OpenAIServer> {
  const { engine, modelId, port, onError } = options;
  const created = unixTime();

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const known = toHttpError(error);
      if (known.status >= 500) onError(error);
      sendError(response, known);
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse) {
    checkHost(request);
    const path = request.url?.split('?')[0];
    const route = `${request.method} ${path}`;

    if (route === 'GET /v1/models') {
      const model = { id: modelId, object: 'model', created, owned_by: 'orcasm' };
      sendJson(response, 200, { object: 'list', data: [model] });
    } else if (route === 'POST /v1/chat/completions') {
      const chat = parseChatRequest(await readBody(request));
      if (chat.model !== modelId) {
        throw new HttpError(
          404,
          `Model "${chat.model}" is not loaded. Available: ${modelId}`,
          'model_not_found',
        );
      }
      await complete(chat, response);
    } else {
      throw new HttpError(404, `Not found: ${route}`);
    }
  }

  async function complete(chat: ChatRequest, response: ServerResponse) {
    // Stop generating when the client disconnects, or at a stop sequence.
    const controller = new AbortController();
    response.on('close', () => controller.abort());
    if (response.destroyed) controller.abort(); // it left while we read the request

    const events = applyStopSequences(
      engine.generate(chat.generation, controller.signal),
      chat.stops,
      () => controller.abort(),
    );
    if (chat.stream) await sendStream(chat, events, response);
    else await sendWhole(chat, events, response);
  }

  server.listen(port, '127.0.0.1');
  await once(server, 'listening'); // also rejects if the port is taken
  server.on('error', onError);

  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

async function sendWhole(
  chat: ChatRequest,
  events: AsyncIterable<GenerationEvent>,
  response: ServerResponse,
): Promise<void> {
  let content = '';
  for await (const event of events) {
    if (event.type === 'token') {
      content += event.text;
      continue;
    }
    sendJson(response, 200, {
      ...describeCompletion(chat, 'chat.completion'),
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          logprobs: null,
          finish_reason: event.reason,
        },
      ],
      usage: describeUsage(event),
    });
  }
}

/** Sends pieces as they arrive, as "server-sent events": lines of `data: …`. */
async function sendStream(
  chat: ChatRequest,
  events: AsyncIterable<GenerationEvent>,
  response: ServerResponse,
): Promise<void> {
  const base = describeCompletion(chat, 'chat.completion.chunk');
  const sendChoice = (delta: object, finishReason: string | null) =>
    sendEvent(response, {
      ...base,
      choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }],
    });

  for await (const event of events) {
    // Start the answer at the first event, not earlier. If the engine fails
    // before that, we can still reply with a proper error status.
    if (!response.headersSent) {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      await sendChoice({ role: 'assistant', content: '' }, null);
    }
    if (event.type === 'token') {
      await sendChoice({ content: event.text }, null);
      continue;
    }
    await sendChoice({}, event.reason);
    if (chat.includeUsage) {
      await sendEvent(response, { ...base, choices: [], usage: describeUsage(event) });
    }
    response.end('data: [DONE]\n\n');
  }
}

async function sendEvent(response: ServerResponse, data: object): Promise<void> {
  if (response.destroyed) return; // the client left; the engine is stopping
  const hasRoom = response.write(`data: ${JSON.stringify(data)}\n\n`);
  if (hasRoom) return;

  // Backpressure, as in Connection.send(). Also continue if the client leaves.
  const { promise, resolve } = Promise.withResolvers<void>();
  response.once('drain', resolve);
  response.once('close', resolve);
  await promise;
  response.off('drain', resolve);
  response.off('close', resolve);
}

function describeCompletion(chat: ChatRequest, object: string) {
  return { id: `chatcmpl-${randomUUID()}`, object, created: unixTime(), model: chat.model };
}

function describeUsage({ promptTokens, completionTokens }: DoneEvent) {
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

function unixTime(): number {
  return Math.floor(Date.now() / 1000);
}
