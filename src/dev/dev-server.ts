import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  checkHost,
  HttpError,
  readBody,
  sendError,
  sendJson,
  toHttpError,
} from '../http/helpers.js';
import { WEB_FOLDER } from '../system/paths.js';
import type { GraphDescription, TimedEvent } from '../runtime/events.js';
import type { Session } from './session.js';

export interface DevServerOptions {
  graph: GraphDescription;
  /** Shown in the page. */
  folder: string | null;
  /** A session can be controlled. A recorded run can only be looked at. */
  source: Session | { recorded: TimedEvent[] };
  /** Use 0 to let the system choose a free port. */
  port: number;
  /** Called when something fails. The server keeps running. */
  onError: (error: unknown) => void;
}

export interface DevServer {
  /** Contains the secret key. Whoever has this link can approve commands. */
  url: string;
  close(): Promise<void>;
}

// Only these files are served, so no request can reach any other file.
const SCRIPTS = [
  'app',
  'approval',
  'charts',
  'chip',
  'diff',
  'dom',
  'drag',
  'hud',
  'iso',
  'layout',
  'panels',
  'permissions',
  'scene',
  'state',
  'styles',
];
const FILES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/nunito.woff2': ['nunito.woff2', 'font/woff2'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  ...Object.fromEntries(
    SCRIPTS.map((name) => [`/${name}.js`, [`${name}.js`, 'text/javascript; charset=utf-8'] as [string, string]]),
  ),
};

const SECURITY_HEADERS = {
  // Load nothing from other websites, and do not let them embed our page:
  // they could trick someone into clicking "Approve".
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/**
 * Serves the page that shows a graph while it runs.
 *
 * Approving a gate can run a command outside the sandbox. So every request
 * for data needs a secret key: other programs on this Mac can connect too, and
 * one of them may have been started by an agent. The key comes after the "#"
 * in the link, a part that browsers never send over the network. The page
 * reads it there and puts it in a header.
 */
export async function startDevServer(options: DevServerOptions): Promise<DevServer> {
  const { graph, folder, source, port, onError } = options;
  const session = 'recorded' in source ? null : source;
  const key = randomBytes(24).toString('base64url');

  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      response.setHeader(name, value);
    }
    handle(request, response).catch((error: unknown) => {
      const known = toHttpError(error);
      if (known.status >= 500) onError(error);
      sendError(response, known);
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse) {
    checkHost(request);
    const path = request.url?.split('?')[0] ?? '';
    const file = Object.hasOwn(FILES, path) ? FILES[path] : undefined;
    if (request.method === 'GET' && file) {
      const content = await readFile(join(WEB_FOLDER, file[0]));
      response.writeHead(200, { 'content-type': file[1] });
      response.end(content);
      return;
    }

    checkKey(request, key);
    const route = `${request.method} ${path}`;
    if (route === 'GET /api/events') return sendEvents(response);
    if (!session) throw new HttpError(404, `Not found: ${route}`);

    if (route === 'POST /api/run') {
      const { prompt } = await readJson(request);
      if (typeof prompt !== 'string' || prompt.trim() === '') {
        throw new HttpError(400, 'Describe the task first');
      }
      if (!session.start(prompt)) throw new HttpError(409, 'The team is already running');
    } else if (route === 'POST /api/stop') {
      await session.stop();
    } else if (route === 'POST /api/decide') {
      const { id, approved } = await readJson(request);
      if (typeof id !== 'number' || typeof approved !== 'boolean') {
        throw new HttpError(400, 'id and approved are required');
      }
      if (!session.decide(id, approved)) throw new HttpError(409, 'This was already decided');
    } else {
      throw new HttpError(404, `Not found: ${route}`);
    }
    sendJson(response, 200, {});
  }

  /** Sends one JSON object per line: first the graph, then every event. */
  async function sendEvents(response: ServerResponse): Promise<void> {
    response.writeHead(200, { 'content-type': 'application/x-ndjson' });
    const header = { type: 'graph', graph, folder, canRun: session !== null };
    response.write(`${JSON.stringify(header)}\n`);

    const closed = once(response, 'close').catch(() => {});
    let events: TimedEvent[] = [];
    let sent = 0;
    while (!response.destroyed) {
      const changed = session?.changed ?? new Promise<void>(() => {});
      const latest = session ? session.events : 'recorded' in source ? source.recorded : [];
      if (latest !== events) [events, sent] = [latest, 0]; // a new run has started
      if (sent < events.length) {
        // Everything new in one go. A slow browser gets larger pieces less
        // often, and nothing piles up in our memory.
        const lines = events.slice(sent).map((event) => `${JSON.stringify(event)}\n`);
        sent = events.length;
        const hasRoom = response.write(lines.join(''));
        if (!hasRoom) await Promise.race([once(response, 'drain'), closed]);
      } else {
        await Promise.race([changed, closed]);
      }
    }
  }

  server.listen(port, '127.0.0.1');
  await once(server, 'listening'); // also rejects if the port is taken
  server.on('error', onError);

  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/#${key}`,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

function checkKey(request: IncomingMessage, key: string): void {
  const given = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${key}`);
  // Compares in constant time, so the duration says nothing about the key.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new HttpError(401, 'Open the link that orcasm printed in the terminal');
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readBody(request));
    return (value ?? {}) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SyntaxError) throw new HttpError(400, 'Invalid JSON');
    throw error;
  }
}
