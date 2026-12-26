import { parseArgs } from 'node:util';
import { MlxEngine } from '../engines/mlx-engine.js';
import { startOpenAIServer } from '../http/openai-server.js';
import { createScheduler, parsePort, watchMemory } from './scheduling.js';
import { onShutdown } from './shutdown.js';

const DEFAULT_MODEL = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
const DEFAULT_PORT = '8080';

/** Loads a model and serves it until the program is stopped. */
export async function serve(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      model: { type: 'string', short: 'm', default: DEFAULT_MODEL },
      port: { type: 'string', short: 'p', default: DEFAULT_PORT },
    },
  });
  const port = parsePort(values.port);

  const engine = new MlxEngine({ model: values.model });
  onShutdown(() => engine.close());

  console.log(`Loading ${values.model} ...`);
  await engine.start();

  const scheduler = createScheduler(engine);
  watchMemory((level) => scheduler.setMemoryPressure(level));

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
