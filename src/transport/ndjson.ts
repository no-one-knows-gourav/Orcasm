/** One message on the wire. `type` says what kind of message it is. */
export interface Message {
  type: string;
  [key: string]: unknown;
}

// Bulk data travels as files, so a bigger message means something is wrong.
const MAX_LINE_LENGTH = 1024 * 1024;

/** Turns a message into one line of text. */
export function encodeMessage(message: Message): string {
  // JSON.stringify writes a newline inside a string as the two characters \n,
  // so the only real newline is the one we add to mark the end.
  return JSON.stringify(message) + '\n';
}

/**
 * Turns incoming bytes back into messages.
 *
 * A socket delivers bytes, not messages. One chunk may hold half a message
 * or several, so the decoder remembers any unfinished line.
 */
export class MessageDecoder {
  // A chunk can even end halfway through a character such as "é".
  // With `stream: true` below, TextDecoder waits for the missing bytes.
  readonly #textDecoder = new TextDecoder('utf-8', { fatal: true });
  #unfinishedLine = '';

  /** Adds a chunk and returns the messages it completed, possibly none. */
  push(chunk: Uint8Array): Message[] {
    const text = this.#textDecoder.decode(chunk, { stream: true });
    const lines = (this.#unfinishedLine + text).split('\n');

    // Whatever follows the last newline is not finished yet.
    this.#unfinishedLine = lines.pop() ?? '';

    if ([...lines, this.#unfinishedLine].some((l) => l.length > MAX_LINE_LENGTH)) {
      throw new Error(`Message is longer than ${MAX_LINE_LENGTH} characters`);
    }
    return lines.map(parseMessage);
  }

  /** Call when no more bytes will come. Throws if a message was cut off. */
  finish(): void {
    if (this.#unfinishedLine !== '') {
      throw new Error('Connection ended in the middle of a message');
    }
  }
}

/** Yields each message from a stream of bytes until the stream ends. */
export async function* readMessages(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<Message> {
  const decoder = new MessageDecoder();
  for await (const chunk of chunks) yield* decoder.push(chunk);
  decoder.finish();
}

function parseMessage(line: string): Message {
  const value: unknown = JSON.parse(line);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('type' in value) ||
    typeof value.type !== 'string'
  ) {
    throw new Error('Message must be a JSON object with a "type" string');
  }
  return value as Message;
}
