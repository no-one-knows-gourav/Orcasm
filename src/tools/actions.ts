import { statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import type { Capabilities } from '../graph/nodes.js';
import { describeMedia, modalityOf, type Modality, type OpenedMedia } from '../media/media.js';
import { runSandboxed, type Access } from '../security/sandbox.js';
import type { ProcessResult } from '../system/run-process.js';
import type { Tool } from './tool.js';

/** Something that an agent asks us to do, by writing a tag in its answer. */
export type Action =
  | { type: 'list' | 'read'; target: string }
  | { type: 'write'; target: string; content: string }
  | { type: 'edit'; target: string; oldText: string; newText: string }
  | { type: 'run'; target: string } // the target is a shell command
  | { type: 'open'; target: string } // a media file
  | { type: 'tool'; target: string; input: string } // the target is its name
  | { type: 'unfinished'; target: string };

export interface ActionResult {
  ok: boolean;
  /** Told to the agent. */
  text: string;
  change?: FileChange;
  /** Told to the agent as well, but not part of the result. */
  note?: string;
  /** The agent has looked at this in the same turn already. */
  isRepeated?: boolean;
  /** An opened file, for the model to look at. `text` describes it. */
  media?: OpenedMedia;
}

export interface FileChange {
  path: string;
  /** null if the file is new. */
  before: string | null;
  after: string;
}

export interface ActionContext {
  folder: string;
  /** The name of the agent. */
  agent: string;
  capabilities: Required<Capabilities>;
  modalities: readonly Modality[];
  tools: readonly Tool[];
  /** Opens a media file in the project folder. */
  openMedia: (target: string) => Promise<OpenedMedia>;
  /** See SandboxOptions. */
  access?: Access;
  signal: AbortSignal;
  /** The longest file or output that the agent can take in. Default: 64 KB. */
  maxOutputBytes?: number;
  /** What was done with tools in this turn, so that nothing happens twice. */
  toolsUsed: Set<string>;
  /** What an agent that changes nothing has looked at in this turn. */
  lookedAt: Set<string>;
  /** Full paths of the files whose content the agent has seen. We add to it. */
  seenFiles: Set<string>;
}

const PLACEHOLDER = '...';

const OPENING: Record<Modality, { purpose: string; example: string }> = {
  image: { purpose: 'To see an image', example: 'folder/photo.jpg' },
  audio: { purpose: 'To get what is said in a recording', example: 'folder/recording.m4a' },
  video: { purpose: 'To see and hear a video', example: 'folder/video.mp4' },
};

/**
 * Explains to a model which actions it can use. null if there are none.
 *
 * Small models are sensitive to the wording and order. This version fixed all
 * four sample bugs with a 1.5B model that had read the file, while others
 * failed one or more. Measure again before changing it.
 */
export function describeActions(
  capabilities: Required<Capabilities>,
  modalities: readonly Modality[] = [],
  tools: readonly Tool[] = [],
): string | null {
  const { fsRead, fsWrite, allowExec } = capabilities;
  const parts: string[] = [];
  const allowed: string[] = [];
  if (fsRead.length > 0) {
    parts.push(
      'To read a file:\n<read path="folder/file.txt"/>',
      'To see what is in a folder:\n<list path="folder"/>',
    );
    allowed.push(`You may read: ${fsRead.join(', ')}.`);
  }
  if (fsWrite.length > 0) {
    parts.push(
      'To change part of a file:\n<edit path="folder/file.txt">\n' +
        '<old>\nthe exact lines to replace\n</old>\n' +
        '<new>\nthe new lines\n</new>\n</edit>',
      'To create a new file:\n<write path="folder/file.txt">\nthe content\n</write>',
    );
    allowed.push(`You may write: ${fsWrite.join(', ')}.`);
  }
  if (allowExec) parts.push('To run a shell command:\n<run>command</run>');
  const worksOnFiles = parts.length > 0;
  // Attached files, and those that a message mentions, are opened without
  // asking. So explain this only to agents that can discover others: small
  // models otherwise try to open the example, instead of looking at what they
  // have already.
  if (modalities.length > 0 && (fsRead.length > 0 || tools.length > 0)) {
    parts.push(`${OPENING[modalities[0]!].purpose}:\n<open path="${OPENING[modalities[0]!].example}"/>`);
    allowed.push(`You may open files of these kinds: ${modalities.join(', ')}.`);
  }
  // Of six ways to write this, two small models got this one right most often.
  for (const { name, description, input } of tools) {
    const tag = `<tool name="${name}">${input && PLACEHOLDER}</tool>`;
    const how = input && ` with ${input} in place of the dots`;
    parts.push(`- ${name}: ${description}. Write ${tag}${how}.`);
  }
  if (parts.length === 0) return null;

  return [
    worksOnFiles
      ? 'You work on real files by writing tags. Paths are relative to the project folder.'
      : 'You can do things by writing tags. You then get the result.',
    ...parts,
    ...(allowed.length > 0 ? [allowed.join(' ')] : []),
    worksOnFiles
      ? 'Code in your answer is NOT saved. Only tags change a file. After you write a tag, stop.'
      : 'After you write a tag, stop. If you need no tag, just answer.',
  ].join('\n\n');
}

// One pattern per kind of tag. Text between tags is ignored.
export const TAGS = new RegExp(
  [
    String.raw`<(?<look>list|read|open)\s+path="(?<lookPath>[^"]*)"\s*/?>`,
    String.raw`<write\s+path="(?<writePath>[^"]*)"\s*>(?<content>[\s\S]*?)</write>`,
    String.raw`<edit\s+path="(?<editPath>[^"]*)"\s*>\s*<old>(?<oldText>[\s\S]*?)</old>` +
      String.raw`\s*<new>(?<newText>[\s\S]*?)</new>\s*</edit>`,
    String.raw`<run>(?<command>[\s\S]*?)</run>`,
    String.raw`<tool\s+name="(?<tool>[^"]*)"\s*(?:/>|>(?<input>[\s\S]*?)</tool>)`,
    // Not what we asked for, but what many models learned in their training.
    String.raw`<tool_call>\s*(?<call>\{[\s\S]*?\})\s*</tool_call>`,
    String.raw`<tool_name="?(?<named>[\w-]+)"?>(?<namedInput>[\s\S]*?)</tool_name>`,
    String.raw`<(?:write|edit)\s+path="(?<unfinishedPath>[^"]*)"\s*>`,
    String.raw`<tool\s+name="(?<unfinishedTool>[^"]*)"\s*>`,
  ].join('|'),
  'g',
);

/** Finds the tags in a model's answer. */
export function parseActions(text: string): Action[] {
  return [...text.matchAll(TAGS)].map(({ groups = {} }): Action => {
    if (groups.look) {
      return { type: groups.look as 'list' | 'read' | 'open', target: groups.lookPath ?? '' };
    }
    if (groups.tool !== undefined) {
      return { type: 'tool', target: groups.tool, input: (groups.input ?? '').trim() };
    }
    if (groups.writePath !== undefined) {
      const content = cleanContent(groups.content ?? '');
      return { type: 'write', target: groups.writePath, content };
    }
    if (groups.editPath !== undefined) {
      return {
        type: 'edit',
        target: groups.editPath,
        oldText: cleanContent(groups.oldText ?? ''),
        newText: cleanContent(groups.newText ?? ''),
      };
    }
    if (groups.named !== undefined) {
      return { type: 'tool', target: groups.named, input: (groups.namedInput ?? '').trim() };
    }
    if (groups.call !== undefined) return parseCall(groups.call);
    if (groups.unfinishedTool !== undefined) {
      return { type: 'tool', target: groups.unfinishedTool, input: '' };
    }
    if (groups.command !== undefined) return { type: 'run', target: groups.command.trim() };
    return { type: 'unfinished', target: groups.unfinishedPath ?? '' };
  });
}

/** {"name": "speak", "arguments": {"input": "Hello"}} */
function parseCall(json: string): Action {
  try {
    const { name, arguments: values } = JSON.parse(json);
    const input = values?.input ?? Object.values(values ?? {})[0] ?? '';
    return { type: 'tool', target: String(name), input: String(input).trim() };
  } catch {
    return { type: 'unfinished', target: 'tool_call' };
  }
}

// Models like to wrap code in ``` lines, which do not belong in the file.
function cleanContent(content: string): string {
  const trimmed = content.replace(/^\s*\n/, '').trimEnd();
  if (trimmed === '') return '';
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return (fenced?.[1] ?? trimmed) + '\n';
}

/**
 * Finds existing files that would be changed although the agent never read
 * them, and returns the actions to read them first. Small models often write
 * blindly like that, and lose the parts that they did not know about.
 */
export async function findMissingReads(
  actions: Action[],
  context: ActionContext,
): Promise<Action[]> {
  const targets = new Set<string>();
  for (const { type, target } of actions) {
    const path = resolve(context.folder, target);
    if ((type !== 'write' && type !== 'edit') || context.seenFiles.has(path)) continue;
    const { exitCode, outputWasCut, isText } = await runSandboxed('/bin/cat', [path], context);
    // It exists, and the agent may and can read it.
    if (exitCode === 0 && !outputWasCut && isText) targets.add(target);
  }
  return [...targets].map((target) => ({ type: 'read', target }));
}

/**
 * Finds files that a message mentions and that the agent has not seen yet.
 * Small models often answer without reading them first, so we do it for them.
 */
export function findMentionedFiles(
  text: string,
  context: ActionContext,
  maxTotalBytes: number,
): Action[] {
  const found = new Map<string, string>(); // full path -> as it was mentioned
  let totalBytes = 0;
  for (const [mention] of text.matchAll(/[\w@./-]*\w\.\w+/g)) {
    const path = resolve(context.folder, mention);
    if (found.has(path) || context.seenFiles.has(path) || modalityOf(path)) continue;
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || totalBytes + info.size > maxTotalBytes) continue;
    totalBytes += info.size;
    found.set(path, mention);
  }
  return [...found.values()].map((target) => ({ type: 'read', target }));
}

