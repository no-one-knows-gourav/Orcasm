// The parts of the page that work without a browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines } from '../web/diff.js';
import { niceMaximum } from '../web/charts.js';
import { arrange, layout } from '../web/layout.js';
import {
  inferenceTime,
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
      agent('a', { fsRead: ['.'], allowExec: true, allowNetwork: true }),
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
