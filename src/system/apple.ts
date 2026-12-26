import { tmpdir } from 'node:os';
import { APPLE_TOOLS } from './paths.js';
import { runProcess } from './run-process.js';

const TIMEOUT_MS = 10 * 60_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

export interface AppleOptions {
  /** Text for the program's standard input. */
  input?: string;
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
}

/** Runs one command of the Swift helper. Throws with its explanation. */
export const runAppleTool = (args: string[], options?: AppleOptions): Promise<string> =>
  runOrThrow(APPLE_TOOLS, args, options);

/** Runs a program and returns its output. Throws if it fails. */
export async function runOrThrow(
  program: string,
  args: string[],
  { input, signal, env }: AppleOptions = {},
): Promise<string> {
  const { exitCode, output, timedOut } = await runProcess(program, args, {
    folder: tmpdir(),
    env: { ...process.env, LANG: 'en_US.UTF-8', ...env },
    input,
    signal,
    timeoutMs: TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  });
  signal?.throwIfAborted();
  if (exitCode === 0) return output;
  throw new Error(timedOut ? 'It took too long' : output.trim() || `Failed with exit code ${exitCode}`);
}
