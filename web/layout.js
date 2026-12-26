// Decides where to draw the nodes: each one to the right of those it gets
// messages from. Edges that lead back, in a loop, are ignored for this.

/** Returns the column and row of every node, and which edges lead back. */
export function layout({ nodes, edges }) {
  const outgoing = new Map(nodes.map(({ name }) => [name, []]));
  for (const edge of edges) outgoing.get(edge.from).push(edge);

  // Walk along the edges. One that leads to a node we came through closes a loop.
  const back = new Set();
  const status = new Map();
  const finished = [];
  const visit = (name) => {
    status.set(name, 'open');
    for (const edge of outgoing.get(name)) {
      if (status.get(edge.to) === 'open') back.add(edge);
      else if (!status.has(edge.to)) visit(edge.to);
    }
    status.set(name, 'finished');
    finished.push(name);
  };
  for (const { name } of nodes) if (!status.has(name)) visit(name);

  // Everything that a node leads to was finished before it. So in reverse, we
  // always know a node's final column before moving on to the next nodes.
  const columns = new Map(nodes.map(({ name }) => [name, 0]));
  for (const name of finished.reverse()) {
    for (const edge of outgoing.get(name)) {
      if (back.has(edge)) continue;
      columns.set(edge.to, Math.max(columns.get(edge.to), columns.get(name) + 1));
    }
  }

  const used = []; // how many rows each column has so far
  const places = new Map();
  for (const { name } of nodes) {
    const column = columns.get(name);
    const row = used[column] ?? 0;
    used[column] = row + 1;
    places.set(name, { column, row });
  }
  const rows = Math.max(...used);
  // Centre short columns next to tall ones.
  for (const place of places.values()) place.row += (rows - used[place.column]) / 2;
  return { places, back, columns: used.length, rows };
}

// --- The floor plan of the isometric scene. Positions are in floor units: x
// leads to the lower right of the screen, and y to the lower left.

const COLUMN_STEP = 10;
export const HALF = 2; // half the width of a platform
const TOOL_DISTANCE = 4.6;
const TOOL_STEP = 2.9;
const LANE = 2.5; // distance of a cable from a platform, enough to pass three tools

/** The tools of a node. They belong to one node, because its permissions do. */
export function toolsOf(node) {
  const kinds = [];
  if (node.kind === 'human-gate') {
    if (node.command !== null) kinds.push('commands');
  } else {
    const { fsRead, fsWrite, allowExec, allowNetwork } = node.capabilities;
    if (fsRead.length + fsWrite.length > 0) kinds.push('files');
    if (allowExec) kinds.push('commands');
    if (allowNetwork) kinds.push('network');
  }
  return kinds.map((kind) => ({ id: `${node.name}/${kind}`, kind, owner: node.name }));
}

/** Where everything stands, and along which corners the cables run. */
export function arrange(graph) {
  const { places, back } = layout(graph);
  const tools = graph.nodes.flatMap(toolsOf);
  const rowStep = tools.length > 0 ? 13 : 9;
  const positions = new Map(
    [...places].map(([name, { column, row }]) => [name, { x: column * COLUMN_STEP, y: row * rowStep }]),
  );
  const ys = [...positions.values()].map(({ y }) => y);

  const toolPositions = new Map();
  for (const node of graph.nodes) {
    const { x, y } = positions.get(node.name);
    toolsOf(node).forEach(({ id }, i, { length }) => {
      toolPositions.set(id, { x: x + (i - (length - 1) / 2) * TOOL_STEP, y: y + TOOL_DISTANCE });
    });
  }

  let above = Math.min(...ys) - 3.5;
  let below = Math.max(...ys) + (tools.length > 0 ? 7 : 3.5);
  const cables = graph.edges.map((edge) => {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    const start = from.x + HALF;
    const end = to.x - HALF;
    const isBack = back.has(edge);
    if (!isBack && end - start < COLUMN_STEP) {
      const middle = (start + end) / 2;
      return [[start, from.y], [middle, from.y], [middle, to.y], [end, to.y]];
    }
    // Around the outside, so that no cable runs under another platform.
    const side = isBack ? 1 : -1;
    const lane = isBack ? below++ : above--;
    return [
      [start, from.y + side],
      [start + LANE, from.y + side],
      [start + LANE, lane],
      [end - LANE, lane],
      [end - LANE, to.y + side],
      [end, to.y + side],
    ];
  });

  const first = positions.get(graph.nodes[0].name);
  const task = { x: first.x - 7, y: first.y };
  return { positions, tools, toolPositions, cables, task };
}
