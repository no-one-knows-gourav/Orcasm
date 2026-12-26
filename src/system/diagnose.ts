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
      fix: `Run: python3 -m venv ${VENV_FOLDER} && ${VENV_FOLDER}/bin/pip install mlx-lm`,
    };
  }
  return { name, status: 'pass', detail: python.mlxLmVersion };
}
