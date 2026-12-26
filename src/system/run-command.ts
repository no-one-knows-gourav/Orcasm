import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// execFile reports its result through a callback. promisify converts it into
// a function that returns a Promise, so we can use `await`.
const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 10_000;

/**
 * Runs a program and returns what it printed, or null if it is missing,
 * fails or takes too long.
 */
export async function runCommand(
  program: string,
  args: string[],
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(program, args, {
      timeout: TIMEOUT_MS,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}
