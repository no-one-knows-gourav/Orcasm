import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { ChatMessage } from '../engines/engine.js';
import type { Graph } from '../graph/graph.js';

/** One question and its answer. */
export interface Exchange {
  prompt: string;
  answer: string;
  /**
   * What each agent has to remember of it: also its steps in between, files it
   * read and images it saw. null: only the prompt and the answer.
   */
  messages: Record<string, ChatMessage[]> | null;
}

const VERSION = 1;

/**
 * What was said in a chat. Belongs to one `Chat`, or to nobody:
 *
 *     const history = await ChatHistory.load('chat.json'); // empty the first time
 *     const chat = runtime.chat(agent, { history });
 *     await chat.send('Hello');
 *     await history.save('chat.json');
 */
export class ChatHistory {
  #exchanges: Exchange[] = [];

  /** All questions and answers, oldest first. */
  get exchanges(): readonly Exchange[] {
    return [...this.#exchanges];
  }

  /** How many questions were answered. */
  get length(): number {
    return this.#exchanges.length;
  }

  /** What a person would see of the chat, for example to show it on a page. */
  get messages(): { role: 'user' | 'assistant'; content: string }[] {
    return this.#exchanges.flatMap(({ prompt, answer }) => [
      { role: 'user' as const, content: prompt },
      { role: 'assistant' as const, content: answer },
    ]);
  }

  /**
   * Adds an exchange that did not happen in this chat: one from elsewhere, or
   * an example that shows the agent how to answer.
   */
  add(prompt: string, answer: string, messages: Exchange['messages'] = null): this {
    this.#exchanges.push(checkExchange({ prompt, answer, messages }));
    return this;
  }

  /** Forgets the last exchange and returns it, for example to ask again. */
  undo(): Exchange | undefined {
    return this.#exchanges.pop();
  }

  clear(): void {
    this.#exchanges = [];
  }

  /** An independent copy, to try two ways of continuing. */
  copy(): ChatHistory {
    return ChatHistory.fromJSON(structuredClone(this.toJSON()));
  }

  /** Plain data, for example for a database. `JSON.stringify` uses this too. */
  toJSON(): { orcasmChat: number; exchanges: Exchange[] } {
    return { orcasmChat: VERSION, exchanges: [...this.#exchanges] };
  }

  /** The opposite of `toJSON`. Throws if the data is something else. */
  static fromJSON(data: unknown): ChatHistory {
    const { orcasmChat, exchanges } = (data ?? {}) as { orcasmChat?: unknown; exchanges?: unknown };
    if (orcasmChat !== VERSION || !Array.isArray(exchanges)) {
      throw new Error('This is not the history of an Orcasm chat, or it is from another version');
    }
    const history = new ChatHistory();
    history.#exchanges = exchanges.map(checkExchange);
    return history;
  }

  /** Writes everything to a file that only you can read. */
  async save(path: string): Promise<void> {
    await mkdir(dirname(resolve(path)), { recursive: true });
    // Never leaves half a file behind, not even if the power fails.
    const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(this), { mode: 0o600 });
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  /** Reads a saved history. Returns an empty one if there is no such file. */
  static async load(path: string): Promise<ChatHistory> {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new ChatHistory();
      throw error;
    }
    try {
      return ChatHistory.fromJSON(JSON.parse(text));
    } catch (error) {
      throw new Error(`${path}: ${(error as Error).message}`, { cause: error });
    }
  }
}

/** What each agent of this team has to be told about a chat. */
export function earlierMessages(history: ChatHistory, graph: Graph): Record<string, ChatMessage[]> {
  const agents = graph.nodes.filter(({ kind }) => kind === 'agent').map(({ name }) => name);
  const earlier: Record<string, ChatMessage[]> = Object.fromEntries(agents.map((name) => [name, []]));
  for (const { prompt, answer, messages } of history.exchanges) {
    const known = Object.entries(messages ?? {}).filter(([name]) => Object.hasOwn(earlier, name));
    for (const [name, own] of known) earlier[name]!.push(...own);
    // Added by hand, or from a team with other agents.
    if (known.length === 0 && agents[0] !== undefined) {
      earlier[agents[0]]!.push({ role: 'user', content: prompt }, { role: 'assistant', content: answer });
    }
  }
  return earlier;
}

function checkExchange(value: unknown): Exchange {
  const { prompt, answer, messages = null } = (value ?? {}) as Partial<Exchange>;
  if (typeof prompt !== 'string' || typeof answer !== 'string') {
    throw new Error('Each exchange needs a prompt and an answer, both as text');
  }
  if (messages !== null) {
    const lists: unknown[] = typeof messages === 'object' ? Object.values(messages) : [null];
    if (!lists.every(isConversation)) throw new Error('The messages of an exchange are damaged');
  }
  return { prompt, answer, messages };
}

/** Questions and answers take turns, and we rely on that when we shorten. */
function isConversation(list: unknown): boolean {
  if (!Array.isArray(list) || list.length % 2 !== 0) return false;
  return list.every((message: Partial<ChatMessage> | null, i) => {
    const images = message?.images ?? [];
    return (
      message?.role === (i % 2 === 0 ? 'user' : 'assistant') &&
      typeof message.content === 'string' &&
      Array.isArray(images) &&
      images.every((image) => typeof image === 'string')
    );
  });
}
