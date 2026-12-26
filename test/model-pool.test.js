import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AgentNode, defineGraph, MemoryBudget } from 'orcasm';
import { createRequest } from '../dist/engines/engine.js';
import { findModel, findModelProblem, listModels } from '../dist/engines/find-model.js';
import { estimateMemory, findMemoryProblem } from '../dist/runtime/estimate-memory.js';
import { ModelPool } from '../dist/runtime/model-pool.js';

const gpu = (model) => ({ target: 'metal-gpu', model });
const ane = (model) => ({ target: 'ane-coreml', model });

/** Engines that write down what they do. Models named "bad" cannot load. */
function createPool(options = {}) {
  const log = [];
  const createEngine = ({ target, model }) => {
    if (model === 'unknown') throw new Error('not on this Mac');
    return {
      async start() {
        log.push(`start ${model}`);
        await sleep(5);
        if (model === 'bad') throw new Error('cannot load');
        log.push(`ready ${model}`);
      },
      async close() {
        log.push(`close ${model}`);
      },
      async *generate() {
        for (let i = 0; i < 3; i++) {
          log.push(`${target} ${model}`);
          await sleep(5);
          yield { type: 'token', text: model };
        }
        yield { type: 'done', reason: 'stop', promptTokens: 1, completionTokens: 3 };
      },
    };
  };
  return { pool: new ModelPool({ createEngine, ...options }), log };
}

async function ask(pool, choice, options) {
  const request = { ...createRequest({ messages: [{ role: 'user', content: 'x' }] }), ...choice };
  let text = '';
  for await (const event of pool.generate(request, new AbortController().signal, options)) {
    if (event.type === 'token') text += event.text;
  }
  return text;
}

test('each model is loaded once, and one after the other', async () => {
  const { pool, log } = createPool();
  await Promise.all([pool.load([gpu('a'), ane('b'), gpu('a')]), pool.load([gpu('a')])]);
  assert.deepEqual(log, ['start a', 'ready a', 'start b', 'ready b']);
  await pool.close();
  assert.deepEqual(log.slice(4), ['close a', 'close b']);
  await assert.rejects(pool.load([gpu('c')]), /closed/);
});

test('a simple mistake is found before anything is loaded', async () => {
  const { pool, log } = createPool();
  await assert.rejects(pool.load([gpu('a'), gpu('unknown')]), /not on this Mac/);
  assert.deepEqual(log, []);
});

test('a model that did not load can be tried again, and others still work', async () => {
  const { pool, log } = createPool();
  await assert.rejects(pool.load([gpu('bad'), gpu('a')]), /cannot load/);
  await assert.rejects(pool.load([gpu('bad')]), /cannot load/);
  assert.equal(log.filter((line) => line === 'start bad').length, 2);
  assert.equal(await ask(pool, gpu('a')), 'aaa');
});

test('every request reaches its own model', async () => {
  const { pool } = createPool();
  await pool.load([gpu('a'), gpu('b'), ane('a')]);
  const answers = await Promise.all([gpu('a'), gpu('b'), ane('a')].map((choice) => ask(pool, choice)));
  assert.deepEqual(answers, ['aaa', 'bbb', 'aaa']);
  await assert.rejects(async () => ask(pool, ane('b')), /not loaded/);
});

test('the GPU and the Neural Engine work at the same time, models on one of them take turns', async () => {
  const { pool, log } = createPool();
  await pool.load([gpu('a'), gpu('b'), ane('c')]);
  log.length = 0;
  await Promise.all([gpu('a'), gpu('b'), ane('c')].map((choice) => ask(pool, choice)));
  const onGpu = log.filter((line) => line.startsWith('metal'));
  assert.deepEqual(onGpu, [...Array(3).fill('metal-gpu a'), ...Array(3).fill('metal-gpu b')]);
  assert.ok(log.indexOf('ane-coreml c') < log.indexOf('metal-gpu b'), log.join(', '));
});

