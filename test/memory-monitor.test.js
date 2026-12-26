import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchMemoryPressure } from '../dist/system/memory-monitor.js';

/** Runs `code` instead of the Swift helper, and records what we are told. */
function watch(command) {
  const levels = [];
  const failed = Promise.withResolvers();
  const first = Promise.withResolvers();
  const monitor = watchMemoryPressure({
    command,
    onLevel: (level) => {
      levels.push(level);
      first.resolve();
    },
    onError: failed.resolve,
  });
  return { monitor, levels, first: first.promise, failed: failed.promise };
}

test('the Swift helper reports the current level and stops when closed', async () => {
  const { monitor, levels, first } = watch(undefined);
  await first;
  assert.ok(['normal', 'warn', 'critical'].includes(levels[0]), levels[0]);
  await monitor.close(); // only returns once the process has ended
});

test('if the helper dies, the level returns to normal and we are told', async () => {
  const code = `console.log('{"type":"pressure","level":"critical"}')`;
  const { levels, failed } = watch([process.execPath, '-e', code]);
  assert.match((await failed).message, /stopped unexpectedly/);
  assert.deepEqual(levels, ['critical', 'normal']);
});

test('a missing helper is reported instead of crashing', async () => {
  const { levels, failed } = watch(['no-such-program']);
  assert.match((await failed).message, /ENOENT/);
  assert.deepEqual(levels, ['normal']);
});
