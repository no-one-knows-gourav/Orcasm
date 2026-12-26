import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { isDownloaded, NEURAL_ENGINE_MODEL, SEEING_MODEL, STARTER_MODEL } from '../engines/find-model.js';
import { DEFAULT_TRANSCRIBER } from '../media/media.js';
import { diagnose, diagnoseMac } from '../system/diagnose.js';
import { inspectSystem } from '../system/inspect.js';
import { VENV_FOLDER } from '../system/paths.js';
import { findInstalledPacks, installPacks, runVisibly, type PythonPack } from '../system/python-setup.js';
import { onShutdown } from './shutdown.js';

interface Download {
  about: string;
  /** null: only known once the download starts. */
  sizeMB: number | null;
}

const PACKS: Record<PythonPack, Download> = {
  base: { about: 'Python and mlx-lm, to run models', sizeMB: 500 },
  media: { about: 'mlx-vlm, for images, recordings and videos', sizeMB: 500 },
  'neural-engine': { about: 'coremltools, for the Neural Engine', sizeMB: 100 },
};

const MODELS: Record<string, Download> = {
  [STARTER_MODEL]: { about: 'a small model to start with', sizeMB: 880 },
  [SEEING_MODEL]: { about: 'a model that sees', sizeMB: 1800 },
  [DEFAULT_TRANSCRIBER]: { about: 'a model that listens', sizeMB: 150 },
  [NEURAL_ENGINE_MODEL]: { about: 'a small model for the Neural Engine', sizeMB: 920 },
};

const SPARE_MB = 1000; // a Mac without any free space does not work well

/** Installs everything that Orcasm needs besides Node.js. Can be repeated at any time. */
export async function setup(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      media: { type: 'boolean' },
      'neural-engine': { type: 'boolean' },
      model: { type: 'string', short: 'm', multiple: true },
      yes: { type: 'boolean', short: 'y' },
    },
  });
  const { packs, models } = choose(values);

  const system = await inspectSystem();
  const obstacle = diagnoseMac(system).find(({ status }) => status === 'fail');
  if (obstacle) throw new Error(`${obstacle.name}: ${obstacle.detail}. ${obstacle.fix}`);

  const receipts = findInstalledPacks();
  const damaged = receipts.length > 0 && !system.python?.gpuWorks;
  const installed = damaged ? [] : receipts;
  const missingPacks = packs.filter((pack) => !installed.includes(pack));
  const missingModels = models.filter((model) => !isDownloaded(model));
  const downloads = [
    ...missingPacks.map((pack) => PACKS[pack]),
    ...missingModels.map((name) => ({ sizeMB: null, ...MODELS[name], about: describeModel(name) })),
  ];

  if (downloads.length > 0) {
    printPlan(downloads);
    checkSpace(downloads, system.freeDiskGB);
    if (!values.yes && !(await confirm())) {
      console.log('Nothing was changed.');
      return;
    }
    let stop = () => {};
    onShutdown(() => stop());
    const run = runVisibly((stopThis) => (stop = stopThis));
    if (missingPacks.length > 0) {
      console.log('\nInstalling the Python packages ...');
      await installPacks(packs, run, damaged);
    }
    for (const model of missingModels) {
      console.log(`\nDownloading ${model} ...`);
      await run(`${VENV_FOLDER}/bin/hf`, ['download', model], { HF_HUB_VERBOSITY: 'error' });
    }
  }
  await report();
}

/** What does the user want to have at the end? */
export function choose(wishes: { media?: boolean; 'neural-engine'?: boolean; model?: string[] }): {
  packs: PythonPack[];
  models: string[];
} {
  const named = wishes.model ?? [];
  for (const name of named) {
    if (!/^\w[\w.-]*\/\w[\w.-]*$/.test(name)) {
      throw new Error(`"${name}" is not the name of a model on Hugging Face, such as ${STARTER_MODEL}`);
    }
  }
  const packs: PythonPack[] = ['base'];
  const models = named.length > 0 ? [...named] : [STARTER_MODEL];
  if (wishes.media) {
    packs.push('media');
    models.push(SEEING_MODEL, DEFAULT_TRANSCRIBER);
  }
  if (wishes['neural-engine']) {
    packs.push('neural-engine');
    models.push(NEURAL_ENGINE_MODEL);
  }
  return { packs, models: [...new Set(models)] };
}

function describeModel(name: string): string {
  const about = MODELS[name]?.about;
  return about ? `${name}, ${about}` : name;
}

function printPlan(downloads: Download[]): void {
  console.log('Orcasm will download, into ~/.cache and nowhere else:\n');
  for (const { about, sizeMB } of downloads) {
    console.log(`  ${(sizeMB === null ? '?' : inGB(sizeMB)).padStart(6)}  ${about}`);
  }
}

function checkSpace(downloads: Download[], freeDiskGB: number | null): void {
  const neededMB = downloads.reduce((sum, { sizeMB }) => sum + (sizeMB ?? 0), SPARE_MB);
  if (freeDiskGB !== null && freeDiskGB * 1000 < neededMB) {
    throw new Error(`\nThat needs ${inGB(neededMB)} of free space, and this Mac has ${freeDiskGB} GB`);
  }
}

const inGB = (mb: number) => `${(mb / 1000).toFixed(1)} GB`;

async function confirm(): Promise<boolean> {
  if (!process.stdin.isTTY) throw new Error('\nAdd --yes to go ahead without a question');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  // Without this, Ctrl+C would only close the question.
  terminal.once('SIGINT', () => process.kill(process.pid, 'SIGINT'));
  try {
    const answer = await terminal.question('\nGo ahead? [Y/n] ');
    return /^(y|yes)?$/i.test(answer.trim());
  } finally {
    terminal.close();
  }
}

/** Looks again, instead of assuming that everything went well. */
async function report(): Promise<void> {
  const failures = diagnose(await inspectSystem()).filter(({ status }) => status === 'fail');
  if (failures.length > 0) {
    const list = failures.map(({ name, detail, fix }) => `✗ ${name}: ${detail}${fix ? `\n  → ${fix}` : ''}`);
    throw new Error(`\nNot ready yet:\n${list.join('\n')}`);
  }
  console.log('\n✓ Everything is ready.');
  if (!isDownloaded(STARTER_MODEL)) return; // the programs below use it
  console.log(`Try one of these:

  npx orcasm init chat       a chat in the terminal
  npx orcasm init practice   a team that fixes a bug, in the browser`);
}
