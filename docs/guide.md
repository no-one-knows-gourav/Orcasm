# Orcasm guide

Everything that Orcasm can do, with examples. New here? Begin with
[Get started](../README.md#get-started).

- [How a program is built](#how-a-program-is-built)
- [Chat with an agent](#chat-with-an-agent)
  - [Images, recordings and videos](#images-recordings-and-videos)
  - [Tools](#tools)
- [Describe a team of agents](#describe-a-team-of-agents)
  - [Run a team from your own code](#run-a-team-from-your-own-code)
  - [Several agents at once](#several-agents-at-once)
  - [Use the Neural Engine](#use-the-neural-engine)
  - [Several models in one team](#several-models-in-one-team)
  - [Watch and control a team in the browser](#watch-and-control-a-team-in-the-browser)
  - [Show a team in your own app](#show-a-team-in-your-own-app)
  - [What agents may do](#what-agents-may-do)
- [Use it with OpenAI-compatible tools](#use-it-with-openai-compatible-tools)

Examples that name a file, such as `hello.mjs`, are complete programs: save them under that
name and run them with `node hello.mjs`. The others show only the part that matters. Models
word their answers differently each time, so yours will not match the examples exactly.

## How a program is built

Every program with Orcasm has the same four parts. Save this as `hello.mjs`:

```js hello.mjs
// 1. Import what you need
import { SiliconRuntime } from 'orcasm';

// 2. Create the runtime, which loads and runs models
const runtime = new SiliconRuntime();

try {
  // 3. Describe an agent, and give it work
  const chat = runtime.chat({
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'Answer in one short sentence.',
  });
  const answer = await chat.send('Why is the sky blue?');
  console.log(answer);
} finally {
  // 4. Stop the models
  await runtime.close();
}
```

```bash
node hello.mjs
```

```text Output
The sky appears blue because of the scattering of sunlight by the atmosphere.
```

**What each part does**

| Code | Does |
|---|---|
| `import { ... } from 'orcasm'` | Takes the named parts out of the package. The ending `.mjs` tells Node.js that the file uses `import` |
| `new SiliconRuntime()` | Creates the runtime. It loads nothing yet, so this is instant |
| `runtime.chat({ ... })` | Describes the agent. `model` is which model it uses, `instructions` is its job |
| `await chat.send('...')` | Loads the model if needed, sends the text, and waits for the whole answer |
| `finally { await runtime.close() }` | Stops the model, also after an error. Without it, your program never ends |

**What runs:** the first `send` starts a separate Python process that loads the model into
memory. That takes a few seconds. Later messages use the same process and begin at once.

### Try it without a model

With `fake: true`, no model is loaded, and agents only repeat what they receive. This is good
for building the rest of your program, and for tests:

```js fake.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime({ fake: true });
const chat = runtime.chat({ model: 'any-name' });
console.log(await chat.send('Hello'));
await runtime.close();
```

```text Output
You said: Hello
```

### Show that a model is loading

```js loading.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime({
  onLoading: ({ model, target }) => console.log(`Loading ${model} on ${target} ...`),
  onWarning: (message) => console.warn(`Careful: ${message}`),
});
try {
  const chat = runtime.chat({ model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit' });
  console.log(await chat.send('Say hello in French.'));
} finally {
  await runtime.close();
}
```

| Argument | Meaning |
|---|---|
| `onLoading({ model, target })` | A function that Orcasm calls before it loads a model. `target` is `'metal-gpu'` or `'ane-coreml'` |
| `onWarning(message)` | A function that is called with problems that do not stop anything. Default: `console.warn` |

```text Output
Loading mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit on metal-gpu ...
Bonjour !
```

### Handle errors

When something goes wrong, `await` throws an error whose message says what to do:

```js errors.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({ model: 'mlx-community/not-downloaded' });
  console.log(await chat.send('Hello'));
} catch (error) {
  console.error(`It did not work: ${error.message}`);
} finally {
  await runtime.close();
}
```

```text Output
It did not work: assistant: The model mlx-community/not-downloaded is not on this Mac. Download it with: npx orcasm setup --model mlx-community/not-downloaded
```

`try` runs the work, `catch` runs only after an error, and `finally` always runs last.
"assistant" is the name of the agent that failed. In a team, it tells you which one.

## Chat with an agent

`npx orcasm init chat` puts a small program into your folder to start from. There are four:
`chat`, `media`, `tools` and `team`. This is the smallest chat that remembers:

```js cook.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'You are a friendly cook. Answer in one or two sentences.',
  });

  await chat.send('I have eggs and rice.');
  const answer = await chat.send('What can I make with them?'); // remembers the eggs
  console.log(answer);
} finally {
  await runtime.close();
}
```

```text Output
You can make scrambled eggs with rice, a classic breakfast dish.
```

**What runs:** two questions, one after the other. The second one is sent together with the
first question and its answer, so the agent knows what "them" means.

**Settings of the agent**, the first argument of `runtime.chat`. Only `model` is required:

| Setting | Example | Meaning |
|---|---|---|
| `model` | `'mlx-community/...'` | A Hugging Face model that is on this Mac, or a local folder |
| `instructions` | `'You are a cook.'` | The agent's job. It sees this before every message |
| `modalities` | `['image']` | Lets it see and hear, see [below](#images-recordings-and-videos) |
| `tools` | `[weather]` | Gives it functions of yours, see [Tools](#tools) |
| `capabilities` | `{ fsRead: ['./notes'] }` | What it may touch, see [What agents may do](#what-agents-may-do) |
| `engine` | `'ane-coreml'` | Which part of the chip. Default: the one that the model was made for |
| `resources` | `new MemoryBudget({ ... })` | How long the chat can get. Default: 8192 tokens |

**Three ways to ask**

| | |
|---|---|
| `await chat.send(text)` | Multi-turn: the agent knows the chat so far, and remembers this |
| `for await (const piece of chat.stream(text))` | Like `send`, but shows the answer while it is written |
| `await chat.ask(text)` | Single-turn: a question on its own, which is not remembered |

### Show the answer while it is written

```js stream.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({ model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit' });
  for await (const piece of chat.stream('Tell me a story about an orca, in three sentences.')) {
    process.stdout.write(piece); // like console.log, but without a new line
  }
  console.log();
} finally {
  await runtime.close();
}
```

`chat.stream` gives you the answer piece by piece, about a word at a time. The loop runs once
for each piece, and ends when the answer is complete. Leaving it early with `break` stops the
model.

If a function suits you better than a loop, give one to `send`:

```js
const answer = await chat.send('Tell me a story', {
  onText: (piece) => process.stdout.write(piece),
});
```

### Ask questions that are not remembered

```js ask.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'Translate into French. Write only the translation.',
  });
  const words = ['bread', 'cheese', 'apple'];
  const translations = await Promise.all(words.map((word) => chat.ask(word)));
  words.forEach((word, i) => console.log(`${word}: ${translations[i]}`));
} finally {
  await runtime.close();
}
```

```text Output
bread: pain
cheese: fromage
apple: pomme
```

**What runs:** `words.map` starts one question per word, and `Promise.all` waits for all of
them. The model works on them at the same time. That is only possible with `ask`: `send` has
to wait for the last answer, because each answer becomes part of the chat.

### Stop an answer

```js stop.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({ model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit' });
  await chat.send('Hello'); // loads the model
  try {
    await chat.send('Count from 1 to 5000.', { signal: AbortSignal.timeout(2000) });
  } catch (error) {
    console.log(error.message);
  }
  console.log(`Remembered: ${chat.history.length} exchange`);
} finally {
  await runtime.close();
}
```

```text Output
The answer was stopped
Remembered: 1 exchange
```

`signal` is Node's usual way to stop things. `AbortSignal.timeout(2000)` stops after 2000
milliseconds. For a "Stop" button, make a `new AbortController()`, pass its `signal`, and call
its `abort()`. An answer that fails or is stopped is not remembered.

### Save a chat and continue it later

A `ChatHistory` can outlive your program. Run this one twice:

```js remember.mjs
import { ChatHistory, SiliconRuntime } from 'orcasm';

const file = 'chats/anna.json';
const history = await ChatHistory.load(file); // empty the first time
const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat(
    { model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit' },
    { history },
  );
  if (history.length === 0) await chat.send('My name is Anna.');
  console.log(await chat.send('What is my name?'));
  await history.save(file); // a file that only you can read
} finally {
  await runtime.close();
}
```

**What runs:** the first time, `load` finds no file and returns an empty history. The second
time, the agent already knows the name, because the chat continues.

`runtime.chat` takes two arguments: **who** answers, and **how** the chat runs. `history`
belongs to the second one. So do `folder`, `onEvent` and the other
[options of a run](reference.md#options-of-runtimerun).

If a chat becomes too long for the model, the agent forgets the oldest part, but the history
keeps everything. It also contains what agents read and saw, so treat saved files as private.

### Undo, copy and show a chat

```js history.mjs
import { ChatHistory } from 'orcasm';

const history = new ChatHistory();
history.add('What is 2 + 2?', '4');
history.add('And 3 + 3?', '7');

const wrong = history.undo(); // forgets the last exchange, and returns it
console.log(`Forgot: ${wrong.prompt} ${wrong.answer}`);

const other = history.copy(); // continue in two ways
other.add('And 3 + 3?', '6');
console.log(history.length, other.length);

for (const { role, content } of other.messages) console.log(`${role}: ${content}`);

const text = JSON.stringify(other); // for a database
const same = ChatHistory.fromJSON(JSON.parse(text));
console.log(same.length);
```

```text Output
Forgot: And 3 + 3? 7
1 2
user: What is 2 + 2?
assistant: 4
user: And 3 + 3?
assistant: 6
2
```

This needs no model: a history is only data. During a chat, use `chat.history`.

### Teach an agent with examples

Small models follow examples better than long instructions. `add` puts an exchange into the
history as if it had happened:

```js examples.mjs
import { ChatHistory, SiliconRuntime } from 'orcasm';

const examples = new ChatHistory()
  .add('The package arrived broken!', 'complaint')
  .add('Do you ship to Spain?', 'question')
  .add('Great service, thank you.', 'praise');

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat(
    {
      model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
      instructions: 'Sort messages from customers. Answer with one word: complaint, question or praise.',
    },
    { history: examples },
  );
  console.log(await chat.send('When do you open on Sunday?'));
} finally {
  await runtime.close();
}
```

```text Output
question
```

`add(question, answer)` returns the history again, so you can write several in a row. Use
`send` or `stream` here: `ask` ignores the history, and with it the examples.

### Chat about your files

```bash
mkdir -p notes
echo "Buy milk. Call Tom on Friday." > notes/todo.txt
```

```js files.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'Answer in one sentence.',
    capabilities: { fsRead: ['./notes'] }, // it may read this folder, nothing else
  });
  console.log(await chat.send('Read notes/todo.txt. Who should I call, and when?'));
} finally {
  await runtime.close();
}
```

```text Output
Buy milk. Call Tom on Friday.
```

**What runs:** the message names a file that the agent may read, so Orcasm opens it, in a
sandbox, and shows it to the agent. Always name the files in the message. Small models often do
not look for them on their own when you only say "look into the folder".

### Images, recordings and videos

```bash
npx orcasm setup --media   # a model that sees, and one that listens
```

#### Look at a picture

```js picture.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen3-VL-2B-Instruct-4bit', // "VL" models can see
    modalities: ['image'],
  });
  console.log(await chat.send('What is in this picture?', { attachments: ['photo.jpg'] }));
  console.log(await chat.send('Which colours do you see?')); // it still sees the picture
} finally {
  await runtime.close();
}
```

| Argument | Meaning |
|---|---|
| `modalities: ['image']` | What the agent can take in: any of `'image'`, `'audio'` and `'video'` |
| `attachments: ['photo.jpg']` | Paths of files for this message, from anywhere on this Mac |

`modalities` is all that an agent needs, no `capabilities`. It may then open what you attach,
and media files of those kinds in the project folder, when a message mentions them. Every
other file stays closed, also hidden ones and links that lead out of the project.

#### Summarise a recording

```js recording.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit', // any model works
    modalities: ['audio'],
    instructions: 'Answer in short sentences.',
  });
  console.log(await chat.send('Summarise this meeting.', { attachments: ['meeting.m4a'] }));
} finally {
  await runtime.close();
}
```

**What runs:** first Whisper, a model that listens, writes down what is said, with times. Then
your model reads that text. To use another Whisper, download it and name it:

```js
const chat = runtime.chat({
  model,
  modalities: ['audio'],
  transcriber: 'mlx-community/whisper-large-v3-turbo-asr-4bit',
});
```

#### Ask about a video

```js video.mjs
import { SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen3-VL-2B-Instruct-4bit',
    modalities: ['image', 'audio', 'video'],
  });
  console.log(await chat.send('What happens in this video?', { attachments: ['clip.mp4'] }));
} finally {
  await runtime.close();
}
```

**What runs:** Orcasm takes up to 8 pictures from the video, writes down what is said, and
gives both to the model.

#### Media for a team

Teams take `attachments` in `runtime.run`. Every agent with the right `modalities` receives
them with its first message:

```js
await runtime.run(team, {
  prompt: 'Write a caption for this photo',
  attachments: ['/Users/anna/Pictures/beach.heic'],
});
```

#### What to know about media

- **Images** need a model that can see, on the GPU. They are made smaller first (1024 pixels).
- **Recordings** work with every model, also on the Neural Engine. Music and noises are lost.
- **Videos** become up to 8 pictures, and what is said. Short events in between are missed.
- An image takes about 1000 tokens of the context, a video up to about 1500 and its text.
- Orcasm opens files. It does not use the microphone or the camera. For those, macOS always
  asks the user, and no library can change that.

### Tools

A tool is a function of yours that an agent may call. This one looks something up:

```js orders.mjs
import { defineTool, SiliconRuntime } from 'orcasm';

const orders = { 1001: 'shipped on Monday', 1002: 'waiting for payment' };

const orderStatus = defineTool({
  name: 'order-status',
  description: 'to look up where an order is',
  input: 'the order number',
  readOnly: true,
  run: (input) => orders[input] ?? `There is no order ${input}`,
});

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'You help customers of a small shop.',
    tools: [orderStatus],
  });
  console.log(await chat.send('Where is my order 1001?'));
} finally {
  await runtime.close();
}
```

```text Output
shipped on Monday
```

| Argument | Meaning |
|---|---|
| `name` | What the agent calls it: lowercase letters, digits and dashes |
| `description` | Tells the model when to use it. Begin with "to ..." |
| `input` | Tells the model what to write. Leave it out if the tool needs nothing |
| `readOnly` | `true` if it only looks things up. Default: `false` |
| `run(input)` | Your code. `input` is text from the model, and what you return is told to the agent |

**What runs:** the model answers with a request to use `order-status` with `1001`. Orcasm calls
your `run`, tells the model the result, and the model writes the final answer. Small models often
just repeat the result, as here.

#### A tool that waits for something

`run` can be `async`, for example to call a server or a database:

```js
const weather = defineTool({
  name: 'weather',
  description: 'to get the weather in a city',
  input: 'the city',
  readOnly: true,
  run: async (city, { signal }) => {
    const url = `https://example.com/weather?city=${encodeURIComponent(city)}`;
    const response = await fetch(url, { signal }); // stops when the run is stopped
    if (!response.ok) throw new Error(`No weather for ${city}`); // the agent is told this
    return (await response.json()).summary;
  },
});
```

The second argument of `run` tells you more: `signal` is aborted when the run is stopped,
`folder` is the project folder, and `agent` is the name of the agent. If `run` throws, the
agent is told why, and can try something else.

#### A tool that changes something

```js notebook.mjs
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineTool, SiliconRuntime } from 'orcasm';

const addNote = defineTool({
  name: 'add-note',
  description: 'to save a note for the user',
  input: 'the note',
  // no readOnly: it changes something
  async run(input, { folder }) {
    const note = input.trim();
    if (note === '' || note.length > 500) throw new Error('A note has 1 to 500 characters');
    await appendFile(join(folder, 'notes.txt'), `${note}\n`);
    return 'The note was saved.';
  },
});

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat(
    { model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit', tools: [addNote] },
    {
      onEvent: (event) => {
        if (event.type === 'action') console.log(`[${event.target}: ${event.input}]`);
      },
    },
  );
  console.log(await chat.send('Save a note: water the plants on Sunday.'));
} finally {
  await runtime.close();
}
```

```text Output
[add-note: water the plants on Sunday]
The note was saved.
```

`onEvent` is called with everything that happens. Here it prints each use of a tool, so you see
whether the agent really used it. Small models sometimes only claim that they did.

#### Tools that macOS has built in

```js speak.mjs
import { apple, SiliconRuntime } from 'orcasm';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat({
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    tools: [apple.speak], // an agent has only the tools that you list
  });
  await chat.send('Say "Dinner is ready" out loud.');
} finally {
  await runtime.close();
}
```

| Tool | Does |
|---|---|
| `apple.readText` | reads the text in an image, such as a scan. Works with every model |
| `apple.describeImage` | names what an image shows, counts faces, reads barcodes and QR codes |
| `apple.findFiles` | searches the project folder by name, and with Spotlight by content |
| `apple.speak` | says something out loud |
| `apple.notify` | shows a notification |
| `apple.readClipboard`, `apple.writeClipboard` | reads or replaces what you copied |
| `apple.shortcut(name, options)` | runs one shortcut of yours, see below |

#### Use Reminders, Calendar, Notes and Home

Make a shortcut in the Shortcuts app of macOS, and give it to the agent:

```js
const addReminder = apple.shortcut('Add reminder', {
  description: 'to remind the user of something',
  input: 'what to remember',
});
const chat = runtime.chat({ model, tools: [addReminder] });
```

The first argument is the exact name in the Shortcuts app. The agent's text becomes the input
of the shortcut, and the shortcut's output is told to the agent. It can run only this one.

#### What to know about tools

- Tools are part of your program. They have **all of your permissions and no sandbox**, so
  check the input like that of a stranger.
- Uses of tools that are not `readOnly` are listed at the next `HumanGateNode`. It comes after
  the fact: put what must not happen without you behind a gate instead.
- Small models choose badly between many tools. In our tests, two models of about 2B picked
  the right one of six in 12 of 16 cases. Give them one or two, or use a larger model.
  They may also answer without using a tool at all, and make something up.

## Describe a team of agents

A team is a graph: **nodes** do something, and **connections** say who gets the result. Save
this as `team.mjs`:

```js team.mjs
import { AgentNode, defineGraph, MemoryBudget } from 'orcasm';

const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });

export const team = defineGraph('my-team', (g) => {
  // The nodes: two agents
  const planner = new AgentNode('planner', {
    engine: 'metal-gpu',
    model,
    resources,
    instructions: 'Plan the task in at most three short steps. Do not do it yourself.',
  });
  const writer = new AgentNode('writer', {
    engine: 'metal-gpu',
    model,
    resources,
    instructions: 'Follow the plan, and write the result.',
  });

  // The connection: the planner's answer goes to the writer
  g.connect(planner).to(writer).via('IPC_CONTROL');
});
```

**What each part does**

| Code | Does |
|---|---|
| `new MemoryBudget({ ... })` | Limits how much an agent can keep in mind. A word is one to two tokens |
| `defineGraph('my-team', (g) => { ... })` | Creates the team. Orcasm calls your function once, with a builder `g` |
| `new AgentNode('planner', { ... })` | An agent with a unique name, and its settings |
| `g.connect(a).to(b).via(channel)` | Sends everything that `a` writes to `b`. The channel says what kind of message it is |
| `export const team` | Lets other files, and `npx orcasm dev`, use the team |

**What runs:** nothing yet. This file only describes the team. In a run, the task goes to the
first node, here `planner`.

```bash
npx orcasm doctor team.mjs   # does this Mac have the models and the memory?
npx orcasm dev team.mjs      # run it, and watch it in the browser
```

### Ask a person before the work goes on

A `HumanGateNode` stops the team until you say yes:

```js team-with-gate.mjs
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

const settings = {
  engine: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 }),
};

export const team = defineGraph('with-approval', (g) => {
  const planner = new AgentNode('planner', { ...settings, instructions: 'Plan the task in three steps.' });
  const review = new HumanGateNode('review', { message: 'Is this plan good?' });
  const writer = new AgentNode('writer', { ...settings, instructions: 'Follow the plan.' });

  g.connect(planner).to(review).via('HUMAN_CHECKPOINT'); // the only way into a gate
  g.connect(review).to(writer).via('IPC_CONTROL');
});
```

**What runs:** `planner` writes a plan, then everything waits. After a yes, `writer` receives
the plan. After a no, `writer` receives nothing, and the run ends with the reason `rejected`.

`...settings` copies the shared settings into each agent, so that you write them only once.

### Run a command after the approval

A gate can also run a command, for example your tests, and pass its output on:

```js team-with-tests.mjs
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

const settings = {
  engine: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  resources: new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 }),
};

export const team = defineGraph('fix-and-test', (g) => {
  const fixer = new AgentNode('fixer', {
    ...settings,
    instructions: 'You are a programmer who fixes bugs in files.',
    capabilities: { fsRead: ['./src'], fsWrite: ['./src'] }, // the rest is denied
  });
  const review = new HumanGateNode('review', {
    message: 'Keep this change and run the tests?',
    command: 'npm test',
  });
  const reporter = new AgentNode('reporter', {
    ...settings,
    instructions: 'Say in one sentence whether the tests passed.',
  });

  g.connect(fixer).to(review).via('HUMAN_CHECKPOINT');
  g.connect(review).to(reporter).via('EXEC_STDOUT_PIPE'); // the output of the command
});
```

**What runs:** `fixer` changes files in `./src`. You see the changes and the command. After a
yes, `npm test` runs in the project folder, and `reporter` receives what it printed. The
command has **all of your permissions**, so read the changes first.

### Give one result to several agents

Connect a node more than once, and each of the others receives a copy:

```js
g.connect(writer).to(translator).via('IPC_CONTROL');
g.connect(writer).to(critic).via('IPC_CONTROL');
```

Both then work at the same time.

### Let agents improve their work in a loop

```js loop.mjs
import { AgentNode, defineGraph, MemoryBudget, SiliconRuntime } from 'orcasm';

const settings = {
  engine: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 }),
};

const team = defineGraph('improve', (g) => {
  const writer = new AgentNode('writer', { ...settings, instructions: 'Write one slogan. Use the advice, if there is any.' });
  const critic = new AgentNode('critic', { ...settings, instructions: 'Give one short piece of advice for this slogan.' });
  g.connect(writer).to(critic).via('IPC_CONTROL');
  g.connect(critic).to(writer).via('DIAGNOSTIC_REPORT'); // and back again
});

const runtime = new SiliconRuntime();
try {
  const { reason, turns } = await runtime.run(team, { prompt: 'A bakery by the sea', maxTurns: 5 });
  console.log(reason); // turn-limit
  for (const { node, text } of turns) console.log(`${node}: ${text}`);
} finally {
  await runtime.close();
}
```

**What runs:** writer, critic, writer, critic, writer. A loop never ends by itself, so
`maxTurns` ends it. An odd number lets the writer have the last word.

### Mistakes are found early

`defineGraph` checks the team before anything runs, and says what is wrong:

```js mistake.mjs
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';

const writer = new AgentNode('writer', {
  engine: 'metal-gpu',
  model: 'any-model',
  resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 }),
});
const review = new HumanGateNode('review', { message: 'Good?' });

try {
  defineGraph('my-team', (g) => {
    g.connect(writer).to(review).via('IPC_CONTROL'); // the wrong channel for a gate
  });
} catch (error) {
  console.log(error.message);
}
```

```text Output
Graph "my-team": writer → review: HUMAN_CHECKPOINT and human gates belong together: use it to enter a gate, and only then
```

### Run a team from your own code

This runs the team from `team-with-gate.mjs` above, and asks you in the terminal:

```js run.mjs
import { approveInTerminal, SiliconRuntime } from 'orcasm';
import { team } from './team-with-gate.mjs';

const runtime = new SiliconRuntime();
try {
  const { reason, turns } = await runtime.run(team, {
    prompt: 'Write a birthday greeting for Tom',
    onApproval: approveInTerminal,
  });
  console.log(`Ended: ${reason}`);
  for (const { node, text } of turns) console.log(`\n--- ${node}\n${text}`);
} finally {
  await runtime.close();
}
```

`runtime.run` takes the team, and an object with options:

| Argument | Meaning |
|---|---|
| `prompt` | The task, which the first node receives |
| `onApproval` | Who decides at a gate. `approveInTerminal` shows everything and waits for `y` or `n` |

It returns an object with two fields. `turns` lists what each node wrote, in order. `reason`
is `complete` if all work was done. The other
[reasons](reference.md#options-of-runtimerun) are `rejected`, `turn-limit` and `cancelled`.

Models stay loaded between runs, so a second `runtime.run` starts at once.

#### Decide with your own code

`onApproval` can be any function. Only `true` means yes:

```js approve.mjs
import { createInterface } from 'node:readline/promises';
import { SiliconRuntime } from 'orcasm';
import { team } from './team-with-gate.mjs';

async function askMe(request) {
  console.log(`${request.gate}: ${request.message}`);
  console.log(`${request.from} says: ${request.text}`);
  for (const { path, before } of request.changes) {
    console.log(`${before === null ? 'New file' : 'Changed'}: ${path}`);
  }
  if (request.command !== null) console.log(`A yes runs: ${request.command}`);
  for (const warning of request.warnings) console.log(`Careful: ${warning}`);

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question('Go on? (y/n) ');
  terminal.close();
  return answer === 'y';
}

const runtime = new SiliconRuntime();
try {
  const { reason } = await runtime.run(team, { prompt: 'Plan a picnic', onApproval: askMe });
  console.log(`Ended: ${reason}`);
} finally {
  await runtime.close();
}
```

Your function receives everything a person needs to decide, see
[Approval requests](reference.md#approval-requests). It can take as long as it wants: the team
waits. Always show the changes and the command, because a yes can run code on your Mac.

#### Follow what happens

```js follow.mjs
import { SiliconRuntime } from 'orcasm';
import { team } from './team.mjs';

function show(event) {
  const seconds = (event.at / 1000).toFixed(1);
  if (event.type === 'state') console.log(`${seconds}s  ${event.node} is ${event.state}`);
  if (event.type === 'message') console.log(`${seconds}s  ${event.from} → ${event.to}`);
  if (event.type === 'action') console.log(`${seconds}s  ${event.node}: ${event.action} ${event.target}`);
  if (event.type === 'end') console.log(`${seconds}s  ended: ${event.reason}`);
}

const runtime = new SiliconRuntime();
try {
  await runtime.run(team, { prompt: 'Write a haiku about rain', onEvent: show });
} finally {
  await runtime.close();
}
```

```text Output
0.0s  planner is QUEUED
0.0s  planner is RUNNING
0.3s  planner is DONE
0.3s  planner → writer
0.3s  writer is QUEUED
0.3s  writer is RUNNING
0.6s  writer is DONE
0.6s  ended: complete
```

`onEvent` is called for everything that happens, in order. `event.type` says what it is, and
`event.at` when, in milliseconds since the start. To print the words themselves while agents
write, use the type `token`:

```js
onEvent: (event) => {
  if (event.type === 'token') process.stdout.write(event.text);
}
```

[All types of events](reference.md#events) are in the reference.

#### Choose the folder, and set limits

```js limits.mjs
import { SiliconRuntime } from 'orcasm';
import { team } from './team.mjs';

const runtime = new SiliconRuntime();
try {
  const { reason } = await runtime.run(team, {
    prompt: 'Describe the sea in one sentence',
    folder: '.', // agents work here
    protect: ['team.mjs'], // no agent may change this file
    maxTurns: 4, // at most four turns of all nodes together
    maxStepsPerTurn: 3, // files, tools or commands per turn
    maxTokensPerTurn: 200, // the length of an answer
    signal: AbortSignal.timeout(60_000), // give up after a minute
  });
  console.log(reason);
} finally {
  await runtime.close();
}
```

Agents work in the current folder, or in `folder`. They can never change your main script, nor
any file in `protect`: add the files that define your team. When `signal` stops a run, it does
not throw, but returns the reason `cancelled`.

#### Chat with a team

`runtime.chat` also takes an `AgentNode` or a whole team. Every agent then remembers its own
part of the chat:

```js team-chat.mjs
import { SiliconRuntime } from 'orcasm';
import { team } from './team.mjs';

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat(team);
  console.log(await chat.send('Write a slogan for a bakery'));
  console.log(await chat.send('Make it shorter'));
} finally {
  await runtime.close();
}
```

`send` returns what the last agent of the team wrote. If the team has a gate, add
`{ onApproval: approveInTerminal }` as the second argument of `runtime.chat`.

#### More examples

These are part of the source and need a [development setup](../README.md#development):

| Example | Shows |
|---|---|
| `node examples/run-team.js` | agents that pass text to each other |
| `node examples/fix-bug.js` | agents that fix a file, a review by you, then the tests |
| `node examples/two-engines.js` | two models, on the GPU and on the Neural Engine |
| `node examples/my-app/server.js` | a small app with the components of `orcasm/ui` |
| `node examples/batch.js` | four agents, one by one and all together |

### Several agents at once

Agents that do not wait for each other work at the same time. One way is a team in which one
node feeds several others:

```js parallel.mjs
import { AgentNode, defineGraph, MemoryBudget, SiliconRuntime } from 'orcasm';

const settings = {
  engine: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  resources: new MemoryBudget({ maxContextTokens: 2048, softCapMB: 128 }),
};

const team = defineGraph('translate', (g) => {
  const writer = new AgentNode('writer', { ...settings, instructions: 'Write one short sentence.' });
  for (const language of ['French', 'Spanish', 'German']) {
    const translator = new AgentNode(language.toLowerCase(), {
      ...settings,
      instructions: `Translate into ${language}. Write only the translation.`,
      priority: language === 'French' ? 'critical' : 'interactive', // French goes first
    });
    g.connect(writer).to(translator).via('IPC_CONTROL');
  }
});

const runtime = new SiliconRuntime();
try {
  const { turns } = await runtime.run(team, { prompt: 'A greeting for guests of a hotel' });
  for (const { node, text } of turns) console.log(`${node}: ${text}`);
} finally {
  await runtime.close();
}
```

```text Output
writer: Welcome to our hotel!
french: Bienvenue à notre hôtel !
german: Willkommen zu unserem Hotel!
spanish: Bienvenido a nuestro hotel!
```

**What runs:** first `writer`, then the translators. The loop creates one agent per language
and connects each to `writer`. All four use the same model, which is loaded only once.

`priority` says who goes first when several want to run: `'critical'`, `'interactive'` (the
default) or `'background'`.

Equally urgent agents produce their tokens together. On an M3 with a 1.5B model, four
agents finished about 2.8 times sooner than one by one, while each of them wrote more
slowly than alone. Answers can differ slightly from those of an agent that runs alone,
because the calculations are rounded differently.

### Use the Neural Engine

The Neural Engine is a separate part of the chip for running models. It suits small helpers
that work next to a larger model on the GPU, and it needs models that were converted for it:

```bash
npx orcasm setup --neural-engine
```

```js neural-engine.mjs
import { AgentNode, MemoryBudget, SiliconRuntime } from 'orcasm';

const helper = new AgentNode('helper', {
  engine: 'ane-coreml', // the Neural Engine
  model: 'anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5',
  instructions: 'Answer in one short sentence.',
  resources: new MemoryBudget({ maxContextTokens: 2048, softCapMB: 64 }),
});

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat(helper);
  console.log(await chat.send('What is an orca?'));
} finally {
  await runtime.close();
}
```

```text Output
An orca is a large, apex predator of the ocean, belonging to the family Orcidae.
```

**What is different:** only `engine` and `model`. `maxContextTokens` should not be larger than
what the model was converted for, here 2048 (`ctx2048` in its name).

- It runs models from [ANEMLL](https://huggingface.co/anemll) that are one file
  ("monolithic") with the functions `infer` and `prefill`. Tested with the one above.
- The first start takes a few minutes, because macOS prepares the model for your chip.
  Later starts take seconds.
- It writes one answer at a time. Several agents on it take turns.
- Working together helps, but is not free, because both share the memory. On an M3 on
  battery, a 1.5B model on the GPU wrote about 26 tokens per second alone, and this one
  about 39. At the same time, they wrote about 24 and 22.

### Several models in one team

Each agent names its own `engine` and `model`:

```js two-models.mjs
import { AgentNode, defineGraph, MemoryBudget, SiliconRuntime } from 'orcasm';

const team = defineGraph('two-models', (g) => {
  const writer = new AgentNode('writer', {
    engine: 'metal-gpu', // the larger model, on the GPU
    model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
    instructions: 'Write two sentences about the topic.',
    resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 }),
  });
  const titler = new AgentNode('titler', {
    engine: 'ane-coreml', // the small one, on the Neural Engine
    model: 'anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5',
    instructions: 'Write a title for this text. Only the title.',
    resources: new MemoryBudget({ maxContextTokens: 2048, softCapMB: 64 }),
  });
  g.connect(writer).to(titler).via('IPC_CONTROL');
});

