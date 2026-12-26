// Small charts, drawn with SVG. Each has a tooltip, and can be shown as a
// table for everyone who cannot use the picture.
import { byId, create, createFold, createSvg, formatSeconds } from './dom.js';

const MARGIN = { left: 48, right: 16, top: 10, bottom: 25 };

/**
 * The frame of a chart. `draw` returns the picture, and `table` its rows. With
 * `fold`, the chart opens and closes like the other sections on the right.
 */
function createChart({ title, note = '', legend = [], draw, table, fold = false }) {
  const plot = create('div', 'plot');
  const switcher = create('button', 'switch', '☰');
  switcher.type = 'button';
  switcher.title = 'Show as a table';
  switcher.setAttribute('aria-label', `${title}: show as a table`);
  switcher.setAttribute('aria-pressed', 'false');
  const keys = create('ul', 'legend', legend.map(({ label, className }) => {
    const item = create('li', '', label);
    item.dataset.series = className;
    item.prepend(create('i', className));
    return item;
  }));
  const content = [...(legend.length > 1 ? [keys] : []), plot];
  const extra = [create('span', 'note', note), switcher];
  const element = fold
    ? createFold(title, content, { open: true, extra })
    : create('section', 'panel', [create('header', '', [create('h3', '', title), ...extra]), ...content]);
  element.classList.add('chart');
  let asTable = false;
  let data = null;
  let pointer = null; // where the mouse is, so that a redraw keeps the tooltip

  const render = () => {
    if (!data) return;
    if (asTable) return void plot.replaceChildren(createTable(table(data)));
    const width = plot.clientWidth;
    const height = plot.clientHeight;
    if (width < 50 || height < 30) return;
    const picture = draw(data, width, height, pointer);
    // Explain only the colours that can be seen.
    for (const item of keys.children) item.hidden = !picture?.element.querySelector(`.bar.${item.dataset.series}`);
    if (picture) plot.replaceChildren(picture.element);
    else plot.replaceChildren(create('p', 'empty', 'Nothing to show yet'));
    if (pointer) showTooltip(picture?.tooltip, pointer);
  };
  switcher.addEventListener('click', () => {
    asTable = !asTable;
    switcher.setAttribute('aria-pressed', String(asTable));
    pointer = null;
    render();
  });
  element.addEventListener('toggle', () => render()); // a closed chart has no size
  plot.addEventListener('pointermove', (event) => {
    if (asTable) return;
    const { left, top } = plot.getBoundingClientRect();
    pointer = { x: event.clientX - left, y: event.clientY - top + plot.scrollTop, pageX: event.clientX, pageY: event.clientY };
    render();
  });
  plot.addEventListener('pointerleave', () => {
    pointer = null;
    showTooltip(null);
    render();
  });
  return {
    element,
    update(newData) {
      data = newData;
      render();
    },
  };
}

/** `lines` are pairs of a value and what it means. */
function showTooltip(lines, pointer) {
  const tooltip = byId('tooltip');
  tooltip.hidden = !lines;
  if (!lines) return;
  tooltip.replaceChildren(
    ...lines.map(([value, label]) => create('p', '', [create('strong', '', value), create('span', '', label)])),
  );
  const { offsetWidth, offsetHeight } = tooltip;
  tooltip.style.left = `${Math.max(4, Math.min(pointer.pageX + 14, innerWidth - offsetWidth - 8))}px`;
  tooltip.style.top = `${Math.max(4, pointer.pageY - offsetHeight - 12)}px`;
}

function createTable([head, ...rows]) {
  const row = (cells, tag) => create('tr', '', cells.map((cell) => create(tag, '', cell)));
  return create('div', 'table', [
    create('table', '', [create('thead', '', [row(head, 'th')]), create('tbody', '', rows.map((cells) => row(cells, 'td')))]),
  ]);
}

/** A round number that is at least `value`. */
export function niceMaximum(value) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 10].map((step) => step * power).find((step) => step >= value * 0.999);
}

