import { totalmem } from 'node:os';
import { findModel } from '../engines/find-model.js';
import type { Graph } from '../graph/graph.js';
import type { HardwareDescription } from './events.js';
import { CONTEXT_SHARE_OF_MEMORY } from './model-pool.js';

// macOS and other apps need the rest.
const USABLE_SHARE_OF_MEMORY = 0.8;

export interface MemoryEstimate {
  modelsMB: number;
  contextsMB: number;
  availableMB: number;
}

/** About how much memory a team needs. Models that are not here count as 0. */
export function estimateMemory(graph: Graph, totalMB = totalmem() / 1e6): MemoryEstimate {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  // Agents with the same model share it.
  const models = new Set(agents.map(({ model }) => model));
  const modelsMB = [...models].reduce((sum, name) => sum + (findModel(name)?.sizeMB ?? 0), 0);
  // If agents want more than this, some of them are moved to disk.
  const wantedMB = agents.reduce((sum, { resources }) => sum + resources.softCapMB, 0);
  return {
    modelsMB,
    contextsMB: Math.round(Math.min(wantedMB, totalMB * CONTEXT_SHARE_OF_MEMORY)),
    availableMB: Math.round(totalMB * USABLE_SHARE_OF_MEMORY),
  };
}

/** What the page needs to show how much of this Mac an agent uses. */
export function describeHardware(graph: Graph): HardwareDescription {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  const sizes = agents.flatMap(({ model }): [string, number][] => {
    const found = findModel(model);
    return found ? [[model, found.sizeMB]] : [];
  });
  return { memoryMB: Math.round(totalmem() / 1e6), modelsMB: Object.fromEntries(sizes) };
}

/** Returns null if the team should fit. */
export function findMemoryProblem(graph: Graph, totalMB?: number): string | null {
  const { modelsMB, contextsMB, availableMB } = estimateMemory(graph, totalMB);
  if (modelsMB + contextsMB <= availableMB) return null;
  const inGB = (mb: number) => `${(mb / 1000).toFixed(1)} GB`;
  return (
    `${graph.name} may need ${inGB(modelsMB + contextsMB)} of memory, but only ` +
    `${inGB(availableMB)} should be used on this Mac. Use smaller models or fewer different ones.`
  );
}
