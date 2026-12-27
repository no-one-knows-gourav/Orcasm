// The parts of the page that work without a browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines } from '../web/diff.js';
import { niceMaximum } from '../web/charts.js';
import { litCores } from '../web/chip.js';
import { arrange, layout } from '../web/layout.js';
import { parseInline, parseMarkdown } from '../web/markdown.js';
import { permissionsOf } from '../web/permissions.js';
import { entriesFor } from '../web/thread.js';
import {
  inferenceTime,
  occupancy,
  stateAfter,
  timeOfAnswer,
  tokenRate,
  totalMemory,
} from '../web/state.js';

const graph = (names, edges) => ({
  name: 'g',
  nodes: names.map((name) => ({ name })),
  edges: edges.map(([from, to]) => ({ from, to, channel: 'IPC_CONTROL' })),
});

test('nodes are placed after everything that leads to them', () => {
  const { places, back, columns, rows } = layout(
    graph(['a', 'b', 'c', 'd', 'alone'], [['a', 'd'], ['a', 'b'], ['a', 'c'], ['c', 'd'], ['d', 'a']]),
  );
  const column = (name) => places.get(name).column;
  assert.deepEqual(['a', 'b', 'c', 'd', 'alone'].map(column), [0, 1, 1, 2, 0]);
  assert.deepEqual([...back].map(({ from, to }) => from + to), ['da']);
  assert.deepEqual([columns, rows], [3, 2]);
  assert.equal(places.get('d').row, 0.5, 'centred');
});

test('differences between texts', () => {
  const show = (before, after) =>
    diffLines(before, after).map(({ type, text }) => `${type[0]} ${text}`);
  assert.deepEqual(show('a\nb\nc\n', 'a\nB\nc\n'), ['s a', 'r b', 'a B', 's c']);
  assert.deepEqual(show(null, 'new\n'), ['a new']);
  assert.deepEqual(show('x\n', ''), ['r x']);
  assert.deepEqual(show('a\nb\nc\nd\n', 'b\nx\nd\ne\n'), ['r a', 's b', 'r c', 'a x', 's d', 'a e']);
  assert.deepEqual(show('a', 'a\n'), ['s a', 'r (no line break at the end)']);
  const long = Array.from({ length: 20 }, (_, i) => i);
  const changed = long.with(10, 'X');
  const lines = show(`${long.join('\n')}\n`, `${changed.join('\n')}\n`);
  assert.equal(lines[0], 's 7 unchanged lines');
  assert.equal(lines.length, 10);
  assert.equal(show('same\n', 'same\n')[0], 's 1 unchanged lines');
});

test('any moment of a run can be shown', () => {
  const events = [
    { type: 'start', prompt: 'task', at: 0 },
    { type: 'state', node: 'a', state: 'QUEUED', at: 1 },
    { type: 'state', node: 'a', state: 'RUNNING', at: 2 },
    { type: 'token', node: 'a', text: 'he', contextMB: 5, at: 10 },
    { type: 'token', node: 'a', text: 'y', contextMB: 6, at: 20 },
    { type: 'state', node: 'a', state: 'DONE', at: 21 },
    { type: 'message', from: 'a', to: 'b', channel: 'IPC_CONTROL', text: 'hey', at: 22 },
    { type: 'gate', id: 1, node: 'b', request: {}, at: 23 },
    { type: 'end', reason: 'cancelled', error: null, at: 50 },
  ];
  const team = graph(['a', 'b'], [['a', 'b']]);
  const early = stateAfter(team, events, 4);
  assert.equal(early.nodes.get('a').state, 'RUNNING');
  assert.equal(early.nodes.get('a').contextMB, 5);
  assert.deepEqual(early.nodes.get('a').entries.map((e) => e.text), ['task', 'he']);
  assert.equal(early.nodes.get('a').entries[1].waited, 9);

  assert.equal(stateAfter(team, events, 8).openGates.length, 1);
  const end = stateAfter(team, events, 9);
  assert.equal(end.openGates.length, 0);
  assert.equal(end.edges[0].count, 1);
  assert.deepEqual(end.nodes.get('a').spans, [
    { state: 'QUEUED', from: 1, to: 2 },
    { state: 'RUNNING', from: 2, to: 21 },
  ]);
  assert.deepEqual(end.nodes.get('b').spans, [{ state: 'WAITING', from: 23, to: 50 }]);
});

