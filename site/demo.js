// Plays a recorded run in the components of orcasm/ui, and waits for a real
// decision at the human gate.
import { TeamStore } from './ui/ui.js';

// The card scrolls itself into view, which is right for an app but not here.
Element.prototype.scrollIntoView = () => {};

const { graph, events } = await (await fetch('demo-run.json')).json();
const store = new TeamStore(graph);
const names = ['orcasm-topology-canvas', 'orcasm-human-gate-card', 'orcasm-stream-thread'];
for (const name of names) document.querySelector(name).store = store;

const button = document.getElementById('demo-start');
const status = document.getElementById('demo-status');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let decide = () => {};
document.addEventListener('orcasm-decide', (event) => decide(event.detail.approved));

async function play() {
  button.disabled = true;
  button.textContent = 'Running';
  status.textContent = 'The writer reads the file and fixes the bug';
  const startedAt = performance.now();
  const now = () => performance.now() - startedAt;
  let shift = 0; // how much later than in the recording, because of the decision
  for (const event of events) {
    if (event.type === 'decision') {
      status.textContent = 'Now it is your turn: approve or reject';
      const approved = await new Promise((resolve) => (decide = resolve));
      shift = now() - event.at;
      store.add({ ...event, at: now(), approved });
      if (!approved) {
        store.add({ type: 'end', at: now(), reason: 'rejected', error: null });
        status.textContent = 'You said no, so the team stopped';
        break;
      }
      status.textContent = 'The tests run, and two agents explain the result';
      continue;
    }
    const wait = event.at + shift - now();
    if (wait > 4) await sleep(wait);
    store.add({ ...event, at: event.at + shift });
    if (event.type === 'end') status.textContent = 'Done: the bug is fixed and the tests pass';
  }
  button.disabled = false;
  button.textContent = 'Run it again';
}
button.addEventListener('click', play);
button.disabled = false;
status.textContent = 'Task: the function multiply adds instead of multiplying';
