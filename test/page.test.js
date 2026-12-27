// Starts the script of the `orcasm dev` page, up to where it waits for the
// server. The browser is only pretended, so this finds a script that crashes at
// once, not one that looks wrong.
import assert from 'node:assert/strict';
import { test } from 'node:test';

/** Stands for any object of the browser: everything can be read, called and created. */
function anything() {
  const target = function () {};
  return new Proxy(target, {
    get: (_, key) => (key === Symbol.toPrimitive ? () => '' : key === Symbol.iterator ? undefined : anything()),
    set: () => true,
    apply: () => anything(),
    construct: () => anything(),
  });
}

test('the script of the page starts', async () => {
  for (const name of ['document', 'CSSStyleSheet', 'ResizeObserver']) globalThis[name] = anything();
  globalThis.location = { hash: '#key' };
  globalThis.setInterval = () => {};
  let askServer;
  const asksServer = new Promise((resolve) => (askServer = resolve));
  globalThis.fetch = (path) => {
    askServer(path);
    return new Promise(() => {}); // the server never answers
  };
  // The script itself never ends, but it stops with an error if something is wrong.
  const path = await Promise.race([asksServer, import('../web/app.js').then(() => 'ended')]);
  assert.equal(path, '/api/events');
});
