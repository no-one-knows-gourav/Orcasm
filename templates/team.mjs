// A team of two agents, and you in between.
// Check it with: npx orcasm doctor team.mjs
// Run it with:   npx orcasm dev team.mjs
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

const engine = 'metal-gpu';
const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });

export const team = defineGraph('my-team', (g) => {
  const planner = new AgentNode('planner', {
    engine,
    model,
    resources,
    instructions: 'Plan the task in at most three short steps. Do not do it yourself.',
  });
  const review = new HumanGateNode('review', { message: 'Is this plan good?' });
  const writer = new AgentNode('writer', {
    engine,
    model,
    resources,
    instructions: 'Follow the plan, and write the result into a file.',
    capabilities: { fsRead: ['./output'], fsWrite: ['./output'] }, // the rest is denied
  });

  g.connect(planner).to(review).via('HUMAN_CHECKPOINT');
  g.connect(review).to(writer).via('IPC_CONTROL');
});
