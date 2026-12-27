import type { Channel, Graph } from '../graph/graph.js';
import type { AgentNode, HumanGateNode } from '../graph/nodes.js';
import type { ApprovalRequest } from './approval.js';
import type { RunEvent, RunResult } from './run-graph.js';
import type { MemoryPressure } from '../system/memory-monitor.js';

/** Everything that can happen in a run, as shown in the browser and recorded. */
export type SessionEvent =
  | RunEvent
  | { type: 'start'; prompt: string }
  /** A person has to decide. */
  | { type: 'gate'; id: number; node: string; request: ApprovalRequest }
  | { type: 'decision'; id: number; node: string; approved: boolean }
  | { type: 'pressure'; level: MemoryPressure }
  | { type: 'end'; reason: RunResult['reason'] | 'failed'; error: string | null };

/** `at` counts milliseconds since the start of the run. */
export type TimedEvent = SessionEvent & { at: number };

/** The parts of a graph that the browser needs, as plain data. */
export interface GraphDescription {
  name: string;
  nodes: (AgentDescription | GateDescription)[];
  edges: { from: string; to: string; channel: Channel }[];
  /** Only known by `orcasm dev`. */
  hardware?: HardwareDescription;
}

export interface HardwareDescription {
  /** All of the memory of this Mac. */
  memoryMB: number;
  /** About how much each model needs, by name. Agents with the same model share it. */
  modelsMB: Record<string, number>;
}

type AgentDescription = Pick<
  AgentNode,
  | 'kind'
  | 'name'
  | 'engine'
  | 'model'
  | 'instructions'
  | 'priority'
  | 'capabilities'
  | 'modalities'
  | 'resources'
> & { tools: { name: string; description: string; readOnly: boolean }[] };
type GateDescription = Pick<HumanGateNode, 'kind' | 'name' | 'message' | 'command'>;

/** The graph as plain data, for example to send it to a browser. */
export function describeGraph(graph: Graph): GraphDescription {
  return {
    name: graph.name,
    nodes: graph.nodes.map((node) => {
      if (node.kind === 'human-gate') {
        const { kind, name, message, command } = node;
        return { kind, name, message, command };
      }
      const { kind, name, engine, model, instructions, priority, capabilities, resources } = node;
      const { modalities } = node;
      const tools = node.tools.map(({ name, description, readOnly }) => ({ name, description, readOnly }));
      return { kind, name, engine, model, instructions, priority, capabilities, modalities, tools, resources };
    }),
    edges: graph.edges.map(({ from, to, channel }) => ({
      from: from.name,
      to: to.name,
      channel,
    })),
  };
}
