// A chat in the terminal that remembers what you said, also after a restart.
// Run it with: node chat.mjs
import { createInterface } from 'node:readline';
import { ChatHistory, SiliconRuntime } from 'orcasm';

const file = 'chat-history.json';
const history = await ChatHistory.load(file); // empty the first time
const runtime = new SiliconRuntime({ onLoading: ({ model }) => console.log(`Loading ${model} ...`) });
const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: '\nYou: ' });

const chat = runtime.chat(
  {
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'You are a friendly assistant. Keep your answers short.',
  },
  { history },
);

console.log(`Earlier questions: ${history.length}. Type /undo, /clear or /quit.`);
try {
  terminal.prompt();
  for await (const line of terminal) {
    const prompt = line.trim();
    if (prompt === '/quit') break;
    if (prompt === '/undo') history.undo();
    else if (prompt === '/clear') history.clear();
    else if (prompt !== '') {
      for await (const text of chat.stream(prompt)) process.stdout.write(text);
      console.log();
    }
    await history.save(file);
    terminal.prompt();
  }
} finally {
  terminal.close();
  await runtime.close(); // stops the model, so that this program can end
}
