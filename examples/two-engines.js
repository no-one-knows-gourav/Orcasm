// Two models in one team: a small one on the Neural Engine and a larger one on
// the GPU. They work at the same time, because these are separate parts of the chip.
//   node examples/two-engines.js
// The small model has to be downloaded first:
//   ~/.cache/orcasm/venv/bin/pip install coremltools
//   ~/.cache/orcasm/venv/bin/hf download anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5
import { AgentNode, defineGraph, MemoryBudget, SiliconRuntime } from 'orcasm';

const small = {
  engine: 'ane-coreml',
  model: 'anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5',
  resources: new MemoryBudget({ maxContextTokens: 2048, softCapMB: 64 }),
};
const large = {
  engine: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 }),
};

export const team = defineGraph('two-engines', (g) => {
  const starter = new AgentNode('starter', {
    ...small,
    instructions: 'Repeat the task in one short sentence.',
  });
  const summary = new AgentNode('summary', {
    ...small,
    instructions: 'Explain the topic to a child in three sentences.',
  });
  const coder = new AgentNode('coder', {
    ...large,
    instructions: 'Write a short JavaScript function for the task. Code only.',
  });
  g.connect(starter).to(summary).via('IPC_CONTROL');
  g.connect(starter).to(coder).via('IPC_CONTROL');
});

// Only when started with node, not when `orcasm dev` or `orcasm doctor` reads the team.
if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const runtime = new SiliconRuntime({
    onLoading: ({ target, model }) => console.log(`Loading ${model} for ${target} ...`),
  });
  const started = performance.now();
  try {
    const { turns } = await runtime.run(team, {
      prompt: process.argv[2] ?? 'Check whether a word is a palindrome',
      maxTokensPerTurn: 200,
      onEvent(event) {
        if (event.type !== 'state') return;
        const seconds = ((performance.now() - started) / 1000).toFixed(1);
        console.log(`${seconds.padStart(6)} s  ${event.node}: ${event.state}`);
      },
    });
    for (const { node, text } of turns) console.log(`\n--- ${node}\n${text}`);
  } finally {
    await runtime.close();
  }
}
