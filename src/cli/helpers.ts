import type { ModelChoice } from '../runtime/model-pool.js';
import { watchMemoryPressure, type MemoryPressure } from '../system/memory-monitor.js';
import { onShutdown } from './shutdown.js';

/** Says what is being loaded, and that patience may be needed. */
export function describeLoading({ target, model }: ModelChoice): string {
  if (target !== 'ane-coreml') return `Loading ${model} ...`;
  return `Loading ${model} for the Neural Engine ...
  The first time, macOS has to prepare the model for this Mac. That takes a few minutes.`;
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
