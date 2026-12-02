import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Document as OntologyDocument } from '../../../ontology/dto/ontology.dto';
import {
  normalizeTextKey,
  parseAgType,
  toSafeAgeLabel,
} from '../../knowlage.service';
import {
  classifyCandidateMatch,
  computeTextSimilarity,
} from './candidate-search.service';
import { ChunkExtractionService } from './chunk-extraction.service';
import { DiffPatchBuilder } from './diff-patch.builder';
import { DocumentChunkerService, estimateTokens } from './document-chunker.service';
import { EntityResolverService } from './entity-resolver.service';
import { LlmClientService, parseLlmJson } from './llm-client.service';
import type {
  IndexedKnowledgeNode,
  StagingVertex,
  VertexResolutionResult,
} from './pipeline.types';
import { StagingGraphBuilder } from './staging-graph.builder';
import { StagingSummarizerService } from './staging-summarizer.service';

const sampleOntology: OntologyDocument = {
  elements: [
    {
      label: 'Person',
      name: 'Персона',
      summary: 'Физическое лицо',
      meta: { color: '#fff', position: { x: 0, y: 0 } },
      associations: [],
    },
    {
      label: 'System',
      name: 'Система',
      summary: 'Программная или техническая система',
      meta: { color: '#fff', position: { x: 0, y: 0 } },
      associations: [],
    },
  ],
  relations: [
    {
      label: 'DEVELOPS',
      name: 'Разрабатывает',
      summary: 'Участие персоны в разработке системы',
      sourceElementLabel: 'Person',
      targetElementLabel: 'System',
    },
  ],
  contexts: [
    {
      label: 'Architecture',
      name: 'Архитектура',
      summary: 'Архитектурный контекст',
    },
  ],
};

describe('DocumentChunkerService', () => {
  const chunker = new DocumentChunkerService();

  it('returns empty array for empty document', () => {
    assert.deepEqual(chunker.chunk('   \n\n  '), []);
  });

  it('tracks markdown heading paths and applies overlap across chunks', () => {
    const paragraphA = Array.from({ length: 120 }, (_, i) => `Слово${i} описывает модуль А.`).join(' ');
    const paragraphB = Array.from({ length: 120 }, (_, i) => `Факт${i} описывает модуль Б.`).join(' ');
    const paragraphC = Array.from({ length: 120 }, (_, i) => `Деталь${i} описывает модуль В.`).join(' ');

    const doc = [
      '# Глава 1',
      '## Подглава 1.1',
      paragraphA,
      paragraphB,
      '# Глава 2',
      paragraphC,
    ].join('\n\n');

    const chunks = chunker.chunk(doc, {
      targetTokens: 1300,
      maxTokens: 1500,
      overlapTokens: 250,
    });

    assert.ok(chunks.length >= 2, `Expected >= 2 chunks, got ${chunks.length}`);
    assert.deepEqual(chunks[0].headingPath, ['Глава 1']);
    for (const chunk of chunks) {
      assert.ok(chunk.tokenCount <= 1600, `Chunk ${chunk.index} too large: ${chunk.tokenCount}`);
      assert.ok(chunk.charEnd > chunk.charStart);
    }

    // Verify overlap: tail text from chunk 0 appears at start of chunk 1
    const tailSnippet = chunks[0].text.slice(-120);
    assert.ok(
      chunks[1].text.includes(tailSnippet) || chunks[1].charStart < chunks[0].charEnd,
      'Expected chunk 1 to overlap with chunk 0',
    );
  });

  it('handles 100k-token scale documents efficiently within target bounds', () => {
    const unitParagraph =
      'Локальная языковая модель Qwen 2.5 обрабатывает текстовые фрагменты и извлекает вершины графа знаний. ';
    // ~100k tokens worth of mixed Cyrillic/Latin text (~220k chars)
    const bigDoc = Array.from({ length: 440 }, (_, i) => `## Раздел ${i}\n\n${unitParagraph.repeat(5)}`).join('\n\n');
    assert.ok(estimateTokens(bigDoc) > 80_000);

    const chunks = chunker.chunk(bigDoc);
    assert.ok(chunks.length >= 50 && chunks.length <= 120, `Unexpected chunk count: ${chunks.length}`);
  });
});

