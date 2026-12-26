// Compiles the Swift helper, unless it is up to date already.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';

const source = 'native/memory-monitor.swift';
const output = 'native/build/memory-monitor';
// The SDK that belongs to the installed compiler. Left alone, macOS picks the
// newest SDK, and compiling fails if that one is newer than the compiler.
const matchingSdk = '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk';

const upToDate = existsSync(output) && statSync(output).mtimeMs > statSync(source).mtimeMs;
if (!upToDate) {
  console.log('Compiling the Swift helper (about 20 seconds the first time) ...');
  mkdirSync('native/build', { recursive: true });
  const env = { ...process.env };
  if (!env.SDKROOT && existsSync(matchingSdk)) env.SDKROOT = matchingSdk;
  execFileSync(
    'swiftc',
    ['-O', '-target', 'arm64-apple-macos14.0', source, '-o', output],
    { env, stdio: 'inherit' },
  );
}
