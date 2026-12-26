import { applyEvent, createState, speedNow } from './state.js';

const REDRAW_MS = 80; // many events in a short time cost only one redraw
const CLOCK_MS = 250;

/**
 * Remembers what happened in a run, for any number of components. Give it the
 * description of a graph, and then every event of a SiliconRuntime.
 */
export class TeamStore {
  #listeners = new Set();
  #timer = null;
  #due = Infinity; // when the timer ends
  #startedAt = Infinity; // on the clock of this page

  constructor(graph) {
    this.graph = graph;
    this.state = createState(graph);
  }

  /** The first event of a run, "start", also clears the last run. */
  add(event) {
    if (event.type === 'start') {
      this.state = createState(this.graph);
      this.#startedAt = Infinity;
    }
    // Events arrive a little late, never early. So the earliest start that fits
    // is the best guess.
    this.#startedAt = Math.min(this.#startedAt, performance.now() - event.at);
    applyEvent(this.state, event);
    this.#notifySoon(REDRAW_MS);
  }

  /** Calls `listener` soon after every change. Returns a function to stop it. */
  subscribe(listener) {
    this.#listeners.add(listener);
    listener();
    this.#keepTime();
    return () => this.#listeners.delete(listener);
  }

  speeds() {
    const { nodes, now } = this.state;
    return new Map([...nodes].map(([name, node]) => [name, speedNow(node, now)]));
  }

  /** Something sooner replaces something later, such as the clock. */
  #notifySoon(delay) {
    const due = performance.now() + delay;
    if (this.#listeners.size === 0 || this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => this.#notify(), delay);
  }

  #notify() {
    this.#due = Infinity;
    const { state } = this;
    // Between events, time still goes on.
    if (state.status === 'running') state.now = Math.max(state.now, performance.now() - this.#startedAt);
    for (const listener of this.#listeners) listener();
    this.#keepTime();
  }

  #keepTime() {
    if (this.state.status === 'running') this.#notifySoon(CLOCK_MS);
  }
}
