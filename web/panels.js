// The panels on the right and at the bottom. They describe the whole team, or
// whatever is selected in the scene.
import { barChart, laneChart, timeChart } from './charts.js';
import { createChip } from './chip.js';
import { create, createFold, formatMB, formatNumber, formatSeconds, setText } from './dom.js';
import { createHud, ENGINE_NAMES } from './hud.js';
import { toolsOf } from './layout.js';
import { permissionsOf } from './permissions.js';
import { TOOL_NAMES, toolOf } from './scene.js';
import { inferenceTime, occupancy, speedOfAnswer, stateLabel, timeOfAnswer, tokenRate, totalMemory } from './state.js';

const ANSWER_PARTS = [
  { label: 'Waiting', className: 'series-waiting' },
  { label: 'Reading', className: 'series-reading' },
  { label: 'Writing', className: 'series-writing' },
];

/**
 * Creates the panels for a selection: the name of a node, the id of a tool, or
 * null. Returns { right, bottom, update(state) }.
 */
export function createPanels(graph, folder, selected) {
  if (selected === null) return overview(graph, folder);
  const tool = graph.nodes.flatMap(toolsOf).find(({ id }) => id === selected);
  const node = graph.nodes.find(({ name }) => name === (tool?.owner ?? selected));
  if (tool) return toolPanels(node, tool);
  return node.kind === 'agent' ? agentPanels(graph, node) : gatePanels(graph, node);
}

// --- Building blocks

const panel = (title, content) => create('section', 'panel', [create('header', '', [create('h3', '', title)]), ...content]);

function list(rows) {
  return create('dl', 'rows', Object.entries(rows).flatMap(([name, value]) => [create('dt', '', name), create('dd', '', value)]));
}

/** Large numbers. Returns the element, and a function that takes the values. */
function tiles(title, labels, frame = panel) {
  const values = labels.map(() => create('strong'));
  const grid = create('div', 'tiles', labels.map((label, i) => create('p', 'tile', [values[i], create('span', '', label)])));
  return {
    element: frame(title, [grid]),
    update: (texts) => texts.forEach((text, i) => setText(values[i], text)),
  };
}

function permissions(rows) {
  return create('ul', 'permissions', rows.map(([label, allowed, detail]) => {
    const item = create('li', allowed ? 'allowed' : 'blocked', [create('span', '', label), create('span', 'detail', detail)]);
    return item;
  }));
}

/**
 * What a node received, wrote and did. Only changes what is different. The
 * newest entry is open, and the others show their text after a click.
 */
function activity(title) {
  const items = create('ol', 'entries');
  const empty = create('p', 'empty', 'Nothing has happened here yet');
  const element = createFold(title, [items, empty], { open: true });
  const touched = new WeakSet(); // entries that the user opened or closed
  return {
    element,
    update(entries) {
      empty.hidden = entries.length > 0;
      while (items.children.length > entries.length) items.lastChild.remove();
      entries.forEach((entry, index) => {
        let item = items.children[index];
        if (!item) {
          const heading = create('summary', 'title', [create('span'), create('span')]);
          item = create('li', '', [create('details', '', [heading, create('pre')])]);
          heading.addEventListener('click', () => touched.add(item));
          items.append(item);
        }
        const details = item.firstChild;
        if (!touched.has(item)) details.open = index === entries.length - 1;
        item.className = entry.kind;
        const [heading, text] = details.children;
        setText(heading.firstChild, entry.title);
        setText(heading.lastChild, entry.side ?? describeSpeed(entry));
        setText(text, entry.text);
      });
    },
  };
}

function describeSpeed(answer) {
  if (!answer.tokens) return '';
  const speed = speedOfAnswer(answer);
  return speed === null ? `after ${formatSeconds(answer.waited)}` : `${speed.toFixed(0)} tokens/s`;
}

/** Average writing speed over all answers, or null. */
function averageSpeed(answers) {
  const measured = answers.filter((answer) => speedOfAnswer(answer) !== null);
  const time = measured.reduce((sum, { firstAt, lastAt }) => sum + lastAt - firstAt, 0);
  return time > 0 ? (measured.reduce((sum, { tokens }) => sum + tokens - 1, 0) * 1000) / time : null;
}

