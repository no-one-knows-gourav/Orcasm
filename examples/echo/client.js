// Usage: node examples/echo/client.js hello world
import { connect } from '../../dist/transport/client.js';
import { socketPath } from './socket-path.js';

const connection = await connect(socketPath);

for (const text of process.argv.slice(2)) {
  await connection.send({ type: 'say', text });
}
connection.finishSending();

for await (const message of connection.messages()) {
  console.log('reply', message);
}
