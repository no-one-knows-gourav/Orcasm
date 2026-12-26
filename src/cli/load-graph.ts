import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Graph } from '../graph/graph.js';

/** Runs the file and returns the graph that it exports. */
export async function loadGraph(file: string): Promise<Graph> {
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
