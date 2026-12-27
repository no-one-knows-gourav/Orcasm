import {
  createRequest,
  InvalidRequestError,
  type ChatMessage,
  type GenerationEvent,
} from '../engines/engine.js';
import type { Edge, Graph } from '../graph/graph.js';
import type { AgentNode, GraphNode, HumanGateNode } from '../graph/nodes.js';
import type { TaskRunner, TaskState } from '../scheduler/scheduler.js';
import { statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { describeMedia, modalityOf, type Modality, type OpenedMedia } from '../media/media.js';
import { openMedia, type MediaOpener } from '../media/open-media.js';
import { copyProjectMedia, withTemporaryFolder } from '../media/project-file.js';
import { resolveAccess, type Access } from '../security/sandbox.js';
import { runProcess } from '../system/run-process.js';
import {
  chooseTool,
  describeActions,
  findMentionedFiles,
  findMentionedMedia,
  findMissingReads,
  parseActions,
  runAction,
  type Action,
  type ActionContext,
  type ActionResult,
  type FileChange,
} from '../tools/actions.js';
import { describeApproval, type ApprovalRequest, type CommandRun, type ToolUse } from './approval.js';

// Agents should be reliable rather than creative.
const TEMPERATURE = 0.1;
const GATE_COMMAND_TIMEOUT_MS = 10 * 60_000;
const MAX_COMMAND_OUTPUT_BYTES = 8_000; // it has to fit into a conversation

export type RunEvent =
  | { type: 'state'; node: string; state: TaskState }
  | { type: 'token'; node: string; text: string; contextMB?: number }
  /** An agent finished an answer. It may give several in one turn. */
  | {
      type: 'answer';
      node: string;
      reason: 'stop' | 'length' | 'cancelled';
      promptTokens: number;
      completionTokens: number;
    }
  /** An agent used a file, a tool or a command, or a gate ran its command. */
  | {
      type: 'action';
      node: string;
      action: string;
      target: string;
      /** What a tool was given. */
      input?: string;
      ok: boolean;
      result: string;
    }
  | { type: 'message'; from: string; to: string; channel: Edge['channel']; text: string };

export interface RunOptions {
  /** Has to know every model in the graph, see ModelPool. */
  scheduler: TaskRunner;
  /** The task, given to the graph's first node. */
  prompt: string;
  /** Images, recordings and videos for the agents that can take them in. */
  attachments?: string[];
  /** What was said before this run, by the name of the agent. */
  earlier?: Readonly<Record<string, readonly ChatMessage[]>>;
  /** Called with everything that has to be remembered for `earlier`. */
  onMessage?: (node: string, message: ChatMessage) => void;
  /** Replaced for trying a team without models. */
  openMedia?: MediaOpener;
  /**
   * Asks a person to approve. Resolves to the text to pass on, or to null if
   * the person rejected it. If the gate has a command, it then runs WITHOUT a
   * sandbox, and its output is passed on instead. Show the whole request: it
   * says what each answer leads to.
   */
  onGate: (request: ApprovalRequest) => Promise<string | null>;
  onEvent?: (event: RunEvent) => void;
  /** A graph with a loop would never end by itself. Default: 10. */
  maxTurns?: number;
  /** The project folder. Default: the current folder. */
  folder?: string;
  /** Files that no agent may change, such as the one that defines the graph. */
  protect?: string[];
  /** How often an agent may use files or commands in one turn. Default: 8. */
  maxStepsPerTurn?: number;
  /** The most tokens an agent may write at a time. */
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
  const { scheduler, onGate, onEvent = () => {}, maxTurns = 10 } = options;
  const { folder = process.cwd(), maxStepsPerTurn = 8, protect = [] } = options;
  const attachments = checkAttachments(graph, options.attachments ?? [], folder);
  const accessOf = await resolveAccessOf(graph, folder, protect);

  // Aborted by the caller, or by us when a node fails.
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(options.signal ? [options.signal] : [])]);

  const conversations = new Map<GraphNode, ChatMessage[]>();
  const seenFiles = new Map<GraphNode, Set<string>>();
  const lastTurnOf = new Map<GraphNode, Promise<unknown>>();
  // What agents did since a person last approved.
  const unapproved = new Map<string, FileChange>(); // by path
  const unapprovedCommands = new Set<CommandRun>();
  const unapprovedTools = new Set<ToolUse>();
  // While the command of a gate runs, agents may not touch anything. It has to
  // run on exactly what the person has seen.
  let gateCommand: PromiseWithResolvers<void> | null = null;
  const actionsInProgress = new Set<Promise<unknown>>();
  const openedFiles = new Map<string, Promise<OpenedMedia>>();
  const turns: Turn[] = [];
  let turnsStarted = 0;
  let reason: RunResult['reason'] = 'complete';
  let failure: { error: unknown } | null = null;

  async function deliver(node: GraphNode, text: string, from: string): Promise<void> {
    // A node handles one message at a time, or its conversation would mix.
    const turn = (lastTurnOf.get(node) ?? Promise.resolve()).then(() =>
      takeTurn(node, text, from),
    );
    lastTurnOf.set(node, turn);

    const output = await turn;
    if (output === null) return;
    await Promise.all(
      graph.edges
        .filter((edge) => edge.from === node)
        .map(({ to, channel }) => {
          report({ type: 'message', from: node.name, to: to.name, channel, text: output });
          return deliver(to, output, node.name);
        }),
    );
  }

  /** Never throws. Returns null if there is nothing to pass on. */
  async function takeTurn(
    node: GraphNode,
    text: string,
    from: string,
  ): Promise<string | null> {
    if (signal.aborted) return null;
    if (turnsStarted === maxTurns) {
      if (reason === 'complete') reason = 'turn-limit';
      return null;
    }
    turnsStarted++;
    try {
      const output =
        node.kind === 'agent' ? await askAgent(node, text) : await askPerson(node, text, from);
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
    const isFirstTurn = !conversations.has(node);
    const conversation =
      conversations.get(node) ?? startConversation(node, options.earlier?.[node.name]);
    conversations.set(node, conversation);
    const add = (...messages: ChatMessage[]) => {
      conversation.push(...messages);
      for (const message of messages) options.onMessage?.(node.name, message);
    };
    const seen = seenFiles.get(node) ?? new Set();
    seenFiles.set(node, seen);

    const { capabilities, modalities, tools, resources } = node;
    const canAct = describeActions(capabilities, modalities, tools) !== null;
    const canChange = capabilities.fsWrite.length > 0 || capabilities.allowExec || tools.length > 0;
    const afterMedia = canChange ? 'Now do the task.' : 'Now answer without any tags.';
    const context: ActionContext = {
      folder,
      agent: node.name,
      capabilities,
      modalities,
      tools,
      openMedia: (target) => openProjectMedia(node, target),
      access: accessOf.get(node),
      signal,
      toolsUsed: new Set(),
      lookedAt: new Set(),
      seenFiles: seen,
      // A token is about 4 bytes, so this is at most half of the context.
      maxOutputBytes: Math.min(64 * 1024, resources.maxContextTokens * 2),
    };

    // Files that the person attached or mentions are part of the message.
    const media = isFirstTurn ? await openAttachments(node) : [];
    media.push(...(await perform(node, findMentionedMedia(text, context), context)));
    const opened = media.filter(({ result }) => result.ok);
    const turnStart = conversation.length;
    if (opened.length > 0 && canAct) {
      // As if the agent had asked for them. Small models otherwise try to open
      // again what they see already.
      const tags = opened.map(({ action }) => `<open path="${action.target}"/>`);
      add(
        { role: 'user', content: text },
        { role: 'assistant', content: tags.join('\n') },
        createMessage(opened, context.maxOutputBytes, afterMedia),
      );
    } else {
      const message = createMessage(opened, context.maxOutputBytes);
      const content = [message.content, text].filter(Boolean).join('\n\n');
      add({ ...message, content });
    }
    const memory = { conversation, turnStart };
    const looked: Outcome[] = []; // files and folders, in this turn

    if (capabilities.fsRead.length > 0) {
      // A token is about 4 bytes, so this is at most a quarter of the context.
      const mentioned = findMentionedFiles(text, context, resources.maxContextTokens);
      const reads = await perform(node, mentioned, context);
      const allowed = reads.filter(({ result }) => result.ok);
      if (allowed.length > 0) add(...describeReads(allowed));
      looked.push(...allowed);
    }

    // The agent answers, we do what it asked for, it sees the results and
    // answers again, until it asks for nothing more.
    for (let step = 1; ; step++) {
      const answer = await answerWithinLimit(node, memory, seen);
      const actions = canAct ? parseActions(answer) : [];
      if (actions.length === 0 || step > maxStepsPerTurn || signal.aborted) {
        add({ role: 'assistant', content: answer });
        return answer;
      }

      // Changing a file without having seen it goes wrong. Continue as if the
      // agent had asked to read it. In our tests, a small model succeeded far
      // more often this way than after an error.
      const missingReads = await findMissingReads(actions, context);
      if (missingReads.length > 0) {
        add(...describeReads(await perform(node, missingReads, context)));
      } else {
        const outcomes = await perform(node, actions, context);
        add(
          { role: 'assistant', content: answer },
          createMessage(outcomes, context.maxOutputBytes, afterMedia),
        );
        looked.push(...outcomes.filter(({ action, result }) => result.ok && isLook(action)));
        if (outcomes.length > 0 && outcomes.every(({ result }) => result.isRepeated)) {
          // It goes in circles. Without the explanation of the tags, and with
          // everything that it saw in one message, small models do answer.
          const { instructions } = node;
          const plain: ChatMessage[] = [
            ...(instructions ? [{ role: 'system' as const, content: instructions }] : []),
            ...conversation.slice(0, turnStart).filter(({ role }) => role !== 'system'),
          ];
          const turnStartOfPlain = plain.length;
          const results = looked.map(({ action, result }) => `${action.target}:\n${result.text}`);
          // A token is about 4 bytes, so this is at most half of the context.
          const seenText = results.join('\n\n').slice(0, resources.maxContextTokens * 2);
          plain.push({ role: 'user', content: `${seenText}\n\n${text}` });
          const last = await answerWithinLimit(
            node,
            { conversation: plain, turnStart: turnStartOfPlain },
            seen,
          );
          add({ role: 'assistant', content: last });
          return last;
        }
      }
    }
  }

  /** Agents may open these wherever they are, because a person chose them. */
  async function openAttachments(node: AgentNode): Promise<Outcome[]> {
    const outcomes: Outcome[] = [];
    for (const { path, name, modality } of attachments) {
      if (!node.modalities.includes(modality)) continue;
      const media = await openOnce(path, node.transcriber, () =>
        (options.openMedia ?? openMedia)(path, { transcriber: node.transcriber, signal }),
      ).catch((error: Error) => {
        throw new Error(`Could not open ${name}: ${error.message}`, { cause: error });
      });
      const action: Action = { type: 'open', target: name };
      const result = { ok: true, text: describeMedia(name, media, 1), media };
      outcomes.push({ action, result });
      report({ type: 'action', node: node.name, action: 'open', target: name, ok: true, result: result.text });
    }
    return outcomes;
  }

  function openProjectMedia(node: AgentNode, target: string): Promise<OpenedMedia> {
    return openOnce(resolve(folder, target), node.transcriber, () =>
      withTemporaryFolder(async (temporary) => {
        const copy = await copyProjectMedia(folder, target, node.modalities, temporary);
        return (options.openMedia ?? openMedia)(copy, { transcriber: node.transcriber, signal });
      }),
    );
  }

  /** Several agents may need the same file, and listening takes time. */
  function openOnce(
    path: string,
    transcriber: string,
    open: () => Promise<OpenedMedia>,
  ): Promise<OpenedMedia> {
    const info = statSync(path, { throwIfNoEntry: false });
    const key = JSON.stringify([path, info?.ino, info?.mtimeMs, info?.size, transcriber]);
    const known = openedFiles.get(key);
    if (known) return known;
    const opened = open();
    openedFiles.set(key, opened);
    opened.catch(() => openedFiles.delete(key));
    return opened;
  }

  async function perform(
    node: AgentNode,
    actions: Action[],
    context: ActionContext,
  ): Promise<Outcome[]> {
    const outcomes: Outcome[] = [];
    for (const action of actions) {
      if (signal.aborted) break;
      // Noted even if it fails, because it may have done something before that.
      if (action.type === 'run' && context.capabilities.allowExec) {
        unapprovedCommands.add({ node: node.name, command: action.target });
      }
      if (action.type === 'tool') {
        const tool = chooseTool(action, context);
        if (typeof tool !== 'string' && !tool.readOnly) {
          unapprovedTools.add({ node: node.name, tool: tool.name, input: action.input });
        }
      }
      while (gateCommand) await gateCommand.promise;
      const running = runAction(action, context).then((result) => {
        if (result.change) rememberChange(result.change, context.seenFiles);
        return result;
      });
      actionsInProgress.add(running);
      const result = await running.finally(() => actionsInProgress.delete(running));
      outcomes.push({ action, result });
      report({
        type: 'action',
        node: node.name,
        action: action.type,
        target: action.target,
        ...(action.type === 'tool' ? { input: action.input } : {}),
        ok: result.ok,
        result: result.text,
      });
    }
    return outcomes;
  }

  // If a file is written twice, the person should see the whole difference.
  function rememberChange(change: FileChange, seenByAuthor: Set<string>): void {
    // The others know only the old content, and have to read the file again.
    for (const seen of seenFiles.values()) {
      if (seen !== seenByAuthor) seen.delete(resolve(folder, change.path));
    }
    const earlier = unapproved.get(change.path);
    unapproved.set(change.path, earlier ? { ...change, before: earlier.before } : change);
  }

  /** Forgets the oldest messages if a conversation became too long. */
  async function answerWithinLimit(
    node: AgentNode,
    memory: { conversation: ChatMessage[]; turnStart: number },
    seen: Set<string>,
  ): Promise<string> {
    const { conversation } = memory;
    while (true) {
      try {
        return await generateAnswer(node, conversation);
      } catch (error) {
        if (!(error instanceof InvalidRequestError)) throw error;
        // First earlier turns, then what happened in this one. The instructions
        // and the current task always stay. A question and its answer belong
        // together, so two messages go at a time.
        const first = conversation[0]?.role === 'system' ? 1 : 0;
        if (memory.turnStart - first >= 2) {
          conversation.splice(first, 2);
          memory.turnStart -= 2;
        } else if (conversation.length - memory.turnStart > 3) {
          conversation.splice(memory.turnStart + 1, 2);
        } else {
          throw error;
        }
        seen.clear(); // it may just have forgotten what is in these files
      }
    }
  }

  async function generateAnswer(
    node: AgentNode,
    conversation: ChatMessage[],
  ): Promise<string> {
    const request = {
      ...createRequest({
        messages: conversation,
        maxTokens: options.maxTokensPerTurn,
        temperature: TEMPERATURE,
      }),
      messages: [...conversation], // with images
      maxContextTokens: node.resources.maxContextTokens,
      target: node.engine,
      model: node.model,
    };
    const events: AsyncIterable<GenerationEvent> = scheduler.generate(request, signal, {
      priority: node.priority,
      softCapMB: node.resources.softCapMB,
      onState: (state) => report({ type: 'state', node: node.name, state }),
    });

    let output = '';
    for await (const event of events) {
      if (event.type === 'done') {
        report({ ...event, type: 'answer', node: node.name });
        continue;
      }
      output += event.text;
      report({ ...event, node: node.name });
    }
    return output;
  }

  async function askPerson(
    gate: HumanGateNode,
    text: string,
    from: string,
  ): Promise<string | null> {
    // Do not keep waiting for an answer once the run has been stopped.
    const stopped = Promise.withResolvers<null>();
    const onStop = () => stopped.resolve(null);
    signal.addEventListener('abort', onStop);
    try {
      for (let askedAgain = false; ; askedAgain = true) {
        const changes = [...unapproved.values()];
        const commandsRun = [...unapprovedCommands];
        const toolsUsed = [...unapprovedTools];
        const request = describeApproval({
          graph,
          gate,
          from,
          text,
          changes,
          commandsRun,
          toolsUsed,
          folder,
          askedAgain,
        });
        const answer = await Promise.race([onGate(request), stopped.promise]);
        if (answer === null || signal.aborted) return null;

        while (gateCommand) await gateCommand.promise; // of another gate
        const pause = (gateCommand = Promise.withResolvers<void>());
        try {
          await Promise.allSettled(actionsInProgress);
          if (signal.aborted) return null;
          // A yes counts only for what the person has seen.
          const sawEverything =
            [...unapproved.values()].every((change) => changes.includes(change)) &&
            [...unapprovedCommands].every((run) => commandsRun.includes(run)) &&
            [...unapprovedTools].every((use) => toolsUsed.includes(use));
          if (!sawEverything) continue;
          unapproved.clear();
          unapprovedCommands.clear();
          unapprovedTools.clear();
          return gate.command === null ? answer : await runGateCommand(gate, gate.command);
        } finally {
          gateCommand = null;
          pause.resolve();
        }
      }
    } finally {
      signal.removeEventListener('abort', onStop);
    }
  }

  async function runGateCommand(gate: HumanGateNode, command: string): Promise<string> {
    const { exitCode, output, timedOut } = await runProcess('/bin/sh', ['-c', command], {
      folder,
      timeoutMs: GATE_COMMAND_TIMEOUT_MS,
      maxOutputBytes: MAX_COMMAND_OUTPUT_BYTES,
      signal,
    });
    const ending = timedOut ? 'took too long and was stopped' : `ended with exit code ${exitCode}`;
    const result = `The command "${command}" ${ending}.\n\nOutput:\n${output || '(none)'}`;
    report({
      type: 'action',
      node: gate.name,
      action: 'run',
      target: command,
      ok: exitCode === 0,
      result: output,
    });
    return result;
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

  await deliver(graph.nodes[0]!, options.prompt, 'your task'); // a graph is never empty

  const failed = failure as { error: unknown } | null;
  if (failed) throw failed.error;
  if (options.signal?.aborted) reason = 'cancelled';
  return { reason, turns };
}

interface Outcome {
  action: Action;
  result: ActionResult;
}

/** Puts results into a message, together with the images that they contain. */
function createMessage(outcomes: Outcome[], maxLength?: number, afterMedia = ''): ChatMessage {
  const images: string[] = [];
  const texts = outcomes.map(({ action, result }) => {
    if (result.media) {
      const text = describeMedia(action.target, result.media, images.length + 1, maxLength);
      images.push(...result.media.images);
      return text;
    }
    const name = action.type === 'tool' ? 'the tool' : action.type;
    return `${result.ok ? 'Result' : 'ERROR'} of ${name} "${action.target}":\n${result.text}${result.note ? `\n${result.note}` : ''}`;
  });
  if (afterMedia && outcomes.some(({ result }) => result.media)) texts.push(afterMedia);
  const content = texts.join('\n\n');
  return { role: 'user', content, ...(images.length > 0 ? { images } : {}) };
}

const isLook = ({ type }: Action) => type === 'read' || type === 'list';

/** Files, as if the agent had asked to read them. */
function describeReads(outcomes: Outcome[]): ChatMessage[] {
  const tags = outcomes.map(({ action }) => `<read path="${action.target}"/>`);
  return [{ role: 'assistant', content: tags.join('\n') }, createMessage(outcomes)];
}

function startConversation(
  node: AgentNode,
  earlier: readonly ChatMessage[] = [],
): ChatMessage[] {
  const actions = describeActions(node.capabilities, node.modalities, node.tools);
  const content = [node.instructions, actions].filter(Boolean).join('\n\n');
  // The model says exactly what fits. But a very long history would take many
  // attempts, so leave out what cannot fit anyway: a token is rarely longer
  // than 8 characters. A question and its answer belong together.
  let first = earlier.length;
  let space = node.resources.maxContextTokens * 8;
  while (first >= 2) {
    space -= earlier[first - 1]!.content.length + earlier[first - 2]!.content.length;
    if (space < 0) break;
    first -= 2;
  }
  return [...(content ? [{ role: 'system' as const, content }] : []), ...earlier.slice(first)];
}

interface Attachment {
  path: string;
  name: string;
  modality: Modality;
}

/** Throws if a file does not exist, or if nobody in the team could use it. */
function checkAttachments(graph: Graph, paths: string[], folder: string): Attachment[] {
  return paths.map((given) => {
    const path = resolve(folder, given);
    const modality = modalityOf(path);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`The attachment ${given} does not exist`);
    }
    if (!modality) throw new Error(`The attachment ${given} is not an image, recording or video`);
    const canUse = graph.nodes.some(
      (node) => node.kind === 'agent' && node.modalities.includes(modality),
    );
    if (!canUse) {
      throw new Error(`No agent can use ${given}. Give one of them modalities: ['${modality}']`);
    }
    return { path, name: basename(path), modality };
  });
}

/** Finds out where all permissions lead, before any agent can change that. */
async function resolveAccessOf(
  graph: Graph,
  folder: string,
  protect: string[],
): Promise<Map<GraphNode, Access>> {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  const everyone = agents.map(({ capabilities }) => capabilities);
  return new Map(
    await Promise.all(
      agents.map(async (agent): Promise<[GraphNode, Access]> => [
        agent,
        await resolveAccess(folder, agent.capabilities, everyone, protect),
      ]),
    ),
  );
}
