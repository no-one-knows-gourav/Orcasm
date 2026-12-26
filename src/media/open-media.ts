import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runAppleTool, runOrThrow } from '../system/apple.js';
import { findPython, TRANSCRIBE } from '../system/paths.js';
import { modalityOf, type OpenedMedia } from './media.js';
import { withTemporaryFolder } from './project-file.js';

// Larger images show more detail, but fill the context of the model. These
// sizes are about 1000 tokens for an image, and 150 for a moment of a video.
const IMAGE_SIZE = '1024';
const FRAME_SIZE = '448';
const MAX_FRAMES = '8';

export interface OpenOptions {
  /** The model that writes down speech. */
  transcriber: string;
  signal?: AbortSignal;
}

export type MediaOpener = (path: string, options: OpenOptions) => Promise<OpenedMedia>;

/** Prepares a media file for a model, with what macOS has built in. */
export const openMedia: MediaOpener = (path, options) => prepare(path, options, transcribe);

/** For trying a team without models: nobody listens to the sound. */
export const openMediaWithoutModels: MediaOpener = (path, options) =>
  prepare(path, options, async () => [{ seconds: 0, text: '(pretend transcript)' }]);

type Transcribe = (sound: string, options: OpenOptions) => Promise<{ seconds: number; text: string }[]>;

async function prepare(
  path: string,
  options: OpenOptions,
  listen: Transcribe,
): Promise<OpenedMedia> {
  const modality = modalityOf(path);
  if (!modality) throw new Error('This is not a kind of image, recording or video that Orcasm knows');
  const { signal } = options;

  return withTemporaryFolder(async (temporary) => {
    const saveSound = async () => {
      const sound = join(temporary, 'sound.wav');
      const { seconds } = parseAnswer(await runAppleTool(['sound', path, sound], { signal }));
      return { seconds, speech: await listen(sound, options) };
    };

    if (modality === 'audio') return { modality, images: [], moments: [], ...(await saveSound()) };
    if (modality === 'image') {
      const image = join(temporary, 'image.jpg');
      await runAppleTool(['image', path, image, IMAGE_SIZE], { signal });
      return { modality, images: [await toBase64(image)], moments: [], speech: null, seconds: 0 };
    }
    const { seconds, frames, hasSound } = parseAnswer(
      await runAppleTool(['video', path, temporary, MAX_FRAMES, FRAME_SIZE], { signal }),
    ) as { seconds: number; frames: { file: string; seconds: number }[]; hasSound: boolean };
    return {
      modality,
      images: await Promise.all(frames.map(({ file }) => toBase64(file))),
      moments: frames.map((frame) => frame.seconds),
      speech: hasSound ? (await saveSound()).speech : null,
      seconds,
    };
  });
}

/** Libraries may write warnings before and after our answer, which is one line. */
function parseAnswer(output: string) {
  const answer = output.split('\n').findLast((line) => line.startsWith('{"'));
  if (!answer) throw new Error(`Unexpected answer: ${output.slice(-200)}`);
  return JSON.parse(answer);
}

const toBase64 = (file: string) => readFile(file, 'base64');

/** The model is only in memory while it listens. */
const transcribe: Transcribe = async (sound, { transcriber, signal }) => {
  const output = await runOrThrow(findPython(), ['-B', TRANSCRIBE, transcriber, sound], {
    signal,
    env: { HF_HUB_OFFLINE: '1' }, // never contact the internet
  }).catch((error: Error) => {
    signal?.throwIfAborted();
    const missing = /No module named '(\w+)'/.exec(error.message)?.[1];
    throw new Error(
      missing
        ? `The Python package ${missing} is missing. Run: npx orcasm doctor`
        : `${transcriber} could not listen to this: ${error.message.split('\n').at(-1)}`,
    );
  });
  return parseAnswer(output).speech;
};
