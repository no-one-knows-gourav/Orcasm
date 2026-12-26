import { totalmem } from 'node:os';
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
}

// A small Python program that prints its answers as JSON.
const PYTHON_SCRIPT = `
import json, platform, sys
from importlib import metadata
try:
    mlx_lm = metadata.version("mlx-lm")
except metadata.PackageNotFoundError:
    mlx_lm = None
print(json.dumps({
    "version": platform.python_version(),
    "path": sys.executable,
    "architecture": platform.machine(),
    "mlxLmVersion": mlx_lm,
}))
`;

async function inspectPython(): Promise<PythonInfo | null> {
  const output = await runCommand(findPython(), ['-c', PYTHON_SCRIPT]);
  return output === null ? null : (JSON.parse(output) as PythonInfo);
}

async function inspectMemoryPressure(): Promise<MemoryPressure | null> {
  const output = await runCommand(MEMORY_MONITOR, ['--once']);
  return output === null ? null : JSON.parse(output).level;
}

/** Collects facts about this computer. Does not judge them. */
export async function inspectSystem(): Promise<SystemInfo> {
  // Start all the programs at once, then wait for all of them.
  const [chip, macosVersion, memoryPressure, python] = await Promise.all([
    runCommand('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']),
    runCommand('/usr/bin/sw_vers', ['-productVersion']),
    inspectMemoryPressure(),
    inspectPython(),
  ]);

  return {
    appleSilicon: isAppleSilicon(),
    chip,
    memoryGB: Math.round(totalmem() / 1024 ** 3),
    memoryPressure,
    macosVersion,
    nodeVersion: process.versions.node,
    python,
  };
}