/** Finds media files that a message mentions and that the agent may open. */
export function findMentionedMedia(text: string, context: ActionContext): Action[] {
  const found = new Map<string, string>(); // full path -> as it was mentioned
  for (const [mention] of text.matchAll(/[\p{L}\p{N}_@./-]*[\p{L}\p{N}_]\.\w+/gu)) {
    const path = resolve(context.folder, mention);
    const modality = modalityOf(path);
    if (!modality || !context.modalities.includes(modality) || context.seenFiles.has(path)) continue;
    const isInFolder = !relative(context.folder, path).startsWith('..');
    const isFile = statSync(path, { throwIfNoEntry: false })?.isFile();
    if (isInFolder && isFile) found.set(path, mention);
  }
  return [...found.values()].map((target) => ({ type: 'open', target }));
}

/**
 * Performs an action. Files and commands are used inside the sandbox. We do not check permissions here:
 * macOS does, and a refusal comes back as a failed result.
 */
export async function runAction(
  action: Action,
  context: ActionContext,
): Promise<ActionResult> {
  const path = resolve(context.folder, action.target);
  const modality = modalityOf(path);
  if (action.type === 'read' && modality && context.modalities.includes(modality)) {
    return openFile(action.target, path, context); // models mix these up
  }
  switch (action.type) {
    case 'list':
      return lookOnce(`list ${path}`, context, async () =>
        toResult(await runSandboxed('/bin/ls', ['-1Ap', path], context)),
      );
    case 'read':
      return lookOnce(`read ${path}`, context, () => readFile(path, context));
    case 'write':
      return changeFile(path, () => action.content, context);
    case 'edit':
      return changeFile(path, (old) => applyEdit(old, action), context);
    case 'run':
      if (!context.capabilities.allowExec) {
        return { ok: false, text: 'You are not allowed to run commands' };
      }
      return toResult(await runSandboxed('/bin/sh', ['-c', action.target], context));
    case 'open':
      return openFile(action.target, path, context);
    case 'tool':
      return useTool(action, context);
    case 'unfinished':
      return { ok: false, text: 'Nothing was saved, because the end of the tag is missing' };
  }
}