test('the floor plan gives every permission its own tool, and nothing overlaps', () => {
  const agent = (name, given = {}) => ({
    kind: 'agent',
    name,
    capabilities: { fsRead: [], fsWrite: [], allowExec: false, allowNetwork: false, ...given },
  });
  const plan = arrange({
    nodes: [
      { ...agent('a', { fsRead: ['.'], allowExec: true, allowNetwork: true }), modalities: ['image'], tools: [{ name: 't' }] },
      { kind: 'human-gate', name: 'g', command: 'x' },
      agent('b'),
      agent('c', { fsWrite: ['.'] }),
    ],
    edges: [['a', 'g'], ['g', 'b'], ['g', 'c'], ['a', 'b'], ['b', 'a']].map(([from, to]) => ({ from, to })),
  });
  assert.deepEqual(plan.tools.map(({ id }) => id), [
    'a/files',
    'a/commands',
    'a/network',
    'a/media',
    'a/tools',
    'g/commands',
    'c/files',
  ]);
  const places = [
    ...[...plan.positions.values()].map((place) => ({ ...place, half: 2 })),
    ...[...plan.toolPositions.values()].map((place) => ({ ...place, half: 1.1 })),
  ];
  places.forEach((p, i) => {
    for (const q of places.slice(i + 1)) {
      const apart = Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y));
      assert.ok(apart > p.half + q.half, `${JSON.stringify(p)} touches ${JSON.stringify(q)}`);
    }
  });
  // No cable runs through a platform on the way.
  for (const corners of plan.cables) {
    corners.slice(1).forEach(([x2, y2], i) => {
      const [x1, y1] = corners[i];
      for (const { x, y, half } of places) {
        const inside =
          Math.max(x1, x2) > x - half && Math.min(x1, x2) < x + half &&
          Math.max(y1, y2) > y - half && Math.min(y1, y2) < y + half;
        assert.ok(!inside, `cable ${corners.join(' ')} crosses ${x},${y}`);
      }
    });
  }
});

test('how much of the chip an agent uses', () => {
  const agent = (name, engine) => ({ kind: 'agent', name, engine });
  const team = { name: 'g', nodes: [agent('a', 'metal-gpu'), agent('b', 'metal-gpu'), agent('c', 'ane-coreml')], edges: [] };
  const state = (node, name, at) => ({ type: 'state', node, state: name, at });
  const events = [
    { type: 'start', prompt: 'task', at: 0 },
    ...['a', 'b', 'c'].map((name) => state(name, 'QUEUED', 0)),
    state('a', 'RUNNING', 0),
    state('c', 'RUNNING', 0),
    state('b', 'RUNNING', 400), // both share the GPU from here
    state('a', 'SUSPENDED', 800),
    state('b', 'DONE', 1000),
    state('c', 'DONE', 1000),
    { type: 'end', reason: 'complete', error: null, at: 1000 },
  ];
  const at = (count, name) => occupancy(team, stateAfter(team, events, count), name);
  assert.deepEqual(at(0, 'a'), { now: 0, run: 0, sharedWith: [] });
  assert.deepEqual(at(7, 'a'), { now: 0.5, run: 1, sharedWith: ['b'] });
  assert.deepEqual(at(7, 'c'), { now: 1, run: 1, sharedWith: [] }); // on its own part
  assert.deepEqual(at(8, 'a'), { now: 0, run: 0.75, sharedWith: ['b'] });
  // 400 ms alone and half of 400 ms; half of 400 ms and 200 ms alone.
  assert.equal(at(events.length, 'a').run, 0.6);
  assert.equal(at(events.length, 'b').run, 0.4);
  assert.deepEqual(at(events.length, 'c'), { now: 0, run: 1, sharedWith: [] });

  assert.deepEqual([0, 0.001, 0.5, 1].map((share) => litCores(share, 10)), [0, 1, 5, 10]);
});

test('a context on disk uses no memory', () => {
  const state = (name, at) => ({ type: 'state', node: 'a', state: name, at });
  const token = (at) => ({ type: 'token', node: 'a', text: 'x', contextMB: 5, at });
  const events = [{ type: 'start', prompt: '', at: 0 }, state('QUEUED', 0), state('RUNNING', 1), token(2), state('EVICTED', 3), token(4), state('RUNNING', 5), token(6)];
  const memoryAfter = (count) => stateAfter(graph(['a'], []), events, count).nodes.get('a').contextMB;
  assert.deepEqual([4, 5, 6, 7, 8].map(memoryAfter), [5, 0, 0, 0, 5]); // the token at 4 was collected late
});

