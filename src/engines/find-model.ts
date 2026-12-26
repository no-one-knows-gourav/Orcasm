import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { WorkerTarget } from './worker-engine.js';

/** What `orcasm setup` downloads, and the templates use. */
export const STARTER_MODEL = 'mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit';
export const NEURAL_ENGINE_MODEL = 'anemll/anemll-Qwen-Qwen2.5-0.5B-Instruct-ctx2048-monolithic_0.3.5';

/** A small model that can see, to recommend. */
export const SEEING_MODEL = 'mlx-community/Qwen3-VL-2B-Instruct-4bit';

export interface LocalModel {
  /** A Hugging Face model name, or the folder it is in. */
  name: string;
  /** The part of the chip that it was made for. null: Orcasm cannot run it. */
  target: WorkerTarget | null;
  /** About how much memory it needs, without the contexts of agents. */
  sizeMB: number;
  /** False for models that listen, translate or classify, as far as we can tell. */
  writesText: boolean;
  /** Can it also look at images? */
  seesImages: boolean;
}

/** Where Hugging Face's own programs keep downloads. */
function hubFolder(): string {
  const { HF_HUB_CACHE, HF_HOME, XDG_CACHE_HOME } = process.env;
  const cache = XDG_CACHE_HOME || join(homedir(), '.cache');
  return HF_HUB_CACHE || join(HF_HOME || join(cache, 'huggingface'), 'hub');
}

const downloadFolder = (name: string) => join(hubFolder(), `models--${name.replaceAll('/', '--')}`);

/** Is the model here, and was its download not interrupted? */
export function isDownloaded(name: string): boolean {
  if (!findModel(name)?.target) return false;
  const blobs = join(downloadFolder(name), 'blobs');
  return !isFolder(blobs) || !readdirSync(blobs).some((file) => file.endsWith('.incomplete'));
}

/** Looks on this Mac only. Returns null if the model is not here. */
export function findModel(name: string): LocalModel | null {
  if (isFolder(name)) return inspect(name, name);
  const folder = downloadFolder(name);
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

const howToDownload = (name: string) => `Download it with: npx orcasm setup --model ${name}`;

/** Explains why this model cannot write down speech, or returns null if it can. */
export function findTranscriberProblem(name: string): string | null {
  return findModel(name)
    ? null
    : `The speech model ${name} is not on this Mac. ${howToDownload(name)}`;
}

/** Explains what is wrong with this choice, or returns null if it is fine. */
export function findModelProblem(
  target: WorkerTarget,
  name: string,
  needsToSee = false,
): string | null {
  const model = findModel(name);
  if (!model) {
    return `The model ${name} is not on this Mac. ${howToDownload(name)}`;
  }
  if (model.target === target) {
    if (!needsToSee || model.seesImages) return null;
    return `The model ${name} cannot see images. Use one that can, such as ${SEEING_MODEL}`;
  }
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
  const abilities =
    target === 'ane-coreml' ? { writesText: true, seesImages: false } : findAbilities(folder);
  return { name, target, sizeMB: Math.round(sizeOf(folder) / 1e6), ...abilities };
}

function findAbilities(folder: string): Pick<LocalModel, 'writesText' | 'seesImages'> {
  try {
    const config = JSON.parse(readFileSync(join(folder, 'config.json'), 'utf8'));
    const kind = String(config.architectures ?? (config.model_type === 'whisper' ? 'Whisper' : 'CausalLM'));
    const seesImages = 'vision_config' in config && /ConditionalGeneration|CausalLM/.test(kind);
    return { writesText: seesImages || /CausalLM|LMHeadModel/.test(kind), seesImages };
  } catch {
    return { writesText: false, seesImages: false };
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
