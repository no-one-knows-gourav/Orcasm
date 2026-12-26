import type { Connection } from '../transport/connection.js';
import type { Message } from '../transport/ndjson.js';
import type { Engine } from './engine.js';

/*
 * One connection carries one generation:
 *
 *   client → server   {"type":"generate","prompt":"..."}
 *   client → server   {"type":"cancel"}                    optional
 *   server → client   {"type":"token","text":"..."}        repeated
 *   server → client   {"type":"done","reason":"complete"}  or "cancelled"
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
        if (typeof message.prompt !== 'string') {
          throw new Error('"generate" needs a "prompt" string');
        }
        // Deliberately no `await` here. Waiting would stop this loop, and we
        // would not see a "cancel" message until it was too late.
        generation = streamTokens(engine, message.prompt, signal, connection);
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
async function streamTokens(
  engine: Engine,
  prompt: string,
  signal: AbortSignal,
  connection: Connection,
): Promise<void> {
  let ending: Message;
  try {
    for await (const text of engine.generate(prompt, signal)) {
      if (signal.aborted) break;
      await connection.send({ type: 'token', text });
    }
    ending = { type: 'done', reason: signal.aborted ? 'cancelled' : 'complete' };
  } catch (error) {
    ending = {
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }

  try {
    await connection.send(ending);
  } catch {
    connection.close(); // the client is gone, so there is nobody to tell
  }
}
