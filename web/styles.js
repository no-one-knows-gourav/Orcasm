// The look of everything that is both in the page of `orcasm dev` and in the
// components of orcasm/ui. It is JavaScript, because each component keeps its
// style inside, where it cannot collide with the style of an app.

let sheet = null;

/** For `adoptedStyleSheets` of a document or a component. */
export function getStyles() {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
  }
  return sheet;
}

/** Also used by the website, which has a style of its own for the rest. */
export const CHIP_CSS = `
.chip { display: block; width: 100%; height: auto; }
.chip polygon { transition: fill .25s; }
.chip .plate .top { fill: #22362f; } .chip .plate .left { fill: #182721; } .chip .plate .right { fill: #111c18; }
.chip .die .top { fill: #30343a; } .chip .die .left { fill: #202327; } .chip .die .right { fill: #17191c; }
.chip .bright .top { fill: #d9c48a; } .chip .bright .left { fill: #a8945c; } .chip .bright .right { fill: #7d6d42; }
.chip .metal .top { fill: #8b929b; } .chip .metal .left { fill: #585e67; } .chip .metal .right { fill: #3a3f46; }
.chip.clickable .part { cursor: pointer; }
.chip.clickable .part:hover .metal .top { fill: #b4bbc3; }
.chip .part .metal.on .top { fill: #7ff5de; } .chip .part .metal.on .left { fill: #19c9a8; } .chip .part .metal.on .right { fill: #0f8f78; }
.chip .label rect { fill: #1d2025; fill-opacity: .92; stroke: #4a515b; }
.chip .label line { stroke: var(--soft); }
.chip .label text { fill: var(--ink); font: 700 15.5px Nunito, ui-rounded, system-ui, sans-serif; }
.chip .label.on rect { stroke: var(--accent); stroke-width: 2; } .chip .label.on text { fill: var(--accent); }
@media (prefers-reduced-motion: no-preference) {
  .chip .part .metal.on .top { animation: compute 1.8s calc(var(--order, 0) * .16s) ease-in-out infinite; }
  .chip.still .part .metal.on .top { animation: none; }
  @keyframes compute { 50% { fill: #2fd8b9; } }
}
`;

