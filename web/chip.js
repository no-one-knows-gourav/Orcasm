// An M-series chip, drawn like the things in the scene. Its parts light up by
// how much of them is used. The website shows the same chip.
import { createSvg, setText } from './dom.js';
import { box, project } from './iso.js';

/** Boxes in rows, from the back to the front: size, gap, and a height for each. */
function cores([x, y], columns, rows, [width, depth], heightOf) {
  return Array.from({ length: columns * rows }, (_, i) => {
    const [column, row] = [i % columns, Math.floor(i / columns)];
    const core = box(x + column * (width + 0.14), y + row * (depth + 0.14), 0.65, width, depth, heightOf(column, row));
    core.style.setProperty('--order', column + row);
    return core;
  });
}

const PACKAGE_DEPTH = 4.1;

/** Two memory packages that fill up from the front, in exact proportion. */
function memory(share) {
  return [-4.3, 0.2].flatMap((y, i) => {
    const filled = Math.min(1, Math.max(0, share * 2 - (1 - i))) * PACKAGE_DEPTH;
    const piece = (from, depth, tone) => {
      if (depth <= 0) return [];
      // The lid is smaller than the package.
      const [start, end] = [Math.max(from, y + 0.4), Math.min(from + depth, y + PACKAGE_DEPTH - 0.4)];
      const lid = end > start ? [box(-6, start, 1.1, 1.9, end - start, 0.12, tone)] : [];
      return [box(-6.4, from, 0.35, 2.7, depth, 0.75, tone), ...lid];
    };
    const empty = PACKAGE_DEPTH - filled;
    return [...piece(y, empty, 'metal'), ...piece(y + empty, filled, 'metal on')];
  });
}

// `label` is the place on the floor above which the name floats.
const PARTS = [
  { id: 'memory', name: 'Unified memory', label: [-5, 0], boxes: () => memory(0) },
  { id: 'gpu', name: 'GPU', label: [-0.2, -2.2], boxes: () => cores([-2.7, -4.1], 5, 2, [0.86, 1.95], () => 0.8) },
  {
    id: 'cpu',
    name: 'CPU',
    label: [4.4, -2.2],
    boxes: () => [...cores([2.75, -4.1], 2, 2, [1.6, 1.2], () => 0.95), ...cores([2.75, -1.3], 4, 1, [0.73, 1.1], () => 0.5)],
  },
  { id: 'ane', name: 'Neural Engine', label: [-0.7, 2.4], boxes: () => cores([-2.7, 0.45], 4, 4, [0.94, 0.86], (x, y) => 0.4 + ((x + y) % 2) * 0.18) },
  { id: 'media', name: 'Media engine', label: [3.9, 2.4], boxes: () => cores([1.85, 0.45], 3, 1, [1.32, 3.86], (x) => 0.75 - x * 0.18) },
];

/** How many of these cores to light. Even a little use shows as one core. */
export const litCores = (share, count) => (share > 0 ? Math.min(count, Math.max(1, Math.round(share * count))) : 0);

function createSign(part, scale) {
  const [x, y] = project(...part.label, 1.3);
  const plate = createSvg('rect', { y: -14, height: 28, rx: 8 });
  const text = createSvg('text', { y: 5.5, 'text-anchor': 'middle' });
  const element = createSvg('g', { class: 'part label', transform: `translate(${x} ${y}) scale(${scale})` }, [
    createSvg('line', { x1: 0, x2: 0, y1: -21, y2: 0 }),
    createSvg('g', { transform: 'translate(0 -34)' }, [plate, text]),
  ]);
  const write = (content) => {
    const width = content.length * 8.6 + 26;
    plate.setAttribute('x', -width / 2);
    plate.setAttribute('width', width);
    setText(text, content);
  };
  write(part.name);
  return { element, write };
}

/**
 * Draws the chip. `signs` are the parts that get a name, `onSelect` receives
 * the id of a part after a click. Returns { element, light(id, share, text) },
 * where a share goes from 0 to 1, and the text replaces the name on the sign.
 */
export function createChip({ signs = PARTS.map(({ id }) => id), signScale = 1, onSelect = null } = {}) {
  const contacts = [];
  for (let i = 0; i < 17; i++) contacts.push(box(-6.75 + i * 0.81, 5, 0.05, 0.4, 0.22, 0.16, 'bright'));
  for (let i = 0; i < 12; i++) contacts.push(box(7, -4.7 + i * 0.81, 0.05, 0.22, 0.4, 0.16, 'bright'));

  const drawings = new Map(
    PARTS.map((part) => {
      const group = createSvg('g', { class: 'part' }, part.boxes());
      const sign = signs.includes(part.id) ? createSign(part, signScale) : null;
      if (onSelect) {
        for (const each of [group, sign?.element]) each?.addEventListener('click', () => onSelect(part.id));
      }
      return [part.id, { group, sign, share: 0 }];
    }),
  );
  const [first, ...others] = [...drawings.values()].map(({ group }) => group);
  const element = createSvg('svg', { class: `chip${onSelect ? ' clickable' : ''}`, viewBox: '-292 -190 584 372', 'aria-hidden': 'true' }, [
    box(-7, -5, 0, 14, 10, 0.35, 'plate'),
    ...contacts,
    first,
    box(-3.1, -4.45, 0.35, 9.6, 9.1, 0.3, 'die'),
    ...others,
    ...[...drawings.values()].flatMap(({ sign }) => (sign ? [sign.element] : [])),
  ]);
  return {
    element,
    light(id, share, text) {
      const drawing = drawings.get(id);
      if (text !== undefined) drawing.sign?.write(text);
      if (drawing.share === share) return;
      drawing.share = share;
      drawing.sign?.element.classList.toggle('on', share > 0);
      if (id === 'memory') return drawing.group.replaceChildren(...memory(share));
      const all = [...drawing.group.children];
      const lit = litCores(share, all.length);
      all.forEach((core, i) => core.classList.toggle('on', i < lit));
    },
  };
}
