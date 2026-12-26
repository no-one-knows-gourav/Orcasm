# Orcasm

Multi-agent inference and orchestration for Apple Silicon.

> Early development: `orcasm doctor`, `serve`, `dev` and `replay` work so far.
> See the [design spec](docs/design-spec.md) for where this is going.

Requires an Apple Silicon Mac with macOS 15, Node.js 22 and Python 3.11, or newer.

## Describe a team of agents

```ts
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

Graphs are checked when they are defined. To run one, see below. Running it from your
own code is not part of the public API yet, but the examples show it working:

| Example | Shows |
|---|---|
| `node examples/run-team.js` | agents that pass text to each other |
| `node examples/fix-bug.js` | agents that fix a file, a review by you, then the tests |
| `node examples/batch.js` | four agents, one by one and all together |

### Watch and control a team in the browser

```bash
orcasm dev team.js      # a file that exports one graph
```

Agents work in the folder where you start this. Open the link from the terminal to give
the team a task, and approve or reject what a `HumanGateNode` asks. The scene shows agents
as towers, human gates as a person at a barrier, and the files, commands and network that
each agent may use as small stations. Select one to see its settings, input, output and
measurements. The slider at the bottom takes you back to any moment of the run. Try it with
`examples/practice-project`, where the first lines of `team.js` explain how.

Keep the link to yourself: whoever has it can approve commands on your Mac.

With `--record <folder>`, every run is saved as a file. `orcasm replay <file>` shows it
again, without running anything. Prompts, answers, commands and file contents are left out
unless you add `--include-text`; names of agents and files are always included.

### What agents may do

An agent can use only what its `capabilities` list. macOS enforces this with a
sandbox (`sandbox-exec`), so it also holds for links and for programs that an agent
starts. `.git` folders are never writable.

- Each request for approval says what changed, which command would run, and what follows
  if you approve or reject. If agents change more while you decide, you are asked again.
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
orcasm serve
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
