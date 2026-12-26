// Uses the real models. Skipped on computers where they are not installed.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SiliconRuntime } from 'orcasm';
import { createRequest } from '../dist/engines/engine.js';
import { findModel, SEEING_MODEL } from '../dist/engines/find-model.js';
import { WorkerEngine } from '../dist/engines/worker-engine.js';
import { DEFAULT_TRANSCRIBER } from '../dist/media/media.js';
import { openMedia } from '../dist/media/open-media.js';

const installed = findModel(SEEING_MODEL) && findModel(DEFAULT_TRANSCRIBER);
const media = (name) => fileURLToPath(new URL(`media/${name}`, import.meta.url));

describe('real models for media', { skip: !installed && 'models are not installed' }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'orcasm-'));
  const runtime = new SiliconRuntime();
  after(async () => {
    await runtime.close();
    rmSync(folder, { recursive: true });
  });

  test('a chat about an image, and a recording in the project', async () => {
    cpSync(media('talk.m4a'), join(folder, 'talk.m4a'));
    const chat = runtime.chat({ model: SEEING_MODEL, modalities: ['image', 'audio'] }, { folder });
    const first = await chat.send('Which shapes are in this picture?', { attachments: [media('shapes.png')] });
    assert.match(first, /circle/i);
    assert.match(await chat.send('What colour is the circle?'), /red/i);
    assert.match(await chat.send('On which day is the meeting in talk.m4a?'), /thursday/i);
  });

  test('a paused and evicted answer about an image does not change', async () => {
    const engine = new WorkerEngine({ target: 'metal-gpu', model: SEEING_MODEL, contextsFolder: folder });
    try {
      const { images } = await openMedia(media('shapes.png'), { transcriber: DEFAULT_TRANSCRIBER });
      const signal = new AbortController().signal;
      const ask = (content, more = {}) =>
        engine.generate({ ...createRequest({ messages: [{ role: 'user', content }], temperature: 0, maxTokens: 30 }), messages: [{ role: 'user', content, ...more }] }, signal);
      const next = async (answer) => {
        const { value } = await answer.next();
        return value.type === 'token' ? value.text : null;
      };
      const all = async (answer) => {
        let text = '';
        for (let piece; (piece = await next(answer)) !== null; ) text += piece;
        return text;
      };
      const alone = await all(ask('Describe the picture.', { images }));
      const seeing = ask('Describe the picture.', { images });
      let text = '';
      for (let i = 0; i < 6; i++) text += await next(seeing);
      assert.equal(await seeing.evict(), true);
      const other = ask('Name three rivers.');
      await next(other); // its positions must not mix with those of the image
      text += await all(seeing);
      await all(other);
      assert.equal(text, alone);
      assert.match(alone, /shape|circle|text/i);
      await assert.rejects(all(ask('x', { images: ['AAAA'] })), /cannot use these messages/);
    } finally {
      await engine.close();
    }
  });
});
