import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { runSandboxed } from '../dist/security/sandbox.js';
import { findMissingReads, runAction } from '../dist/tools/actions.js';

const nothing = { fsRead: [], fsWrite: [], allowExec: false, allowNetwork: false };
const signal = new AbortController().signal;
let folder;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  mkdirSync(join(folder, 'src'));
  writeFileSync(join(folder, 'src/a.txt'), 'hello\n');
  writeFileSync(join(folder, 'secret.txt'), 'secret\n');
  symlinkSync('../secret.txt', join(folder, 'src/link'));
});
afterEach(() => rmSync(folder, { recursive: true }));

const act = (action, capabilities, seenFiles = new Set()) =>
  runAction(action, { folder, signal, seenFiles, capabilities: { ...nothing, ...capabilities } });
const read = (target, fsRead) => act({ type: 'read', target }, { fsRead });
const write = (target, fsWrite) => act({ type: 'write', target, content: 'new\n' }, { fsWrite });
const run = (target, extra) => act({ type: 'run', target }, { allowExec: true, ...extra });

test('reading works inside the allowed folder only', async () => {
  assert.deepEqual(await read('src/a.txt', ['./src']), { ok: true, text: 'hello\n' });
  for (const path of ['secret.txt', 'src/../secret.txt', join(folder, 'secret.txt'), '/etc/passwd']) {
    const result = await read(path, ['./src']);
    assert.equal(result.ok, false, path);
    assert.match(result.text, /Operation not permitted/);
  }
});

test('a symbolic link does not lead out of the allowed folder', async () => {
  assert.equal((await read('src/link', ['./src'])).ok, false);
  assert.equal((await write('src/link', ['./src'])).ok, false);
  assert.equal(readFileSync(join(folder, 'secret.txt'), 'utf8'), 'secret\n');
});

test('listing works inside the allowed folder only', async () => {
  const listed = await act({ type: 'list', target: 'src' }, { fsRead: ['./src'] });
  assert.equal(listed.text, 'a.txt\nlink\n');
  assert.equal((await act({ type: 'list', target: '.' }, { fsRead: ['./src'] })).ok, false);
});

test('writing works inside the allowed folder only, and reports the change', async () => {
  assert.deepEqual((await write('src/a.txt', ['./src'])).change, {
    path: 'src/a.txt',
    before: 'hello\n',
    after: 'new\n',
  });
  assert.equal((await write('src/deep/er/b.txt', ['./src'])).change.before, null);
  assert.equal(readFileSync(join(folder, 'src/deep/er/b.txt'), 'utf8'), 'new\n');

  assert.equal((await write('secret.txt', ['./src'])).ok, false);
  assert.equal(readFileSync(join(folder, 'secret.txt'), 'utf8'), 'secret\n');
});

test('finds files that would be replaced without having been read', async () => {
  const actions = ['src/a.txt', './src/a.txt', 'src/new.txt', 'secret.txt'].map((target) => ({
    type: 'write',
    target,
    content: 'new\n',
  }));
  const capabilities = { ...nothing, fsRead: ['./src'], fsWrite: ['./src'] };
  const context = { folder, signal, capabilities, seenFiles: new Set() };
  const reads = await findMissingReads(actions, context);
  assert.deepEqual(reads.map((r) => r.target), ['src/a.txt', './src/a.txt']);

  await runAction(reads[0], context);
  assert.deepEqual(await findMissingReads(actions, context), []);
});

test('an edit replaces exactly one place', async () => {
  const file = join(folder, 'src/code.js');
  const original = 'one();\ntwo();\ntwo();\nlast();'; // no newline at the end
  const edit = async (oldText, newText, fsWrite = ['./src']) => {
    writeFileSync(file, original);
    const action = { type: 'edit', target: 'src/code.js', oldText, newText };
    const result = await act(action, { fsWrite });
    return { ...result, content: readFileSync(file, 'utf8') };
  };
  const good = await edit('one();\n', 'cost("$&");\n');
  assert.equal(good.content, 'cost("$&");\ntwo();\ntwo();\nlast();\n');
  assert.equal(good.change.before, original);
  assert.equal((await edit('last();\n', '')).content, 'one();\ntwo();\ntwo();\n');

  for (const [oldText, problem] of [
    ['two();\n', /appears 2 times/],
    ['three();\n', /not in the file/],
    ['', /not in the file/],
  ]) {
    const bad = await edit(oldText, 'x\n');
    assert.match(bad.text, problem);
    assert.equal(bad.content, original);
  }
  assert.equal((await edit('one();\n', 'x\n', ['./other'])).content, original);
});

