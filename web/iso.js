// Draws solid objects in isometric projection: seen from above at an angle,
// where all three directions keep their length and nothing gets smaller with
// distance. All sizes are in floor units, and z is the height.
import { createSvg } from './dom.js';

const UNIT = 26; // pixels
const COS = Math.cos(Math.PI / 6);

export function project(x, y, z = 0) {
  return [(x - y) * COS * UNIT, ((x + y) / 2 - z) * UNIT];
}

const points = (corners) => corners.map((corner) => project(...corner).map((n) => n.toFixed(1)).join()).join(' ');

function face(className, corners) {
  return createSvg('polygon', { class: className, points: points(corners) });
}

/** A box. Only three sides can be seen. `tone` is a CSS class for its colours. */
export function box(x, y, z, width, depth, height, tone = 'metal') {
  const [x2, y2, z2] = [x + width, y + depth, z + height];
  return createSvg('g', { class: tone }, [
    face('left', [[x, y2, z], [x2, y2, z], [x2, y2, z2], [x, y2, z2]]),
    face('right', [[x2, y, z], [x2, y2, z], [x2, y2, z2], [x2, y, z2]]),
    face('top', [[x, y, z2], [x2, y, z2], [x2, y2, z2], [x, y2, z2]]),
  ]);
}

function line(className, from, to) {
  const [[x1, y1], [x2, y2]] = [project(...from), project(...to)];
  return createSvg('line', { class: className, x1, y1, x2, y2 });
}

/** Something flat, painted on a side that faces the lower left. */
function onLeftSide([x, y, z], content) {
  const [left, top] = project(x, y, z);
  return createSvg('g', { transform: `matrix(${COS} .5 0 1 ${left} ${top})` }, content);
}

/** The ground plate of a node, with a rim that can light up. */
export function platform(half, height = 0.35) {
  const corners = (size, z) => [[-size, -size, z], [size, -size, z], [size, size, z], [-size, size, z]];
  return createSvg('g', { class: 'platform' }, [
    face('halo', corners(half + 0.35, -0.05)),
    box(-half, -half, 0, half * 2, half * 2, height, 'plate'),
    face('rim', corners(half - 0.15, height)),
  ]);
}

/** An agent: a chip that carries a tower. Its floors light up while it runs. */
export function agentModel() {
  const parts = [];
  for (const i of [-1, 0, 1]) {
    parts.push(box(i * 0.75 - 0.15, -1.55, 0, 0.3, 0.3, 0.12, 'bright'));
    parts.push(box(-1.55, i * 0.75 - 0.15, 0, 0.3, 0.3, 0.12, 'bright'));
  }
  parts.push(box(-1.3, -1.3, 0, 2.6, 2.6, 0.28));
  for (const i of [-1, 0, 1]) {
    parts.push(box(1.3, i * 0.75 - 0.15, 0, 0.25, 0.3, 0.12, 'bright'));
    parts.push(box(i * 0.75 - 0.15, 1.3, 0, 0.3, 0.25, 0.12, 'bright'));
  }
  parts.push(box(-1.05, -1.05, 0.28, 0.4, 0.4, 0.9));
  parts.push(box(0.65, -1.05, 0.28, 0.4, 0.4, 0.55), box(-1.05, 0.65, 0.28, 0.4, 0.4, 0.55));
  for (let floor = 0; floor < 4; floor++) {
    const z = 0.28 + floor * 0.52;
    parts.push(box(-0.65, -0.65, z, 1.3, 1.3, 0.14, `light floor-${floor}`));
    parts.push(box(-0.75, -0.75, z + 0.14, 1.5, 1.5, 0.38));
  }
  parts.push(box(-0.35, -0.35, 2.36, 0.7, 0.7, 0.12, 'light'));
  parts.push(box(0.65, 0.65, 0.28, 0.4, 0.4, 0.3));
  return createSvg('g', { class: 'model' }, parts);
}

/** A human gate: a person behind a barrier, which opens after a yes. */
export function gateModel() {
  const [x, y] = project(-0.45, -0.45, 0.25);
  const person = createSvg('g', { class: 'person', transform: `translate(${x} ${y})` }, [
    createSvg('ellipse', { class: 'shadow', cx: 0, cy: 2, rx: 19, ry: 9 }),
    createSvg('path', { class: 'body', d: 'M-14,0 V-26 C-14,-42 14,-42 14,-26 V0 C10,7 -10,7 -14,0 Z' }),
    createSvg('path', { class: 'shade', d: 'M14,0 V-26 C14,-36 6,-38 2,-38 C6,-30 5,0 3,5 C8,5 12,3 14,0 Z' }),
    createSvg('circle', { class: 'head', cx: 0, cy: -51, r: 10.5 }),
    createSvg('path', { class: 'shade', d: 'M3,-61 A10.5,10.5 0 0 1 3,-41 C8,-46 8,-56 3,-61 Z' }),
  ]);
  const stripes = (along) =>
    Array.from({ length: 5 }, (_, i) => along(i * 0.5, i % 2 ? 'bright' : 'signal'));
  return createSvg('g', { class: 'model' }, [
    box(-1.3, -1.3, 0, 1.75, 1.75, 0.25),
    person,
    createSvg('g', { class: 'barrier-open' }, stripes((at, tone) => box(-1.28, 1.17, 1.05 + at, 0.14, 0.14, 0.5, tone))),
    box(-1.45, 1, 0, 0.45, 0.45, 1.05),
    createSvg('g', { class: 'barrier-closed' }, stripes((at, tone) => box(-1 + at, 1.17, 0.75, 0.5, 0.14, 0.16, tone))),
    box(1.45, 1.05, 0, 0.2, 0.35, 0.75),
  ]);
}