const sum = (items, pick) => items.reduce((total, item) => total + (pick(item) ?? 0), 0);
const names = (nodes) => [...new Set(nodes)].join(', ');
const durationOf = (state) => Math.max(1000, state.now);

// --- The whole team

function overview(graph, folder) {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  const capable = (test) => names(agents.filter((agent) => test(agent.capabilities)).map(({ name }) => name));
  const numbers = tiles('Counts', ['Messages', 'File changes', 'Commands', 'Answers'], createFold);
  const hud = createHud(graph);
  const chip = createFold('Chip', [hud.element], { open: true });
  const byAgent = barChart({
    title: 'Tokens by agent',
    parts: [{ label: 'Tokens', className: 'series-writing' }],
    format: formatNumber,
    fold: true,
  });
  byAgent.element.classList.add('by-agent');
  const lanes = laneChart({ title: 'Who ran when' });
  const tokens = timeChart({ title: 'Token activity', note: 'per second', format: (v) => `${v.toFixed(1)} tokens/s` });
  const memory = timeChart({ title: 'Context memory', note: 'MB', format: formatMB, steps: true });

  const writers = capable(({ fsWrite }) => fsWrite.length > 0);
  const runners = capable(({ allowExec }) => allowExec);
  const online = capable(({ allowExec, allowNetwork }) => allowExec && allowNetwork);
  const commands = graph.nodes.filter((node) => node.command).map(({ name }) => name);
  const safety = createFold('Permissions', [
    permissions([
      ['Change files', writers !== '', writers || 'nobody'],
      ['Run commands', runners !== '', runners ? `${runners}, in a sandbox` : 'nobody'],
      ['Use the network', online !== '', online || 'nobody'],
      ['After you approve', commands.length > 0, commands.length ? `${names(commands)}, without a sandbox` : 'nothing'],
    ]),
  ]);
  const about = createFold('Team', [
    list({
      Agents: String(agents.length),
      'Human gates': String(graph.nodes.length - agents.length),
      Model: names(agents.map(({ model }) => model.split('/').at(-1))) || 'none',
      Folder: folder ?? 'Recorded run',
    }),
  ]);
  const hint = create('p', 'hint', 'Click anything in the scene for details.');
  return {
    right: [...(agents.length ? [chip] : []), byAgent.element, numbers.element, safety, about, hint],
    bottom: [lanes.element, tokens.element, memory.element],
    update(state) {
      const duration = durationOf(state);
      const nodes = [...state.nodes.values()];
      hud.update(state);
      const actions = nodes.flatMap((node) => node.actions);
      numbers.update([
        formatNumber(sum(state.edges, ({ count }) => count)),
        formatNumber(actions.filter(({ action, ok }) => ok && (action === 'write' || action === 'edit')).length),
        formatNumber(actions.filter(({ action }) => action === 'run').length),
        formatNumber(sum(nodes, ({ answers }) => answers.filter(({ endAt }) => endAt !== undefined).length)),
      ]);
      byAgent.update(
        state.status === 'idle' ? [] : agents.map(({ name }) => ({ label: name, values: [state.nodes.get(name).tokenTimes.length] })),
      );
      lanes.update({ rows: [...state.nodes].map(([label, { spans }]) => ({ label, spans })), duration });
      const times = nodes.flatMap(({ tokenTimes }) => tokenTimes);
      tokens.update({ points: times.length ? tokenRate(times, duration) : [], duration });
      memory.update({ points: totalMemory(nodes), duration });
    },
  };
}

// --- One agent

const CHIP_PARTS = { 'metal-gpu': ['gpu', 'GPU'], 'ane-coreml': ['ane', 'Neural Engine'], 'cpu-efficiency': ['cpu', 'CPU'] };

