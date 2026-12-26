import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeMessage, MessageDecoder } from '../dist/transport/ndjson.js';

const bytes = (text) => new TextEncoder().encode(text);

test('messages survive being split at every possible byte', () => {
  const messages = [
    { type: 'token', text: 'café 🐳' },
    { type: 'token', text: 'two\nlines' },
  ];
  const wire = bytes(messages.map(encodeMessage).join(''));

  for (let split = 0; split <= wire.length; split++) {
    const decoder = new MessageDecoder();
    const received = [
      ...decoder.push(wire.subarray(0, split)),
      ...decoder.push(wire.subarray(split)),
    ];
    decoder.finish();
    assert.deepEqual(received, messages);
  }
});

test('a message that was cut off is an error', () => {
  const decoder = new MessageDecoder();
  assert.deepEqual(decoder.push(bytes('{"type":"tok')), []);
  assert.throws(() => decoder.finish(), /middle of a message/);
});

test('invalid messages are rejected', () => {
  for (const line of ['not json', '42', 'null', '{}', '{"type":1}']) {
    assert.throws(() => new MessageDecoder().push(bytes(line + '\n')), line);
  }
});

test('an endless line is rejected instead of filling memory', () => {
  const decoder = new MessageDecoder();
  const chunk = bytes('x'.repeat(600_000));
  decoder.push(chunk);
  assert.throws(() => decoder.push(chunk), /longer than/);
});
