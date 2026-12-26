// The small part of Markdown that models use most. Links stay plain text: what
// a model wrote should not lead anywhere with one click.

/**
 * Returns { type, ... } blocks: "code" with text, "heading" and "paragraph"
 * with text, "list" with items and ordered. Works on unfinished text too.
 */
export function parseMarkdown(text) {
  const blocks = [];
  let code = null;
  const last = (type) => (blocks.at(-1)?.type === type ? blocks.at(-1) : null);
  for (const line of text.split('\n')) {
    if (code) {
      if (line.trim() === code.fence) code = null;
      else code.lines.push(line);
      continue;
    }
    const fence = line.match(/^\s*(```+|~~~+)/);
    const item = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/);
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (fence) {
      code = { type: 'code', fence: fence[1], lines: [] };
      blocks.push(code);
    } else if (heading) {
      blocks.push({ type: 'heading', text: heading[1] });
    } else if (item) {
      const ordered = item[1] !== undefined;
      const list = last('list');
      if (list?.ordered === ordered) list.items.push(item[2]);
      else blocks.push({ type: 'list', ordered, start: Number(item[1] ?? 1), items: [item[2]] });
    } else if (line.trim() === '') {
      blocks.push({ type: 'gap' });
    } else {
      const paragraph = last('paragraph');
      if (paragraph) paragraph.text += `\n${line}`;
      else blocks.push({ type: 'paragraph', text: line });
    }
  }
  return joinLists(blocks).map(({ type, lines, fence: _, ...rest }) =>
    type === 'code' ? { type, text: lines.join('\n') } : { type, ...rest },
  );
}

/** Removes the gaps. Items with empty lines between them are one list. */
function joinLists(blocks) {
  const result = [];
  let gap = false;
  for (const block of blocks) {
    const before = result.at(-1);
    if (block.type === 'gap') gap = true;
    else if (gap && block.type === 'list' && before?.type === 'list' && before.ordered === block.ordered) {
      before.items.push(...block.items);
    } else {
      result.push(block);
      gap = false;
    }
  }
  return result;
}

/** Splits a line into { type, text } parts: "text", "code" or "bold". */
export function parseInline(text) {
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*/g)) {
    if (match.index > end) parts.push({ type: 'text', text: text.slice(end, match.index) });
    parts.push(match[1] === undefined ? { type: 'bold', text: match[2] } : { type: 'code', text: match[1] });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ type: 'text', text: text.slice(end) });
  return parts;
}
