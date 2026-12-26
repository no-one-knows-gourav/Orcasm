// Streams text from a pretend model. Stop it with Ctrl+C.
import { installShutdownHandlers, onShutdown } from '../../dist/cli/shutdown.js';
import { FakeEngine } from '../../dist/engines/fake-engine.js';
import { serveGeneration } from '../../dist/engines/serve-generation.js';
import { startServer } from '../../dist/transport/server.js';
import { socketPath } from './socket-path.js';

const engine = new FakeEngine(200); // one token every 200 ms

const server = await startServer({
  socketPath,
  onConnection: async (connection) => {
    console.log('client connected');
    await serveGeneration(engine, connection);
    console.log('client finished');
  },
  onError: (error) => console.error('connection failed:', error.message),
});
installShutdownHandlers();
onShutdown(() => server.close());
console.log(`Listening on ${socketPath}`);
