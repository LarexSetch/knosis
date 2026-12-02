import { Injectable } from '@nestjs/common';
import type { Document as OntologyDocument } from '../../../ontology/dto/ontology.dto';
import { normalizeTextKey } from '../../knowlage.service';
import type {
  ExtractedChunkData,
  StagingContext,
  StagingEdge,
  StagingGraph,
  StagingVertex,
} from './pipeline.types';

/**
 * Builds and mutates an isolated in-memory Staging Graph during document extraction.
 * Implements APPEND semantics so facts discovered across multiple chunks accumulate without overwriting.
 */
@Injectable()
export class StagingGraphBuilder {
  createGraph(): StagingGraph {
    return {
      vertices: new Map(),
      edges: new Map(),
      contexts: new Map(),
      aliasIndex: new Map(),
    };
  }

  appendChunkData(
    graph: StagingGraph,
    ontology: OntologyDocument,
    chunkIndex: number,
    headingPath: string[],
    data: ExtractedChunkData,
  ): void {
    const elementMap = this.buildElementLookup(ontology);
    const relationMap = this.buildRelationLookup(ontology);
    const contextMap = this.buildContextLookup(ontology);

    for (const rawVertex of data.vertices) {
      const elementLabel = this.resolveLabel(rawVertex.elementLabel, elementMap);
      const name = rawVertex.name.trim();
      if (!elementLabel || !name) {
        continue;
      }

      this.upsertStagingVertex(graph, {
        name,
        elementLabel,
        factText: rawVertex.fact_text?.trim() ?? '',
        keywords: rawVertex.search_keywords ?? [],
        semanticTags: rawVertex.semantic_tags ?? [],
        aliases: rawVertex.aliases ?? [],
        chunkIndex,
        headingPath,
      });
    }

    for (const rawEdge of data.edges) {
      const sourceElement = this.resolveLabel(rawEdge.sourceElementLabel, elementMap);
      const targetElement = this.resolveLabel(rawEdge.targetElementLabel, elementMap);
      const relationDef = this.resolveRelation(
        rawEdge.relationLabel,
        sourceElement,
        targetElement,
        relationMap,
      );

      if (!sourceElement || !targetElement || !relationDef) {
        continue;
      }

      const sourceName = rawEdge.sourceName.trim();
      const targetName = rawEdge.targetName.trim();
      if (!sourceName || !targetName) {
        continue;
      }

      const sourceVertex = this.upsertStagingVertex(graph, {
        name: sourceName,
        elementLabel: sourceElement,
        factText: '',
        keywords: [],
        semanticTags: [],
        aliases: [],
        chunkIndex,
        headingPath,
      });

      const targetVertex = this.upsertStagingVertex(graph, {
        name: targetName,
        elementLabel: targetElement,
        factText: '',
        keywords: [],
        semanticTags: [],
        aliases: [],
        chunkIndex,
        headingPath,
      });

      const edgeKey = `${sourceVertex.key}->${relationDef.label}->${targetVertex.key}`;
      let edge = graph.edges.get(edgeKey);
      if (!edge) {
        edge = {
          key: edgeKey,
          sourceKey: sourceVertex.key,
          targetKey: targetVertex.key,
          relationLabel: relationDef.label,
          rawFacts: [],
          summary: '',
          sourceChunks: [],
        };
        graph.edges.set(edgeKey, edge);
      }

      if (!edge.sourceChunks.includes(chunkIndex)) {
        edge.sourceChunks.push(chunkIndex);
      }

      const edgeFact = rawEdge.fact_text?.trim();
      if (edgeFact && !edge.rawFacts.some((f) => f.text === edgeFact)) {
        edge.rawFacts.push({ chunkIndex, text: edgeFact, headingPath });
      }
    }

    for (const rawCtx of data.contexts) {
      const contextLabel = this.resolveLabel(rawCtx.contextLabel, contextMap);
      if (!contextLabel) {
        continue;
      }

      const ctxKey = contextLabel;
      let ctx = graph.contexts.get(ctxKey);
      if (!ctx) {
        ctx = {
          key: ctxKey,
          contextLabel,
          summary: rawCtx.summary?.trim() ?? '',
          vertexKeys: [],
        };
        graph.contexts.set(ctxKey, ctx);
      } else if (rawCtx.summary?.trim() && !ctx.summary.includes(rawCtx.summary.trim())) {
        ctx.summary = ctx.summary ? `${ctx.summary}\n${rawCtx.summary.trim()}` : rawCtx.summary.trim();
      }

      for (const vName of rawCtx.vertexNames ?? []) {
        const normalized = normalizeTextKey(vName);
        if (!normalized) {
          continue;
        }
        const matched = this.findVertexByName(graph, normalized);
        if (matched && !ctx.vertexKeys.includes(matched.key)) {
          ctx.vertexKeys.push(matched.key);
        }
      }
    }
  }

