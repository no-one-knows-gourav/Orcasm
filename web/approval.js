import { diffLines, revealHidden } from './diff.js';
import { create, createFold } from './dom.js';

/**
 * Explains what a person is asked to approve. `continues` says whether other
 * nodes follow, and `decide` is called with true or false.
 */
export function createApproval({ request }, continues, decide) {
  const { message, from, text, changes, commandsRun, command, scripts } = request;
  const element = create('section', 'gate');
  const heading = (title) => element.append(create('h3', '', title));
  const createList = (lines, className = '') =>
    create('ul', className, lines.map((line) => create('li', '', revealHidden(line))));
  const list = (lines, className) => element.append(createList(lines, className));
  // What matters for the decision is always open when a request arrives.
  const fold = (title, content, open) => element.append(createFold(title, [content], { open, remember: false }));
  element.append(create('h2', '', revealHidden(message)));
  if (request.warnings.length) list(request.warnings, 'warnings');

  heading(changes.length ? 'Files changed, and saved already' : 'No files were changed');
  for (const { path, before, after } of changes) {
    const diff = create('div', 'diff');
    diff.append(create('p', 'path', revealHidden(path) + (before === null ? ' (new file)' : '')));
    const lines = create('div', 'lines');
    const signs = { added: '+ ', removed: '- ', same: '  ', skipped: '' };
    // A run recorded without texts has only their lengths.
    const isHidden = /^\[\d+ characters hidden\]$/.test(after);
    const parts = isHidden ? [{ type: 'skipped', text: after }] : diffLines(before, after);
    for (const part of parts) {
      lines.append(create('pre', part.type, signs[part.type] + revealHidden(part.text)));
    }
    diff.append(lines);
    element.append(diff);
  }
  if (commandsRun.length) {
    heading('Commands that agents ran');
    list(commandsRun.map((run) => `${run.node}: ${run.command}`), 'code');
  }
  if (command !== null) {
    heading('Command');
    element.append(create('pre', 'command', revealHidden(command)));
    if (scripts.length) {
      list(scripts.map((script) => `"${script.name}" stands for: ${script.command}`), 'code');
    }
  }
  fold('If you approve', createList(request.ifApproved), true);
  fold('If you reject', createList(request.ifRejected), false);
  fold(`${from} says (may be wrong)`, create('pre', 'claim', revealHidden(text) || '(nothing)'), false);

  const buttons = create('div', 'buttons');
  const approveLabel =
    command !== null ? 'Approve and run command' : continues ? 'Approve and continue' : 'Approve';
  const approve = create('button', 'primary', approveLabel);
  const reject = create('button', '', 'Reject');
  approve.addEventListener('click', () => decide(true));
  reject.addEventListener('click', () => decide(false));
  buttons.append(approve, reject);
  element.append(buttons);
  return element;
}
