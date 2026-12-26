import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { VENV_FOLDER } from '../system/paths.js';
import type { WorkerTarget } from './worker-engine.js';

export interface LocalModel {
  /** A Hugging Face model name, or the folder it is in. */
  name: string;
  /** The part of the chip that it was made for. null: Orcasm cannot run it. */
  target: WorkerTarget | null;
  /** About how much memory it needs, without the contexts of agents. */
  sizeMB: number;
  /** False for models that listen, translate or classify, as far as we can tell. */
  writesText: boolean;
}

/** Where Hugging Face's own programs keep downloads. */
function hubFolder(): string {
  const { HF_HUB_CACHE, HF_HOME, XDG_CACHE_HOME } = process.env;
  const cache = XDG_CACHE_HOME || join(homedir(), '.cache');
  return HF_HUB_CACHE || join(HF_HOME || join(cache, 'huggingface'), 'hub');
}

/** Looks on this Mac only. Returns null if the model is not here. */
export function findModel(name: string): LocalModel | null {
  if (isFolder(name)) return inspect(name, name);
  const folder = join(hubFolder(), `models--${name.replaceAll('/', '--')}`);
  try {
    // The name of the version that was downloaded last.
    const version = readFileSync(join(folder, 'refs', 'main'), 'utf8').trim();
    return inspect(name, join(folder, 'snapshots', version));
  } catch {
    return null;
  }
}

/** Every downloaded model that agents can use. */
export function listModels(): LocalModel[] {
  const folder = hubFolder();
  if (!isFolder(folder)) return [];
  return readdirSync(folder)
    .filter((entry) => entry.startsWith('models--'))
    .map((entry) => findModel(entry.slice('models--'.length).replaceAll('--', '/')))
    .filter((model) => model?.target && model.writesText) as LocalModel[];
}

/** Explains what is wrong with this choice, or returns null if it is fine. */
export function findModelProblem(target: WorkerTarget, name: string): string | null {
  const model = findModel(name);
  if (!model) {
    return `The model ${name} is not on this Mac. Download it with: ${VENV_FOLDER}/bin/hf download ${name}`;
  }
  if (model.target === target) return null;
  if (model.target === null) return `The model ${name} is not complete, or of an unknown kind`;
  return `The model ${name} is made for the engine "${model.target}", not for "${target}"`;
}

function inspect(name: string, folder: string): LocalModel {
  const files = readdirSync(folder);
  const has = (ending: string) => files.some((file) => file.endsWith(ending));
  const target = has('.mlmodelc')
    ? 'ane-coreml'
    : has('.safetensors') && existsSync(join(folder, 'config.json'))
      ? 'metal-gpu'
      : null;
  const writesText = target === 'ane-coreml' || canWriteText(folder);
  return { name, target, sizeMB: Math.round(sizeOf(folder) / 1e6), writesText };
}

function canWriteText(folder: string): boolean {
  try {
    const { architectures } = JSON.parse(readFileSync(join(folder, 'config.json'), 'utf8'));
    return !architectures || /CausalLM|LMHeadModel/.test(String(architectures));
  } catch {
    return false;
  }
}

/** Downloads are links to files elsewhere, so this follows links. */
function sizeOf(path: string): number {
  const stats = statSync(path);
  if (!stats.isDirectory()) return stats.size;
  return readdirSync(path).reduce((sum, entry) => sum + sizeOf(join(path, entry)), 0);
}

function isFolder(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}
