import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { startDevServer, type DevServerOptions } from '../dev/dev-server.js';
import { describeGraph } from '../runtime/events.js';
import { Session } from '../dev/session.js';
import { createRecorder, readTrace } from '../dev/trace.js';
import { openMediaWithoutModels } from '../media/open-media.js';
import { checkAgents } from '../runtime/diagnose-team.js';
import { describeHardware, findMemoryProblem } from '../runtime/estimate-memory.js';
import { createFakeEngine, ModelPool, modelsOf } from '../runtime/model-pool.js';
import { describeLoading, parsePort, watchMemory } from './helpers.js';
import { loadGraph } from './load-graph.js';
import { onShutdown } from './shutdown.js';

const DEFAULT_PORT = '7070';
const FAKE_TOKEN_DELAY_MS = 60;

/** Shows the graph that a file exports, and runs it when asked in the browser. */
export async function dev(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      port: { type: 'string', short: 'p', default: DEFAULT_PORT },
      record: { type: 'string' },
      'include-text': { type: 'boolean', default: false },
      fake: { type: 'boolean', default: false },
    },
  });
  const port = parsePort(values.port);
  if (values['include-text'] && !values.record) {
    throw new Error('--include-text needs --record <folder>');
  }
  const file = onlyFile(positionals, 'orcasm dev team.mjs');
  const graph = await loadGraph(file);
  const models = new ModelPool({
    onLoading: (choice) => values.fake || console.log(describeLoading(choice)),
    createEngine: values.fake ? () => createFakeEngine(FAKE_TOKEN_DELAY_MS) : undefined,
  });
  onShutdown(() => models.close());
  const problem = values.fake ? null : findMemoryProblem(graph);
  if (problem) console.log(`Warning: ${problem}`);
  if (!values.fake) checkAgents(graph);
  await models.load(modelsOf(graph));

  // Without models, there is no memory to show.
  const hardware = values.fake ? undefined : describeHardware(graph);
  const description = { ...describeGraph(graph), hardware };
  const folder = process.cwd();
  const session = new Session({
    graph,
    scheduler: models,
    folder,
    openMedia: values.fake ? openMediaWithoutModels : undefined,
    // Or an agent could give itself more permissions for the next start.
    protect: [resolve(file)],
    onEvent: values.record
      ? createRecorder({
          graph: description,
          folder: resolve(values.record),
          includeText: values['include-text'],
          onError: (error) => console.error('Recording stopped:', error),
        })
      : undefined,
  });
  onShutdown(() => session.stop());
  watchMemory((level) => session.setMemoryPressure(level));
  await show({ graph: description, folder, source: session, port });
}

/** Shows a run that was recorded with `orcasm dev --record`. */
export async function replay(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { port: { type: 'string', short: 'p', default: DEFAULT_PORT } },
  });
  const port = parsePort(values.port);
  const { graph, events } = readTrace(onlyFile(positionals, 'orcasm replay run.ndjson'));
  await show({ graph, folder: null, source: { recorded: events }, port });
}

async function show(options: Omit<DevServerOptions, 'onError'>): Promise<void> {
  const server = await startDevServer({
    ...options,
    onError: (error) => console.error('Request failed:', error),
  });
  onShutdown(() => server.close());
  console.log(`Ready. Press Ctrl+C to stop.

  Open     ${server.url}
  ${options.folder ? `Folder   ${options.folder}\n\n` : '\n'}Keep this link to yourself: whoever opens it can run the team and approve commands.`);
}

function onlyFile(positionals: string[], example: string): string {
  const [file] = positionals;
  if (!file || positionals.length > 1) throw new Error(`Name one file, for example: ${example}`);
  return file;
}
