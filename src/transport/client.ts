import { once } from 'node:events';
import { createConnection } from 'node:net';
import { Connection } from './connection.js';

/** Connects to a server's socket file. Rejects if nothing is listening. */
export async function connect(socketPath: string): Promise<Connection> {
  const socket = createConnection(socketPath);
  // Created before waiting, so its error listener is there from the start.
  const connection = new Connection(socket);
  await once(socket, 'connect'); // also rejects if an 'error' event comes first
  return connection;
}