const formatShare = (share) => (share > 0 && share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`);
const formatSize = (mb) => (mb < 1000 ? formatMB(mb) : `${(mb / 1000).toFixed(1)} GB`);

/** A name, a value, a bar, and a line that says what the bar compares. */
function meter(label) {
  const [value, fill, detail] = [create('strong'), create('i'), create('p', 'detail')];
  return {
    element: create('li', 'meter', [create('div', '', [create('span', '', label), value]), create('span', 'bar', [fill]), detail]),
    update(text, share, explanation) {
      setText(value, text);
      fill.style.width = `${Math.min(1, share) * 100}%`;
      setText(detail, explanation);
    },
  };
}

/** What one agent uses of the chip. Recordings of older versions have no `hardware`. */
function chipPanel(graph, agent) {
  const { name, engine, model, resources } = agent;
  const [part, partName] = CHIP_PARTS[engine] ?? ['cpu', engine];
  const totalMB = graph.hardware?.memoryMB;
  const modelMB = graph.hardware?.modelsMB[model] ?? 0;
  const alsoUse = names(
    graph.nodes.filter((node) => node.kind === 'agent' && node.name !== name && node.model === model && node.engine === engine).map((node) => node.name),
  );
  const chip = createChip({ signs: ['memory', part], signScale: 1.5 });
  const compute = meter(partName);
  const context = meter('Memory for its context');
  const weights = meter('Memory for its model');
  const meters = [compute, context, ...(modelMB ? [weights] : [])];
  if (modelMB) {
    weights.update(
      `about ${formatSize(modelMB)}`,
      modelMB / totalMB,
      `${formatShare(modelMB / totalMB)} of this Mac's ${Math.round((totalMB * 1e6) / 2 ** 30)} GB${alsoUse ? `, shared with ${alsoUse}` : ''}`,
    );
  }
  return {
    element: createFold('On the chip', [
      create('div', '', [chip.element]),
      create('ul', 'meters', meters.map(({ element }) => element)),
      create('p', 'hint', 'Lit cores show a share, not which cores are busy. Only what your team uses is counted.'),
    ], { open: true }),
    update(state) {
      const { contextMB, state: agentState } = state.nodes.get(name);
      const { now, run, sharedWith } = occupancy(graph, state, name);
      const hasEnded = state.status === 'ended';
      const share = hasEnded ? run : now;
      chip.element.classList.toggle('still', now === 0);
      chip.light(part, share, `${partName} ${formatShare(share)}`);
      const usedMB = modelMB + contextMB;
      chip.light('memory', totalMB ? usedMB / totalMB : 0, usedMB ? `Memory ${formatSize(usedMB)}` : 'Memory');

      const sofar = `${formatShare(run)} of the run so far`;
      const others = names(sharedWith);
      compute.update(
        formatShare(share),
        share,
        state.status === 'idle'
          ? 'Nothing runs yet'
          : hasEnded
            ? 'On average over the whole run'
            : now > 0
              ? `${others ? `Now, shared with ${others}` : 'Now, all for itself'} · ${sofar}`
              : `${others ? `Now used by ${others}` : 'Not used now'} · ${sofar}`,
      );
      context.update(
        formatMB(contextMB),
        contextMB / resources.softCapMB,
        agentState === 'EVICTED'
          ? 'Saved on disk, to make room for others'
          : `${formatShare(contextMB / resources.softCapMB)} of its limit of ${formatNumber(resources.softCapMB)} MB`,
      );
    },
  };
}

