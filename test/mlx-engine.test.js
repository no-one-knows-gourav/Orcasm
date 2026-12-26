import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequest, InvalidRequestError } from '../dist/engines/engine.js';
import { MlxEngine } from '../dist/engines/mlx-engine.js';

const stub = fileURLToPath(new URL('./stub-worker.js', import.meta.url));
const never = new AbortController().signal;
const ask = (content) => createRequest({ messages: [{ role: 'user', content }] });

let engine;
const create = (...args) =>
  (engine = new MlxEngine({ model: 'stub', command: [process.execPath, stub, ...args] }));

afterEach(() => engine.close());

async function run(content, signal = never) {
  let text = '';
  for await (const event of engine.generate(ask(content), signal)) {
    if (event.type === 'token') text += event.text;
    else return { text, reason: event.reason, pid: event.promptTokens };
  }
}

test('simultaneous requests take turns and do not mix', async () => {
  create();
  const results = await Promise.all([run('a'), run('b'), run('c')]);
  assert.deepEqual(results.map((r) => r.text), ['a0 a1 a2 ', 'b0 b1 b2 ', 'c0 c1 c2 ']);
  assert.equal(new Set(results.map((r) => r.pid)).size, 1, 'one shared process');
});

test('aborting ends with "cancelled" and the next request is clean', async () => {
  create();
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  assert.equal((await run('endless', controller.signal)).reason, 'cancelled');
  assert.equal((await run('a')).text, 'a0 a1 a2 ');
});

test('leaving the loop early does not leak tokens into the next request', async () => {
  create();
  for await (const _ of engine.generate(ask('endless'), never)) break;
  assert.equal((await run('a')).text, 'a0 a1 a2 ');
});

test('a request cancelled while waiting in line never starts', async () => {
  create();
  const controller = new AbortController();
  const first = run('a');
  const second = run('b', controller.signal);
  controller.abort();
  assert.equal((await first).reason, 'stop');
  assert.deepEqual(await second, { text: '', reason: 'cancelled', pid: 0 });
});

test('after a crash, the reason is reported and a new process starts', async () => {
  create();
  const before = await run('a');
  await assert.rejects(run('crash'), /Metal ran out of memory/);
  const after = await run('a');
  assert.equal(after.text, 'a0 a1 a2 ');
  assert.notEqual(after.pid, before.pid);
});

test('a rejected request keeps its type and does not restart the process', async () => {
  create();
  const before = await run('a');
  await assert.rejects(run('reject'), InvalidRequestError);
  assert.equal((await run('a')).pid, before.pid);
});

test('a model that cannot load is reported by start()', async () => {
  create('fail-to-load');
  await assert.rejects(engine.start(), /Could not load the model/);
});

test('a missing program is reported instead of crashing', async () => {
  engine = new MlxEngine({ model: 'x', command: ['no-such-program'] });
  await assert.rejects(engine.start(), /ENOENT/);
});

test('closing ends the process and rejects running and later requests', async () => {
  create();
  await engine.start();
  const running = assert.rejects(run('endless'), /stopped/);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await engine.close();
  await running;
  await assert.rejects(run('a'), /closed/);
});