const runtime = new SiliconRuntime({ onLoading: ({ model, target }) => console.log(`${target}: ${model}`) });
try {
  await runtime.initialize(team); // load both models now, instead of in the first run
  const { turns } = await runtime.run(team, { prompt: 'Why do orcas live in families?' });
  for (const { node, text } of turns) console.log(`${node}: ${text}`);
} finally {
  await runtime.close();
}
```

`runtime.initialize(team)` is optional. It loads the models before the first task, so that the
first answer comes quickly.

Agents with the same model share it. Models on the GPU take turns with each other, while the
GPU and the Neural Engine work at the same time. All models of a team are in memory for as
long as it runs, and you are warned if they probably do not fit.

### Watch and control a team in the browser

```bash
npx orcasm dev team.mjs              # a file that exports one graph
npx orcasm dev team.mjs --fake       # the same, without a model
npx orcasm dev team.mjs --port 7071  # on another port
```

```text Output
Ready. Press Ctrl+C to stop.

  Open     http://127.0.0.1:7070/#...
  Folder   /Users/anna/my-project
```

**What runs:** Orcasm imports `team.mjs`, takes the graph that it exports, and starts a web
page that only this Mac can open. Agents work in the folder where you start this.

Open the link from the terminal to give the team a task, and approve or reject what a
`HumanGateNode` asks. The scene shows agents as towers, human gates as a person at a barrier,
and the files, commands and network that each agent may use as small stations. Select one to
see its settings, input, output and measurements. The slider at the bottom takes you back to
any moment of the run.

An agent also shows **the chip**, with the part that it runs on lit up:

![The details of an agent: a drawing of the chip with half of the GPU lit up, and bars for the memory of its context and its model](images/chip.png)

| Line | What it means |
| --- | --- |
| **GPU** or **Neural Engine** | Its share at this moment. 100% if it runs alone, 50% if two agents run there together. After the run: the average over the whole run |
| **Memory for its context** | What the agent has read and written so far, compared with its `softCapMB`. 0 while it is saved on disk |
| **Memory for its model** | About the size of the model, compared with all memory of your Mac. Agents with the same model share it |

The shares are calculated from when each agent ran, because macOS does not report the use of the
GPU for each agent. Other apps are not counted. With `--fake` there is no model to show.

Move the scene by dragging it. Zoom with two fingers on the trackpad, with Ctrl and the mouse
wheel, or with `+` and `−`. `Fit` or a double click on the floor shows everything again.

Keep the link to yourself: whoever has it can approve commands on your Mac.

#### Record runs and replay them

```bash
npx orcasm dev team.mjs --record runs                  # saves each run in the folder "runs"
npx orcasm dev team.mjs --record runs --include-text   # also what agents read and wrote
npx orcasm replay runs/<file>                          # shows it again, runs nothing
```

Prompts, answers, commands and file contents are left out unless you add `--include-text`;
names of agents and files are always included.

### Show a team in your own app

`orcasm/ui` contains the parts of that page as Web Components: your own HTML tags. They work in
plain HTML and with frameworks, for example in a Tauri or Electron app. Three pieces work
together.

**1. The page** has the tags, and a script:

```html
<orcasm-topology-canvas style="height: 400px"></orcasm-topology-canvas>
<orcasm-human-gate-card></orcasm-human-gate-card>
<orcasm-stream-thread node="writer"></orcasm-stream-thread>
<script type="module" src="page.js"></script>
```

**2. The script in the browser** gives them their data. All components can share one store:

```js
import { TeamStore } from 'orcasm/ui';

