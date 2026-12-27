<div align="center">

![Orcasm: teams of AI agents that run on your Mac, using Apple Silicon for seamless workflows](docs/images/banner.png)

**[Website and docs](https://no-one-knows-gourav.github.io/Orcasm/)** &nbsp;·&nbsp; **[Get started](#get-started)** &nbsp;·&nbsp; **[Guide](docs/guide.md)** &nbsp;·&nbsp; **[What is built](docs/spec-status.md)** &nbsp;·&nbsp; **[npm](https://www.npmjs.com/package/orcasm)** &nbsp;·&nbsp; **[Changelog](CHANGELOG.md)**

</div>

Describe a team of AI agents in a few lines of JavaScript. Orcasm runs it on the GPU and the
Neural Engine of your Mac, shows you every step, and asks before it goes on.

[![A tour of Orcasm in 56 seconds: code becomes a map, agents fix a bug, you approve it, and the team goes on](docs/images/demo.webp)](https://no-one-knows-gourav.github.io/Orcasm/images/launch.mp4)

<p align="center"><a href="https://no-one-knows-gourav.github.io/Orcasm/images/launch.mp4">Watch it with sound</a> (56 seconds)</p>

| | |
|---|---|
| **On your Mac** | No cloud, no account, no API key, and no costs per message |
| **A live map of your team** | See who works on what, how fast, and how much of the chip and memory each agent uses |
| **You decide** | Read what an agent changed before the team goes on |
| **Only what you allow** | macOS keeps agents out of all other files, commands and the network |
| **More than text** | Agents take in images, recordings and videos, and use your own tools |
| **Two engines, one team** | Models on the GPU and on the Neural Engine work at the same time |

## Get started

You need a Mac with Apple Silicon (M1 or newer), macOS 15 or newer, and
[Node.js](https://nodejs.org) 22 or newer. In a new folder:

```bash
npm install orcasm
npx orcasm setup            # once: installs the rest, and a small model (1.4 GB in total)
npx orcasm init chat        # creates chat.mjs
node chat.mjs
```

| Command | Does |
|---|---|
| `npm install orcasm` | Downloads the package into the folder `node_modules` |
| `npx orcasm setup` | Installs Python packages and a model. Needed only once per Mac |
| `npx orcasm init chat` | Writes a small program, `chat.mjs`, for you to change |
| `node chat.mjs` | Runs that program: a chat in your terminal |

[How a program is built](docs/guide.md#how-a-program-is-built) explains the code step by step.

<details>
<summary><b>What setup does, and how to remove it</b></summary>

It shows what it will download, and asks first. You do not need Python: it installs its own
into `~/.cache/orcasm`, with the exact package versions that Orcasm was tested with, and does
not change any other Python. Models go to `~/.cache/huggingface`, where other programs find
them too. If it is interrupted, run it again.

| | |
|---|---|
| `npx orcasm setup --media` | Also what agents need for images, recordings and videos (2.5 GB) |
| `npx orcasm setup --neural-engine` | Also what agents need for the Neural Engine (1 GB) |
| `npx orcasm setup --model <name>` | Another [MLX model](https://huggingface.co/mlx-community) instead of the small one |
| `npx orcasm doctor` | Checks this Mac, and says how to repair what is wrong |

To remove everything but the models: `rm -rf ~/.cache/orcasm`

</details>

## Watch a team at work

```bash
npx orcasm init practice    # a small project with a bug
cd practice-project
npx orcasm dev team.mjs     # add --fake to look around without a model
```

Open the link from the terminal and give the team this task: *The function multiply in
src/math.mjs adds instead of multiplying. Fix it.*

![The page of orcasm dev: an agent fixed the bug, and the team waits for approval](docs/images/dev.png)

Click an agent to see what it uses of your Mac. Here, two agents share the GPU while a third
writes on the Neural Engine:

![The details of an agent: a drawing of the chip with half of the GPU lit up, and bars for the memory of its context and its model](docs/images/chip.png)

[What the numbers mean](docs/guide.md#watch-and-control-a-team-in-the-browser)

## In your own code

**A chat that remembers**

```js
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
const chat = runtime.chat({
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  instructions: 'You are a friendly cook.',
});
await chat.send('I have eggs and rice.');
console.log(await chat.send('What can I make with them?')); // remembers the eggs
await runtime.close();
```

**A team, with you in the middle**

![On the left, the code of a team. On the right, the same team as an isometric map](docs/images/code-to-map.jpg)

```js
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const resources = new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 });

export const team = defineGraph('fix-and-explain', (g) => {
  const writer = new AgentNode('writer', {
    engine: 'metal-gpu',
    model,
    resources,
    instructions: 'You are a programmer who fixes bugs in files.',
    capabilities: { fsRead: ['./src'], fsWrite: ['./src'] }, // the rest is denied
  });
  const review = new HumanGateNode('review', {
    message: 'Keep this change and run the tests?',
    command: 'node math.check.mjs',
  });
  g.connect(writer).to(review).via('HUMAN_CHECKPOINT');
});
```

## Find your way

| I want to | Look at |
|---|---|
| start from a program that works | `npx orcasm init chat`, `media`, `tools`, `team` or `practice` |
| save chats, and stream answers | [Chat with an agent](docs/guide.md#chat-with-an-agent) |
| use images, recordings and videos | [Images, recordings and videos](docs/guide.md#images-recordings-and-videos) |
| give agents tools, also those of macOS | [Tools](docs/guide.md#tools) |
| build a team, and run it from my program | [Describe a team of agents](docs/guide.md#describe-a-team-of-agents) |
| use the Neural Engine | [Use the Neural Engine](docs/guide.md#use-the-neural-engine) |
| show a team in my own app | [Show a team in your own app](docs/guide.md#show-a-team-in-your-own-app) |
| know what agents can and cannot do | [What agents may do](docs/guide.md#what-agents-may-do) |
| connect other tools to my models | [OpenAI-compatible tools](docs/guide.md#use-it-with-openai-compatible-tools) |
| find out why something does not work | `npx orcasm doctor` |

> **Early development.** Expect changes between versions. Small models make mistakes, so keep
> your project under version control, and read
> [what agents may do](docs/guide.md#what-agents-may-do) before you let them change files.

## Questions and ideas

Something does not work, or you miss something? [Open an issue](https://github.com/no-one-knows-gourav/Orcasm/issues).
If Orcasm is useful to you, a star helps others to find it.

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
