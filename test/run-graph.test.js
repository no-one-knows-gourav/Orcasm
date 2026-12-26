import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';
import { runGraph } from '../dist/runtime/run-graph.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const agent = (name, config = {}) =>
  new AgentNode(name, { engine: 'metal-gpu', model: 'm', resources, instructions: name, ...config });

// Answers "<agent>(<last message>)" and remembers every request.
class NamingEngine {
  requests = [];
  async *generate(request, signal) {
    this.requests.push(structuredClone(request));
    const name = request.messages[0].content;
    if (name === 'broken') throw new Error('out of memory');
    if (signal.aborted) {
      yield { type: 'done', reason: 'cancelled', promptTokens: 0, completionTokens: 0 };
      return;
    }
    yield { type: 'token', text: `${name}(` };
    yield { type: 'token', text: `${request.messages.at(-1).content})` };
    yield { type: 'done', reason: 'stop', promptTokens: 1, completionTokens: 2 };
  }
}

function run(graph, options = {}) {
  const engine = new NamingEngine();
  const events = [];
  const result = runGraph(graph, {
    scheduler: new Scheduler(engine),
    prompt: 'task',
    onGate: async ({ text }) => text,
    onEvent: (event) => events.push(event),
    ...options,
  });
  return { result, engine, events };
}

const [a, b, c] = [agent('a'), agent('b'), agent('c')];
const chain = defineGraph('chain', (g) => {
  g.connect(a).to(b).via('IPC_CONTROL');
  g.connect(b).to(c).via('DIAGNOSTIC_REPORT');
});
const loop = defineGraph('loop', (g) => {
  g.connect(a).to(b).via('IPC_CONTROL');
  g.connect(b).to(a).via('DIAGNOSTIC_REPORT');
});
const gate = new HumanGateNode('gate', { message: 'OK?' });
const gated = defineGraph('gated', (g) => {
  g.connect(a).to(gate).via('HUMAN_CHECKPOINT');
  g.connect(gate).to(b).via('IPC_CONTROL');
});

test('each output becomes the input of the next agent', async () => {
  const { result, engine, events } = run(chain);
  assert.deepEqual(await result, {
    reason: 'complete',
    turns: [
      { node: 'a', text: 'a(task)' },
      { node: 'b', text: 'b(a(task))' },
      { node: 'c', text: 'c(b(a(task)))' },
    ],
  });
  assert.deepEqual(engine.requests[0].messages, [
    { role: 'system', content: 'a' },
    { role: 'user', content: 'task' },
  ]);
  assert.equal(engine.requests[0].maxContextTokens, 4096);
  assert.deepEqual(
    events.filter((e) => e.type === 'message').map((e) => `${e.from}>${e.to} ${e.channel}`),
    ['a>b IPC_CONTROL', 'b>c DIAGNOSTIC_REPORT'],
  );
});

test('a loop stops at the turn limit, and agents remember earlier turns', async () => {
  const { result, engine } = run(loop, { maxTurns: 3 });
  const { reason, turns } = await result;
  assert.equal(reason, 'turn-limit');
  assert.deepEqual(turns.map((t) => t.node), ['a', 'b', 'a']);
  assert.deepEqual(engine.requests[2].messages.map((m) => m.content), [
    'a',
    'task',
    'a(task)',
    'b(a(task))',
  ]);
});

test('branches both run, and the node where they meet takes a turn for each', async () => {
  const d = agent('d');
  const diamond = defineGraph('diamond', (g) => {
    g.connect(a).to(b).via('IPC_CONTROL');
    g.connect(a).to(c).via('IPC_CONTROL');
    g.connect(b).to(d).via('DIAGNOSTIC_REPORT');
    g.connect(c).to(d).via('DIAGNOSTIC_REPORT');
  });
  const { turns } = await run(diamond).result;
  assert.deepEqual(turns.map((t) => t.node).sort(), ['a', 'b', 'c', 'd', 'd']);
});

test('a gate passes on what the person approved', async () => {
  const onGate = async ({ gate, text }) => `${gate} approved ${text}`;
  const { turns } = await run(gated, { onGate }).result;
  assert.equal(turns.at(-1).text, 'b(gate approved a(task))');
});

