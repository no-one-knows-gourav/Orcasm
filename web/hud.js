import { create, formatMB, formatNumber, formatSeconds, setText } from './dom.js';
import { speedNow } from './state.js';

export const ENGINE_NAMES = {
  'metal-gpu': 'GPU (Metal)',
  'ane-coreml': 'Neural Engine',
  'cpu-efficiency': 'CPU, efficiency cores',
};

/**
 * What each part of the chip does for the team. Only what Orcasm measures
 * itself: other programs use the same chip, and are not counted.
 */
export function createHud(graph) {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  const units = [...new Set(agents.map(({ engine }) => engine))].map((engine) => {
    const names = agents.filter((agent) => agent.engine === engine).map(({ name }) => name);
    const [state, speed, tokens, memory] = [create('span', 'unit-state'), create('strong'), create('strong'), create('strong')];
    const value = (element, label) => create('span', '', [element, ` ${label}`]);
    const element = create('li', 'unit', [
      create('i', 'lamp'),
      create('span', 'unit-name', ENGINE_NAMES[engine] ?? engine),
      state,
      create('div', 'unit-values', [value(speed, 'tokens/s'), value(tokens, 'tokens'), value(memory, 'context')]),
    ]);
    return { names, element, state, speed, tokens, memory };
  });
  const [pressure, time] = [create('strong'), create('strong')];
  const whole = create('li', 'whole', [
    create('span', '', ['Memory pressure ', pressure]),
    create('span', '', ['Run time ', time]),
  ]);
  return {
    element: create('ul', 'hud', [...units.map(({ element }) => element), whole]),
    update(state) {
      for (const unit of units) {
        const nodes = unit.names.map((name) => state.nodes.get(name));
        const working = unit.names.filter((name) => state.nodes.get(name).state === 'RUNNING');
        const total = (pick) => nodes.reduce((sum, node) => sum + pick(node), 0);
        const speed = state.status === 'running' ? total((node) => speedNow(node, state.now)) : 0;
        unit.element.classList.toggle('working', working.length > 0);
        setText(unit.state, working.join(', ') || 'idle');
        setText(unit.speed, formatNumber(speed));
        setText(unit.tokens, formatNumber(total((node) => node.tokenTimes.length)));
        setText(unit.memory, formatMB(total((node) => node.contextMB)));
      }
      setText(pressure, state.pressure);
      pressure.className = state.pressure === 'normal' ? '' : 'alert';
      setText(time, formatSeconds(state.now));
    },
  };
}
