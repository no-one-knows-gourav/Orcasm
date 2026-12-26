import { extname } from 'node:path';

/** What an agent can take in, besides text. */
export const MODALITIES = ['image', 'audio', 'video'] as const;
export type Modality = (typeof MODALITIES)[number];

/** Writes down speech. Small, and knows about 100 languages. */
export const DEFAULT_TRANSCRIBER = 'mlx-community/whisper-small-asr-4bit';

const EXTENSIONS: Record<Modality, string[]> = {
  image: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'gif', 'tif', 'tiff', 'bmp', 'avif'],
  audio: ['mp3', 'm4a', 'wav', 'aac', 'aif', 'aiff', 'caf', 'flac'],
  video: ['mp4', 'mov', 'm4v'],
};
const MODALITY_OF = new Map(
  MODALITIES.flatMap((modality) => EXTENSIONS[modality].map((ending) => [ending, modality] as const)),
);

/** Judges by the ending of the name. null: not a kind of media that we open. */
export function modalityOf(path: string): Modality | null {
  return MODALITY_OF.get(extname(path).slice(1).toLowerCase()) ?? null;
}

/** A media file in a form that a model can take in. */
export interface OpenedMedia {
  modality: Modality;
  /** JPEG files as base64: the image itself, or moments of a video. */
  images: string[];
  /** When the images of a video were taken, in seconds. */
  moments: number[];
  /** What is said. null if there is no sound, or if nobody listened. */
  speech: { seconds: number; text: string }[] | null;
  /** The length of a recording or video. */
  seconds: number;
}

/**
 * Explains to the model what it receives. A message can have the images of
 * several files, so they are numbered, starting with `firstImage`.
 */
export function describeMedia(
  name: string,
  media: OpenedMedia,
  firstImage: number,
  maxLength = Infinity,
): string {
  const { modality, moments, speech, seconds } = media;
  if (modality === 'image') return `Image ${firstImage} is ${name}.`;

  const lines: string[] = [];
  if (modality === 'video') {
    const times = moments.map((moment, i) => `image ${firstImage + i} at ${clock(moment)}`);
    lines.push(`${name} is a video of ${duration(seconds)}. You see: ${times.join(', ')}.`);
  } else {
    lines.push(`${name} is a recording of ${duration(seconds)}.`);
  }
  if (speech === null) lines.push('It has no sound.');
  else if (speech.length === 0) lines.push('Nobody speaks in it.');
  else {
    lines.push('What is said in it:');
    let length = 0;
    for (const { seconds: at, text } of speech) {
      const line = `[${clock(at)}] ${text}`;
      length += line.length;
      if (length > maxLength) {
        lines.push(`(what is said after ${clock(at)} is left out, because it is too long)`);
        break;
      }
      lines.push(line);
    }
  }
  return lines.join('\n');
}

const duration = (seconds: number) =>
  seconds < 60 ? `${Math.round(seconds)} seconds` : `${clock(seconds)} minutes`;

/** 83.4 becomes "1:23". */
function clock(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
