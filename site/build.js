// Builds the documentation website from README.md and docs/, into site/dist.
//   npm run site            build
//   npm run site -- serve   build, and show it on http://localhost:4000/Orcasm/
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(root + path, 'utf8');
const project = JSON.parse(read('package.json'));
const GITHUB = 'https://github.com/no-one-knows-gourav/Orcasm';
const SITE = 'https://no-one-knows-gourav.github.io/Orcasm/';

/**
 * Which headings of which file make up each page, with the smaller headings below
 * them that are not named here. The first one becomes its title.
 */
const GROUPS = {
  Start: [page('get-started', 'README.md', ['Get started', 'Watch a team at work'])],
  Guide: [
    page('basics', 'docs/guide.md', ['How a program is built']),
    page('chat', 'docs/guide.md', ['Chat with an agent']),
    page('media', 'docs/guide.md', ['Images, recordings and videos']),
    page('tools', 'docs/guide.md', ['Tools']),
    page('teams', 'docs/guide.md', ['Describe a team of agents', 'Run a team from your own code', 'Several agents at once']),
    page('browser', 'docs/guide.md', ['Watch and control a team in the browser']),
    page('permissions', 'docs/guide.md', ['What agents may do']),
    page('neural-engine', 'docs/guide.md', ['Use the Neural Engine', 'Several models in one team']),
    page('your-app', 'docs/guide.md', ['Show a team in your own app']),
    page('openai', 'docs/guide.md', ['Use it with OpenAI-compatible tools']),
  ],
  Reference: [
    page('commands', 'docs/reference.md', ['Commands']),
    page('api', 'docs/reference.md', ['API']),
    page('troubleshooting', 'docs/reference.md', ['Troubleshooting']),
  ],
};
function page(id, file, headings) {
  return { id, file, headings };
}
const pages = Object.values(GROUPS).flat();

