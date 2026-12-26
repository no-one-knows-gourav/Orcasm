import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { runProcess } from '../system/run-process.js';
import type { FileChange } from '../tools/actions.js';
import { formatApproval, revealHidden, type ApprovalRequest } from './approval.js';

/**
 * Shows a request in the terminal and asks for "y" or "n". Everything other
 * than a clear yes means no. Use it as `onApproval` of a SiliconRuntime.
 */
export async function approveInTerminal(request: ApprovalRequest): Promise<boolean> {
  const { stdin: input, stdout: output } = process;
  for (const change of request.changes) output.write(`\n${await formatChange(change)}`);

  const terminal = createInterface({ input, output });
  try {
    // Without a person at the keyboard, the input ends and nobody ever answers.
    const ended = new Promise<string>((resolve) => terminal.on('close', () => resolve('')));
    terminal.on('SIGINT', () => process.kill(process.pid, 'SIGINT')); // Ctrl+C
    const question = terminal.question(`\n${formatApproval(request)}\nApprove? (y/n) `);
    const answer = await Promise.race([question, ended]);
    return ['y', 'yes'].includes(answer.trim().toLowerCase());
  } finally {
    terminal.close();
  }
}

/** Compares before and after with the "diff" program of macOS. */
export async function formatChange({ path, before, after }: FileChange): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'orcasm-diff-')); // only we can read it
  try {
    const files = [join(folder, 'before'), join(folder, 'after')];
    await writeFile(files[0]!, before ?? '');
    await writeFile(files[1]!, after);
    const { output } = await runProcess('/usr/bin/diff', ['-u', '-L', path, '-L', path, ...files], {
      folder,
      timeoutMs: 10_000,
      maxOutputBytes: Infinity,
    });
    return revealHidden(output || `${path}: written, but nothing changed\n`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
