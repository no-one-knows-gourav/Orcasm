// A small app of your own that runs a team, and shows it with the components
// of orcasm/ui.
//   node examples/my-app/server.js          (add --fake to try it without models)
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { AgentNode, defineGraph, describeGraph, HumanGateNode, MemoryBudget, SiliconRuntime } from 'orcasm';

// --- The team: one agent on the GPU, one on the Neural Engine
const team = defineGraph('haiku-studio', (g) => {
  const poet = new AgentNode('poet', {
    engine: 'metal-gpu',
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'Write a haiku about the topic you are given. Only the haiku.',
    resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 }),
  });
  const editor = new HumanGateNode('editor', { message: 'Do you like this haiku?' });
  const critic = new AgentNode('critic', {
    engine: 'ane-coreml',
    model: 'anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5',
    instructions: 'Praise the poem in two sentences.',
    resources: new MemoryBudget({ maxContextTokens: 2048, softCapMB: 64 }),
  });
  g.connect(poet).to(editor).via('HUMAN_CHECKPOINT');
  g.connect(editor).to(critic).via('IPC_CONTROL');
});

// --- Running it
const runtime = new SiliconRuntime({
  fake: process.argv.includes('--fake'),
  onLoading: ({ model }) => console.log(`Loading ${model} ...`),
});
await runtime.initialize(team);

const events = []; // of the current run, for browsers that open the page later
const browsers = new Set();
const answers = new Map(); // gate id -> the function that continues the run
let running = false;

function start(prompt) {
  running = true;
  events.length = 0;
  runtime
    .run(team, {
      prompt,
      maxTokensPerTurn: 200,
      onEvent(event) {
        events.push(event);
        for (const browser of browsers) browser.write(`${JSON.stringify(event)}\n`);
      },
      onApproval: (_request, id) => new Promise((resolve) => answers.set(id, resolve)),
    })
    .catch((error) => console.error(error.message))
    .finally(() => (running = false));
}

// --- The website. Whoever has the key can approve, so only you get it. It is
// behind the "#" of the link, a part that browsers never send anywhere.
const key = randomBytes(24).toString('base64url');
const uiFolder = new URL('.', import.meta.resolve('orcasm/ui'));

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && pathname === '/') {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    return response.end(await readFile(new URL('index.html', import.meta.url)));
  }
  if (request.method === 'GET' && /^\/ui\/[\w-]+\.(js|woff2)$/.test(pathname)) {
    const type = pathname.endsWith('.js') ? 'text/javascript' : 'font/woff2';
    const file = await readFile(new URL(basename(pathname), uiFolder)).catch(() => null);
    return response.writeHead(file ? 200 : 404, { 'content-type': type }).end(file);
  }
  if (request.headers.authorization !== `Bearer ${key}`) return response.writeHead(401).end();

  if (pathname === '/events') {
    // One JSON object per line: first the graph, then everything that happens.
    response.write(`${[describeGraph(team), ...events].map((each) => JSON.stringify(each)).join('\n')}\n`);
    browsers.add(response);
    return request.on('close', () => browsers.delete(response));
  }
  let body = '';
  for await (const chunk of request) body += chunk;
  const message = JSON.parse(body);
  if (pathname === '/run' && !running) start(message.prompt);
  if (pathname === '/decide') {
    answers.get(message.id)?.(message.approved);
    answers.delete(message.id);
  }
  response.end();
});
server.listen(0, '127.0.0.1', () => {
  console.log(`Open http://127.0.0.1:${server.address().port}/#${key}`);
});
