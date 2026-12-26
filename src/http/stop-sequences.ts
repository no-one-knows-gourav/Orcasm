import type { GenerationEvent } from '../engines/engine.js';

/**
 * Ends the text just before the first stop sequence.
 *
 * A stop sequence can be spread over several tokens. Text that might be the
 * beginning of one is held back until we know. After a match, `stopEngine` is
 * called and we wait for the "done" event, which has the token counts.
 */
export async function* applyStopSequences(
  events: AsyncIterable<GenerationEvent>,
  stops: string[],
  stopEngine: () => void,
): AsyncGenerator<GenerationEvent> {
  let held = '';
  let matched = false;

  for await (const event of events) {
    if (event.type === 'done') {
      if (held !== '') yield { type: 'token', text: held };
      yield matched ? { ...event, reason: 'stop' } : event;
      return;
    }
    if (matched) continue;

    held += event.text;
    const positions = stops.map((stop) => held.indexOf(stop)).filter((i) => i >= 0);
    matched = positions.length > 0;

    const sendable = matched
      ? Math.min(...positions)
      : held.length - possibleStopLength(held, stops);
    if (sendable > 0) yield { type: 'token', text: held.slice(0, sendable) };
    held = matched ? '' : held.slice(sendable);

    if (matched) stopEngine();
  }
}

/** How many characters at the end of `text` could begin a stop sequence. */
function possibleStopLength(text: string, stops: string[]): number {
  let longest = 0;
  for (const stop of stops) {
    for (let length = Math.min(stop.length - 1, text.length); length > longest; length--) {
      if (text.endsWith(stop.slice(0, length))) longest = length;
    }
  }
  return longest;
}
