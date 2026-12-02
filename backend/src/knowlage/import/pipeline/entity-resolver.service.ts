import { Injectable, Logger } from '@nestjs/common';
import { classifyCandidateMatch } from './candidate-search.service';
import { LlmClientService } from './llm-client.service';
import type {
  IndexedKnowledgeNode,
  ResolutionAction,
  StagingVertex,
  VertexResolutionResult,
} from './pipeline.types';

interface RawResolutionResponse {
  action?: unknown;
  targetNodeId?: unknown;
  mergedName?: unknown;
  mergedSummary?: unknown;
  mergedKeywords?: unknown;
  mergedTags?: unknown;
  confidence?: unknown;
  hasConflict?: unknown;
  conflictReason?: unknown;
  reason?: unknown;
}

/**
 * Resolves staging vertices against existing knowledge base candidates.
 * Gray-zone candidates are compared pairwise via local LLM to decide MERGE / REPLACE / SPLIT.
 */
@Injectable()
export class EntityResolverService {
  private readonly logger = new Logger(EntityResolverService.name);

  constructor(private readonly llmClient: LlmClientService) {}

  async resolveVertex(
    vertex: StagingVertex,
    candidates: IndexedKnowledgeNode[],
  ): Promise<VertexResolutionResult> {
    const { classification, bestCandidate } = classifyCandidateMatch(vertex, candidates);

    if (classification === 'NO_MATCH' || !bestCandidate) {
      return {
        stagingKey: vertex.key,
        action: 'CREATE',
        mergedName: vertex.name,
        mergedSummary: vertex.summary,
        mergedKeywords: vertex.searchKeywords,
        mergedTags: vertex.semanticTags,
        confidence: 1,
        hasConflict: false,
        reason: 'Совпадений в основной БЗ не найдено',
      };
    }

    if (classification === 'EXACT_MATCH') {
      return {
        stagingKey: vertex.key,
        action: 'TOUCH',
        targetNodeId: bestCandidate.nodeId,
        targetNodeName: bestCandidate.name,
        mergedName: bestCandidate.name,
        mergedSummary: bestCandidate.summary,
        mergedKeywords: this.mergeTokens(bestCandidate.searchKeywords, vertex.searchKeywords),
        mergedTags: this.mergeTokens(bestCandidate.semanticTags, vertex.semanticTags),
        confidence: 1,
        hasConflict: false,
        reason: 'Полное совпадение сущности, обновляется только ссылка на источник',
      };
    }

    return this.resolveGrayZoneWithLlm(vertex, candidates);
  }

  private async resolveGrayZoneWithLlm(
    vertex: StagingVertex,
    candidates: IndexedKnowledgeNode[],
  ): Promise<VertexResolutionResult> {
    const topCandidates = candidates.slice(0, 3);
    const candidatesBlock = topCandidates
      .map(
        (c, idx) =>
          [
            `Кандидат #${idx + 1}:`,
            `- nodeId: ${c.nodeId}`,
            `- name: ${c.name}`,
            `- elementLabel: ${c.elementLabel}`,
            `- score: ${c.score.toFixed(3)}`,
            `- summary: ${c.summary || '(пусто)'}`,
            `- keywords: ${c.searchKeywords.join(', ')}`,
          ].join('\n'),
      )
      .join('\n\n');

    try {
      const response = await this.llmClient.completeJson<RawResolutionResponse>(
        [
          'Ты — текстовый резолвер графа знаний. Сравни новую сущность из документа с кандидатами из существующей базы знаний.',
          'Выбери одно действие:',
          '- "MERGE": это та же сущность, нужно объединить/дополнить описание из БЗ и документа.',
          '- "REPLACE": это та же сущность, но описание из документа полностью заменяет устаревшее описание в БЗ.',
          '- "SPLIT": это разные сущности несмотря на похожесть, нужно создать отдельную сущность.',
          '',
          'Верни строго валидный JSON:',
          '{',
          '  "action": "MERGE | REPLACE | SPLIT",',
          '  "targetNodeId": "nodeId выбранного кандидата (обязательно для MERGE/REPLACE, null для SPLIT)",',
          '  "mergedName": "Итоговое имя сущности",',
          '  "mergedSummary": "Итоговое чистовое описание",',
          '  "mergedKeywords": ["лемма"],',
          '  "mergedTags": ["тег"],',
          '  "confidence": 0.0,',
          '  "hasConflict": false,',
          '  "conflictReason": "Причина противоречия, если факты противоречат друг другу",',
          '  "reason": "Краткое обоснование решения"',
          '}',
        ].join('\n'),
        [
          'Новая сущность из документа:',
          `- name: ${vertex.name}`,
          `- elementLabel: ${vertex.elementLabel}`,
          `- aliases: ${vertex.aliases.join(', ') || '(нет)'}`,
          `- summary: ${vertex.summary}`,
          `- keywords: ${vertex.searchKeywords.join(', ')}`,
          `- tags: ${vertex.semanticTags.join(', ')}`,
          '',
          'Кандидаты из БЗ:',
          candidatesBlock,
        ].join('\n'),
      );

      return this.normalizeResolutionResponse(vertex, topCandidates, response);
    } catch (error) {
      this.logger.warn(
        `LLM resolution failed for "${vertex.name}", applying deterministic fallback: ${(error as Error).message}`,
      );
      return this.fallbackResolution(vertex, topCandidates[0]);
    }
  }

