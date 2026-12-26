import { createApproval } from './approval.js';
import { byId, create, formatMB, formatNumber, formatSeconds, setText } from './dom.js';
import { createPanels } from './panels.js';
import { createScene } from './scene.js';
import { applyEvent, createState, describeEnding, describeEvent, stateAfter } from './state.js';

const RETRY_MS = 2000;
const REDRAW_MS = 80; // many events in a short time cost only one redraw
const CLOCK_MS = 250;
const SPEED_WINDOW_MS = 1500; // "now" means the average over this time

const key = location.hash.slice(1);
let info = null; // the graph, and what we may do with it
let events = [];
let live = null; // the state after all events
let shown = null; // the state on screen, which may be an earlier one
let position = null; // how many events are shown, or null for all
let selected = null; // a node, a tool, or null for the whole team
let connected = false;
let startedAt = 0; // on the clock of this page
let scene = null;
let panels = null;

// --- Talking to the server

async function post(path, body = {}) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) showProblem((await response.json()).error.message);
  } catch {
    showProblem('Orcasm does not answer');
  }
}

/** Reads one JSON object per line, for as long as the server is running. */
async function follow() {
  const response = await fetch('/api/events', { headers: { authorization: `Bearer ${key}` } });
  if (response.status === 401) throw new Error('Open the link that orcasm printed in the terminal');
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    const lines = (rest + value).split('\n');
    rest = lines.pop();
    for (const line of lines) receive(JSON.parse(line));
  }
}

function receive(message) {
  if (message.type === 'graph') {
    info = message;
    connected = true;
    reset();
    buildPage();
  } else {
    if (message.type === 'start') reset();
    events.push(message);
    // Events arrive a little late, never early. So the earliest start that fits
    // is the best guess.
    startedAt = Math.min(startedAt, performance.now() - message.at);
    applyEvent(live, message);
  }
  requestRender();
}

function reset() {
  events = [];
  position = null;
  live = createState(info.graph);
  shown = live;
  startedAt = Infinity;
}

let problemTimer;
let problem = null;
function showProblem(text) {
  problem = text;
  clearTimeout(problemTimer);
  problemTimer = setTimeout(() => {
    problem = null;
    requestRender();
  }, 4000);
  requestRender();
}

// --- Drawing

function buildPage() {
  const { graph, folder, canRun } = info;
  document.title = `${graph.name} · Orcasm`;
  setText(byId('name'), graph.name);
  setText(byId('folder'), folder ?? 'Recorded run');
  byId('run').hidden = !canRun;
  byId('gates').replaceChildren(); // ids start again after a restart
  scene = createScene({
    graph,
    viewport: byId('viewport'),
    onSelect: (id) => select(id === selected ? null : id),
    onTask: () => (canRun ? byId('prompt').focus() : select(null)),
  });
  select(null);
}

function select(id) {
  selected = id;
  byId('close').hidden = id === null;
  setText(byId('subject'), id === null ? 'Whole team' : id.replace('/', ' › '));
  panels = createPanels(info.graph, info.folder, id);
  byId('details').replaceChildren(...panels.right);
  byId('bottom').replaceChildren(...panels.bottom);
  byId('bottom').hidden = panels.bottom.length === 0;
  byId('right').scrollTop = 0;
  scene.resize();
  render();
}

let renderTimer = null;
function requestRender() {
  renderTimer ??= setTimeout(render, REDRAW_MS);
}

function render() {
  clearTimeout(renderTimer);
  renderTimer = null;
  renderStatus();
  if (!info) return;
  // Between events, time still goes on.
  if (position === null && live.status === 'running' && connected) {
    live.now = Math.max(live.now, performance.now() - startedAt);
  }
  const speeds = new Map([...shown.nodes].map(([name, node]) => [name, speedNow(node)]));
  scene.update(shown, speeds, selected);
  renderKeyFigures(speeds);
  renderGates();
  panels.update(shown);
  renderTimeline();
}

function speedNow({ tokenTimes, state }) {
  if (state !== 'RUNNING') return 0;
  const recent = tokenTimes.slice(-200).filter((at) => at > shown.now - SPEED_WINDOW_MS);
  if (recent.length < 2) return 0;
  // Right after the start, the window is not full yet.
  return (recent.length * 1000) / Math.max(250, Math.min(SPEED_WINDOW_MS, shown.now - recent[0]));
}

function renderStatus() {
  const text = () => {
    if (problem) return problem;
    if (!info) return null; // keep what is there
    if (!connected) return 'Not connected. Is orcasm still running?';
    if (live.status === 'idle') return 'Ready';
    if (live.openGates.length > 0) return 'Waiting for you';
    if (live.status === 'running') return 'Running';
    if (live.ending.error) return `Failed: ${live.ending.error}`;
    return live.ending.reason === 'complete' ? 'Finished' : `Ended: ${describeEnding(live.ending)}`;
  };
  const status = byId('status');
  setText(status, text() ?? status.textContent);
  status.className = problem || (info && !connected) || live?.openGates.length || live?.ending?.error ? 'alert' : '';
  const running = live?.status === 'running';
  byId('start').disabled = running || !connected;
  byId('stop').disabled = !running || !connected;
}

