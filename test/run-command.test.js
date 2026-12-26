import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCommand } from '../dist/system/run-command.js';

test('returns what the program printed, without the final newline', async () => {
  assert.equal(await runCommand('/bin/echo', ['hello']), 'hello');
});

test('returns null when the program does not exist', async () => {
  assert.equal(await runCommand('no-such-program', []), null);
});

test('returns null when the program fails', async () => {
  assert.equal(await runCommand('/usr/bin/false', []), null);
});

test('arguments are not interpreted by a shell', async () => {
  assert.equal(await runCommand('/bin/echo', ['$HOME; ls']), '$HOME; ls');
});
