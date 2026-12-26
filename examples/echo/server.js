// Sends every message straight back. Stop it with Ctrl+C.
import { installShutdownHandlers, onShutdown } from '../../dist/cli/shutdown.js';
import { startServer } from '../../dist/transport/server.js';
import { socketPath } from './socket-path.js';

const server = await startServer({
  socketPath,
  onConnection: async (connection) => {
    for await (const message of connection.messages()) {
      console.log('received', message);
      await connection.send({ type: 'echo', original: message });
    }
  },
  onError: (error) => console.error('connection failed:', error.message),
});
console.log(`Listening on ${socketPath}`);

installShutdownHandlers();
onShutdown(() => server.close());
