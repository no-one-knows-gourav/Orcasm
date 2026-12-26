import { totalmem } from 'node:os';
import type { Engine } from '../engines/engine.js';
import { Scheduler } from '../scheduler/scheduler.js';
import { watchMemoryPressure, type MemoryPressure } from '../system/memory-monitor.js';
import { onShutdown } from './shutdown.js';

// Leave most of the memory to the model itself and to other apps.
const CONTEXT_SHARE_OF_MEMORY = 1 / 4;

export function createScheduler(engine: Engine): Scheduler {
  return new Scheduler(engine, {
    maxContextMB: (totalmem() / 1e6) * CONTEXT_SHARE_OF_MEMORY,
  });
}

/** Reports the memory pressure whenever it changes, until the program ends. */
export function watchMemory(onChange: (level: MemoryPressure) => void): void {
  let current: MemoryPressure = 'normal';
  const monitor = watchMemoryPressure({
    onLevel(level) {
      if (level === current) return;
      current = level;
      console.log(`Memory pressure: ${level}`);
      onChange(level);
    },
    onError: (error) => console.error(error.message),
  });
  onShutdown(() => monitor.close());
}

export function parsePort(text: string): number {
  const port = Number(text);
  if (text.trim() === '' || !Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid port: ${text}`);
  }
  return port;
}
