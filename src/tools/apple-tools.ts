import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  copyProjectMedia,
  findInProject,
  isHidden,
  withTemporaryFolder,
} from '../media/project-file.js';
import { runAppleTool, runOrThrow } from '../system/apple.js';
import { defineTool, type Tool, type ToolContext } from './tool.js';

const MAX_SPOKEN = 2_000; // characters, about two minutes
const MAX_FOUND = 30;

/** Runs a command of the Swift helper on an image in the project folder. */
const lookAt = (command: string) => (input: string, { folder, signal }: ToolContext) =>
  withTemporaryFolder(async (temporary) => {
    const image = await copyProjectMedia(folder, input.trim(), ['image'], temporary);
    return (await runAppleTool([command, image], { signal })).trim() || '(no text was found)';
  });

function needText(input: string): string {
  const text = input.trim();
  if (text === '') throw new Error('There is no text');
  return text;
}

/**
 * Ready-made tools that use what macOS has built in. An agent has only those
 * that you give it: `tools: [apple.readText, apple.speak]`.
 */
export const apple = Object.freeze({
  /** Reads the text in an image of the project folder, also handwriting. */
  readText: defineTool({
    name: 'read-text',
    description: 'to get the exact text in an image, such as a scan or screenshot',
    input: 'the file name of the image, as the user wrote it,',
    readOnly: true,
    run: lookAt('read-text'),
  }),

  /** Names what an image shows, counts faces, and reads barcodes. */
  describeImage: defineTool({
    name: 'describe-image',
    description: 'to find out what kind of things an image shows, how many faces, and any barcodes',
    input: 'the file name of the image, as the user wrote it,',
    readOnly: true,
    run: lookAt('describe-image'),
  }),

  /** Searches the project folder with Spotlight, also inside documents. */
  findFiles: defineTool({
    name: 'find-files',
    description: 'to find files by their name or by words in them, such as PDFs and notes',
    input: 'words to search for',
    readOnly: true,
    async run(input, { folder, signal }) {
      // A dash at the start would be an option, and quotes part of a formula.
      const words = needText(input).replace(/[^\p{L}\p{N}._/ -]/gu, ' ').trim().replace(/^-+/, '');
      if (words === '') throw new Error('Write the words to search for');
      const root = await realpath(folder);
      const output = await runOrThrow('/usr/bin/mdfind', ['-onlyin', root, words], { signal });
      const found = output
        .split('\n')
        .filter((line) => line.startsWith(root + sep))
        .map((line) => relative(root, line))
        .filter((file) => !isHidden(file));
      // Spotlight does not know every folder, so also compare names ourselves.
      const wanted = words.toLowerCase().split(/\s+/);
      const hasAllWords = (path: string) => wanted.every((word) => path.toLowerCase().includes(word));
      const named = await findInProject(root, hasAllWords, MAX_FOUND);
      const files = [...new Set([...named, ...found])];
      if (files.length === 0) return 'Nothing was found';
      const rest = files.length - MAX_FOUND;
      return files.slice(0, MAX_FOUND).join('\n') + (rest > 0 ? `\n(and ${rest} more)` : '');
    },
  }),

  /** Says something out loud, with the voice from System Settings. */
  speak: defineTool({
    name: 'speak',
    description: 'to say something to the user out loud',
    input: 'what to say',
    async run(input, { signal }) {
      const text = needText(input);
      if (text.length > MAX_SPOKEN) throw new Error('This is too long. Say it in fewer words');
      await runOrThrow('/usr/bin/say', ['-f', '-'], { input: text, signal });
      return 'The user has heard it.';
    },
  }),

  /** Shows a notification in the corner of the screen. */
  notify: defineTool({
    name: 'notify',
    description: 'to show the user a short notification',
    input: 'a short message',
    async run(input, { agent, signal }) {
      // The text is only data in this small program, whatever it contains.
      const [text, title] = [needText(input), agent].map((value) => JSON.stringify(value));
      const program = `const app = Application.currentApplication();
        app.includeStandardAdditions = true;
        app.displayNotification(${text}, { withTitle: ${title} });`;
      await runOrThrow('/usr/bin/osascript', ['-l', 'JavaScript', '-'], { input: program, signal });
      return 'The notification was sent.';
    },
  }),

  /** Reads what the user copied last, which can be private. */
  readClipboard: defineTool({
    name: 'read-clipboard',
    description: 'to get the text that the user has copied',
    readOnly: true,
    run: async (_input, { signal }) =>
      (await runAppleTool(['read-clipboard'], { signal })) || '(there is no text in the clipboard)',
  }),

  /** Replaces what the user copied last. */
  writeClipboard: defineTool({
    name: 'write-clipboard',
    description: 'to copy a text, so that the user can paste it',
    input: 'the text to copy',
    async run(input, { signal }) {
      await runAppleTool(['write-clipboard'], { input: needText(input), signal });
      return 'It was copied. The user can paste it now.';
    },
  }),

  /**
   * Makes a tool from one of your shortcuts in the Shortcuts app, for example
   * one that adds a reminder. It receives the agent's text as its input. An
   * agent can run the shortcuts that you name here, and no others.
   */
  shortcut(title: string, options: { description: string; input?: string; readOnly?: boolean }): Tool {
    if (typeof title !== 'string' || title.trim() === '' || title.startsWith('-')) {
      throw new Error('A shortcut needs its name from the Shortcuts app');
    }
    const words = title.toLowerCase().match(/[a-z0-9]+/g) ?? ['shortcut'];
    return defineTool({
      input: 'the input for it',
      ...options,
      name: words.join('-'),
      run: (input, { signal }) =>
        withTemporaryFolder(async (temporary) => {
          const [from, to] = [join(temporary, 'input.txt'), join(temporary, 'output.txt')];
          await writeFile(from, input.trim());
          const args = ['run', title, '--input-path', from, '--output-path', to];
          args.push('--output-type', 'public.plain-text');
          await runOrThrow('/usr/bin/shortcuts', args, { signal });
          return (await readFile(to, 'utf8').catch(() => '')).trim() || 'Done.';
        }),
    });
  },
});
