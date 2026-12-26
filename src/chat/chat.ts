import type { ChatMessage } from '../engines/engine.js';
import { findModel } from '../engines/find-model.js';
import { defineGraph, type Graph } from '../graph/graph.js';
import { MemoryBudget } from '../graph/memory-budget.js';
import { AgentNode, type AgentConfig } from '../graph/nodes.js';
import type { TimedEvent } from '../runtime/events.js';
import type { RunOptions, RunResult } from '../runtime/run-graph.js';
import type { TeamRunOptions } from '../runtime/silicon-runtime.js';
import { hideTags, TagFilter } from './hide-tags.js';
import { ChatHistory, earlierMessages } from './history.js';

// Enough for a long conversation, or a few images.
const DEFAULT_RESOURCES = { maxContextTokens: 8192, softCapMB: 1024 };

/** An agent for a chat. Only `model` is needed. */
export type ChatAgentConfig = Partial<AgentConfig> & Pick<AgentConfig, 'model'>;

/** Everything that stays the same during a chat. */
export interface ChatOptions extends Omit<TeamRunOptions, 'prompt' | 'attachments' | 'signal'> {
  /** Continues an earlier chat. Default: a new one. */
  history?: ChatHistory;
}

export interface SendOptions {
  /** Images, recordings and videos, for agents with those `modalities`. */
  attachments?: string[];
  /** Called with each piece of the answer while it is written. */
  onText?: (text: string) => void;
  /** Aborting it stops the answer. `send` then throws. */
  signal?: AbortSignal;
}

/** What the runtime does for a chat. */
export type RunChat = (
  options: TeamRunOptions,
  memory: Pick<RunOptions, 'earlier' | 'onMessage'>,
) => Promise<RunResult>;

/**
 * A conversation with an agent or a team. Made with `runtime.chat(...)`.
 *
 *     const chat = runtime.chat({ model, instructions: 'You are a chef.' });
 *     await chat.send('I have eggs and rice.');
 *     await chat.send('What can I cook with them?'); // knows about the eggs
 *     await chat.ask('Translate "rice" into French'); // on its own
 *
 * An answer that fails or is stopped leaves nothing in the history.
 */
export class Chat {
  readonly history: ChatHistory;
  readonly #run: RunChat;
  readonly #graph: Graph;
  readonly #options: Omit<ChatOptions, 'history'>;
  #isAnswering = false;

  /** @internal Use `runtime.chat(...)`. */
  constructor(graph: Graph, { history, ...options }: ChatOptions, run: RunChat) {
    if (history !== undefined && !(history instanceof ChatHistory)) {
      throw new Error('history must be a ChatHistory');
    }
    this.history = history ?? new ChatHistory();
    this.#graph = graph;
    this.#options = options;
    this.#run = run;
  }

  /**
   * Multi-turn: the agent knows what was said before, and will remember this.
   * Wait for the answer before you send the next message.
   */
  async send(prompt: string, options: SendOptions = {}): Promise<string> {
    if (this.#isAnswering) throw new Error('Wait for the last answer before you send more');
    this.#isAnswering = true;
    try {
      const messages: Record<string, ChatMessage[]> = {};
      const answer = await this.#answer(prompt, options, {
        earlier: earlierMessages(this.history, this.#graph),
        onMessage: (node, message) => (messages[node] ??= []).push(message),
      });
      this.history.add(prompt, answer, messages);
      return answer;
    } finally {
      this.#isAnswering = false;
    }
  }

  /**
   * Single-turn: a question on its own. The agent knows nothing of the chat,
   * and the chat learns nothing of this. Several can be asked at once.
   */
  ask(prompt: string, options: SendOptions = {}): Promise<string> {
    return this.#answer(prompt, options, {});
  }

  /**
   * Like `send`, but gives you the answer piece by piece:
   *
   *     for await (const text of chat.stream('Tell me a story')) process.stdout.write(text);
   *
   * Leaving the loop early stops the answer.
   */
  async *stream(prompt: string, options: Omit<SendOptions, 'onText'> = {}): AsyncGenerator<string, string> {
    const pieces: string[] = [];
    let news = Promise.withResolvers<void>();
    let isDone = false;
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, ...(options.signal ? [options.signal] : [])]);
    const onText = (text: string) => {
      pieces.push(text);
      news.resolve();
    };
    const answer = this.send(prompt, { ...options, signal, onText }).finally(() => {
      isDone = true;
      news.resolve();
    });
    answer.catch(() => {}); // it is thrown below
    try {
      while (true) {
        await news.promise;
        news = Promise.withResolvers();
        while (pieces.length > 0) yield pieces.shift()!;
        if (isDone) return await answer;
      }
    } finally {
      stop.abort();
      await answer.catch(() => {}); // so that the next message can be sent
    }
  }

  async #answer(
    prompt: string,
    { attachments, onText = () => {}, signal }: SendOptions,
    memory: Parameters<RunChat>[1],
  ): Promise<string> {
    const writer = findWriter(this.#graph);
    const filter = new TagFilter();
    let written = '';
    let isNewAnswer = false;
    const show = (text: string) => {
      if (text === '' || (written === '' && text.trim() === '')) return;
      const piece = isNewAnswer && written !== '' ? `\n\n${text}` : text;
      isNewAnswer = false;
      written += piece;
      onText(piece);
    };
    const onEvent = (event: TimedEvent) => {
      this.#options.onEvent?.(event);
      if (!('node' in event) || event.node !== writer) return;
      if (event.type === 'token') show(filter.push(event.text));
      if (event.type === 'answer') {
        show(filter.finish());
        isNewAnswer = true;
      }
    };

    const { reason, turns } = await this.#run(
      { ...this.#options, prompt, attachments, signal, onEvent },
      memory,
    );
    if (reason === 'cancelled') throw new Error('The answer was stopped');
    const answer = hideTags(turns.at(-1)?.text ?? '');
    if (written === '' && answer !== '') onText(answer);
    return answer;
  }
}

/** The agent whose words are the answer, if that is clear from the start. */
function findWriter({ nodes, edges }: Graph): string | null {
  const last = nodes.filter((node) => !edges.some(({ from }) => from === node));
  return last.length === 1 && last[0]!.kind === 'agent' ? last[0]!.name : null;
}

/** Accepts a team, an agent, or only the settings of one. */
export function toGraph(who: Graph | AgentNode | ChatAgentConfig): Graph {
  if ('nodes' in who) return who;
  const agent =
    'kind' in who
      ? who
      : new AgentNode('assistant', {
          ...who,
          engine: who.engine ?? findModel(who.model)?.target ?? 'metal-gpu',
          resources: who.resources ?? new MemoryBudget(DEFAULT_RESOURCES),
        });
  return defineGraph('chat', (g) => g.add(agent));
}
