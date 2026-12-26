import type { SystemInfo } from './inspect.js';
import { VENV_FOLDER } from './paths.js';

/** "fail" blocks Orcasm from working. "warn" is worth knowing about. */
export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
  /** What the user can do about a warning or failure. */
  fix?: string;
}

const MIN_NODE = '22.0';
const MIN_MACOS = '15.0'; // oldest macOS that MLX 0.33 is built for
const MIN_PYTHON = '3.11'; // oldest Python that MLX 0.33 supports
const COMFORTABLE_MEMORY_GB = 16;
const COMFORTABLE_DISK_GB = 5;
const PIP = `${VENV_FOLDER}/bin/pip`;

export const INSTALL_COREMLTOOLS = `Run: ${PIP} install coremltools`;

/** Compares versions number by number, so that 3.9 is older than 3.10. */
export function isAtLeast(version: string, minimum: string): boolean {
  const actual = version.split('.').map(Number);
  const required = minimum.split('.').map(Number);

  for (const [index, requiredPart] of required.entries()) {
    const actualPart = actual[index] ?? 0;
    if (actualPart !== requiredPart) return actualPart > requiredPart;
  }
  return true;
}

/** Judges the facts. Runs no programs, so it is easy to test. */
export function diagnose(system: SystemInfo): CheckResult[] {
  return [
    checkChip(system),
    checkMemory(system),
    checkPressure(system),
    checkMacos(system),
    checkNode(system),
    checkPython(system),
    checkMlx(system),
    checkGpu(system),
    checkNeuralEngine(system),
    checkSandbox(system),
    checkFolder(system),
    checkDisk(system),
    checkModels(system),
  ];
}

function checkChip({ appleSilicon, chip }: SystemInfo): CheckResult {
  const name = 'Chip';
  const detail = chip ?? 'unknown';
  if (appleSilicon) return { name, status: 'pass', detail };
  return {
    name,
    status: 'fail',
    detail: `${detail}, not running as Apple Silicon`,
    fix: 'Use an Apple Silicon Mac with the arm64 build of Node.js',
  };
}

function checkMemory({ memoryGB }: SystemInfo): CheckResult {
  const name = 'Memory';
  const detail = `${memoryGB} GB`;
  if (memoryGB >= COMFORTABLE_MEMORY_GB) return { name, status: 'pass', detail };
  return { name, status: 'warn', detail, fix: 'Use small models (up to about 3B)' };
}

function checkPressure({ memoryPressure }: SystemInfo): CheckResult {
  const name = 'Pressure';
  if (memoryPressure === null) {
    return { name, status: 'warn', detail: 'the memory monitor does not work' };
  }
  const detail = `memory pressure is ${memoryPressure}`;
  if (memoryPressure === 'normal') return { name, status: 'pass', detail };
  return { name, status: 'warn', detail, fix: 'Close some apps to free memory' };
}

function checkMacos({ macosVersion }: SystemInfo): CheckResult {
  const name = 'macOS';
  if (macosVersion === null) {
    return { name, status: 'warn', detail: 'version could not be read' };
  }
  if (isAtLeast(macosVersion, MIN_MACOS)) {
    return { name, status: 'pass', detail: macosVersion };
  }
  return {
    name,
    status: 'fail',
    detail: macosVersion,
    fix: `Update to macOS ${MIN_MACOS} or newer`,
  };
}

function checkNode({ nodeVersion }: SystemInfo): CheckResult {
  const name = 'Node.js';
  if (isAtLeast(nodeVersion, MIN_NODE)) {
    return { name, status: 'pass', detail: nodeVersion };
  }
  return {
    name,
    status: 'fail',
    detail: nodeVersion,
    fix: `Install Node.js ${MIN_NODE} or newer`,
  };
}

function checkPython({ python }: SystemInfo): CheckResult {
  const name = 'Python';
  const fix = `Install an arm64 build of Python ${MIN_PYTHON} or newer`;
  if (python === null) {
    return { name, status: 'fail', detail: 'no working python3 found', fix };
  }

  const detail = `${python.version}, ${python.architecture} (${python.path})`;
  const usable =
    python.architecture === 'arm64' && isAtLeast(python.version, MIN_PYTHON);
  return usable
    ? { name, status: 'pass', detail }
    : { name, status: 'fail', detail, fix };
}

function checkMlx({ python }: SystemInfo): CheckResult {
  const name = 'mlx-lm';
  if (python === null) {
    return { name, status: 'fail', detail: 'needs Python first' };
  }
  if (python.mlxLmVersion === null) {
    return {
      name,
      status: 'fail',
      detail: 'not installed for the Python above',
      fix: `Run: python3 -m venv ${VENV_FOLDER} && ${PIP} install mlx-lm`,
    };
  }
  return { name, status: 'pass', detail: python.mlxLmVersion };
}

function checkGpu({ python }: SystemInfo): CheckResult {
  const name = 'GPU';
  if (!python?.mlxLmVersion) return { name, status: 'fail', detail: 'needs mlx-lm first' };
  if (python.gpuWorks) return { name, status: 'pass', detail: 'MLX can use it' };
  return {
    name,
    status: 'fail',
    detail: 'MLX cannot use it',
    fix: `Run: ${PIP} install --upgrade mlx mlx-lm`,
  };
}

function checkNeuralEngine({ python }: SystemInfo): CheckResult {
  const name = 'Neural Engine';
  if (python?.coremltoolsVersion) {
    return { name, status: 'pass', detail: `coremltools ${python.coremltoolsVersion}` };
  }
  return {
    name,
    status: 'warn',
    detail: 'not set up. Only agents with the engine "ane-coreml" need it',
    fix: python?.mlxLmVersion ? INSTALL_COREMLTOOLS : undefined,
  };
}

function checkSandbox({ sandboxWorks }: SystemInfo): CheckResult {
  const name = 'Sandbox';
  if (sandboxWorks) return { name, status: 'pass', detail: 'macOS enforces it' };
  return {
    name,
    status: 'fail',
    detail: 'does not work, so the limits of agents could not be enforced',
    fix: 'Run this outside of any other sandbox, for example in the Terminal app',
  };
}

function checkFolder({ folderReadable }: SystemInfo): CheckResult {
  const name = 'This folder';
  if (folderReadable) return { name, status: 'pass', detail: 'can be read' };
  return {
    name,
    status: 'fail',
    detail: 'macOS does not let this terminal read it',
    fix: 'Allow it in System Settings > Privacy & Security > Files & Folders',
  };
}

function checkDisk({ freeDiskGB }: SystemInfo): CheckResult {
  const name = 'Disk';
  if (freeDiskGB === null) return { name, status: 'warn', detail: 'could not be checked' };
  const detail = `${freeDiskGB} GB free`;
  if (freeDiskGB >= COMFORTABLE_DISK_GB) return { name, status: 'pass', detail };
  return { name, status: 'warn', detail, fix: 'Models and paused agents need space' };
}

function checkModels({ models }: SystemInfo): CheckResult {
  const name = 'Models';
  if (models.length === 0) {
    return {
      name,
      status: 'warn',
      detail: 'none are downloaded',
      fix: `Run: ${VENV_FOLDER}/bin/hf download mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit`,
    };
  }
  const lines = models.map(({ name: model, target, sizeMB }) => {
    const part = target === 'ane-coreml' ? 'Neural Engine' : 'GPU';
    return `${model} (${part}, ${(sizeMB / 1000).toFixed(1)} GB)`;
  });
  return { name, status: 'pass', detail: lines.join('\n') };
}
