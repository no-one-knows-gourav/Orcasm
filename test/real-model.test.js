// Uses the real model. Skipped on computers where it is not installed.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createRequest, InvalidRequestError } from '../dist/engines/engine.js';
import { MlxEngine } from '../dist/engines/mlx-engine.js';
import { Scheduler } from '../dist/scheduler/scheduler.js';
import { VENV_FOLDER } from '../dist/system/paths.js';

const model = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const modelFolder = join(
  homedir(),
  '.cache/huggingface/hub',
  `models--${model.replace('/', '--')}`,
);
const installed = existsSync(VENV_FOLDER) && existsSync(modelFolder);

describe('real model', { skip: !installed && 'model is not installed' }, () => {
  const engine = new MlxEngine({ model });
  before(() => engine.start());
  after(() => engine.close());

  async function run(content, options = {}, onToken = () => {}, signal) {
    const request = createRequest({
      messages: [{ role: 'user', content }],
      temperature: 0,
      ...options,
    });
    let text = '';
    for await (const event of engine.generate(request, signal ?? new AbortController().signal)) {
      if (event.type === 'done') return { text, ...event };
      text += event.text;
      onToken();
    }
  }

  test('answers a question', async () => {
    const result = await run('What is the capital of France? One word.');
    assert.match(result.text, /Paris/);
    assert.equal(result.reason, 'stop');
    assert.ok(result.promptTokens > 0 && result.completionTokens > 0);
  });

  test('respects the token limit', async () => {
    const result = await run('Count from 1 to 100.', { maxTokens: 5 });
    assert.equal(result.reason, 'length');
    assert.equal(result.completionTokens, 5);
  });

  test('stops when cancelled, then answers again', async () => {
    const controller = new AbortController();
    const story = 'Write a very long story.';
    const result = await run(story, {}, () => controller.abort(), controller.signal);
    assert.equal(result.reason, 'cancelled');
    assert.ok(result.completionTokens < 50);
    assert.match((await run('Say the word hello.')).text, /hello/i);
  });

  test('an interrupted answer is identical to an uninterrupted one', async () => {
    const scheduler = new Scheduler(engine);
    const signal = new AbortController().signal;
    const order = [];
    const start = async (name, content, priority, onToken = () => {}) => {
      const request = createRequest({
        messages: [{ role: 'user', content }],
        temperature: 0,
        maxTokens: 60,
      });
      let text = '';
      for await (const event of scheduler.generate(request, signal, { priority })) {
        if (event.type === 'token') text += event.text;
        order.push(name);
        onToken();
      }
      return text;
    };
    const question = 'Explain photosynthesis.';
    const expected = await start('alone', question, 'background');

    let urgent;
    const interrupted = await start('slow', question, 'background', () => {
      urgent ??= start('urgent', 'Say hello.', 'critical');
    });
    await urgent;
    assert.equal(interrupted, expected);
    assert.ok(order.lastIndexOf('urgent') < order.lastIndexOf('slow'));
  });

  test('rejects a prompt that is longer than the model allows', async () => {
    await assert.rejects(run('word '.repeat(40_000)), (error) => {
      assert.ok(error instanceof InvalidRequestError);
      assert.match(error.message, /limit is 32768/);
      return true;
    });
  });
});
