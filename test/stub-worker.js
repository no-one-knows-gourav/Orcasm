// Stands in for python/worker_base.py, so that we can cause failures on purpose.
// The content of the last message says how to behave.
import { createInterface } from 'node:readline';

const send = (message) => console.log(JSON.stringify(message));
const generations = new Map();
const cancelled = new Set();

if (process.argv[2] === 'fail-to-load') {
  send({ type: 'error', id: 0, message: 'Could not load the model' });
  process.exit(1);
}
send({ type: 'ready', id: 0 });

const lines = createInterface({ input: process.stdin });
lines.on('close', () => process.exit(0));
lines.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'next') message.ids.forEach(next);
  else handle(message);
});

function handle(message) {
  const { id } = message;
  if (message.type === 'cancel') return void cancelled.add(id);
  if (message.type === 'start') {
    generations.set(id, { command: message.messages.at(-1).content, count: 0 });
    return;
  }
  if (message.type === 'evict') send({ type: 'evicted', id, succeeded: true });
}

function next(id) {
  const generation = generations.get(id);
  const { command } = generation;
  const finish = (reply) => {
    generations.delete(id);
    send({ id, ...reply });
  };
  const done = (reason) =>
    finish({
      type: 'done',
      reason,
      promptTokens: process.pid,
      completionTokens: generations.size - 1, // how many others are still open
    });

  if (command === 'crash') {
    console.error('Metal ran out of memory');
    process.exit(134);
  }
  if (command === 'reject') {
    finish({ type: 'error', message: 'too long', invalidRequest: true });
  } else if (cancelled.has(id)) {
    done('cancelled');
  } else if (command !== 'endless' && generation.count === 3) {
    done('stop');
  } else {
    setTimeout(() => send({ type: 'token', id, text: `${command}${generation.count++} ` }), 2);
  }
}
