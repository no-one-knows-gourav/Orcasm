import { readdir, statfs } from 'node:fs/promises';
import { homedir, totalmem } from 'node:os';
import { listModels, type LocalModel } from '../engines/find-model.js';
import type { MemoryPressure } from './memory-monitor.js';
import { findPython, MEMORY_MONITOR } from './paths.js';
import { isAppleSilicon } from './platform.js';
import { runCommand } from './run-command.js';

/** Facts about one Python installation. */
export interface PythonInfo {
  version: string;
  path: string;
  /** CPU type Python was started for. MLX needs "arm64". */
  architecture: string;
  /** Installed mlx-lm version, or null if it is not installed. */
  mlxLmVersion: string | null;
  /** Installed coremltools version. Only needed for the Neural Engine. */
  coremltoolsVersion: string | null;
  /** Installed mlx-vlm version. Only needed for images, recordings and videos. */
  mlxVlmVersion: string | null;
  /** Can MLX calculate on the GPU? null if MLX is not installed. */
  gpuWorks: boolean | null;
}

/** Facts about this computer. null means "could not find out". */
export interface SystemInfo {
  appleSilicon: boolean;
  chip: string | null;
  memoryGB: number;
  memoryPressure: MemoryPressure | null;
  macosVersion: string | null;
  nodeVersion: string;
  python: PythonInfo | null;
  /** Does macOS still enforce a sandbox that we ask for? */
  sandboxWorks: boolean;
  /** macOS asks before a terminal may use Documents, Desktop and others. */
  folderReadable: boolean;
  freeDiskGB: number | null;
  models: LocalModel[];
}

// A small Python program that prints its answers as JSON.
const PYTHON_SCRIPT = `
import json, platform, sys
from importlib import metadata
def version(name):
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return None
gpu_works = None
if version("mlx-lm"):
    try:
        import mlx.core as mx
        gpu_works = mx.metal.is_available() and mx.sum(mx.ones(4), stream=mx.gpu).item() == 4
    except Exception:
        gpu_works = False
print(json.dumps({
    "version": platform.python_version(),
    "path": sys.executable,
    "architecture": platform.machine(),
    "mlxLmVersion": version("mlx-lm"),
    "coremltoolsVersion": version("coremltools"),
    "mlxVlmVersion": version("mlx-vlm"),
    "gpuWorks": gpu_works,
}))
`;

async function inspectPython(): Promise<PythonInfo | null> {
  const output = await runCommand(findPython(), ['-c', PYTHON_SCRIPT]);
  // Some setups print a greeting first. Our answer is the last line.
  const answer = output?.split('\n').at(-1);
  return answer?.startsWith('{') ? (JSON.parse(answer) as PythonInfo) : null;
}

async function inspectMemoryPressure(): Promise<MemoryPressure | null> {
  const output = await runCommand(MEMORY_MONITOR, ['--once']);
  return output === null ? null : JSON.parse(output).level;
}

/** Forbids one harmless file, and tries to read it. */
async function inspectSandbox(): Promise<boolean> {
  const file = '/private/etc/hosts';
  const read = (rule: string) =>
    runCommand('/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)${rule}`, '/bin/cat', file]);
  const [allowed, denied] = await Promise.all([read(''), read(`(deny file-read* (literal "${file}"))`)]);
  return allowed !== null && denied === null;
}

async function inspectFreeDisk(): Promise<number | null> {
  try {
    const { bavail, bsize } = await statfs(homedir());
    return Math.round((bavail * bsize) / 1e9);
  } catch {
    return null;
  }
}

const canRead = (folder: string) => readdir(folder).then(() => true, () => false);

/** Collects facts about this computer. Does not judge them. */
export async function inspectSystem(): Promise<SystemInfo> {
  // Start all the programs at once, then wait for all of them.
  const [chip, macosVersion, memoryPressure, python, sandboxWorks, folderReadable, freeDiskGB] = await Promise.all([
    runCommand('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']),
    runCommand('/usr/bin/sw_vers', ['-productVersion']),
    inspectMemoryPressure(),
    inspectPython(),
    inspectSandbox(),
    canRead(process.cwd()),
    inspectFreeDisk(),
  ]);

  return {
    appleSilicon: isAppleSilicon(),
    chip,
    memoryGB: Math.round(totalmem() / 1024 ** 3),
    memoryPressure,
    macosVersion,
    nodeVersion: process.versions.node,
    python,
    sandboxWorks,
    folderReadable,
    freeDiskGB,
    models: listModels(),
  };
}