const NOT_TEXT = 'This is not a text file (UTF-8)';

/**
 * Small models that can only look, and not change anything, otherwise open the
 * same file until their steps are used up, and then never answer.
 */
async function lookOnce(
  key: string,
  { capabilities, tools, lookedAt }: ActionContext,
  look: () => Promise<ActionResult>,
): Promise<ActionResult> {
  const { fsWrite, allowExec } = capabilities;
  if (fsWrite.length > 0 || allowExec || tools.length > 0) return look();
  if (lookedAt.has(key)) {
    return {
      ok: false,
      isRepeated: true,
      text: 'You have seen this already. Answer now, without any tags.',
    };
  }
  const result = await look();
  if (!result.ok) return result;
  lookedAt.add(key);
  return { ...result, note: 'If this is all that you need, answer now without any tags.' };
}

async function readFile(path: string, context: ActionContext): Promise<ActionResult> {
  const result = await runSandboxed('/bin/cat', [path], context);
  if (result.outputWasCut) return { ok: false, text: 'This file is too large to read' };
  if (!result.isText) return { ok: false, text: NOT_TEXT };
  if (result.exitCode === 0) context.seenFiles.add(path);
  return toResult(result);
}

async function openFile(target: string, path: string, context: ActionContext): Promise<ActionResult> {
  if (context.modalities.length === 0) return { ok: false, text: 'You cannot open media files' };
  if (context.seenFiles.has(path)) {
    return { ok: false, text: 'You have this file already. Answer now, without any tags.' };
  }
  try {
    const media = await context.openMedia(target);
    context.seenFiles.add(path);
    return { ok: true, text: describeMedia(target, media, 1, context.maxOutputBytes), media };
  } catch (error) {
    return { ok: false, text: explain(error) };
  }
}

