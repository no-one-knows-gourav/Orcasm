// The isometric scene. It is built once for a graph, and afterwards only the
// attributes and texts that depend on the state are changed.
import { createSvg, formatNumber, setText } from './dom.js';
import { agentModel, cablePath, gateModel, platform, project, taskModel, toolModel } from './iso.js';
import { arrange, HALF } from './layout.js';
import { stateLabel } from './state.js';

const CHANNEL_LABELS = {
  IPC_CONTROL: 'instructions',
  HUMAN_CHECKPOINT: 'to review',
  EXEC_STDOUT_PIPE: 'output',
  DIAGNOSTIC_REPORT: 'findings',
};
export const TOOL_NAMES = { files: 'Files', commands: 'Commands', network: 'Network', media: 'Media', tools: 'Tools' };
const CARD = { width: 236, height: 72, bottom: -88 };
const PAD_HALF = 1.1;
const RECENT_MS = 700; // how long a tool stays lit after it was used

export function createScene({ graph, viewport, onSelect, onTask }) {
  const plan = arrange(graph);
  const updates = []; // functions that take (state, speeds, selected)

  // --- Cables, below everything else
  const ground = createSvg('g');
  const cable = (corners, className) => {
    const d = cablePath(corners);
    const group = createSvg('g', { class: `cable ${className}` }, [
      createSvg('path', { class: 'shell', d }),
      createSvg('path', { class: 'core', d }),
      createSvg('path', { class: 'flow', d, pathLength: 100 }),
    ]);
    ground.append(group);
    return group;
  };
  const { task, positions, toolPositions } = plan;
  const first = positions.get(graph.nodes[0].name);
  const taskCable = cable([[task.x + 1.5, task.y], [first.x - HALF, first.y]], 'main');
  updates.push((state) => {
    taskCable.classList.toggle('used', state.status !== 'idle');
  });

  const texts = createSvg('g');
  graph.edges.forEach((edge, index) => {
    const corners = plan.cables[index];
    const group = cable(corners, 'main');
    // Next to the end. For a cable around the outside, on its outer side: below
    // it if it leads back, and otherwise above it, between the cards of two nodes.
    const [x, y] = project(...corners.at(-1));
    const lane = corners[2][1];
    let spot = { x: x - 14, y: y - 18, 'text-anchor': 'end' };
    if (corners.length > 4 && lane > corners[0][1]) {
      const [laneX, laneY] = project((corners[2][0] + corners[3][0]) / 2, lane);
      spot = { x: laneX - 14, y: laneY + 28, 'text-anchor': 'end' };
    } else if (corners.length > 4) {
      const [laneX, laneY] = project(positions.get(edge.from).x + 11.5, lane);
      spot = { x: laneX + 6, y: laneY - 12, 'text-anchor': 'start' };
    }
    const label = createSvg('text', { class: 'cable-label', ...spot });
    texts.append(label);
    updates.push((state) => {
      const { count, lastAt } = state.edges[index];
      const latest = Math.max(...state.edges.map((each) => each.lastAt ?? -Infinity));
      group.classList.toggle('used', count > 0);
      group.classList.toggle('active', count > 0 && state.status === 'running' && latest - lastAt < 50);
      setText(label, CHANNEL_LABELS[edge.channel] + (count > 1 ? ` ×${count}` : ''));
    });
  });

  // --- Things on the floor. Those further back are drawn first.
  const things = [];
  const place = ({ x, y }, id, label, parts, onActivate) => {
    const [left, top] = project(x, y);
    const group = createSvg(
      'g',
      { class: 'thing', transform: `translate(${left} ${top})`, tabindex: 0, role: 'button', 'aria-label': label },
      parts,
    );
    group.addEventListener('click', (event) => {
      event.stopPropagation();
      onActivate();
    });
    group.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onActivate();
    });
    things.push({ depth: x + y, group });
    if (id) updates.push((_state, _speeds, selected) => group.setAttribute('aria-pressed', id === selected));
    return group;
  };

  const taskGroup = place(task, null, 'Your task', [taskModel()], onTask);
  taskGroup.classList.add('task');
  taskGroup.append(createSvg('text', { class: 'tool-label', y: 54, 'text-anchor': 'middle' }, 'Your task'));
  updates.push((state) => (taskGroup.dataset.state = state.status === 'running' ? 'RUNNING' : 'IDLE'));

  for (const node of graph.nodes) {
    const isAgent = node.kind === 'agent';
    const model = isAgent ? agentModel() : gateModel();
    model.setAttribute('transform', `translate(0 ${project(0, 0, 0.35)[1]})`);
    const group = place(
      positions.get(node.name),
      node.name,
      `${isAgent ? 'Agent' : 'Human gate'} ${node.name}`,
      [platform(HALF), model],
      () => onSelect(node.name),
    );
    const card = createCard(positions.get(node.name), node.name);
    texts.append(card.group);
    updates.push((state, speeds) => {
      const { state: name, decisions, tokenTimes } = state.nodes.get(node.name);
      group.dataset.state = name;
      card.group.dataset.state = name;
      setText(card.state, stateLabel(name));
      const count = (approved) => decisions.filter((each) => each.approved === approved).length;
      if (!isAgent) setText(card.value, decisions.length ? `${count(true)} ✓  ${count(false)} ✕` : '');
      else if (name === 'RUNNING') setText(card.value, `${speeds.get(node.name).toFixed(0)} tokens/s`);
      else setText(card.value, tokenTimes.length ? `${formatNumber(tokenTimes.length)} tokens` : '');
    });
  }

  for (const { id, kind, owner } of plan.tools) {
    const position = toolPositions.get(id);
    const from = positions.get(owner);
    const link = cable([[position.x, from.y + HALF], [position.x, position.y - PAD_HALF]], 'thin');
    const model = toolModel(kind);
    model.setAttribute('transform', `translate(0 ${project(0, 0, 0.2)[1]})`);
    const group = place(position, id, `${TOOL_NAMES[kind]} of ${owner}`, [platform(PAD_HALF, 0.2), model], () => onSelect(id));
    group.classList.add('tool');
    const [x, y] = project(position.x + PAD_HALF, position.y + PAD_HALF);
    // A little to the left, away from the card of a node in the next row.
    const label = createSvg('text', { class: 'tool-label', x: x - 16, y: y + 23, 'text-anchor': 'middle' });
    texts.append(label);
    updates.push((state) => {
      const uses = state.nodes.get(owner).actions.filter((action) => toolOf(action) === kind);
      const last = uses.at(-1);
      const lit = last && state.status === 'running' && state.now - last.at < RECENT_MS;
      group.dataset.state = lit ? (last.ok ? 'RUNNING' : 'FAILED') : 'IDLE';
      link.classList.toggle('used', uses.length > 0);
      link.classList.toggle('active', Boolean(lit));
      setText(label, TOOL_NAMES[kind] + (uses.length ? ` · ${uses.length}` : ''));
    });
  }
  things.sort((a, b) => a.depth - b.depth);

  // --- Putting it together. The size follows from what is in it.
  const corners = [
    ...[...positions.values(), task].flatMap(({ x, y }) => [project(x - 3, y), project(x, y - 3), project(x + 3, y + 3)]),
    ...[...positions.values()].flatMap(({ x, y }) => {
      const [centre, top] = project(x, y);
      return [-1, 1].map((side) => [centre + (side * CARD.width) / 2, top + CARD.bottom - CARD.height - 8]);
    }),
    ...[...toolPositions.values()].flatMap(({ x, y }) => [project(x - 1, y + 1.5), project(x + 1.5, y + 2)]),
    ...plan.cables.flat().map(([x, y]) => project(x, y)),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const margin = 26;
  const bounds = {
    x: Math.min(...xs) - margin - 20,
    y: Math.min(...ys) - margin,
    width: Math.max(...xs) - Math.min(...xs) + 2 * margin + 40,
    height: Math.max(...ys) - Math.min(...ys) + 2 * margin,
  };
  const svg = createSvg('svg', { class: 'scene', viewBox: Object.values(bounds).join(' ') }, [
    createDefinitions(),
    ground,
    ...things.map(({ group }) => group),
    texts,
  ]);
  viewport.replaceChildren(svg);

  // --- Size and movement
  let zoom = null; // null: fit into the window
  const resize = () => {
    const fit = Math.min(viewport.clientWidth / bounds.width, viewport.clientHeight / bounds.height);
    const scale = zoom ?? Math.min(1.35, Math.max(0.5, fit * 0.99));
    svg.style.width = `${bounds.width * scale}px`;
    svg.style.height = `${bounds.height * scale}px`;
    return scale;
  };
  // What is at `point` stays there, as in a map. Default: the centre.
  const setZoom = (factor, point = null) => {
    const window = viewport.getBoundingClientRect();
    const { x, y } = point ?? { x: window.x + window.width / 2, y: window.y + window.height / 2 };
    const before = svg.getBoundingClientRect();
    zoom = factor === null ? null : Math.min(2.5, Math.max(0.4, resize() * factor));
    resize();
    const after = svg.getBoundingClientRect();
    viewport.scrollLeft += after.x + ((x - before.x) / before.width) * after.width - x;
    viewport.scrollTop += after.y + ((y - before.y) / before.height) * after.height - y;
    return zoom !== null;
  };
  resize();

  return {
    resize,
    setZoom,
    update: (state, speeds, selected) => {
      for (const update of updates) update(state, speeds, selected);
    },
  };
}

