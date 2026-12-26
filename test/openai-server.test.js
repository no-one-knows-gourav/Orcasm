import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { afterEach, test } from 'node:test';
import { FakeEngine } from '../dist/engines/fake-engine.js';
import { startOpenAIServer } from '../dist/http/openai-server.js';

let server;
let errors;

async function start(engine = new FakeEngine(1)) {
  errors = [];
  server = await startOpenAIServer({
    engine,
    modelId: 'fake',
    port: 0,
    onError: (error) => errors.push(error),
  });
}

afterEach(() => server.close());

const messages = [{ role: 'user', content: 'hello there' }];

function post(body, options = {}) {
  return fetch(`${server.url}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify({ model: 'fake', messages, ...body }),
    ...options,
  });
}

// Turns "data: {...}" lines back into objects.
function parseStream(text) {
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((line) => line.replace('data: ', ''))
    .map((data) => (data === '[DONE]' ? data : JSON.parse(data)));
}

test('lists the model', async () => {
  await start();
  const body = await (await fetch(`${server.url}/models`)).json();
  assert.equal(body.data[0].id, 'fake');
});

test('answers in one piece', async () => {
  await start();
  const body = await (await post({})).json();
  assert.equal(body.object, 'chat.completion');
  assert.deepEqual(body.choices[0].message, {
    role: 'assistant',
    content: 'You said: hello there',
  });
  assert.equal(body.choices[0].finish_reason, 'stop');
  assert.deepEqual(body.usage, { prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 });
});

test('streams pieces, then the reason, the usage and [DONE]', async () => {
  await start();
  const response = await post({ stream: true, stream_options: { include_usage: true } });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const events = parseStream(await response.text());

  assert.equal(events.pop(), '[DONE]');
  assert.equal(events.pop().usage.total_tokens, 6);
  assert.equal(events.at(-1).choices[0].finish_reason, 'stop');
  assert.equal(events[0].choices[0].delta.role, 'assistant');
  const text = events.map((e) => e.choices[0].delta.content ?? '').join('');
  assert.equal(text, 'You said: hello there');
});

test('respects the token limit and stop sequences', async () => {
  await start();
  const limited = await (await post({ max_tokens: 2 })).json();
  assert.equal(limited.choices[0].finish_reason, 'length');
  assert.equal(limited.choices[0].message.content, 'You said: ');

  const stopped = await (await post({ stop: 'hello' })).json();
  assert.equal(stopped.choices[0].finish_reason, 'stop');
  assert.equal(stopped.choices[0].message.content, 'You said: ');
});

test('accepts text parts and the "developer" role', async () => {
  await start();
  const response = await post({
    messages: [
      { role: 'developer', content: 'Be brief' },
      { role: 'user', content: [{ type: 'text', text: 'a ' }, { type: 'text', text: 'b' }] },
    ],
  });
  assert.equal((await response.json()).choices[0].message.content, 'You said: a b');
});

test('bad requests get a clear error', async () => {
  await start();
  const cases = [
    ['not json', 400],
    [{ messages: [] }, 400],
    [{ messages: [{ role: 'robot', content: 'x' }] }, 400],
    [{ messages: [{ role: 'user', content: [{ type: 'image_url' }] }] }, 400],
    [{ temperature: 'hot' }, 400],
    [{ max_tokens: 0 }, 400],
    [{ tools: [{ type: 'function' }] }, 400],
    [{ response_format: { type: 'json_object' } }, 400],
    [{ stop: 5 }, 400],
    [{ model: 'gpt-5' }, 404],
  ];
  for (const [body, status] of cases) {
    const response = await post(body);
    const { error } = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(error.type, 'invalid_request_error');
    assert.ok(error.message);
  }
  assert.equal((await fetch(`${server.url}/nothing`)).status, 404);
  assert.deepEqual(errors, []);
});

test('websites cannot use the server', async () => {
  await start();
  const plainText = await post({}, { headers: { 'content-type': 'text/plain' } });
  assert.equal(plainText.status, 415);

  // fetch() does not let us change the Host header, so use node:http.
  const url = new URL(`${server.url}/models`);
  const request = httpRequest(url, { headers: { host: 'evil.example' } }).end();
  const [response] = await once(request, 'response');
  response.resume();
  assert.equal(response.statusCode, 403);
});

test('a request that is too large is refused', async () => {
  await start();
  const response = await post('x'.repeat(11 * 1024 * 1024));
  assert.equal(response.status, 413);
  assert.match((await response.json()).error.message, /too large/);
});

test('an engine failure is a 500, or an error event once streaming began', async () => {
  let tokens = 0;
  await start({
    async *generate() {
      for (let i = 0; i < tokens; i++) yield { type: 'token', text: 'x' };
      throw new Error('out of memory');
    },
  });
  const early = await post({ stream: true });
  assert.equal(early.status, 500);
  assert.equal((await early.json()).error.message, 'out of memory');

  tokens = 1;
  const late = parseStream(await (await post({ stream: true })).text());
  assert.equal(late.at(-1).error.message, 'out of memory');
  assert.equal(errors.length, 2);
});

test('the engine stops when the client disconnects', async () => {
  const stopped = Promise.withResolvers();
  await start({
    async *generate(_request, signal) {
      while (!signal.aborted) {
        yield { type: 'token', text: 'x' };
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      stopped.resolve();
      yield { type: 'done', reason: 'cancelled', promptTokens: 0, completionTokens: 0 };
    },
  });
  const controller = new AbortController();
  const response = await post({ stream: true }, { signal: controller.signal });
  await response.body.getReader().read();
  controller.abort();
  await stopped.promise;
  assert.deepEqual(errors, []);
});
