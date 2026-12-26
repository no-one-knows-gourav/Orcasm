export interface ToolContext {
  /** The project folder. */
  folder: string;
  /** The name of the agent that uses the tool. */
  agent: string;
  /** Aborted when the run is stopped. */
  signal: AbortSignal;
}

export interface ToolConfig {
  /** Lowercase letters, digits and dashes. */
  name: string;
  /** Tells the model what it is for, for example: "to say something out loud". */
  description: string;
  /** Tells the model what to write, for example: "the city". Leave out if nothing. */
  input?: string;
  /**
   * Does it only look things up? Uses of other tools are shown to the person
   * at the next human gate. Default: false.
   */
  readOnly?: boolean;
  /** Returns what the agent is told. If it throws, the agent is told why. */
  run(input: string, context: ToolContext): string | void | Promise<string | void>;
}

/** A tool for agents, made with `defineTool`. */
export type Tool = Readonly<Required<ToolConfig>>;

/**
 * Makes a tool from a function. Give it to an agent with `tools: [...]`.
 *
 * Tools are part of your program: they have all of your permissions, and no
 * sandbox. The input comes from a model, so check it like that of a stranger.
 */
export function defineTool(config: ToolConfig): Tool {
  const { name, description, input = '', readOnly = false, run } = config;
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`Invalid tool name "${name}": use lowercase letters, digits and dashes`);
  }
  if (typeof description !== 'string' || description.trim() === '') {
    throw new Error(`Tool "${name}": description must be non-empty text`);
  }
  if (typeof input !== 'string') throw new Error(`Tool "${name}": input must be text`);
  if (typeof readOnly !== 'boolean') {
    throw new Error(`Tool "${name}": readOnly must be true or false`);
  }
  if (typeof run !== 'function') throw new Error(`Tool "${name}": run must be a function`);
  return Object.freeze({ name, description, input, readOnly, run });
}