  private upsertStagingVertex(
    graph: StagingGraph,
    input: {
      name: string;
      elementLabel: string;
      factText: string;
      keywords: string[];
      semanticTags: string[];
      aliases: string[];
      chunkIndex: number;
      headingPath: string[];
    },
  ): StagingVertex {
    const normalizedName = normalizeTextKey(input.name);
    const canonicalKey = `${input.elementLabel}::${normalizedName}`;

    // Check canonical key or alias index for intra-document deduplication
    const aliasCandidateKeys = [
      canonicalKey,
      ...input.aliases
        .map((a) => normalizeTextKey(a))
        .filter(Boolean)
        .map((normAlias) => `${input.elementLabel}::${normAlias}`),
    ];

    let resolvedKey = canonicalKey;
    for (const candidate of aliasCandidateKeys) {
      const mapped = graph.aliasIndex.get(candidate);
      if (mapped && graph.vertices.has(mapped)) {
        resolvedKey = mapped;
        break;
      }
    }

    let vertex = graph.vertices.get(resolvedKey);
    if (!vertex) {
      vertex = {
        key: resolvedKey,
        name: input.name,
        normalizedName,
        elementLabel: input.elementLabel,
        aliases: [],
        rawFacts: [],
        summary: '',
        searchKeywords: [],
        semanticTags: [],
        sourceChunks: [],
      };
      graph.vertices.set(resolvedKey, vertex);
    }

    graph.aliasIndex.set(canonicalKey, resolvedKey);
    for (const alias of input.aliases) {
      const cleanAlias = alias.trim();
      const normAlias = normalizeTextKey(cleanAlias);
      if (!cleanAlias || !normAlias) {
        continue;
      }
      if (!vertex.aliases.includes(cleanAlias) && normAlias !== vertex.normalizedName) {
        vertex.aliases.push(cleanAlias);
      }
      graph.aliasIndex.set(`${input.elementLabel}::${normAlias}`, resolvedKey);
    }

    if (input.factText && !vertex.rawFacts.some((f) => f.text === input.factText)) {
      vertex.rawFacts.push({
        chunkIndex: input.chunkIndex,
        text: input.factText,
        headingPath: input.headingPath,
      });
    }

    this.mergeNormalizedTokens(vertex.searchKeywords, input.keywords);
    this.mergeNormalizedTokens(vertex.semanticTags, input.semanticTags);

    if (!vertex.sourceChunks.includes(input.chunkIndex)) {
      vertex.sourceChunks.push(input.chunkIndex);
    }

    return vertex;
  }

  private mergeNormalizedTokens(target: string[], incoming: string[]): void {
    for (const raw of incoming) {
      const clean = raw.trim().toLowerCase().replace(/ё/g, 'е');
      if (clean && !target.includes(clean)) {
        target.push(clean);
      }
    }
  }

  private findVertexByName(graph: StagingGraph, normalizedName: string): StagingVertex | undefined {
    for (const vertex of graph.vertices.values()) {
      if (
        vertex.normalizedName === normalizedName
        || vertex.aliases.some((a) => normalizeTextKey(a) === normalizedName)
      ) {
        return vertex;
      }
    }
    return undefined;
  }

  private buildElementLookup(ontology: OntologyDocument): Map<string, string> {
    const map = new Map<string, string>();
    for (const el of ontology.elements ?? []) {
      map.set(el.label.toLowerCase(), el.label);
      map.set(el.name.toLowerCase(), el.label);
    }
    return map;
  }

  private buildContextLookup(ontology: OntologyDocument): Map<string, string> {
    const map = new Map<string, string>();
    for (const ctx of ontology.contexts ?? []) {
      map.set(ctx.label.toLowerCase(), ctx.label);
      map.set(ctx.name.toLowerCase(), ctx.label);
    }
    return map;
  }

  private buildRelationLookup(ontology: OntologyDocument) {
    return ontology.relations ?? [];
  }

  private resolveLabel(raw: string | undefined, lookup: Map<string, string>): string | null {
    if (!raw) {
      return null;
    }
    return lookup.get(raw.trim().toLowerCase()) ?? null;
  }

  private resolveRelation(
    rawLabel: string | undefined,
    sourceElement: string | null,
    targetElement: string | null,
    relations: OntologyDocument['relations'],
  ) {
    if (!rawLabel || !sourceElement || !targetElement) {
      return null;
    }
    const needle = rawLabel.trim().toLowerCase();
    return (
      relations.find(
        (r) =>
          (r.label.toLowerCase() === needle || r.name.toLowerCase() === needle)
          && r.sourceElementLabel === sourceElement
          && r.targetElementLabel === targetElement,
      ) ?? null
    );
  }
}
