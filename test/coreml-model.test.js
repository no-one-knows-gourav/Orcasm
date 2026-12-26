// Uses a real model on the Neural Engine. Skipped where it is not installed.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRequest, InvalidRequestError } from '../dist/engines/engine.js';
import { findModel } from '../dist/engines/find-model.js';
import { WorkerEngine } from '../dist/engines/worker-engine.js';
import { VENV_FOLDER } from '../dist/system/paths.js';

const model = 'anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5';
const installed = existsSync(VENV_FOLDER) && findModel(model) !== null;

describe('Neural Engine', { skip: !installed && 'model is not installed' }, () => {
  const contextsFolder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  const engine = new WorkerEngine({ target: 'ane-coreml', model, contextsFolder });
  before(() => engine.start());
  after(async () => {
    await engine.close();
    assert.deepEqual(readdirSync(contextsFolder), [], 'the worker cleans up');
    rmSync(contextsFolder, { recursive: true });
  });
  const never = new AbortController().signal;

  async function run(content, options = {}, onToken = () => {}, signal = never) {
    const messages = [{ role: 'user', content }];
    const generation = engine.generate(createRequest({ messages, temperature: 0, ...options }), signal);
    let text = '';
    for await (const event of generation) {
      if (event.type === 'done') return { text, ...event };
      assert.ok(event.contextMB > 1);
      text += event.text;
      await onToken(generation);
    }
  }

  test('answers a question', async () => {
    const result = await run('What is the capital of France? One word.');
    assert.match(result.text, /Paris/);
    assert.equal(result.reason, 'stop');
  });

  test('uses more than the likeliest token at a higher temperature', async () => {
    const ask = () => run('Invent a name for a dragon.', { temperature: 1.5, maxTokens: 12 });
    const texts = [await ask(), await ask(), await ask()].map(({ text }) => text);
    assert.ok(new Set(texts).size > 1, texts.join(' | '));
  });

  test('respects the token limit, and stops when cancelled', async () => {
    const short = await run('Count from 1 to 100.', { maxTokens: 5 });
    assert.deepEqual([short.reason, short.completionTokens], ['length', 5]);
    const controller = new AbortController();
    const stopped = await run('Write a story.', {}, () => controller.abort(), controller.signal);
    assert.equal(stopped.reason, 'cancelled');
  });

  test('two conversations do not mix, and one survives being moved to disk', async () => {
    const question = 'Explain photosynthesis.';
    const expected = await run(question, { maxTokens: 40 });
    let count = 0;
    let files = [];
    const moved = await run(question, { maxTokens: 40 }, async (generation) => {
      if (++count !== 15) return;
      assert.equal(await generation.evict(), true);
      files = readdirSync(contextsFolder, { recursive: true }).filter((f) => f.endsWith('.npz'));
      assert.match((await run('What is the capital of Italy? One word.')).text, /Rome/);
    });
    assert.equal(files.length, 1);
    assert.equal(moved.text, expected.text);
  });

  // Core ML cleans up about a second after a call. That once crashed Python.
  test('survives pauses in the middle of an answer', async () => {
    let count = 0;
    const result = await run('Count from 1 to 30.', {}, async () => {
      if ([1, 8, 20].includes(++count)) await sleep(2500);
    });
    assert.match(result.text, /28, 29, 30|28\n29\n30/);
  });

  // Close to the end of the context, there is no space for a whole block.
  test('uses the context up to its last token, and refuses more', async () => {
    const story = (count) =>
      `${'The river is long and the fish are small. '.repeat(count)}\nWhat is the capital of France?`;
    const full = await run(story(200));
    assert.ok(full.promptTokens > 2048 - 64 && full.promptTokens < 2048, `${full.promptTokens}`);
    assert.match(full.text, /Paris/);
    const last = await run(`${story(200)} Write a very long story about it.`, { maxTokens: 100 });
    assert.equal(last.promptTokens + last.completionTokens, 2048);
    assert.equal(last.reason, 'length');
    await assert.rejects(run(story(210)), (error) => {
      assert.ok(error instanceof InvalidRequestError);
      assert.match(error.message, /limit is 2048/);
      return true;
    });
  });
});
