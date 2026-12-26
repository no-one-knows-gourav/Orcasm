import { connect } from '../transport/client.js';
import type { GenerationEvent, GenerationRequest } from './engine.js';

/**
 * Asks a server to generate text and yields its events as they arrive.
 *
 * Aborting `signal` makes the server stop early and send "done". Leaving the
 * `for await` loop with `break` also stops the server.
 */
export async function* requestGeneration(
  socketPath: string,
  request: GenerationRequest,
  signal?: AbortSignal,
): AsyncGenerator<GenerationEvent> {
  if (signal?.aborted) {
    yield { type: 'done', reason: 'cancelled', promptTokens: 0, completionTokens: 0 };
    return;
  }

  const connection = await connect(socketPath);
  const cancel = () => {
    // If sending fails, the loop below notices the lost connection.
    connection.send({ type: 'cancel' }).catch(() => {});
  };

  try {
    await connection.send({ type: 'generate', ...request });
    signal?.addEventListener('abort', cancel);
    if (signal?.aborted) cancel(); // it was aborted while we were connecting

    for await (const message of connection.messages()) {
      switch (message.type) {
        case 'token':
          yield message as GenerationEvent;
          break;
        case 'done':
          yield message as GenerationEvent;
          return;
        case 'error':
          throw new Error(`Generation failed: ${message.message}`);
        default:
          throw new Error(`Unexpected message type: ${message.type}`);
      }
    }
    throw new Error('Server disconnected before the generation finished');
  } finally {
    // Runs on success, on error, and when the caller leaves the loop.
    signal?.removeEventListener('abort', cancel);
    connection.close();
  }
}
