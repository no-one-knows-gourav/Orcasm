import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Graph } from '../graph/graph.js';
import type { AgentNode, HumanGateNode } from '../graph/nodes.js';
import type { FileChange } from '../tools/actions.js';

/**
 * Everything a person needs to know to decide. We work it out from the graph
 * and from what really happened, because the gate's own message was written in
 * advance, and what an agent says about its work can be wrong.
 */
export interface ApprovalRequest {
  gate: string;
  /** The question, as written by the author of the graph. */
  message: string;
  /** Who sent the work, and what it says about it. */
  from: string;
  text: string;
  /** Files that agents wrote since the last approval. They are saved already. */
  changes: FileChange[];
  /** Commands that agents ran since then. Their effects are not in `changes`. */
  commandsRun: CommandRun[];
  /** Tools that agents used since then, except those that only look things up. */
  toolsUsed: ToolUse[];
  /** Runs after approval, without a sandbox. */
  command: string | null;
  /** What the npm scripts in the command stand for at this moment. */
  scripts: { name: string; command: string }[];
  /** What each answer leads to, in plain sentences. */
  ifApproved: string[];
  ifRejected: string[];
  warnings: string[];
}

export interface CommandRun {
  node: string;
  command: string;
}

export interface ToolUse {
  node: string;
  tool: string;
  input: string;
}

export interface ApprovalContext {
  graph: Graph;
  gate: HumanGateNode;
  from: string;
  text: string;
  changes: FileChange[];
  commandsRun: CommandRun[];
  toolsUsed: ToolUse[];
  folder: string;
  /** The person said yes, but agents did more in the meantime. */
  askedAgain: boolean;
}

export function describeApproval(context: ApprovalContext): ApprovalRequest {
  const { graph, gate, from, text, changes, commandsRun, toolsUsed, folder, askedAgain } = context;
  const { command, message } = gate;
  const next = graph.edges.filter((edge) => edge.from === gate).map(({ to }) => to);
  const agents = next.filter((node) => node.kind === 'agent');
  const gates = next.filter((node) => node.kind === 'human-gate');
  const passedOn = command === null ? `the text from ${from}` : "the command's output";

  const ifApproved: string[] = [];
  if (command !== null) {
    ifApproved.push('This command runs in the project folder, with all of your permissions.');
  }
  for (const agent of agents) {
    ifApproved.push(`${agent.name} receives ${passedOn} and continues. ${describeRights(agent)}`);
  }
  for (const { name } of gates) ifApproved.push(`You are asked again, at ${name}.`);
  if (next.length === 0) ifApproved.push('Nothing else follows this step.');

  const ifRejected: string[] = [];
  if (command !== null) ifRejected.push('The command does not run.');
  if (next.length > 0) {
    ifRejected.push(`${joinNames(next.map(({ name }) => name))} will not receive anything from this step.`);
  }
  if (toolsUsed.length > 0) ifRejected.push('What agents did with their tools is not undone.');
  if (changes.length > 0 || commandsRun.length > 0) {
    ifRejected.push('What agents changed stays changed. You have to undo it yourself.');
  }
  ifRejected.push('Agents that are busy with something else continue.');

  const warnings: string[] = [];
  if (askedAgain) {
    warnings.push('Agents made more changes while you were deciding, so please check again.');
  }
  if (commandsRun.length > 0) {
    warnings.push('Agents ran commands. Files changed by those are not listed here.');
  }
  if (command !== null && (changes.length > 0 || commandsRun.length > 0)) {
    warnings.push('The command may run code that agents just changed. Read the changes first.');
  }

  const scripts = command === null ? [] : findScripts(command, folder);
  return {
    gate: gate.name,
    message,
    from,
    text,
    changes,
    commandsRun,
    toolsUsed,
    command,
    scripts,
    ifApproved,
    ifRejected,
    warnings,
  };
}

function describeRights({ capabilities, tools }: AgentNode): string {
  const { fsWrite, allowExec, allowNetwork } = capabilities;
  const rights: string[] = [];
  if (fsWrite.length > 0) rights.push(`change files in ${fsWrite.join(', ')}`);
  if (allowExec) rights.push('run commands in its sandbox');
  if (allowExec && allowNetwork) rights.push('use the network');
  const acting = tools.filter(({ readOnly }) => !readOnly).map(({ name }) => name);
  if (acting.length > 0) rights.push(`use ${acting.join(', ')}`);
  return rights.length > 0
    ? `It can ${joinNames(rights)} without asking you.`
    : 'It cannot change files or run commands.';
}

function joinNames(names: string[]): string {
  return names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const SCRIPT_CALLS =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:run(?:-script)?\s+(?:-\S+\s+)*([\w:.-]+)|(test|start)\b)/g;

/** "npm test" says little, and an agent may have changed what it stands for. */
function findScripts(command: string, folder: string): { name: string; command: string }[] {
  let scripts: Record<string, unknown>;
  try {
    scripts = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).scripts ?? {};
  } catch {
    return []; // there is no package.json that npm could use either
  }
  const names = [...command.matchAll(SCRIPT_CALLS)]
    .map((match) => match[1] ?? match[2]!)
    .flatMap((name) => [`pre${name}`, name, `post${name}`]); // npm runs all three
  return [...new Set(names)].flatMap((name) => {
    const script = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
    return typeof script === 'string' ? [{ name, command: script }] : [];
  });
}

/** The request as text for a terminal, without the content of the changes. */
export function formatApproval(request: ApprovalRequest): string {
  const list = (title: string, lines: string[]) =>
    lines.length > 0 ? `\n${title}\n${lines.map((line) => `  - ${line}`).join('\n')}\n` : '';
  const { from, text, changes, commandsRun, toolsUsed, command, scripts } = request;
  return revealHidden(
    `${request.message}\n` +
      list('Please note', request.warnings) +
      `\n${from} says (this may be wrong)\n  ${text.trim().replaceAll('\n', '\n  ') || '(nothing)'}\n` +
      list(
        'Files changed, and saved already',
        changes.map(({ path, before }) => (before === null ? `${path} (new)` : path)),
      ) +
      list(
        'Commands that agents ran',
        commandsRun.map((run) => `${run.node}: ${run.command}`),
      ) +
      list(
        'Tools that agents used',
        toolsUsed.map(({ node, tool, input }) => `${node}: ${tool} ${input.replaceAll('\n', '\n    ')}`.trim()),
      ) +
      (command === null ? '' : `\nCommand\n  ${command.replaceAll('\n', '\n  ')}\n`) +
      scripts.map((script) => `  "${script.name}" stands for: ${script.command}\n`).join('') +
      list('If you approve', request.ifApproved) +
      list('If you reject', request.ifRejected),
  );
}

/**
 * Makes invisible characters visible. Some can move the cursor or reverse the
 * direction of text, so that a person sees something else than what is there.
 */
export function revealHidden(text: string): string {
  return text.replace(
    // \p{Cf} and \p{DI} are characters without a shape of their own. Three of
    // them are allowed, because emoji and some languages need them.
    /(?![\u200c\u200d\ufe0f])[\0-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\p{Cf}\p{DI}]/gu,
    (character) => `<U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
  );
}
