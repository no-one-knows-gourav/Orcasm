// Runs a small team with the real model, and asks you to approve the result.
//   node examples/run-team.js "a function that checks if a word is a palindrome"
// Add --fake to use the pretend model instead.
import {
  AgentNode,
  approveInTerminal,
  defineGraph,
  HumanGateNode,
  MemoryBudget,
  SiliconRuntime,
} from 'orcasm';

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

const runtime = new SiliconRuntime({
  fake: args.includes('--fake'),
  onLoading: ({ model }) => console.log(`Loading ${model} ...`),
});
try {
  const { reason } = await runtime.run(team, {
    prompt,
    maxTokensPerTurn: 400,
    onApproval: approveInTerminal,
    onEvent(event) {
      if (event.type === 'token') process.stdout.write(event.text);
      if (event.type === 'state') console.log(`\n[${event.node}: ${event.state}]`);
    },
  });
  console.log(`\nFinished: ${reason}`);
} finally {
  await runtime.close();
}
