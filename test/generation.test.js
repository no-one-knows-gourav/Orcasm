import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRequest } from '../dist/engines/engine.js';
import { FakeEngine } from '../dist/engines/fake-engine.js';
import { requestGeneration } from '../dist/engines/request-generation.js';
import { serveGeneration } from '../dist/engines/serve-generation.js';
import { startServer } from '../dist/transport/server.js';

let folder;
let socketPath;
let server;
let errors;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  socketPath = join(folder, 'test.sock');
  errors = [];
});

afterEach(async () => {
  await server.close();
  rmSync(folder, { recursive: true });
});

async function serve(engine) {
  server = await startServer({
    socketPath,
    onConnection: (connection) => serveGeneration(engine, connection),
    onError: (error) => errors.push(error),
  });
}

const ask = (content) => createRequest({ messages: [{ role: 'user', content }] });
const done = { type: 'done', reason: 'stop', promptTokens: 1, completionTokens: 1 };

// Generates forever, and records whether it was stopped properly.
class EndlessEngine {
  produced = 0;
  stopped = Promise.withResolvers();

  async *generate(_prompt, signal) {
    try {
      while (!signal.aborted) {
        await sleep(5);
        this.produced++;
        yield { type: 'token', text: `${this.produced} ` };
      }
      yield { ...done, reason: 'cancelled' };
    } finally {
      this.stopped.resolve();
    }
  }
}

async function collect(stream) {
  const pieces = [];
  for await (const event of stream) {
    if (event.type === 'token') pieces.push(event.text);
  }
  return pieces;
}

test('tokens arrive one by one and in order', async () => {
  await serve(new FakeEngine(1));
  assert.deepEqual(await collect(requestGeneration(socketPath, ask('hello there'))), [
    'You ',
    'said: ',
    'hello ',
    'there',
  ]);
});

test('aborting stops the engine and ends the stream without an error', async () => {
  const engine = new EndlessEngine();
  await serve(engine);
  const controller = new AbortController();

  const received = [];
  for await (const event of requestGeneration(socketPath, ask(''), controller.signal)) {
    received.push(event);
    if (received.length === 3) controller.abort();
  }
  await engine.stopped.promise;
  assert.equal(received.at(-1).reason, 'cancelled');
  assert.deepEqual(errors, []);
});

test('leaving the loop early stops the engine', async () => {
  const engine = new EndlessEngine();
  await serve(engine);
  for await (const _ of requestGeneration(socketPath, ask(''))) break;
  await engine.stopped.promise;
});

test('an already aborted signal starts nothing', async () => {
  const engine = new EndlessEngine();
  await serve(engine);
  const stream = requestGeneration(socketPath, ask(''), AbortSignal.abort());
  assert.deepEqual(await collect(stream), []);
  assert.equal(engine.produced, 0);
});

test('cancelling one client does not affect another', async () => {
  await serve(new FakeEngine(5));
  const controller = new AbortController();
  const cancelled = requestGeneration(socketPath, ask('a b c d e f'), controller.signal);
  const other = collect(requestGeneration(socketPath, ask('a b c d e f')));
  await cancelled.next();
  controller.abort();
  await collect(cancelled);
  assert.equal((await other).join(''), 'You said: a b c d e f');
});

test('an engine failure reaches the client, and the server keeps working', async () => {
  let shouldFail = true;
  await serve({
    async *generate() {
      yield { type: 'token', text: 'ok' };
      if (shouldFail) throw new Error('out of memory');
      yield done;
    },
  });
  await assert.rejects(collect(requestGeneration(socketPath, ask(''))), /out of memory/);
  shouldFail = false;
  assert.deepEqual(await collect(requestGeneration(socketPath, ask(''))), ['ok']);
});

test('closing the server stops the engine and tells the client', async () => {
  const engine = new EndlessEngine();
  await serve(engine);
  const stream = requestGeneration(socketPath, ask(''));
  await stream.next();
  await server.close();
  await engine.stopped.promise;
  await assert.rejects(collect(stream), /disconnected before/);
  await serve(engine); // so that afterEach has a server to close
});

test('a client that breaks the protocol is disconnected', async () => {
  const engine = new EndlessEngine();
  await serve(engine);
  const bad = createConnection(socketPath);
  bad.resume();
  bad.write('{"type":"generate","messages":[{"role":"user","content":""}]}\n{"type":"nonsense"}\n');
  await once(bad, 'close');
  await engine.stopped.promise;
  assert.match(errors[0].message, /Unexpected message type/);
});
