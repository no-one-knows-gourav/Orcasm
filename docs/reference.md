# Orcasm reference

Every command, setting and event. For explanations and examples, see the [guide](guide.md).

## Commands

Run them with `npx orcasm <command>`.

| Command | Does |
|---|---|
| `setup` | Installs what Orcasm needs, and a small model. Asks before it downloads |
| `init <name>` | Creates a program to start from: `chat`, `media`, `tools`, `team` or `practice` |
| `doctor [file]` | Checks this Mac, and also the team in a file |
| `dev <file>` | Shows the team that a file exports in the browser, and runs it |
| `replay <file>` | Steps through a recorded run in the browser |
| `serve` | Runs a model with an OpenAI-compatible API on localhost |

```bash
npx orcasm --help      # all commands and options
npx orcasm --version   # the version that is installed
```

`npx` runs a program from a package that is installed in this folder.

### Options of setup

```bash
npx orcasm setup                       # Python, its packages, and a small model
npx orcasm setup --media               # also models that see and listen
npx orcasm setup --neural-engine       # also a model for the Neural Engine
npx orcasm setup --yes                 # without a question, for scripts
npx orcasm setup --model mlx-community/Qwen2.5-7B-Instruct-4bit
```

It shows what it will download, and asks. What is there already is not downloaded again.

| Option | Meaning |
|---|---|
| `-m`, `--model <name>` | Another model from Hugging Face instead of the small one |
| `--media` | Also what agents need for images, recordings and videos |
| `--neural-engine` | Also what agents need for the Neural Engine |
| `-y`, `--yes` | Do not ask |

### Names for init

```bash
npx orcasm init chat
node chat.mjs
```

| Name | Creates | Run it with |
|---|---|---|
| `chat` | `chat.mjs`: a chat in the terminal, with a saved history | `node chat.mjs` |
| `media` | `media.mjs`: questions about images, recordings and videos | `node media.mjs photo.jpg "What is this?"` |
| `tools` | `tools.mjs`: an agent with a tool of your own | `node tools.mjs` |
| `team` | `team.mjs`: two agents, and an approval by you | `npx orcasm dev team.mjs` |
| `practice` | `practice-project`: a small project with a bug, and a team that fixes it | `npx orcasm dev team.mjs` in that folder |

It never overwrites a file that exists.

### What doctor checks

```bash
npx orcasm doctor            # this Mac
npx orcasm doctor team.mjs   # also the models and the memory that this team needs
```

It changes nothing. Each problem comes with the command that repairs it.

### Options of dev

```bash
npx orcasm dev team.mjs --port 7071 --record runs
```

This shows the team that `team.mjs` exports on port 7071, and saves every run in the folder
`runs`. Stop it with Ctrl+C.

| Option | Meaning |
|---|---|
| `-p`, `--port <number>` | Port to listen on. Default: 7070 |
| `--record <folder>` | Saves every run as a file, without texts |
| `--include-text` | Saves the texts as well |
| `--fake` | Uses a pretend model |

### Options of replay

```bash
npx orcasm replay runs/<file> --port 7071
```

This shows a recorded run in the browser. It runs no agents and no commands. `-p`, `--port`
is its only option.

### Options of serve

```bash
npx orcasm serve --model mlx-community/Qwen2.5-7B-Instruct-4bit --port 9000
curl http://127.0.0.1:9000/v1/models   # in another terminal: which model runs there?
```

