import type { Socket } from 'node:net';
import { encodeMessage, MessageDecoder, type Message } from './ndjson.js';

/** Sends and receives messages over a socket. Used by both ends. */
export class Connection {
  readonly #socket: Socket;
  readonly #closed = new AbortController();
  #closedByUs = false;
  #drain: Promise<void> | null = null;

  constructor(socket: Socket) {
    this.#socket = socket;
    // Node crashes the program if a socket error has no listener.
    // Errors still reach the caller, through messages() and send().
    socket.on('error', () => {});
    socket.on('close', () => this.#closed.abort());
  }

  /** Aborted once the connection is fully closed, for whatever reason. */
  get closed(): AbortSignal {
    return this.#closed.signal;
  }

  /**
   * Sends one message. Always `await` this: when the other side reads too
   * slowly, it waits until there is room (backpressure).
   */
  async send(message: Message): Promise<void> {
    if (!this.#socket.writable) throw new Error('Connection is closed');

    const hasRoom = this.#socket.write(encodeMessage(message));
    if (!hasRoom) await this.#waitForDrain();
  }

  /**
   * Yields each message until the other side finishes. Nothing more is read
   * from the socket until the caller asks for the next message.
   */
  async *messages(): AsyncGenerator<Message> {
    const decoder = new MessageDecoder();
    try {
      // By default Node destroys the socket when this loop ends, which could
      // discard replies that are still being sent. We close it ourselves.
      for await (const chunk of this.#socket.iterator({
        destroyOnReturn: false,
      })) {
        yield* decoder.push(chunk);
      }
      decoder.finish();
    } catch (error) {
      if (this.#closedByUs) return;
      this.close();
      throw error;
    }
  }

  /** Says "I have no more to send". Can still receive. */
  finishSending(): void {
    this.#socket.end();
  }

  /** Closes both directions immediately. */
  close(): void {
    this.#closedByUs = true;
    this.#socket.destroy();
  }

  // Resolves when the socket has room again, or rejects if it closes first.
  // Simultaneous senders share one promise.
  #waitForDrain(): Promise<void> {
    this.#drain ??= new Promise<void>((resolve, reject) => {
      const socket = this.#socket;
      const settle = (finish: () => void) => () => {
        socket.off('drain', onDrain);
        socket.off('close', onClose);
        this.#drain = null;
        finish();
      };
      const onDrain = settle(resolve);
      const onClose = settle(() =>
        reject(new Error('Connection closed while sending')),
      );
      socket.on('drain', onDrain);
      socket.on('close', onClose);
    });
    return this.#drain;
  }
}