test('a rejection stops that path', async () => {
  const { reason, turns } = await run(gated, { onGate: async () => null }).result;
  assert.equal(reason, 'rejected');
  assert.deepEqual(turns.map((t) => t.node), ['a']);
});

test('cancelling does not wait for the person to answer', async () => {
  const controller = new AbortController();
  const onGate = () => {
    controller.abort();
    return new Promise(() => {}); // never answers
  };
  const { reason } = await run(gated, { onGate, signal: controller.signal }).result;
  assert.equal(reason, 'cancelled');
});

test('a failure names the node', async () => {
  const graph = defineGraph('g', (g) => {
    g.connect(a).to(agent('broken')).via('IPC_CONTROL');
  });
  await assert.rejects(run(graph).result, /broken: out of memory/);
});

test('an error in onEvent is reported', async () => {
  const onEvent = () => {
    throw new Error('bad callback');
  };
  await assert.rejects(run(chain, { onEvent }).result, /onEvent: bad callback/);
});

test('graphs that cannot run yet are refused', async () => {
  const other = agent('other', { model: 'another' });
  const ane = agent('ane', { engine: 'ane-coreml' });
  await assert.rejects(
    run(defineGraph('g', (g) => g.connect(a).to(other).via('IPC_CONTROL'))).result,
    /same model/,
  );
  await assert.rejects(run(defineGraph('g', (g) => g.add(ane))).result, /not supported yet/);
});

/** Gives prepared answers, one after the other. */
class ScriptedEngine extends NamingEngine {
  constructor(answers) {
    super();
    this.answers = answers;
  }
  async *generate(request) {
    this.requests.push(structuredClone(request));
    yield { type: 'token', text: this.answers.shift() ?? 'nothing left to say' };
    yield { type: 'done', reason: 'stop', promptTokens: 1, completionTokens: 1 };
  }
}

function project(t) {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  t.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(join(folder, 'a.txt'), 'old\n');
  return folder;
}
const editor = agent('editor', { capabilities: { fsRead: ['.'], fsWrite: ['.'] } });

test('an agent works on files, sees the results, and a person reviews', async (t) => {
  const folder = project(t);
  const check = new HumanGateNode('check', { message: 'OK?', command: 'cat a.txt; exit 3' });
  const graph = defineGraph('g', (g) => {
    g.connect(editor).to(check).via('HUMAN_CHECKPOINT');
    g.connect(check).to(b).via('EXEC_STDOUT_PIPE');
  });
  const engine = new ScriptedEngine([
    '<read path="a.txt"/>',
    '<write path="a.txt">\nfirst\n</write>',
    '<write path="a.txt">\nsecond\n</write><read path="/etc/passwd"/>',
    'Finished.',
    'It failed.',
  ]);
  let reviewed;
  const { result, events } = run(graph, {
    folder,
    scheduler: new Scheduler(engine),
    onGate: async ({ text, changes }) => {
      reviewed = { text, changes };
      return text;
    },
  });
  const { turns } = await result;

  assert.match(engine.requests[0].messages[0].content, /^editor\n\nYou work on real files/);
  assert.equal(engine.requests[1].messages.at(-1).content, 'Result of read "a.txt":\nold\n');
  assert.match(engine.requests[3].messages.at(-1).content, /ERROR of read "\/etc\/passwd"/);
  assert.deepEqual(reviewed, {
    text: 'Finished.',
    changes: [{ path: 'a.txt', before: 'old\n', after: 'second\n' }],
  });
  assert.match(turns[1].text, /exit code 3\.\n\nOutput:\nsecond/);
  assert.deepEqual(
    events.filter((e) => e.type === 'action').map((e) => `${e.node} ${e.action} ${e.ok}`),
    ['editor read true', 'editor write true', 'editor write true', 'editor read false', 'check run false'],
  );
});

test('a rejected gate does not run its command', async (t) => {
  const folder = project(t);
  const check = new HumanGateNode('check', { message: 'OK?', command: 'echo ran > a.txt' });
  const graph = defineGraph('g', (g) => g.connect(a).to(check).via('HUMAN_CHECKPOINT'));
  await run(graph, { folder, onGate: async () => null }).result;
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), 'old\n');
});

