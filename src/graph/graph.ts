import type { GraphNode } from './nodes.js';

const CHANNELS = [
  'IPC_CONTROL',
  'HUMAN_CHECKPOINT',
  'EXEC_STDOUT_PIPE',
  'DIAGNOSTIC_REPORT',
] as const;

/**
 * What travels along an edge:
 * - `IPC_CONTROL`: instructions for another agent
 * - `HUMAN_CHECKPOINT`: work that a person must approve
 * - `EXEC_STDOUT_PIPE`: the output of a human gate's command
 * - `DIAGNOSTIC_REPORT`: an agent's findings
 */
export type Channel = (typeof CHANNELS)[number];

export interface Edge {
  readonly from: GraphNode;
  readonly to: GraphNode;
  readonly channel: Channel;
}

/** A finished, checked description of a team. It cannot be changed. */
export interface Graph {
  readonly name: string;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly Edge[];
}

/** Collects nodes and edges inside `defineGraph`. */
export interface GraphBuilder {
  /** Adds a node without connecting it, for example a lone agent. */
  add(node: GraphNode): void;
  /** Adds an edge: `g.connect(a).to(b).via('IPC_CONTROL')`. */
  connect(from: GraphNode): {
    to(to: GraphNode): { via(channel: Channel): void };
  };
}

/**
 * Describes a team of agents and how they work together.
 * Throws if the description contains a mistake. Does not run anything.
 */
export function defineGraph(
  name: string,
  build: (g: GraphBuilder) => void,
): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges: Edge[] = [];
  // One entry per connect() call that has not reached via() yet.
  const unfinished = new Set<{ from: GraphNode }>();

  const fail = (problem: string): never => {
    throw new Error(`Graph "${name}": ${problem}`);
  };

  const add = (node: GraphNode) => {
    const existing = nodes.get(node.name);
    if (existing && existing !== node) fail(`two nodes are named "${node.name}"`);
    nodes.set(node.name, node);
  };

  const addEdge = (edge: Edge) => {
    const problem = findEdgeProblem(edge, edges);
    if (problem) fail(`${edge.from.name} → ${edge.to.name}: ${problem}`);
    add(edge.from);
    add(edge.to);
    edges.push(Object.freeze(edge));
  };

  const result: unknown = build({
    add,
    connect(from) {
      const call = { from };
      unfinished.add(call);
      return {
        to: (to) => ({
          via(channel) {
            addEdge({ from, to, channel });
            unfinished.delete(call);
          },
        }),
      };
    },
  });

  // These mistakes would otherwise lose part of the graph without a word.
  if (result instanceof Promise) {
    result.catch(() => {}); // we already report a problem
    fail('the build function must not be async');
  }
  for (const { from } of unfinished) {
    fail(`connect(${from.name}) must be followed by .to(...).via(...)`);
  }
  if (nodes.size === 0) fail('it has no nodes');

  return Object.freeze({
    name,
    nodes: Object.freeze([...nodes.values()]),
    edges: Object.freeze(edges),
  });
}

function findEdgeProblem(
  { from, to, channel }: Edge,
  others: readonly Edge[],
): string | null {
  if (!CHANNELS.includes(channel)) {
    return `unknown channel "${channel}", use one of ${CHANNELS.join(', ')}`;
  }
  if (from === to) return 'a node cannot be connected to itself';
  if (others.some((e) => e.from === from && e.to === to && e.channel === channel)) {
    return `already connected via ${channel}`;
  }
  if ((channel === 'HUMAN_CHECKPOINT') !== (to.kind === 'human-gate')) {
    return 'HUMAN_CHECKPOINT and human gates belong together: use it to enter a gate, and only then';
  }
  if (
    channel === 'EXEC_STDOUT_PIPE' &&
    !(from.kind === 'human-gate' && from.command !== null)
  ) {
    return 'EXEC_STDOUT_PIPE must come from a human gate that has a command';
  }
  return null;
}
