import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';
import { startDevServer } from '../dist/dev/dev-server.js';
import { describeGraph } from '../dist/runtime/events.js';
import { Session } from '../dist/dev/session.js';
import { createRecorder, readTrace } from '../dist/dev/trace.js';
import { FakeEngine } from '../dist/engines/fake-engine.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const writer = new AgentNode('writer', { engine: 'metal-gpu', model: 'm', resources });
const gate = new HumanGateNode('gate', { message: 'OK?', command: 'echo secret-output' });
const graph = defineGraph('team', (g) => g.connect(writer).to(gate).via('HUMAN_CHECKPOINT'));
const description = describeGraph(graph);

async function setup(t, onEvent) {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  const scheduler = new Scheduler(new FakeEngine(1));
  const session = new Session({ graph, scheduler, folder, onEvent });
  const errors = [];
  const onError = (error) => errors.push(error);
  const server = await startDevServer({ graph: description, folder, source: session, port: 0, onError });
  t.after(async () => {
    await session.stop();
    await server.close();
    rmSync(folder, { recursive: true });
    assert.deepEqual(errors, []);
  });
  return { session, folder, ...connect(server.url) };
}

function connect(link) {
  const { origin, hash } = new URL(link);
  const headers = { authorization: `Bearer ${hash.slice(1)}`, 'content-type': 'application/json' };
  const post = (path, body = {}, extra = {}) =>
    fetch(origin + path, { method: 'POST', body: JSON.stringify(body), headers: { ...headers, ...extra } });
  /** Reads messages until one has this type. */
  const until = async (type) => {
    const messages = [];
    const { body } = await fetch(`${origin}/api/events`, { headers });
    let rest = '';
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      messages.push(...lines.map((line) => JSON.parse(line)));
      if (messages.some((message) => message.type === type)) return messages;
    }
  };
  return { origin, post, until };
}

test('a run can be started, watched and approved', async (t) => {
  const { post, until } = await setup(t);
  assert.equal((await post('/api/run', { prompt: ' ' })).status, 400);
  assert.equal((await post('/api/run', { prompt: 'hello' })).status, 200);
  assert.equal((await post('/api/run', { prompt: 'again' })).status, 409);

  const [first, start, ...rest] = await until('gate');
  assert.deepEqual([first.type, first.canRun, first.graph.name], ['graph', true, 'team']);
  assert.deepEqual([start.type, start.prompt], ['start', 'hello']);
  const { id, request } = rest.at(-1);
  assert.equal(request.text, 'You said: hello');

  assert.equal((await post('/api/decide', { id: id + 1, approved: true })).status, 409);
  assert.equal((await post('/api/decide', { id, approved: 'false' })).status, 400);
  assert.equal((await post('/api/decide', { id, approved: true })).status, 200);
  const all = await until('end');
  assert.match(all.find((event) => event.type === 'action').result, /secret-output/);
  assert.equal(all.at(-1).reason, 'complete');
  assert.equal((await post('/api/decide', { id, approved: true })).status, 409, 'only once');

  await post('/api/run', { prompt: 'second' });
  const again = await until('gate');
  assert.equal(again.filter((event) => event.type === 'start').length, 1, 'a new list');
});

test('stopping ends a run that waits for a person', async (t) => {
  const { post, until } = await setup(t);
  await post('/api/run', { prompt: 'hello' });
  const { id } = (await until('gate')).at(-1);
  await post('/api/stop');
  assert.equal((await until('end')).at(-1).reason, 'cancelled');
  assert.equal((await post('/api/decide', { id, approved: true })).status, 409);
});

test('only the holder of the link gets in', async (t) => {
  const { origin, post, session } = await setup(t);
  for (const authorization of ['', 'Bearer wrong', `Bearer ${'x'.repeat(32)}`]) {
    assert.equal((await post('/api/run', { prompt: 'x' }, { authorization })).status, 401);
    assert.equal((await fetch(`${origin}/api/events`, { headers: { authorization } })).status, 401);
  }
  assert.equal(session.events.length, 0);

  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  // Every script that the page loads is really served.
  const loaded = new Set(['app.js']);
  for (const name of loaded) {
    const script = await fetch(`${origin}/${name}`);
    assert.equal(script.status, 200, name);
    for (const [, next] of (await script.text()).matchAll(/from '\.\/([\w-]+\.js)'/g)) loaded.add(next);
  }
  assert.ok(loaded.size > 5);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/constructor']) {
    const { port } = new URL(origin);
    const status = await new Promise((resolve) =>
      httpRequest({ port, path }, (response) => resolve(response.resume().statusCode)).end(),
    );
    assert.equal(status, 401, path);
  }
  const { port } = new URL(origin);
  const foreign = await new Promise((resolve) =>
    httpRequest({ port, headers: { host: 'evil.example' } }, (r) => resolve(r.resume().statusCode)).end(),
  );
  assert.equal(foreign, 403);
});

