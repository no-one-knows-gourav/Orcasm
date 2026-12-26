import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isAtLeast, MIN_PYTHON } from './diagnose.js';
import { CACHE_FOLDER, REQUIREMENTS_FOLDER, VENV_FOLDER } from './paths.js';
import { runCommand } from './run-command.js';

/** What can be installed. Each one is a list of packages in python/requirements. */
export type PythonPack = 'base' | 'media' | 'neural-engine';

/** Runs a program that talks to the user itself. Rejects if it fails. */
export type RunVisibly = (program: string, args: string[], env?: Record<string, string>) => Promise<void>;

/**
 * uv is a single program that can download Python and install packages. With it,
 * nobody needs to have a Python first. The checksum makes sure that we only ever
 * run the exact file that was tested.
 */
const UV_VERSION = '0.14.0';
const UV_SHA256 = '9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1';
const UV_NAME = 'uv-aarch64-apple-darwin';
const UV_URL = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${UV_NAME}.tar.gz`;
const UV = join(CACHE_FOLDER, `uv-${UV_VERSION}`);
const UV_DOWNLOADS = join(CACHE_FOLDER, 'uv-downloads');

const PYTHON_VERSION = '3.12';
const VENV_PYTHON = join(VENV_FOLDER, 'bin', 'python');

/** uv lists every small package. The user only needs the large downloads, and problems. */
const UNIMPORTANT = /^ ?(Downloaded|[+~-]) |^(Resolved|Prepared|Installed|Uninstalled|Audited|Checked|Bytecode compiled|Using Python) /;

/** Written last, so that an installation that was interrupted is noticed. */
const RECEIPT = join(VENV_FOLDER, 'orcasm-packs.json');

/** Which packs are completely installed, in the versions of this Orcasm? */
export function findInstalledPacks(): PythonPack[] {
  if (!existsSync(VENV_PYTHON)) return [];
  const receipt = readReceipt();
  return (Object.keys(receipt) as PythonPack[]).filter((pack) => receipt[pack] === fingerprint(pack));
}

/**
 * Installs these packs into Orcasm's own Python. It does not touch any other Python.
 * `startOver` first removes what is there, for when it is damaged.
 */
export async function installPacks(packs: PythonPack[], run: RunVisibly, startOver = false): Promise<void> {
  await mkdir(CACHE_FOLDER, { recursive: true });
  await installUv(run);
  const env = {
    UV_PYTHON_INSTALL_DIR: join(CACHE_FOLDER, 'python'),
    UV_CACHE_DIR: UV_DOWNLOADS,
    UV_NO_CONFIG: '1', // the user's settings for uv are for their own projects
  };

  // Also those from earlier, so that all of them fit together after an update.
  const all = [...new Set([...packs, ...(Object.keys(readReceipt()) as PythonPack[])])].filter(isPack);
  if (startOver || !(await isVenvUsable())) {
    const venv = ['venv', '--clear', '--no-project', '--managed-python', '--python', PYTHON_VERSION];
    await run(UV, [...venv, '--quiet', VENV_FOLDER], env);
  }

  await rm(RECEIPT, { force: true });
  await run(
    UV,
    [
      ...['pip', 'install', '--python', VENV_PYTHON, '--require-hashes', '--only-binary', ':all:'],
      '--compile-bytecode', // makes the first start faster
      ...all.flatMap((pack) => ['--requirement', requirementsOf(pack)]),
    ],
    env,
  );
  await writeFile(RECEIPT, JSON.stringify(Object.fromEntries(all.map((pack) => [pack, fingerprint(pack)]))));
  await rm(UV_DOWNLOADS, { recursive: true, force: true });
}

async function installUv(run: RunVisibly): Promise<void> {
  if (existsSync(UV)) return;
  const folder = await mkdtemp(join(CACHE_FOLDER, 'download-'));
  try {
    const archive = join(folder, 'uv.tar.gz');
    // curl is part of macOS and, unlike fetch, uses the proxy settings of the user.
    const options = ['--fail', '--location', '--proto', '=https', '--retry', '3', '--silent', '--show-error'];
    await run('/usr/bin/curl', [...options, '--output', archive, UV_URL]);
    await verifyChecksum(archive, UV_SHA256);
    await run('/usr/bin/tar', ['-xzf', archive, '-C', folder]);
    await rename(join(folder, UV_NAME, 'uv'), UV);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Throws unless the file is exactly the one that we expect. */
export async function verifyChecksum(file: string, sha256: string): Promise<void> {
  const actual = createHash('sha256').update(await readFile(file)).digest('hex');
  if (actual !== sha256) {
    throw new Error('The download is damaged or was changed on the way, so it was not used. Try again');
  }
}

async function isVenvUsable(): Promise<boolean> {
  if (!existsSync(VENV_PYTHON)) return false;
  const script = 'import platform; print(platform.python_version(), platform.machine())';
  const [version, architecture] = (await runCommand(VENV_PYTHON, ['-c', script]))?.split(' ') ?? [];
  return version !== undefined && architecture === 'arm64' && isAtLeast(version, MIN_PYTHON);
}

const requirementsOf = (pack: PythonPack) => join(REQUIREMENTS_FOLDER, `${pack}.txt`);
const isPack = (name: PythonPack) => existsSync(requirementsOf(name));

function fingerprint(pack: PythonPack): string | null {
  if (!isPack(pack)) return null;
  return createHash('sha256').update(readFileSync(requirementsOf(pack))).digest('hex');
}

function readReceipt(): Partial<Record<PythonPack, string>> {
  try {
    return JSON.parse(readFileSync(RECEIPT, 'utf8'));
  } catch {
    return {};
  }
}

/** Starts a program that writes to this terminal. `onStart` gets a way to stop it. */
export function runVisibly(onStart: (stop: () => void) => void): RunVisibly {
  return (program, args, env = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(program, args, {
        cwd: CACHE_FOLDER, // away from any Python project of the user
        env: { ...process.env, ...env },
        stdio: ['ignore', 'inherit', program === UV ? 'pipe' : 'inherit'],
      });
      if (child.stderr) {
        createInterface({ input: child.stderr }).on('line', (line) => {
          if (!UNIMPORTANT.test(line)) console.error(`  ${line.trim()}`);
        });
      }
      onStart(() => child.kill());
      child.once('error', reject);
      child.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error('That did not work, see above. Is this Mac online? Run the same command again to go on'));
      });
    });
}
