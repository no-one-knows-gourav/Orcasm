// Shows an urgent task interrupting a slow one: node examples/priorities.js
import { createRequest } from '../dist/engines/engine.js';
import { FakeEngine } from '../dist/engines/fake-engine.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const scheduler = new Scheduler(new FakeEngine(150));
const never = new AbortController().signal;

async function run(name, priority, prompt) {
  const request = createRequest({ messages: [{ role: 'user', content: prompt }] });
  const onState = (state) => console.log(`${name}: [${state}]`);
  for await (const event of scheduler.generate(request, never, { priority, onState })) {
    if (event.type === 'token') console.log(`${name}: ${event.text}`);
  }
}

const slow = run('slow', 'background', 'one two three four five six');
await new Promise((resolve) => setTimeout(resolve, 500));
await Promise.all([slow, run('URGENT', 'critical', 'help me now')]);