function timeLabels(svg, width, height, duration, left = MARGIN.left) {
  const x = (at) => left + (at / duration) * (width - left - MARGIN.right);
  for (const share of [0, 0.5, 1]) {
    const anchor = share === 0 ? 'start' : share === 1 ? 'end' : 'middle';
    svg.append(
      createSvg('text', { class: 'tick', x: x(duration * share), y: height - 6, 'text-anchor': anchor }, formatSeconds(duration * share)),
    );
  }
  return x;
}

/**
 * One value over time. Data: { points: [{ at, value }], duration }. With
 * `steps`, a value holds until the next one.
 */
export function timeChart({ title, note, format, steps = false }) {
  const draw = ({ points, duration }, width, height, pointer) => {
    if (points.length === 0) return null;
    const svg = createSvg('svg', { width, height, role: 'img', 'aria-label': title });
    const x = timeLabels(svg, width, height, duration);
    const maximum = niceMaximum(Math.max(...points.map(({ value }) => value)));
    const bottom = height - MARGIN.bottom;
    const y = (value) => bottom - (value / maximum) * (bottom - MARGIN.top);
    for (const share of [0, 0.5, 1]) {
      const at = y(maximum * share);
      svg.append(
        createSvg('line', { class: 'grid', x1: MARGIN.left, x2: width - MARGIN.right, y1: at, y2: at }),
        createSvg('text', { class: 'tick', x: MARGIN.left - 7, y: at + 4.5, 'text-anchor': 'end' }, `${+(maximum * share).toPrecision(3)}`),
      );
    }
    let path = `M${x(points[0].at)},${y(points[0].value)}`;
    points.slice(1).forEach(({ at, value }) => {
      path += steps ? ` H${x(at)} V${y(value)}` : ` L${x(at)},${y(value)}`;
    });
    if (steps) path += ` H${x(duration)}`;
    const end = steps ? x(duration) : x(points.at(-1).at);
    svg.append(
      createSvg('path', { class: 'area', d: `${path} L${end},${bottom} L${x(points[0].at)},${bottom} Z` }),
      createSvg('path', { class: 'line', d: path }),
    );

    let tooltip = null;
    if (pointer) {
      const time = ((pointer.x - MARGIN.left) / (width - MARGIN.left - MARGIN.right)) * duration;
      const nearest = steps
        ? (points.findLast(({ at }) => at <= time) ?? points[0])
        : points.reduce((a, b) => (Math.abs(b.at - time) < Math.abs(a.at - time) ? b : a));
      const at = steps ? Math.min(duration, Math.max(nearest.at, time)) : nearest.at;
      svg.append(
        createSvg('line', { class: 'crosshair', x1: x(at), x2: x(at), y1: MARGIN.top, y2: bottom }),
        createSvg('circle', { class: 'marker', cx: x(at), cy: y(nearest.value), r: 4 }),
      );
      tooltip = [[format(nearest.value), `at ${formatSeconds(at)}`]];
    }
    return { element: svg, tooltip };
  };
  const table = ({ points }) => [
    ['Time', title],
    ...points.map(({ at, value }) => [formatSeconds(at), format(value)]),
  ];
  return createChart({ title, note, draw, table });
}

/**
 * One bar per row, made of parts. Data: [{ label, values: [number] }], with one
 * value for each of the `parts` ({ label, className }).
 */
