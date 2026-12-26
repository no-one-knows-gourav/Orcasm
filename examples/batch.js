// Asks four agents one by one, and then all together: node examples/batch.js
import { createRequest } from '../dist/engines/engine.js';
import { WorkerEngine } from '../dist/engines/worker-engine.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const engine = new WorkerEngine({
  target: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
});
const topics = ['volcanoes', 'black holes', 'photosynthesis', 'the Roman empire'];
const never = new AbortController().signal;

async function ask(scheduler, topic) {
  const messages = [{ role: 'user', content: `Write a long essay about ${topic}.` }];
  const request = createRequest({ messages, maxTokens: 100 });
  for await (const event of scheduler.generate(request, never)) {
    if (event.type === 'token') process.stdout.write('.');
  }
}

await engine.start();
for (const maxBatch of [1, 4]) {
  const scheduler = new Scheduler(engine, { maxBatch });
  const started = performance.now();
  await Promise.all(topics.map((topic) => ask(scheduler, topic)));
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`\n${maxBatch} at a time: ${seconds} seconds\n`);
}
await engine.close();