function agentPanels(graph, agent) {
  const { name, resources } = agent;
  const numbers = tiles('Now', ['State', 'Inference', 'Token speed', 'First word', 'Tokens read', 'Written']);
  const tokens = timeChart({ title: 'Token activity', note: 'per second', format: (v) => `${v.toFixed(1)} tokens/s` });
  const times = barChart({ title: 'Time per answer', parts: ANSWER_PARTS, format: formatSeconds });
  const memory = timeChart({ title: 'Context memory', note: 'MB', format: formatMB, steps: true });
  const entries = activity('Activity');
  const chip = chipPanel(graph, agent);

  const settings = createFold('Settings', [
    list({
      Model: agent.model,
      'Runs on': ENGINE_NAMES[agent.engine] ?? agent.engine ?? 'unknown',
      Priority: agent.priority,
      'Context limit': `${formatNumber(resources.maxContextTokens)} tokens`,
      'Memory limit': `${formatNumber(resources.softCapMB)} MB`,
    }),
    create('p', 'hint', 'Change these in your team file.'),
  ], { open: true });
  const flow = createFold('Input and output', [
    list({
      'Gets work from': names([
        ...(graph.nodes[0].name === name ? ['you'] : []),
        ...graph.edges.filter((edge) => edge.to === name).map(({ from }) => from),
      ]) || 'nobody',
      'Sends results to': names(graph.edges.filter((edge) => edge.from === name).map(({ to }) => to)) || 'nobody',
    }),
  ]);
  const rights = createFold('Permissions', [
    permissions(permissionsOf(agent).map(({ label, level, detail }) => [label, level === 'allowed', detail])),
  ]);
  const instructions = createFold('Instructions', [create('pre', 'instructions', agent.instructions || 'none')]);
  return {
    right: [chip.element, settings, flow, rights, instructions, entries.element],
    bottom: [numbers.element, tokens.element, times.element, memory.element],
    update(state) {
      const node = state.nodes.get(name);
      const duration = durationOf(state);
      const { answers, tokenTimes } = node;
      const average = averageSpeed(answers);
      chip.update(state);
      const started = answers.filter(({ waited }) => waited !== undefined);
      numbers.update([
        stateLabel(node.state),
        formatSeconds(inferenceTime(node, state.now)),
        average === null ? '–' : `${average.toFixed(0)}/s`,
        started.length ? formatSeconds(sum(started, ({ waited }) => waited) / started.length) : '–',
        formatNumber(sum(answers, ({ promptTokens }) => promptTokens)),
        formatNumber(tokenTimes.length),
      ]);
      tokens.update({ points: tokenTimes.length ? tokenRate(tokenTimes, duration) : [], duration });
      times.update(
        answers.map((answer, i) => {
          const { waiting, reading, writing } = timeOfAnswer(node, answer, state.now);
          return { label: `Answer ${i + 1}`, values: [waiting, reading, writing] };
        }),
      );
      memory.update({ points: node.memory, duration });
      entries.update(node.entries);
    },
  };
}

// --- One human gate

function gatePanels(graph, gate) {
  const { name, message, command } = gate;
  const numbers = tiles('Now', ['State', 'Approved', 'Rejected', 'Waited']);
  const waits = barChart({ title: 'Time until you decided', parts: [{ label: 'Waiting for you', className: 'state-waiting' }], format: formatSeconds });
  const lanes = laneChart({ title: 'Around this gate' });
  const entries = activity('Activity');
  const neighbours = [...new Set(graph.edges.flatMap(({ from, to }) => (from === name || to === name ? [from, to] : [])))];
  const settings = createFold('Settings', [
    list({ Asks: message, 'Runs after approval': command ?? 'nothing', Sandbox: command === null ? 'not needed' : 'none, it has all of your permissions' }),
  ], { open: true });
  const flow = createFold('Input and output', [
    list({
      'Reviews work of': names(graph.edges.filter((edge) => edge.to === name).map(({ from }) => from)) || 'nobody',
      'Then sends': command === null ? 'the approved text' : "the command's output",
      To: names(graph.edges.filter((edge) => edge.from === name).map(({ to }) => to)) || 'nobody',
    }),
  ]);
  return {
    right: [settings, flow, entries.element],
    bottom: [numbers.element, waits.element, lanes.element],
    update(state) {
      const node = state.nodes.get(name);
      const wait = ({ askedAt, at }) => (at ?? state.now) - askedAt;
      const count = (approved) => formatNumber(node.decisions.filter((each) => each.approved === approved).length);
      numbers.update([stateLabel(node.state), count(true), count(false), formatSeconds(sum(node.decisions, wait))]);
      waits.update(node.decisions.map((decision, i) => ({ label: `Request ${i + 1}`, values: [wait(decision)] })));
      lanes.update({ rows: neighbours.map((label) => ({ label, spans: state.nodes.get(label).spans })), duration: durationOf(state) });
      entries.update(node.entries);
    },
  };
}

