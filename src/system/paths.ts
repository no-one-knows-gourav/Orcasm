import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CACHE_FOLDER = join(homedir(), '.cache', 'orcasm');

/**
 * Our own programs, which run without a sandbox. An agent that could change
 * them could do anything the next time that they start.
 */
export const OWN_FOLDERS = [
  ...['dist', 'native', 'python', 'web'].map((name) =>
    fileURLToPath(new URL(`../../${name}`, import.meta.url)),
  ),
  CACHE_FOLDER,
];

/** Orcasm's own Python environment, separate from the user's Pythons. */
export const VENV_FOLDER = join(CACHE_FOLDER, 'venv');

/** Where paused agents' contexts go when memory is needed for others. */
export const CONTEXTS_FOLDER = join(CACHE_FOLDER, 'contexts');

/** The compiled Swift helper. It is shipped inside the package. */
export const MEMORY_MONITOR = fileURLToPath(
  new URL('../../native/build/memory-monitor', import.meta.url),
);

/** The page that `orcasm dev` shows. */
export const WEB_FOLDER = fileURLToPath(new URL('../../web', import.meta.url));

/** Prefers Orcasm's own Python, and falls back to the one on the PATH. */
export function findPython(): string {
  const venvPython = join(VENV_FOLDER, 'bin', 'python');
  return existsSync(venvPython) ? venvPython : 'python3';
}