type ToolAction = Extract<Action, { type: 'tool' }>;
const keyOfUse = ({ target, input }: ToolAction) => JSON.stringify([target, input]);

/** Returns the tool, or a problem to tell the agent about. */
export function chooseTool(action: ToolAction, { tools, toolsUsed }: ActionContext): Tool | string {
  const tool = tools.find(({ name }) => name === action.target);
  if (!tool) {
    const names = tools.map(({ name }) => name).join(', ') || 'none';
    return `There is no tool with this name. Your tools: ${names}`;
  }
  if (tool.input !== '' && ['', PLACEHOLDER, tool.input].includes(action.input)) {
    return `Write ${tool.input} between the start and the end of the tag`;
  }
  // Small models like to repeat themselves. Nobody wants to hear a message, or
  // get a reminder, eight times.
  if (!tool.readOnly && toolsUsed.has(keyOfUse(action))) {
    return 'You have done this already. Answer now, without any tags.';
  }
  return tool;
}

async function useTool(action: ToolAction, context: ActionContext): Promise<ActionResult> {
  const { folder, agent, signal, toolsUsed, maxOutputBytes = 64 * 1024 } = context;
  const tool = chooseTool(action, context);
  if (typeof tool === 'string') return { ok: false, text: tool };
  // A tool that ignores the signal must not hold up everything.
  const stopped = Promise.withResolvers<never>();
  const onStop = () => stopped.reject(new Error('Stopped'));
  signal.addEventListener('abort', onStop);
  try {
    signal.throwIfAborted();
    const work = Promise.resolve(tool.run(action.input, { folder, agent, signal }));
    const output = String((await Promise.race([work, stopped.promise])) ?? 'Done.');
    toolsUsed.add(keyOfUse(action));
    const isLong = output.length > maxOutputBytes;
    return {
      ok: true,
      text: isLong ? `${output.slice(0, maxOutputBytes)}\n(the rest was cut off)` : output,
      note: tool.readOnly
        ? 'If this is all that you need, answer now without any tags.'
        : 'If the task is finished, answer in one sentence without any tags.',
    };
  } catch (error) {
    return { ok: false, text: explain(error) };
  } finally {
    signal.removeEventListener('abort', onStop);
  }
}

