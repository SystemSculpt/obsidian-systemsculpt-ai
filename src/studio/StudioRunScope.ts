import type { StudioEdge, StudioNodeCachePolicy, StudioNodeInstance, StudioProjectV1 } from "./types";
import { isStudioVisualOnlyNodeKind } from "./StudioNodeKinds";

export type StudioRunPlan = {
  project: StudioProjectV1;
  executeNodeIds: string[];
  providedNodeIds: string[];
};

function restrictProject(project: StudioProjectV1, keep: Set<string>): StudioProjectV1 {
  const nodes = project.graph.nodes.filter(node => keep.has(node.id));
  const edges = project.graph.edges.filter(edge => keep.has(edge.fromNodeId) && keep.has(edge.toNodeId));
  const inbound = new Set(edges.map(edge => edge.toNodeId));
  return { ...project, graph: {
    ...project.graph, nodes, edges,
    entryNodeIds: nodes.filter(node => !inbound.has(node.id)).map(node => node.id),
    groups: (project.graph.groups || []).map(group => ({ ...group, nodeIds: group.nodeIds.filter(id => keep.has(id)) })).filter(group => group.nodeIds.length > 0),
  } };
}

function normalizeEntries(project: StudioProjectV1, entryNodeIds?: string[]): string[] {
  const scopedEntries = Array.from(
    new Set((entryNodeIds || []).map((id) => String(id || "").trim()).filter(Boolean))
  );
  const nodeById = new Map(project.graph.nodes.map((node) => [node.id, node] as const));
  for (const nodeId of scopedEntries) {
    const node = nodeById.get(nodeId);
    if (!node) {
      throw new Error(`Cannot run from node "${nodeId}" because it does not exist in this graph.`);
    }
    if (isStudioVisualOnlyNodeKind(node.kind)) {
      throw new Error(`Cannot run from node "${nodeId}" because "${node.kind}" is visual-only.`);
    }
  }
  return scopedEntries;
}

export function planStudioRun(
  project: StudioProjectV1,
  entryNodeIds: string[] | undefined,
  cachePolicyOf: (node: StudioNodeInstance) => StudioNodeCachePolicy | undefined,
): StudioRunPlan {
  const scopedEntries = normalizeEntries(project, entryNodeIds);
  const nodes = project.graph.nodes.filter(node => !isStudioVisualOnlyNodeKind(node.kind));
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  if (scopedEntries.length === 0) {
    return {
      project: nodes.length === project.graph.nodes.length ? project : restrictProject(project, new Set(nodeById.keys())),
      executeNodeIds: nodes.map(node => node.id),
      providedNodeIds: [],
    };
  }

  const inboundByNode = new Map<string, StudioEdge[]>();
  for (const edge of project.graph.edges) {
    const inbound = inboundByNode.get(edge.toNodeId) || [];
    inbound.push(edge);
    inboundByNode.set(edge.toNodeId, inbound);
  }

  const targets = new Set(scopedEntries);
  const execute = new Set<string>(scopedEntries);
  const provided = new Set<string>();
  const queue = [...scopedEntries];
  while (queue.length > 0) {
    const nodeId = queue.shift()!;
    for (const edge of inboundByNode.get(nodeId) || []) {
      const upstreamId = edge.fromNodeId;
      if (execute.has(upstreamId) || provided.has(upstreamId)) continue;
      const upstream = nodeById.get(upstreamId);
      if (!upstream) continue;
      if (!targets.has(upstreamId) && (cachePolicyOf(upstream) || "by_inputs") === "never") {
        provided.add(upstreamId);
        continue;
      }
      execute.add(upstreamId);
      queue.push(upstreamId);
    }
  }

  const keep = new Set<string>([...execute, ...provided]);
  return {
    project: restrictProject(project, keep),
    executeNodeIds: nodes.filter((node) => execute.has(node.id)).map((node) => node.id),
    providedNodeIds: nodes.filter((node) => provided.has(node.id)).map((node) => node.id),
  };
}