export function barChart({ title, note, parts, format, fold }) {
  const rowHeight = 28;
  const valueWidth = 76;
  const total = ({ values }) => values.reduce((sum, value) => sum + value, 0);
  const draw = (rows, width, plotHeight, pointer) => {
    if (rows.length === 0) return null;
    const height = Math.max(plotHeight - 2, rows.length * rowHeight + 4);
    const svg = createSvg('svg', { width, height, role: 'img', 'aria-label': title });
    const labelWidth = Math.min(112, 18 + 7.5 * Math.max(...rows.map(({ label }) => label.length)));
    const maximum = Math.max(...rows.map(total)) || 1;
    const scale = (width - labelWidth - valueWidth) / maximum;
    let tooltip = null;
    rows.forEach((row, index) => {
      const y = index * rowHeight + 4;
      const label = row.label.length > 13 ? `${row.label.slice(0, 12)}…` : row.label;
      svg.append(createSvg('text', { class: 'tick', x: 4, y: y + 14 }, label));
      let x = labelWidth;
      row.values.forEach((value, part) => {
        const size = value * scale;
        if (size > 0) {
          const bar = { class: `bar ${parts[part].className}`, x, y: y + 3, width: Math.max(1, size - 2), height: 13, rx: 4 };
          svg.append(createSvg('rect', bar));
        }
        x += size;
      });
      svg.append(createSvg('text', { class: 'value', x: x + 6, y: y + 14 }, format(total(row))));
      if (pointer && pointer.y >= y - 2 && pointer.y < y + rowHeight - 2) {
        svg.prepend(createSvg('rect', { class: 'hover', x: 0, y: y - 3, width, height: rowHeight - 2, rx: 6 }));
        tooltip = [
          [row.label, ''],
          ...parts.map((part, i) => [format(row.values[i]), part.label]),
        ];
      }
    });
    return { element: svg, tooltip };
  };
  const table = (rows) => [
    ['', ...parts.map(({ label }) => label)],
    ...rows.map(({ label, values }) => [label, ...values.map(format)]),
  ];
  return createChart({ title, note, legend: parts, draw, table, fold });
}

const LANE_STATES = [
  { state: 'QUEUED', label: 'Queued', className: 'state-queued' },
  { state: 'RUNNING', label: 'Running', className: 'state-running' },
  { state: 'SUSPENDED', label: 'Paused', className: 'state-paused' },
  { state: 'EVICTED', label: 'On disk', className: 'state-disk' },
  { state: 'WAITING', label: 'Needs you', className: 'state-waiting' },
];

/** What every node did when. Data: { rows: [{ label, spans }], duration }. */
export function laneChart({ title, note }) {
  const left = 112;
  const draw = ({ rows, duration }, width, plotHeight, pointer) => {
    if (rows.every(({ spans }) => spans.length === 0)) return null;
    const rowHeight = Math.max(21, Math.min(30, (plotHeight - MARGIN.bottom) / rows.length));
    const height = Math.max(plotHeight - 2, rows.length * rowHeight + MARGIN.bottom);
    const svg = createSvg('svg', { width, height, role: 'img', 'aria-label': title });
    const x = timeLabels(svg, width, height, duration, left);
    let tooltip = null;
    rows.forEach(({ label, spans }, index) => {
      const y = index * rowHeight;
      const shortLabel = label.length > 13 ? `${label.slice(0, 12)}…` : label;
      svg.append(
        createSvg('text', { class: 'tick', x: 0, y: y + rowHeight / 2 + 5 }, shortLabel),
        createSvg('line', { class: 'grid', x1: left, x2: width - MARGIN.right, y1: y + rowHeight / 2, y2: y + rowHeight / 2 }),
      );
      for (const { state, from, to } of spans) {
        const kind = LANE_STATES.find((each) => each.state === state);
        const end = to ?? duration;
        // Waiting is drawn thinner, so that it differs in more than its colour.
        const thickness = state === 'QUEUED' ? 5 : 13;
        const bar = { class: `bar ${kind.className}`, x: x(from), y: y + (rowHeight - thickness) / 2, width: Math.max(2, x(end) - x(from) - 1), height: thickness, rx: Math.min(4, thickness / 2) };
        svg.append(createSvg('rect', bar));
        const isHere = pointer && pointer.y >= y && pointer.y < y + rowHeight;
        if (isHere && pointer.x >= x(from) - 1 && pointer.x <= Math.max(x(end), x(from) + 3)) {
          tooltip = [[kind.label, label], [formatSeconds(end - from), `from ${formatSeconds(from)}`]];
        }
      }
    });
    return { element: svg, tooltip };
  };
  const table = ({ rows, duration }) => [
    ['Node', 'State', 'From', 'Duration'],
    ...rows.flatMap(({ label, spans }) =>
      spans.map(({ state, from, to }) => [
        label,
        LANE_STATES.find((each) => each.state === state).label,
        formatSeconds(from),
        formatSeconds((to ?? duration) - from),
      ]),
    ),
  ];
  return createChart({ title, note, legend: LANE_STATES, draw, table });
}