describe('StagingGraphBuilder', () => {
  const builder = new StagingGraphBuilder();

  it('accumulates facts with APPEND semantics and deduplicates aliases', () => {
    const graph = builder.createGraph();

    builder.appendChunkData(graph, sampleOntology, 0, ['Раздел 1'], {
      vertices: [
        {
          name: 'Иван Петров',
          elementLabel: 'Person',
          fact_text: 'Архитектор проекта Knosis.',
          search_keywords: ['Архитектор', 'Иван', 'Петров'],
          semantic_tags: ['Разработка'],
          aliases: ['Петров И.А.'],
        },
        {
          name: 'Knosis',
          elementLabel: 'System',
          fact_text: 'Система управления графом знаний.',
          search_keywords: ['граф', 'знание'],
          semantic_tags: ['БЗ'],
        },
        {
          name: 'НеизвестныйТип',
          elementLabel: 'UnknownLabel',
          fact_text: 'Должен быть проигнорирован.',
          search_keywords: [],
          semantic_tags: [],
        },
      ],
      edges: [
        {
          sourceName: 'Иван Петров',
          sourceElementLabel: 'Person',
          targetName: 'Knosis',
          targetElementLabel: 'System',
          relationLabel: 'DEVELOPS',
          fact_text: 'Иван руководит разработкой Knosis.',
        },
      ],
      contexts: [
        {
          contextLabel: 'Architecture',
          summary: 'Основная архитектура платформы',
          vertexNames: ['Knosis'],
        },
      ],
    });

    // Second chunk references the person by alias and repeats one overlapping fact + adds a new one
    builder.appendChunkData(graph, sampleOntology, 1, ['Раздел 2'], {
      vertices: [
        {
          name: 'Петров И.А.',
          elementLabel: 'Person',
          fact_text: 'Архитектор проекта Knosis.',
          search_keywords: ['Петров', 'инженер'],
          semantic_tags: ['Росм'],
        },
        {
          name: 'Петров И.А.',
          elementLabel: 'Person',
          fact_text: 'Отвечает за интеграцию Apache AGE.',
          search_keywords: ['apache age'],
          semantic_tags: ['база_данных'],
        },
      ],
      edges: [],
      contexts: [],
    });

    assert.equal(graph.vertices.size, 2);
    const person = graph.vertices.get('Person::иван петров');
    assert.ok(person, 'Person vertex should exist under canonical key');
    assert.equal(person.rawFacts.length, 2, 'Overlapping identical fact must be deduplicated');
    assert.deepEqual(person.sourceChunks, [0, 1]);
    assert.ok(person.searchKeywords.includes('инженер'));
    assert.ok(person.searchKeywords.includes('архитектор'));

    assert.equal(graph.edges.size, 1);
    assert.equal(graph.contexts.size, 1);
    assert.equal(graph.contexts.get('Architecture')?.vertexKeys.length, 1);
  });
});

