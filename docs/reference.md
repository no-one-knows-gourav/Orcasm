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

### Options of setup

| Option | Meaning |
|---|---|
| `-m`, `--model <name>` | Another model from Hugging Face instead of the small one |
| `--media` | Also what agents need for images, recordings and videos |
| `--neural-engine` | Also what agents need for the Neural Engine |
| `-y`, `--yes` | Do not ask |

### Options of dev

| Option | Meaning |
|---|---|
| `-p`, `--port <number>` | Port to listen on. Default: 7070 |
| `--record <folder>` | Saves every run as a file, without texts |
| `--include-text` | Saves the texts as well |
| `--fake` | Uses a pretend model |

### Options of serve

| Option | Meaning |
|---|---|
| `-m`, `--model <name>` | Model to load. It must be downloaded |
| `-p`, `--port <number>` | Port to listen on. Default: 8080 |

## API

Everything here is imported from `orcasm`. TypeScript types are included.

### defineGraph

```js
const team = defineGraph('my-team', (g) => {
  g.connect(writer).to(review).via('HUMAN_CHECKPOINT');
  g.add(loneAgent); // a node without a connection
});
```

Describes a team, and throws if there is a mistake in it. It does not run anything. The first
node receives the task. Names of nodes consist of lowercase letters, digits and dashes.

| Channel | Carries |
|---|---|
| `IPC_CONTROL` | instructions for another agent |
| `HUMAN_CHECKPOINT` | work that a person must approve |
| `EXEC_STDOUT_PIPE` | the output of a human gate's command |
| `DIAGNOSTIC_REPORT` | an agent's findings |

### AgentNode

`new AgentNode(name, settings)` is an agent: a model with a job, permissions and a memory budget.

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

| Capability | Allows |
|---|---|
| `fsRead: ['./src']` | reading these files and folders |
| `fsWrite: ['./src']` | changing these files and folders |
| `allowExec: true` | starting other programs |
| `allowNetwork: true` | using the network in the programs that it starts |

### HumanGateNode

`new HumanGateNode(name, { message, command })` is a point where work stops until a person approves.

| Setting | Meaning |
|---|---|
| `message` | What the person is asked to check. Required |
| `command` | A shell command to run after the approval, **without** a sandbox |

### MemoryBudget

`new MemoryBudget({ maxContextTokens, softCapMB })`. Both are required, positive whole numbers.

| Setting | Meaning |
|---|---|
| `maxContextTokens` | The most text that the agent can keep in mind, counted in tokens |
| `softCapMB` | Above this much context memory, the agent is the first to be moved to disk |

### SiliconRuntime

`new SiliconRuntime(options)` runs teams from your own program. All options can be left out.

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

The result is `{ reason, turns }`. `turns` lists what every agent and gate produced, as
`{ node, text }`.

| Reason | Meaning |
|---|---|
| `complete` | All work was done |
| `rejected` | A person said no |
| `turn-limit` | Work was left over after `maxTurns` |
| `cancelled` | The `signal` was aborted |

### Chat

`runtime.chat(who, options)` takes the options of `runtime.run`, except `prompt`,
`attachments` and `signal`, and also `history`.

| Method | Does |
|---|---|
| `await chat.send(text, options)` | Asks, and remembers the question and the answer |
| `await chat.ask(text, options)` | Asks a question on its own, which is not remembered |
| `chat.stream(text, options)` | Like `send`, for `for await`: gives you the answer piece by piece |
| `chat.history` | The `ChatHistory` |

The options of a message are `attachments`, `signal`, and `onText(piece)`, which `stream`
does not need.

### ChatHistory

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

| Setting | Meaning |
|---|---|
| `name` | Lowercase letters, digits and dashes. Required |
| `description` | Tells the model what it is for, such as `'to get the weather in a city'`. Required |
| `run(input, { folder, agent, signal })` | Does the work. Returns the text that the agent is told. Required |
| `input` | Tells the model what to write, such as `'the city'` |
| `readOnly` | `true` if it only looks things up. Other uses are shown at the next human gate |

Ready-made tools are in [`apple`](guide.md#tools).

### Approval requests

What `onApproval` receives. `approveInTerminal` shows all of it in the terminal, and asks.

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

| Type | Fields |
|---|---|
| `start` | `prompt` |
| `state` | `node`, `state` |
| `token` | `node`, `text`, `contextMB` |
| `answer` | `node`, `reason`, `promptTokens`, `completionTokens` |
| `action` | `node`, `action`, `target`, `input`, `ok`, `result` |
| `message` | `from`, `to`, `channel`, `text` |
| `gate` | `id`, `node`, `request` |
| `decision` | `id`, `node`, `approved` |
| `pressure` | `level`: how short of memory the Mac is |
| `end` | `reason`, `error` |

`describeGraph(team)` gives you the team as plain data, for the components of `orcasm/ui`.

## Troubleshooting

Begin with `npx orcasm doctor`. It checks everything below, and says how to repair it.

### Setup stopped in the middle

Run `npx orcasm setup` again. It continues where it stopped.

### A model is not on this Mac

Download it with `npx orcasm setup --model <name>`. Models that already are in
`~/.cache/huggingface` are found by themselves. For the GPU, models must be in the MLX
format, such as those of [mlx-community](https://huggingface.co/mlx-community).

### My program does not end

Call `await runtime.close()` when you are done, best in a `finally` block.

### Everything is slow

- Close other apps if `doctor` reports memory pressure.
- Use a smaller model. With 8 GB of memory, stay below about 3B.
- The first start of a model on the Neural Engine takes a few minutes. Later ones are quick.

### The agent does nothing, or says that it did something and did not

Small models make mistakes. Give each agent one clear job and only one or two tools, name
the files in the task, or use a larger model. A `HumanGateNode` shows you what really changed.

### A port is in use

Choose another one, for example `npx orcasm dev team.mjs --port 7071`.