// --- One tool

const ACTION_NAMES = { read: 'Read', list: 'List', write: 'Write', edit: 'Edit', unfinished: 'Unfinished', run: 'Run', open: 'Open', tool: 'Use' };

function toolPanels(node, { kind, owner }) {
  const isGate = node.kind === 'human-gate';
  const numbers = tiles(`${TOOL_NAMES[kind]} of ${owner}`, ['Uses', 'Failed', 'Last used']);
  const kinds = barChart({ title: 'Uses by kind', parts: [{ label: 'Worked', className: 'series-writing' }, { label: 'Failed', className: 'state-waiting' }], format: formatNumber });
  const activityChart = timeChart({ title: 'Uses over time', note: 'in total', format: (v) => `${v} uses`, steps: true });
  const entries = activity('Activity');
  const details = {
    files: () => ({
      'May read': node.capabilities.fsRead.join(', ') || 'nothing',
      'May change': node.capabilities.fsWrite.join(', ') || 'nothing',
      'Never changes': '.git folders',
    }),
    commands: () => ({
      Runs: isGate ? node.command : 'commands that the agent chooses',
      When: isGate ? 'after you approve' : 'whenever the agent wants',
      Sandbox: isGate ? 'none, it has all of your permissions' : 'yes, with the permissions of the agent',
    }),
    media: () => ({
      'May open': node.modalities.join(', '),
      From: 'the project folder, and what you attach',
      Permission: 'comes with being able to take in media',
    }),
    tools: () => Object.fromEntries(node.tools.map(({ name, readOnly }) => [name, readOnly ? 'only looks things up' : 'can change things'])),
    network: () => ({
      'Used through': node.capabilities?.allowExec ? 'the commands of this agent' : 'nothing, because it cannot run commands',
      Limits: 'any address',
    }),
  };
  const measured = kind !== 'network';
  const hint = kind === 'tools'
    ? 'Tools are part of your program, so no sandbox limits them.'
    : kind === 'media'
    ? 'Hidden files, and files outside of the project, stay closed.'
    : !measured
    ? 'Orcasm does not record what is sent over the network.'
    : isGate
      ? 'Nothing limits this command, so check what it runs before you approve.'
      : 'macOS enforces these limits with a sandbox.';
  const settings = createFold('Settings', [
    list({ 'Belongs to': owner, ...details[kind]() }),
    create('p', 'hint', hint),
  ], { open: true });
  return {
    right: measured ? [settings, entries.element] : [settings],
    bottom: measured ? [numbers.element, kinds.element, activityChart.element] : [],
    update(state) {
      if (!measured) return;
      const uses = state.nodes.get(owner).actions.filter((action) => toolOf(action) === kind);
      const last = uses.at(-1);
      numbers.update([formatNumber(uses.length), formatNumber(uses.filter(({ ok }) => !ok).length), last ? formatSeconds(last.at) : '–']);
      kinds.update(
        [...new Set(uses.map(({ action }) => action))].map((action) => {
          const same = uses.filter((use) => use.action === action);
          return { label: ACTION_NAMES[action] ?? action, values: [same.filter(({ ok }) => ok).length, same.filter(({ ok }) => !ok).length] };
        }),
      );
      const points = uses.map(({ at }, i) => ({ at, value: i + 1 }));
      activityChart.update({ points: points.length ? [{ at: 0, value: 0 }, ...points] : [], duration: durationOf(state) });
      entries.update(
        uses.map(({ action, target, input, ok, result, at }) => ({
          kind: ok ? 'did' : 'failed',
          title: `${ACTION_NAMES[action] ?? action} ${target}`,
          side: `at ${formatSeconds(at)}`,
          text: input ? `${input}\n→ ${result}` : result,
        })),
      );
    },
  };
}
