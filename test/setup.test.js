import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { choose } from '../dist/cli/setup.js';
import { isDownloaded, NEURAL_ENGINE_MODEL, SEEING_MODEL, STARTER_MODEL } from '../dist/engines/find-model.js';
import { verifyChecksum } from '../dist/system/python-setup.js';

const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

function temporaryFolder(t) {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  t.after(() => rmSync(folder, { recursive: true }));
  return folder;
}

test('the wishes decide what is installed', () => {
  assert.deepEqual(choose({}), { packs: ['base'], models: [STARTER_MODEL] });
  assert.deepEqual(choose({ model: ['org/a', 'org/b'] }), { packs: ['base'], models: ['org/a', 'org/b'] });
  const all = choose({ media: true, 'neural-engine': true });
  assert.deepEqual(all.packs, ['base', 'media', 'neural-engine']);
  assert.ok(all.models.includes(SEEING_MODEL) && all.models.includes(NEURAL_ENGINE_MODEL));
  for (const model of ['name', '--local-dir/x', 'a/b/c', '../b']) {
    assert.throws(() => choose({ model: [model] }), /not the name of a model/);
  }
});

test('nothing is downloaded without an answer', (t) => {
  const home = temporaryFolder(t);
  const env = { PATH: process.env.PATH, HOME: home };
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'setup'], { env, encoding: 'utf8' });
  assert.equal(status, 1);
  assert.match(stdout, /Orcasm will download/);
  assert.match(stderr, /--yes/);
  assert.ok(!readdirSync(home).includes('.cache'));
});

test('a download with other content is refused', async (t) => {
  const file = join(temporaryFolder(t), 'file');
  writeFileSync(file, 'hello');
  await verifyChecksum(file, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  writeFileSync(file, 'hell0');
  await assert.rejects(verifyChecksum(file, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'), /not used/);
});

test('an interrupted model download is noticed', (t) => {
  const hub = temporaryFolder(t);
  const before = process.env.HF_HUB_CACHE;
  process.env.HF_HUB_CACHE = hub;
  t.after(() => (before === undefined ? delete process.env.HF_HUB_CACHE : (process.env.HF_HUB_CACHE = before)));
  const model = join(hub, 'models--org--m');
  for (const folder of ['blobs', 'refs', 'snapshots/1']) mkdirSync(join(model, folder), { recursive: true });
  writeFileSync(join(model, 'refs/main'), '1');
  writeFileSync(join(model, 'snapshots/1/config.json'), '{}');
  assert.equal(isDownloaded('org/m'), false);
  writeFileSync(join(model, 'snapshots/1/model.safetensors'), '');
  assert.equal(isDownloaded('org/m'), true);
  writeFileSync(join(model, 'blobs/abc.incomplete'), '');
  assert.equal(isDownloaded('org/m'), false);
});

test('packages are pinned, checked, and the same in every list', () => {
  const versions = new Map();
  for (const pack of ['base', 'media', 'neural-engine']) {
    const list = readFileSync(new URL(`../python/requirements/${pack}.txt`, import.meta.url), 'utf8');
    for (const entry of list.replaceAll('\\\n', '').trim().split('\n')) {
      const [, name, version] = entry.match(/^([\w.-]+)==([\w.]+).*--hash=sha256:/) ?? assert.fail(entry);
      assert.equal(versions.get(name) ?? version, version, name);
      versions.set(name, version);
    }
  }
  assert.ok(versions.has('mlx-lm') && versions.has('mlx-vlm') && versions.has('coremltools'));
});
