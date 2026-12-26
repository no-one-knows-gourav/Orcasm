import { realpath } from 'node:fs/promises';
import type { Graph } from '../graph/graph.js';
import { watchMemoryPressure, type MemoryMonitor, type MemoryPressure } from '../system/memory-monitor.js';
import { Chat, toGraph, type ChatAgentConfig, type ChatOptions } from '../chat/chat.js';
import type { AgentNode } from '../graph/nodes.js';
import { openMediaWithoutModels } from '../media/open-media.js';
import type { ApprovalRequest } from './approval.js';
import { checkAgents } from './diagnose-team.js';
import type { SessionEvent, TimedEvent } from './events.js';
import { createFakeEngine, ModelPool, modelsOf, type ModelChoice } from './model-pool.js';
import type { RunOptions, RunResult } from './run-graph.js';
import { runWithEvents } from './run-with-events.js';

const FAKE_TOKEN_DELAY_MS = 10;

export interface SiliconRuntimeOptions {
  /** Called before a model is loaded, which can take a while. */
  onLoading?: (choice: ModelChoice) => void;
  /** Called with problems that do not stop anything. Default: console.warn. */
  onWarning?: (message: string) => void;
  /** How much memory agents' contexts may use on each part of the chip. */
  maxContextMB?: number;
  /** Agents only repeat what they receive. For trying things without a model. */
  fake?: boolean;
}

export interface TeamRunOptions {
  /** The task, given to the first node of the graph. */
  prompt: string;
  /**
   * Images, recordings and videos, from anywhere on this Mac. Every agent with
   * the right `modalities` receives them with its first message.
   */
  attachments?: string[];
  /**
   * Asks a person whether to go on. Needed for graphs with a human gate. Only
   * `true` means yes. Show the whole request: a yes may start a command
   * without a sandbox. `approveInTerminal` does all of that. `id` is the one in
   * the "gate" event.
   */
  onApproval?: (request: ApprovalRequest, id: number) => boolean | Promise<boolean>;
  /**
   * Everything that happens, from "start" to "end": states, tokens, actions,
   * messages, approvals. The components in `orcasm/ui` draw these events.
   */
  onEvent?: (event: TimedEvent) => void;
  /** The project folder that agents work in. Default: the current folder. */
  folder?: string;
  /** More files that no agent may change. Your main script is always protected. */
  protect?: string[];
  /** Aborting it stops the run, which then ends with the reason "cancelled". */
  signal?: AbortSignal;
  /** A graph with a loop would never end by itself. Default: 10. */
  maxTurns?: number;
  /** How often an agent may use files or commands in one turn. Default: 8. */
  maxStepsPerTurn?: number;
  /** The most tokens an agent may write at a time. */
  maxTokensPerTurn?: number;
}

/**
 * Runs teams of agents from your own program.
 *
 *     const runtime = new SiliconRuntime();
 *     try {
 *       const { turns } = await runtime.run(team, { prompt: 'Say hello' });
 *     } finally {
 *       await runtime.close();
 *     }
 *
 * Models stay in memory between runs. Your program cannot end by itself before
 * you call close().
 */
export class SiliconRuntime {
  readonly #models: ModelPool;
  readonly #options: SiliconRuntimeOptions;
  readonly #busyFolders = new Set<string>();
  readonly #stop = new AbortController();
  readonly #runs = new Set<Promise<unknown>>();
  /** For adding events to each of them. */
  readonly #runsInProgress = new Set<(event: SessionEvent) => void>();
  #monitor: MemoryMonitor | null = null;
  #pressure: MemoryPressure = 'normal';
  #lastGateId = 0;

