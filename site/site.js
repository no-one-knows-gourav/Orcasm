// Copy buttons, the menu on small screens, and the search.
for (const button of document.querySelectorAll('.copy')) {
  button.addEventListener('click', async () => {
    const code = button.parentElement.querySelector('code').textContent;
    await navigator.clipboard.writeText(code);
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy'), 1500);
  });
}

const menu = document.getElementById('menu');
menu.addEventListener('click', () => {
  const open = document.body.classList.toggle('menu-open');
  menu.setAttribute('aria-expanded', open);
});

const input = document.getElementById('search');
const results = document.getElementById('results');
let index = null;

function find(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return index
    .map((entry) => {
      const [title, text] = [entry.title.toLowerCase(), entry.text.toLowerCase()];
      if (!words.every((word) => title.includes(word) || text.includes(word))) return null;
      const score = words.reduce((sum, word) => sum + (title.startsWith(word) ? 6 : title.includes(word) ? 4 : 0) + Math.min(3, text.split(word).length - 1), 0);
      return { ...entry, score, at: text.indexOf(words.find((word) => text.includes(word)) ?? '') };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
}

async function show() {
  const query = input.value.trim();
  results.hidden = query === '';
  if (query === '') return;
  index ??= await (await fetch('search.json')).json();
  if (query !== input.value.trim()) return; // typed on in the meantime
  const found = find(query).map(({ url, page, title, text, at }) => {
    const link = document.createElement('a');
    link.href = url;
    const name = document.createElement('strong');
    name.textContent = title === page ? title : `${page} › ${title}`;
    const part = document.createElement('span');
    const from = Math.max(0, at - 30);
    part.textContent = (from ? '… ' : '') + text.slice(from, from + 110);
    link.append(name, part);
    const item = document.createElement('li');
    item.append(link);
    return item;
  });
  if (found.length === 0) {
    const item = document.createElement('li');
    item.textContent = 'Nothing found. Try another word.';
    found.push(item);
  }
  results.replaceChildren(...found);
}
input.addEventListener('input', show);
input.addEventListener('focus', show);

document.addEventListener('keydown', (event) => {
  const links = [...results.querySelectorAll('a')];
  const current = links.indexOf(document.activeElement);
  if (event.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
    event.preventDefault();
    input.focus();
  } else if (event.key === 'Escape') {
    results.hidden = true;
  } else if (!results.hidden && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    const next = current + (event.key === 'ArrowDown' ? 1 : -1);
    (links[next] ?? input).focus();
  } else if (event.key === 'Enter' && document.activeElement === input) {
    links[0]?.click();
  }
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.search')) results.hidden = true;
});
