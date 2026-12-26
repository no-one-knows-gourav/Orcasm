# Orcasm guide

Everything that Orcasm can do, with examples. New here? Begin with
[Get started](../README.md#get-started).

- [Chat with an agent](#chat-with-an-agent)
  - [Images, recordings and videos](#images-recordings-and-videos)
  - [Tools](#tools)
- [Describe a team of agents](#describe-a-team-of-agents)
  - [Run a team from your own code](#run-a-team-from-your-own-code)
  - [Use the Neural Engine](#use-the-neural-engine)
  - [Several models in one team](#several-models-in-one-team)
  - [Watch and control a team in the browser](#watch-and-control-a-team-in-the-browser)
  - [Show a team in your own app](#show-a-team-in-your-own-app)
  - [What agents may do](#what-agents-may-do)
  - [Several agents at once](#several-agents-at-once)
- [Use it with OpenAI-compatible tools](#use-it-with-openai-compatible-tools)

## Chat with an agent

`npx orcasm init chat` puts a small program into your folder to start from. There are four:
`chat`, `media`, `tools` and `team`. A chat needs little more than a model:

```js
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
const chat = runtime.chat({
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  instructions: 'You are a friendly cook.',
});

await chat.send('I have eggs and rice.');
const answer = await chat.send('What can I make with them?'); // remembers the eggs
await runtime.close(); // stops the model, so that your program can end
```

| | |
|---|---|
| `await chat.send(text)` | Multi-turn: the agent knows the chat so far, and remembers this |
| `await chat.ask(text)` | Single-turn: a question on its own, which is not remembered |
| `for await (const piece of chat.stream(text))` | Like `send`, but shows the answer while it is written |
| `chat.history` | What was said, see below |

Instead of settings, `runtime.chat` also takes an `AgentNode` or a whole team. In a team,
every agent remembers its own part.

A `ChatHistory` can outlive your program:

```js
const history = await ChatHistory.load('chats/anna.json'); // empty the first time
const chat = runtime.chat({ model }, { history });
await chat.send('Hello again');
await history.save('chats/anna.json'); // a file that only you can read
```

It also has `messages` (to show the chat on a page), `length`, `add(question, answer)` (for
examples of good answers), `undo()`, `clear()`, `copy()`, and `toJSON()` and
`ChatHistory.fromJSON()` for a database. An answer that fails or is stopped is not
remembered. If a chat becomes too long for the model, the agent forgets the oldest part,
but the history keeps everything. It also contains what agents read and saw, so treat saved
files as private.

### Images, recordings and videos

```bash
npx orcasm setup --media   # a model that sees, and one that listens
```

```js
const chat = runtime.chat({
  model: 'mlx-community/Qwen3-VL-2B-Instruct-4bit',
  modalities: ['image', 'audio', 'video'],
});
await chat.send('What is on this receipt?', { attachments: ['receipt.heic'] });
```

`modalities` is all that an agent needs, no `capabilities`. It may then open what you attach,
and media files of those kinds in the project folder, when a message mentions them. Every
other file stays closed, also hidden ones and links that lead out of the project. Teams take
`attachments` in `runtime.run` too.

- **Images** need a model that can see, on the GPU. They are made smaller first (1024 pixels).
- **Recordings** work with every model, also on the Neural Engine: Whisper writes down what is
  said. Choose another one with `transcriber`. Music and noises are lost.
- **Videos** become up to 8 pictures, and what is said. Short events in between are missed.
- An image takes about 1000 tokens of the context, a video up to about 1500 and its text.
- Orcasm opens files. It does not use the microphone or the camera. For those, macOS always
  asks the user, and no library can change that.

### Tools

Give an agent things that it can do, in addition to files and commands:

```js
import { apple, defineTool } from 'orcasm';

const weather = defineTool({
  name: 'weather',
  description: 'to get the weather in a city',
  input: 'the city',
  readOnly: true, // it only looks things up
  run: async (city) => (await getWeather(city)).summary, // your own code
});
const chat = runtime.chat({ model, tools: [weather, apple.speak] });
```

These use what macOS has built in. An agent has only those that you list:

| Tool | Does |
|---|---|
| `apple.readText` | reads the text in an image, such as a scan. Works with every model |
| `apple.describeImage` | names what an image shows, counts faces, reads barcodes and QR codes |
| `apple.findFiles` | searches the project folder by name, and with Spotlight by content |
| `apple.speak` | says something out loud |
| `apple.notify` | shows a notification |
| `apple.readClipboard`, `apple.writeClipboard` | reads or replaces what you copied |
| `apple.shortcut('Add reminder', { description: 'to remind the user' })` | runs that one shortcut of yours. This is also the way to Reminders, Calendar, Notes and Home |

- Tools are part of your program. They have **all of your permissions and no sandbox**, so
  check the input like that of a stranger.
- Uses of tools that are not `readOnly` are listed at the next `HumanGateNode`. It comes after
  the fact: put what must not happen without you behind a gate instead.
- Small models choose badly between many tools. In our tests, two models of about 2B picked
  the right one of six in 12 of 16 cases. Give them one or two, or use a larger model.
  They may also answer without using a tool at all, and make something up.

## Describe a team of agents

Save this as `team.mjs`:

```js
import { AgentNode, defineGraph, MemoryBudget } from 'orcasm';

const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });

export const team = defineGraph('my-team', (g) => {
  const planner = new AgentNode('planner', { engine: 'metal-gpu', model, resources });
  const writer = new AgentNode('writer', {
    engine: 'metal-gpu',
    model,
    resources,
    capabilities: { fsRead: ['./src'], fsWrite: ['./src'] }, // the rest is denied
  });
  g.connect(planner).to(writer).via('IPC_CONTROL');
});
```

Graphs are checked when they are defined. `npx orcasm doctor team.mjs` tells you whether
this Mac has the models and the memory that a team needs.

### Run a team from your own code

```js
import { approveInTerminal, SiliconRuntime } from 'orcasm';
import { team } from './team.mjs';

const runtime = new SiliconRuntime();
try {
  const { reason, turns } = await runtime.run(team, {
    prompt: 'Add a function that checks if a word is a palindrome',
    onApproval: approveInTerminal, // or your own function that returns true or false
    onEvent: (event) => event.type === 'token' && process.stdout.write(event.text),
  });
} finally {
  await runtime.close(); // stops the models, so that your program can end
}
```

Agents work in the current folder, or in `folder`. They can never change your main script,
nor any file in `protect`: add the files that define your team. Models stay loaded between
runs. `new SiliconRuntime({ fake: true })` lets you try things without a model.

The examples need a [development setup](../README.md#development):

| Example | Shows |
|---|---|
| `node examples/run-team.js` | agents that pass text to each other |
| `node examples/fix-bug.js` | agents that fix a file, a review by you, then the tests |
| `node examples/two-engines.js` | two models, on the GPU and on the Neural Engine |
| `node examples/my-app/server.js` | a small app with the components of `orcasm/ui` |
| `node examples/batch.js` | four agents, one by one and all together |

### Use the Neural Engine

The Neural Engine is a separate part of the chip for running models. It suits small helpers
that work next to a larger model on the GPU, and it needs models that were converted for it:

```bash
npx orcasm setup --neural-engine
```

```js
const helper = new AgentNode('helper', {
  engine: 'ane-coreml',
  model: 'anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5',
  resources: new MemoryBudget({ maxContextTokens: 2048, softCapMB: 64 }),
});
```

- It runs models from [ANEMLL](https://huggingface.co/anemll) that are one file
  ("monolithic") with the functions `infer` and `prefill`. Tested with the one above.
- The first start takes a few minutes, because macOS prepares the model for your chip.
  Later starts take seconds.
- It writes one answer at a time. Several agents on it take turns.
- Working together helps, but is not free, because both share the memory. On an M3 on
  battery, a 1.5B model on the GPU wrote about 26 tokens per second alone, and this one
  about 39. At the same time, they wrote about 24 and 22.

### Several models in one team

Each agent names its own `engine` and `model`. Agents with the same model share it. Models on
the GPU take turns with each other, while the GPU and the Neural Engine work at the same
time. All models of a team are in memory for as long as it runs, and you are warned if they
probably do not fit.

### Watch and control a team in the browser

```bash
npx orcasm dev team.mjs      # a file that exports one graph
```

Agents work in the folder where you start this. Open the link from the terminal to give
the team a task, and approve or reject what a `HumanGateNode` asks. The scene shows agents
as towers, human gates as a person at a barrier, and the files, commands and network that
each agent may use as small stations. Select one to see its settings, input, output and
measurements. The slider at the bottom takes you back to any moment of the run.

Keep the link to yourself: whoever has it can approve commands on your Mac.

With `--record <folder>`, every run is saved as a file. `orcasm replay <file>` shows it
again, without running anything. Prompts, answers, commands and file contents are left out
unless you add `--include-text`; names of agents and files are always included.

### Show a team in your own app

`orcasm/ui` contains the parts of that page as Web Components. They work in plain HTML and
with frameworks, for example in a Tauri or Electron app.

```js
import { TeamStore } from 'orcasm/ui'; // in the browser

const store = new TeamStore(graph); // your server sends describeGraph(team)
document.querySelector('orcasm-topology-canvas').store = store;
store.add(event); // and then every event that `onEvent` receives
```

| Element | Shows |
|---|---|
| `<orcasm-topology-canvas>` | the scene. Sends `orcasm-select` with `{ id }` |
| `<orcasm-human-gate-card>` | what waits for approval. Sends `orcasm-decide` with `{ id, approved }` |
| `<orcasm-stream-thread>` | the conversation, or that of one agent with `node="writer"` |
| `<orcasm-hardware-hud>` | what the GPU and the Neural Engine do for the team |
| `<orcasm-permission-matrix>` | who may read, change and run what |

Change the colours with CSS, for example `orcasm-hardware-hud { --accent: orange; }`. How
events and decisions travel between your server and your page is up to you.
[examples/my-app](../examples/my-app/server.js) does it in about 100 lines. Protect that
connection: whoever can send a decision can approve commands on your Mac.

### What agents may do

An agent can use only what its `capabilities` list. macOS enforces this with a
sandbox (`sandbox-exec`), so it also holds for links and for programs that an agent
starts. `.git` folders, Orcasm's own programs and the file that defines the team are never
writable.

- Each request for approval says what changed, which command would run, and what follows
  if you approve or reject. If agents change more while you decide, you are asked again.
- While the command of a gate runs, agents wait. It works on exactly what you have seen.
- Programs that an agent leaves running are stopped after each command. One that detaches
  itself on purpose can continue, but only inside the sandbox.
- `allowNetwork` includes servers on your own Mac, but not Docker and other local sockets.
- Changes are saved **before** a `HumanGateNode` asks you, and saying no does not
  undo them. Use a project that is under version control.
- The command of a `HumanGateNode` runs **without** a sandbox once you approve it.
  It may run code that an agent wrote, so read the changes first.
- The review lists the commands that agents with `allowExec` ran, but not the files that
  those commands changed.
- Small models make mistakes, and may say that they fixed something when they did not.

### Several agents at once

Equally urgent agents produce their tokens together. On an M3 with a 1.5B model, four
agents finished about 2.8 times sooner than one by one, while each of them wrote more
slowly than alone. Answers can differ slightly from those of an agent that runs alone,
because the calculations are rounded differently.

## Use it with OpenAI-compatible tools

```bash
npx orcasm serve
```

Then point the tool at this server:

| Setting | Value |
|---|---|
| Base URL | `http://127.0.0.1:8080/v1` |
| Model | `mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit` |
| API key | any text |

Supported: `/v1/models` and `/v1/chat/completions` with text messages, streaming,
`max_tokens`, `temperature`, `top_p` and `stop`. Tool calling, images and JSON
mode are not supported yet and return an error.

Only `setup` downloads models, nothing else in Orcasm does. To get one:

```bash
npx orcasm setup --model <model name>
```
