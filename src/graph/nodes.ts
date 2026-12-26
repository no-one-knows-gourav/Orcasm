import { ENGINES, type EngineTarget } from '../engines/engine.js';
import { DEFAULT_TRANSCRIBER, MODALITIES, type Modality } from '../media/media.js';
import { PRIORITIES, type Priority } from '../scheduler/priority.js';
import type { Tool } from '../tools/tool.js';
import { MemoryBudget } from './memory-budget.js';

/**
 * What an agent may touch. Anything left out is denied, and macOS enforces it.
 * Relative paths belong to the project folder. `.git` can never be changed.
 */
export interface Capabilities {
  /** Files and folders it may read. Folders include everything inside. */
  fsRead?: readonly string[];
  /** Files and folders it may change. Folders include everything inside. */
  fsWrite?: readonly string[];
  /** May it start other programs? */
  allowExec?: boolean;
  /** May the programs it starts use the network? */
  allowNetwork?: boolean;
}

export interface AgentConfig {
  /** Which part of the chip it runs on. */
  engine: EngineTarget;
  /** A Hugging Face model name or a local folder. */
  model: string;
  /** Tells the model what its job is. */
  instructions?: string;
  capabilities?: Capabilities;
  /**
   * The media it works with. It may then open such files in the project folder
   * and those attached to the task, without any other permission. Images and
   * videos need a model that can see. Speech is written down for the model.
   */
  modalities?: readonly Modality[];
  /** The model that writes down speech. Default: a small Whisper. */
  transcriber?: string;
  /** What else it can do: `apple.speak`, or your own from `defineTool`. */
  tools?: readonly Tool[];
  /** Who goes first when several agents want to run. Default: interactive. */
  priority?: Priority;
  resources: MemoryBudget;
}

/** An AI agent: a model with a job, permissions and a memory budget. */
export class AgentNode {
  readonly kind = 'agent';
  readonly name: string;
  readonly engine: EngineTarget;
  readonly model: string;
  readonly instructions: string;
  readonly capabilities: Readonly<Required<Capabilities>>;
  readonly modalities: readonly Modality[];
  readonly transcriber: string;
  readonly tools: readonly Tool[];
  readonly priority: Priority;
  readonly resources: MemoryBudget;

  constructor(name: string, config: AgentConfig) {
    checkName(name);
    const where = `Agent "${name}"`;
    if (!ENGINES.includes(config.engine)) {
      throw new Error(`${where}: engine must be one of ${ENGINES.join(', ')}`);
    }
    if (!(config.resources instanceof MemoryBudget)) {
      throw new Error(`${where}: resources must be a MemoryBudget`);
    }
    const priority = config.priority ?? 'interactive';
    if (!PRIORITIES.includes(priority)) {
      throw new Error(`${where}: priority must be one of ${PRIORITIES.join(', ')}`);
    }
    checkText(config.model, `${where}: model`);
    if (typeof (config.instructions ?? '') !== 'string') {
      throw new Error(`${where}: instructions must be text`);
    }
    const modalities = checkModalities(config.modalities ?? [], where);
    if (config.engine !== 'metal-gpu' && modalities.some((modality) => modality !== 'audio')) {
      throw new Error(`${where}: images and videos need the engine "metal-gpu"`);
    }
    const transcriber = config.transcriber ?? DEFAULT_TRANSCRIBER;
    checkText(transcriber, `${where}: transcriber`);

    this.name = name;
    this.engine = config.engine;
    this.model = config.model;
    this.instructions = config.instructions ?? '';
    this.capabilities = completeCapabilities(config.capabilities ?? {}, where);
    this.modalities = modalities;
    this.transcriber = transcriber;
    this.tools = checkTools(config.tools ?? [], where);
    this.priority = priority;
    this.resources = config.resources;
    Object.freeze(this);
  }
}

export interface HumanGateConfig {
  /** What the person is asked to check. */
  message: string;
  /** A shell command to run once the person approves, without a sandbox. */
  command?: string;
}

/** A point where work stops until a person approves. */
export class HumanGateNode {
  readonly kind = 'human-gate';
  readonly name: string;
  readonly message: string;
  readonly command: string | null;

  constructor(name: string, config: HumanGateConfig) {
    checkName(name);
    checkText(config.message, `Human gate "${name}": message`);
    if (config.command !== undefined) {
      checkText(config.command, `Human gate "${name}": command`);
    }
    this.name = name;
    this.message = config.message;
    this.command = config.command ?? null;
    Object.freeze(this);
  }
}

/** Check `kind` to find out which one you have. */
export type GraphNode = AgentNode | HumanGateNode;

// TypeScript already checks these types, but plain JavaScript callers have no
// such protection. For permissions, a wrong guess would be a security hole:
// the text "false" counts as true.
function completeCapabilities(
  given: Capabilities,
  where: string,
): Readonly<Required<Capabilities>> {
  const paths = (key: 'fsRead' | 'fsWrite') => {
    const value: unknown = given[key] ?? [];
    if (!Array.isArray(value)) throw new Error(`${where}: ${key} must be a list of paths`);
    for (const path of value) checkText(path, `${where}: each ${key} path`);
    return Object.freeze([...value]);
  };
  const flag = (key: 'allowExec' | 'allowNetwork') => {
    const value: unknown = given[key] ?? false;
    if (typeof value !== 'boolean') throw new Error(`${where}: ${key} must be true or false`);
    return value;
  };
  return Object.freeze({
    fsRead: paths('fsRead'),
    fsWrite: paths('fsWrite'),
    allowExec: flag('allowExec'),
    allowNetwork: flag('allowNetwork'),
  });
}

function checkModalities(given: readonly Modality[], where: string): readonly Modality[] {
  const isKnown = Array.isArray(given) && given.every((modality) => MODALITIES.includes(modality));
  if (!isKnown) {
    throw new Error(`${where}: modalities must be a list with any of ${MODALITIES.join(', ')}`);
  }
  return Object.freeze([...new Set(given)]);
}

function checkTools(given: readonly Tool[], where: string): readonly Tool[] {
  const isTool = (tool: Partial<Tool> | null) =>
    typeof tool?.name === 'string' && typeof tool.run === 'function';
  if (!Array.isArray(given) || !given.every(isTool)) {
    throw new Error(`${where}: tools must be a list of tools made with defineTool`);
  }
  const names = given.map(({ name }) => name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new Error(`${where}: two tools are named "${twice}"`);
  return Object.freeze([...given]);
}

// Names will appear in file names and logs, so we keep them simple.
function checkName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(
      `Invalid node name "${name}": use lowercase letters, digits and dashes`,
    );
  }
}

function checkText(value: unknown, what: string): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${what} must be non-empty text`);
  }
}
