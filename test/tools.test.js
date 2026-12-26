import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentNode, apple, defineGraph, defineTool, HumanGateNode, MemoryBudget } from 'orcasm';
import { runGraph } from '../dist/runtime/run-graph.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';
import { runAppleTool } from '../dist/system/apple.js';
import { describeActions, parseActions } from '../dist/tools/actions.js';

const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
after(() => rmSync(folder, { recursive: true }));
cpSync(fileURLToPath(new URL('media/shapes.png', import.meta.url)), join(folder, 'shapes.png'));
writeFileSync(join(folder, 'Berlin trip.txt'), 'x');
const context = { folder, agent: 'a', signal: new AbortController().signal };
const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const agent = (tools) => new AgentNode('a', { engine: 'metal-gpu', model: 'm', resources, tools });

const said = [];
const say = defineTool({ name: 'say', description: 'to talk', input: 'the text', run: (input) => void said.push(input) });
const look = defineTool({ name: 'look', description: 'to look', readOnly: true, run: () => 'x'.repeat(10_000) });

async function run(tools, answers, options = {}) {
  const events = [];
  const requests = [];
  const engine = {
    async *generate() {
      yield { type: 'token', text: answers.shift() ?? 'done' };
      yield { type: 'done', reason: 'stop', promptTokens: 1, completionTokens: 1 };
    },
  };
  const gate = new HumanGateNode('gate', { message: 'OK?' });
  const graph = defineGraph('g', (g) => g.connect(agent(tools)).to(gate).via('HUMAN_CHECKPOINT'));
  const result = await runGraph(graph, {
    scheduler: new Scheduler(engine),
    prompt: 'go',
    folder,
    onGate: async (request) => (requests.push(request), 'ok'),
    onEvent: (event) => event.type === 'action' && events.push(event),
    ...options,
  });
  return { events, requests, result };
}

test('an agent uses a tool, and the person sees what it did', async () => {
  const { events, requests } = await run([say, look], ['<tool name="say"> hi </tool><tool name="look"/>']);
  assert.deepEqual(said, ['hi']);
  assert.deepEqual(events[0], { type: 'action', node: 'a', action: 'tool', target: 'say', input: 'hi', ok: true, result: 'Done.' });
  assert.match(events[1].result, /^x{8192}\n\(the rest was cut off\)$/);
  assert.deepEqual(requests[0].toolsUsed, [{ node: 'a', tool: 'say', input: 'hi' }], 'looking is not listed');
  assert.ok(requests[0].ifRejected.some((line) => /tools/.test(line)));
});

test('the same thing is not done twice in a turn, but looking again is fine', async () => {
  said.length = 0;
  const both = '<tool name="say">hi</tool><tool name="look"></tool>';
  const { events, requests } = await run([say, look], [both, both, '<tool name="say">bye</tool>']);
  assert.deepEqual(said, ['hi', 'bye']);
  assert.deepEqual(events.map(({ ok }) => ok), [true, true, false, true, true]);
  assert.deepEqual(requests[0].toolsUsed.map(({ input }) => input), ['hi', 'bye']);
});

test('what goes wrong is told to the agent', async () => {
  const broken = defineTool({ name: 'broken', description: 'to fail', run: () => { throw new Error('no paper'); } });
  const { events } = await run([say, broken], [
    '<tool name="broken"></tool><tool name="fly">up</tool><tool name="say">...</tool><tool name="say">',
  ]);
  assert.deepEqual(events.map(({ ok }) => ok), [false, false, false, false]);
  assert.equal(events[0].result, 'no paper');
  assert.match(events[1].result, /Your tools: say, broken/);
  assert.match(events[2].result, /Write the text between/);
});

test('a tool that never ends does not hold up a stopped run', async () => {
  const stop = new AbortController();
  const stuck = defineTool({ name: 'stuck', description: 'to wait', run: () => (stop.abort(), new Promise(() => {})) });
  const { result } = await run([stuck], ['<tool name="stuck"></tool>'], { signal: stop.signal });
  assert.equal(result.reason, 'cancelled');
});

test('mistakes in tools are found early', () => {
  const good = { name: 'a', description: 'x', run() {} };
  for (const [change, problem] of [[{ name: 'A b' }, /Invalid tool name/], [{ description: '' }, /description/], [{ run: 1 }, /function/], [{ readOnly: 'no' }, /true or false/]]) {
    assert.throws(() => defineTool({ ...good, ...change }), problem);
  }
  assert.throws(() => agent([say, say]), /two tools are named "say"/);
  assert.throws(() => agent([apple.shortcut]), /defineTool/);
  assert.throws(() => agent(say), /list of tools/);
});

test('the notation of tools, and the one that models know from their training', () => {
  const none = { fsRead: [], fsWrite: [], allowExec: false, allowNetwork: false };
  assert.match(describeActions(none, [], [say]), /- say: to talk\. Write <tool name="say">\.\.\.<\/tool> with the text in place/);
  assert.equal(describeActions(none, ['image'], []), null, 'attached files need no explanation');
  const tool = (input) => ({ type: 'tool', target: 'say', input });
  assert.deepEqual(parseActions('<tool_call>\n{"name": "say", "arguments": {"input": "hi {you}"}}\n</tool_call>'), [tool('hi {you}')]);
  assert.deepEqual(parseActions('<tool_call>{"name":"say","arguments":{"text":"hi"}}</tool_call><tool_name=say>ho</tool_name><tool_name="say">hu</tool_name>'), [tool('hi'), tool('ho'), tool('hu')]);
  assert.equal(parseActions('<tool_call>{oops}</tool_call>')[0].type, 'unfinished');
});

test('macOS reads text in images, and describes them', async () => {
  assert.equal(await apple.readText.run('shapes.png', context), 'Invoice 4821 total 97 euros');
  assert.match(await apple.describeImage.run('shapes.png', context), /^Shows: [^]*Faces: 0/);
  await assert.rejects(async () => apple.readText.run('../../etc/passwd', context), /does not exist|outside/);
});

test('files are found by name, whatever is searched for', async () => {
  assert.equal(await apple.findFiles.run('berlin', context), 'Berlin trip.txt');
  assert.equal(await apple.findFiles.run('--help "x', context), 'Nothing was found');
});

test('the clipboard keeps every character', async () => {
  const env = { ORCASM_CLIPBOARD: `orcasm-test-${process.pid}` }; // not the user's
  const text = 'grüße 🙂\n"two" lines';
  await runAppleTool(['write-clipboard'], { input: text, env });
  assert.equal(await runAppleTool(['read-clipboard'], { env }), text);
});

test('a shortcut becomes a tool, and a missing one says so', async () => {
  const tool = apple.shortcut('Orcasm test: no such shortcut', { description: 'to test' });
  assert.equal(tool.name, 'orcasm-test-no-such-shortcut');
  assert.throws(() => apple.shortcut('--help', { description: 'x' }), /name/);
  await assert.rejects(tool.run('x', context), Error);
});
