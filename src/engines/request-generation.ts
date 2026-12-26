import { connect } from '../transport/client.js';

/**
 * Asks a server to generate text and yields it as it arrives.
 *
 * Aborting `signal` ends the stream early without an error. Leaving the
 * `for await` loop with `break` also stops the server.
 */
export async function* requestGeneration(
  socketPath: string,
  prompt: string,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  if (signal?.aborted) return;

  const connection = await connect(socketPath);
  const cancel = () => {
    // If sending fails, the loop below notices the lost connection.
    connection.send({ type: 'cancel' }).catch(() => {});
  };

  try {
    await connection.send({ type: 'generate', prompt });
    signal?.addEventListener('abort', cancel);
    if (signal?.aborted) cancel(); // it was aborted while we were connecting

    for await (const message of connection.messages()) {
      switch (message.type) {
        case 'token':
          yield String(message.text);
          break;
        case 'done':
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