// --- Taking the files apart
const slug = (text) => text.toLowerCase().replace(/[`*]/g, '').replace(/[^\w\- ]/g, '').trim().replaceAll(' ', '-');
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** Every heading with the text below it. "#" inside of code is not a heading. */
function sectionsOf(file) {
  const sections = [];
  let inCode = false;
  for (const line of read(file).split('\n')) {
    if (line.startsWith('```')) inCode = !inCode;
    const match = inCode ? null : line.match(/^(#+) (.+)$/);
    if (match) sections.push({ level: match[1].length, title: match[2], lines: [] });
    else sections.at(-1)?.lines.push(line);
  }
  return sections;
}

const files = new Map([...new Set(pages.map(({ file }) => file))].map((file) => [file, sectionsOf(file)]));
const places = new Map(); // "docs/guide.md#tools" -> "tools.html"
const used = new Set();
const named = new Set(pages.flatMap(({ file, headings }) => headings.map((title) => `${file}#${title}`)));
for (const each of pages) {
  const all = files.get(each.file);
  const parts = each.headings.flatMap((title) => {
    const start = all.findIndex((section) => section.title === title);
    if (start < 0) throw new Error(`${each.file} has no heading "${title}"`);
    let end = start + 1;
    while (all[end]?.level > all[start].level && !named.has(`${each.file}#${all[end].title}`)) end++;
    return all.slice(start, end);
  });
  parts.forEach((part, i) => {
    if (places.has(`${each.file}#${slug(part.title)}`)) throw new Error(`${each.file} has two headings "${part.title}"`);
    used.add(part);
    places.set(`${each.file}#${slug(part.title)}`, `${each.id}.html${i ? `#${slug(part.title)}` : ''}`);
  });
  each.title = parts[0].title;
  each.parts = parts;
}
// Nothing in the guide or the reference may be forgotten here.
for (const file of ['docs/guide.md', 'docs/reference.md']) {
  const missing = files.get(file).find((section) => section.level > 1 && !used.has(section));
  if (missing) throw new Error(`"${missing.title}" of ${file} is on no page. Add it to site/build.js`);
}
places.set('docs/guide.md#', 'basics.html');
places.set('docs/reference.md#', 'commands.html');

function resolveLink(href, file) {
  if (/^https?:/.test(href)) return href;
  const [path, anchor = ''] = href.split('#');
  const target = path ? posix.normalize(posix.join(posix.dirname(file), path)) : file;
  const place = places.get(`${target}#${anchor}`);
  if (place) return place;
  if (files.has(target) && target !== 'README.md') throw new Error(`${file} links to ${href}, which does not exist`);
  readFileSync(root + target); // throws if there is no such file
  return `${GITHUB}/blob/main/${target}${anchor ? `#${anchor}` : ''}`;
}

// --- Markdown to HTML
const TOKENS = {
  js: /(?<c>\/\/.*)|(?<s>'[^'\n]*'|`[^`]*`)|(?<k>\b(?:import|from|export|const|let|new|await|async|for|of|try|finally|return|true|false|null)\b)|(?<t>\b[A-Z][A-Za-z]+\b|\b[a-z]\w*(?=\())|(?<n>\b\d+\b)/g,
  json: /(?<t>"[^"\n]*"(?=\s*:))|(?<s>"[^"\n]*")|(?<k>\b(?:true|false|null)\b)|(?<n>\b\d+\b)/g,
  python: /(?<c>#.*)|(?<s>"[^"\n]*")|(?<k>\b(?:from|import|for|in|or|True|False|None)\b)|(?<t>\b[A-Z]\w+\b|\b[a-z]\w*(?=\())|(?<n>\b[\d.]+\b)/g,
  html: /(?<k><\/?[\w-]+|>)|(?<s>"[^"\n]*")/g,
  css: /(?<t>--[\w-]+)|(?<k>^[\w-]+(?= \{))/gm,
  bash: /(?<c>(?<=^|\s)#.*)|(?<k>^(?:npm|npx|node|cd|rm|git|curl|mkdir|echo|xcode-select)\b)|(?<s>\s--?[a-z][\w-]*)/gm,
};
export function highlight(code, language) {
  const pattern = TOKENS[language];
  if (!pattern) return escape(code);
  let html = '';
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    const kind = Object.keys(match.groups).find((name) => match.groups[name] !== undefined);
    html += `${escape(code.slice(last, match.index))}<span class="${kind}">${escape(match[0])}</span>`;
    last = match.index + match[0].length;
  }
  return html + escape(code.slice(last));
}
/** "js hello.mjs" is a program with a file name, and "text Output" is what one prints. */
function codeBlock(code, info = '') {
  const [language, ...words] = info.split(' ');
  const title = words.join(' ');
  const isOutput = title === 'Output';
  const top = title ? `<div class="file">${escape(title)}</div>` : '';
  const copy = isOutput ? '' : '<button type="button" class="copy">Copy</button>';
  return `<div class="code${isOutput ? ' output' : ''}">${top}${copy}<pre tabindex="0"><code>${highlight(code, language)}</code></pre></div>`;
}

function toHtml(markdown, file) {
  const marked = new Marked({
    renderer: {
      code: ({ text, lang }) => codeBlock(text, lang),
      link({ href, tokens }) {
        return `<a href="${escape(resolveLink(href, file))}">${this.parser.parseInline(tokens)}</a>`;
      },
      image: ({ href, text }) => {
        const name = posix.basename(href);
        return `<img src="images/${name}" alt="${escape(text)}" loading="lazy">`;
      },
      table({ header, rows }) {
        const cells = (tag, row) => `<tr>${row.map((cell) => `<${tag}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join('')}</tr>`;
        const head = header.some((cell) => cell.text) ? `<thead>${cells('th', header)}</thead>` : '';
        return `<div class="table"><table>${head}<tbody>${rows.map((row) => cells('td', row)).join('')}</tbody></table></div>`;
      },
    },
  });
  return marked.parse(markdown);
}

// --- Pages
const NOTE = project.private
  ? `<p class="note"><strong>Coming to npm soon.</strong> Until then, <code>npm install orcasm</code> does not work yet. You can <a href="${GITHUB}#development">build it from the source</a>.</p>`
  : '';
const search = [];

function layout({ title, description, id, body, home = false }) {
  const link = (each) => `<li><a href="${each.id}.html"${each.id === id ? ' aria-current="page"' : ''}>${escape(each.title)}</a></li>`;
  const navigation = Object.entries(GROUPS)
    .map(([name, list]) => `<h2>${name}</h2><ul>${list.map(link).join('')}</ul>`)
    .join('');
  const full = home ? `Orcasm: ${title}` : `${title} · Orcasm`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(full)}</title>
<meta name="description" content="${escape(description)}">
<meta property="og:title" content="${escape(full)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:image" content="${SITE}images/social.png">
<meta property="og:url" content="${SITE}${home ? '' : `${id}.html`}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#1a1c20">
<link rel="icon" href="ui/logo.svg" type="image/svg+xml">
<link rel="preload" href="ui/nunito.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="style.css">
<script type="module" src="site.js"></script>
</head>
<body class="${home ? 'home' : 'docs'}">
<a class="skip" href="#content">Skip to the content</a>
<header class="top">
<a class="brand" href="./"><img src="ui/logo.svg" alt="" width="38" height="38">Orcasm</a>
<button type="button" id="menu" aria-expanded="false" aria-controls="navigation">Menu</button>
<div class="search"><input id="search" type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off"><kbd>/</kbd><ul id="results" hidden></ul></div>
<nav aria-label="Main"><a href="get-started.html">Docs</a><a href="api.html">API</a><a href="${GITHUB}">GitHub</a></nav>
</header>
<nav id="navigation" aria-label="Pages">${navigation}</nav>
${body}
</body>
</html>
`;
}

const dist = `${root}site/dist/`;
rmSync(dist, { recursive: true, force: true });
mkdirSync(`${dist}ui`, { recursive: true });

pages.forEach((each, index) => {
  const [first, ...rest] = each.parts;
  // Below the title, headings start at level 2, whatever they were before.
  const base = rest.length ? Math.min(...rest.map(({ level }) => level)) : 2;
  const toText = (html) => html.replace(/<button.*?<\/button>/g, '').replace(/<[^>]+>/g, ' ').replace(/&\w+;|&#\d+;/g, ' ').replace(/\s+/g, ' ').trim();
  const content = [first, ...rest].map((part, i) => {
    const html = toHtml(part.lines.join('\n'), each.file);
    const anchor = slug(part.title);
    search.push({ url: `${each.id}.html${i ? `#${anchor}` : ''}`, page: each.title, title: part.title.replaceAll('`', ''), text: toText(html) });
    if (i === 0) return { html, lead: true };
    const tag = `h${part.level - base + 2}`;
    return { html: `<${tag} id="${anchor}"><a href="#${anchor}">${escape(part.title)}</a></${tag}>${html}` };
  });
  const toc = rest.length
    ? `<aside class="toc" aria-label="On this page"><h2>On this page</h2><ul>${rest.map(({ title }) => `<li><a href="#${slug(title)}">${escape(title)}</a></li>`).join('')}</ul></aside>`
    : '';
  const [before, after] = [pages[index - 1], pages[index + 1]];
  const step = (to, label) => (to ? `<a href="${to.id}.html"><span>${label}</span>${escape(to.title)}</a>` : '<span></span>');
  const body = `<main id="content"><article><h1>${escape(each.title)}</h1>${each.id === 'get-started' ? NOTE : ''}${content.map(({ html }) => html).join('\n')}</article>
<footer class="steps">${step(before, 'Before')}${step(after, 'Next')}</footer>
<p class="edit"><a href="${GITHUB}/edit/main/${each.file}">Improve this page on GitHub</a></p></main>${toc}`;
  const intro = search.findLast(({ url }) => url === `${each.id}.html`).text;
  writeFileSync(`${dist}${each.id}.html`, layout({ ...each, body, description: intro.slice(0, 155).replace(/\s\S*$/, ' …') }));
});

const home = read('site/home.html')
  .replaceAll('<!-- note -->', NOTE)
  .replaceAll(/<pre data-code="(\w+)">([\s\S]*?)<\/pre>/g, (_, language, code) => codeBlock(code.trim(), language));
const description = 'Describe a team of AI agents in a few lines of JavaScript, and run it on your Mac. Private, on the GPU and the Neural Engine, with a live map and your approval.';
writeFileSync(`${dist}index.html`, layout({ title: 'teams of AI agents that run on your Mac', description, id: 'index', body: home, home: true }));
writeFileSync(`${dist}404.html`, layout({ title: 'Not found', description: 'This page does not exist.', id: '404', body: '<main id="content"><article><h1>This page swam away</h1><p>It does not exist, or not any more. Try the search above, or <a href="get-started.html">get started</a>.</p></article></main>' }).replace('<head>', '<head>\n<base href="/Orcasm/">'));
writeFileSync(`${dist}search.json`, JSON.stringify(search));

for (const name of ['style.css', 'orca.svg', 'site.js', 'demo.js', 'chip.js', 'demo-run.json']) cpSync(`${root}site/${name}`, dist + name);
for (const name of readdirSync(`${root}web`)) if (/\.(js|woff2|svg|txt)$/.test(name)) cpSync(`${root}web/${name}`, `${dist}ui/${name}`);
cpSync(`${root}docs/images`, `${dist}images`, { recursive: true });

// Every link between the pages has to lead somewhere.
const names = readdirSync(dist).filter((name) => name.endsWith('.html'));
const html = new Map(names.map((name) => [name, readFileSync(dist + name, 'utf8')]));
for (const [name, text] of html) {
  for (const [, url] of text.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (/^(https?:|\/Orcasm\/$|\.\/$)/.test(url)) continue;
    const [path, anchor] = url.split('#');
    const target = html.get(path || name) ?? (path ? readFileSync(dist + path, 'utf8') : '');
    if (anchor && !target.includes(`id="${anchor}"`)) throw new Error(`${name} links to ${url}, which does not exist`);
  }
}
console.log(`Built ${names.length} pages in site/dist`);

if (process.argv[2] === 'serve') {
  const { createServer } = await import('node:http');
  const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', woff2: 'font/woff2', png: 'image/png', jpg: 'image/jpeg' };
  createServer((request, response) => {
    const path = posix.normalize(new URL(request.url, 'http://localhost').pathname).replace(/^\/Orcasm\//, '') || 'index.html';
    let status = 200;
    let body;
    try {
      body = readFileSync(dist + path);
    } catch {
      [status, body] = [404, html.get('404.html')];
    }
    response.writeHead(status, { 'content-type': types[status === 404 ? 'html' : path.split('.').at(-1)] ?? 'text/plain' }).end(body);
  }).listen(4000, '127.0.0.1', () => console.log('Open http://localhost:4000/Orcasm/'));
}
