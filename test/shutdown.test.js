import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

const shutdownUrl = new URL('../dist/cli/shutdown.js', import.meta.url).href;

// These tests end a whole program, so each one runs in a separate process.
async function run(code, signal) {
  const child = spawn(process.execPath, [
    '--input-type=module',
    '-e',
    `import { installShutdownHandlers, onShutdown } from ${JSON.stringify(shutdownUrl)};
     import { EventEmitter } from 'node:events';
     installShutdownHandlers();
     onShutdown(async () => { await null; console.log('cleaned up'); });
     setInterval(() => {}, 1000); // keep running until told to stop
     ${code}
     console.log('ready');`,
  ]);
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    if (signal && String(chunk).includes('ready')) child.kill(signal);
  });
  const [exitCode] = await once(child, 'close');
  return { exitCode, stdout, stderr };
}

test('an error event with no listener cleans up and exits with 1', async () => {
  const result = await run(`new EventEmitter().emit('error', new Error('boom'));`);
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /cleaned up/);
  assert.match(result.stderr, /boom/);
});

test('a promise rejection nobody handled does the same', async () => {
  const result = await run(`Promise.reject(new Error('boom'));`);
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /cleaned up/);
  assert.match(result.stderr, /boom/);
});

test('Ctrl+C and termination clean up first', async () => {
  const [interrupted, terminated] = await Promise.all([
    run('', 'SIGINT'),
    run('', 'SIGTERM'),
  ]);
  assert.equal(interrupted.exitCode, 130);
  assert.equal(terminated.exitCode, 143);
  assert.match(interrupted.stdout, /cleaned up/);
  assert.match(terminated.stdout, /cleaned up/);
});

test('one failing cleanup does not prevent the others', async () => {
  const result = await run(
    `onShutdown(() => { throw new Error('bad cleanup'); });
     onShutdown(() => console.log('last one ran'));`,
    'SIGTERM',
  );
  assert.equal(result.exitCode, 143);
  assert.match(result.stdout, /last one ran/);
});

test('closing the terminal cleans up, the newest first', async () => {
  const result = await run(`onShutdown(() => console.log('newest'));`, 'SIGHUP');
  assert.equal(result.exitCode, 129);
  assert.match(result.stdout, /newest\ncleaned up/);
});

test('programs that we started end with us, even without cleaning up', async () => {
  const processUrl = new URL('../dist/system/run-process.js', import.meta.url).href;
  const seconds = `30.${process.pid}`; // to find it again
  await run(
    `const { runProcess } = await import(${JSON.stringify(processUrl)});
     runProcess('/bin/sleep', ['${seconds}'], { folder: '/', timeoutMs: 60_000, maxOutputBytes: 10 });
     setTimeout(() => process.exit(1), 300);`,
  );
  const found = spawn('/usr/bin/pgrep', ['-f', `sleep ${seconds}`]);
  const [exitCode] = await once(found, 'close');
  assert.equal(exitCode, 1, 'it is still running');
});
