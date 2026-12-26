// Stands in for python/worker.py, so that we can cause failures on purpose.
// The content of the last message says how to behave.
import { createInterface } from 'node:readline';

const send = (message) => console.log(JSON.stringify(message));
let cancelled = 0;

if (process.argv[2] === 'fail-to-load') {
  send({ type: 'error', message: 'Could not load the model' });
  process.exit(1);
}
send({ type: 'ready' });

const lines = createInterface({ input: process.stdin });
lines.on('close', () => process.exit(0));
lines.on('line', async (line) => {
  const message = JSON.parse(line);
  if (message.type === 'cancel') {
    cancelled = message.id;
    return;
  }
  const command = message.messages.at(-1).content;
  if (command === 'crash') {
    console.error('Metal ran out of memory');
    process.exit(134);
  }
  if (command === 'reject') {
    send({ type: 'error', message: 'too long', invalidRequest: true });
    return;
  }
  let count = 0;
  while (cancelled !== message.id && (command === 'endless' || count < 3)) {
    send({ type: 'token', text: `${command}${count++} ` });
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const reason = cancelled === message.id ? 'cancelled' : 'stop';
  send({ type: 'done', reason, promptTokens: process.pid, completionTokens: count });
});
