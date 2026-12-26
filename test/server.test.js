import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection, Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect } from '../dist/transport/client.js';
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
  await server?.close();
  server = undefined;
  rmSync(folder, { recursive: true });
});

const echo = async (connection) => {
  for await (const message of connection.messages()) {
    await connection.send(message);
  }
};

async function start(onConnection = echo) {
  server = await startServer({
    socketPath,
    onConnection,
    onError: (error) => errors.push(error),
  });
}

async function exchange(messages) {
  const connection = await connect(socketPath);
  const replies = [];
  const sendAll = async () => {
    for (const message of messages) await connection.send(message);
    connection.finishSending();
  };
  const receiveAll = async () => {
    for await (const reply of connection.messages()) replies.push(reply);
  };
  await Promise.all([sendAll(), receiveAll()]);
  return replies;
}

test('replies arrive in order, including after the client stops sending', async () => {
  await start();
  const messages = Array.from({ length: 200 }, (_, id) => ({
    type: 'ping',
    id,
    padding: 'x'.repeat(10_000),
  }));
  assert.deepEqual(await exchange(messages), messages);
  assert.deepEqual(errors, []);
});

test('only the current user can open the socket', async () => {
  await start();
  assert.equal(statSync(socketPath).mode & 0o777, 0o600);
});

test('closing removes the socket file, even with a client connected', async () => {
  await start();
  const connection = await connect(socketPath);
  await server.close();
  server = undefined;
  connection.close();
  assert.equal(existsSync(socketPath), false);
  assert.deepEqual(errors, []);
});

test('a socket left by a crashed server is replaced', async () => {
  const crash = `require('node:net').createServer()
    .listen(${JSON.stringify(socketPath)}, () => process.kill(process.pid, 'SIGKILL'))`;
  spawnSync(process.execPath, ['-e', crash]);
  assert.equal(existsSync(socketPath), true);

  await start();
  assert.deepEqual(await exchange([{ type: 'hi' }]), [{ type: 'hi' }]);
});

test('a second server cannot take over a running one', async () => {
  await start();
  await assert.rejects(
    startServer({ socketPath, onConnection: echo, onError() {} }),
    /already running/,
  );
  assert.deepEqual(await exchange([{ type: 'hi' }]), [{ type: 'hi' }]);
});

test('an ordinary file is never deleted', async () => {
  writeFileSync(socketPath, 'important');
  await assert.rejects(start(), /not a socket/);
  assert.equal(existsSync(socketPath), true);
});

test('a path that is too long is rejected', async () => {
  socketPath = join(folder, 'x'.repeat(100));
  await assert.rejects(start(), /longer than/);
});

test('one bad client does not affect the others', async () => {
  await start();
  const bad = createConnection(socketPath);
  bad.write('not json\n');
  await once(bad, 'close');
  assert.equal(errors.length, 1);
  assert.deepEqual(await exchange([{ type: 'hi' }]), [{ type: 'hi' }]);
});

test('sending pauses while the reader is slow, then resumes', async () => {
  const total = 500;
  let sent = 0;
  await start(async (connection) => {
    for (; sent < total; sent++) {
      await connection.send({ type: 'data', padding: 'x'.repeat(64_000) });
    }
  });

  const slow = createConnection(socketPath);
  await sleep(300);
  const sentWhilePaused = sent;
  assert.ok(sentWhilePaused < 50, `sent ${sentWhilePaused} without a reader`);

  let lines = 0;
  slow.on('data', (chunk) => {
    for (const byte of chunk) if (byte === 10) lines++;
  });
  slow.end();
  await once(slow, 'close');
  assert.equal(lines, total);
});

test('a paused sender gets an error if the reader disappears', async () => {
  await start(async (connection) => {
    while (true) {
      await connection.send({ type: 'data', padding: 'x'.repeat(64_000) });
    }
  });
  const client = createConnection(socketPath);
  await sleep(100);
  client.destroy();
  await sleep(100);
  assert.equal(errors.length, 1);
});

test('an error event on the server is reported and does not crash it', async () => {
  // Capture Node's own server object so that we can fake a failure.
  const listen = mock.method(NetServer.prototype, 'listen');
  await start();
  const netServer = listen.mock.calls[0].this;
  listen.mock.restore();

  netServer.emit('error', new Error('too many open files'));
  assert.equal(errors[0].message, 'too many open files');
  assert.deepEqual(await exchange([{ type: 'hi' }]), [{ type: 'hi' }]);
});

test('the server survives an onError that throws', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  server = await startServer({
    socketPath,
    onConnection: echo,
    onError() {
      throw new Error('broken logger');
    },
  });
  const bad = createConnection(socketPath);
  bad.write('not json\n');
  await once(bad, 'close');
  assert.deepEqual(await exchange([{ type: 'hi' }]), [{ type: 'hi' }]);
  assert.equal(log.mock.callCount(), 1);
});
