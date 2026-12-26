// Compiles the Swift helpers, unless they are up to date already.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HELPERS = ['memory-monitor', 'apple-tools'];
// The SDK that belongs to the installed compiler. Left alone, macOS picks the
// newest SDK, and compiling fails if that one is newer than the compiler.
const matchingSdk = '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk';

/**
 * Some updates of Apple's Command Line Tools leave an old file behind, so that
 * one module is defined twice and nothing compiles. Deleting it would need an
 * administrator, so we show the compiler an empty file in its place.
 */
function hideLeftover() {
  const folder = '/Library/Developer/CommandLineTools/usr/include/swift';
  const [old, current] = ['module.modulemap', 'bridging.modulemap'].map((name) => `${folder}/${name}`);
  if (!existsSync(old) || !existsSync(current)) return [];
  const temporary = mkdtempSync(join(tmpdir(), 'orcasm-')); // not next to what we publish
  const [empty, overlay] = ['empty', 'overlay.json'].map((name) => join(temporary, name));
  writeFileSync(empty, '');
  const roots = [{ type: 'file', name: old, 'external-contents': empty }];
  writeFileSync(overlay, JSON.stringify({ version: 0, roots }));
  return ['-vfsoverlay', overlay];
}

for (const name of HELPERS) {
  const source = `native/${name}.swift`;
  const output = `native/build/${name}`;
  if (existsSync(output) && statSync(output).mtimeMs > statSync(source).mtimeMs) continue;
  console.log(`Compiling the Swift helper ${name} (up to 20 seconds the first time) ...`);
  mkdirSync('native/build', { recursive: true });
  const env = { ...process.env };
  if (!env.SDKROOT && existsSync(matchingSdk)) env.SDKROOT = matchingSdk;
  execFileSync(
    'swiftc',
    ['-O', '-target', 'arm64-apple-macos15.0', source, '-o', output, ...hideLeftover()],
    { env, stdio: 'inherit' },
  );
}
