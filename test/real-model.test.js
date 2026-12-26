// Uses the real model. Skipped on computers where it is not installed.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createRequest, InvalidRequestError } from '../dist/engines/engine.js';
import { WorkerEngine } from '../dist/engines/worker-engine.js';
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
  const contextsFolder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  const engine = new WorkerEngine({ target: 'metal-gpu', model, contextsFolder });
  before(() => engine.start());
  after(async () => {
    await engine.close();
    assert.deepEqual(readdirSync(contextsFolder), [], 'the worker cleans up');
    rmSync(contextsFolder, { recursive: true });
  });
  const savedFiles = () =>
    readdirSync(contextsFolder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));

  async function run(content, options = {}, onToken = () => {}, signal) {
    const request = createRequest({
      messages: [{ role: 'user', content }],
      temperature: 0,
      ...options,
    });
    let text = '';
    let contextMB;
    for await (const event of engine.generate(request, signal ?? new AbortController().signal)) {
      if (event.type === 'done') return { text, contextMB, ...event };
      text += event.text;
      contextMB = event.contextMB;
      onToken();
    }
  }

  test('answers a question', async () => {
    const result = await run('What is the capital of France? One word.');
    assert.match(result.text, /Paris/);
    assert.equal(result.reason, 'stop');
    assert.ok(result.promptTokens > 0 && result.completionTokens > 0);
    assert.ok(result.contextMB > 1 && result.contextMB < 100, `${result.contextMB} MB`);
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

  // One is paused in memory, the other is saved to disk and loaded again.
  for (const [maxInMemory, how] of [[2, 'interrupted'], [1, 'evicted']]) {
    test(`an ${how} answer is identical to an undisturbed one`, async () => {
      const scheduler = new Scheduler(engine, { maxInMemory });
      const signal = new AbortController().signal;
      const order = [];
      const start = async (name, content, priority, onToken = () => {}) => {
        const request = createRequest({
          messages: [{ role: 'user', content }],
          temperature: 0,
          maxTokens: 60,
        });
        const states = [];
        const onState = (state) => states.push(state);
        let text = '';
        for await (const event of scheduler.generate(request, signal, { priority, onState })) {
          if (event.type === 'token') text += event.text;
          order.push(name);
          onToken();
        }
        return { text, states };
      };
      const question = 'Explain photosynthesis.';
      const expected = await start('alone', question, 'background');

      let filesWhileUrgent;
      let urgent;
      const slow = await start('slow', question, 'background', () => {
        urgent ??= start('urgent', 'Say hello.', 'critical', () => {
          filesWhileUrgent ??= savedFiles().map((file) => statSync(file).mode & 0o777);
        });
      });
      await urgent;
      assert.equal(slow.text, expected.text);
      assert.ok(order.lastIndexOf('urgent') < order.lastIndexOf('slow'));
      assert.equal(slow.states.includes('EVICTED'), how === 'evicted');
      assert.deepEqual(filesWhileUrgent, how === 'evicted' ? [0o600] : []);
      assert.deepEqual(savedFiles(), [], 'the file is deleted after loading');
    });
  }

  test('answers made together are correct, also when others join and leave', async () => {
    const scheduler = new Scheduler(engine);
    const running = new Set();
    let mostRunning = 0;
    const ask = async (name, content, options = {}, cancelAfter = Infinity) => {
      const controller = new AbortController();
      let tokens = 0;
      const request = createRequest({
        messages: [{ role: 'user', content }],
        temperature: 0,
        ...options,
      });
      const onState = (state) => {
        state === 'RUNNING' ? running.add(name) : running.delete(name);
        mostRunning = Math.max(mostRunning, running.size);
      };
      let text = '';
      for await (const event of scheduler.generate(request, controller.signal, { onState })) {
        if (event.type === 'done') return { text, ...event };
        text += event.text;
        if (++tokens === cancelAfter) controller.abort();
      }
    };
    const story = ask('story', 'Write a long story.', { temperature: 0.9 }, 10);
    const long = `${'The sky is blue. '.repeat(300)}What colour is the sky? One word.`;
    const answers = await Promise.all([
      ask('france', 'What is the capital of France? One word.'),
      ask('long', long),
      ask('count', 'Count from 1 to 10, separated by spaces. Only numbers.'),
      ask('too long', 'word '.repeat(40_000)).catch((error) => error),
    ]);
    assert.match(answers[0].text, /Paris/);
    assert.match(answers[1].text, /blue/i);
    assert.match(answers[2].text, /1 2 3 4 5 6 7 8 9 10/);
    assert.ok(answers[3] instanceof InvalidRequestError);
    assert.equal((await story).reason, 'cancelled');
    assert.ok(mostRunning >= 3, `${mostRunning} ran together`);
  });

  test('tasks can be evicted while they run together', async () => {
    const scheduler = new Scheduler(engine);
    let tokens = 0;
    let filesUnderPressure = 0;
    const ask = async (content) => {
      const request = createRequest({
        messages: [{ role: 'user', content }],
        temperature: 0,
        maxTokens: 60,
      });
      const states = [];
      const onState = (state) => states.push(state);
      let text = '';
      const signal = new AbortController().signal;
      for await (const event of scheduler.generate(request, signal, { onState })) {
        if (event.type === 'token') text += event.text;
        if (++tokens === 15) scheduler.setMemoryPressure('warn');
        if (tokens === 25) {
          filesUnderPressure = savedFiles().length;
          scheduler.setMemoryPressure('normal');
        }
      }
      return { text, evicted: states.includes('EVICTED') };
    };
    const answers = await Promise.all([
      ask('Count from 1 to 20, separated by spaces. Only numbers.'),
      ask('Count from 21 to 40, separated by spaces. Only numbers.'),
      ask('Count from 41 to 60, separated by spaces. Only numbers.'),
    ]);
    assert.equal(filesUnderPressure, 2);
    assert.equal(answers.filter(({ evicted }) => evicted).length, 2);
    answers.forEach(({ text }, i) => {
      const numbers = Array.from({ length: 15 }, (_, n) => i * 20 + n + 1).join(' ');
      assert.ok(text.includes(numbers), text);
    });
    assert.deepEqual(savedFiles(), []);
  });

  test('rejects a prompt that is longer than the model allows', async () => {
    await assert.rejects(run('word '.repeat(40_000)), (error) => {
      assert.ok(error instanceof InvalidRequestError);
      assert.match(error.message, /limit is 32768/);
      return true;
    });
  });
});
