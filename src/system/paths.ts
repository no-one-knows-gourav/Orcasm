import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Orcasm's own Python environment, separate from the user's Pythons. */
export const VENV_FOLDER = join(homedir(), '.cache', 'orcasm', 'venv');

/** Prefers Orcasm's own Python, and falls back to the one on the PATH. */
export function findPython(): string {
  const venvPython = join(VENV_FOLDER, 'bin', 'python');
  return existsSync(venvPython) ? venvPython : 'python3';
}
