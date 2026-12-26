import { once } from 'node:events';
import { lstat, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { connect } from './client.js';
import { Connection } from './connection.js';

export interface ServerOptions {
  socketPath: string;
  /** Handles one client. The connection ends when the promise resolves. */
  onConnection: (connection: Connection) => Promise<void>;
  /** Called when something fails. The server keeps running. */
  onError: (error: unknown) => void;
}

export interface Server {
  /** Disconnects everyone, stops listening and removes the socket file. */
  close(): Promise<void>;
}

// macOS stores socket paths in 104 bytes, including a terminating zero.
const MAX_SOCKET_PATH_BYTES = 103;

/** Starts listening on a Unix socket that only the current user can open. */
export async function startServer(options: ServerOptions): Promise<Server> {
  const { socketPath, onConnection } = options;

  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(
      `Socket path is longer than ${MAX_SOCKET_PATH_BYTES} bytes: ${socketPath}`,
    );
  }
  await removeStaleSocket(socketPath);

  // onError is not our code, so it may fail too. That must not stop the server.
  const reportError = (error: unknown) => {
    try {
      options.onError(error);
    } catch (secondError) {
      console.error('onError failed:', secondError, 'while reporting:', error);
    }
  };

  const connections = new Set<Connection>();

  // allowHalfOpen lets us finish replying after a client stops sending.
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const connection = new Connection(socket);
    connections.add(connection);
    socket.on('close', () => connections.delete(connection));

    onConnection(connection)
      .then(() => connection.finishSending())
      .catch((error: unknown) => {
        connection.close();
        reportError(error);
      });
  });

  // The umask removes permissions from new files. 0o177 leaves only 0600:
  // read and write for the owner. Setting it before the file is created means
  // there is no moment when other users could connect.
  const previousUmask = process.umask(0o177);
  try {
    server.listen(socketPath);
  } finally {
    process.umask(previousUmask);
  }
  await once(server, 'listening'); // also rejects if starting fails

  // From here on, errors such as "too many open files" arrive as events.
  // Without this listener, any one of them would crash the program.
  server.on('error', reportError);

  return {
    async close() {
      const closed = once(server, 'close');
      server.close(); // Node also deletes the socket file
      for (const connection of connections) connection.close();
      await closed;
    },
  };
}

/**
 * A crashed server leaves its socket file behind, which blocks the next one.
 * Deletes that file, but only once we know that nobody is using it.
 */
async function removeStaleSocket(socketPath: string): Promise<void> {
  try {
    const file = await lstat(socketPath);
    if (!file.isSocket()) {
      throw new Error(`Refusing to replace a file that is not a socket: ${socketPath}`);
    }
    const connection = await connect(socketPath);
    connection.close();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return; // no file, nothing to clean up
    if (code === 'ECONNREFUSED') return unlink(socketPath); // nobody answered
    throw error;
  }
  throw new Error(`A server is already running at ${socketPath}`);
}
