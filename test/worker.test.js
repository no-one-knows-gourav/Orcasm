import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findPython } from '../dist/system/paths.js';

const scriptOf = (name) => fileURLToPath(new URL(`../python/${name}`, import.meta.url));

async function runWithoutModel(contextsFolder, name = 'mlx_worker.py') {
  const worker = spawn(findPython(), ['-B', scriptOf(name), 'no/such-model', contextsFolder], {
    env: { ...process.env, HF_HUB_OFFLINE: '1' },
  });
  let output = '';
  let errorOutput = '';
  worker.stdout.on('data', (chunk) => (output += chunk));
  worker.stderr.on('data', (chunk) => (errorOutput += chunk));
  const [code, signal] = await once(worker, 'close'); // its input stays open
  return { code, signal, output, errorOutput };
}

// Python once aborted here, and macOS showed "Python quit unexpectedly".
for (const name of ['mlx_worker.py', 'coreml_worker.py']) {
  test(`a model that cannot load ends ${name} without a crash`, async () => {
    const { code, signal, output, errorOutput } = await runWithoutModel('/nonexistent', name);
    assert.deepEqual({ code, signal }, { code: 1, signal: null }, errorOutput);
    assert.equal(JSON.parse(output).type, 'error');
  });
}

test('contexts of dead workers are deleted, and nothing else', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const dead = spawn('/usr/bin/true');
  await once(dead, 'close');
  const names = { dead: String(dead.pid), running: String(process.pid), other: 'notes' };
  for (const name of Object.values(names)) mkdirSync(join(folder, name));

  await runWithoutModel(folder);
  assert.equal(existsSync(join(folder, names.dead)), false);
  assert.equal(existsSync(join(folder, names.running)), true);
  assert.equal(existsSync(join(folder, names.other)), true);
});