const CSS = `
:root, :host {
  color-scheme: dark;
  --back: #1a1c20;
  --floor: #212429;
  --surface: #23262b;
  --raised: #2c3036;
  --line: #373c44;
  --ink: #edf0f2;
  --soft: #a3abb5;
  --accent: #19c9a8;       /* light, lamps and buttons */
  --teal: #0fa58c;         /* charts: these three can be told apart */
  --amber: #c98500;        /* by people who are colour-blind as well */
  --blue: #3987e5;
  --violet: #9085e9;
  --red: #f0716b;
  --grey: #7f8894;
  font: 500 16px/1.4 Nunito, ui-rounded, system-ui, sans-serif;
}

* { box-sizing: border-box; margin: 0; }
[hidden] { display: none !important; }
ul, ol { list-style: none; padding: 0; }
h1, h2, h3 { color: var(--accent); font-weight: 800; line-height: 1.25; }
h2 { font-size: 20px; overflow-wrap: anywhere; }
h3 { font-size: 16.5px; }
pre { font-family: ui-monospace, Menlo, monospace; font-size: 14px; }
.instructions, .claim { font: inherit; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.alert { color: var(--red); }

button, textarea {
  font: inherit;
  color: inherit;
  background: var(--raised);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: .3rem .8rem;
}
button { cursor: pointer; }
button:hover:enabled { border-color: var(--soft); }
button:disabled { opacity: .4; cursor: default; }
button.primary { background: var(--accent); border-color: var(--accent); color: #06251f; font-weight: 700; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.panel { padding: .65rem 1rem .8rem; border-bottom: 1px solid var(--line); }
.panel > :is(header, summary) { display: flex; align-items: center; gap: .5rem; }
.panel > header { margin-bottom: .4rem; }
.panel h3 { white-space: nowrap; }
.note, .hint, .empty { color: var(--soft); font-size: 14.5px; }
.panel .note { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hint { margin-top: .5rem; }

/* Sections that open and close. The arrow turns down when one is open. */
summary { cursor: pointer; list-style: none; border-radius: 8px; }
summary::-webkit-details-marker { display: none; }
summary::before {
  content: "";
  flex: none;
  width: 8px;
  height: 8px;
  margin: 0 .25rem 0 .1rem;
  border: solid var(--soft);
  border-width: 0 2.5px 2.5px 0;
  border-radius: 1px;
  transform: rotate(-45deg);
  transition: transform .12s;
}
details[open] > summary::before { transform: translateY(-2px) rotate(45deg); }
summary:hover::before { border-color: var(--ink); }
details.panel { --raised: #383d45; margin: 0 .6rem .5rem; padding: 0; background: #2b2f35; border: 0; border-radius: 10px; }
details.panel > summary { padding: .5rem .7rem; }
details.panel > :not(summary) { margin-left: .8rem; margin-right: .8rem; }
details.panel[open] { padding-bottom: .75rem; }

.tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; flex: 1; }
.tile { background: var(--raised); border-radius: 8px; padding: .3rem .6rem; min-width: 0; }
.tile strong { display: block; font-size: 18px; font-weight: 800; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tile span { display: block; color: var(--soft); font-size: 14.5px; line-height: 1.25; }

.permissions li { display: flex; justify-content: space-between; gap: 1rem; padding: .28rem .6rem; margin-top: 3px; background: var(--raised); border-radius: 8px; }
.permissions li > span:first-child { white-space: nowrap; }
.permissions li > span:first-child::before { display: inline-block; width: 1.2rem; font-weight: 700; }
.permissions .allowed > span:first-child::before { content: "✓"; color: var(--accent); }
.permissions .blocked > span:first-child::before { content: "✕"; color: var(--grey); }
.permissions .detail { text-align: right; overflow-wrap: anywhere; min-width: 0; }
.permissions .blocked { color: var(--soft); }

/* --- The scene --- */
.scene { flex: none; margin: auto; user-select: none; }
.scene text { fill: var(--ink); font-size: 20px; }
.metal .top { fill: #8b929b; }
.metal .left { fill: #585e67; }
.metal .right { fill: #3a3f46; }
.bright .top { fill: #e3e7eb; }
.bright .left { fill: #aab1b9; }
.bright .right { fill: #7b828b; }
.signal .top { fill: #f58d86; }
.signal .left { fill: #d95850; }
.signal .right { fill: #a43c36; }
.light .top { fill: #4d565e; }
.light .left { fill: #394148; }
.light .right { fill: #2b3137; }
.plate .top { fill: #30343a; }
.plate .left { fill: #202327; }
.plate .right { fill: #17191c; }
.halo { fill: #0000; }
.rim { fill: none; stroke: #535a63; stroke-width: 1.2; }

.thing { cursor: pointer; outline: none; }
.thing:hover .rim { stroke: var(--ink); }
.thing:focus-visible .rim { stroke: var(--ink); stroke-width: 3; }
.thing[aria-pressed="true"] .rim { stroke: var(--ink); stroke-width: 2.5; }

.thing[data-state="RUNNING"] { --glow: var(--accent); }
.thing[data-state="SUSPENDED"] { --glow: #e8a01c; }
.thing[data-state="EVICTED"] { --glow: var(--violet); }
.thing[data-state="WAITING"], .thing[data-state="FAILED"], .thing[data-state="REJECTED"] { --glow: var(--red); }
.thing[data-state="APPROVED"] { --glow: var(--teal); }
.thing .halo { fill: var(--glow, #0000); opacity: .5; filter: blur(9px); }
.thing:not([aria-pressed="true"], :hover) .rim { stroke: var(--glow, #535a63); }
.thing:is([data-state="RUNNING"], [data-state="WAITING"]) .rim { stroke-width: 3; }
.thing:is([data-state="RUNNING"], [data-state="WAITING"]) .halo { opacity: .85; }
.thing[data-state="RUNNING"] .plate .top { fill: #12463e; }
.thing[data-state="WAITING"] .plate .top { fill: #4e2a29; }
.thing[data-state="RUNNING"] .light .top { fill: #7ff5de; }
.thing[data-state="RUNNING"] .light .left { fill: #19c9a8; }
.thing[data-state="RUNNING"] .light .right { fill: #0f8f78; }

.person .body, .person .head { fill: #c3c9d0; }
.person .shade { fill: #000; opacity: .22; }
.person .shadow { fill: #000; opacity: .3; }
[data-state="WAITING"] .person :is(.body, .head) { fill: #ffb3ae; }
.barrier-open, [data-state="APPROVED"] .barrier-closed { display: none; }
[data-state="APPROVED"] .barrier-open { display: inline; }
.drawer { fill: #6b727b; stroke: #3a3f46; }
.handle { fill: #2b2f35; }
.screen { fill: #11161a; stroke: #7b828b; }
.prompt { fill: none; stroke: var(--soft); stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
[data-state="RUNNING"] .prompt { stroke: var(--accent); }
.mast { stroke: #c3c9d0; stroke-width: 2.2; stroke-linecap: round; }
.mast.thin { stroke-width: 1.1; }
.signal-dot { fill: var(--red); }
.waves { fill: none; stroke: var(--soft); stroke-width: 1.6; stroke-linecap: round; }

.stand { fill: #17191c; }
.stand.upper { fill: #30343a; }
.ring { fill: none; stroke: var(--teal); stroke-width: 3; }
.ball-light { stop-color: #8dfbe6; }
.ball-middle { stop-color: #19c9a8; }
.ball-dark { stop-color: #0a6c5b; }
.sign { fill: #fff; stroke: #fff; stroke-width: 4; stroke-linejoin: round; }
.task[data-state="RUNNING"] .ball { filter: drop-shadow(0 0 14px var(--accent)); }

.cable path { fill: none; stroke-linejoin: round; stroke-linecap: round; }
.cable .shell { stroke: #111316; stroke-width: 9; }
.cable .core { stroke: #5b626c; stroke-width: 5; }
.cable.thin .shell { stroke-width: 6; }
.cable.thin .core { stroke-width: 3; }
.cable .flow { stroke: none; }
.cable.used .core { stroke: #0c7463; }
.cable.active .core { stroke: var(--accent); }
.cable.active .flow { stroke: #eafffb; stroke-width: 2.4; stroke-dasharray: 3 9; animation: flow 1s linear infinite; }
@keyframes flow { to { stroke-dashoffset: -12; } }
.scene :is(.cable-label, .tool-label) { fill: #c3c9d0; font-size: 20px; font-weight: 600; paint-order: stroke; stroke: #1c1f23; stroke-width: 4px; stroke-linejoin: round; }

.card { pointer-events: none; }
.card-back { fill: #1d2025; fill-opacity: .92; stroke: var(--line); }
.card-dot { fill: var(--grey); }
.card-pole { stroke: var(--soft); stroke-width: 1; }
.scene .card-name { font-size: 23px; font-weight: 800; fill: var(--accent); }
.scene .card-state { fill: #c3c9d0; }
.scene .card-value { font-weight: 700; white-space: pre; }
.card[data-state="RUNNING"] .card-dot, .card[data-state="APPROVED"] .card-dot { fill: var(--accent); }
.card[data-state="SUSPENDED"] .card-dot { fill: #e8a01c; }
.card[data-state="EVICTED"] .card-dot { fill: var(--violet); }
.card:is([data-state="WAITING"], [data-state="FAILED"], [data-state="REJECTED"]) :is(.card-dot, .card-state) { fill: var(--red); }
@media (prefers-reduced-motion: reduce) {
  .cable.active .flow { animation: none; }
}

/* --- Something to approve --- */
.gate { padding: .9rem 1rem 0 calc(1rem - 4px); border-left: 4px solid var(--red); border-bottom: 1px solid var(--line); }
.gate > * + * { margin-top: .5rem; }
.gate > h3 { margin-top: .9rem; }
.gate > h3 + * { margin-top: .3rem; }
.gate details.panel { margin: .6rem 0 0; }
.gate ul { list-style: disc; padding-left: 1.1rem; overflow-wrap: anywhere; }
.gate .code { font-family: ui-monospace, Menlo, monospace; font-size: 14px; }
.gate .warnings { list-style: none; padding: .45rem .6rem; border-radius: 8px; background: #4e2a29; }
.gate .claim { max-height: 10rem; overflow-y: auto; color: var(--soft); }
.gate .command { padding: .45rem .6rem; background: var(--back); border-radius: 8px; }
.gate .buttons { position: sticky; bottom: 0; display: flex; gap: .5rem; padding: .7rem 0; background: var(--surface); }
.diff { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.diff .path { padding: .25rem .6rem; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; font-family: ui-monospace, Menlo, monospace; font-size: 14px; }
.diff .lines { max-height: 18rem; overflow-y: auto; background: var(--back); }
.diff pre { padding: 0 .6rem; }
.diff .added { background: #143d33; }
.diff .removed { background: #4e2a29; }
.diff .skipped { color: var(--soft); }

/* --- The chip --- */
.hud { display: grid; gap: 6px; }
.unit { display: grid; grid-template-columns: auto 1fr auto; gap: 0 .6rem; align-items: center; padding: .4rem .7rem; background: var(--raised); border-radius: 8px; }
.unit .lamp { width: 11px; height: 11px; border-radius: 50%; background: var(--grey); }
.unit.working .lamp { background: var(--accent); box-shadow: 0 0 9px var(--accent); }
.unit .unit-name { font-weight: 800; }
.unit .unit-state { color: var(--soft); font-size: 14.5px; }
.unit .unit-values { grid-column: 2 / 4; display: flex; flex-wrap: wrap; gap: 0 1.1rem; color: var(--soft); font-size: 14.5px; }
.unit strong { color: var(--ink); font-variant-numeric: tabular-nums; }
.hud .whole { display: flex; flex-wrap: wrap; gap: 0 1.1rem; padding: .1rem .7rem; color: var(--soft); font-size: 14.5px; }
.hud .whole strong { color: var(--ink); }
.hud .whole strong.alert { color: var(--red); }

${CHIP_CSS}
.meters { display: grid; gap: .55rem; margin-top: .3rem; }
.meters .meter > div { display: flex; justify-content: space-between; gap: 1rem; }
.meters .meter strong { font-variant-numeric: tabular-nums; }
.meters .bar { display: block; height: 6px; margin: .2rem 0; background: var(--raised); border-radius: 3px; overflow: hidden; }
.meters .bar i { display: block; height: 100%; min-width: 0; background: var(--accent); border-radius: 3px; }
.meters .detail { color: var(--soft); font-size: 14.5px; overflow-wrap: anywhere; }

/* --- The conversation --- */
.thread { display: grid; gap: .6rem; }
.thread .message { padding: .5rem .8rem .6rem; background: var(--raised); border-radius: 10px; }
.thread .message.received { background: none; border: 1px solid var(--line); }
.thread .message > header { display: flex; justify-content: space-between; gap: 1rem; margin-bottom: .2rem; }
.thread .message > header strong { color: var(--accent); }
.thread .message.failed > header strong { color: var(--red); }
.thread .message > header span { color: var(--soft); font-size: 14.5px; }
.thread .text > * + * { margin-top: .45rem; }
.thread .text p, .thread .text li { overflow-wrap: anywhere; white-space: pre-wrap; }
.thread .text ul, .thread .text ol { padding-left: 1.3rem; list-style: disc; }
.thread .text ol { list-style: decimal; }
.thread .text pre { padding: .45rem .6rem; background: var(--back); border-radius: 8px; max-height: 24rem; overflow: auto; }
.thread code { font-family: ui-monospace, Menlo, monospace; font-size: .88em; }
.thread .plain { font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
.thread .cursor::after { content: "▍"; color: var(--accent); }

/* --- Who may do what --- */
.matrix { width: 100%; border-collapse: separate; border-spacing: 0 4px; font-size: 15px; text-align: left; }
.matrix th { color: var(--accent); font-weight: 800; padding: .2rem .6rem; }
.matrix tbody th { color: var(--ink); }
.matrix td { padding: .4rem .6rem; color: var(--soft); overflow-wrap: anywhere; vertical-align: top; }
.matrix tbody :is(th, td) { background: var(--raised); }
.matrix tbody tr > :first-child { border-radius: 8px 0 0 8px; }
.matrix tbody tr > :last-child { border-radius: 0 8px 8px 0; }
.matrix .allowed { color: var(--ink); }
.matrix td::before { display: inline-block; width: 1.2rem; font-weight: 700; }
.matrix .allowed::before { content: "✓"; color: var(--accent); }
.matrix .blocked::before { content: "✕"; color: var(--grey); }
.matrix .unlimited::before { content: "!"; color: var(--red); }
`;
