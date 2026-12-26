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
API yet; `node examples/run-team.js` shows it working. Agents only exchange text
for now: they cannot use files, and capabilities are not enforced yet.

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
npm install      # install development tools
npm run build    # compile src/ to dist/
npm test         # build, then run the tests
node dist/cli/index.js doctor
```