  constructor(options: SiliconRuntimeOptions = {}) {
    this.#options = options;
    this.#models = new ModelPool({
      maxContextMB: options.maxContextMB,
      onLoading: options.onLoading,
      createEngine: options.fake ? () => createFakeEngine(FAKE_TOKEN_DELAY_MS) : undefined,
    });
  }

  /** Loads the models of these teams now. Otherwise the first run does it. */
  async initialize(...graphs: Graph[]): Promise<void> {
    this.#checkOpen();
    if (!this.#options.fake) graphs.forEach(checkAgents);
    await this.#models.load(graphs.flatMap(modelsOf));
    this.#checkOpen();
    // Agents make room when the Mac runs low on memory.
    this.#monitor ??= watchMemoryPressure({
      onLevel: (level) => {
        if (level === this.#pressure) return;
        this.#pressure = level;
        this.#models.setMemoryPressure(level);
        for (const add of this.#runsInProgress) add({ type: 'pressure', level });
      },
      onError: ({ message }) => (this.#options.onWarning ?? console.warn)(message),
    });
  }

  /** Runs a team until all of its work is done. Throws if an agent fails. */
  run(graph: Graph, options: TeamRunOptions): Promise<RunResult> {
    return this.#run(graph, options, {});
  }

  /**
   * Starts a conversation. With a team, with one agent, or with only the
   * settings of one: `runtime.chat({ model, instructions })`. See `Chat`.
   */
  chat(who: Graph | AgentNode | ChatAgentConfig, options: ChatOptions = {}): Chat {
    const graph = toGraph(who);
    return new Chat(graph, options, (run, memory) => this.#run(graph, run, memory));
  }

  async #run(
    graph: Graph,
    options: TeamRunOptions,
    memory: Pick<RunOptions, 'earlier' | 'onMessage'>,
  ): Promise<RunResult> {
    this.#checkOpen();
    const { onApproval, folder = process.cwd(), protect = [], signal } = options;
    if (typeof options.prompt !== 'string' || options.prompt.trim() === '') {
      throw new Error('The team needs a task: set "prompt"');
    }
    const gate = graph.nodes.find((node) => node.kind === 'human-gate');
    if (gate && !onApproval) {
      throw new Error(`${gate.name} asks a person to approve, so "onApproval" is needed`);
    }

    // What a person approves must not change because of another team. Teams
    // that change nothing, such as most chats, are in nobody's way.
    const place = await realpath(folder);
    const needsFolder = gate !== undefined || canChangeFiles(graph);
    if (needsFolder && this.#busyFolders.has(place)) {
      throw new Error(`Another team is working in ${place}. Wait until it is done`);
    }
    if (needsFolder) this.#busyFolders.add(place);

    let addToRun: ((event: SessionEvent) => void) | undefined;
    const run = this.initialize(graph).then(() =>
      runWithEvents(graph, {
        ...options,
        ...memory,
        openMedia: this.#options.fake ? openMediaWithoutModels : undefined,
        folder: place,
        // An agent could otherwise give itself more permissions.
        protect: [...protect, ...(process.argv[1] ? [process.argv[1]] : [])],
        scheduler: this.#models,
        signal: AbortSignal.any([this.#stop.signal, ...(signal ? [signal] : [])]),
        nextGateId: () => ++this.#lastGateId,
        onApproval: async (request, id) => (await onApproval!(request, id)) === true,
        onEvent: options.onEvent ?? (() => {}),
        onStart: (add) => {
          addToRun = add;
          this.#runsInProgress.add(add);
          if (this.#pressure !== 'normal') add({ type: 'pressure', level: this.#pressure });
        },
      }),
    );
    this.#runs.add(run);
    try {
      return await run;
    } finally {
      this.#runs.delete(run);
      if (addToRun) this.#runsInProgress.delete(addToRun);
      if (needsFolder) this.#busyFolders.delete(place);
    }
  }

  /** Stops all runs and gives the memory back. */
  async close(): Promise<void> {
    this.#stop.abort();
    const models = this.#models.close(); // also ends loading
    await Promise.allSettled(this.#runs);
    await Promise.all([models, this.#monitor?.close()]);
  }

  #checkOpen(): void {
    if (this.#stop.signal.aborted) throw new Error('This runtime was closed');
  }
}

const canChangeFiles = (graph: Graph) =>
  graph.nodes.some(
    (node) =>
      node.kind === 'agent' &&
      (node.capabilities.fsWrite.length > 0 ||
        node.capabilities.allowExec ||
        node.tools.some(({ readOnly }) => !readOnly)), // it could do anything
  );
