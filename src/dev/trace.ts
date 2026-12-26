import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphDescription, TimedEvent } from '../runtime/events.js';

/** Raise this when events change, because the page can't show the old ones. */
const VERSION = 2;

export interface Trace {
  graph: GraphDescription;
  events: TimedEvent[];
}

export interface RecorderOptions {
  graph: GraphDescription;
  folder: string;
  /** Prompts, answers, file contents and commands can contain secrets. */
  includeText: boolean;
  /** Called at most once per run. The run continues without being recorded. */
  onError: (error: unknown) => void;
}

/** Returns a function that saves events, with one file for every run. */
export function createRecorder(options: RecorderOptions): (event: TimedEvent) => void {
  const { graph, folder, includeText, onError } = options;
  let file: string | null = null;
  return (event) => {
    try {
      if (event.type === 'start') {
        file = null;
        mkdirSync(folder, { recursive: true });
        const time = new Date().toISOString().replace(/[:.]/g, '-');
        const path = join(folder, `${graph.name.replace(/[^\w-]+/g, '-')}-${time}.ndjson`);
        const header = {
          orcasmTrace: VERSION,
          graph: includeText ? graph : hideTextOfGraph(graph),
        };
        // "wx" never overwrites a file. Only this user may read it.
        writeFileSync(path, `${JSON.stringify(header)}\n`, { flag: 'wx', mode: 0o600 });
        file = path;
      }
      if (!file) return;
      const saved = includeText ? event : hideText(event);
      appendFileSync(file, `${JSON.stringify(saved)}\n`);
    } catch (error) {
      file = null;
      onError(error);
    }
  };
}

export function readTrace(path: string): Trace {
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  const [header, ...events] = lines.flatMap((line, index) => {
    try {
      return [JSON.parse(line)];
    } catch {
      // The last line can be incomplete if the program was stopped abruptly.
      if (index === lines.length - 1 && index > 0) return [];
      throw new Error(`${path} is not a recorded run`);
    }
  });
  if (typeof header?.orcasmTrace !== 'number') throw new Error(`${path} is not a recorded run`);
  if (header.orcasmTrace !== VERSION) {
    throw new Error(`${path} was recorded by a different version of orcasm and can't be replayed`);
  }
  return { graph: header.graph, events };
}

const hidden = (text: string) => `[${text.length} characters hidden]`;

function hideTextOfGraph(graph: GraphDescription): GraphDescription {
  const nodes = graph.nodes.map((node) => {
    if (node.kind === 'agent') return { ...node, instructions: hidden(node.instructions) };
    return node.command === null ? node : { ...node, command: hidden(node.command) };
  });
  return { ...graph, nodes };
}

/** Keeps who did what and when, but not the content. */
function hideText(event: TimedEvent): TimedEvent {
  switch (event.type) {
    case 'start':
      return { ...event, prompt: hidden(event.prompt) };
    case 'token':
      return { ...event, text: '•'.repeat(event.text.length) };
    case 'message':
      return { ...event, text: hidden(event.text) };
    case 'action': {
      const target = event.action === 'run' ? hidden(event.target) : event.target;
      const input = event.input === undefined ? {} : { input: hidden(event.input) };
      return { ...event, ...input, target, result: hidden(event.result) };
    }
    case 'gate': {
      const { request } = event;
      const hideCommand = <T extends { command: string }>(item: T): T => ({
        ...item,
        command: hidden(item.command),
      });
      return {
        ...event,
        request: {
          ...request,
          text: hidden(request.text),
          command: request.command === null ? null : hidden(request.command),
          commandsRun: request.commandsRun.map(hideCommand),
          toolsUsed: request.toolsUsed.map((use) => ({ ...use, input: hidden(use.input) })),
          scripts: request.scripts.map(hideCommand),
          changes: request.changes.map(({ path, before, after }) => ({
            path,
            before: before === null ? null : hidden(before),
            after: hidden(after),
          })),
        },
      };
    }
    case 'end':
      return { ...event, error: event.error === null ? null : hidden(event.error) };
    case 'state':
    case 'answer':
    case 'decision':
    case 'pressure':
      return event;
  }
}
