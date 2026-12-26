import type { Connection } from '../transport/connection.js';
import { createRequest, type Engine, type GenerationRequest } from './engine.js';

/*
 * One connection carries one generation:
 *
 *   client → server   {"type":"generate","messages":[...],"maxTokens":100}
 *   client → server   {"type":"cancel"}                    optional
 *   server → client   {"type":"token","text":"..."}        repeated
 *   server → client   {"type":"done","reason":"stop", ...}
 *                  or {"type":"error","message":"..."}
 */

/** Serves one client. Resolves when the client has disconnected. */
export async function serveGeneration(
  engine: Engine,
  connection: Connection,
): Promise<void> {
  const canceller = new AbortController();
  // Stop on a cancel message, and also if the connection is lost.
  const signal = AbortSignal.any([canceller.signal, connection.closed]);
  let generation: Promise<void> | null = null;

  for await (const message of connection.messages()) {
    switch (message.type) {
      case 'generate':
        if (generation) throw new Error('Generation has already started');
        // Deliberately no `await` here. Waiting would stop this loop, and we
        // would not see a "cancel" message until it was too late.
        generation = streamEvents(
          engine,
          createRequest(message),
          signal,
          connection,
        );
        break;
      case 'cancel':
        canceller.abort();
        break;
      default:
        throw new Error(`Unexpected message type: ${message.type}`);
    }
  }
  await generation;
}

/** Handles all of its own errors, because nobody is awaiting it yet. */
async function streamEvents(
  engine: Engine,
  request: GenerationRequest,
  signal: AbortSignal,
  connection: Connection,
): Promise<void> {
  try {
    for await (const event of engine.generate(request, signal)) {
      await connection.send(event);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await connection.send({ type: 'error', message });
    } catch {
      connection.close(); // the client is gone, so there is nobody to tell
    }
  }
}