test('measurements for the charts', () => {
  const state = (name, at) => ({ type: 'state', node: 'a', state: name, at });
  const token = (at, contextMB) => ({ type: 'token', node: 'a', text: 'x', contextMB, at });
  const events = [
    { type: 'start', prompt: 'task', at: 0 },
    state('QUEUED', 0),
    state('RUNNING', 100),
    token(300, 5),
    state('SUSPENDED', 400),
    state('RUNNING', 600),
    token(700, 6),
    state('DONE', 1000),
    token(1001, 7), // collected late
    { type: 'answer', node: 'a', reason: 'stop', promptTokens: 9, completionTokens: 3, at: 1002 },
  ];
  const node = stateAfter(graph(['a'], []), events, events.length).nodes.get('a');
  assert.deepEqual(timeOfAnswer(node, node.answers[0], 5000), { waiting: 300, reading: 200, writing: 500 });
  assert.equal(inferenceTime(node, 5000), 700);
  assert.equal(node.answers[0].promptTokens, 9);
  assert.equal(node.contextMB, 0);

  const rates = tokenRate([0, 100, 200, 900], 1000);
  assert.deepEqual(rates.map(({ value }) => value), [12, 0, 0, 4]);
  const other = { memory: [{ at: 500, value: 10 }] };
  assert.deepEqual(totalMemory([node, other]), [
    { at: 300, value: 5 },
    { at: 500, value: 15 },
    { at: 700, value: 16 },
    { at: 1000, value: 10 },
  ]);
  assert.deepEqual([0, 0.3, 7, 41, 100, 230].map(niceMaximum), [1, 0.4, 10, 50, 100, 400]);
});

test('the Markdown of models, also while it is still being written', () => {
  const text = '# Plan\n\nFirst **do** `this`.\nThen:\n\n1. one\n\n2. two\n- three\n```js\nlet a;\n\n# b';
  assert.deepEqual(parseMarkdown(text), [
    { type: 'heading', text: 'Plan' },
    { type: 'paragraph', text: 'First **do** `this`.\nThen:' },
    { type: 'list', ordered: true, start: 1, items: ['one', 'two'] },
    { type: 'list', ordered: false, start: 1, items: ['three'] },
    { type: 'code', text: 'let a;\n\n# b' },
  ]);
  assert.deepEqual(parseMarkdown('a\n\nb').map((block) => block.text), ['a', 'b']);
  assert.deepEqual(parseInline('a **b** `c**` <b>'), [
    { type: 'text', text: 'a ' },
    { type: 'bold', text: 'b' },
    { type: 'text', text: ' ' },
    { type: 'code', text: 'c**' },
    { type: 'text', text: ' <b>' },
  ]);
});

test('a permission that has no effect is shown as blocked, and one without a sandbox stands out', () => {
  const capabilities = { fsRead: ['src'], fsWrite: [], allowExec: false, allowNetwork: true };
  const levels = (node) => permissionsOf(node).map(({ level }) => level);
  assert.deepEqual(levels({ kind: 'agent', capabilities }), ['allowed', 'blocked', 'blocked', 'blocked', 'blocked', 'blocked']);
  const tools = [{ name: 'look', readOnly: true }];
  assert.deepEqual(levels({ kind: 'agent', capabilities, modalities: ['image'], tools }).slice(2, 4), ['allowed', 'allowed']);
  tools.push({ name: 'speak', readOnly: false });
  assert.equal(levels({ kind: 'agent', capabilities, tools })[3], 'unlimited');
  assert.deepEqual(levels({ kind: 'human-gate', command: null }), Array(6).fill('blocked'));
  assert.deepEqual(levels({ kind: 'human-gate', command: 'x' }).slice(4), ['unlimited', 'unlimited']);
});

test('the conversation of the team shows every text once, in order', () => {
  const token = (node, text, at) => ({ type: 'token', node, text, at });
  const queued = (node, at) => ({ type: 'state', node, state: 'QUEUED', at });
  const events = [
    { type: 'start', prompt: 'task', at: 0 },
    queued('a', 1),
    token('a', 'hey', 2),
    { type: 'message', from: 'a', to: 'b', channel: 'IPC_CONTROL', text: 'hey', at: 3 },
    queued('b', 4),
    token('b', 'ho', 5),
  ];
  const state = stateAfter(graph(['a', 'b'], [['a', 'b']]), events, events.length);
  assert.deepEqual(entriesFor(state, null).map(({ text }) => text), ['task', 'hey', 'ho']);
  assert.deepEqual(entriesFor(state, 'b').map(({ text }) => text), ['hey', 'ho']);
});

test('the components can be imported where there is no browser', async () => {
  const { TeamStore } = await import('orcasm/ui');
  const store = new TeamStore(graph(['a'], []));
  store.add({ type: 'start', prompt: 'one', at: 0 });
  let calls = 0;
  const stop = store.subscribe(() => calls++);
  assert.equal(calls, 1, 'shows the current state at once');
  store.add({ type: 'end', reason: 'complete', error: null, at: 5 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(calls, 2);
  assert.equal(store.state.status, 'ended');
  stop();
  store.add({ type: 'start', prompt: 'two', at: 0 });
  assert.equal(store.state.thread.length, 1, 'a new run starts empty');
});
