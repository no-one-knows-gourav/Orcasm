// Shared by our HTTP servers.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { InvalidRequestError } from '../engines/engine.js';

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

/** An error that we answer with a particular HTTP status. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * A website open in the user's browser could try to use our server. A hostile
 * site can point its own domain name at this Mac, but the browser still sends
 * that name in the Host header, so we accept local names only.
 */
export function checkHost(request: IncomingMessage): void {
  const hostname = (request.headers.host ?? '').replace(/:\d+$/, '');
  if (!LOCAL_HOSTNAMES.includes(hostname)) {
    throw new HttpError(403, 'Only local requests are allowed');
  }
}

export async function readBody(request: IncomingMessage): Promise<string> {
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

export function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new HttpError(error instanceof InvalidRequestError ? 400 : 500, message);
}

export function sendError(response: ServerResponse, error: HttpError): void {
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

export function sendJson(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
