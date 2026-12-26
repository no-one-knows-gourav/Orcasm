import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentNode, defineGraph, MemoryBudget } from 'orcasm';
import { diagnoseTeam } from '../dist/runtime/diagnose-team.js';
import { diagnose, isAtLeast } from '../dist/system/diagnose.js';

// A made-up Mac where everything is fine. Each test changes one thing.
const healthy = {
  appleSilicon: true,
  chip: 'Apple M4',
  memoryGB: 32,
  memoryPressure: 'normal',
  macosVersion: '15.1',
  nodeVersion: '22.11.0',
  python: {
    version: '3.12.7',
    path: '/usr/local/bin/python3',
    architecture: 'arm64',
    mlxLmVersion: '1.0.0',
    coremltoolsVersion: '9.0',
    mlxVlmVersion: '0.8',
    gpuWorks: true,
  },
  sandboxWorks: true,
  folderReadable: true,
  freeDiskGB: 100,
  models: [{ name: 'org/m', target: 'metal-gpu', sizeMB: 900 }],
};

function statusOf(name, system) {
  return diagnose(system).find((result) => result.name === name).status;
}

test('versions are compared as numbers, not as text', () => {
  assert.equal(isAtLeast('3.9', '3.10'), false);
  assert.equal(isAtLeast('3.10', '3.10'), true);
  assert.equal(isAtLeast('3.12.7', '3.10'), true);
  assert.equal(isAtLeast('4.0', '3.10'), true);
  assert.equal(isAtLeast('14', '14.0'), true);
});

test('a healthy Mac passes every check', () => {
  for (const result of diagnose(healthy)) {
    assert.equal(result.status, 'pass', result.name);
  }
});

test('low memory is a warning, not a failure', () => {
  assert.equal(statusOf('Memory', { ...healthy, memoryGB: 8 }), 'warn');
});

test('memory pressure, or not knowing it, is only a warning', () => {
  for (const memoryPressure of ['warn', 'critical', null]) {
    assert.equal(statusOf('Pressure', { ...healthy, memoryPressure }), 'warn');
  }
});

test('an old macOS fails', () => {
  assert.equal(statusOf('macOS', { ...healthy, macosVersion: '14.7' }), 'fail');
  assert.equal(statusOf('macOS', { ...healthy, macosVersion: '15.0' }), 'pass');
});

test('an old Python fails', () => {
  const withPython = (version) => ({
    ...healthy,
    python: { ...healthy.python, version },
  });
  assert.equal(statusOf('Python', withPython('3.10.9')), 'fail');
  assert.equal(statusOf('Python', withPython('3.11.0')), 'pass');
});

test('missing Python fails both the Python and mlx-lm checks', () => {
  const system = { ...healthy, python: null };
  assert.equal(statusOf('Python', system), 'fail');
  assert.equal(statusOf('mlx-lm', system), 'fail');
});

test('an Intel build of Python fails', () => {
  const python = { ...healthy.python, architecture: 'x86_64' };
  assert.equal(statusOf('Python', { ...healthy, python }), 'fail');
});

test('missing mlx-lm fails without blaming Python', () => {
  const python = { ...healthy.python, mlxLmVersion: null };
  assert.equal(statusOf('Python', { ...healthy, python }), 'pass');
  assert.equal(statusOf('mlx-lm', { ...healthy, python }), 'fail');
});

test('what only some teams need is a warning, what protects you is not', () => {
  const python = { ...healthy.python, coremltoolsVersion: null };
  assert.equal(statusOf('Neural Engine', { ...healthy, python }), 'warn');
  assert.equal(statusOf('Models', { ...healthy, models: [] }), 'warn');
  assert.equal(statusOf('Disk', { ...healthy, freeDiskGB: 1 }), 'warn');
  assert.equal(statusOf('Sandbox', { ...healthy, sandboxWorks: false }), 'fail');
  assert.equal(statusOf('This folder', { ...healthy, folderReadable: false }), 'fail');
  assert.equal(statusOf('GPU', { ...healthy, python: { ...healthy.python, gpuWorks: false } }), 'fail');
});

test('a team is checked for its models, engines and memory', () => {
  const agent = (name, engine, model, softCapMB = 100) =>
    new AgentNode(name, { engine, model, resources: new MemoryBudget({ maxContextTokens: 100, softCapMB }) });
  const team = defineGraph('team', (g) => {
    g.add(agent('a', 'metal-gpu', 'no/such-model'));
    g.add(agent('b', 'cpu-efficiency', 'm'));
    g.add(agent('c', 'ane-coreml', 'no/such-model'));
  });
  const without = { ...healthy, python: { ...healthy.python, coremltoolsVersion: null } };
  const results = diagnoseTeam(team, without);
  assert.deepEqual(results.map(({ name, status }) => [name, status]), [
    ['a', 'fail'],
    ['b', 'fail'],
    ['c', 'fail'],
    ['Team memory', 'pass'],
  ]);
  assert.match(results[0].detail, /orcasm setup --model no\/such-model/);
  assert.match(results[2].detail, /orcasm setup --neural-engine/);
  const large = defineGraph('team', (g) => g.add(agent('a', 'metal-gpu', 'm', 100_000_000)));
  assert.equal(diagnoseTeam(large, { ...healthy, memoryGB: 8 }).at(-1).status, 'pass', 'contexts move to disk');
});
