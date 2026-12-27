// The components of orcasm/ui. They are Web Components: HTML elements that work
// in any page and with any framework.
//
//     import { TeamStore } from 'orcasm/ui';
//     const store = new TeamStore(graph);            // from describeGraph()
//     document.querySelector('orcasm-topology-canvas').store = store;
//     store.add(event);                              // from onEvent
import { updateApprovals } from './approval.js';
import { create } from './dom.js';
import { enableDragging, enableZooming } from './drag.js';
import { createHud } from './hud.js';
import { createPermissionMatrix } from './permissions.js';
import { createScene } from './scene.js';
import { TeamStore } from './store.js';
import { getStyles } from './styles.js';
import { createThread } from './thread.js';

export { TeamStore };

// Frameworks also run this on a server, where there are no elements.
const inBrowser = typeof HTMLElement !== 'undefined';
const Base = inBrowser ? HTMLElement : class {};

/** Shows a TeamStore. Subclasses fill the element with build(). */
class TeamElement extends Base {
  #store = null;
  #unsubscribe = null;

  constructor() {
    super();
    if (!inBrowser) return;
    this.attachShadow({ mode: 'open' }).adoptedStyleSheets = [getStyles(), getHostStyles()];
  }

  get store() {
    return this.#store;
  }

  set store(store) {
    if (store === this.#store) return;
    this.#store = store ?? null;
    this.rebuild();
  }

  connectedCallback() {
    loadFont();
    // It may have been set before the browser knew this element.
    if (Object.hasOwn(this, 'store')) {
      const { store } = this;
      delete this.store;
      this.store = store;
    }
    this.rebuild();
  }

  disconnectedCallback() {
    this.#clear();
  }

  rebuild() {
    this.#clear();
    if (!this.#store || !this.isConnected) return;
    const update = this.build(this.shadowRoot, this.#store);
    if (update) this.#unsubscribe = this.#store.subscribe(update);
  }

  #clear() {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.shadowRoot.replaceChildren();
  }

  send(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }
}

/**
 * The isometric scene. Sends "orcasm-select" with { id }: the name of a node,
 * the id of a tool such as "writer/files", or null.
 */
export class TopologyCanvas extends TeamElement {
  #selected = null;
  #observer = null;

  get selected() {
    return this.#selected;
  }

  set selected(id) {
    this.#selected = id ?? null;
    this.redraw?.();
  }

  build(root, store) {
    const viewport = create('div', 'viewport');
    const select = (id) => {
      this.selected = id;
      this.send('orcasm-select', { id });
    };
    const setZoom = (factor, point) => {
      const isZoomed = scene.setZoom(factor, point);
      buttons.at(-1).classList.toggle('primary', isZoomed); // the way back
    };
    const zoom = (label, text, factor) => {
      const button = create('button', '', text);
      button.type = 'button';
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => setZoom(factor));
      return button;
    };
    const buttons = [zoom('Larger', '+', 1.25), zoom('Smaller', '−', 0.8), zoom('Show everything', 'Fit', null)];
    root.replaceChildren(viewport, create('div', 'zoom', buttons));
    const scene = createScene({
      graph: store.graph,
      viewport,
      onSelect: (id) => select(id === this.#selected ? null : id),
      onTask: () => select(null),
    });
    enableDragging(viewport, () => this.#selected !== null && select(null));
    enableZooming(viewport, setZoom);
    this.#observer?.disconnect();
    this.#observer = new ResizeObserver(() => scene.resize());
    this.#observer.observe(viewport);
    this.redraw = () => scene.update(store.state, store.speeds(), this.#selected);
    return this.redraw;
  }

  disconnectedCallback() {
    this.#observer?.disconnect();
    super.disconnectedCallback();
  }
}

/**
 * A card for everything that waits for a person. Sends "orcasm-decide" with
 * { id, approved }. Your app has to pass that on to `onApproval`.
 */
export class HumanGateCard extends TeamElement {
  build(root, store) {
    return () =>
      updateApprovals(root, {
        state: store.state,
        graph: store.graph,
        canDecide: true,
        decide: (id, approved) => this.send('orcasm-decide', { id, approved }),
      });
  }
}

/** What agents receive and write. The attribute "node" limits it to one. */
export class StreamThread extends TeamElement {
  static observedAttributes = ['node'];

  attributeChangedCallback() {
    this.rebuild();
  }

  build(root, store) {
    const thread = createThread(this.getAttribute('node'));
    root.replaceChildren(thread.element);
    return () => {
      // Follow the text, unless the reader has scrolled up.
      const atEnd = this.scrollHeight - this.scrollTop - this.clientHeight < 40;
      thread.update(store.state);
      if (atEnd) this.scrollTop = this.scrollHeight;
    };
  }
}

/** What the GPU and the Neural Engine do for the team. */
export class HardwareHud extends TeamElement {
  build(root, store) {
    const hud = createHud(store.graph);
    root.replaceChildren(hud.element);
    return () => hud.update(store.state);
  }
}

/** Who may do what. */
export class PermissionMatrix extends TeamElement {
  build(root, store) {
    root.replaceChildren(createPermissionMatrix(store.graph));
    return null; // permissions never change during a run
  }
}

let hostStyles = null;
function getHostStyles() {
  if (!hostStyles) {
    hostStyles = new CSSStyleSheet();
    hostStyles.replaceSync(`
      :host { display: block; box-sizing: border-box; color: var(--ink); }
      :host([hidden]) { display: none; }
      :host(orcasm-topology-canvas) { position: relative; height: 420px; background: var(--back); }
      :host(orcasm-stream-thread) { overflow-y: auto; }
      .viewport { height: 100%; overflow: auto; display: flex; cursor: grab; scrollbar-color: var(--line) #0000; }
      .viewport:active { cursor: grabbing; }
      .zoom { position: absolute; right: .8rem; top: .8rem; display: flex; gap: .3rem; }
      .gate { background: var(--surface); border-radius: 0 10px 10px 0; }
    `);
  }
  return hostStyles;
}

let fontRequested = false;
/** Fonts belong to the whole page. Without it, a system font is used. */
function loadFont() {
  if (fontRequested) return;
  fontRequested = true;
  const url = new URL('./nunito.woff2', import.meta.url).href;
  const font = new FontFace('Nunito', `url(${JSON.stringify(url)})`, { weight: '200 1000', display: 'swap' });
  document.fonts.add(font);
  font.load().catch(() => {});
}

if (inBrowser) {
  const elements = {
    'orcasm-topology-canvas': TopologyCanvas,
    'orcasm-human-gate-card': HumanGateCard,
    'orcasm-stream-thread': StreamThread,
    'orcasm-hardware-hud': HardwareHud,
    'orcasm-permission-matrix': PermissionMatrix,
  };
  for (const [name, type] of Object.entries(elements)) {
    if (!customElements.get(name)) customElements.define(name, type);
  }
}
