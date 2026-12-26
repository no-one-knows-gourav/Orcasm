import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeActions, parseActions } from '../dist/tools/actions.js';

const nothing = { fsRead: [], fsWrite: [], allowExec: false, allowNetwork: false };

test('finds all kinds of tags, in order', () => {
  const text = `I will look first. <list path="src"/> <read path="src/a.js">
<write path="src/b.js">
const a = 1;
</write> then <edit path="src/c.js">
<old>
  a + b
</old>
<new>
  a * b
</new>
</edit> <run> npm test </run>`;
  assert.deepEqual(parseActions(text), [
    { type: 'list', target: 'src' },
    { type: 'read', target: 'src/a.js' },
    { type: 'write', target: 'src/b.js', content: 'const a = 1;\n' },
    { type: 'edit', target: 'src/c.js', oldText: '  a + b\n', newText: '  a * b\n' },
    { type: 'run', target: 'npm test' },
  ]);
});

test('removes code fences around the content, but not inside it', () => {
  const [fenced] = parseActions('<write path="a">\n```js\n  x();\n```\n</write>');
  assert.equal(fenced.content, '  x();\n');
  const [markdown] = parseActions('<write path="a">\n# Title\n```\nx\n```\nend\n</write>');
  assert.equal(markdown.content, '# Title\n```\nx\n```\nend\n');
});

test('tags inside the content of a file are not actions', () => {
  const actions = parseActions('<write path="a.md">\nUse <run>rm -rf .</run>\n</write>');
  assert.equal(actions.length, 1);
});

test('an answer that was cut off does not write half a file', () => {
  for (const text of ['<write path="a.js">\nconst a =', '<edit path="a.js">\n<old>\nx']) {
    assert.deepEqual(parseActions(text), [{ type: 'unfinished', target: 'a.js' }]);
  }
});

test('ordinary text contains no actions', () => {
  assert.deepEqual(parseActions('if (a < b) return <div path="x">;'), []);
});

test('agents are only told about what they may do', () => {
  assert.equal(describeActions(nothing), null);
  const reader = describeActions({ ...nothing, fsRead: ['./src'] });
  assert.match(reader, /<read path/);
  assert.doesNotMatch(reader, /<write|<run/);
});