function renderKeyFigures(speeds) {
  const nodes = [...shown.nodes.values()];
  const total = (pick) => nodes.reduce((sum, node) => sum + pick(node), 0);
  const isRunning = shown.status === 'running';
  setText(byId('figure-time'), formatSeconds(shown.now));
  setText(byId('figure-tokens'), formatNumber(total((node) => node.tokenTimes.length)));
  setText(byId('figure-speed'), `${formatNumber(isRunning ? [...speeds.values()].reduce((a, b) => a + b, 0) : 0)}/s`);
  setText(byId('figure-memory'), formatMB(total((node) => node.contextMB)));
  setText(byId('figure-pressure'), shown.pressure);
  byId('figure-pressure').className = shown.pressure === 'normal' ? '' : 'alert';
}

function renderGates() {
  const container = byId('gates');
  const wanted = shown.openGates.map((gate) => String(gate.id));
  for (const element of [...container.children]) {
    if (!wanted.includes(element.dataset.id)) element.remove();
  }
  for (const gate of shown.openGates) {
    let element = [...container.children].find((each) => each.dataset.id === String(gate.id));
    if (!element) {
      const continues = info.graph.edges.some((edge) => edge.from === gate.node);
      element = createApproval(gate, continues, (approved) => post('/api/decide', { id: gate.id, approved }));
      element.dataset.id = gate.id;
      container.append(element);
      element.scrollIntoView(); // the question and the warnings come first
    }
    // Only the present can be decided, not a moment in the past.
    const canDecide = info.canRun && connected && position === null;
    element.querySelectorAll('button').forEach((button) => (button.disabled = !canDecide));
  }
}

// --- Going back in time

function renderTimeline() {
  for (const id of ['back', 'forward', 'live', 'time']) byId(id).disabled = events.length === 0;
  if (events.length === 0) return void setText(byId('moment'), 'Nothing has happened yet');
  const count = position ?? events.length;
  const current = events[count - 1];
  const duration = Math.max(1, events.at(-1).at);
  byId('time').max = duration;
  byId('time').value = position === null ? duration : current.at;
  setText(byId('moment'), `${formatSeconds(current.at)} · ${describeEvent(current)}`);
  byId('back').disabled = count <= 1;
  byId('forward').disabled = position === null;
  byId('live').disabled = position === null;
}

function goTo(count) {
  position = count >= events.length ? null : Math.max(1, count);
  shown = position === null ? live : stateAfter(info.graph, events, position);
  render();
}

/** Moves to the next event in this direction, skipping single words. */
function step(direction) {
  let count = (position ?? events.length) + direction;
  while (count > 1 && count < events.length && events[count - 1].type === 'token') count += direction;
  goTo(count);
}

byId('time').addEventListener('input', () => {
  const time = Number(byId('time').value);
  const next = events.findIndex((event) => event.at > time);
  goTo(next === -1 ? events.length : next);
});
byId('back').addEventListener('click', () => step(-1));
byId('forward').addEventListener('click', () => step(1));
byId('live').addEventListener('click', () => goTo(events.length));

// --- Controls

byId('run').addEventListener('submit', (event) => {
  event.preventDefault();
  void post('/api/run', { prompt: byId('prompt').value });
});
byId('prompt').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    byId('run').requestSubmit();
  }
});
byId('stop').addEventListener('click', () => post('/api/stop'));
byId('close').addEventListener('click', () => select(null));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && selected !== null) select(null);
});
byId('zoom-in').addEventListener('click', () => scene?.setZoom(1.25));
byId('zoom-out').addEventListener('click', () => scene?.setZoom(0.8));
byId('zoom-fit').addEventListener('click', () => scene?.setZoom(null));

// Drag the floor to move around. A click without dragging closes the details.
const viewport = byId('viewport');
let drag = null;
viewport.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || event.target.closest('.thing')) return;
  drag = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop, moved: false };
  viewport.setPointerCapture(event.pointerId);
});
viewport.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
  drag.moved ||= Math.hypot(dx, dy) > 4;
  viewport.scrollLeft = drag.left - dx;
  viewport.scrollTop = drag.top - dy;
});
viewport.addEventListener('pointerup', () => {
  if (drag && !drag.moved && selected !== null) select(null);
  drag = null;
});
viewport.addEventListener('pointercancel', () => (drag = null));

new ResizeObserver(() => {
  scene?.resize();
  requestRender();
}).observe(viewport);
setInterval(() => {
  if (live?.status === 'running' && position === null) requestRender();
}, CLOCK_MS);

// --- Start, and connect again if the server was restarted

byId('figures').append(
  ...[
    ['figure-time', 'Run time', 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18'],
    ['figure-tokens', 'Tokens written', 'M5 7h14M5 12h14M5 17h8'],
    ['figure-speed', 'Tokens now', 'M13 3L6 13h5l-1 8l8-11h-6z'],
    ['figure-memory', 'Context memory', 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4'],
    ['figure-pressure', 'Memory pressure', 'M4 16a8 8 0 1 1 16 0M12 16l4-5'],
  ].map(([id, label, path]) => {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', path);
    icon.append(line);
    const value = create('strong', '', '–');
    value.id = id;
    return create('li', '', [icon, create('p', '', [create('span', '', label), value])]);
  }),
);

while (true) {
  try {
    await follow();
  } catch (error) {
    if (!info) setText(byId('status'), error.message);
  }
  connected = false;
  requestRender();
  await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
}