test('reading does not include writing, and the reverse', async () => {
  const write = { type: 'write', target: 'src/a.txt', content: 'x' };
  assert.equal((await act(write, { fsRead: ['./src'] })).ok, false);
  assert.equal((await act({ type: 'read', target: 'src/a.txt' }, { fsWrite: ['./src'] })).ok, false);
});

test('a folder that does not exist yet can be allowed', async () => {
  assert.equal((await write('out/new.txt', ['./out'])).ok, true);
});

test('a single file can be allowed', async () => {
  assert.equal((await read('src/a.txt', ['./src/a.txt'])).ok, true);
  assert.equal((await write('src/b.txt', ['./src/a.txt'])).ok, false);
});

test('git folders cannot be changed, even inside an allowed folder', async () => {
  mkdirSync(join(folder, '.git/hooks'), { recursive: true });
  for (const path of ['.git/hooks/pre-commit', '.GIT/config', 'sub/.git/config']) {
    assert.equal((await write(path, ['.'])).ok, false, path);
  }
  assert.equal((await write('.gitignore', ['.'])).ok, true);
});

test('a strange path cannot add rules to the sandbox', async () => {
  const path = './x")) (allow default) (allow file-read* (subpath "/';
  assert.equal((await read('secret.txt', [path])).ok, false);
});

test('programs cannot be started without permission', async () => {
  assert.equal((await act({ type: 'run', target: 'echo hi' }, {})).ok, false);
  // Even if our own check were missing, macOS would refuse.
  const options = { folder, capabilities: nothing };
  const result = await runSandboxed('/bin/sh', ['-c', '/bin/echo hi; /bin/ls'], options);
  assert.doesNotMatch(result.output, /hi/);
});

test('allowed programs, and those they start, stay inside the sandbox', async () => {
  const fs = { fsRead: ['./src'], fsWrite: ['./src'] };
  assert.equal((await run('cat src/a.txt | tr a-z A-Z', fs)).text, 'HELLO\n');
  assert.equal((await run('cat secret.txt', fs)).ok, false);
  assert.equal((await run('echo x > escaped.txt', fs)).ok, false);
  assert.equal(existsSync(join(folder, 'escaped.txt')), false);

  const script = `require('fs').writeFileSync('src/made.txt', String(6 * 7));
    try { require('fs').readFileSync('secret.txt') } catch (e) { console.log(e.code) }`;
  const node = await run(`node -e "${script}"`, fs);
  assert.equal(node.text, 'EPERM\n');
  assert.equal(readFileSync(join(folder, 'src/made.txt'), 'utf8'), '42');
});

test('our passwords in environment variables are not passed on', async () => {
  process.env.ORCASM_TEST_SECRET = 'abc';
  const { text } = await run('env');
  delete process.env.ORCASM_TEST_SECRET;
  assert.doesNotMatch(text, /ORCASM_TEST_SECRET|HOME=/);
});

test('the network needs its own permission', async () => {
  const server = createServer((_request, response) => response.end('online')).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const command = `curl -s --max-time 5 http://127.0.0.1:${server.address().port}`;
  const denied = await run(command);
  const allowed = await run(command, { allowNetwork: true });
  server.close();
  assert.equal(denied.ok, false);
  assert.equal(allowed.text, 'online');
});

test('stopping also ends the programs that a program started', async () => {
  const started = performance.now();
  const capabilities = { ...nothing, allowExec: true };
  const command = ['-c', 'sleep 30 & sleep 30'];
  const slow = await runSandboxed('/bin/sh', command, { folder, capabilities, timeoutMs: 200 });
  assert.equal(slow.timedOut, true);

  const signal = AbortSignal.timeout(200);
  const aborted = await runSandboxed('/bin/sh', command, { folder, capabilities, signal });
  assert.equal(aborted.exitCode, null);
  assert.ok(performance.now() - started < 5000);
});
