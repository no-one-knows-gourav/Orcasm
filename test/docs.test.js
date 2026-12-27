// Every example in the documentation has to work. Those with a file name are
// complete programs, so we run them, with a pretend model. The others are parts
// of programs, so we check that they are correct JavaScript.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as orcasm from 'orcasm';

const root = fileURLToPath(new URL('..', import.meta.url));
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'orcasm-docs-')));
after(() => rmSync(folder, { recursive: true, force: true }));

const snippets = ['README.md', 'docs/guide.md', 'docs/reference.md'].flatMap((file) => {
  const text = readFileSync(root + file, 'utf8');
  return [...text.matchAll(/^```js(?: (\S+))?\n([\s\S]*?)^```/gm)].map((match) => {
    const line = text.slice(0, match.index).split('\n').length;
    return { where: `${file}:${line}`, name: match[1], code: match[2] };
  });
});
const programs = snippets.filter(({ name }) => name);

/** Resolves to what the program printed. Someone types "y" at every question. */
function run(args, cwd) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, args, { cwd, timeout: 60_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (error.code ?? error.signal) : 0, output: stdout + stderr }),
    );
    child.stdin.on('error', () => {}); // it may end before it reads anything
    child.stdin.end('y\n');
  });
}

/** A project folder with everything that the examples mention. */
function createProject(name) {
  const project = join(folder, name);
  cpSync(`${root}examples/practice-project`, project, { recursive: true });
  mkdirSync(join(project, 'node_modules'));
  symlinkSync(root, join(project, 'node_modules/orcasm'));
  mkdirSync(join(project, 'notes'));
  writeFileSync(join(project, 'notes/todo.txt'), 'Buy milk. Call Tom on Friday.\n');
  for (const [from, to] of [['shapes.png', 'photo.jpg'], ['talk.m4a', 'meeting.m4a'], ['clip.mp4', 'clip.mp4']]) {
    cpSync(`${root}test/media/${from}`, join(project, to));
  }
  // Some programs import others.
  for (const { name, code } of programs) {
    writeFileSync(join(project, name), code.replace(/new SiliconRuntime\((?:\{(?! fake)|(?=\)))/, (start) =>
      start.endsWith('{') ? `${start} fake: true,` : `${start}{ fake: true }`));
  }
  return project;
}

describe('documentation', { concurrency: 4 }, () => {
  test('has a different name for every program', () => {
    const names = programs.map(({ name }) => name);
    assert.deepEqual(names, [...new Set(names)]);
    assert.ok(names.length > 20, 'the examples were not found');
  });

  for (const { where, name } of programs) {
    test(`${where} ${name} runs`, async () => {
      const { code, output } = await run([name], createProject(name.replace('.mjs', '')));
      assert.equal(code, 0, output);
      if (name !== 'errors.mjs') assert.doesNotMatch(output, /It did not work/);
    });
  }

  test('contains only correct JavaScript', async () => {
    const results = [];
    const parts = snippets.filter(({ name }) => !name);
    for (const [i, { where, code }] of parts.entries()) {
      // One snippet shows only an option, as it stands inside of an object.
      const text = /^\w+: /.test(code) ? `({ ${code} })` : code;
      const file = join(folder, `part-${i}.mjs`);
      writeFileSync(file, text);
      results.push({ where, ...(await run(['--check', file], folder)) });
    }
    for (const { where, code, output } of results) assert.equal(code, 0, `${where}\n${output}`);
  });

  test('imports only what Orcasm exports', () => {
    for (const { where, code } of snippets) {
      for (const [, names] of code.matchAll(/import \{([^}]*)\} from 'orcasm'/g)) {
        const list = names.replace(/\/\/.*/g, '').split(',').map((name) => name.trim()).filter(Boolean);
        for (const name of list) assert.ok(name in orcasm, `${where} imports "${name}"`);
      }
    }
  });
});
