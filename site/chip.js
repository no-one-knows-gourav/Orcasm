// The chip on the home page, drawn like the things in the visualiser. A click on
// one of its parts shows what Orcasm does with it. The buttons do the same, also
// for people who use a keyboard or a screen reader.
import { createSvg } from './ui/dom.js';
import { box, project } from './ui/iso.js';

/** Boxes in rows, from the back to the front: size, gap, and a height for each. */
function cores([x, y], columns, rows, [width, depth], heightOf) {
  return Array.from({ length: columns * rows }, (_, i) => {
    const [column, row] = [i % columns, Math.floor(i / columns)];
    const core = box(x + column * (width + 0.14), y + row * (depth + 0.14), 0.65, width, depth, heightOf(column, row));
    core.style.setProperty('--order', column + row);
    return core;
  });
}

// `label` is the place on the floor above which the name floats.
const PARTS = [
  {
    id: 'memory',
    name: 'Unified memory',
    label: [-5, 0],
    boxes: () => [-4.3, 0.2].flatMap((y) => [box(-6.4, y, 0.35, 2.7, 4.1, 0.75), box(-6, y + 0.4, 1.1, 1.9, 3.3, 0.12)]),
  },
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

const place = document.getElementById('chip');
const buttons = [...document.querySelectorAll('#chip-parts button')];
const drawings = new Map();

function select(id, { focus = false } = {}) {
  for (const button of buttons) {
    const isSelected = button.dataset.part === id;
    button.setAttribute('aria-selected', isSelected);
    button.tabIndex = isSelected ? 0 : -1;
    if (isSelected && focus) button.focus();
    document.getElementById(`part-${button.dataset.part}`).hidden = !isSelected;
  }
  for (const [name, groups] of drawings) for (const group of groups) group.classList.toggle('on', name === id);
}

const contacts = [];
for (let i = 0; i < 17; i++) contacts.push(box(-6.75 + i * 0.81, 5, 0.05, 0.4, 0.22, 0.16, 'bright'));
for (let i = 0; i < 12; i++) contacts.push(box(7, -4.7 + i * 0.81, 0.05, 0.22, 0.4, 0.16, 'bright'));

const labels = [];
const models = PARTS.map(({ id, name, label, boxes }) => {
  const group = createSvg('g', { class: 'part' }, boxes());
  const [x, y] = project(...label, 1.3);
  const width = name.length * 8.6 + 26;
  const sign = createSvg('g', { class: 'part sign', transform: `translate(${x} ${y - 34})` }, [
    createSvg('line', { x1: 0, x2: 0, y1: 13, y2: 34 }),
    createSvg('rect', { x: -width / 2, y: -14, width, height: 28, rx: 8 }),
    createSvg('text', { y: 5.5, 'text-anchor': 'middle' }, name),
  ]);
  for (const each of [group, sign]) each.addEventListener('click', () => select(id));
  labels.push(sign);
  drawings.set(id, [group, sign]);
  return group;
});

place.append(
  createSvg('svg', { viewBox: '-292 -190 584 372', 'aria-hidden': 'true' }, [
    box(-7, -5, 0, 14, 10, 0.35, 'plate'),
    ...contacts,
    models[0],
    box(-3.1, -4.45, 0.35, 9.6, 9.1, 0.3, 'die'),
    ...models.slice(1),
    ...labels,
  ]),
);

for (const [i, button] of buttons.entries()) {
  button.addEventListener('click', () => select(button.dataset.part));
  button.addEventListener('keydown', ({ key }) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[key];
    if (step) select(buttons.at((i + step) % buttons.length).dataset.part, { focus: true });
  });
}
select('gpu');
