// Runs a small team with the real model, and asks you to approve the result.
//   node examples/run-team.js "a function that checks if a word is a palindrome"
// Add --fake to use the pretend model instead.
import { createInterface } from 'node:readline/promises';
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';
import { installShutdownHandlers, onShutdown, shutdown } from '../dist/cli/shutdown.js';
import { FakeEngine } from '../dist/engines/fake-engine.js';
import { MlxEngine } from '../dist/engines/mlx-engine.js';
import { formatApproval } from '../dist/runtime/approval.js';
import { runGraph } from '../dist/runtime/run-graph.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';
import { watchMemoryPressure } from '../dist/system/memory-monitor.js';

const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const resources = new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 });
const agent = (name, instructions) =>
  new AgentNode(name, { engine: 'metal-gpu', model, resources, instructions });

const team = defineGraph('write-and-review', (g) => {
  const planner = agent('planner', 'Write a plan of at most 3 short steps. No code.');
  const writer = agent('writer', 'Write JavaScript code that follows the plan. Code only.');
  const approval = new HumanGateNode('approval', { message: 'Send this code to the reviewer?' });
  const reviewer = agent('reviewer', 'Review the code in at most 3 sentences.');

  g.connect(planner).to(writer).via('IPC_CONTROL');
  g.connect(writer).to(approval).via('HUMAN_CHECKPOINT');
  g.connect(approval).to(reviewer).via('IPC_CONTROL');
});

const args = process.argv.slice(2);
const prompt = args.filter((a) => a !== '--fake').join(' ') || 'a function that adds two numbers';

installShutdownHandlers();
let engine = new FakeEngine(30);
if (!args.includes('--fake')) {
  engine = new MlxEngine({ model });
  onShutdown(() => engine.close());
  console.log('Loading the model ...');
  await engine.start();
}

const scheduler = new Scheduler(engine);
const monitor = watchMemoryPressure({
  onLevel: (level) => scheduler.setMemoryPressure(level),
  onError: (error) => console.error(error.message),
});
onShutdown(() => monitor.close());

const { reason } = await runGraph(team, {
  scheduler,
  prompt,
  maxTokensPerTurn: 400,
  onEvent(event) {
    if (event.type === 'token') process.stdout.write(event.text);
    if (event.type === 'state') console.log(`\n[${event.node}: ${event.state}]`);
  },
  async onGate(request) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    terminal.on('SIGINT', () => process.kill(process.pid, 'SIGINT'));
    const answer = await terminal.question(`\n${formatApproval(request)}\nApprove? (y/n) `);
    terminal.close();
    return answer.trim().toLowerCase() === 'y' ? request.text : null;
  },
});
console.log(`\nFinished: ${reason}`);
await shutdown(0);
