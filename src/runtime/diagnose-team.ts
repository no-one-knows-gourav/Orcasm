import { findModelProblem } from '../engines/find-model.js';
import { isWorkerTarget } from '../engines/worker-engine.js';
import type { Graph } from '../graph/graph.js';
import type { AgentNode } from '../graph/nodes.js';
import { INSTALL_COREMLTOOLS, type CheckResult } from '../system/diagnose.js';
import type { SystemInfo } from '../system/inspect.js';
import { estimateMemory, findMemoryProblem } from './estimate-memory.js';

/** Checks whether this team can run on this Mac. */
export function diagnoseTeam(graph: Graph, system: SystemInfo): CheckResult[] {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  return [...agents.map((agent) => checkAgent(agent, system)), checkTeamMemory(graph)];
}

function checkAgent({ name, engine, model }: AgentNode, { python }: SystemInfo): CheckResult {
  const problem = !isWorkerTarget(engine)
    ? `the engine "${engine}" is not supported yet`
    : engine === 'ane-coreml' && !python?.coremltoolsVersion
      ? `needs coremltools. ${INSTALL_COREMLTOOLS}`
      : findModelProblem(engine, model);
  if (problem) return { name, status: 'fail', detail: problem };
  return { name, status: 'pass', detail: `${model} (${engine})` };
}

function checkTeamMemory(graph: Graph): CheckResult {
  const name = 'Team memory';
  const problem = findMemoryProblem(graph);
  if (problem) return { name, status: 'warn', detail: problem };
  const { modelsMB, contextsMB } = estimateMemory(graph);
  const inGB = (mb: number) => `${(mb / 1000).toFixed(1)} GB`;
  return {
    name,
    status: 'pass',
    detail: `up to ${inGB(modelsMB + contextsMB)}: ${inGB(modelsMB)} for models, the rest for contexts`,
  };
}
