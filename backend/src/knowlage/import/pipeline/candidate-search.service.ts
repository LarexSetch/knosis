import { Injectable } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { normalizeTextKey } from '../../knowlage.service';
import type {
  IndexedKnowledgeNode,
  SourceRef,
  StagingVertex,
} from './pipeline.types';

export type MatchClassification = 'NO_MATCH' | 'EXACT_MATCH' | 'GRAY_ZONE';

export interface CandidateClassification {
  classification: MatchClassification;
  bestCandidate?: IndexedKnowledgeNode;
  candidates: IndexedKnowledgeNode[];
}

interface CandidateRow {
  knowledge_id: string;
  node_id: string;
  element_label: string;
  name: string;
  normalized_name: string;
  summary: string;
  value: string;
  search_keywords: string[] | null;
  semantic_tags: string[] | null;
  source_refs: SourceRef[] | null;
  score: string | number;
}

/**
 * Computes normalized token Jaccard similarity between two text strings.
 */
export function computeTextSimilarity(a: string, b: string): number {
  const normA = normalizeTextKey(a);
  const normB = normalizeTextKey(b);
  if (!normA && !normB) {
    return 1;
  }
  if (!normA || !normB) {
    return 0;
  }
  if (normA === normB) {
    return 1;
  }

  const tokensA = new Set(normA.split(' ').filter((t) => t.length >= 2));
  const tokensB = new Set(normB.split(' ').filter((t) => t.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection += 1;
    }
  }

  const union = tokensA.size + tokensB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Classifies a staging vertex against candidate nodes retrieved from the knowledge base.
 */
export function classifyCandidateMatch(
  vertex: StagingVertex,
  candidates: IndexedKnowledgeNode[],
): CandidateClassification {
  if (candidates.length === 0) {
    return { classification: 'NO_MATCH', candidates: [] };
  }

  const best = candidates[0];
  if (best.score < 0.2) {
    return { classification: 'NO_MATCH', candidates };
  }

  const sameLabel = best.elementLabel === vertex.elementLabel;
  const exactName = best.normalizedName === vertex.normalizedName;
  const textSim = computeTextSimilarity(vertex.summary, best.summary);

  if (sameLabel && exactName && textSim >= 0.85) {
    return {
      classification: 'EXACT_MATCH',
      bestCandidate: best,
      candidates,
    };
  }

  return {
    classification: 'GRAY_ZONE',
    bestCandidate: best,
    candidates,
  };
}

/**
 * Performs hybrid candidate retrieval against `public.knowledge_node_index`
 * combining pg_trgm similarity, GIN keyword/tag overlap, and PostgreSQL FTS.
 */
@Injectable()
export class CandidateSearchService {
  constructor(
    @InjectEntityManager()
    private readonly entityManager: EntityManager,
  ) {}

  async findCandidates(
    knowledgeId: string,
    vertex: StagingVertex,
    limit = 5,
  ): Promise<IndexedKnowledgeNode[]> {
    const keywords = Array.from(
      new Set([
        ...vertex.searchKeywords,
        ...vertex.normalizedName.split(' ').filter((t) => t.length >= 2),
      ]),
    );
    const tags = Array.from(new Set(vertex.semanticTags));
    const ftsQuery = [vertex.name, ...keywords.slice(0, 6)].join(' ').trim();

    const rows = await this.entityManager.query<CandidateRow[]>(
      `WITH query_ctx AS (
         SELECT
           $2::text AS q_label,
           $3::text AS q_norm_name,
           $4::text[] AS q_keywords,
           $5::text[] AS q_tags,
           (plainto_tsquery('russian', $6) || plainto_tsquery('simple', $6)) AS q_ts
       )
       SELECT
         kni.knowledge_id,
         kni.node_id,
         kni.element_label,
         kni.name,
         kni.normalized_name,
         kni.summary,
         kni.value,
         kni.search_keywords,
         kni.semantic_tags,
         kni.source_refs,
         (
           CASE WHEN kni.normalized_name = qc.q_norm_name THEN 0.45 ELSE 0.0 END
           + CASE WHEN kni.element_label = qc.q_label THEN 0.15 ELSE 0.0 END
           + (0.30 * COALESCE(similarity(kni.normalized_name, qc.q_norm_name), 0))
           + (0.20 * LEAST(1.0, COALESCE(array_length(ARRAY(SELECT unnest(kni.search_keywords) INTERSECT SELECT unnest(qc.q_keywords)), 1), 0)::float / GREATEST(1, COALESCE(array_length(qc.q_keywords, 1), 1))))
           + (0.10 * LEAST(1.0, COALESCE(array_length(ARRAY(SELECT unnest(kni.semantic_tags) INTERSECT SELECT unnest(qc.q_tags)), 1), 0)::float / GREATEST(1, COALESCE(array_length(qc.q_tags, 1), 1))))
           + (0.15 * LEAST(1.0, COALESCE(ts_rank_cd(kni.fts_vector, qc.q_ts), 0)))
         ) AS score
       FROM public.knowledge_node_index kni
       CROSS JOIN query_ctx qc
       WHERE kni.knowledge_id = $1
         AND (
           kni.normalized_name = qc.q_norm_name
           OR similarity(kni.normalized_name, qc.q_norm_name) >= 0.25
           OR (COALESCE(array_length(qc.q_keywords, 1), 0) > 0 AND kni.search_keywords && qc.q_keywords)
           OR (COALESCE(array_length(qc.q_tags, 1), 0) > 0 AND kni.semantic_tags && qc.q_tags)
           OR kni.fts_vector @@ qc.q_ts
         )
       ORDER BY score DESC
       LIMIT $7`,
      [
        knowledgeId,
        vertex.elementLabel,
        vertex.normalizedName,
        keywords,
        tags,
        ftsQuery || vertex.name,
        limit,
      ],
    );

    return rows.map((row) => ({
      knowledgeId: row.knowledge_id,
      nodeId: row.node_id,
      elementLabel: row.element_label,
      name: row.name,
      normalizedName: row.normalized_name,
      summary: row.summary,
      value: row.value,
      searchKeywords: row.search_keywords ?? [],
      semanticTags: row.semantic_tags ?? [],
      sourceRefs: Array.isArray(row.source_refs) ? row.source_refs : [],
      score: Number(row.score ?? 0),
    }));
  }
}
