# Orcasm

Multi-agent inference and orchestration for Apple Silicon.

> Early development: expect changes between versions. See the
> [design spec](docs/design-spec.md) for where this is going, and
> [what is built so far](docs/spec-status.md).

Requires an Apple Silicon Mac with macOS 15, Node.js 22 and Python 3.11, or newer.

## Get started

```bash
npm install orcasm       # in the folder of your project
npx orcasm doctor        # says what is missing on this Mac, and how to get it
```

Models run in Python, with [mlx-lm](https://github.com/ml-explore/mlx-lm). Set it up once,
and download a small model to start with (about 900 MB):

```bash
python3 -m venv ~/.cache/orcasm/venv
~/.cache/orcasm/venv/bin/pip install mlx-lm
~/.cache/orcasm/venv/bin/hf download mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit
```

Then let a small team fix a bug in a practice project:

```bash
cp -r node_modules/orcasm/examples/practice-project .
cd practice-project
npx orcasm dev team.mjs  # add --fake to look around without a model
```

Open the link from the terminal and give the team this task: *The function multiply in
src/math.mjs adds instead of multiplying. Fix it.*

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

The examples need a [development setup](#development):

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
~/.cache/orcasm/venv/bin/pip install coremltools
~/.cache/orcasm/venv/bin/hf download anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5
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
[examples/my-app](examples/my-app/server.js) does it in about 100 lines. Protect that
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

Orcasm never downloads models by itself. To get one:

```bash
~/.cache/orcasm/venv/bin/hf download <model name>
```

## Development

```bash
xcode-select --install   # Swift compiler, if you do not have it yet
npm install      # install development tools
npm run build    # compile src/ to dist/
npm test         # build, then run the tests
node dist/cli/index.js doctor
```

## License

[MIT](LICENSE). The font of the browser page is [Nunito](web/nunito-LICENSE.txt), under the
SIL Open Font License.
