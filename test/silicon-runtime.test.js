import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget, SiliconRuntime } from 'orcasm';
import { formatChange } from '../dist/runtime/approve-in-terminal.js';

const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const agent = (name, engine = 'metal-gpu') =>
  new AgentNode(name, { engine, model: `for ${engine}`, resources });
const pair = defineGraph('pair', (g) => {
  g.connect(agent('a')).to(agent('b', 'ane-coreml')).via('IPC_CONTROL');
});
const writers = defineGraph('writers', (g) => {
  g.add(new AgentNode('w', { engine: 'metal-gpu', model: 'm', resources, capabilities: { fsWrite: ['.'] } }));
});
const gated = defineGraph('gated', (g) => {
  g.connect(agent('a')).to(new HumanGateNode('gate', { message: 'OK?' })).via('HUMAN_CHECKPOINT');
});

let runtime;
const create = (options) => (runtime = new SiliconRuntime({ fake: true, ...options }));
afterEach(() => runtime?.close());

test('runs a team that uses two engines', async () => {
  const loading = [];
  create({ onLoading: ({ model }) => loading.push(model) });
  const events = [];
  const result = await runtime.run(pair, { prompt: 'hi', onEvent: (event) => events.push(event) });
  assert.deepEqual(result, {
    reason: 'complete',
    turns: [
      { node: 'a', text: 'You said: hi' },
      { node: 'b', text: 'You said: You said: hi' },
    ],
  });
  assert.ok(events.some(({ type }) => type === 'message'));
  assert.deepEqual(loading, ['for metal-gpu', 'for ane-coreml']);
  await runtime.run(pair, { prompt: 'again' });
  assert.equal(loading.length, 2, 'the models stayed loaded');
});

test('only true counts as a yes', async () => {
  create();
  for (const [answer, reason] of [[true, 'complete'], [false, 'rejected'], ['no', 'rejected'], [undefined, 'rejected']]) {
    const result = await runtime.run(gated, { prompt: 'hi', onApproval: () => answer });
    assert.equal(result.reason, reason, String(answer));
  }
});

test('mistakes are reported before anything runs', async () => {
  create();
  await assert.rejects(runtime.run(gated, { prompt: 'hi' }), /onApproval/);
  await assert.rejects(runtime.run(pair, {}), /prompt/);
  await assert.rejects(runtime.run(pair, { prompt: 'hi', folder: '/no/such/folder' }), /no such file/);
});

test('two teams cannot work in the same folder at once', async (t) => {
  create();
  const other = mkdtempSync(join(tmpdir(), 'orcasm-'));
  t.after(() => rmSync(other, { recursive: true }));
  const first = runtime.run(writers, { prompt: 'one' });
  const second = runtime.run(writers, { prompt: 'two', folder: other });
  const reader = runtime.run(pair, { prompt: 'changes nothing' });
  await assert.rejects(runtime.run(writers, { prompt: 'three', folder: '.' }), /Another team/);
  for (const run of [first, second, reader]) assert.equal((await run).reason, 'complete');
  assert.equal((await runtime.run(writers, { prompt: 'three' })).reason, 'complete');
});

test('a run can be stopped, by its signal or by closing', async () => {
  create();
  const controller = new AbortController();
  const stopped = runtime.run(gated, {
    prompt: 'hi',
    signal: controller.signal,
    onApproval: () => {
      controller.abort();
      return new Promise(() => {}); // never answers
    },
  });
  assert.equal((await stopped).reason, 'cancelled');
  const closed = runtime.run(gated, {
    prompt: 'hi',
    onApproval: () => {
      void runtime.close();
      return new Promise(() => {});
    },
  });
  assert.equal((await closed).reason, 'cancelled');
  await assert.rejects(runtime.run(pair, { prompt: 'hi' }), /closed/);
});

test('a program ends by itself after close(), and nobody at the keyboard means no', async () => {
  const program = `
    import { approveInTerminal, SiliconRuntime, AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';
    const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
    const team = defineGraph('t', (g) => g
      .connect(new AgentNode('a', { engine: 'metal-gpu', model: 'm', resources }))
      .to(new HumanGateNode('gate', { message: 'OK?' })).via('HUMAN_CHECKPOINT'));
    const runtime = new SiliconRuntime({ fake: true });
    const { reason } = await runtime.run(team, { prompt: 'hi', onApproval: approveInTerminal });
    await runtime.close();
    console.log('reason=' + reason);`;
  for (const [input, reason] of [['y\n', 'complete'], ['n\n', 'rejected'], ['', 'rejected']]) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', program], { timeout: 10_000 });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.stdin.end(input);
    const [code] = await once(child, 'close');
    assert.equal(code, 0, output);
    assert.match(output, /OK\?/);
    assert.ok(output.includes(`reason=${reason}`), output);
  }
});

test('a change is shown line by line, without hidden characters', async () => {
  const text = await formatChange({ path: 'a.js', before: 'one\ntwo\n', after: 'one\n2\x1b[2J\n' });
  assert.match(text, /^-two$/m);
  assert.match(text, /^\+2<U\+001B>\[2J$/m);
});
