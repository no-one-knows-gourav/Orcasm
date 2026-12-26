// Usage: node examples/streaming/client.js "a long sentence"
// Press Ctrl+C while it is printing to cancel the generation.
import { createRequest } from '../../dist/engines/engine.js';
import { requestGeneration } from '../../dist/engines/request-generation.js';
import { socketPath } from './socket-path.js';

const prompt = process.argv[2] ?? 'one two three four five six seven eight';
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());

const request = createRequest({ messages: [{ role: 'user', content: prompt }] });
for await (const event of requestGeneration(socketPath, request, controller.signal)) {
  if (event.type === 'token') process.stdout.write(event.text);
  else console.log(`\n[${event.reason}, ${event.completionTokens} tokens]`);
}
