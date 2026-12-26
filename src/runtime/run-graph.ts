import {
  createRequest,
  type ChatMessage,
  type GenerationEvent,
} from '../engines/engine.js';
import type { Edge, Graph } from '../graph/graph.js';
import type { AgentNode, GraphNode, HumanGateNode } from '../graph/nodes.js';
import type { Scheduler, TaskState } from '../scheduler/scheduler.js';

export type RunEvent =
  | { type: 'state'; node: string; state: TaskState }
  | { type: 'token'; node: string; text: string }
  | { type: 'message'; from: string; to: string; channel: Edge['channel']; text: string };

export interface RunOptions {
  scheduler: Scheduler;
  /** The task, given to the graph's first node. */
  prompt: string;
  /**
   * Asks a person to approve `text`. Resolves to the text to pass on, or to
   * null if the person rejected it.
   */
  onGate: (gate: HumanGateNode, text: string) => Promise<string | null>;
  onEvent?: (event: RunEvent) => void;
  /** A graph with a loop would never end by itself. Default: 10. */
  maxTurns?: number;
  /** The most tokens an agent may write in one turn. */
  maxTokensPerTurn?: number;
  signal?: AbortSignal;
}

export interface Turn {
  node: string;
  text: string;
}

export interface RunResult {
  /**
   * - `complete`: every message was handled
   * - `turn-limit`: messages were left over after `maxTurns`
   * - `rejected`: a person said no
   * - `cancelled`: `signal` was aborted
   */
  reason: 'complete' | 'turn-limit' | 'rejected' | 'cancelled';
  /** What every agent and gate produced, in the order they finished. */
  turns: Turn[];
}

/**
 * Runs a team of agents. Each node takes a turn for every message it receives,
 * and sends its output along all of its outgoing edges. Throws if a node fails.
 */
export async function runGraph(graph: Graph, options: RunOptions): Promise<RunResult> {
  checkSupported(graph);
  const { scheduler, onGate, onEvent = () => {}, maxTurns = 10 } = options;

  // Aborted by the caller, or by us when a node fails.
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(options.signal ? [options.signal] : [])]);

  const conversations = new Map<GraphNode, ChatMessage[]>();
  const lastTurnOf = new Map<GraphNode, Promise<unknown>>();
  const turns: Turn[] = [];
  let turnsStarted = 0;
  let reason: RunResult['reason'] = 'complete';
  let failure: { error: unknown } | null = null;

  async function deliver(node: GraphNode, text: string): Promise<void> {
    // A node handles one message at a time, or its conversation would mix.
    const turn = (lastTurnOf.get(node) ?? Promise.resolve()).then(() =>
      takeTurn(node, text),
    );
    lastTurnOf.set(node, turn);

    const output = await turn;
    if (output === null) return;
    await Promise.all(
      graph.edges
        .filter((edge) => edge.from === node)
        .map(({ to, channel }) => {
          report({ type: 'message', from: node.name, to: to.name, channel, text: output });
          return deliver(to, output);
        }),
    );
  }

  /** Never throws. Returns null if there is nothing to pass on. */
  async function takeTurn(node: GraphNode, text: string): Promise<string | null> {
    if (signal.aborted) return null;
    if (turnsStarted === maxTurns) {
      if (reason === 'complete') reason = 'turn-limit';
      return null;
    }
    turnsStarted++;
    try {
      const output =
        node.kind === 'agent' ? await askAgent(node, text) : await askPerson(node, text);
      if (signal.aborted) return null;
      if (output === null) reason = 'rejected';
      else turns.push({ node: node.name, text: output });
      return output;
    } catch (error) {
      fail(error, node.name);
      return null;
    }
  }

  async function askAgent(node: AgentNode, text: string): Promise<string> {
    // The model remembers nothing between turns, so we send everything again.
    const conversation = conversations.get(node) ?? startConversation(node);
    conversations.set(node, conversation);
    conversation.push({ role: 'user', content: text });

    const request = {
      ...createRequest({ messages: conversation, maxTokens: options.maxTokensPerTurn }),
      maxContextTokens: node.resources.maxContextTokens,
    };
    const events: AsyncIterable<GenerationEvent> = scheduler.generate(request, signal, {
      priority: node.priority,
      onState: (state) => report({ type: 'state', node: node.name, state }),
    });

    let output = '';
    for await (const event of events) {
      if (event.type !== 'token') continue;
      output += event.text;
      report({ type: 'token', node: node.name, text: event.text });
    }
    conversation.push({ role: 'assistant', content: output });
    return output;
  }

  async function askPerson(gate: HumanGateNode, text: string): Promise<string | null> {
    // Do not keep waiting for an answer once the run has been stopped.
    const stopped = Promise.withResolvers<null>();
    const onStop = () => stopped.resolve(null);
    signal.addEventListener('abort', onStop);
    try {
      return await Promise.race([onGate(gate, text), stopped.promise]);
    } finally {
      signal.removeEventListener('abort', onStop);
    }
  }

  function report(event: RunEvent): void {
    try {
      onEvent(event);
    } catch (error) {
      fail(error, 'onEvent');
    }
  }

  function fail(error: unknown, where: string): void {
    const message = error instanceof Error ? error.message : String(error);
    failure ??= { error: new Error(`${where}: ${message}`, { cause: error }) };
    stop.abort();
  }

  await deliver(graph.nodes[0]!, options.prompt); // a graph is never empty

  const failed = failure as { error: unknown } | null;
  if (failed) throw failed.error;
  if (options.signal?.aborted) reason = 'cancelled';
  return { reason, turns };
}

function startConversation(node: AgentNode): ChatMessage[] {
  return node.instructions ? [{ role: 'system', content: node.instructions }] : [];
}

// Better to refuse than to quietly use the wrong model.
function checkSupported(graph: Graph): void {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  const other = agents.find((agent) => agent.engine !== 'metal-gpu');
  if (other) throw new Error(`${other.name}: engine "${other.engine}" is not supported yet`);
  if (new Set(agents.map((agent) => agent.model)).size > 1) {
    throw new Error('All agents in a graph must use the same model for now');
  }
}
