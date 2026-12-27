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
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { resolveAccess, runSandboxed } from '../dist/security/sandbox.js';
import { findMissingReads, runAction } from '../dist/tools/actions.js';

const nothing = { fsRead: [], fsWrite: [], allowExec: false, allowNetwork: false };
const signal = new AbortController().signal;
const inTurn = () => ({ tools: [], modalities: [], toolsUsed: new Set(), lookedAt: new Set() });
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
  runAction(action, { ...inTurn(), folder, signal, seenFiles, capabilities: { ...nothing, ...capabilities } });
const read = (target, fsRead) => act({ type: 'read', target }, { fsRead });
const write = (target, fsWrite) => act({ type: 'write', target, content: 'new\n' }, { fsWrite });
const run = (target, extra) => act({ type: 'run', target }, { allowExec: true, ...extra });

test('reading works inside the allowed folder only', async () => {
  const { ok, text } = await read('src/a.txt', ['./src']);
  assert.deepEqual({ ok, text }, { ok: true, text: 'hello\n' });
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
  const context = { ...inTurn(), folder, signal, capabilities, seenFiles: new Set() };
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

test('an allowed folder cannot be replaced by a link to somewhere else', async () => {
  mkdirSync(join(folder, 'private'));
  writeFileSync(join(folder, 'private/key.txt'), 'key\n');
  const attempts = [
    // The folder itself, whether or not it exists.
    [{ fsRead: ['./out'], fsWrite: ['./out'] }, 'ln -s "$PWD/private" out', 'out/key.txt'],
    [{ fsRead: ['./src', './w'], fsWrite: ['./src', './w'] }, 'mv src w; ln -s "$PWD/private" src', 'src/key.txt'],
    // By renaming a link, or the folder around it.
    [
      { fsRead: ['./src', './gone'], fsWrite: ['./src', './gone'] },
      'mkdir src; ln -s "$PWD/private" src/l; mv src/l gone',
      'gone/key.txt',
    ],
    [
      { fsRead: ['./w/a/b'], fsWrite: ['./w'] },
      'mkdir -p w/a/b w/t; ln -s "$PWD/private" w/t/b; mv w/a w/old; mv w/t w/a',
      'w/a/b/key.txt',
    ],
  ];
  for (const [capabilities, command, target] of attempts) {
    await run(command, capabilities);
    const result = await run(`cat ${target}`, capabilities);
    assert.doesNotMatch(result.text, /^key/, command);
  }
});

test('permissions keep pointing to the place that they were given for', async () => {
  mkdirSync(join(folder, 'private'));
  writeFileSync(join(folder, 'private/key.txt'), 'key\n');
  const capabilities = { ...nothing, fsRead: ['./src'] };
  const access = await resolveAccess(folder, capabilities);
  rmSync(join(folder, 'src'), { recursive: true });
  symlinkSync('private', join(folder, 'src'));
  const context = { ...inTurn(), folder, signal, capabilities, access, seenFiles: new Set() };
  assert.equal((await runAction({ type: 'read', target: 'src/key.txt' }, context)).ok, false);
});

test('an agent cannot replace a folder that another agent has permission for', async () => {
  const capabilities = { ...nothing, fsRead: ['.'], fsWrite: ['.'], allowExec: true };
  const other = { ...nothing, fsRead: ['./src'] };
  const access = await resolveAccess(folder, capabilities, [other]);
  const context = { ...inTurn(), folder, signal, capabilities, access, seenFiles: new Set() };
  const command = 'mv src old; ln -s /etc src; test -L src && echo replaced';
  const { text } = await runAction({ type: 'run', target: command }, context);
  assert.doesNotMatch(text, /^replaced/m);
});

test('protected files cannot be changed or moved away', async () => {
  const capabilities = { ...nothing, fsRead: ['.'], fsWrite: ['.'], allowExec: true };
  const access = await resolveAccess(folder, capabilities, [], [join(folder, 'src/a.txt')]);
  const context = { ...inTurn(), folder, signal, capabilities, access, seenFiles: new Set() };
  for (const command of ['echo x > src/a.txt', 'mv src/a.txt b.txt', 'mv src moved']) {
    assert.equal((await runAction({ type: 'run', target: command }, context)).ok, false, command);
  }
  assert.equal(readFileSync(join(folder, 'src/a.txt'), 'utf8'), 'hello\n');
  assert.equal((await runAction({ type: 'run', target: 'echo x > src/b.txt' }, context)).ok, true);
});

test("Orcasm's own programs cannot be changed", async () => {
  const web = new URL('../web/', import.meta.url).pathname;
  const target = join(web, 'orcasm-test.txt');
  try {
    assert.equal((await write(target, [web])).ok, false);
    assert.equal(existsSync(target), false);
  } finally {
    rmSync(target, { force: true });
  }
});

test('nothing keeps running in the background after an action', async () => {
  const command = '(sleep 1; echo late > src/late.txt) > /dev/null 2>&1 &';
  assert.equal((await run(command, { fsWrite: ['./src'] })).ok, true);
  await sleep(1500);
  assert.equal(existsSync(join(folder, 'src/late.txt')), false);
});

test('network permission does not include the sockets of local programs', async () => {
  const path = join(folder, 's.sock');
  const server = createServer((_request, response) => response.end('control')).listen(path);
  await once(server, 'listening');
  const command = `curl -s --max-time 5 --unix-socket s.sock http://localhost/`;
  const result = await run(command, { allowNetwork: true, fsRead: ['.'], fsWrite: ['.'] });
  server.close();
  assert.doesNotMatch(result.text, /control/);
});

test('files that are not text stay as they are', async () => {
  const file = join(folder, 'src/latin.txt');
  const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a, 0x61, 0x0a]); // "caf\xe9" in Latin-1
  writeFileSync(file, bytes);
  const access = { fsRead: ['./src'], fsWrite: ['./src'] };
  const edit = { type: 'edit', target: 'src/latin.txt', oldText: 'a\n', newText: 'b\n' };
  for (const action of [edit, { type: 'read', target: 'src/latin.txt' }]) {
    const result = await act(action, access);
    assert.equal(result.ok, false);
    assert.match(result.text, /not a text file/);
  }
  assert.deepEqual(readFileSync(file), bytes);
});

test('two changes of one file at the same time are both kept', async () => {
  writeFileSync(join(folder, 'src/a.txt'), 'one\ntwo\n');
  await Promise.all(
    [['one\n', 'ONE\n'], ['two\n', 'TWO\n']].map(([oldText, newText]) =>
      act({ type: 'edit', target: 'src/a.txt', oldText, newText }, { fsWrite: ['./src'] }),
    ),
  );
  assert.equal(readFileSync(join(folder, 'src/a.txt'), 'utf8'), 'ONE\nTWO\n');
});

test('a changed file has one name, however it was written', async () => {
  for (const target of ['./src/../src/a.txt', join(folder, 'src/a.txt')]) {
    assert.equal((await write(target, ['./src'])).change.path, 'src/a.txt');
  }
});
