import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  DiffConflict,
  DiffContextOperation,
  DiffEdgeOperation,
  DiffNodeOperation,
  GraphDiffPatch,
  IndexedKnowledgeNode,
  StagingGraph,
  VertexResolutionResult,
} from './pipeline.types';

export interface DiffBuildContext {
  importId: string;
  importName: string;
  knowledgeId: string;
  ontologyId: string;
  chunksProcessed: number;
}

/**
 * Compiles resolved staging vertices, edges, and contexts into an idempotent GraphDiffPatch.
 */
@Injectable()
export class DiffPatchBuilder {
  build(
    ctx: DiffBuildContext,
    stagingGraph: StagingGraph,
    resolutions: Map<string, VertexResolutionResult>,
    candidateLookup: Map<string, IndexedKnowledgeNode>,
  ): GraphDiffPatch {
    const nodeOperations: DiffNodeOperation[] = [];
    const conflicts: DiffConflict[] = [];
    const stagingKeyToNodeId = new Map<string, string>();
    const stagingKeyToName = new Map<string, string>();

    let nodesCreated = 0;
    let nodesUpdated = 0;
    let nodesTouched = 0;

    for (const vertex of stagingGraph.vertices.values()) {
      const resolution = resolutions.get(vertex.key);
      if (!resolution) {
        continue;
      }

      const isExisting =
        (resolution.action === 'TOUCH'
          || resolution.action === 'MERGE'
          || resolution.action === 'REPLACE')
        && Boolean(resolution.targetNodeId);

      const nodeId = isExisting ? resolution.targetNodeId! : randomUUID();
      stagingKeyToNodeId.set(vertex.key, nodeId);
      stagingKeyToName.set(vertex.key, resolution.mergedName);

      const existing = resolution.targetNodeId
        ? candidateLookup.get(resolution.targetNodeId)
        : undefined;

      let op: DiffNodeOperation['op'];
      if (!isExisting) {
        op = 'CREATE_NODE';
        nodesCreated += 1;
      } else if (resolution.action === 'TOUCH') {
        op = 'TOUCH_NODE';
        nodesTouched += 1;
      } else {
        op = 'UPDATE_NODE';
        nodesUpdated += 1;
      }

      if (resolution.hasConflict) {
        conflicts.push({
          stagingKey: vertex.key,
          nodeId: isExisting ? nodeId : undefined,
          name: resolution.mergedName,
          elementLabel: vertex.elementLabel,
          reason:
            resolution.conflictReason
            || resolution.reason
            || 'Обнаружено расхождение фактов при резолвинге',
        });
      }

      nodeOperations.push({
        op,
        stagingKey: vertex.key,
        nodeId,
        elementLabel: vertex.elementLabel,
        name: resolution.mergedName,
        summary: resolution.mergedSummary,
        value: existing?.value ?? '',
        searchKeywords: resolution.mergedKeywords,
        semanticTags: resolution.mergedTags,
        sourceRef: {
          importId: ctx.importId,
          importName: ctx.importName,
          chunkIndices: [...vertex.sourceChunks],
        },
        previousSummary: existing?.summary,
        resolutionAction: resolution.action,
        hasConflict: resolution.hasConflict,
        conflictReason: resolution.conflictReason,
      });
    }

    const edgeOperations: DiffEdgeOperation[] = [];
    for (const edge of stagingGraph.edges.values()) {
      const sourceNodeId = stagingKeyToNodeId.get(edge.sourceKey);
      const targetNodeId = stagingKeyToNodeId.get(edge.targetKey);
      if (!sourceNodeId || !targetNodeId) {
        continue;
      }

      edgeOperations.push({
        op: 'UPSERT_EDGE',
        edgeId: `${sourceNodeId}:${edge.relationLabel}:${targetNodeId}`,
        relationLabel: edge.relationLabel,
        sourceNodeId,
        targetNodeId,
        sourceName: stagingKeyToName.get(edge.sourceKey) ?? edge.sourceKey,
        targetName: stagingKeyToName.get(edge.targetKey) ?? edge.targetKey,
        summary: edge.summary,
      });
    }

    const contextOperations: DiffContextOperation[] = [];
    for (const stCtx of stagingGraph.contexts.values()) {
      const nodeIds = stCtx.vertexKeys
        .map((vk) => stagingKeyToNodeId.get(vk))
        .filter((id): id is string => Boolean(id));

      contextOperations.push({
        op: 'UPSERT_CONTEXT',
        contextId: `${ctx.ontologyId}:${stCtx.contextLabel}`,
        contextLabel: stCtx.contextLabel,
        summary: stCtx.summary,
        nodeIds: Array.from(new Set(nodeIds)),
      });
    }

    return {
      importId: ctx.importId,
      knowledgeId: ctx.knowledgeId,
      ontologyId: ctx.ontologyId,
      createdAt: new Date().toISOString(),
      nodes: nodeOperations,
      edges: edgeOperations,
      contexts: contextOperations,
      conflicts,
      stats: {
        chunksProcessed: ctx.chunksProcessed,
        stagingVertices: stagingGraph.vertices.size,
        stagingEdges: stagingGraph.edges.size,
        nodesCreated,
        nodesUpdated,
        nodesTouched,
        edgesUpserted: edgeOperations.length,
        contextsUpserted: contextOperations.length,
        conflictsCount: conflicts.length,
      },
    };
  }
}