const store = new TeamStore(graph); // from describeGraph(team), see below
for (const element of document.querySelectorAll('orcasm-topology-canvas, orcasm-human-gate-card, orcasm-stream-thread')) {
  element.store = store;
}

// Call this with every event that your server sends
export function receive(event) {
  store.add(event);
}

document.addEventListener('orcasm-decide', ({ detail }) => {
  sendToServer({ id: detail.id, approved: detail.approved }); // your own function
});
document.addEventListener('orcasm-select', ({ detail }) => {
  console.log(`Selected: ${detail.id}`);
});
```

**3. Your server** runs the team, and passes everything on:

```js
import { describeGraph, SiliconRuntime } from 'orcasm';
import { team } from './team.mjs';

const runtime = new SiliconRuntime();
const waiting = new Map(); // the open questions

sendToBrowser(describeGraph(team)); // the team as plain data, for new TeamStore(...)

await runtime.run(team, {
  prompt: 'Write a haiku about rain',
  onEvent: (event) => sendToBrowser(event), // your own function
  onApproval: (request, id) => new Promise((resolve) => waiting.set(id, resolve)),
});

// Call this when the browser sends a decision
function decide({ id, approved }) {
  waiting.get(id)?.(approved); // the team goes on
  waiting.delete(id);
}
```

`onApproval` returns a promise that stays open until `decide` is called with the same `id`. So
the team waits for as long as the person needs.

How events and decisions travel between the two is up to you, for example with a WebSocket.
[examples/my-app](../examples/my-app/server.js) is a complete app in about 100 lines. Protect
that connection: whoever can send a decision can approve commands on your Mac.

| Element | Shows |
|---|---|
| `<orcasm-topology-canvas>` | the scene. Sends `orcasm-select` with `{ id }` |
| `<orcasm-human-gate-card>` | what waits for approval. Sends `orcasm-decide` with `{ id, approved }` |
| `<orcasm-stream-thread>` | the conversation, or that of one agent with `node="writer"` |
| `<orcasm-hardware-hud>` | what the GPU and the Neural Engine do for the team |
| `<orcasm-permission-matrix>` | who may read, change and run what |

Change the colours with CSS:

```css
orcasm-hardware-hud {
  --accent: orange;
}
```

### What agents may do

An agent can use only what its `capabilities` list. Without them, it can only write text.
macOS enforces this with a sandbox (`sandbox-exec`), so it also holds for links and for
programs that an agent starts.

```js
// Only reads
const reader = new AgentNode('reader', {
  engine: 'metal-gpu',
  model,
  resources,
  capabilities: { fsRead: ['./docs', './README.md'] },
});