/** Tools: a filing cabinet, a computer, a radio mast, a picture and a toolbox. */
export function toolModel(kind) {
  const models = {
    files: () => [
      box(-0.55, -0.55, 0, 1.1, 1.1, 1.5),
      ...[0.1, 0.57, 1.04].map((z) =>
        onLeftSide([-0.46, 0.55, z + 0.38], [
          createSvg('rect', { class: 'drawer', width: 24, height: 10, rx: 1 }),
          createSvg('rect', { class: 'handle', x: 8, y: 3.5, width: 8, height: 2.5 }),
        ]),
      ),
      box(-0.4, -0.3, 1.5, 0.75, 0.55, 0.07, 'light'),
    ],
    commands: () => [
      box(-0.15, -0.35, 0, 0.3, 0.2, 0.4),
      box(-0.85, -0.35, 0.35, 1.7, 0.18, 1.15),
      onLeftSide([-0.77, -0.17, 1.42], [
        createSvg('rect', { class: 'screen', width: 40, height: 26, rx: 1.5 }),
        createSvg('path', { class: 'prompt', d: 'M6,7 L12,12 L6,17 M16,18 H26' }),
      ]),
      box(-0.6, 0.3, 0, 1.2, 0.42, 0.08, 'bright'),
    ],
    media: () => [
      box(-0.6, -0.3, 0, 0.2, 0.45, 0.45),
      box(0.4, -0.3, 0, 0.2, 0.45, 0.45),
      box(-0.9, -0.25, 0.4, 1.8, 0.2, 1.4),
      onLeftSide([-0.8, -0.05, 1.7], [
        createSvg('rect', { class: 'screen', width: 41, height: 31, rx: 1.5 }),
        createSvg('circle', { class: 'signal-dot', cx: 31, cy: 9, r: 3.5 }),
        createSvg('path', { class: 'prompt', d: 'M4,27 L14,13 L22,23 L28,17 L37,27' }),
      ]),
    ],
    tools: () => [
      box(-0.85, -0.45, 0, 1.7, 0.9, 0.75),
      box(-0.85, -0.45, 0.75, 1.7, 0.9, 0.1, 'light'),
      box(-0.9, -0.5, 0.85, 1.8, 1, 0.3),
      box(-0.45, -0.08, 1.15, 0.12, 0.16, 0.3, 'bright'),
      box(0.33, -0.08, 1.15, 0.12, 0.16, 0.3, 'bright'),
      box(-0.45, -0.08, 1.45, 0.9, 0.16, 0.12, 'bright'),
      onLeftSide([-0.15, 0.5, 0.95], [createSvg('rect', { class: 'handle', width: 8, height: 7, rx: 1 })]),
    ],
    network: () => {
      const top = [0, 0, 2.3];
      const feet = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
      const at = ([x, y], z) => [x * (1 - z / 2.3), y * (1 - z / 2.3), z];
      const [x, y] = project(...top);
      return [
        box(-0.65, -0.65, 0, 1.3, 1.3, 0.1),
        ...feet.map((foot) => line('mast', at(foot, 0.1), top)),
        ...[0.6, 1.1, 1.6].flatMap((z) =>
          feet.map((foot, i) => line('mast thin', at(foot, z), at(feet[(i + 1) % 4], z))),
        ),
        createSvg('circle', { class: 'signal-dot', cx: x, cy: y, r: 3.5 }),
        createSvg('path', { class: 'waves', d: `M${x + 8},${y - 7} q7,7 0,14 M${x - 8},${y - 7} q-7,7 0,14 M${x + 14},${y - 12} q12,12 0,24 M${x - 14},${y - 12} q-12,12 0,24` }),
      ];
    },
  };
  return createSvg('g', { class: 'model' }, models[kind]());
}

/** The task: a glowing ball on a round stand. */
export function taskModel() {
  return createSvg('g', { class: 'model' }, [
    createSvg('ellipse', { class: 'stand', cx: 0, cy: 6, rx: 46, ry: 24 }),
    createSvg('ellipse', { class: 'stand upper', cx: 0, cy: 0, rx: 46, ry: 24 }),
    createSvg('ellipse', { class: 'ring', cx: 0, cy: 0, rx: 38, ry: 19 }),
    createSvg('circle', { class: 'ball', fill: 'url(#ball)', cx: 0, cy: -38, r: 30 }),
    createSvg('path', { class: 'sign', d: 'M-8,-51 L14,-38 L-8,-25 Z' }),
  ]);
}

/** A path along the floor, through these corners, which it rounds off. */
export function cablePath(corners, radius = 16) {
  const list = corners.map(([x, y]) => project(x, y)).filter(([x, y], i, all) => {
    const before = all[i - 1];
    return !before || Math.hypot(x - before[0], y - before[1]) > 1;
  });
  const toward = ([x1, y1], [x2, y2], distance) => {
    const length = Math.hypot(x2 - x1, y2 - y1);
    const share = Math.min(distance, length / 2) / length;
    return `${(x1 + (x2 - x1) * share).toFixed(1)},${(y1 + (y2 - y1) * share).toFixed(1)}`;
  };
  let path = `M${list[0]}`;
  for (let i = 1; i < list.length - 1; i++) {
    path += ` L${toward(list[i], list[i - 1], radius)} Q${list[i]} ${toward(list[i], list[i + 1], radius)}`;
  }
  return `${path} L${list.at(-1)}`;
}
