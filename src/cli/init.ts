import { constants } from 'node:fs';
import { copyFile, cp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { PRACTICE_FOLDER, TEMPLATES_FOLDER } from '../system/paths.js';

const TEMPLATES: Record<string, { about: string; next: string }> = {
  chat: { about: 'a chat in the terminal, with a saved history', next: 'node chat.mjs' },
  media: {
    about: 'questions about images, recordings and videos',
    next: 'node media.mjs photo.jpg "What is in this picture?"',
  },
  tools: { about: 'an agent with your own tools, and those of macOS', next: 'node tools.mjs' },
  team: { about: 'agents that work together, with an approval by you', next: 'npx orcasm dev team.mjs' },
  practice: {
    about: 'a small project with a bug, and a team that fixes it',
    next: `cd practice-project && npx orcasm dev team.mjs

Then give the team this task:
  The function multiply in src/math.mjs adds instead of multiplying. Fix it.`,
  },
};

/** Puts a small program into the current folder, to start from. */
export async function init(args: string[]): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const name = positionals[0] ?? '';
  const template = Object.hasOwn(TEMPLATES, name) ? TEMPLATES[name] : undefined;
  if (!template || positionals.length > 1) {
    const list = Object.entries(TEMPLATES).map(([each, { about }]) => `  orcasm init ${each.padEnd(9)} ${about}`);
    throw new Error(`Choose what to start with:\n\n${list.join('\n')}`);
  }

  const file = name === 'practice' ? 'practice-project' : `${name}.mjs`;
  try {
    if (name === 'practice') await cp(PRACTICE_FOLDER, file, { recursive: true, force: false, errorOnExist: true });
    else await copyFile(join(TEMPLATES_FOLDER, file), file, constants.COPYFILE_EXCL);
  } catch (error) {
    if (!['EEXIST', 'ERR_FS_CP_EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    throw new Error(`${file} exists already. Rename it, or use another folder`);
  }
  const install = isInstalledHere() ? '' : 'npm install orcasm && ';
  console.log(`Created ${file}: ${template.about}.\n\nRun it with: ${install}${template.next}`);
}

/** With npx, Orcasm may run without being installed in this folder. */
function isInstalledHere(): boolean {
  try {
    createRequire(join(process.cwd(), 'here.js')).resolve('orcasm');
    return true;
  } catch {
    return false;
  }
}
