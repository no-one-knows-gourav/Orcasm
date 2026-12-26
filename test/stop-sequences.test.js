import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyStopSequences } from '../dist/http/stop-sequences.js';

const done = { type: 'done', reason: 'length', promptTokens: 1, completionTokens: 9 };

async function run(pieces, stops) {
  let stopped = false;
  async function* events() {
    for (const text of pieces) yield { type: 'token', text };
    yield done;
  }
  const texts = [];
  let ending;
  for await (const event of applyStopSequences(events(), stops, () => (stopped = true))) {
    if (event.type === 'token') texts.push(event.text);
    else ending = event;
  }
  return { text: texts.join(''), texts, reason: ending.reason, stopped };
}

test('a stop sequence is found however the text is split', async () => {
  const text = 'one END two';
  for (let i = 0; i <= text.length; i++) {
    for (let j = i; j <= text.length; j++) {
      const pieces = [text.slice(0, i), text.slice(i, j), text.slice(j)];
      const result = await run(pieces, ['END']);
      assert.equal(result.text, 'one ', JSON.stringify(pieces));
      assert.equal(result.reason, 'stop');
      assert.equal(result.stopped, true);
    }
  }
});

test('text that only looks like the start of a stop is still delivered', async () => {
  const result = await run(['a EN', 'X b E'], ['END']);
  assert.deepEqual(result.texts, ['a ', 'ENX b ', 'E']);
  assert.equal(result.reason, 'length');
  assert.equal(result.stopped, false);
});

test('the earliest of several stops wins', async () => {
  assert.equal((await run(['a B c D'], ['D', 'B'])).text, 'a ');
});

test('without stops nothing is changed or delayed', async () => {
  assert.deepEqual((await run(['a', 'b'], [])).texts, ['a', 'b']);
});