describe('LlmClientService & StagingSummarizerService', () => {
  it('parses JSON wrapped in <think> tags and markdown fences, and repairs malformed JSON', async () => {
    const parsed = parseLlmJson<{ ok: boolean }>(
      '<think>reasoning</think>\n```json\n{"ok": true}\n```',
    );
    assert.equal(parsed.ok, true);

    const llm = new LlmClientService();
    let calls = 0;
    llm.setChatOverride(async () => {
      calls += 1;
      if (calls === 1) {
        return '{"summary": "broken",';
      }
      return '{"summary": "fixed", "search_keywords": ["кнозис"], "semantic_tags": ["граф"]}';
    });

    const result = await llm.completeJson<{ summary: string }>('sys', 'user');
    assert.equal(calls, 2);
    assert.equal(result.summary, 'fixed');
  });

  it('summarizes multi-fact vertices via LLM and shortcuts single-fact vertices', async () => {
    const llm = new LlmClientService();
    let llmCalls = 0;
    llm.setChatOverride(async () => {
      llmCalls += 1;
      return JSON.stringify({
        summary: 'Иван Петров — архитектор Knosis, отвечающий за Apache AGE.',
        search_keywords: ['иван', 'петров', 'архитектор'],
        semantic_tags: ['разработка', 'бд'],
      });
    });

    const builder = new StagingGraphBuilder();
    const graph = builder.createGraph();
    builder.appendChunkData(graph, sampleOntology, 0, [], {
      vertices: [
        {
          name: 'Иван Петров',
          elementLabel: 'Person',
          fact_text: 'Архитектор Knosis.',
          search_keywords: ['архитектор'],
          semantic_tags: [],
        },
        {
          name: 'Knosis',
          elementLabel: 'System',
          fact_text: 'Платформа графа знаний.',
          search_keywords: ['платформа'],
          semantic_tags: ['система'],
        },
      ],
      edges: [],
      contexts: [],
    });
    builder.appendChunkData(graph, sampleOntology, 1, [], {
      vertices: [
        {
          name: 'Иван Петров',
          elementLabel: 'Person',
          fact_text: 'Отвечает за Apache AGE.',
          search_keywords: ['apache age'],
          semantic_tags: [],
        },
      ],
      edges: [],
      contexts: [],
    });

    const summarizer = new StagingSummarizerService(llm);
    await summarizer.summarizeGraph(graph);

    assert.equal(llmCalls, 1, 'Only multi-fact vertex should call LLM');
    assert.equal(
      graph.vertices.get('Person::иван петров')?.summary,
      'Иван Петров — архитектор Knosis, отвечающий за Apache AGE.',
    );
    assert.equal(
      graph.vertices.get('System::knosis')?.summary,
      'Платформа графа знаний.',
    );
  });
});

