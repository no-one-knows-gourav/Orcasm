// The chip on the home page. A click on one of its parts shows what Orcasm does
// with it. The buttons do the same, also for people who use a keyboard or a
// screen reader.
import { createChip } from './ui/chip.js';
import { CHIP_CSS } from './ui/styles.js';

const buttons = [...document.querySelectorAll('#chip-parts button')];
const chip = createChip({ onSelect: (id) => select(id) });

function select(id, { focus = false } = {}) {
  for (const button of buttons) {
    const { part } = button.dataset;
    const isSelected = part === id;
    button.setAttribute('aria-selected', isSelected);
    button.tabIndex = isSelected ? 0 : -1;
    if (isSelected && focus) button.focus();
    document.getElementById(`part-${part}`).hidden = !isSelected;
    chip.light(part, isSelected ? 1 : 0);
  }
}

const styles = new CSSStyleSheet();
styles.replaceSync(CHIP_CSS);
document.adoptedStyleSheets = [...document.adoptedStyleSheets, styles];
document.getElementById('chip').append(chip.element);

for (const [i, button] of buttons.entries()) {
  button.addEventListener('click', () => select(button.dataset.part));
  button.addEventListener('keydown', ({ key }) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[key];
    if (step) select(buttons.at((i + step) % buttons.length).dataset.part, { focus: true });
  });
}
select('gpu');
