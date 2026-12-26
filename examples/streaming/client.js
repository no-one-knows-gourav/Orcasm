// Usage: node examples/streaming/client.js "a long sentence"
// Press Ctrl+C while it is printing to cancel the generation.
import { requestGeneration } from '../../dist/engines/request-generation.js';
import { socketPath } from './socket-path.js';

const prompt = process.argv[2] ?? 'one two three four five six seven eight';
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());

for await (const text of requestGeneration(socketPath, prompt, controller.signal)) {
  process.stdout.write(text);
}
console.log(controller.signal.aborted ? '\n[cancelled]' : '\n[complete]');
