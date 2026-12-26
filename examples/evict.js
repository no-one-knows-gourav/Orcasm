// Moves a long conversation out of memory for an urgent task, then continues it.
//   node examples/evict.js
import { createRequest } from '../dist/engines/engine.js';
import { WorkerEngine } from '../dist/engines/worker-engine.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const engine = new WorkerEngine({
  target: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
});
const scheduler = new Scheduler(engine, { maxInMemory: 1 }); // room for one task only
const never = new AbortController().signal;
const started = performance.now();
const log = (text) => console.log(`${((performance.now() - started) / 1000).toFixed(2)}s  ${text}`);

async function run(name, priority, prompt, maxTokens, onToken = () => {}) {
  const request = createRequest({ messages: [{ role: 'user', content: prompt }], maxTokens });
  const onState = (state) => log(`${name}: ${state}`);
  let count = 0;
  for await (const event of scheduler.generate(request, never, { priority, onState })) {
    if (event.type === 'token' && count++ === 0) log(`${name}: first token`);
    onToken();
  }
}

await engine.start();
log('model loaded');
const longText = 'The quick brown fox jumps over the lazy dog. '.repeat(400);
let urgent;
await run('long', 'background', `Summarize this: ${longText}`, 40, () => {
  urgent ??= run('URGENT', 'critical', 'Say hello.', 10);
});
await urgent;
await engine.close();
