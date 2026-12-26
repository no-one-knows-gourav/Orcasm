import { spawn } from 'node:child_process';
import { readMessages } from '../transport/ndjson.js';
import { MEMORY_MONITOR } from './paths.js';

/** How short of memory the whole Mac is, according to macOS. */
export type MemoryPressure = 'normal' | 'warn' | 'critical';

export interface MemoryMonitorOptions {
  /** Called with the level at the start, and whenever it changes. */
  onLevel: (level: MemoryPressure) => void;
  /** Called if monitoring stops working. Everything else can carry on. */
  onError: (error: Error) => void;
  /** Program and arguments. Replaced in tests. */
  command?: [string, ...string[]];
}

export interface MemoryMonitor {
  close(): Promise<void>;
}

/** Starts the Swift helper, which listens to macOS. See native/. */
export function watchMemoryPressure(options: MemoryMonitorOptions): MemoryMonitor {
  const { onLevel, onError, command = [MEMORY_MONITOR] } = options;
  const [program, ...args] = command;
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = new Promise<void>((resolve) => child.on('close', () => resolve()));
  let closed = false;
  let problem = 'it stopped unexpectedly';

  child.on('error', (error) => (problem = error.message));
  child.stdin.on('error', () => {});

  async function listen(): Promise<void> {
    try {
      for await (const message of readMessages(child.stdout)) {
        if (!closed) onLevel(message.level as MemoryPressure);
      }
    } catch (error) {
      problem = String(error);
    }
    child.kill();
    await exited;
    if (closed) return;
    // Without news, assume the best. Otherwise a last "critical" would hold
    // up background work forever.
    onLevel('normal');
    onError(new Error(`Cannot watch memory pressure: ${problem}`));
  }
  void listen();

  return {
    async close() {
      closed = true;
      child.stdin.end(); // the helper exits when its input ends
      await exited;
    },
  };
}
