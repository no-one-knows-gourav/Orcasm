import { isUtf8 } from 'node:buffer';
import { spawn } from 'node:child_process';

// Our programs have process groups of their own, so they would outlive us.
const stopAll = new Set<() => void>();
process.on('exit', () => stopAll.forEach((stop) => stop()));

export interface ProcessOptions {
  folder: string;
  /** Default: the same environment as ours. */
  env?: Record<string, string | undefined>;
  /** Text for the program's standard input. */
  input?: string;
  timeoutMs: number;
  /** If there is more output, only the end is kept. */
  maxOutputBytes: number;
  signal?: AbortSignal;
  /** Once the program ends, also stop what it left running in the background. */
  stopLeftovers?: boolean;
}

export interface ProcessResult {
  /** null if the program was stopped before it could finish. */
  exitCode: number | null;
  /** Normal output and error output together, in order. */
  output: string;
  outputWasCut: boolean;
  /** False if some bytes are not text, and `output` is therefore not exact. */
  isText: boolean;
  timedOut: boolean;
}

/** Runs a program until it ends. Rejects only if it cannot be started. */
export async function runProcess(
  program: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const { folder, env, input = '', timeoutMs, maxOutputBytes, signal } = options;
  const { stopLeftovers = false } = options;
  // "detached" gives it a process group of its own, so that we can also stop
  // the programs that it starts in turn.
  const child = spawn(program, args, { cwd: folder, env, detached: true });
  const stop = () => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL'); // minus: the group
    } catch {
      // It has ended already.
    }
  };

  stopAll.add(stop);
  if (stopLeftovers) child.on('exit', stop);

  let output = Buffer.alloc(0);
  let outputWasCut = false;
  const collect = (chunk: Buffer) => {
    output = Buffer.concat([output, chunk]);
    if (output.length <= maxOutputBytes) return;
    output = output.subarray(-maxOutputBytes);
    outputWasCut = true;
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.stdin.on('error', () => {}); // it may end without reading its input
  child.stdin.end(input);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  signal?.addEventListener('abort', stop);
  if (signal?.aborted) stop();

  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    return {
      exitCode,
      output: output.toString('utf8'),
      outputWasCut,
      isText: isUtf8(output),
      timedOut,
    };
  } finally {
    clearTimeout(timer);
    stopAll.delete(stop);
    signal?.removeEventListener('abort', stop);
  }
}
