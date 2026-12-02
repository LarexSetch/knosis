import { Injectable, Logger } from '@nestjs/common';
import { LlmClientService } from './llm-client.service';
import type { StagingEdge, StagingGraph, StagingVertex } from './pipeline.types';

interface SummarizeNodeResponse {
  summary?: unknown;
  search_keywords?: unknown;
  semantic_tags?: unknown;
}

/**
 * Finalizes the in-memory Staging Graph by running one summarization pass over vertices
 * and multi-fact edges so early facts in long documents are preserved without truncation.
 */
@Injectable()
export class StagingSummarizerService {
  private readonly logger = new Logger(StagingSummarizerService.name);

  constructor(private readonly llmClient: LlmClientService) {}

  async summarizeGraph(
    graph: StagingGraph,
    onVertexSummarized?: (done: number, total: number, vertexKey: string) => Promise<void> | void,
    alreadySummarizedKeys?: Set<string>,
  ): Promise<void> {
    const vertices = Array.from(graph.vertices.values());
    const total = vertices.length;

    for (let i = 0; i < vertices.length; i += 1) {
      const vertex = vertices[i];
      if (!alreadySummarizedKeys?.has(vertex.key)) {
        await this.summarizeVertex(vertex);
      }
      if (onVertexSummarized) {
        await onVertexSummarized(i + 1, total, vertex.key);
      }
    }

    for (const edge of graph.edges.values()) {
      this.summarizeEdge(edge);
    }
  }

  private async summarizeVertex(vertex: StagingVertex): Promise<void> {
    if (vertex.rawFacts.length === 0) {
      vertex.summary = vertex.name;
      this.ensureDefaultKeywords(vertex);
      return;
    }

    if (vertex.rawFacts.length === 1) {
      vertex.summary = vertex.rawFacts[0].text;
      this.ensureDefaultKeywords(vertex);
      return;
    }

    const factsText = vertex.rawFacts
      .map((f, idx) => `${idx + 1}. [чанк ${f.chunkIndex + 1}] ${f.text}`)
      .join('\n');

    try {
      const response = await this.llmClient.completeJson<SummarizeNodeResponse>(
        [
          'Ты — редактор базы знаний. Объедини разрозненные факты об одной сущности в единое связное, непротиворечивое описание без потери важных деталей.',
          'Верни JSON:',
          '{',
          '  "summary": "Единое чистовое описание сущности",',
          '  "search_keywords": ["лемма в им. падеже ед. ч. в нижнем регистре"],',
          '  "semantic_tags": ["смысловой_тег"]',
          '}',
        ].join('\n'),
        [
          `Сущность: ${vertex.name} (тип: ${vertex.elementLabel})`,
          vertex.aliases.length > 0 ? `Алиасы: ${vertex.aliases.join(', ')}` : '',
          `Текущие ключевые слова: ${vertex.searchKeywords.join(', ')}`,
          `Текущие теги: ${vertex.semanticTags.join(', ')}`,
          '',
          'Накопленные факты:',
          factsText,
        ]
          .filter(Boolean)
          .join('\n'),
      );

      const summary =
        typeof response.summary === 'string' && response.summary.trim()
          ? response.summary.trim()
          : vertex.rawFacts.map((f) => f.text).join(' ');

      vertex.summary = summary;
      this.mergeKeywords(vertex, response.search_keywords, response.semantic_tags);
    } catch (error) {
      this.logger.warn(
        `LLM summarization failed for "${vertex.name}", falling back to concatenation: ${(error as Error).message}`,
      );
      vertex.summary = vertex.rawFacts.map((f) => f.text).join(' ');
    }

    this.ensureDefaultKeywords(vertex);
  }

  private summarizeEdge(edge: StagingEdge): void {
    if (edge.rawFacts.length === 0) {
      edge.summary = '';
      return;
    }
    edge.summary = edge.rawFacts.map((f) => f.text).join(' | ');
  }

  private mergeKeywords(
    vertex: StagingVertex,
    keywordsRaw: unknown,
    tagsRaw: unknown,
  ): void {
    if (Array.isArray(keywordsRaw)) {
      for (const item of keywordsRaw) {
        if (typeof item === 'string') {
          const clean = item.trim().toLowerCase().replace(/ё/g, 'е');
          if (clean && !vertex.searchKeywords.includes(clean)) {
            vertex.searchKeywords.push(clean);
          }
        }
      }
    }

    if (Array.isArray(tagsRaw)) {
      for (const item of tagsRaw) {
        if (typeof item === 'string') {
          const clean = item.trim().toLowerCase().replace(/ё/g, 'е');
          if (clean && !vertex.semanticTags.includes(clean)) {
            vertex.semanticTags.push(clean);
          }
        }
      }
    }
  }

  private ensureDefaultKeywords(vertex: StagingVertex): void {
    const nameTokens = vertex.normalizedName.split(' ').filter((t) => t.length >= 2);
    for (const token of nameTokens) {
      if (!vertex.searchKeywords.includes(token)) {
        vertex.searchKeywords.push(token);
      }
    }
  }
}
