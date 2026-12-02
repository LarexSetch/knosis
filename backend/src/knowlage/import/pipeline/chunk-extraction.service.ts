import { Injectable } from '@nestjs/common';
import type { Document as OntologyDocument } from '../../../ontology/dto/ontology.dto';
import { LlmClientService, type LlmJsonCallOptions } from './llm-client.service';
import type { DocumentChunk, ExtractedChunkData } from './pipeline.types';

interface RawExtractionResponse {
  vertices?: Array<{
    name?: unknown;
    elementLabel?: unknown;
    fact_text?: unknown;
    search_keywords?: unknown;
    semantic_tags?: unknown;
    aliases?: unknown;
  }>;
  edges?: Array<{
    sourceName?: unknown;
    sourceElementLabel?: unknown;
    targetName?: unknown;
    targetElementLabel?: unknown;
    relationLabel?: unknown;
    fact_text?: unknown;
  }>;
  contexts?: Array<{
    contextLabel?: unknown;
    summary?: unknown;
    vertexNames?: unknown;
  }>;
}

/**
 * Extracts structured vertices, directed edges, and contexts from a single document chunk
 * strictly guided by the target ontology using a local LLM (Qwen 2.5).
 */
@Injectable()
export class ChunkExtractionService {
  constructor(private readonly llmClient: LlmClientService) {}

  async extractFromChunk(
    chunk: DocumentChunk,
    ontology: OntologyDocument,
    options?: LlmJsonCallOptions,
  ): Promise<ExtractedChunkData> {
    const systemPrompt = this.buildSystemPrompt(ontology);
    const userPrompt = this.buildUserPrompt(chunk);

    const raw = await this.llmClient.completeJson<RawExtractionResponse>(
      systemPrompt,
      userPrompt,
      options,
    );

    return this.sanitizeExtraction(raw);
  }

  buildSystemPrompt(ontology: OntologyDocument): string {
    const elementsDesc = (ontology.elements ?? [])
      .map((e) => `- ${e.label} (${e.name}): ${e.summary || 'сущность'}`)
      .join('\n');

    const relationsDesc = (ontology.relations ?? [])
      .map(
        (r) =>
          `- ${r.label} (${r.name}): ${r.sourceElementLabel} -> ${r.targetElementLabel}` +
          (r.summary ? ` — ${r.summary}` : ''),
      )
      .join('\n');

    const contextsDesc = (ontology.contexts ?? [])
      .map((c) => `- ${c.label} (${c.name}): ${c.summary || 'контекст'}`)
      .join('\n');

    return [
      'Ты — точный экстрактор графа знаний. Извлекай сущности, связи и контексты из фрагмента текста строго по заданной онтологии.',
      '',
      'Допустимые типы вершин (elementLabel):',
      elementsDesc || '- (нет ограничений)',
      '',
      'Допустимые типы направленных связей (relationLabel):',
      relationsDesc || '- (связи не заданы)',
      '',
      'Допустимые контексты (contextLabel):',
      contextsDesc || '- (контексты не заданы)',
      '',
      'Требования к формату JSON:',
      '{',
      '  "vertices": [',
      '    {',
      '      "name": "Каноническое имя сущности",',
      '      "elementLabel": "Точный label из онтологии",',
      '      "fact_text": "Конкретный факт/описание сущности из этого фрагмента",',
      '      "search_keywords": ["лемма в им. падеже ед. ч. в нижнем регистре"],',
      '      "semantic_tags": ["смысловой_тег"],',
      '      "aliases": ["Альтернативное упоминание или аббревиатура"]',
      '    }',
      '  ],',
      '  "edges": [',
      '    {',
      '      "sourceName": "Имя исходной сущности",',
      '      "sourceElementLabel": "elementLabel источника",',
      '      "targetName": "Имя целевой сущности",',
      '      "targetElementLabel": "elementLabel цели",',
      '      "relationLabel": "Точный relationLabel из онтологии",',
      '      "fact_text": "Краткое обоснование связи из текста"',
      '    }',
      '  ],',
      '  "contexts": [',
      '    {',
      '      "contextLabel": "Точный contextLabel из онтологии",',
      '      "summary": "Краткое описание контекста",',
      '      "vertexNames": ["Имя сущности"]',
      '    }',
      '  ]',
      '}',
      '',
      'Правила:',
      '1. Используй только реально присутствующие в тексте факты, ничего не выдумывай.',
      '2. Для search_keywords приводи слова к именительному падежу, единственному числу и нижнему регистру.',
      '3. Возвращай только валидный, компактный JSON без пояснений, комментариев, висячих запятых и лишних отступов; экранируй все внутренние кавычки.',
    ].join('\n');
  }

  buildUserPrompt(chunk: DocumentChunk): string {
    const heading =
      chunk.headingPath.length > 0
        ? `Раздел: ${chunk.headingPath.join(' / ')}\n\n`
        : '';
    return `${heading}Фрагмент #${chunk.index + 1}:\n"""\n${chunk.text}\n"""`;
  }

  sanitizeExtraction(raw: RawExtractionResponse | null | undefined): ExtractedChunkData {
    const vertices = Array.isArray(raw?.vertices)
      ? raw.vertices
          .map((v) => ({
            name: this.asString(v?.name),
            elementLabel: this.asString(v?.elementLabel),
            fact_text: this.asString(v?.fact_text),
            search_keywords: this.asStringArray(v?.search_keywords),
            semantic_tags: this.asStringArray(v?.semantic_tags),
            aliases: this.asStringArray(v?.aliases),
          }))
          .filter((v) => v.name.length > 0 && v.elementLabel.length > 0)
      : [];

    const edges = Array.isArray(raw?.edges)
      ? raw.edges
          .map((e) => ({
            sourceName: this.asString(e?.sourceName),
            sourceElementLabel: this.asString(e?.sourceElementLabel),
            targetName: this.asString(e?.targetName),
            targetElementLabel: this.asString(e?.targetElementLabel),
            relationLabel: this.asString(e?.relationLabel),
            fact_text: this.asString(e?.fact_text),
          }))
          .filter(
            (e) =>
              e.sourceName.length > 0
              && e.targetName.length > 0
              && e.relationLabel.length > 0,
          )
      : [];

    const contexts = Array.isArray(raw?.contexts)
      ? raw.contexts
          .map((c) => ({
            contextLabel: this.asString(c?.contextLabel),
            summary: this.asString(c?.summary),
            vertexNames: this.asStringArray(c?.vertexNames),
          }))
          .filter((c) => c.contextLabel.length > 0)
      : [];

    return { vertices, edges, contexts };
  }

  private asString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
  }

  private asStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
}
