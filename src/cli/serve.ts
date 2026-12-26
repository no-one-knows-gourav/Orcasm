import { totalmem } from 'node:os';
import { parseArgs } from 'node:util';
import { MlxEngine } from '../engines/mlx-engine.js';
import { startOpenAIServer } from '../http/openai-server.js';
import { Scheduler } from '../scheduler/scheduler.js';
import { watchMemoryPressure } from '../system/memory-monitor.js';
import { onShutdown } from './shutdown.js';

const DEFAULT_MODEL = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const DEFAULT_PORT = '8080';
// Leave most of the memory to the model itself and to other apps.
const CONTEXT_SHARE_OF_MEMORY = 1 / 4;

/** Loads a model and serves it until the program is stopped. */
export async function serve(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      model: { type: 'string', short: 'm', default: DEFAULT_MODEL },
      port: { type: 'string', short: 'p', default: DEFAULT_PORT },
    },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid port: ${values.port}`);
  }

  const engine = new MlxEngine({ model: values.model });
  onShutdown(() => engine.close());

  console.log(`Loading ${values.model} ...`);
  await engine.start();

  const scheduler = new Scheduler(engine, {
    maxContextMB: (totalmem() / 1e6) * CONTEXT_SHARE_OF_MEMORY,
  });
  const monitor = watchMemoryPressure({
    onLevel(level) {
      if (level !== scheduler.memoryPressure) console.log(`Memory pressure: ${level}`);
      scheduler.setMemoryPressure(level);
    },
    onError: (error) => console.error(error.message),
  });
  onShutdown(() => monitor.close());

  const server = await startOpenAIServer({
    engine: scheduler,
    modelId: values.model,
    port,
    onError: (error) => console.error('Request failed:', error),
  });
  onShutdown(() => server.close());

  console.log(`Ready. Press Ctrl+C to stop.

  Base URL  ${server.url}
  Model     ${values.model}
  API key   not checked, any text works`);
}
