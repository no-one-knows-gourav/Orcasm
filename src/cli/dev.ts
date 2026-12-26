import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { startDevServer, type DevServerOptions } from '../dev/dev-server.js';
import { describeGraph } from '../dev/events.js';
import { Session } from '../dev/session.js';
import { createRecorder, readTrace } from '../dev/trace.js';
import { FakeEngine } from '../engines/fake-engine.js';
import { MlxEngine } from '../engines/mlx-engine.js';
import type { Graph } from '../graph/graph.js';
import { checkSupported } from '../runtime/run-graph.js';
import { createScheduler, parsePort, watchMemory } from './scheduling.js';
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
  const graph = await loadGraph(onlyFile(positionals, 'orcasm dev team.js'));
  checkSupported(graph);

  const model = graph.nodes.find((node) => node.kind === 'agent')?.model;
  const engine =
    values.fake || !model ? new FakeEngine(FAKE_TOKEN_DELAY_MS) : new MlxEngine({ model });
  if (engine instanceof MlxEngine) {
    onShutdown(() => engine.close());
    console.log(`Loading ${model} ...`);
    await engine.start();
  }

  const description = describeGraph(graph);
  const folder = process.cwd();
  const session = new Session({
    graph,
    scheduler: createScheduler(engine),
    folder,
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

async function loadGraph(file: string): Promise<Graph> {
  let exported: Record<string, unknown>;
  try {
    exported = await import(pathToFileURL(resolve(file)).href);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'ERR_UNKNOWN_FILE_EXTENSION' && /^\.[cm]?ts$/.test(extname(file))) {
      throw new Error(
        `This version of Node.js cannot run TypeScript files directly. Compile ${file} ` +
          'to JavaScript first, or set NODE_OPTIONS=--experimental-strip-types',
      );
    }
    throw error;
  }
  const graphs = [...new Set(Object.values(exported).filter(isGraph))];
  if (graphs.length !== 1) {
    throw new Error(
      `${file} must export exactly one graph made with defineGraph, but it exports ${graphs.length}`,
    );
  }
  return graphs[0]!;
}

// The file may use another copy of Orcasm than we do, so we look at the shape.
function isGraph(value: unknown): value is Graph {
  const graph = value as Partial<Graph> | null;
  return (
    typeof graph === 'object' &&
    graph !== null &&
    typeof graph.name === 'string' &&
    Array.isArray(graph.nodes) &&
    Array.isArray(graph.edges)
  );
}