const explain = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Returns the new content, or a problem to tell the agent about. */
type Change = (old: string | null) => string | { problem: string };

// Changes wait for each other. If two agents edited a file at the same moment,
// both would start from the old content, and one change would be lost.
let lastChange: Promise<unknown> = Promise.resolve();

function changeFile(...args: Parameters<typeof changeFileNow>): Promise<ActionResult> {
  const result = lastChange.then(() => changeFileNow(...args));
  lastChange = result.catch(() => {});
  return result;
}

async function changeFileNow(
  path: string,
  change: Change,
  context: ActionContext,
): Promise<ActionResult> {
  // The old content is also shown to the person who reviews the change. We
  // read it in the sandbox too, or a symbolic link could trick us into
  // revealing some other file.
  const readWritable = () =>
    runSandboxed('/bin/cat', [path], {
      ...context,
      capabilities: {
        fsRead: context.capabilities.fsWrite,
        fsWrite: [],
        allowExec: false,
        allowNetwork: false,
      },
      access: context.access && { ...context.access, read: context.access.write, write: [] },
      maxOutputBytes: 1024 * 1024,
    });
  const old = await readWritable();
  if (old.outputWasCut) return { ok: false, text: 'This file is too large to change' };
  if (old.exitCode === 0 && !old.isText) return { ok: false, text: NOT_TEXT };
  const before = old.exitCode === 0 ? old.output : null;
  const after = change(before);
  if (typeof after !== 'string') return { ok: false, text: after.problem };

  const folder = await runSandboxed('/bin/mkdir', ['-p', dirname(path)], context);
  if (folder.exitCode !== 0) return toResult(folder);
  const written = await runSandboxed('/usr/bin/tee', [path], { ...context, input: after });
  // The same file always gets the same name, however the agent wrote it.
  const inFolder = relative(context.folder, path);
  const name = inFolder.startsWith('..') ? path : inFolder;
  if (written.exitCode !== 0) {
    // For example, the disk is full. Part of the file may have been written.
    const now = await readWritable();
    const changed = now.exitCode === 0 && now.output !== before;
    const change = changed ? { path: name, before, after: now.output } : undefined;
    return { ...toResult(written), change };
  }
  context.seenFiles.add(path);
  return {
    ok: true,
    // Without the second sentence, small models keep reading and writing.
    text: 'Saved. If the task is finished, answer in one sentence without any tags.',
    change: { path: name, before, after },
  };
}

function applyEdit(
  old: string | null,
  { oldText, newText }: { oldText: string; newText: string },
): string | { problem: string } {
  if (old === null) return { problem: 'This file does not exist, or you may not change it' };
  // The last line of a file may lack a newline. Add one while comparing.
  const text = old === '' || old.endsWith('\n') ? old : `${old}\n`;
  const count = oldText === '' ? 0 : text.split(oldText).length - 1;
  if (count === 0) return { problem: 'Nothing was saved: the text in <old> is not in the file' };
  if (count > 1) {
    return { problem: `Nothing was saved: <old> appears ${count} times. Include more lines` };
  }
  return text.replace(oldText, () => newText);
}

function toResult(result: ProcessResult): ActionResult {
  const { exitCode, timedOut } = result;
  const output = result.outputWasCut ? `(only the end is shown)\n${result.output}` : result.output;
  if (timedOut) return { ok: false, text: `${output}\nStopped: it took too long` };
  if (exitCode === 0) return { ok: true, text: output || '(empty)' };
  return { ok: false, text: output || `Failed with exit code ${exitCode}` };
}
