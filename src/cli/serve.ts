import { parseArgs } from 'node:util';
import { findModel } from '../engines/find-model.js';
import { startOpenAIServer } from '../http/openai-server.js';
import { ModelPool } from '../runtime/model-pool.js';
import { describeLoading, parsePort, watchMemory } from './helpers.js';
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

  // A model is made for one part of the chip, so we need not ask which.
  const choice = {
    target: findModel(values.model)?.target ?? 'metal-gpu',
    model: values.model,
  } as const;
  const models = new ModelPool({ onLoading: (each) => console.log(describeLoading(each)) });
  onShutdown(() => models.close());
  await models.load([choice]);
  watchMemory((level) => models.setMemoryPressure(level));

  const server = await startOpenAIServer({
    engine: {
      generate: (request, signal) => models.generate({ ...request, ...choice }, signal),
    },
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
