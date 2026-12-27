// Turns the list of events into what the page shows. There is no other state,
// so showing an earlier moment means applying fewer events.

export const TASK_TITLE = 'Your task';

export function createState(graph) {
  return {
    status: 'idle', // idle, running, ended
    ending: null, // the "end" event
    pressure: 'normal',
    now: 0,
    openGates: [],
    nodes: new Map(graph.nodes.map((node) => [node.name, createNode()])),
    edges: graph.edges.map(({ from, to, channel }) => ({ from, to, channel, count: 0, lastAt: null })),
    first: graph.nodes[0].name,
    thread: [], // the entries of all nodes, in order
  };
}

function createNode() {
  return {
    state: 'IDLE',
    contextMB: 0,
    entries: [], // what it received, wrote and did
    spans: [], // { state, from, to }, where "to" is null for the current one
    answer: null, // the answer in progress; tokens are added to it
    answers: [],
    tokenTimes: [],
    memory: [], // { at, value } in MB
    actions: [], // the events of what it did with tools
    decisions: [], // only for human gates: { askedAt, at, approved }
  };
}

export function stateAfter(graph, events, count) {
  const state = createState(graph);
  for (const event of events.slice(0, count)) applyEvent(state, event);
  return state;
}

export function applyEvent(state, event) {
  state.now = event.at;
  const node = state.nodes.get(event.node);
  switch (event.type) {
    case 'start':
      state.status = 'running';
      addEntry(state, state.first, 'received', TASK_TITLE, event.prompt);
      break;
    case 'state':
      if (event.state === 'QUEUED') {
        node.answer = { kind: 'wrote', node: event.node, title: 'Wrote', text: '', tokens: 0, queuedAt: event.at };
        node.answers.push(node.answer);
      }
      if (['DONE', 'CANCELLED', 'FAILED'].includes(event.state)) {
        if (node.answer) node.answer.endAt = event.at;
        setMemory(node, 0, event.at);
      }
      // Its context is on disk now, and comes back with the next token.
      if (event.state === 'EVICTED') setMemory(node, 0, event.at);
      setState(node, event.state, event.at);
      break;
    case 'token': {
      const { answer } = node;
      if (answer.tokens === 0) {
        node.entries.push(answer);
        state.thread.push(answer);
        answer.firstAt = event.at;
        answer.waited = event.at - answer.queuedAt;
      }
      answer.text += event.text;
      answer.tokens++;
      answer.lastAt = event.at;
      node.tokenTimes.push(event.at);
      // The last tokens can arrive after the answer is done, or on disk.
      if (event.contextMB !== undefined && answer.endAt === undefined && node.state !== 'EVICTED') {
        setMemory(node, event.contextMB, event.at);
      }
      break;
    }
    case 'answer':
      node.answer.promptTokens = event.promptTokens;
      node.answer.completionTokens = event.completionTokens;
      break;
    case 'message': {
      const { from, to, channel, text } = event;
      const edge = state.edges.find((e) => e.from === from && e.to === to && e.channel === channel);
      edge.count++;
      edge.lastAt = event.at;
      addEntry(state, to, 'received', `From ${from}`, text);
      break;
    }
    case 'action':
      addEntry(state, event.node, event.ok ? 'did' : 'failed', `${event.action} ${event.target}`, event.result);
      node.actions.push(event);
      break;
    case 'gate':
      state.openGates.push(event);
      node.decisions.push({ askedAt: event.at, at: null, approved: null });
      setState(node, 'WAITING', event.at);
      break;
    case 'decision':
      state.openGates = state.openGates.filter((gate) => gate.id !== event.id);
      Object.assign(node.decisions.at(-1), { at: event.at, approved: event.approved });
      addEntry(state, event.node, event.approved ? 'did' : 'failed', event.approved ? 'You approved' : 'You rejected', '');
      setState(node, event.approved ? 'APPROVED' : 'REJECTED', event.at);
      break;
    case 'pressure':
      state.pressure = event.level;
      break;
    case 'end':
      state.status = 'ended';
      state.ending = event;
      state.openGates = [];
      for (const each of state.nodes.values()) {
        if (each.state === 'WAITING') setState(each, 'CANCELLED', event.at);
        const last = each.spans.at(-1);
        if (last && last.to === null) last.to = event.at;
        if (each.contextMB > 0) setMemory(each, 0, event.at);
      }
  }
}

function setMemory(node, value, at) {
  node.contextMB = value;
  node.memory.push({ at, value });
}

function setState(node, state, at) {
  node.state = state;
  const last = node.spans.at(-1);
  if (last && last.to === null) last.to = at;
  // Only the states that last for a while are drawn on the timeline.
  if (['QUEUED', 'RUNNING', 'SUSPENDED', 'EVICTED', 'WAITING'].includes(state)) {
    node.spans.push({ state, from: at, to: null });
  }
}

function addEntry(state, node, kind, title, text) {
  const entry = { kind, node, title, text };
  state.nodes.get(node).entries.push(entry);
  state.thread.push(entry);
}

/** One line about an event, for the timeline. */
export function describeEvent(event) {
  switch (event.type) {
    case 'start':
      return 'The run starts';
    case 'state':
      return `${event.node}: ${stateLabel(event.state).toLowerCase()}`;
    case 'token':
      return `${event.node} writes`;
    case 'answer':
      return `${event.node} finishes an answer`;
    case 'message':
      return `${event.from} sends its result to ${event.to}`;
    case 'action':
      return `${event.node}: ${event.action} ${event.target}${event.ok ? '' : ' (failed)'}`;
    case 'gate':
      return `${event.node} asks you`;
    case 'decision':
      return event.approved ? 'You approved' : 'You rejected';
    case 'pressure':
      return `Memory pressure: ${event.level}`;
    case 'end':
      return `The run ends: ${describeEnding(event)}`;
    default:
      return event.type;
  }
}

