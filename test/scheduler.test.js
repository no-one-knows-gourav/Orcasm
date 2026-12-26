import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { createRequest } from '../dist/engines/engine.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const never = new AbortController().signal;

/**
 * Writes down who produced each token, in `log`. The prompt "a 3" means: call
 * yourself "a" and produce 3 tokens.
 */
class LoggingEngine {
  log = [];
  open = 0;
  mostOpen = 0;
  onToken = () => {};

  async *generate(request, signal) {
    const [name, count] = request.messages[0].content.split(' ');
    this.open++;
    this.mostOpen = Math.max(this.mostOpen, this.open);
    try {
      let made = 0;
      for (; made < Number(count) && !signal.aborted; made++) {
        await nextTick();
        this.log.push(name);
        this.onToken(name, made + 1);
        yield { type: 'token', text: `${name}${made} ` };
      }
      const reason = signal.aborted ? 'cancelled' : 'stop';
      yield { type: 'done', reason, promptTokens: 1, completionTokens: made };
    } finally {
      this.open--;
    }
  }
}

function setup(options) {
  const engine = new LoggingEngine();
  const scheduler = new Scheduler(engine, options);
  const run = async (prompt, priority, { signal = never, states = [] } = {}) => {
    const request = createRequest({ messages: [{ role: 'user', content: prompt }] });
    let text = '';
    const onState = (state) => states.push(state);
    for await (const event of scheduler.generate(request, signal, { priority, onState })) {
      if (event.type === 'token') text += event.text;
      else return { text, reason: event.reason, states };
    }
  };
  return { engine, scheduler, run };
}

test('equal tasks run one after the other, in order of arrival', async () => {
  const { engine, run } = setup();
  await Promise.all([run('a 3'), run('b 2'), run('c 1')]);
  assert.equal(engine.log.join(''), 'aaabbc');
  assert.equal(engine.open, 0);
});

test('waiting tasks run by priority, not by arrival', async () => {
  const { engine, run } = setup();
  await Promise.all([
    run('first 1'),
    run('b 1', 'background'),
    run('i 1', 'interactive'),
    run('c 1', 'critical'),
  ]);
  assert.deepEqual(engine.log, ['first', 'c', 'i', 'b']);
});

test('an urgent task interrupts, and the other one continues afterwards', async () => {
  const { engine, run } = setup();
  let urgent;
  engine.onToken = (name, count) => {
    if (name === 'slow' && count === 3) urgent = run('urgent 4', 'critical');
  };
  const slow = await run('slow 6', 'background');
  assert.equal((await urgent).reason, 'stop');

  assert.deepEqual(engine.log, [
    ...Array(3).fill('slow'),
    ...Array(4).fill('urgent'),
    ...Array(3).fill('slow'),
  ]);
  assert.equal(slow.text, 'slow0 slow1 slow2 slow3 slow4 slow5 ');
  assert.deepEqual(slow.states, ['QUEUED', 'RUNNING', 'SUSPENDED', 'RUNNING', 'DONE']);
});

test('a background task that waited long enough gets its turn', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { engine, run } = setup({ promoteAfterMs: 1000 });
  // Every interactive task is followed by another one, five times.
  const followers = [];
  engine.onToken = (name) => {
    t.mock.timers.tick(300);
    if (name === 'i' && followers.length < 5) followers.push(run('i 1'));
  };
  await Promise.all([run('i 1'), run('b 2', 'background')]);
  for (const follower of followers) await follower; // the list grows meanwhile
  // Promoted after 1000 ms, it then finishes without being interrupted again.
  assert.equal(engine.log.join(''), 'iiiibbii');
});

test('cancelling works while waiting, running and suspended', async () => {
  const { engine, run } = setup();
  const waiting = new AbortController();
  const running = new AbortController();
  const suspended = new AbortController();
  const tasks = [];
  engine.onToken = (name, count) => {
    if (name === 's' && count === 1) {
      tasks.push(run('r 9999', 'critical', { signal: running.signal }));
      tasks.push(run('w 9999', 'background', { signal: waiting.signal }));
    }
    if (name === 'r' && count === 2) {
      waiting.abort();
      suspended.abort();
    }
    if (name === 'r' && count === 5) running.abort();
  };
  const first = await run('s 9999', 'interactive', { signal: suspended.signal });
  const [r, w] = await Promise.all(tasks);

  assert.deepEqual(first.states, ['QUEUED', 'RUNNING', 'SUSPENDED', 'RUNNING', 'CANCELLED']);
  assert.deepEqual(w.states, ['QUEUED', 'CANCELLED']);
  assert.equal(r.reason, 'cancelled');
  assert.deepEqual(engine.log, ['s', 'r', 'r', 'r', 'r', 'r']);
  assert.equal(engine.open, 0);
});

test('one failing task does not affect the others', async () => {
  const { engine, run } = setup();
  engine.onToken = (name) => {
    if (name === 'bad') throw new Error('broken');
  };
  const states = [];
  const bad = assert.rejects(run('bad 3', 'interactive', { states }), /broken/);
  assert.equal((await run('good 2')).text, 'good0 good1 ');
  await bad;
  assert.deepEqual(states, ['QUEUED', 'RUNNING', 'FAILED']);
});

test('a caller who stops reading does not block or leak', async () => {
  const { engine, scheduler, run } = setup();
  const request = createRequest({ messages: [{ role: 'user', content: 'stalled 9999' }] });
  const stalled = scheduler.generate(request, never);
  await stalled.next(); // then never reads again

  assert.equal((await run('other 3')).reason, 'stop');
  const produced = engine.log.filter((name) => name === 'stalled').length;
  assert.ok(produced < 50, `produced ${produced} tokens that nobody read`);

  await stalled.return();
  for (let i = 0; i < 5; i++) await nextTick();
  assert.equal(engine.open, 0);
});

test('only a limited number of tasks hold memory', async () => {
  const { engine, run } = setup({ maxInMemory: 2 });
  const tasks = [];
  const next = { background: 'interactive', interactive: 'critical' };
  engine.onToken = (name, count) => {
    if (next[name] && count === 1) tasks.push(run(`${next[name]} 3`, next[name]));
  };
  tasks.push(run('background 3', 'background'));
  while (tasks.length) await tasks.pop();
  assert.equal(engine.mostOpen, 2);
  assert.equal(engine.log.length, 9);
});
