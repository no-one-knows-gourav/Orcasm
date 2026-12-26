// An agent with a tool of your own, and one that uses what macOS has built in.
// Run it with: node tools.mjs
import { apple, defineTool, SiliconRuntime } from 'orcasm';

const orders = { 1001: 'shipped on Monday', 1002: 'waiting for payment' };

const orderStatus = defineTool({
  name: 'order-status',
  description: 'to look up where an order is',
  input: 'the order number', // tells the agent what to write
  readOnly: true, // it changes nothing
  run: (input) => orders[input] ?? `There is no order ${input}`,
});

const runtime = new SiliconRuntime({ onLoading: ({ model }) => console.log(`Loading ${model} ...`) });
try {
  const chat = runtime.chat(
    {
      model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
      instructions: 'You help customers of a small shop.',
      tools: [orderStatus, apple.notify], // small models do best with few tools
    },
    {
      onEvent: (event) => {
        if (event.type === 'action') console.log(`[${event.target}: ${event.input} → ${event.result}]`);
      },
    },
  );
  console.log(await chat.send('Where is my order 1001?'));
} finally {
  await runtime.close();
}