for (const includeText of [false, true]) {
  test(`recording ${includeText ? 'with' : 'without'} texts, and replaying`, async (t) => {
    const traces = mkdtempSync(join(tmpdir(), 'orcasm-'));
    t.after(() => rmSync(traces, { recursive: true }));
    const onError = (error) => assert.fail(error);
    const record = createRecorder({ graph: description, folder: traces, includeText, onError });
    const { post, until, session } = await setup(t, record);
    await post('/api/run', { prompt: 'private words' });
    await post('/api/decide', { id: (await until('gate')).at(-1).id, approved: true });
    await until('end');

    const [name, ...others] = readdirSync(traces);
    const file = join(traces, name);
    assert.deepEqual(others, []);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(/private|words|secret/.test(readFileSync(file, 'utf8')), includeText);

    writeFileSync(file, '{"type":"sta', { flag: 'a' }); // as if stopped abruptly
    const trace = readTrace(file);
    assert.equal(trace.events.length, session.events.length);
    const original = JSON.parse(JSON.stringify({ graph: description, events: session.events }));
    if (includeText) assert.deepEqual(trace, original);

    const source = { recorded: trace.events };
    const replay = await startDevServer({ graph: trace.graph, folder: null, source, port: 0, onError });
    t.after(() => replay.close());
    const client = connect(replay.url);
    const messages = await client.until('end');
    assert.equal(messages[0].canRun, false);
    assert.equal(messages.length, trace.events.length + 1);
    assert.equal((await client.post('/api/run', { prompt: 'x' })).status, 404);
  });
}

test('files that are not recordings are refused', () => {
  const file = fileURLToPath(import.meta.url);
  assert.throws(() => readTrace(file), /not a recorded run/);
});

test('the dev command explains what is wrong with a file', async () => {
  const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
  const run = (...args) =>
    new Promise((resolve) => {
      execFile(process.execPath, [cli, 'dev', ...args], (error, _output, problems) =>
        resolve([error?.code, problems]),
      );
    });
  const results = await Promise.all([
    run(),
    run(fileURLToPath(new URL('../dist/index.js', import.meta.url))),
    run('missing.js'),
    run('team.js', '--include-text'),
  ]);
  const expected = [/Name one file/, /exports 0/, /Cannot find module/, /needs --record/];
  results.forEach(([code, problems], i) => {
    assert.equal(code, 1);
    assert.match(problems, expected[i]);
  });
});

test('a recording of another version is refused with a clear message', () => {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-old-trace-'));
  const path = join(folder, 'old.ndjson');
  writeFileSync(path, '{"orcasmTrace":1,"graph":{}}\n');
  try {
    assert.throws(() => readTrace(path), /recorded by a different version/);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('everything that the page loads is served', async (t) => {
  const source = { recorded: [] };
  const server = await startDevServer({ graph: describeGraph(graph), folder: null, source, port: 0, onError() {} });
  t.after(() => server.close());
  const web = fileURLToPath(new URL('../web/', import.meta.url));
  // The page, and whatever a loaded file mentions in turn.
  const files = new Set(['style.css', 'app.js', 'nunito.woff2']);
  for (const file of files) {
    if (file.endsWith('.js')) {
      const code = readFileSync(join(web, file), 'utf8');
      for (const [, name] of code.matchAll(/from '\.\/([\w-]+\.js)'/g)) files.add(name);
    }
    const response = await fetch(new URL(file, server.url));
    assert.equal(response.status, 200, file);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(join(web, file)), file);
  }
});

test('a port that is in use is explained', async (t) => {
  const { url } = await startDevServer({
    graph: describeGraph(graph), folder: null, source: { recorded: [] }, port: 0, onError() {},
  }).then((server) => (t.after(() => server.close()), server));
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-port-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const trace = join(folder, 'run.ndjson');
  const record = createRecorder({ graph: describeGraph(graph), folder, includeText: false, onError() {} });
  record({ type: 'start', prompt: 'x', at: 0 });
  writeFileSync(trace, readFileSync(join(folder, readdirSync(folder)[0])));
  const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
  const { port } = new URL(url);
  await new Promise((resolve) => {
    execFile(process.execPath, [cli, 'replay', trace, '-p', port], (error, _stdout, stderr) => {
      assert.equal(error.code, 1);
      assert.equal(stderr, `Port ${port} is in use. Choose another one with --port\n`);
      resolve();
    });
  });
});