  normalizeResolutionResponse(
    vertex: StagingVertex,
    candidates: IndexedKnowledgeNode[],
    raw: RawResolutionResponse,
  ): VertexResolutionResult {
    const rawAction = typeof raw.action === 'string' ? raw.action.trim().toUpperCase() : 'SPLIT';
    const action: ResolutionAction =
      rawAction === 'MERGE' || rawAction === 'REPLACE' || rawAction === 'SPLIT'
        ? rawAction
        : 'SPLIT';

    const targetId = typeof raw.targetNodeId === 'string' ? raw.targetNodeId.trim() : '';
    const matchedCandidate =
      candidates.find((c) => c.nodeId === targetId) ?? candidates[0];

    if (action === 'SPLIT' || !matchedCandidate) {
      return {
        stagingKey: vertex.key,
        action: 'CREATE',
        mergedName:
          typeof raw.mergedName === 'string' && raw.mergedName.trim()
            ? raw.mergedName.trim()
            : vertex.name,
        mergedSummary:
          typeof raw.mergedSummary === 'string' && raw.mergedSummary.trim()
            ? raw.mergedSummary.trim()
            : vertex.summary,
        mergedKeywords: this.mergeTokens(
          vertex.searchKeywords,
          this.asStringArray(raw.mergedKeywords),
        ),
        mergedTags: this.mergeTokens(vertex.semanticTags, this.asStringArray(raw.mergedTags)),
        confidence: this.asConfidence(raw.confidence, 0.7),
        hasConflict: Boolean(raw.hasConflict),
        conflictReason:
          typeof raw.conflictReason === 'string' ? raw.conflictReason.trim() : undefined,
        reason: typeof raw.reason === 'string' ? raw.reason.trim() : 'Выделена отдельная сущность',
      };
    }

    const fallbackSummary =
      action === 'REPLACE'
        ? vertex.summary
        : this.combineSummaries(matchedCandidate.summary, vertex.summary);

    return {
      stagingKey: vertex.key,
      action,
      targetNodeId: matchedCandidate.nodeId,
      targetNodeName: matchedCandidate.name,
      mergedName:
        typeof raw.mergedName === 'string' && raw.mergedName.trim()
          ? raw.mergedName.trim()
          : matchedCandidate.name,
      mergedSummary:
        typeof raw.mergedSummary === 'string' && raw.mergedSummary.trim()
          ? raw.mergedSummary.trim()
          : fallbackSummary,
      mergedKeywords: this.mergeTokens(
        matchedCandidate.searchKeywords,
        vertex.searchKeywords,
        this.asStringArray(raw.mergedKeywords),
      ),
      mergedTags: this.mergeTokens(
        matchedCandidate.semanticTags,
        vertex.semanticTags,
        this.asStringArray(raw.mergedTags),
      ),
      confidence: this.asConfidence(raw.confidence, 0.8),
      hasConflict: Boolean(raw.hasConflict),
      conflictReason:
        typeof raw.conflictReason === 'string' ? raw.conflictReason.trim() : undefined,
      reason: typeof raw.reason === 'string' ? raw.reason.trim() : undefined,
    };
  }

  private fallbackResolution(
    vertex: StagingVertex,
    candidate: IndexedKnowledgeNode,
  ): VertexResolutionResult {
    if (
      candidate.elementLabel === vertex.elementLabel
      && candidate.normalizedName === vertex.normalizedName
    ) {
      return {
        stagingKey: vertex.key,
        action: 'MERGE',
        targetNodeId: candidate.nodeId,
        targetNodeName: candidate.name,
        mergedName: candidate.name,
        mergedSummary: this.combineSummaries(candidate.summary, vertex.summary),
        mergedKeywords: this.mergeTokens(candidate.searchKeywords, vertex.searchKeywords),
        mergedTags: this.mergeTokens(candidate.semanticTags, vertex.semanticTags),
        confidence: 0.65,
        hasConflict: false,
        reason: 'Авто-слияние по совпадению канонического имени (fallback)',
      };
    }

    return {
      stagingKey: vertex.key,
      action: 'CREATE',
      mergedName: vertex.name,
      mergedSummary: vertex.summary,
      mergedKeywords: vertex.searchKeywords,
      mergedTags: vertex.semanticTags,
      confidence: 0.6,
      hasConflict: false,
      reason: 'Создание отдельной сущности (fallback)',
    };
  }

  private combineSummaries(existing: string, incoming: string): string {
    const cleanExisting = existing.trim();
    const cleanIncoming = incoming.trim();
    if (!cleanExisting) {
      return cleanIncoming;
    }
    if (!cleanIncoming || cleanExisting.includes(cleanIncoming)) {
      return cleanExisting;
    }
    return `${cleanExisting}\n${cleanIncoming}`;
  }

  private mergeTokens(...groups: string[][]): string[] {
    const result: string[] = [];
    for (const group of groups) {
      for (const item of group) {
        const clean = item.trim().toLowerCase().replace(/ё/g, 'е');
        if (clean && !result.includes(clean)) {
          result.push(clean);
        }
      }
    }
    return result;
  }

  private asStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }
    return value.filter((v): v is string => typeof v === 'string');
  }

  private asConfidence(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.max(0, Math.min(1, value));
    }
    return fallback;
  }
}