// Reads everything in src, but changes only one folder in it
const translator = new AgentNode('translator', {
  engine: 'metal-gpu',
  model,
  resources,
  capabilities: { fsRead: ['./src'], fsWrite: ['./src/translations'] },
});

// Also starts programs, which may use the network
const installer = new AgentNode('installer', {
  engine: 'metal-gpu',
  model,
  resources,
  capabilities: {
    fsRead: ['.'],
    fsWrite: ['./build'],
    allowExec: true,
    allowNetwork: true,
  },
});
```

| Capability | Type | Allows |
|---|---|---|
| `fsRead` | list of paths | Reading these files, and folders with everything inside |
| `fsWrite` | list of paths | Changing and creating files there |
| `allowExec` | `true` or `false` | Starting programs, inside the same sandbox |
| `allowNetwork` | `true` or `false` | The network, for programs that it starts |

Paths are relative to the project folder: the `folder` of the run, or the current one. `.git`
folders, Orcasm's own programs and the file that defines the team are never writable.

#### See what an agent did

```js watch-files.mjs
import { AgentNode, MemoryBudget, SiliconRuntime } from 'orcasm';

const fixer = new AgentNode('fixer', {
  engine: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  resources: new MemoryBudget({ maxContextTokens: 8192, softCapMB: 512 }),
  instructions: 'You are a programmer who fixes bugs in files.',
  capabilities: { fsRead: ['./src'], fsWrite: ['./src'] },
});

