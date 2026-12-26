import type { GraphDescription, TimedEvent } from '../dist/index.js';

/**
 * Remembers what happened in a run, for any number of components. Give it the
 * result of `describeGraph`, and then every event from `onEvent`.
 */
export declare class TeamStore {
  constructor(graph: GraphDescription);
  readonly graph: GraphDescription;
  /** The first event of a run, "start", also clears the last run. */
  add(event: TimedEvent): void;
  /** Calls `listener` soon after every change. Returns a function to stop it. */
  subscribe(listener: () => void): () => void;
}

declare class TeamElement extends HTMLElement {
  /** What to show. The element is empty until this is set. */
  store: TeamStore | null;
}

/** `<orcasm-topology-canvas>`: the isometric scene. Sends "orcasm-select". */
export declare class TopologyCanvas extends TeamElement {
  /** The name of a node, the id of a tool such as "writer/files", or null. */
  selected: string | null;
}
/** `<orcasm-human-gate-card>`: what waits for a person. Sends "orcasm-decide". */
export declare class HumanGateCard extends TeamElement {}
/** `<orcasm-stream-thread node="writer">`: what agents receive and write. */
export declare class StreamThread extends TeamElement {}
/** `<orcasm-hardware-hud>`: what the GPU and the Neural Engine do. */
export declare class HardwareHud extends TeamElement {}
/** `<orcasm-permission-matrix>`: who may do what. */
export declare class PermissionMatrix extends TeamElement {}

declare global {
  interface HTMLElementTagNameMap {
    'orcasm-topology-canvas': TopologyCanvas;
    'orcasm-human-gate-card': HumanGateCard;
    'orcasm-stream-thread': StreamThread;
    'orcasm-hardware-hud': HardwareHud;
    'orcasm-permission-matrix': PermissionMatrix;
  }
  interface HTMLElementEventMap {
    'orcasm-select': CustomEvent<{ id: string | null }>;
    'orcasm-decide': CustomEvent<{ id: number; approved: boolean }>;
  }
}
