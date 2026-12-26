import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { AgentNode, ChatHistory, defineGraph, defineTool, HumanGateNode, MemoryBudget, SiliconRuntime } from 'orcasm';
import { earlierMessages } from '../dist/chat/history.js';
import { Chat, toGraph } from '../dist/chat/chat.js';
import { hideTags, TagFilter } from '../dist/chat/hide-tags.js';
import { runWithEvents } from '../dist/runtime/run-with-events.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
after(() => rmSync(folder, { recursive: true }));
const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const agent = (name, config = {}) => new AgentNode(name, { engine: 'metal-gpu', model: 'm', resources, ...config });

/** A chat with an engine that answers with `answer(messages)`. */
function createChat(who, answer, options = {}) {
  const requests = [];
  const engine = {
    async *generate({ messages }, signal) {
      requests.push(structuredClone(messages));
      const text = await answer(messages, signal);
      for (const piece of text.match(/[\s\S]{1,3}/g) ?? []) yield { type: 'token', text: piece };
      yield { type: 'done', reason: signal.aborted ? 'cancelled' : 'stop', promptTokens: 1, completionTokens: 1 };
    },
  };
  const graph = toGraph(who);
  const chat = new Chat(graph, options, (run, memory) =>
    runWithEvents(graph, {
      ...run,
      ...memory,
      folder,
      scheduler: new Scheduler(engine),
      nextGateId: () => 1,
      onApproval: async () => true,
    }),
  );
  return { chat, requests };
}
const count = (messages) => `answer ${messages.filter(({ role }) => role === 'user').length}`;
const contents = (messages) => messages.map(({ content }) => content);

let runtime;
afterEach(() => runtime?.close());

test('needs only a model, and ask() stays apart from the conversation', async () => {
  runtime = new SiliconRuntime({ fake: true });
  const chat = runtime.chat({ model: 'any' });
  assert.equal(await chat.send('hi'), 'You said: hi');
  const answers = await Promise.all([chat.ask('one'), chat.ask('two'), chat.send('three')]);
  assert.deepEqual(answers, ['You said: one', 'You said: two', 'You said: three']);
  assert.deepEqual(contents(chat.history.messages), ['hi', 'You said: hi', 'three', 'You said: three']);
  assert.throws(() => runtime.chat({ model: 'any' }, { history: [] }), /ChatHistory/);
});

test('multi-turn sends everything again, single-turn nothing', async () => {
  const { chat, requests } = createChat({ model: 'm', instructions: 'Be kind' }, count);
  await chat.send('a');
  await chat.send('b');
  await chat.ask('c');
  assert.deepEqual(contents(requests[1]), ['Be kind', 'a', 'answer 1', 'b']);
  assert.deepEqual(contents(requests[2]), ['Be kind', 'c']);
  assert.equal(chat.history.length, 2);
  assert.equal(chat.history.undo().prompt, 'b');
  await chat.send('d');
  assert.deepEqual(contents(requests[3]), ['Be kind', 'a', 'answer 1', 'd']);
});

test('every agent of a team remembers its own part', async () => {
  const team = defineGraph('t', (g) => {
    const gate = new HumanGateNode('gate', { message: 'OK?' });
    g.connect(agent('a', { instructions: 'A' })).to(gate).via('HUMAN_CHECKPOINT');
    g.connect(gate).to(agent('b', { instructions: 'B' })).via('IPC_CONTROL');
  });
  const { chat, requests } = createChat(team, (messages) => `${messages[0].content}${messages.length}`);
  assert.equal(await chat.send('one'), 'B2');
  assert.equal(await chat.send('two'), 'B4');
  assert.deepEqual(contents(requests[2]), ['A', 'one', 'A2', 'two']);
  assert.deepEqual(contents(requests[3]), ['B', 'A2', 'B2', 'A4']);
});

test('steps with tools are remembered, but not shown', async () => {
  const time = defineTool({ name: 'time', description: 'to get the time', readOnly: true, run: () => 'noon' });
  const answers = ['I will look. <tool name="time"></tool>', 'It is a < b, noon.', 'Yes.'];
  const { chat, requests } = createChat({ model: 'm', tools: [time] }, () => answers.shift());
  const pieces = [];
  assert.equal(await chat.send('Time?', { onText: (text) => pieces.push(text) }), 'It is a < b, noon.');
  assert.equal(pieces.join(''), 'I will look. \n\nIt is a < b, noon.');
  await chat.send('Sure?');
  assert.match(contents(requests[2]).join('|'), /Time\?\|I will look.*<\/tool>\|Result of the tool "time":\nnoon\n.*without any tags\.\|It is/);
});

