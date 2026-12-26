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

/** Can also move contexts out of memory. Checks that this is done correctly. */
class EvictingEngine extends LoggingEngine {
  inMemory = new Set();
  mostInMemory = 0;
  evictWorks = true;
  sizes = {}; // contextMB by name
  evicted = [];

  generate(request, signal) {
    const name = request.messages[0].content.split(' ')[0];
    const events = super.generate(request, signal);
    let busy = false;
    const next = async () => {
      busy = true;
      if (!signal.aborted) this.inMemory.add(name);
      this.mostInMemory = Math.max(this.mostInMemory, this.inMemory.size);
      const result = await events.next();
      if (result.value?.type === 'token') result.value.contextMB = this.sizes[name] ?? 1;
      if (result.value?.type === 'done') this.inMemory.delete(name);
      busy = false;
      return result;
    };
    const evict = async () => {
      assert.equal(busy, false, 'evicted while producing a token');
      await nextTick();
      if (this.evictWorks) {
        this.inMemory.delete(name);
        this.evicted.push(name);
      }
      return this.evictWorks;
    };
    return {
      [Symbol.asyncIterator]: () => ({ next, return: () => events.return() }),
      evict,
    };
  }
}

function setup(options, engine = new LoggingEngine()) {
  const scheduler = new Scheduler(engine, options);
  const run = async (prompt, priority, { signal = never, states = [], softCapMB } = {}) => {
    const request = createRequest({ messages: [{ role: 'user', content: prompt }] });
    let text = '';
    const onState = (state) => states.push(state);
    for await (const event of scheduler.generate(request, signal, { priority, onState, softCapMB })) {
      if (event.type === 'token') text += event.text;
      else return { text, reason: event.reason, states };
    }
  };
  return { engine, scheduler, run };
}

test('without batching, equal tasks run in order of arrival', async () => {
  const { engine, run } = setup({ maxBatch: 1 });
  await Promise.all([run('a 3'), run('b 2'), run('c 1')]);
  assert.equal(engine.log.join(''), 'aaabbc');
  assert.equal(engine.open, 0);
});

test('equal tasks run together, and others join as soon as there is room', async () => {
  const { engine, run } = setup({ maxBatch: 2 });
  await Promise.all([run('a 3'), run('b 1'), run('c 3'), run('x 2', 'background')]);
  // a starts at once. b joins, and c takes its place. x is less urgent, so it
  // waits although there is room at the end.
  assert.equal(engine.log.join(''), 'aabacccxx');
});

test('a group must fit into memory, where all are as large as the largest', async () => {
  const runTwo = async (sizes) => {
    const engine = new EvictingEngine();
    engine.sizes = sizes;
    const { run } = setup({ maxContextMB: 100 }, engine);
    await Promise.all([run('a 5'), run('b 5')]);
    return [engine.log.join(''), engine.evicted];
  };
  assert.deepEqual(await runTwo({ a: 50, b: 10 }), ['aababababb', []]);
  assert.deepEqual(await runTwo({ a: 60, b: 10 }), ['aaaaabbbbb', []]);
  // The size of b is only known after its first step.
  assert.deepEqual(await runTwo({ a: 30, b: 60 }), ['aabaaabbbb', []]);
  assert.deepEqual(await runTwo({ a: 50, b: 60 }), ['aabaaabbbb', ['b']]);
});