test('tags of an agent without permissions are only text', async () => {
  const answer = '<read path="a.txt"/>';
  const engine = new ScriptedEngine([answer]);
  const graph = defineGraph('g', (g) => g.add(a));
  const { turns } = await run(graph, { scheduler: new Scheduler(engine) }).result;
  assert.deepEqual(turns, [{ node: 'a', text: answer }]);
});

test('an agent that never finishes is stopped', async (t) => {
  const engine = new ScriptedEngine(Array(50).fill('<list path="."/>'));
  const graph = defineGraph('g', (g) => g.add(editor));
  const options = { folder: project(t), scheduler: new Scheduler(engine), maxStepsPerTurn: 3 };
  await run(graph, options).result;
  assert.equal(engine.requests.length, 4);
});

test('writing blindly becomes reading first', async (t) => {
  const folder = project(t);
  const blind = '<write path="a.txt">\nblind\n</write>';
  const engine = new ScriptedEngine([blind, '<write path="a.txt">\nold and new\n</write>', 'Done']);
  await run(defineGraph('g', (g) => g.add(editor)), { folder, scheduler: new Scheduler(engine) })
    .result;
  assert.deepEqual(engine.requests[1].messages.slice(-2), [
    { role: 'assistant', content: '<read path="a.txt"/>' },
    { role: 'user', content: 'Result of read "a.txt":\nold\n' },
  ]);
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), 'old and new\n');
});

test('files mentioned in the task are read first, if that is allowed', async (t) => {
  const folder = project(t);
  mkdirSync(join(folder, 'src'));
  writeFileSync(join(folder, 'src/b.js'), 'code\n');
  const reader = agent('reader', { capabilities: { fsRead: ['./src'] } });
  const engine = new ScriptedEngine(['Done']);
  await run(defineGraph('g', (g) => g.add(reader)), {
    folder,
    prompt: 'Fix src/b.js, then ./src/b.js. See a.txt, /etc/passwd and missing.js.',
    scheduler: new Scheduler(engine),
  }).result;
  assert.deepEqual(engine.requests[0].messages.slice(2), [
    { role: 'assistant', content: '<read path="src/b.js"/>' },
    { role: 'user', content: 'Result of read "src/b.js":\ncode\n' },
  ]);
});

test('a yes does not cover changes made while the person was deciding', async (t) => {
  const folder = project(t);
  const graph = defineGraph('g', (g) => {
    g.connect(a).to(gate).via('HUMAN_CHECKPOINT');
    g.connect(a).to(editor).via('IPC_CONTROL');
  });
  const engine = new ScriptedEngine(['Look at this', '<write path="late.txt">\nx\n</write>', 'Done']);
  const saved = Promise.withResolvers();
  const requests = [];
  const { result } = run(graph, {
    folder,
    scheduler: new Scheduler(engine),
    onEvent: (event) => event.type === 'action' && saved.resolve(),
    onGate: async (request) => {
      requests.push(request);
      await saved.promise;
      return request.text;
    },
  });
  assert.equal((await result).reason, 'complete');
  assert.deepEqual(requests.map(({ changes }) => changes.map(({ path }) => path)), [[], ['late.txt']]);
  assert.match(requests[1].warnings[0], /while you were deciding/);
});

test('a request lists commands that agents ran, until they are approved', async (t) => {
  const runner = agent('runner', { capabilities: { fsRead: ['.'], allowExec: true } });
  const second = new HumanGateNode('second', { message: 'And now?' });
  const graph = defineGraph('g', (g) => {
    g.connect(runner).to(gate).via('HUMAN_CHECKPOINT');
    g.connect(gate).to(second).via('HUMAN_CHECKPOINT');
  });
  const engine = new ScriptedEngine(['<run>echo hi</run>', 'Done']);
  const requests = [];
  const onGate = async (request) => {
    requests.push(request);
    return request.text;
  };
  await run(graph, { folder: project(t), scheduler: new Scheduler(engine), onGate }).result;
  assert.deepEqual(requests.map((r) => r.commandsRun), [[{ node: 'runner', command: 'echo hi' }], []]);
  assert.deepEqual(requests.map((r) => r.from), ['runner', 'gate']);
});