const runtime = new SiliconRuntime();
try {
  const chat = runtime.chat(fixer, {
    onEvent: (event) => {
      if (event.type !== 'action') return;
      console.log(`${event.ok ? 'done' : 'failed'}: ${event.action} ${event.target}`);
    },
  });
  await chat.send('The function multiply in src/math.mjs adds instead of multiplying. Fix it.');
} finally {
  await runtime.close();
}
```

```text Output
done: read src/math.mjs
done: edit src/math.mjs
```

Try it in the folder that `npx orcasm init practice` creates. The events of type `action` show
what really happened, not what the agent says about it.

#### What to know about permissions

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

## Use it with OpenAI-compatible tools

Many programs can talk to OpenAI's API. This starts a server on your Mac that understands the
same requests, so those programs can use your local model instead:

```bash
npx orcasm serve
```

Then point the tool at this server:

| Setting | Value |
|---|---|
| Base URL | `http://127.0.0.1:8080/v1` |
| Model | `mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit` |
| API key | any text |

### From the terminal

```bash
curl http://127.0.0.1:8080/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit",
    "messages": [{ "role": "user", "content": "Say hello in French" }],
    "max_tokens": 50
  }'
```

The answer is JSON. The text is in `choices[0].message.content`:

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "model": "mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit",
  "choices": [
    {
      "index": 0,
      "message": { "role": "assistant", "content": "Bonjour !" },
      "finish_reason": "stop"
    }
  ],
  "usage": { "prompt_tokens": 33, "completion_tokens": 4, "total_tokens": 37 }
}
```

### From Python

```python
# pip install openai
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8080/v1", api_key="not-needed")

