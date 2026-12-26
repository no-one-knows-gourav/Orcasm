import { realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { Capabilities } from '../graph/nodes.js';
import { OWN_FOLDERS } from '../system/paths.js';
import { runProcess, type ProcessResult } from '../system/run-process.js';

/** Permissions as real paths, without symbolic links. */
export interface Access {
  read: string[];
  write: string[];
  /** Paths that other permissions depend on. See `guardPaths`. */
  guarded: string[];
  /** Never writable, even inside `write`. */
  protected: string[];
}

export interface SandboxOptions {
  /** The project folder. Paths in `capabilities` are relative to it. */
  folder: string;
  capabilities: Required<Capabilities>;
  /**
   * Where the paths in `capabilities` lead. Find this out once, before any
   * agent starts: later, an agent may have replaced a folder by a link to
   * somewhere else. Default: look now.
   */
  access?: Access;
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
  (global-name "com.apple.trustd.agent"))
; Not the sockets of programs on this Mac. Docker's, for example, gives full
; control over the computer. This one looks up internet addresses.
(deny network-outbound (remote unix-socket))
(allow network-outbound (literal "/private/var/run/mDNSResponder"))`;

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
  const access = options.access ?? (await resolveAccess(folder, capabilities));
  const { profile, parameters } = createProfile(program, capabilities, access);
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
      // Or it could change files after a person has reviewed them.
      stopLeftovers: true,
    },
  );
}

/**
 * Finds the real paths behind the permissions of an agent. `others` are the
 * permissions of the rest of the team, and `protect` are more paths that
 * nobody may change.
 */
export async function resolveAccess(
  folder: string,
  capabilities: Required<Capabilities>,
  others: Required<Capabilities>[] = [],
  protect: string[] = [],
): Promise<Access> {
  const find = (paths: readonly string[]) =>
    Promise.all(paths.map((path) => realPath(resolve(folder, path))));
  const [read, write, guarded, ownPaths] = await Promise.all([
    find(capabilities.fsRead),
    find(capabilities.fsWrite),
    find(others.flatMap(({ fsRead, fsWrite }) => [...fsRead, ...fsWrite])),
    find([...OWN_FOLDERS, ...protect]),
  ]);
  return { read, write, guarded: [...read, ...write, ...guarded], protected: ownPaths };
}

/**
 * Writes the rules in Seatbelt's language. Paths are passed as parameters and
 * never become part of the rules, so a strange path cannot change them.
 */
export function createProfile(
  program: string,
  { allowExec, allowNetwork }: Required<Capabilities>,
  access: Access,
): { profile: string; parameters: Record<string, string> } {
  const parameters: Record<string, string> = { PROGRAM: program };
  const parameter = (path: string) => {
    const name = `PATH${Object.keys(parameters).length}`;
    parameters[name] = path;
    return `(param "${name}")`;
  };

  const rules = [BASE_RULES, allowExec ? ANY_PROGRAM : ONLY_THIS_PROGRAM];
  if (allowNetwork) rules.push(NETWORK);
  for (const path of access.read) rules.push(`(allow file-read* (subpath ${parameter(path)}))`);
  for (const path of access.write) rules.push(`(allow file-write* (subpath ${parameter(path)}))`);

  // The last matching rule wins, so what is never allowed comes last.
  rules.push(PROTECT_GIT, ...guardPaths(access, parameter));
  for (const path of access.protected) {
    if (access.write.some((root) => isInside(path, root) || isInside(root, path))) {
      rules.push(`(deny file-write* (subpath ${parameter(path)}))`);
    }
  }
  return { profile: rules.join('\n'), parameters };
}

/**
 * If an agent replaced "src" by a link to the home folder, permission for
 * "src" would mean permission for everything, at the latest after a restart.
 * So such paths cannot become links, and the folders around them cannot be
 * moved away. Links in other places are harmless, because macOS follows them
 * before it checks a path.
 */
function guardPaths(access: Access, parameter: (path: string) => string): string[] {
  const noLink = new Set<string>();
  const noMove = new Set<string>();
  const isWritable = (path: string) => access.write.some((root) => isInside(path, root));
  for (const path of [...access.guarded, ...access.protected]) {
    if (isWritable(path)) noLink.add(path);
    for (let parent = dirname(path); isWritable(parent); parent = dirname(parent)) {
      noMove.add(parent);
      if (parent === dirname(parent)) break; // the root of the disk
    }
  }
  return [
    ...[...noLink, ...noMove].map(
      (path) =>
        `(deny file-write-create (require-all (vnode-type SYMLINK) (literal ${parameter(path)})))`,
    ),
    ...[...noMove].map((path) => `(deny file-write-unlink (literal ${parameter(path)}))`),
  ];
}

/** Is `path` the same as `folder`, or somewhere inside it? */
function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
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
