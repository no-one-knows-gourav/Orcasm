import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findPython } from '../dist/system/paths.js';

const script = fileURLToPath(new URL('../python/worker.py', import.meta.url));

// Python once aborted here, and macOS showed "Python quit unexpectedly".
test('a model that cannot load ends the worker without a crash', async () => {
  const worker = spawn(findPython(), [script, 'no/such-model'], {
    env: { ...process.env, HF_HUB_OFFLINE: '1' },
  });
  let output = '';
  let errorOutput = '';
  worker.stdout.on('data', (chunk) => (output += chunk));
  worker.stderr.on('data', (chunk) => (errorOutput += chunk));

  const [code, signal] = await once(worker, 'close'); // its input stays open
  assert.deepEqual({ code, signal }, { code: 1, signal: null }, errorOutput);
  assert.equal(JSON.parse(output).type, 'error');
});
