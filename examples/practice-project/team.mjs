// A team that fixes the bug in src/math.mjs. Run it in the browser:
//   cd practice-project
//   npx orcasm dev team.mjs
// Task: The function multiply in src/math.mjs adds instead of multiplying. Fix it.
// To bring the bug back afterwards, change a * b to a + b again.
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const resources = new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 });
const agent = (name, instructions, capabilities) =>
  new AgentNode(name, { engine: 'metal-gpu', model, resources, instructions, capabilities });

export const team = defineGraph('fix-and-explain', (g) => {
  const writer = agent('writer', 'You are a programmer who fixes bugs in files.', {
    fsRead: ['./src'],
    fsWrite: ['./src'],
  });
  const review = new HumanGateNode('review', {
    message: 'Keep this change and run the tests?',
    command: 'node math.check.mjs',
  });
  // These two are equally urgent, so they write at the same time.
  const reporter = agent('reporter', 'Say in one sentence whether the tests passed, and why.');
  const teacher = agent('teacher', 'Explain to a beginner in 3 sentences what this output means.');

  g.connect(writer).to(review).via('HUMAN_CHECKPOINT');
  g.connect(review).to(reporter).via('EXEC_STDOUT_PIPE');
  g.connect(review).to(teacher).via('EXEC_STDOUT_PIPE');
});
