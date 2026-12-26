import { diffLines, revealHidden } from './diff.js';
import { create, createFold } from './dom.js';

/**
 * Explains what a person is asked to approve. `continues` says whether other
 * nodes follow, and `decide` is called with true or false.
 */
export function createApproval({ request }, continues, decide) {
  const { message, from, text, changes, commandsRun, toolsUsed = [], command, scripts } = request;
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
  if (toolsUsed.length) {
    heading('Tools that agents used');
    list(toolsUsed.map((use) => `${use.node}: ${use.tool} ${use.input}`.trim()), 'code');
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
  // Without changes or a command, this text is all there is to judge.
  const onlyText = changes.length === 0 && command === null;
  fold(`${from} says (may be wrong)`, create('pre', 'claim', revealHidden(text) || '(nothing)'), onlyText);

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

/** Shows one card for every open gate, and leaves the others alone. */
export function updateApprovals(container, { state, graph, canDecide, decide }) {
  const wanted = state.openGates.map((gate) => String(gate.id));
  for (const element of [...container.children]) {
    if (!wanted.includes(element.dataset.id)) element.remove();
  }
  for (const gate of state.openGates) {
    let element = [...container.children].find((each) => each.dataset.id === String(gate.id));
    if (!element) {
      const continues = graph.edges.some((edge) => edge.from === gate.node);
      element = createApproval(gate, continues, (approved) => decide(gate.id, approved));
      element.dataset.id = gate.id;
      container.append(element);
      element.scrollIntoView(); // the question and the warnings come first
    }
    element.querySelectorAll('button').forEach((button) => (button.disabled = !canDecide));
  }
}