See [how to use it](guide.md#use-it-with-openai-compatible-tools) from Python and JavaScript.

| Option | Meaning |
|---|---|
| `-m`, `--model <name>` | Model to load. It must be downloaded |
| `-p`, `--port <number>` | Port to listen on. Default: 8080 |

## API

Everything here is imported from `orcasm`. TypeScript types are included.

```js
import {
  AgentNode, HumanGateNode, MemoryBudget, defineGraph, // describe a team
  SiliconRuntime, approveInTerminal, // run it
  ChatHistory, // save chats
  apple, defineTool, // tools
  describeGraph, isAppleSilicon, VERSION, // helpers
} from 'orcasm';
```

The short examples below use these names, and assume that `model`, `resources`, `runtime` and
`team` exist. The [guide](guide.md) has complete programs.

### defineGraph

```js
const team = defineGraph('my-team', (g) => {
  g.connect(writer).to(review).via('HUMAN_CHECKPOINT');
  g.add(loneAgent); // a node without a connection
});
```

Describes a team, and throws if there is a mistake in it. It does not run anything. The first
node receives the task. Names of nodes consist of lowercase letters, digits and dashes.

| Argument | Meaning |
|---|---|
| `'my-team'` | The name of the team, as shown in the browser |
| `(g) => { ... }` | Your function that builds the team. It must not be `async` |
| `g.connect(a).to(b).via(channel)` | Adds a connection, and both nodes if they are new |
| `g.add(node)` | Adds a node without a connection |

It returns the finished team, which cannot be changed:

```js
console.log(team.name); // my-team
console.log(team.nodes.map((node) => node.name)); // [ 'writer', 'review', 'lone-agent' ]
for (const { from, to, channel } of team.edges) console.log(from.name, to.name, channel);
```

The channels:

| Channel | Carries |
|---|---|
| `IPC_CONTROL` | instructions for another agent |
| `HUMAN_CHECKPOINT` | work that a person must approve |
| `EXEC_STDOUT_PIPE` | the output of a human gate's command |
| `DIAGNOSTIC_REPORT` | an agent's findings |

### AgentNode

`new AgentNode(name, settings)` is an agent: a model with a job, permissions and a memory budget.
This one uses every setting:

```js
const writer = new AgentNode('writer', {
  engine: 'metal-gpu',
  model: 'mlx-community/Qwen3-VL-2B-Instruct-4bit',
  resources: new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 }),
  instructions: 'You write captions for photos.',
  capabilities: { fsRead: ['./photos'], fsWrite: ['./captions'] },
  modalities: ['image'],
  tools: [apple.readText],
  priority: 'interactive',
});
```

Creating an agent loads nothing. It throws if a setting is wrong or missing.

| Setting | Meaning |
|---|---|
| `engine` | `'metal-gpu'` or `'ane-coreml'` (the Neural Engine). Required |
| `model` | A Hugging Face model name, or a local folder. Required |
| `resources` | A `MemoryBudget`. Required |
| `instructions` | Tells the model what its job is |
| `capabilities` | What it may touch, see below. Default: nothing |
| `modalities` | Any of `'image'`, `'audio'` and `'video'` |
| `transcriber` | The model that writes down speech. Default: a small Whisper |
| `tools` | A list of tools, from `defineTool` or `apple` |
| `priority` | `'background'`, `'interactive'` (default) or `'critical'` |

Capabilities, of which everything that you leave out is denied:

| Capability | Allows |
|---|---|
| `fsRead: ['./src']` | reading these files and folders |
| `fsWrite: ['./src']` | changing these files and folders |
| `allowExec: true` | starting other programs |
| `allowNetwork: true` | using the network in the programs that it starts |

### HumanGateNode

`new HumanGateNode(name, { message, command })` is a point where work stops until a person approves.

```js
const review = new HumanGateNode('review', {
  message: 'Keep this change and run the tests?',
  command: 'npm test',
});
g.connect(writer).to(review).via('HUMAN_CHECKPOINT'); // into the gate
g.connect(review).to(reporter).via('EXEC_STDOUT_PIPE'); // out of it, with the output of npm test
```

Without a `command`, the next node receives the text that was approved. Use `IPC_CONTROL` then.

| Setting | Meaning |
|---|---|
| `message` | What the person is asked to check. Required |
| `command` | A shell command to run after the approval, **without** a sandbox |

### MemoryBudget

```js
const small = new MemoryBudget({ maxContextTokens: 2048, softCapMB: 128 }); // short tasks
const large = new MemoryBudget({ maxContextTokens: 16384, softCapMB: 1024 }); // long files
```

Both are required, positive whole numbers. Several agents can share one `MemoryBudget` object:
each of them then has these limits for itself.

| Setting | Meaning |
|---|---|
| `maxContextTokens` | The most text that the agent can keep in mind, counted in tokens |
| `softCapMB` | Above this much context memory, the agent is the first to be moved to disk |

### SiliconRuntime

`new SiliconRuntime(options)` runs teams from your own program. All options can be left out.

```js
const runtime = new SiliconRuntime({
  onLoading: ({ model, target }) => console.log(`Loading ${model} on ${target}`),
  onWarning: (message) => console.warn(message),
  maxContextMB: 2048,
});
try {
  await runtime.initialize(team); // optional
  const { turns } = await runtime.run(team, { prompt: 'Write a haiku', onApproval: approveInTerminal });
  console.log(turns.at(-1).text); // what the last node produced
} finally {
  await runtime.close();
}
```

One runtime is enough for a program. It can run several teams, also at the same time, but only
one that can change files in the same folder.

| Option | Meaning |
|---|---|
| `onLoading({ target, model })` | Called before a model is loaded, which can take a while |
| `onWarning(message)` | Called with problems that do not stop anything. Default: `console.warn` |
| `maxContextMB` | How much memory the contexts of agents may use on each part of the chip |
| `fake: true` | Agents only repeat what they receive, to try things without a model |

| Method | Does |
|---|---|
| `await runtime.initialize(...teams)` | Loads the models now. Otherwise the first run does it |
| `await runtime.run(team, options)` | Runs a team until its work is done. Throws if an agent fails |
| `runtime.chat(who, options)` | Starts a `Chat` with a team, an agent, or only the settings of one |
| `await runtime.close()` | Stops all runs and gives the memory back. Without it, your program cannot end |

### Options of runtime.run

```js
const stop = new AbortController();
const { reason, turns } = await runtime.run(team, {
  prompt: 'Describe this photo in the file captions/beach.txt',
  attachments: ['/Users/anna/Pictures/beach.heic'],
  folder: './my-project',
  protect: ['./my-project/team.mjs'],
  onApproval: approveInTerminal,
  onEvent: (event) => console.log(event.type),
  signal: stop.signal, // stop.abort() ends the run
  maxTurns: 6,
  maxStepsPerTurn: 4,
  maxTokensPerTurn: 500,
});
```

| Option | Meaning |
|---|---|
| `prompt` | The task. Required |
| `onApproval(request, id)` | Asks a person. Only `true` means yes. Required if the team has a human gate |
| `onEvent(event)` | Receives everything that happens, see [events](#events) |
| `attachments` | Paths of images, recordings and videos, from anywhere on this Mac |
| `folder` | The project folder that agents work in. Default: the current folder |
| `protect` | More files that no agent may change |
| `signal` | An `AbortSignal` that stops the run |
| `maxTurns` | Ends teams with a loop. Default: 10 |
| `maxStepsPerTurn` | How often an agent may use files, tools or commands in one turn. Default: 8 |
| `maxTokensPerTurn` | The most tokens that an agent may write at a time |

The result says how the run ended, and what every agent and gate produced:

```js
const result = {
  reason: 'complete',
  turns: [
    { node: 'planner', text: '1. Choose a topic. 2. Write three lines.' },
    { node: 'writer', text: 'Rain on the window ...' },
  ],
};
```

| Reason | Meaning |
|---|---|
| `complete` | All work was done |
| `rejected` | A person said no |
| `turn-limit` | Work was left over after `maxTurns` |
| `cancelled` | The `signal` was aborted |

### Chat

`runtime.chat(who, options)` takes the options of `runtime.run`, except `prompt`,
`attachments` and `signal`, and also `history`.

```js
const chat = runtime.chat(
  { model, instructions: 'You are a friendly cook.' }, // who: settings, an AgentNode or a team
  { history: await ChatHistory.load('chat.json'), maxTokensPerTurn: 300 }, // how
);

const answer = await chat.send('What is in my fridge?', {
  attachments: ['fridge.jpg'], // needs modalities: ['image']
  onText: (piece) => process.stdout.write(piece),
  signal: AbortSignal.timeout(30_000),
});

for await (const piece of chat.stream('And for dessert?')) process.stdout.write(piece);

const alone = await chat.ask('Translate "rice" into French'); // not remembered
```

| Method | Does |
|---|---|
| `await chat.send(text, options)` | Asks, and remembers the question and the answer |
| `await chat.ask(text, options)` | Asks a question on its own, which is not remembered |
| `chat.stream(text, options)` | Like `send`, for `for await`: gives you the answer piece by piece |
| `chat.history` | The `ChatHistory` |

The options of a message are `attachments`, `signal`, and `onText(piece)`, which `stream`
does not need.

### ChatHistory

```js
const history = await ChatHistory.load('chat.json');
history.add('What is 2 + 2?', '4');
await history.save('chat.json');
```

A complete example is in [Undo, copy and show a chat](guide.md#undo-copy-and-show-a-chat).

| Member | Does |
|---|---|
| `await ChatHistory.load(path)` | Reads a saved history, or returns an empty one if there is no such file |
| `await history.save(path)` | Writes a file that only you can read |
| `history.messages` | The chat as `{ role, content }`, to show it on a page |
| `history.exchanges`, `history.length` | The questions with their answers, and how many there are |
| `history.add(question, answer)` | Adds an exchange, for example to show how to answer |
| `history.undo()`, `history.clear()` | Forgets the last exchange, or everything |
| `history.copy()` | An independent copy |
| `history.toJSON()`, `ChatHistory.fromJSON(data)` | Plain data, for a database |

### defineTool

```js
const rollDice = defineTool({
  name: 'roll-dice',
  description: 'to roll a dice',
  input: 'how many sides it has',
  readOnly: true,
  run(input, { folder, agent, signal }) {
    const sides = Number(input);
    if (!Number.isInteger(sides) || sides < 2) throw new Error('Write a whole number above 1');
    return `It shows ${1 + Math.floor(Math.random() * sides)}`;
  },
});
const chat = runtime.chat({ model, tools: [rollDice] });
```

The input is always text, so this one turns it into a number and checks it. An error is not a
crash: the agent is told its message, and can try again.

| Setting | Meaning |
|---|---|
| `name` | Lowercase letters, digits and dashes. Required |
| `description` | Tells the model what it is for, such as `'to get the weather in a city'`. Required |
| `run(input, { folder, agent, signal })` | Does the work. Returns the text that the agent is told. Required |
| `input` | Tells the model what to write, such as `'the city'` |
| `readOnly` | `true` if it only looks things up. Other uses are shown at the next human gate |

Ready-made tools are in [`apple`](guide.md#tools).

### Approval requests

What `onApproval` receives. `approveInTerminal` shows all of it in the terminal, and asks. For
an agent that fixed a bug, it looks like this:

```js
const request = {
  gate: 'review',
  message: 'Keep this change and run the tests?',
  from: 'fixer',
  text: 'I fixed the function multiply.',
  changes: [
    { path: 'src/math.mjs', before: 'return a + b;\n', after: 'return a * b;\n' },
  ],
  commandsRun: [],
  toolsUsed: [],
  command: 'npm test',
  scripts: [{ name: 'test', command: 'node math.check.mjs' }],
  ifApproved: ['This command runs in the project folder, with all of your permissions.'],
  ifRejected: ['The command does not run.'],
  warnings: ['The command may run code that agents just changed. Read the changes first.'],
};
```

| Field | Contains |
|---|---|
| `gate`, `message` | The name of the gate, and its question |
| `from`, `text` | Who sent the work, and what it says about it |
| `changes` | Files that agents wrote: `{ path, before, after }`. `before` is `null` for a new file |
| `commandsRun`, `toolsUsed` | What agents did since the last approval |
| `command`, `scripts` | What runs after a yes, and what npm scripts in it stand for |
| `ifApproved`, `ifRejected` | What each answer leads to, in plain sentences |
| `warnings` | What to look at first |

### Events

What `onEvent` receives. Each event also has `at`, in milliseconds since the start.

```js
function onEvent(event) {
  switch (event.type) {
    case 'token': // a piece of an answer
      process.stdout.write(event.text);
      break;
    case 'action': // a file, tool or command was used
      console.log(`${event.node} ${event.action} ${event.target}: ${event.ok ? 'done' : event.result}`);
      break;
    case 'answer': // an agent finished an answer
      console.log(`${event.node} wrote ${event.completionTokens} tokens`);
      break;
    case 'end':
      console.log(event.error ?? event.reason);
      break;
  }
}
```

This is what the events of a short run look like:

```js
const events = [
  { at: 0, type: 'start', prompt: 'Write a haiku' },
  { at: 1, type: 'state', node: 'writer', state: 'RUNNING' },
  { at: 210, type: 'token', node: 'writer', text: 'Rain', contextMB: 12 },
  { at: 890, type: 'answer', node: 'writer', reason: 'stop', promptTokens: 31, completionTokens: 18 },
  { at: 891, type: 'state', node: 'writer', state: 'DONE' },
  { at: 892, type: 'end', reason: 'complete', error: null },
];
```

| Type | Fields |
|---|---|
| `start` | `prompt` |
| `state` | `node`, `state`: `QUEUED`, `RUNNING`, `SUSPENDED`, `EVICTED` (its context was moved out of memory), `DONE`, `CANCELLED` or `FAILED` |
| `token` | `node`, `text`, `contextMB` |
| `answer` | `node`, `reason`, `promptTokens`, `completionTokens` |
| `action` | `node`, `action`, `target`, `input`, `ok`, `result` |
| `message` | `from`, `to`, `channel`, `text` |
| `gate` | `id`, `node`, `request` |
| `decision` | `id`, `node`, `approved` |
| `pressure` | `level`: how short of memory the Mac is |
| `end` | `reason`, `error` |

### Helpers

```js helpers.mjs
import { AgentNode, defineGraph, describeGraph, isAppleSilicon, MemoryBudget, VERSION } from 'orcasm';

const team = defineGraph('small', (g) => {
  g.add(new AgentNode('writer', {
    engine: 'metal-gpu',
    model: 'any-model',
    resources: new MemoryBudget({ maxContextTokens: 2048, softCapMB: 128 }),
  }));
});

console.log(VERSION, isAppleSilicon());
console.log(JSON.stringify(describeGraph(team), null, 2));
```

| Name | Gives you |
|---|---|
| `describeGraph(team)` | The team as plain data, for the [components of `orcasm/ui`](guide.md#show-a-team-in-your-own-app) |
| `isAppleSilicon()` | `true` on a Mac with an M1 or newer |
| `VERSION` | The version of Orcasm, as text |

## Troubleshooting

Begin with this. It checks your Mac, and says how to repair what is wrong:

```bash
npx orcasm doctor
```

### Setup stopped in the middle

Run it again. It continues where it stopped:

```bash
npx orcasm setup
```

### A model is not on this Mac

Download it:

```bash
npx orcasm setup --model mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit
```

Models that already are in
`~/.cache/huggingface` are found by themselves. For the GPU, models must be in the MLX
format, such as those of [mlx-community](https://huggingface.co/mlx-community).

### My program does not end

Call `runtime.close()` when you are done. In a `finally` block, it also runs after an error:

```js
const runtime = new SiliconRuntime();
try {
  await runtime.run(team, { prompt: 'Write a haiku' });
} finally {
  await runtime.close();
}
```

### Everything is slow

- Close other apps if `doctor` reports memory pressure.
- Use a smaller model. With 8 GB of memory, stay below about 3B.
- The first start of a model on the Neural Engine takes a few minutes. Later ones are quick.

### The agent does nothing, or says that it did something and did not

Small models make mistakes. Give each agent one clear job and only one or two tools, name
the files in the task, or use a larger model. To see what it really does:

```js
const chat = runtime.chat(agent, {
  onEvent: (event) => event.type === 'action' && console.log(event.action, event.target, event.ok),
});
```

### A port is in use

Choose another one:

```bash
npx orcasm dev team.mjs --port 7071
npx orcasm serve --port 8081
```

### Cannot use import statement outside a module

Give your file the ending `.mjs`, or add this to your `package.json`:

```json
{ "type": "module" }
```

### "onApproval" is needed

The team has a `HumanGateNode`, so somebody has to answer it:

```js
import { approveInTerminal } from 'orcasm';

await runtime.run(team, { prompt: 'Fix the bug', onApproval: approveInTerminal });
```

### Wait for the last answer before you send more

A chat answers one message at a time, so put `await` before each `send`. For questions that do
not belong together, use `ask`:

```js
await chat.send('First');
await chat.send('Second'); // starts when the first is answered

const both = await Promise.all([chat.ask('One'), chat.ask('Two')]); // at the same time
```
