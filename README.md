# Orcasm

Multi-agent inference and orchestration for Apple Silicon.

> Early development: `orcasm doctor` and `orcasm serve` work so far.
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

Graphs are checked when they are defined. Running them is not part of the public
API yet, but the examples show it working:

| Example | Shows |
|---|---|
| `node examples/run-team.js` | agents that pass text to each other |
| `node examples/fix-bug.js` | agents that fix a file, a review by you, then the tests |
| `node examples/batch.js` | four agents, one by one and all together |

### What agents may do

An agent can use only what its `capabilities` list. macOS enforces this with a
sandbox (`sandbox-exec`), so it also holds for links and for programs that an agent
starts. `.git` folders are never writable.

- Changes are saved **before** a `HumanGateNode` asks you, and saying no does not
  undo them. Use a project that is under version control.
- The command of a `HumanGateNode` runs **without** a sandbox once you approve it.
  It may run code that an agent wrote, so read the changes first.
- The review does not list files changed by commands of agents with `allowExec`.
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
