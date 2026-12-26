import assert from 'node:assert/strict';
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
    onGate: async (_gate, text) => text,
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
  const onGate = async (node, text) => `${node.name} approved ${text}`;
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
