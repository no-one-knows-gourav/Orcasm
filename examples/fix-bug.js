// Agents fix a bug in a small practice project. You review the change, and only
// then are the tests run.
//   node examples/fix-bug.js
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentNode,
  approveInTerminal,
  defineGraph,
  HumanGateNode,
  MemoryBudget,
  SiliconRuntime,
} from 'orcasm';

// --- The practice project, in a new temporary folder
const folder = mkdtempSync(join(tmpdir(), 'orcasm-practice-'));
mkdirSync(join(folder, 'src'));
writeFileSync(join(folder, 'package.json'), '{ "type": "module" }\n');
writeFileSync(
  join(folder, 'src/math.js'),
  'export function multiply(a, b) {\n  return a + b;\n}\n',
);
writeFileSync(
  join(folder, 'math.test.js'),
  `import assert from 'node:assert';
import { multiply } from './src/math.js';
assert.equal(multiply(3, 4), 12);
console.log('All tests passed');
`,
);

// --- The team
const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const resources = new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 });
const team = defineGraph('fix-bug', (g) => {
  const writer = new AgentNode('writer', {
    engine: 'metal-gpu',
    model,
    resources,
    instructions: 'You are a programmer who fixes bugs in files.',
    capabilities: { fsRead: ['./src'], fsWrite: ['./src'] },
  });
  const review = new HumanGateNode('review', {
    message: 'Keep this change and run the tests?',
    command: 'node math.test.js',
  });
  const reporter = new AgentNode('reporter', {
    engine: 'metal-gpu',
    model,
    resources,
    instructions: 'Say in one sentence whether the tests passed or failed, and why.',
  });
  g.connect(writer).to(review).via('HUMAN_CHECKPOINT');
  g.connect(review).to(reporter).via('EXEC_STDOUT_PIPE');
});

// --- Running it
const runtime = new SiliconRuntime();
console.log(`Practice project: ${folder}`);
try {
  const { reason } = await runtime.run(team, {
    folder,
    prompt: 'The function multiply in src/math.js adds instead of multiplying. Fix it.',
    maxTokensPerTurn: 400,
    onApproval: approveInTerminal,
    onEvent(event) {
      if (event.type === 'token') process.stdout.write(event.text);
      if (event.type === 'state' && event.state === 'RUNNING') console.log(`\n[${event.node}]`);
      if (event.type === 'action') {
        console.log(`\n  > ${event.action} ${event.target}: ${event.ok ? 'ok' : 'FAILED'}`);
        if (event.action === 'run' || !event.ok) console.log(event.result);
      }
    },
  });
  console.log(`\n\nFinished: ${reason}`);
} finally {
  await runtime.close();
}
