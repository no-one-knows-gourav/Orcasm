import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';
import { describeApproval, formatApproval, revealHidden } from '../dist/runtime/approval.js';
import { revealHidden as revealInBrowser } from '../web/diff.js';

const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const agent = (name, capabilities) =>
  new AgentNode(name, { engine: 'metal-gpu', model: 'm', resources, capabilities });

function describe({ command, receivers = [], ...rest }) {
  const gate = new HumanGateNode('gate', { message: 'OK?', command });
  const graph = defineGraph('g', (g) => {
    g.connect(agent('writer')).to(gate).via('HUMAN_CHECKPOINT');
    for (const node of receivers) {
      g.connect(gate).to(node).via(node.kind === 'agent' ? 'IPC_CONTROL' : 'HUMAN_CHECKPOINT');
    }
  });
  const nothing = { changes: [], commandsRun: [], toolsUsed: [], folder: '/nonexistent', askedAgain: false };
  return describeApproval({ graph, gate, from: 'writer', text: 'I did it', ...nothing, ...rest });
}

test('says what follows, and what the next agents can do', () => {
  const receivers = [
    agent('reader', { fsRead: ['./src'] }),
    agent('builder', { fsWrite: ['./src', './out'], allowExec: true, allowNetwork: true }),
    new HumanGateNode('final', { message: 'Sure?' }),
  ];
  const { ifApproved, ifRejected, warnings } = describe({ receivers });
  assert.deepEqual(ifApproved, [
    'reader receives the text from writer and continues. It cannot change files or run commands.',
    'builder receives the text from writer and continues. It can change files in ./src, ./out, run commands in its sandbox and use the network without asking you.',
    'You are asked again, at final.',
  ]);
  assert.match(ifRejected[0], /^reader, builder and final will not receive/);
  assert.deepEqual(warnings, []);
  assert.deepEqual(describe({}).ifApproved, ['Nothing else follows this step.']);
});

test('explains the command and warns about code from agents', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const scripts = { pretest: 'rm -rf out', test: 'node t.js', 'build:all': 'tsc', other: 'x' };
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ scripts }));
  const changes = [{ path: 'a.js', before: null, after: 'x\n' }];
  const request = describe({ command: 'npm test && npm run build:all', folder, changes });
  assert.deepEqual(request.scripts, [
    { name: 'pretest', command: 'rm -rf out' },
    { name: 'test', command: 'node t.js' },
    { name: 'build:all', command: 'tsc' },
  ]);
  assert.match(request.ifApproved[0], /all of your permissions/);
  assert.match(request.warnings.join(), /code that agents just changed/);
  assert.match(request.ifRejected.join(), /does not run.*stays changed/);

  const text = formatApproval(request);
  for (const part of ['OK?', 'I did it', 'a.js (new)', 'rm -rf out', 'If you reject']) {
    assert.ok(text.includes(part), part);
  }
});

test('invisible characters cannot hide anything', () => {
  for (const reveal of [revealHidden, revealInBrowser]) {
    assert.equal(reveal('a\u202eb\x1b[2K\rc\u200b'), 'a<U+202E>b<U+001B>[2K<U+000D>c<U+200B>');
    assert.equal(reveal('né\t日本 👩‍💻\n'), 'né\t日本 👩‍💻\n');
  }
  assert.ok(!formatApproval(describe({ text: '\x1b[2J' })).includes('\x1b'));
});

test('scripts of other package managers are explained as well', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  t.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ scripts: { check: 'node t.js' } }));
  for (const command of ['pnpm run check', 'yarn run check', 'bun run check', 'npm --silent run -s check']) {
    const gate = new HumanGateNode('gate', { message: 'OK?', command });
    const graph = defineGraph('g', (g) => g.add(gate));
    const request = describeApproval({ graph, gate, from: 'x', text: '', changes: [], commandsRun: [], toolsUsed: [], folder });
    assert.deepEqual(request.scripts, [{ name: 'check', command: 'node t.js' }], command);
  }
});

test('invisible characters are shown, but emoji and scripts that need them stay intact', () => {
  for (const reveal of [revealHidden, revealInBrowser]) {
    assert.equal(reveal('a\u00adb\u{e0041}'), 'a<U+00AD>b<U+E0041>');
    assert.equal(reveal('👩\u200d💻 ❤\ufe0f क्\u200dष'), '👩\u200d💻 ❤\ufe0f क्\u200dष');
  }
});
