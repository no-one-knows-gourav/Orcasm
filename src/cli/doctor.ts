import { parseArgs } from 'node:util';
import { diagnoseTeam } from '../runtime/diagnose-team.js';
import { diagnose, type CheckResult, type CheckStatus } from '../system/diagnose.js';
import { inspectSystem } from '../system/inspect.js';
import { loadGraph } from './load-graph.js';

const SYMBOLS: Record<CheckStatus, string> = {
  pass: '✓',
  warn: '!',
  fail: '✗',
};

/** Prints a health report. Returns the exit code: 1 if any check failed. */
export async function doctor(args: string[]): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  if (positionals.length > 1) throw new Error('Name one file, for example: orcasm doctor team.mjs');
  const graph = positionals[0] ? await loadGraph(positionals[0]) : null;

  const system = await inspectSystem();
  const results = diagnose(system);
  print(results);
  if (graph) {
    console.log(`\nTeam "${graph.name}"`);
    const forTeam = diagnoseTeam(graph, system);
    print(forTeam);
    results.push(...forTeam);
  }

  const failures = results.filter((result) => result.status === 'fail').length;
  console.log(failures === 0 ? '\nReady to go.' : `\nProblems to fix: ${failures}`);
  return failures === 0 ? 0 : 1;
}

function print(results: CheckResult[]): void {
  const width = Math.max(...results.map(({ name }) => name.length));
  for (const { name, status, detail, fix } of results) {
    const lines = detail.replaceAll('\n', `\n${' '.repeat(width + 3)}`);
    console.log(`${SYMBOLS[status]} ${name.padEnd(width)} ${lines}`);
    if (fix) console.log(`  → ${fix}`);
  }
}