stream = client.chat.completions.create(
    model="mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit",
    messages=[
        {"role": "system", "content": "You are a friendly cook."},
        {"role": "user", "content": "What can I make with eggs and rice?"},
    ],
    temperature=0.7,
    stream=True,
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="", flush=True)
print()
```

`base_url` is what sends the requests to your Mac instead of to OpenAI. With `stream=True`, the
loop receives the answer piece by piece.

### From JavaScript

```js
// npm install openai
import OpenAI from 'openai';

const client = new OpenAI({ baseURL: 'http://127.0.0.1:8080/v1', apiKey: 'not-needed' });
const completion = await client.chat.completions.create({
  model: 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit',
  messages: [{ role: 'user', content: 'What is an orca?' }],
});
console.log(completion.choices[0].message.content);
```

In your own JavaScript programs, `runtime.chat` is simpler, and can do more.

### What is supported

`/v1/models` and `/v1/chat/completions` with text messages, streaming, and:

| Field | Meaning |
|---|---|
| `max_tokens` | The longest answer, in tokens |
| `temperature` | `0` always picks the likeliest word, higher values are more surprising |
| `top_p` | Leaves out unlikely words |
| `stop` | A text, or a list of texts, at which the answer ends |

Tool calling, images and JSON mode are not supported yet and return an error.

### Use another model

Only `setup` downloads models, nothing else in Orcasm does:

```bash
npx orcasm setup --model mlx-community/Qwen2.5-7B-Instruct-4bit   # download it
npx orcasm serve --model mlx-community/Qwen2.5-7B-Instruct-4bit   # and serve it
```
