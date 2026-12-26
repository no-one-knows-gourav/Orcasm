import { constants, createWriteStream } from 'node:fs';
import { mkdtemp, open, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { modalityOf, type Modality } from './media.js';

const MAX_BYTES = 2 * 1024 ** 3;
const MAX_LOOKED_AT = 50_000;
const MAX_SUGGESTED = 10;

const isUninteresting = (name: string) => name.startsWith('.') || name === 'node_modules';

/** Is it hidden, or part of something that was installed? */
export const isHidden = (path: string) => path.split(sep).some(isUninteresting);

/** Looks through the project folder. Gives up in huge ones. */
export async function findInProject(
  root: string,
  isWanted: (path: string) => boolean,
  most: number,
): Promise<string[]> {
  const found: string[] = [];
  const folders = [root];
  let looked = 0;
  while (folders.length > 0 && looked < MAX_LOOKED_AT) {
    const folder = folders.shift()!;
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    looked += entries.length + 1;
    for (const entry of entries) {
      if (isUninteresting(entry.name)) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) folders.push(path);
      if (entry.isFile() && isWanted(relative(root, path))) found.push(relative(root, path));
      if (found.length === most) return found;
    }
  }
  return found;
}

/** Gives `use` a folder for temporary files, and deletes it afterwards. */
export async function withTemporaryFolder<T>(use: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'orcasm-media-')); // only for this user
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Copies a media file that an agent asked for out of the project folder, and
 * returns the path of the copy.
 *
 * Agents may open media without a permission for files, so this checks that
 * nothing else can be reached this way: no other kinds of files, nothing
 * outside of the project, also not through links, and nothing hidden. We use a
 * copy because an agent could exchange the file after our checks.
 */
export async function copyProjectMedia(
  folder: string,
  target: string,
  allowed: readonly Modality[],
  temporary: string,
): Promise<string> {
  const [root, path] = await Promise.all([
    realpath(folder),
    realpath(resolve(folder, target)).catch(() => null),
  ]);
  if (path === null) {
    // Models guess names. Seeing the real ones helps them to correct that.
    const isAllowed = (name: string) => allowed.includes(modalityOf(name)!);
    const names = await findInProject(root, isAllowed, MAX_SUGGESTED);
    const hint = names.length > 0 ? ` There are: ${names.join(', ')}` : '';
    throw new Error(`This file does not exist.${hint}`);
  }
  const inFolder = relative(root, path);
  if (inFolder === '..' || inFolder.startsWith(`..${sep}`)) {
    throw new Error('This file is outside of the project folder');
  }
  if (inFolder.split(sep).some((part) => part.startsWith('.'))) {
    throw new Error('Hidden files cannot be opened');
  }
  const modality = modalityOf(path);
  if (!modality || !allowed.includes(modality)) {
    throw new Error(`You can only open files of these kinds: ${allowed.join(', ')}`);
  }

  // O_NONBLOCK: do not wait forever if this is not a normal file.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(path, flags);
  try {
    const opened = await file.stat();
    // Did we really open what we checked?
    const [pathNow, now] = await Promise.all([realpath(path), stat(path)]);
    if (pathNow !== path || now.ino !== opened.ino || now.dev !== opened.dev || !opened.isFile()) {
      throw new Error('This file cannot be opened');
    }
    if (opened.size > MAX_BYTES) throw new Error('This file is too large');
    const copy = join(temporary, `input${extname(path)}`);
    await pipeline(file.createReadStream({ autoClose: false }), createWriteStream(copy, { mode: 0o600 }));
    return copy;
  } finally {
    await file.close();
  }
}