test('stream() gives the same text, and leaving early stops the answer', async () => {
  const { chat } = createChat({ model: 'm' }, count);
  const stream = chat.stream('a');
  let text = '';
  let step;
  while (!(step = await stream.next()).done) text += step.value;
  assert.deepEqual([text, step.value], ['answer 1', 'answer 1']);
  for await (const _ of chat.stream('b')) break;
  assert.equal(chat.history.length, 1, 'a stopped answer is not remembered');
  assert.equal(await chat.send('c'), 'answer 2');
});

test('failures reach the caller, and leave no trace', async () => {
  let broken = true;
  const { chat } = createChat({ model: 'm' }, (messages) => {
    if (broken) throw new Error('out of memory');
    return count(messages);
  });
  await assert.rejects(chat.send('a'), /out of memory/);
  await assert.rejects(async () => { for await (const _ of chat.stream('a')); }, /out of memory/);
  await assert.rejects(chat.send('a', { signal: AbortSignal.abort() }), /stopped/);
  broken = false;
  const first = chat.send('a');
  await assert.rejects(chat.send('b'), /Wait/);
  assert.equal(await first, 'answer 1');
});

test('a history can be saved, loaded, copied and prepared', async () => {
  const path = join(folder, 'chats', 'anna.json');
  assert.equal((await ChatHistory.load(path)).length, 0, 'no file yet');
  const history = new ChatHistory().add('2+2', '4').add('look', 'red', {
    assistant: [{ role: 'user', content: 'look', images: ['abc'] }, { role: 'assistant', content: 'red' }],
  });
  await history.save(path);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(folder, 'chats')), ['anna.json'], 'no temporary file stays');
  const loaded = await ChatHistory.load(path);
  assert.deepEqual(loaded.toJSON(), history.toJSON());
  const copy = loaded.copy();
  copy.clear();
  assert.deepEqual([copy.length, loaded.length], [0, 2]);

  const { chat, requests } = createChat({ model: 'm' }, count, { history: loaded });
  await chat.send('next');
  assert.deepEqual(contents(requests[0]), ['2+2', '4', 'look', 'red', 'next']);
  assert.deepEqual(requests[0][2].images, ['abc']);
  // A team whose agents have other names still learns what was said.
  assert.deepEqual(contents(earlierMessages(loaded, toGraph(agent('other'))).other).slice(0, 4), ['2+2', '4', 'look', 'red']);
});

test('damaged histories are refused', async () => {
  const path = join(folder, 'bad.json');
  for (const content of ['{', '[]', '{"orcasmChat":1,"exchanges":[{"prompt":1}]}', '{"orcasmChat":1,"exchanges":[{"prompt":"a","answer":"b","messages":{"x":[{"role":"system","content":""}]}}]}']) {
    writeFileSync(path, content);
    await assert.rejects(ChatHistory.load(path), /bad\.json: /, content);
  }
});

test('a very long history is shortened without asking the model many times', async () => {
  const history = new ChatHistory();
  for (let i = 0; i < 500; i++) history.add(`question ${i}`, 'x'.repeat(1000));
  const { chat, requests } = createChat({ model: 'm' }, () => 'ok', { history });
  await chat.send('last');
  assert.equal(requests.length, 1);
  assert.ok(requests[0].length < 140 && requests[0].length % 2 === 1, `${requests[0].length}`);
  assert.equal(requests[0][0].role, 'user');
  assert.equal(history.length, 501, 'the history itself stays complete');
});

test('tags are hidden however the text is cut into pieces', () => {
  const text = 'a <b <run>ls</run> c<write path="x">\n<p>1</p></write>d <tool_call>{"name":"t"}</tool_call>e < f <edit path="q">';
  for (const size of [1, 2, 5, 1000]) {
    const filter = new TagFilter();
    let shown = '';
    for (let i = 0; i < text.length; i += size) shown += filter.push(text.slice(i, i + size));
    assert.equal(shown + filter.finish(), 'a <b  cd e < f ', `pieces of ${size}`);
  }
  assert.equal(hideTags('x <'), 'x <');
});