test('empty tokens are not passed on', async () => {
  const engine = {
    async *generate() {
      yield { type: 'token', text: '' };
      yield { type: 'token', text: 'x' };
      yield { type: 'done', reason: 'stop', promptTokens: 1, completionTokens: 1 };
    },
  };
  const request = createRequest({ messages: [{ role: 'user', content: 'hi' }] });
  const events = await Array.fromAsync(new Scheduler(engine).generate(request, never));
  assert.deepEqual(events.map((event) => event.text), ['x', undefined]);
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
  const { engine, run } = setup({ promoteAfterMs: 1000, maxBatch: 1 });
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

  assert.deepEqual(first.states, ['QUEUED', 'RUNNING', 'SUSPENDED', 'CANCELLED']);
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

/** Starts a, then b interrupts a, then c interrupts b. */
async function interruptTwice(engine) {
  const { run } = setup({ maxInMemory: 1 }, engine);
  let b;
  let c;
  engine.onToken = (name, count) => {
    if (count !== 2) return;
    if (name === 'a') b = run('b 3', 'interactive');
    if (name === 'b') c = run('c 3', 'critical');
  };
  const a = await run('a 3', 'background');
  return [a, await b, await c];
}

test('an urgent task gets memory by evicting a less urgent one', async () => {
  const engine = new EvictingEngine();
  const results = await interruptTwice(engine);
  assert.equal(engine.log.join(''), 'aabbcccba');
  assert.equal(engine.mostInMemory, 1);
  assert.deepEqual(results.map((r) => r.text), ['a0 a1 a2 ', 'b0 b1 b2 ', 'c0 c1 c2 ']);
  assert.deepEqual(results[0].states, [
    'QUEUED',
    'RUNNING',
    'SUSPENDED',
    'EVICTED',
    'RUNNING',
    'DONE',
  ]);
});

test('if evicting fails, urgent tasks wait instead', async () => {
  const engine = new EvictingEngine();
  engine.evictWorks = false;
  await interruptTwice(engine);
  assert.equal(engine.log.join(''), 'aaabbbccc');
  assert.equal(engine.mostInMemory, 1);
});

test('equal tasks do not evict each other', async () => {
  const engine = new EvictingEngine();
  const { run } = setup({ maxInMemory: 1 }, engine);
  const results = await Promise.all([run('a 3'), run('b 3')]);
  for (const { states } of results) assert.deepEqual(states, ['QUEUED', 'RUNNING', 'DONE']);
});

test('a caller who stops reading loses its memory to others', async () => {
  const engine = new EvictingEngine();
  const { scheduler, run } = setup({ maxInMemory: 1 }, engine);
  const request = createRequest({ messages: [{ role: 'user', content: 'stalled 40' }] });
  const stalled = scheduler.generate(request, never);
  await stalled.next();
  assert.equal((await run('other 3')).reason, 'stop');

  let rest = 0;
  for await (const event of stalled) if (event.type === 'token') rest++;
  assert.equal(rest, 39, 'it continues without losing anything');
});

test('cancelling an evicted task does not load it again', async () => {
  const engine = new EvictingEngine();
  const { run } = setup({ maxInMemory: 1 }, engine);
  const controller = new AbortController();
  let urgent;
  engine.onToken = (name, count) => {
    if (name === 'a' && count === 1) urgent = run('u 4', 'critical');
    if (name === 'u' && count === 2) controller.abort();
  };
  const a = await run('a 9', 'background', { signal: controller.signal });
  assert.equal(a.reason, 'cancelled');
  assert.ok(a.states.includes('EVICTED'));
  assert.equal((await urgent).reason, 'stop');
  assert.equal(engine.mostInMemory, 1);
});

/** Starts a (background), b (interactive) and c (critical), each interrupting the last. */
async function nested(options, sizes, softCaps = {}) {
  const engine = new EvictingEngine();
  engine.sizes = sizes;
  const { run } = setup(options, engine);
  const started = [];
  const start = (name, priority) =>
    started.push(run(`${name} 3`, priority, { softCapMB: softCaps[name] }));
  engine.onToken = (name, count) => {
    if (name === 'a' && count === 1) start('b', 'interactive');
    if (name === 'b' && count === 1) start('c', 'critical');
  };
  start('a', 'background');
  for (const task of started) assert.equal((await task).reason, 'stop');
  return engine.evicted;
}

test('contexts are evicted when together they are too large', async () => {
  assert.deepEqual(await nested({ maxContextMB: 100 }, { a: 30, b: 30, c: 30 }), []);
  assert.deepEqual(await nested({ maxContextMB: 100 }, { a: 50, b: 40, c: 30 }), ['a']);
  // One task may exceed the limit alone. There is nothing better to do.
  assert.deepEqual(await nested({ maxContextMB: 100 }, { a: 1, b: 1, c: 500 }), ['a', 'b']);
});

test('a task above its soft cap is evicted before a less urgent one', async () => {
  const sizes = { a: 10, b: 50, c: 50 };
  assert.deepEqual(await nested({ maxContextMB: 100 }, sizes, { b: 20 }), ['b']);
});

test('under pressure, only the running task stays in memory', async () => {
  const engine = new EvictingEngine();
  const { scheduler, run } = setup({}, engine);
  let urgent;
  engine.onToken = (name, count) => {
    if (name === 'a' && count === 1) urgent = run('u 4', 'critical');
    if (name === 'u' && count === 2) scheduler.setMemoryPressure('warn');
    if (name === 'u' && count === 4) assert.deepEqual([...engine.inMemory], ['u']);
  };
  const a = await run('a 3', 'interactive');
  await urgent;
  assert.deepEqual(engine.evicted, ['a']);
  assert.equal(a.text, 'a0 a1 a2 ');
});

test('at "warn", background work stops until it is promoted', async () => {
  const engine = new EvictingEngine();
  const { scheduler, run } = setup({ promoteAfterMs: 40 }, engine);
  engine.onToken = (_name, count) => {
    if (count === 2) scheduler.setMemoryPressure('warn');
  };
  const started = performance.now();
  const { states } = await run('a 4', 'background');
  assert.ok(performance.now() - started >= 35, 'it waited');
  assert.deepEqual(states, [
    'QUEUED',
    'RUNNING',
    'SUSPENDED',
    'EVICTED',
    'RUNNING',
    'DONE',
  ]);
});

test('at "critical", background work waits for the pressure to end', async () => {
  const engine = new EvictingEngine();
  const { scheduler, run } = setup({ promoteAfterMs: 1 }, engine);
  engine.onToken = (name, count) => {
    if (name === 'a' && count === 2) scheduler.setMemoryPressure('critical');
  };
  const background = run('a 4', 'background');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await run('i 2', 'interactive')).reason, 'stop', 'others still run');
  assert.equal(engine.log.join(''), 'aaii');
  assert.equal(engine.inMemory.size, 0);

  scheduler.setMemoryPressure('normal');
  assert.equal((await background).text, 'a0 a1 a2 a3 ');
});

test('pressure does no harm if contexts cannot be evicted', async () => {
  const { engine, scheduler, run } = setup();
  let urgent;
  engine.onToken = (name, count) => {
    if (name === 'a' && count === 1) urgent = run('u 2', 'critical');
    if (name === 'u') scheduler.setMemoryPressure('critical');
  };
  assert.equal((await run('a 3', 'interactive')).reason, 'stop');
  await urgent;
});