export function toolOf({ action }) {
  return { run: 'commands', open: 'media', tool: 'tools' }[action] ?? 'files';
}

/** The small sign above a node. */
function createCard({ x, y }, name) {
  const [centre, top] = project(x, y);
  const shortName = name.length > 16 ? `${name.slice(0, 15)}…` : name;
  const text = (attributes, content = '') => createSvg('text', attributes, content);
  const state = text({ class: 'card-state', x: 13, y: 58 });
  const value = text({ class: 'card-value', x: CARD.width - 13, y: 58, 'text-anchor': 'end' });
  const group = createSvg(
    'g',
    { class: 'card', transform: `translate(${centre - CARD.width / 2} ${top + CARD.bottom - CARD.height})` },
    [
      createSvg('line', { class: 'card-pole', x1: CARD.width / 2, x2: CARD.width / 2, y1: CARD.height, y2: CARD.height + 10 }),
      createSvg('rect', { class: 'card-back', width: CARD.width, height: CARD.height, rx: 10 }),
      createSvg('circle', { class: 'card-dot', cx: 19, cy: 23.5, r: 5.5 }),
      text({ class: 'card-name', x: 33, y: 31 }, shortName),
      state,
      value,
    ],
  );
  return { group, state, value };
}

function createDefinitions() {
  const stop = (offset, className) => createSvg('stop', { offset, class: className });
  return createSvg('defs', {}, [
    createSvg('radialGradient', { id: 'ball', cx: 0.35, cy: 0.3, r: 0.8 }, [
      stop('0', 'ball-light'),
      stop('0.55', 'ball-middle'),
      stop('1', 'ball-dark'),
    ]),
  ]);
}
