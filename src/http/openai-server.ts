import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  InvalidRequestError,
  type Engine,
  type GenerationEvent,
} from '../engines/engine.js';
import { parseChatRequest, type ChatRequest } from './chat-request.js';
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

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

/** An error that we answer with a particular HTTP status. */
class HttpError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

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

/**
 * A website open in the user's browser could try to use our server. A hostile
 * site can point its own domain name at this Mac, but the browser still sends
 * that name in the Host header, so we accept local names only.
 */
function checkHost(request: IncomingMessage): void {
  const hostname = (request.headers.host ?? '').replace(/:\d+$/, '');
  if (!LOCAL_HOSTNAMES.includes(hostname)) {
    throw new HttpError(403, 'Only local requests are allowed');
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  // Browsers let any website send plain text here, but not JSON. Requiring
  // JSON therefore blocks other websites as well.
  if (!request.headers['content-type']?.startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type must be application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    // Discard the excess but keep reading. If we hung up now, the client would
    // see a broken connection instead of our explanation.
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request is too large');
  return Buffer.concat(chunks).toString('utf8');
}

function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new HttpError(error instanceof InvalidRequestError ? 400 : 500, message);
}

function sendError(response: ServerResponse, error: HttpError): void {
  const body = {
    error: {
      message: error.message,
      type: error.status >= 500 ? 'server_error' : 'invalid_request_error',
      param: null,
      code: error.code,
    },
  };
  if (response.headersSent) {
    // Too late for an error status, so report it inside the stream.
    response.end(`data: ${JSON.stringify(body)}\n\n`);
    return;
  }
  // Part of the request may be unread, so do not reuse this connection.
  response.setHeader('connection', 'close');
  sendJson(response, error.status, body);
}

function sendJson(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function unixTime(): number {
  return Math.floor(Date.now() / 1000);
}
