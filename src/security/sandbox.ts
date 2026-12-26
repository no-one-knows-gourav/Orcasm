import { realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Capabilities } from '../graph/nodes.js';
import { runProcess, type ProcessResult } from '../system/run-process.js';

export interface SandboxOptions {
  /** The project folder. Paths in `capabilities` are relative to it. */
  folder: string;
  capabilities: Required<Capabilities>;
  input?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

// What any program needs to start: system libraries, but no personal files.
// "file-read-metadata" lets programs look up paths. It reveals whether a file
// exists and how large it is, but neither its content nor a folder's list.
const BASE_RULES = `
(version 1)
(deny default)
(allow file-read-metadata)
(allow sysctl-read)
(allow file-read*
  (literal "/") (literal "/dev/null") (literal "/dev/dtracehelper")
  (subpath "/usr/lib") (subpath "/System/Library")
  (subpath "/System/Volumes/Preboot/Cryptexes")
  (literal (param "PROGRAM")))`;

const ONLY_THIS_PROGRAM = '(allow process-exec (literal (param "PROGRAM")))';

// Lets an agent use the usual developer tools. They get the same sandbox.
const ANY_PROGRAM = `
(allow process-exec*)
(allow process-fork)
(allow signal (target same-sandbox))
(allow file-read*
  (subpath "/bin") (subpath "/sbin") (subpath "/usr") (subpath "/dev")
  (subpath "/opt/homebrew/bin") (subpath "/opt/homebrew/lib")
  (subpath "/opt/homebrew/opt") (subpath "/opt/homebrew/share")
  (subpath "/opt/homebrew/Cellar")
  (subpath "/Library/Frameworks") (subpath "/Library/Developer")
  (subpath "/private/etc/ssl") (subpath "/private/var/select"))
(allow file-write-data (literal "/dev/null"))`;

const NETWORK = `
(allow network*)
(allow system-socket)
(allow file-read* (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf"))
(allow mach-lookup
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.trustd.agent"))`;

// Git runs programs from its folder ("hooks") outside of our sandbox, the next
// time a person uses git. Changing them would be a way to escape.
const PROTECT_GIT = String.raw`(deny file-write* (regex #"/\.[gG][iI][tT](/|$)"))`;

/**
 * Runs a program that can only do what `capabilities` allow. macOS itself
 * enforces this, so it holds even if the program or our own code is faulty.
 */
export async function runSandboxed(
  program: string,
  args: string[],
  options: SandboxOptions,
): Promise<ProcessResult> {
  const { folder, capabilities, input, signal } = options;
  const { profile, parameters } = await createProfile(program, folder, capabilities);
  const definitions = Object.entries(parameters).flatMap(([name, value]) => [
    '-D',
    `${name}=${value}`,
  ]);
  return runProcess(
    '/usr/bin/sandbox-exec',
    [...definitions, '-p', profile, program, ...args],
    {
      folder,
      // Our environment may contain passwords and keys, so pass on very little.
      // PWD tells a shell where it is, as it may not read the parent folders.
      env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8', PWD: folder },
      input,
      signal,
      timeoutMs: options.timeoutMs ?? 60_000,
      maxOutputBytes: options.maxOutputBytes ?? 64 * 1024,
    },
  );
}

/**
 * Writes the rules in Seatbelt's language. Paths are passed as parameters and
 * never become part of the rules, so a strange path cannot change them.
 */
export async function createProfile(
  program: string,
  folder: string,
  capabilities: Required<Capabilities>,
): Promise<{ profile: string; parameters: Record<string, string> }> {
  const parameters: Record<string, string> = { PROGRAM: program };
  const rules = [BASE_RULES, capabilities.allowExec ? ANY_PROGRAM : ONLY_THIS_PROGRAM];
  if (capabilities.allowNetwork) rules.push(NETWORK);

  for (const [index, path] of capabilities.fsRead.entries()) {
    parameters[`READ${index}`] = await realPath(resolve(folder, path));
    rules.push(`(allow file-read* (subpath (param "READ${index}")))`);
  }
  for (const [index, path] of capabilities.fsWrite.entries()) {
    parameters[`WRITE${index}`] = await realPath(resolve(folder, path));
    rules.push(`(allow file-write* (subpath (param "WRITE${index}")))`);
  }
  rules.push(PROTECT_GIT); // last, because the last matching rule wins
  return { profile: rules.join('\n'), parameters };
}

// macOS compares real paths, without symbolic links. A path that does not
// exist yet is allowed: then its nearest existing parent is looked up.
async function realPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return join(await realPath(dirname(path)), basename(path));
  }
}
