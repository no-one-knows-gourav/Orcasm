// Opens real files with the Swift helper. Nobody listens to the sound here,
// see real-media.test.js for that.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentNode, defineGraph, HumanGateNode, MemoryBudget } from 'orcasm';
import { describeMedia, modalityOf } from '../dist/media/media.js';
import { openMediaWithoutModels } from '../dist/media/open-media.js';
import { copyProjectMedia } from '../dist/media/project-file.js';
import { runGraph } from '../dist/runtime/run-graph.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';

const media = fileURLToPath(new URL('media', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'orcasm-'));
after(() => rmSync(root, { recursive: true }));
process.env.TMPDIR = join(root, 'tmp'); // other tests may use the usual one
mkdirSync(process.env.TMPDIR);
const project = join(root, 'project');
const temporary = join(root, 'temporary');
cpSync(media, project, { recursive: true });
mkdirSync(temporary);
mkdirSync(join(project, '.private'));
cpSync(join(media, 'shapes.png'), join(project, '.private', 'secret.png'));
cpSync(join(media, 'shapes.png'), join(root, 'outside.png'));
writeFileSync(join(project, 'notes.txt'), 'secret');
symlinkSync(join(root, 'outside.png'), join(project, 'link.png'));
symlinkSync('notes.txt', join(project, 'disguised.png'));
symlinkSync('.private', join(project, 'folder'));
mkdirSync(join(project, 'strange.png'));

const resources = new MemoryBudget({ maxContextTokens: 4096, softCapMB: 256 });
const agent = (name, config) => new AgentNode(name, { engine: 'metal-gpu', model: 'm', resources, ...config });
const all = ['image', 'audio', 'video'];

/** Runs a graph whose agents answer with `answers`, one after the other. */
async function run(nodes, answers, options = {}) {
  const requests = [];
  const actions = [];
  const engine = {
    async *generate({ messages }) {
      requests.push(structuredClone(messages));
      yield { type: 'token', text: answers.shift() ?? 'ok' };
      yield { type: 'done', reason: 'stop', promptTokens: 1, completionTokens: 1 };
    },
  };
  const graph = defineGraph('g', (g) => {
    if (nodes.length === 1) g.add(nodes[0]);
    nodes.slice(1).forEach((node, i) => g.connect(nodes[i]).to(node).via('IPC_CONTROL'));
  });
  const result = await runGraph(graph, {
    scheduler: new Scheduler(engine),
    prompt: 'look',
    folder: project,
    onGate: async () => 'ok',
    openMedia: openMediaWithoutModels,
    onEvent: (event) => event.type === 'action' && actions.push(event),
    ...options,
  });
  return { requests, actions, result };
}

test('knows media by their names', () => {
  assert.deepEqual(['A.HEIC', 'b/c.m4a', 'x.mov', 'x.txt', 'png'].map(modalityOf), ['image', 'audio', 'video', null, null]);
});

test('images, recordings and videos are prepared', async () => {
  const open = (name) => openMediaWithoutModels(join(media, name), {});
  const [image, sound, video] = await Promise.all(['shapes.png', 'talk.m4a', 'clip.mp4'].map(open));
  assert.ok(image.images[0].startsWith('/9j/'), 'a JPEG');
  assert.deepEqual([sound.images.length, sound.speech.length, Math.round(sound.seconds)], [0, 1, 4]);
  assert.deepEqual([video.images.length, video.moments.length, video.speech.length], [6, 6, 1]);
  assert.match(describeMedia('clip.mp4', video, 3), /video of 6 seconds.*image 3 at 0:00.*image 8 at 0:05/);
  await assert.rejects(open('missing.png'), /not an image/);
  assert.deepEqual(readdirSync(tmpdir()), []);
});

test('a long transcript is cut, and says so', () => {
  const speech = [0, 60, 120].map((seconds) => ({ seconds, text: 'x'.repeat(50) }));
  const text = describeMedia('a.mp3', { modality: 'audio', images: [], moments: [], speech, seconds: 180 }, 1, 120);
  assert.match(text, /3:00 minutes[^]*\[1:00\] x+\n\(what is said after 2:00 is left out/);
});

test('without a permission, agents reach media in the project and nothing else', async () => {
  const copy = (target, allowed = all) => copyProjectMedia(project, target, allowed, temporary);
  await copy('shapes.png');
  await copy(join(project, 'clip.mp4'));
  for (const [target, problem, allowed] of [
    ['notes.txt', /these kinds/],
    ['disguised.png', /these kinds/],
    ['link.png', /outside/],
    ['../outside.png', /outside/],
    ['.private/secret.png', /Hidden/],
    ['folder/secret.png', /Hidden/],
    ['strange.png', /cannot be opened/],
    ['talk.m4a', /these kinds: image/, ['image']],
    ['wrong.png', /does not exist\. There are: .*shapes\.png/],
  ]) {
    await assert.rejects(copy(target, allowed), problem, target);
  }
});

test('attachments reach the agents that can take them in, once', async () => {
  const [a, b] = [agent('a', { modalities: ['image'] }), agent('b', { modalities: ['audio'] })];
  const attachments = [join(root, 'outside.png'), 'talk.m4a'];
  const { requests } = await run([a, b], [], { attachments });
  assert.equal(requests[0][0].images.length, 1);
  assert.equal(requests[0][0].content, 'Image 1 is outside.png.\n\nlook');
  assert.equal(requests[1][0].images, undefined);
  assert.match(requests[1][0].content, /What is said in it:\n\[0:00\] \(pretend transcript\)\n\nok$/);

  await assert.rejects(run([a], [], { attachments: ['talk.m4a'] }), /No agent can use talk\.m4a.*'audio'/);
  await assert.rejects(run([a], [], { attachments: ['nothing.png'] }), /does not exist/);
  await assert.rejects(run([a], [], { attachments: ['notes.txt'] }), /not an image/);
  writeFileSync(join(root, 'broken.png'), 'x');
  await assert.rejects(run([a], [], { attachments: [join(root, 'broken.png')] }), /Could not open broken\.png/);
});

test('a file that a message mentions is opened, and only once', async () => {
  const { requests, actions } = await run(
    [agent('a', { modalities: ['image'], capabilities: { fsRead: ['.'] } })],
    ['<open path="shapes.png"/>', '<read path="./shapes.png"/>', 'red'],
    { prompt: 'What is in shapes.png, and in talk.m4a?' },
  );
  assert.deepEqual(actions.map(({ action, target, ok }) => `${action} ${target} ${ok}`), [
    'open shapes.png true',
    'open shapes.png false',
    'read ./shapes.png false',
  ]);
  assert.deepEqual(requests[0].slice(1).map(({ role, images }) => [role, images?.length]), [
    ['user', undefined],
    ['assistant', undefined],
    ['user', 1],
  ]);
});

test('an agent without modalities cannot open media', async () => {
  const { actions } = await run([agent('a', { capabilities: { fsRead: ['.'] } })], ['<open path="shapes.png"/>', 'ok']);
  assert.equal(actions[0].ok, false);
  assert.match(actions[0].result, /cannot open/);
});

test('modalities are checked when an agent is made', () => {
  assert.throws(() => agent('a', { modalities: ['smell'] }), /any of image, audio, video/);
  assert.throws(() => agent('a', { modalities: 'image' }), /list/);
  assert.throws(() => agent('a', { engine: 'ane-coreml', modalities: ['video'] }), /metal-gpu/);
  assert.deepEqual(agent('a', { engine: 'ane-coreml', modalities: ['audio'] }).modalities, ['audio']);
  assert.ok(new HumanGateNode('g', { message: 'x' }));
});
