import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  KnowledgeService,
  normalizeTextKey,
  toSafeAgeLabel,
} from '../../knowlage.service';
import type { GraphDiffPatch, SourceRef } from './pipeline.types';

/**
 * Applies a GraphDiffPatch idempotently to the target Apache AGE graph
 * and synchronizes `public.knowledge_node_index` inside a single transaction.
 */
@Injectable()
export class DiffPatchApplierService {
  private readonly logger = new Logger(DiffPatchApplierService.name);

  constructor(private readonly knowledgeService: KnowledgeService) {}

  async applyPatch(patch: GraphDiffPatch): Promise<void> {
    const graphName = await this.knowledgeService.createGraph(patch.knowledgeId);

    await this.knowledgeService.withAgeManager(async (manager) => {
      const existingRefsMap = await this.loadExistingSourceRefs(
        manager,
        patch.knowledgeId,
        patch.nodes.map((n) => n.nodeId),
      );

      for (const nodeOp of patch.nodes) {
        const ageLabel = toSafeAgeLabel(nodeOp.elementLabel, 'Entity');
        const mergedSourceRefs = this.mergeSourceRefs(
          existingRefsMap.get(nodeOp.nodeId) ?? [],
          nodeOp.sourceRef,
        );

        await this.knowledgeService.executeCypher(
          manager,
          graphName,
          `MERGE (n:${ageLabel} {nodeId: $nodeId})
           SET n.ontologyId = $ontologyId,
               n.elementLabel = $elementLabel,
               n.name = $name,
               n.summary = $summary,
               n.value = $value,
               n.searchKeywords = $searchKeywords,
               n.semanticTags = $semanticTags,
               n.sourceRefs = $sourceRefs,
               n.meta = $meta
           RETURN n`,
          {
            nodeId: nodeOp.nodeId,
            ontologyId: patch.ontologyId,
            elementLabel: nodeOp.elementLabel,
            name: nodeOp.name ?? '',
            summary: nodeOp.summary ?? '',
            value: nodeOp.value ?? '',
            searchKeywords: nodeOp.searchKeywords ?? [],
            semanticTags: nodeOp.semanticTags ?? [],
            sourceRefs: mergedSourceRefs,
            meta: { position: { x: 0, y: 0 } },
          },
          ['v ag_catalog.agtype'],
        );

        await this.knowledgeService.upsertNodeIndex(manager, {
          knowledgeId: patch.knowledgeId,
          nodeId: nodeOp.nodeId,
          elementLabel: nodeOp.elementLabel,
          name: nodeOp.name,
          normalizedName: normalizeTextKey(nodeOp.name),
          summary: nodeOp.summary,
          value: nodeOp.value,
          searchKeywords: nodeOp.searchKeywords,
          semanticTags: nodeOp.semanticTags,
          sourceRefs: mergedSourceRefs,
        });
      }

      for (const edgeOp of patch.edges) {
        const relLabel = toSafeAgeLabel(edgeOp.relationLabel, 'RELATED_TO');

        await this.knowledgeService.executeCypher(
          manager,
          graphName,
          `MATCH (s {nodeId: $sourceId}), (t {nodeId: $targetId})
           MERGE (s)-[r:${relLabel} {edgeId: $edgeId}]->(t)
           SET r.ontologyId = $ontologyId,
               r.relationLabel = $relationLabel,
               r.sourceId = $sourceId,
               r.targetId = $targetId,
               r.summary = $summary
           RETURN r`,
          {
            sourceId: edgeOp.sourceNodeId,
            targetId: edgeOp.targetNodeId,
            edgeId: edgeOp.edgeId,
            ontologyId: patch.ontologyId,
            relationLabel: edgeOp.relationLabel,
            summary: edgeOp.summary ?? '',
          },
          ['e ag_catalog.agtype'],
        );
      }

      for (const ctxOp of patch.contexts) {
        await this.knowledgeService.executeCypher(
          manager,
          graphName,
          `MERGE (c:Context {contextId: $contextId})
           SET c.ontologyId = $ontologyId,
               c.contextLabel = $contextLabel,
               c.summary = $summary
           RETURN c`,
          {
            contextId: ctxOp.contextId,
            ontologyId: patch.ontologyId,
            contextLabel: ctxOp.contextLabel,
            summary: ctxOp.summary ?? '',
          },
          ['c ag_catalog.agtype'],
        );

        for (const nodeId of ctxOp.nodeIds) {
          const relId = `${ctxOp.contextId}:${nodeId}`;
          await this.knowledgeService.executeCypher(
            manager,
            graphName,
            `MATCH (c:Context {contextId: $contextId}), (n {nodeId: $nodeId})
             MERGE (c)-[r:HAS_CONTEXT {relId: $relId}]->(n)
             SET r.name = $name,
                 r.sourceId = $contextId,
                 r.targetId = $nodeId
             RETURN r`,
            {
              contextId: ctxOp.contextId,
              nodeId,
              relId,
              name: ctxOp.contextLabel,
            },
            ['r ag_catalog.agtype'],
          );
        }
      }
    });

    this.logger.log(
      `Applied DiffPatch for import "${patch.importId}" into "${graphName}" ` +
        `(nodes=${patch.nodes.length}, edges=${patch.edges.length}, contexts=${patch.contexts.length})`,
    );
  }

  private async loadExistingSourceRefs(
    manager: EntityManager,
    knowledgeId: string,
    nodeIds: string[],
  ): Promise<Map<string, SourceRef[]>> {
    const map = new Map<string, SourceRef[]>();
    if (nodeIds.length === 0) {
      return map;
    }

    const rows = await manager.query<Array<{ node_id: string; source_refs: SourceRef[] | null }>>(
      `SELECT node_id, source_refs
       FROM public.knowledge_node_index
       WHERE knowledge_id = $1 AND node_id = ANY($2::text[])`,
      [knowledgeId, nodeIds],
    );

    for (const row of rows) {
      map.set(row.node_id, Array.isArray(row.source_refs) ? row.source_refs : []);
    }

    return map;
  }

  private mergeSourceRefs(existing: SourceRef[], incoming: SourceRef): SourceRef[] {
    const filtered = existing.filter((ref) => ref.importId !== incoming.importId);
    return [...filtered, incoming];
  }
}