describe('Candidate classification, EntityResolver & DiffPatchBuilder', () => {
  it('classifies NO_MATCH, EXACT_MATCH, and GRAY_ZONE accurately', () => {
    const vertex: StagingVertex = {
      key: 'System::knosis',
      name: 'Knosis',
      normalizedName: 'knosis',
      elementLabel: 'System',
      aliases: [],
      rawFacts: [],
      summary: 'Система управления графом знаний на PostgreSQL и Apache AGE.',
      searchKeywords: ['knosis', 'postgresql', 'age'],
      semanticTags: ['база_знаний'],
      sourceChunks: [0],
    };

    assert.equal(classifyCandidateMatch(vertex, []).classification, 'NO_MATCH');

    const exactCandidate: IndexedKnowledgeNode = {
      knowledgeId: 'k1',
      nodeId: 'n1',
      elementLabel: 'System',
      name: 'Knosis',
      normalizedName: 'knosis',
      summary: 'Система управления графом знаний на PostgreSQL и Apache AGE.',
      value: '',
      searchKeywords: ['knosis'],
      semanticTags: [],
      sourceRefs: [],
      score: 0.95,
    };
    assert.equal(
      classifyCandidateMatch(vertex, [exactCandidate]).classification,
      'EXACT_MATCH',
    );

    const grayCandidate: IndexedKnowledgeNode = {
      ...exactCandidate,
      summary: 'Старое описание: прототип графа знаний без Apache AGE.',
      score: 0.72,
    };
    assert.equal(
      classifyCandidateMatch(vertex, [grayCandidate]).classification,
      'GRAY_ZONE',
    );
    assert.ok(computeTextSimilarity('a b c', 'a b c') === 1);
  });

  it('resolves gray-zone vertex via LLM and builds GraphDiffPatch with conflicts', async () => {
    const llm = new LlmClientService();
    llm.setChatOverride(async () =>
      JSON.stringify({
        action: 'MERGE',
        targetNodeId: 'existing-node-1',
        mergedName: 'Knosis',
        mergedSummary: 'Платформа графа знаний на PostgreSQL + Apache AGE + pgvector.',
        mergedKeywords: ['knosis', 'postgresql', 'age', 'pgvector'],
        mergedTags: ['база_знаний'],
        confidence: 0.92,
        hasConflict: true,
        conflictReason: 'Ранее указывалось отсутствие Apache AGE',
        reason: 'Объединение старого и нового описаний',
      }),
    );

    const resolver = new EntityResolverService(llm);
    const builder = new StagingGraphBuilder();
    const graph = builder.createGraph();
    builder.appendChunkData(graph, sampleOntology, 0, [], {
      vertices: [
        {
          name: 'Knosis',
          elementLabel: 'System',
          fact_text: 'Использует PostgreSQL и Apache AGE.',
          search_keywords: ['knosis', 'age'],
          semantic_tags: ['бз'],
        },
        {
          name: 'Мария Соколова',
          elementLabel: 'Person',
          fact_text: 'Инженер данных.',
          search_keywords: ['мария', 'инженер'],
          semantic_tags: ['команда'],
        },
      ],
      edges: [
        {
          sourceName: 'Мария Соколова',
          sourceElementLabel: 'Person',
          targetName: 'Knosis',
          targetElementLabel: 'System',
          relationLabel: 'DEVELOPS',
          fact_text: 'Мария развивает Knosis.',
        },
      ],
      contexts: [
        {
          contextLabel: 'Architecture',
          summary: 'Архитектура БЗ',
          vertexNames: ['Knosis', 'Мария Соколова'],
        },
      ],
    });

    for (const v of graph.vertices.values()) {
      v.summary = v.rawFacts[0]?.text ?? v.name;
    }
    for (const e of graph.edges.values()) {
      e.summary = e.rawFacts[0]?.text ?? '';
    }

    const existingCandidate: IndexedKnowledgeNode = {
      knowledgeId: 'k1',
      nodeId: 'existing-node-1',
      elementLabel: 'System',
      name: 'Knosis',
      normalizedName: 'knosis',
      summary: 'Прототип БЗ без графового движка.',
      value: '',
      searchKeywords: ['knosis'],
      semanticTags: ['бз'],
      sourceRefs: [],
      score: 0.65,
    };

    const resolutions = new Map<string, VertexResolutionResult>();
    resolutions.set(
      'System::knosis',
      await resolver.resolveVertex(graph.vertices.get('System::knosis')!, [existingCandidate]),
    );
    resolutions.set(
      'Person::мария соколова',
      await resolver.resolveVertex(graph.vertices.get('Person::мария соколова')!, []),
    );

    const diffBuilder = new DiffPatchBuilder();
    const patch = diffBuilder.build(
      {
        importId: 'imp-1',
        importName: 'arch.md',
        knowledgeId: 'k1',
        ontologyId: 'ont-1',
        chunksProcessed: 1,
      },
      graph,
      resolutions,
      new Map([['existing-node-1', existingCandidate]]),
    );

    assert.equal(patch.stats.nodesCreated, 1);
    assert.equal(patch.stats.nodesUpdated, 1);
    assert.equal(patch.stats.edgesUpserted, 1);
    assert.equal(patch.stats.contextsUpserted, 1);
    assert.equal(patch.stats.conflictsCount, 1);
    assert.equal(patch.edges[0].targetNodeId, 'existing-node-1');
  });
});

describe('Apache AGE helpers & ChunkExtractionService sanitizer', () => {
  it('sanitizes arbitrary ontology labels for Apache AGE and parses agtype', () => {
    assert.equal(toSafeAgeLabel('Person'), 'Person');
    assert.match(toSafeAgeLabel('Персона-1'), /^[a-z_][a-z0-9_]*$/i);
    assert.equal(normalizeTextKey('Ёлка — Тест!'), 'елка тест');

    const parsed = parseAgType<{ label: string }>(
      '{"id":1,"label":"Person","properties":{"name":"Ivan"}}::vertex',
    );
    assert.equal(parsed.label, 'Person');

    const extractor = new ChunkExtractionService(new LlmClientService());
    const cleaned = extractor.sanitizeExtraction({
      vertices: [
        { name: '  Ivan ', elementLabel: 'Person', fact_text: ' dev ', search_keywords: [' dev '] },
        { name: '', elementLabel: 'Person' },
      ],
      edges: [],
      contexts: undefined,
    });
    assert.equal(cleaned.vertices.length, 1);
    assert.equal(cleaned.vertices[0].name, 'Ivan');
  });
});
