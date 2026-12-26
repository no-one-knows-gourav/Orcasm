import assert from 'node:assert/strict';
import { test } from 'node:test';
// Imported by name, exactly as a user would.
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const agent = (name, config = {}) =>
  new AgentNode(name, { engine: 'metal-gpu', model: 'some/model', resources, ...config });
const gate = (name, config = {}) => new HumanGateNode(name, { message: 'OK?', ...config });

test('a graph keeps its nodes and edges in order, and may contain a loop', () => {
  const [a, b] = [agent('a'), agent('b')];
  const graph = defineGraph('loop', (g) => {
    g.connect(a).to(b).via('IPC_CONTROL');
    g.connect(b).to(a).via('DIAGNOSTIC_REPORT');
  });
  assert.deepEqual(graph.nodes, [a, b]);
  assert.deepEqual(graph.edges, [
    { from: a, to: b, channel: 'IPC_CONTROL' },
    { from: b, to: a, channel: 'DIAGNOSTIC_REPORT' },
  ]);
});

test('a single agent is a valid graph', () => {
  assert.equal(defineGraph('one', (g) => g.add(agent('a'))).nodes.length, 1);
});

test('everything is denied unless it was allowed', () => {
  assert.deepEqual(agent('a').capabilities, {
    fsRead: [],
    fsWrite: [],
    allowExec: false,
    allowNetwork: false,
  });
});

test('permissions cannot be changed after they were declared', () => {
  const paths = ['./src'];
  const node = agent('a', { capabilities: { fsRead: paths } });
  paths.push('/');
  assert.deepEqual(node.capabilities.fsRead, ['./src']);
  assert.throws(() => node.capabilities.fsRead.push('/'), TypeError);
  assert.throws(() => (node.capabilities.allowExec = true), TypeError);
  assert.throws(() => (node.capabilities = {}), TypeError);
});

test('mistakes in a node are reported with its name', () => {
  const cases = [
    [() => agent('My Agent'), /Invalid node name/],
    [() => agent('a', { engine: 'gpu' }), /"a": engine must be one of/],
    [() => agent('a', { priority: 'urgent' }), /priority must be one of/],
    [() => agent('a', { model: ' ' }), /"a": model/],
    [() => agent('a', { resources: { softCapMB: 1 } }), /must be a MemoryBudget/],
    [() => agent('a', { capabilities: { allowExec: 'false' } }), /allowExec must be true or false/],
    [() => agent('a', { capabilities: { fsRead: './src' } }), /fsRead must be a list/],
    [() => agent('a', { capabilities: { fsWrite: [''] } }), /each fsWrite path/],
    [() => gate('g', { message: '' }), /"g": message/],
    [() => gate('g', { command: '' }), /"g": command/],
    [() => new MemoryBudget({ maxContextTokens: 0, softCapMB: 1 }), /maxContextTokens/],
  ];
  for (const [create, message] of cases) assert.throws(create, message);
});

test('mistakes in a graph are reported', () => {
  const [a, b, g1] = [agent('a'), agent('b'), gate('g1')];
  const cases = [
    [() => {}, /no nodes/],
    [(g) => g.connect(a).to(agent('a')).via('IPC_CONTROL'), /two nodes are named "a"/],
    [(g) => g.connect(a).to(a).via('IPC_CONTROL'), /itself/],
    [(g) => g.connect(a).to(b).via('EMAIL'), /unknown channel "EMAIL"/],
    [(g) => void g.connect(a).to(b), /connect\(a\) must be followed/],
    [(g) => g.connect(a).to(b).via('HUMAN_CHECKPOINT'), /belong together/],
    [(g) => g.connect(a).to(g1).via('IPC_CONTROL'), /belong together/],
    [(g) => g.connect(a).to(b).via('EXEC_STDOUT_PIPE'), /has a command/],
    [(g) => g.connect(g1).to(b).via('EXEC_STDOUT_PIPE'), /has a command/],
    [async (g) => g.add(a), /must not be async/],
    [
      (g) => {
        g.connect(a).to(b).via('IPC_CONTROL');
        g.connect(a).to(b).via('IPC_CONTROL');
      },
      /already connected/,
    ],
    [
      // A finished edge must not hide an unfinished one from the same node.
      (g) => {
        g.connect(a);
        g.connect(a).to(b).via('IPC_CONTROL');
      },
      /connect\(a\) must be followed/,
    ],
  ];
  for (const [build, message] of cases) {
    assert.throws(() => defineGraph('test', build), message);
  }
});

test('instructions must be text', () => {
  assert.throws(() => agent('a', { instructions: ['be nice'] }), /instructions must be text/);
});
