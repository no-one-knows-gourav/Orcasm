import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Everything that Orcasm keeps outside of projects. */
export const CACHE_FOLDER = join(homedir(), '.cache', 'orcasm');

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

/** Another one, for images, sound and the clipboard. */
export const APPLE_TOOLS = fileURLToPath(
  new URL('../../native/build/apple-tools', import.meta.url),
);

/** The program that writes down what is said in a recording. */
export const TRANSCRIBE = fileURLToPath(new URL('../../python/transcribe.py', import.meta.url));

/** The exact Python packages that `orcasm setup` installs. */
export const REQUIREMENTS_FOLDER = fileURLToPath(new URL('../../python/requirements', import.meta.url));

/** The page that `orcasm dev` shows. */
export const WEB_FOLDER = fileURLToPath(new URL('../../web', import.meta.url));

/** The project that `orcasm init practice` copies. */
export const PRACTICE_FOLDER = fileURLToPath(new URL('../../examples/practice-project', import.meta.url));

/** The programs that `orcasm init` copies. */
export const TEMPLATES_FOLDER = fileURLToPath(new URL('../../templates', import.meta.url));

/** Prefers Orcasm's own Python, and falls back to the one on the PATH. */
export function findPython(): string {
  const venvPython = join(VENV_FOLDER, 'bin', 'python');
  return existsSync(venvPython) ? venvPython : 'python3';
}
