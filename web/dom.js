// Model output must never be able to change the page, so all text is set
// through textContent, and never as HTML.

export const byId = (id) => document.getElementById(id);

/** create('p', 'note', 'text') or create('div', 'box', [child, child]) */
export function create(tag, className = '', content = '') {
  const element = document.createElement(tag);
  element.className = className;
  if (Array.isArray(content)) element.append(...content);
  else element.textContent = content;
  return element;
}

const folded = new Map(); // title -> whether it is open, for as long as the page is

/**
 * A section that opens and closes with a click on its title. Sections with the
 * same title stay the way you left them when something else is selected.
 */
export function createFold(title, content, { open = false, extra = [], remember = true } = {}) {
  const element = create('details', 'panel', [create('summary', '', [create('h3', '', title), ...extra]), ...content]);
  element.open = remember ? (folded.get(title) ?? open) : open;
  if (remember) element.addEventListener('toggle', () => folded.set(title, element.open));
  return element;
}

export function createSvg(tag, attributes = {}, content = []) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (Array.isArray(content)) element.append(...content);
  else element.textContent = content;
  return element;
}

/** Leaves the element alone if nothing changed, so that selected text stays selected. */
export function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

export function formatSeconds(ms) {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  return `${Math.floor(seconds / 60)} min ${Math.floor(seconds % 60)} s`;
}

export const formatNumber = (value) => Math.round(value).toLocaleString('en');
export const formatMB = (value) => `${value.toFixed(value < 10 ? 1 : 0)} MB`;
