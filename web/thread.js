import { create, formatSeconds, setText } from './dom.js';
import { parseInline, parseMarkdown } from './markdown.js';
import { speedOfAnswer, TASK_TITLE } from './state.js';

/** Everything that was said and done, in order. `node` limits it to one node. */
export function createThread(node = null) {
  const element = create('div', 'thread');
  const shown = []; // { entry, item, title, side, body, text } for each message
  return {
    element,
    update(state) {
      const entries = entriesFor(state, node);
      while (shown.length > entries.length) shown.pop().item.remove();
      entries.forEach((entry, index) => {
        if (shown[index]?.entry !== entry) {
          const created = createMessage(entry);
          if (shown[index]) shown[index].item.replaceWith(created.item);
          else element.append(created.item);
          shown[index] = created;
        }
        updateMessage(shown[index], entry, state);
      });
    },
  };
}

/** For the whole team, a text is shown where it was written, not where it arrives. */
export function entriesFor(state, node) {
  if (node !== null) return state.nodes.get(node)?.entries ?? [];
  return state.thread.filter(({ kind, title }) => kind !== 'received' || title === TASK_TITLE);
}

function createMessage(entry) {
  const [title, side, body] = [create('strong'), create('span'), create('div', 'text')];
  const item = create('article', `message ${entry.kind}`, [create('header', '', [title, side]), body]);
  return { entry, item, title, side, body, text: null };
}

function updateMessage(message, entry, state) {
  const { node, kind, title, text, tokens, waited } = entry;
  const isAnswer = kind === 'wrote';
  const name = isAnswer ? node : title === TASK_TITLE ? title : `${node}: ${title}`;
  setText(message.title, name);
  if (isAnswer) {
    const speed = speedOfAnswer(entry);
    const parts = [`first word after ${formatSeconds(waited)}`, speed === null ? '' : `${speed.toFixed(0)} tokens/s`];
    setText(message.side, parts.filter(Boolean).join(' · '));
  }
  message.item.classList.toggle('cursor', isAnswer && tokens > 0 && entry.endAt === undefined && state.status === 'running');
  if (message.text === text) return; // finished messages cost nothing
  message.text = text;
  if (isAnswer) message.body.replaceChildren(...parseMarkdown(text).map(renderBlock));
  else message.body.replaceChildren(...(text ? [create('pre', 'plain', text)] : []));
}

function renderBlock({ type, text, items, ordered, start }) {
  if (type === 'code') return create('pre', '', text);
  if (type === 'heading') return create('h3', '', renderInline(text));
  if (type === 'paragraph') return create('p', '', renderInline(text));
  const list = create(ordered ? 'ol' : 'ul', '', items.map((item) => create('li', '', renderInline(item))));
  if (ordered) list.start = start;
  return list;
}

const renderInline = (text) =>
  parseInline(text).map((part) => (part.type === 'text' ? part.text : create(part.type === 'code' ? 'code' : 'strong', '', part.text)));
