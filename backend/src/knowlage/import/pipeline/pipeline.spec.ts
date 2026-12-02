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
import { DiffPatchApplierService } from './diff-patch-applier.service';
import { DiffPatchBuilder } from './diff-patch.builder';
import { DocumentChunkerService, estimateTokens } from './document-chunker.service';
import { EntityResolverService } from './entity-resolver.service';
import { ImportPipelineService } from './import-pipeline.service';
import { LlmClientService, parseLlmJson } from './llm-client.service';
import { ImportStatus } from './pipeline.types';
import type {
  DocumentChunk,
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

  it('strips trailing commas deterministically and runs multi-pass repair cycle with error context', async () => {
    const cleaned = parseLlmJson<{ items: string[] }>('{"items": ["a", "b",],}');
    assert.deepEqual(cleaned.items, ['a', 'b']);

    const llm = new LlmClientService();
    const seenUserPrompts: string[] = [];
    let calls = 0;
    llm.setChatOverride(async (_sys, user) => {
      calls += 1;
      seenUserPrompts.push(user);
      if (calls === 1) {
        return '{"items": [\n  "alpha"\n  "beta"\n]}';
      }
      if (calls === 2) {
        return '{"items": ["alpha", "beta" "gamma"]}';
      }
      return '{"items": ["alpha", "beta", "gamma"]}';
    });

    const result = await llm.completeJson<{ items: string[] }>('sys', 'user', {
      repairAttempts: 3,
    });
    assert.equal(calls, 3);
    assert.deepEqual(result.items, ['alpha', 'beta', 'gamma']);
    assert.match(seenUserPrompts[1], /JSON parse error:/);
    assert.match(seenUserPrompts[1], /Error location snippet:/);
    assert.match(seenUserPrompts[2], /JSON parse error:/);
  });

  it('retries with fresh generation after exhausting JSON repair passes', async () => {
    const llm = new LlmClientService();
    let calls = 0;
    llm.setChatOverride(async () => {
      calls += 1;
      if (calls <= 3) {
        return '{"broken": [1 2]}';
      }
      return '{"ok": true}';
    });

    const result = await llm.completeJson<{ ok: boolean }>('sys', 'user', {
      repairAttempts: 2,
    });
    assert.equal(calls, 4);
    assert.equal(result.ok, true);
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

describe('ImportPipelineService errored chunk retry cycle', () => {
  it('queues failed chunks and recovers them via retry and chunk-splitting cycles', async () => {
    const llm = new LlmClientService();
    const builder = new StagingGraphBuilder();
    const extractor = new ChunkExtractionService(llm);

    const chunks: DocumentChunk[] = [
      {
        index: 0,
        text: 'Иван Петров разрабатывает Knosis.',
        tokenCount: 15,
        headingPath: ['Раздел 1'],
        charStart: 0,
        charEnd: 33,
      },
      {
        index: 1,
        text: `${'Анна Смирнова тестирует Apache AGE. '.repeat(6)}\n\n${'Дмитрий Орлов настраивает PostgreSQL. '.repeat(6)}`,
        tokenCount: 120,
        headingPath: ['Раздел 2'],
        charStart: 34,
        charEnd: 480,
      },
    ];

    llm.setChatOverride(async (_sys, user) => {
      if (user.includes('Malformed JSON:')) {
        return '{"vertices": ["broken" "json"]}';
      }

      if (user.includes('Иван Петров')) {
        return JSON.stringify({
          vertices: [
            {
              name: 'Иван Петров',
              elementLabel: 'Person',
              fact_text: 'Разрабатывает Knosis.',
              search_keywords: ['иван'],
              semantic_tags: ['разработка'],
            },
          ],
          edges: [],
          contexts: [],
        });
      }

      // Full chunk 1 contains both names and intentionally fails JSON parsing on initial + round-1 retries,
      // then succeeds once round 2 splits it into two smaller sub-chunks.
      if (user.includes('Анна Смирнова') && user.includes('Дмитрий Орлов')) {
        return '{"vertices": ["broken" "json"]}';
      }

      if (user.includes('Анна Смирнова')) {
        return JSON.stringify({
          vertices: [
            {
              name: 'Анна Смирнова',
              elementLabel: 'Person',
              fact_text: 'Тестирует Apache AGE.',
              search_keywords: ['анна'],
              semantic_tags: ['qa'],
            },
          ],
          edges: [],
          contexts: [],
        });
      }

      return JSON.stringify({
        vertices: [
          {
            name: 'Дмитрий Орлов',
            elementLabel: 'Person',
            fact_text: 'Настраивает PostgreSQL.',
            search_keywords: ['дмитрий'],
            semantic_tags: ['бд'],
          },
        ],
        edges: [],
        contexts: [],
      });
    });

    const progressUpdates: unknown[] = [];
    const fakeRepo = {
      update: async (_id: string, data: unknown) => {
        progressUpdates.push(data);
        return { affected: 1 };
      },
    };

    const pipeline = new ImportPipelineService(
      fakeRepo as never,
      new DocumentChunkerService(),
      builder,
      extractor,
      new StagingSummarizerService(llm),
      {} as never,
      new EntityResolverService(llm),
      new DiffPatchBuilder(),
      {} as never,
    );

    const graph = builder.createGraph();
    await pipeline.extractChunksWithRetry('imp-retry', chunks, sampleOntology, graph, 2);

    assert.equal(graph.vertices.size, 3);
    assert.ok(graph.vertices.has('Person::иван петров'));
    assert.ok(graph.vertices.has('Person::анна смирнова'));
    assert.ok(graph.vertices.has('Person::дмитрий орлов'));
    assert.ok(progressUpdates.length >= 3);
  });
});

describe('DiffPatchApplierService Apache AGE Cypher queries', () => {
  it('uses explicit property SET clauses instead of map parameter assignment', async () => {
    const cypherCalls: Array<{ query: string; params: Record<string, unknown> }> = [];
    const fakeKnowledgeService = {
      createGraph: async () => 'knowledge_k1',
      withAgeManager: async (fn: (manager: unknown) => Promise<void>) =>
        fn({
          query: async () => [],
        }),
      executeCypher: async (
        _manager: unknown,
        _graphName: string,
        query: string,
        params: Record<string, unknown>,
      ) => {
        cypherCalls.push({ query, params });
        return [];
      },
      upsertNodeIndex: async () => {},
    };

    const applier = new DiffPatchApplierService(fakeKnowledgeService as never);
    await applier.applyPatch({
      importId: 'imp-1',
      knowledgeId: 'k1',
      ontologyId: 'ont-1',
      createdAt: new Date().toISOString(),
      nodes: [
        {
          op: 'CREATE_NODE',
          stagingKey: 'Part::bolt',
          nodeId: 'n1',
          elementLabel: 'Part',
          name: 'Bolt',
          summary: 'Steel bolt',
          value: '',
          searchKeywords: ['bolt'],
          semanticTags: ['hardware'],
          sourceRef: { importId: 'imp-1', importName: 'doc', chunkIndices: [0] },
          resolutionAction: 'CREATE',
          hasConflict: false,
        },
      ],
      edges: [
        {
          op: 'UPSERT_EDGE',
          edgeId: 'e1',
          relationLabel: 'USES',
          sourceNodeId: 'n1',
          targetNodeId: 'n1',
          sourceName: 'Bolt',
          targetName: 'Bolt',
          summary: 'Self ref',
        },
      ],
      contexts: [
        {
          op: 'UPSERT_CONTEXT',
          contextId: 'ctx1',
          contextLabel: 'Architecture',
          summary: 'Hardware context',
          nodeIds: ['n1'],
        },
      ],
      conflicts: [],
      stats: {
        chunksProcessed: 1,
        stagingVertices: 1,
        stagingEdges: 1,
        nodesCreated: 1,
        nodesUpdated: 0,
        nodesTouched: 0,
        edgesUpserted: 1,
        contextsUpserted: 1,
        conflictsCount: 0,
      },
    });

    assert.equal(cypherCalls.length, 4);
    for (const call of cypherCalls) {
      assert.doesNotMatch(call.query, /ON\s+(CREATE|MATCH)\s+SET/i);
      assert.doesNotMatch(call.query, /SET\s+\w+\s*=\s*\$props/);
      assert.match(call.query, /\bSET\s+\w+\./);
      assert.equal('props' in call.params, false);
    }
  });
});

describe('ImportPipelineService manual resume from checkpoint', () => {
  it('saves checkpoint on failure and resumes remaining chunks without re-extracting completed ones', async () => {
    const llm = new LlmClientService();
    const builder = new StagingGraphBuilder();
    const extractor = new ChunkExtractionService(llm);

    let failChunk1 = true;
    let chunk0Calls = 0;
    let chunk1Calls = 0;

    llm.setChatOverride(async (_sys, user) => {
      if (user.includes('Malformed JSON:')) {
        return '{"broken": [1 2]}';
      }
      if (user.includes('Первый блок')) {
        chunk0Calls += 1;
        return JSON.stringify({
          vertices: [
            {
              name: 'Иван Петров',
              elementLabel: 'Person',
              fact_text: 'Первый факт.',
              search_keywords: ['иван'],
              semantic_tags: [],
            },
          ],
          edges: [],
          contexts: [],
        });
      }
      if (user.includes('Второй блок')) {
        chunk1Calls += 1;
        if (failChunk1) {
          return '{"broken": [1 2]}';
        }
        return JSON.stringify({
          vertices: [
            {
              name: 'Knosis',
              elementLabel: 'System',
              fact_text: 'Второй факт.',
              search_keywords: ['knosis'],
              semantic_tags: [],
            },
          ],
          edges: [],
          contexts: [],
        });
      }
      return '{"vertices":[],"edges":[],"contexts":[]}';
    });

    const record: Record<string, unknown> = {
      id: 'imp-resume-1',
      name: 'resume.md',
      document: `${'Первый блок про Ивана. '.repeat(20)}\n\n${'Второй блок про Knosis. '.repeat(20)}`,
      status: ImportStatus.PENDING,
      progress: null,
      diff_patch: null,
      result_summary: null,
      checkpoint: null,
      error_message: null,
      started_at: null,
      finished_at: null,
      ontology: { id: 'ont-1', data: sampleOntology },
      knowledge: { id: 'k1', name: 'K1' },
    };

    const fakeRepo = {
      findOne: async () => record,
      save: async (entity: Record<string, unknown>) => Object.assign(record, entity),
      update: async (_id: string, patch: Record<string, unknown>) => {
        Object.assign(record, patch);
        return { affected: 1 };
      },
    };

    const appliedPatches: unknown[] = [];
    const pipeline = new ImportPipelineService(
      fakeRepo as never,
      new DocumentChunkerService(),
      builder,
      extractor,
      new StagingSummarizerService(llm),
      { findCandidates: async () => [] } as never,
      new EntityResolverService(llm),
      new DiffPatchBuilder(),
      {
        applyPatch: async (patch: unknown) => {
          appliedPatches.push(patch);
        },
      } as never,
    );

    const chunk0: DocumentChunk = {
      index: 0,
      text: 'Первый блок про Ивана.',
      tokenCount: 10,
      headingPath: [],
      charStart: 0,
      charEnd: 22,
    };
    const chunk1: DocumentChunk = {
      index: 1,
      text: 'Второй блок про Knosis.',
      tokenCount: 10,
      headingPath: [],
      charStart: 24,
      charEnd: 47,
    };

    // First run fails on chunk 1 and persists checkpoint with chunk 0 completed
    await pipeline.executePipeline(record as never, { autoApprove: true }, {
      stage: 'extracting',
      autoApprove: true,
      chunks: [chunk0, chunk1],
      completedChunkIndices: [],
      stagingGraph: { vertices: [], edges: [], contexts: [], aliasIndex: [] },
      summarizedVertexKeys: [],
      resolutions: [],
      candidateLookup: [],
      updatedAt: new Date().toISOString(),
    });

    assert.equal(record.status, ImportStatus.FAILED);
    assert.equal(chunk0Calls, 1);
    assert.ok(chunk1Calls >= 1);
    assert.ok(record.checkpoint);

    // Fix failure condition and resume manually
    failChunk1 = false;
    const prevChunk0Calls = chunk0Calls;
    await pipeline.executePipeline(
      record as never,
      { autoApprove: true },
      record.checkpoint as never,
      record.diff_patch as never,
    );

    assert.equal(chunk0Calls, prevChunk0Calls, 'Completed chunk 0 must not be re-extracted on resume');
    assert.equal(record.status, ImportStatus.DONE);
    assert.equal(record.checkpoint, null);
    assert.equal(appliedPatches.length, 1);
  });

  it('resumes directly at Stage 5 when diff_patch already exists after Stage 5 failure', async () => {
    const llm = new LlmClientService();
    let llmCalls = 0;
    llm.setChatOverride(async () => {
      llmCalls += 1;
      return '{}';
    });

    const existingPatch = new DiffPatchBuilder().build(
      {
        importId: 'imp-stage5',
        importName: 'stage5.md',
        knowledgeId: 'k1',
        ontologyId: 'ont-1',
        chunksProcessed: 1,
      },
      new StagingGraphBuilder().createGraph(),
      new Map(),
      new Map(),
    );

    const record: Record<string, unknown> = {
      id: 'imp-stage5',
      name: 'stage5.md',
      document: 'doc',
      status: ImportStatus.FAILED,
      progress: null,
      diff_patch: existingPatch,
      result_summary: null,
      checkpoint: {
        stage: 'applying',
        autoApprove: true,
        chunks: [],
        completedChunkIndices: [0],
        stagingGraph: { vertices: [], edges: [], contexts: [], aliasIndex: [] },
        summarizedVertexKeys: [],
        resolutions: [],
        candidateLookup: [],
        updatedAt: new Date().toISOString(),
      },
      error_message: 'SET clause expects a map',
      ontology: { id: 'ont-1', data: sampleOntology },
      knowledge: { id: 'k1', name: 'K1' },
    };

    const fakeRepo = {
      update: async (_id: string, patch: Record<string, unknown>) => {
        Object.assign(record, patch);
        return { affected: 1 };
      },
    };

    let applyCalls = 0;
    const pipeline = new ImportPipelineService(
      fakeRepo as never,
      new DocumentChunkerService(),
      new StagingGraphBuilder(),
      new ChunkExtractionService(llm),
      new StagingSummarizerService(llm),
      { findCandidates: async () => [] } as never,
      new EntityResolverService(llm),
      new DiffPatchBuilder(),
      {
        applyPatch: async () => {
          applyCalls += 1;
        },
      } as never,
    );

    await pipeline.executePipeline(
      record as never,
      { autoApprove: true },
      record.checkpoint as never,
      record.diff_patch as never,
    );

    assert.equal(llmCalls, 0);
    assert.equal(applyCalls, 1);
    assert.equal(record.status, ImportStatus.DONE);
    assert.equal(record.checkpoint, null);
  });
});