export function describeEnding({ reason }) {
  const texts = {
    complete: 'finished',
    'turn-limit': 'stopped at the turn limit',
    rejected: 'you rejected a request',
    cancelled: 'stopped',
    failed: 'failed',
  };
  return texts[reason] ?? reason;
}

export function stateLabel(state) {
  const labels = {
    IDLE: 'Idle',
    QUEUED: 'Queued',
    RUNNING: 'Running',
    SUSPENDED: 'Paused',
    EVICTED: 'Paused on disk',
    DONE: 'Done',
    CANCELLED: 'Stopped',
    FAILED: 'Failed',
    WAITING: 'Needs you',
    APPROVED: 'Approved',
    REJECTED: 'Rejected',
  };
  return labels[state] ?? state;
}

// --- Measurements, calculated from the state

const SPEED_WINDOW_MS = 1500; // "now" means the average over this time

/** How many tokens a node writes per second at this moment. */
export function speedNow({ tokenTimes, state }, now) {
  if (state !== 'RUNNING') return 0;
  const recent = tokenTimes.slice(-200).filter((at) => at > now - SPEED_WINDOW_MS);
  if (recent.length < 2) return 0;
  // Right after the start, the window is not full yet.
  return (recent.length * 1000) / Math.max(250, Math.min(SPEED_WINDOW_MS, now - recent[0]));
}

/** Writing speed of a whole answer, or null if it is too short to tell. */
export function speedOfAnswer({ tokens, firstAt, lastAt }) {
  return tokens > 5 && lastAt > firstAt ? ((tokens - 1) * 1000) / (lastAt - firstAt) : null;
}

const WAITING_STATES = ['QUEUED', 'SUSPENDED', 'EVICTED'];

/** Splits the time of an answer, in ms: waiting, reading the prompt, writing. */
export function timeOfAnswer(node, answer, now) {
  const end = answer.endAt ?? now;
  const first = Math.min(answer.firstAt ?? end, end);
  const time = { waiting: 0, reading: 0, writing: 0 };
  const overlap = (span, from, to) =>
    Math.max(0, Math.min(span.to ?? now, to) - Math.max(span.from, from));
  for (const span of node.spans) {
    if (WAITING_STATES.includes(span.state)) time.waiting += overlap(span, answer.queuedAt, end);
    if (span.state === 'RUNNING') {
      time.reading += overlap(span, answer.queuedAt, first);
      time.writing += overlap(span, first, end);
    }
  }
  return time;
}

/** How long the model worked for this agent, in ms. */
export function inferenceTime(node, now) {
  const running = node.spans.filter((span) => span.state === 'RUNNING');
  return running.reduce((sum, { from, to }) => sum + (to ?? now) - from, 0);
}

/**
 * How much of its part of the chip an agent uses. Agents that run at the same
 * time share it equally, because every step computes one token for each.
 *
 *     { now: 0.5, run: 0.31, sharedWith: ['critic'] }
 *
 * `now` is its share at this moment, `run` its share of the whole run so far.
 */
export function occupancy(graph, state, name) {
  const { engine } = graph.nodes.find((node) => node.name === name);
  const names = graph.nodes.filter((node) => node.kind === 'agent' && node.engine === engine).map((node) => node.name);
  const isRunning = (each) => state.nodes.get(each).state === 'RUNNING';
  const changes = names.flatMap((each) =>
    state.nodes.get(each).spans
      .filter((span) => span.state === 'RUNNING')
      .flatMap(({ from, to }) => [
        { at: from, change: 1, own: each === name },
        { at: to ?? state.now, change: -1, own: each === name },
      ]),
  );
  changes.sort((a, b) => a.at - b.at);
  let [time, running, own, last] = [0, 0, 0, 0];
  for (const { at, change, own: isOwn } of changes) {
    if (own > 0) time += (at - last) / running;
    running += change;
    if (isOwn) own += change;
    last = at;
  }
  return {
    now: state.status === 'running' && isRunning(name) ? 1 / names.filter(isRunning).length : 0,
    run: state.now > 0 ? Math.min(1, time / state.now) : 0,
    sharedWith: names.filter((each) => each !== name && isRunning(each)),
  };
}

const BIN_SIZES = [250, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000, 300_000];

/** Tokens per second over time, as { at, value }. */
export function tokenRate(times, duration) {
  const size = BIN_SIZES.find((ms) => duration / ms <= 60) ?? duration / 60;
  const counts = new Array(Math.max(1, Math.ceil(duration / size))).fill(0);
  for (const at of times) counts[Math.min(counts.length - 1, Math.floor(at / size))]++;
  const points = counts.map((count, i) => {
    const width = Math.min(size, duration - i * size) || size;
    return { at: i * size + width / 2, value: (count * 1000) / width, width };
  });
  // Too short to say anything about the speed yet.
  if (points.length > 1 && points.at(-1).width < size / 2) points.pop();
  return points;
}

/** The memory of all nodes together, over time. */
export function totalMemory(nodes) {
  const samples = nodes
    .flatMap((node, index) => node.memory.map((sample) => ({ ...sample, index })))
    .sort((a, b) => a.at - b.at);
  const current = nodes.map(() => 0);
  return samples.map(({ at, value, index }) => {
    current[index] = value;
    return { at, value: current.reduce((sum, mb) => sum + mb, 0) };
  });
}
