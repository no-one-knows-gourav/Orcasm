import { TAGS } from '../tools/actions.js';

const NAMES = ['list', 'read', 'open', 'write', 'edit', 'run', 'tool', 'tool_call', 'tool_name'];
const START = new RegExp(`^<(?:${NAMES.join('|')})[\\s>=]`);

/** Could this become the start of a tag, once there is more text? */
const mayBecomeTag = (text: string) =>
  START.test(text) || NAMES.some((name) => `<${name}`.startsWith(text));

/**
 * Leaves out what an agent writes to use files and tools. A person who chats
 * with it wants to read only the rest. Give it the text piece by piece.
 */
export class TagFilter {
  #waiting = '';

  /** Returns what can be shown already. */
  push(text: string): string {
    this.#waiting += text;
    let shown = '';
    while (true) {
      const start = this.#waiting.indexOf('<');
      if (start === -1) break;
      shown += this.#waiting.slice(0, start);
      this.#waiting = this.#waiting.slice(start);
      if (START.test(this.#waiting)) {
        const tag = this.#firstTag();
        if (!tag) return shown; // the rest of it is still to come
        this.#waiting = this.#waiting.slice(tag.length);
      } else if (mayBecomeTag(this.#waiting)) {
        return shown;
      } else {
        shown += '<'; // something else, such as "a < b"
        this.#waiting = this.#waiting.slice(1);
      }
    }
    shown += this.#waiting;
    this.#waiting = '';
    return shown;
  }

  /** Call this at the end of an answer. */
  finish(): string {
    const rest = START.test(this.#waiting) ? '' : this.#waiting;
    this.#waiting = '';
    return rest;
  }

  #firstTag(): string | null {
    for (const match of this.#waiting.matchAll(TAGS)) {
      if (match.index > 0) return null;
      // The start of some tags also counts, as an unfinished action.
      const { unfinishedPath, unfinishedTool } = match.groups!;
      if (unfinishedPath === undefined && unfinishedTool === undefined) return match[0];
    }
    return null;
  }
}

export function hideTags(text: string): string {
  const filter = new TagFilter();
  return (filter.push(text) + filter.finish()).trim();
}
