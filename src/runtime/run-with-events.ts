import type { Graph } from '../graph/graph.js';
import type { ApprovalRequest } from './approval.js';
import type { SessionEvent, TimedEvent } from './events.js';
import { runGraph, type RunOptions, type RunResult } from './run-graph.js';

export interface EventRunOptions extends Omit<RunOptions, 'onGate' | 'onEvent'> {
  /** Asks a person. `id` is the one in the "gate" event. */
  onApproval: (request: ApprovalRequest, id: number) => Promise<boolean>;
  /** Has to be different every time, also between runs. */
  nextGateId: () => number;
  onEvent: (event: TimedEvent) => void;
  /** Adds an event from elsewhere to the run, once it has started. */
  onStart?: (add: (event: SessionEvent) => void) => void;
}

/**
 * Runs a graph and reports the complete story of the run, from "start" to
 * "end". Whoever has all events can show any moment of it.
 */
export async function runWithEvents(graph: Graph, options: EventRunOptions): Promise<RunResult> {
  const { onApproval, nextGateId, onEvent, onStart, ...rest } = options;
  const startedAt = performance.now();
  const add = (event: SessionEvent) =>
    onEvent({ at: Math.round(performance.now() - startedAt), ...event });

  add({ type: 'start', prompt: options.prompt });
  onStart?.(add);
  let result: RunResult;
  try {
    result = await runGraph(graph, {
      ...rest,
      onEvent: add,
      onGate: async (request) => {
        const node = request.gate;
        const id = nextGateId();
        add({ type: 'gate', id, node, request });
        const approved = await onApproval(request, id);
        add({ type: 'decision', id, node, approved });
        return approved ? request.text : null;
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    add({ type: 'end', reason: 'failed', error: message });
    throw error;
  }
  add({ type: 'end', reason: result.reason, error: null });
  return result;
}
