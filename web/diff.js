const CONTEXT_LINES = 3;
const MAX_COMPARED = 1_000_000; // pairs of lines; more would freeze the page

/**
 * Compares two texts line by line. Returns { type, text } objects, where type is
 * "same", "removed", "added" or "skipped" (for a long unchanged part).
 */
export function diffLines(before, after) {
  const a = toLines(before);
  const b = toLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;

  const same = (lines) => lines.map((text) => ({ type: 'same', text }));
  return shorten([
    ...same(a.slice(0, start)),
    ...compare(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...same(a.slice(a.length - end)),
  ]);
}

function toLines(text) {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  else lines.push('(no line break at the end)');
  return lines;
}

function compare(a, b) {
  const removed = (text) => ({ type: 'removed', text });
  const added = (text) => ({ type: 'added', text });
  if (a.length * b.length > MAX_COMPARED) return [...a.map(removed), ...b.map(added)];

  // common[i][j]: how many lines a from i and b from j have in common.
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] =
        a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const result = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      result.push({ type: 'same', text: a[i++] });
      j++;
    } else if (j === b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) {
      result.push(removed(a[i++]));
    } else {
      result.push(added(b[j++]));
    }
  }
  return result;
}

/** Leaves out unchanged lines that are far away from any change. */
function shorten(lines) {
  const near = new Set();
  lines.forEach(({ type }, index) => {
    if (type === 'same') return;
    for (let i = index - CONTEXT_LINES; i <= index + CONTEXT_LINES; i++) near.add(i);
  });
  const result = [];
  let skipped = 0;
  const flush = () => {
    if (skipped > 0) result.push({ type: 'skipped', text: `${skipped} unchanged lines` });
    skipped = 0;
  };
  lines.forEach((line, index) => {
    if (!near.has(index)) return void skipped++;
    flush();
    result.push(line);
  });
  flush();
  return result;
}

/**
 * Makes invisible characters visible. Some can reverse the direction of text,
 * so that a person sees something else than what is there.
 */
export function revealHidden(text) {
  return text.replace(
    // \p{Cf} and \p{DI} are characters without a shape of their own. Three of
    // them are allowed, because emoji and some languages need them.
    /(?![\u200c\u200d\ufe0f])[\0-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\p{Cf}\p{DI}]/gu,
    (character) => `<U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`,
  );
}
