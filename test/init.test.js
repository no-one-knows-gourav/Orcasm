import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

test('every template can be created, is valid, and never overwrites a file', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const init = (...args) => spawnSync(process.execPath, [cli, 'init', ...args], { cwd: folder, encoding: 'utf8' });
  const names = ['chat', 'media', 'team', 'tools'];
  for (const name of names) {
    assert.match(init(name).stdout, new RegExp(`Created ${name}\\.mjs`));
    execFileSync(process.execPath, ['--check', join(folder, `${name}.mjs`)]);
  }
  assert.deepEqual(readdirSync(folder), names.map((name) => `${name}.mjs`));
  assert.match(init('chat').stderr, /exists already/);
  assert.match(init('practice').stdout, /npm install orcasm && cd practice-project/);
  assert.ok(existsSync(join(folder, 'practice-project', 'src', 'math.mjs')));
  const again = init('practice');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /exists already/);
  assert.match(init().stderr, /orcasm init media/);
  assert.match(init('constructor').stderr, /Choose/);
  assert.match(readFileSync(join(folder, 'team.mjs'), 'utf8'), /defineGraph/);
});
