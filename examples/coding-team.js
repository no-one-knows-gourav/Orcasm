// The three-agent coding team from the design spec.
// Run it to see the team: node examples/coding-team.js
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

// All three agents name the same model, so it only needs to be loaded once.
const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';

export const codingTeam = defineGraph('coding-team', (g) => {
  // No capabilities: it can neither see files nor run anything.
  const orchestrator = new AgentNode('orchestrator', {
    engine: 'metal-gpu',
    model,
    instructions: 'Plan the next change, then tell the writer what to do.',
    resources: new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 }),
  });

  const writer = new AgentNode('writer', {
    engine: 'metal-gpu',
    model,
    instructions: 'Make the requested change to the source files.',
    capabilities: { fsRead: ['./src'], fsWrite: ['./src'] },
    resources: new MemoryBudget({ maxContextTokens: 16384, softCapMB: 1024 }),
  });

  const approval = new HumanGateNode('user-verify-run', {
    message: 'Review the source changes before running the tests',
    command: 'npm test > ./logs/cli-output.log 2>&1',
  });

  const monitor = new AgentNode('output-monitor', {
    engine: 'metal-gpu',
    model,
    instructions: 'Read the test output and report what failed and why.',
    capabilities: { fsRead: ['./logs/cli-output.log'] },
    resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 }),
  });

  g.connect(orchestrator).to(writer).via('IPC_CONTROL');
  g.connect(writer).to(approval).via('HUMAN_CHECKPOINT');
  g.connect(approval).to(monitor).via('EXEC_STDOUT_PIPE');
  g.connect(monitor).to(orchestrator).via('DIAGNOSTIC_REPORT');
});

console.log(`${codingTeam.name}\n\nNodes`);
for (const node of codingTeam.nodes) {
  if (node.kind === 'human-gate') {
    console.log(`  ${node.name}: asks a person, then runs "${node.command}"`);
    continue;
  }
  const { fsRead, fsWrite } = node.capabilities;
  const list = (paths) => paths.join(', ') || 'nothing';
  console.log(`  ${node.name}: reads ${list(fsRead)}, writes ${list(fsWrite)}`);
}
console.log('\nEdges');
for (const { from, to, channel } of codingTeam.edges) {
  console.log(`  ${from.name} → ${to.name}  (${channel})`);
}