test('memory pressure reaches every part of the chip, also those used later', async () => {
  const { pool } = createPool();
  await pool.load([gpu('a'), ane('c')]);
  await ask(pool, gpu('a'));
  pool.setMemoryPressure('critical');
  const finished = [];
  const background = [gpu('a'), ane('c')].map(async (choice) => {
    await ask(pool, choice, { priority: 'background' });
    finished.push(choice.target);
  });
  await sleep(60);
  assert.deepEqual(finished, []);
  pool.setMemoryPressure('normal');
  await Promise.all(background);
});

test('efficiency cores are refused with a clear message', async () => {
  await assert.rejects(new ModelPool().load([{ target: 'cpu-efficiency', model: 'm' }]), /not supported yet/);
});

function fakeDownloads(t) {
  const hub = mkdtempSync(join(tmpdir(), 'orcasm-hub-'));
  const before = process.env.HF_HUB_CACHE;
  process.env.HF_HUB_CACHE = hub;
  t.after(() => {
    if (before === undefined) delete process.env.HF_HUB_CACHE;
    else process.env.HF_HUB_CACHE = before;
    rmSync(hub, { recursive: true });
  });
  const add = (name, files) => {
    const folder = join(hub, `models--${name.replaceAll('/', '--')}`);
    mkdirSync(join(folder, 'refs'), { recursive: true });
    writeFileSync(join(folder, 'refs/main'), 'v1');
    for (const [file, size] of Object.entries(files)) {
      mkdirSync(join(folder, 'snapshots/v1', file, '..'), { recursive: true });
      const content = typeof size === 'string' ? size : Buffer.alloc(size);
      writeFileSync(join(folder, 'snapshots/v1', file), content);
    }
  };
  add('org/gpu-model', { 'config.json': '{"architectures":["XForCausalLM"]}', 'model.safetensors': 3e6 });
  add('org/sees', { 'config.json': '{"architectures":["XForConditionalGeneration"],"vision_config":{}}', 'model.safetensors': 1e6 });
  add('org/listens', { 'config.json': '{"architectures":["Whisper"]}', 'model.safetensors': 1 });
  add('org/ane-model', { 'm.mlmodelc/weights/w.bin': 2e6, 'config.json': 1 });
  add('org/half', { 'config.json': 1 });
  return hub;
}

test('downloaded models are found, with their size and kind', (t) => {
  fakeDownloads(t);
  assert.deepEqual(listModels(), [
    { name: 'org/ane-model', target: 'ane-coreml', sizeMB: 2, writesText: true, seesImages: false },
    { name: 'org/gpu-model', target: 'metal-gpu', sizeMB: 3, writesText: true, seesImages: false },
    { name: 'org/sees', target: 'metal-gpu', sizeMB: 1, writesText: true, seesImages: true },
  ]);
  assert.equal(findModel('org/none'), null);
  assert.equal(findModelProblem('metal-gpu', 'org/gpu-model'), null);
  assert.match(findModelProblem('metal-gpu', 'org/none'), /orcasm setup --model org\/none/);
  assert.match(findModelProblem('metal-gpu', 'org/ane-model'), /made for the engine "ane-coreml"/);
  assert.equal(findModelProblem('metal-gpu', 'org/sees', true), null);
  assert.match(findModelProblem('metal-gpu', 'org/gpu-model', true), /cannot see images/);
  assert.match(findModelProblem('metal-gpu', 'org/half'), /not complete/);
});

test('the memory estimate counts a shared model once', (t) => {
  fakeDownloads(t);
  const resources = new MemoryBudget({ maxContextTokens: 100, softCapMB: 10 });
  const agent = (name, model) => new AgentNode(name, { engine: 'metal-gpu', model, resources });
  const team = defineGraph('big-team', (g) => {
    g.add(agent('a', 'org/gpu-model'));
    g.add(agent('b', 'org/gpu-model'));
    g.add(agent('c', 'org/ane-model'));
  });
  assert.deepEqual(estimateMemory(team, 1000), { modelsMB: 5, contextsMB: 30, availableMB: 800 });
  assert.deepEqual(estimateMemory(team, 40), { modelsMB: 5, contextsMB: 10, availableMB: 32 });
  assert.equal(findMemoryProblem(team, 1000), null);
  assert.match(findMemoryProblem(team, 8), /big-team may need/);
});
