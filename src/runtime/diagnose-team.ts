import { findModelProblem, findTranscriberProblem } from '../engines/find-model.js';
import { isWorkerTarget } from '../engines/worker-engine.js';
import type { Graph } from '../graph/graph.js';
import type { AgentNode } from '../graph/nodes.js';
import { INSTALL_COREMLTOOLS, INSTALL_MEDIA, type CheckResult } from '../system/diagnose.js';
import type { SystemInfo } from '../system/inspect.js';
import { estimateMemory, findMemoryProblem } from './estimate-memory.js';

/** Checks whether this team can run on this Mac. */
export function diagnoseTeam(graph: Graph, system: SystemInfo): CheckResult[] {
  const agents = graph.nodes.filter((node) => node.kind === 'agent');
  return [...agents.map((agent) => checkAgent(agent, system)), checkTeamMemory(graph)];
}

/** Is a model missing, or unable to do what the agent needs? null: all is well. */
export function findAgentProblem({ engine, model, modalities, transcriber }: AgentNode): string | null {
  if (!isWorkerTarget(engine)) return `the engine "${engine}" is not supported yet`;
  const needsToSee = modalities.includes('image') || modalities.includes('video');
  const needsToHear = modalities.includes('audio') || modalities.includes('video');
  return (
    findModelProblem(engine, model, needsToSee) ??
    (needsToHear ? findTranscriberProblem(transcriber) : null)
  );
}

/** Throws before anything is loaded, so that mistakes show up early. */
export function checkAgents(graph: Graph): void {
  for (const node of graph.nodes) {
    const problem = node.kind === 'agent' ? findAgentProblem(node) : null;
    if (problem) throw new Error(`${node.name}: ${problem}`);
  }
}

function checkAgent(agent: AgentNode, { python }: SystemInfo): CheckResult {
  const { name, engine, model, modalities } = agent;
  const problem =
    engine === 'ane-coreml' && !python?.coremltoolsVersion
      ? `needs coremltools. ${INSTALL_COREMLTOOLS}`
      : modalities.length > 0 && !python?.mlxVlmVersion
        ? `needs mlx-vlm. ${INSTALL_MEDIA}`
        : findAgentProblem(agent);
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
