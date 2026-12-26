import { diagnose, type CheckStatus } from '../system/diagnose.js';
import { inspectSystem } from '../system/inspect.js';

const SYMBOLS: Record<CheckStatus, string> = {
  pass: '✓',
  warn: '!',
  fail: '✗',
};

/** Prints a health report. Returns the exit code: 1 if any check failed. */
export async function doctor(): Promise<number> {
  const results = diagnose(await inspectSystem());

  for (const { name, status, detail, fix } of results) {
    console.log(`${SYMBOLS[status]} ${name.padEnd(8)} ${detail}`);
    if (fix) console.log(`  → ${fix}`);
  }

  const failures = results.filter((result) => result.status === 'fail').length;
  console.log(
    failures === 0 ? '\nReady to go.' : `\nProblems to fix: ${failures}`,
  );
  return failures === 0 ? 0 : 1;
}
