import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { EntityManager } from 'typeorm';
import type {
  Context,
  ContextNodeRelation,
  KnowledgeGraph,
  Node,
  Relation,
} from './dto/graph.dto';
import type { SourceRef } from './import/pipeline/pipeline.types';

export const GRAPH_SERVICE_TOKEN = 'GraphService';

export interface GraphService {
  save(graph: KnowledgeGraph): Promise<void>;
  load(id: string): Promise<KnowledgeGraph>;
}

export interface NodeIndexUpsertInput {
  knowledgeId: string;
  nodeId: string;
  elementLabel: string;
  name: string;
  normalizedName: string;
  summary: string;
  value: string;
  searchKeywords: string[];
  semanticTags: string[];
  sourceRefs: SourceRef[];
  embedding?: number[] | null;
}

const CYRILLIC_TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh',
  з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/**
 * Normalizes a label or entity name for deterministic matching and trigram search.
 */
export function normalizeTextKey(input: string): string {
  return input
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Converts an arbitrary ontology label into a valid PostgreSQL/Apache AGE label identifier (<= 60 chars).
 */
export function toSafeAgeLabel(rawLabel: string, fallback = 'Entity'): string {
  const trimmed = rawLabel.trim();
  if (/^[A-Za-z_][A-Za-z0-9_]{0,59}$/.test(trimmed)) {
    return trimmed;
  }

  let transliterated = '';
  for (const ch of trimmed.toLowerCase()) {
    if (CYRILLIC_TRANSLIT[ch] !== undefined) {
      transliterated += CYRILLIC_TRANSLIT[ch];
    } else if (/[a-z0-9_]/.test(ch)) {
      transliterated += ch;
    } else {
      transliterated += '_';
    }
  }

  const cleaned = transliterated.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  const hash = createHash('sha1').update(trimmed || fallback).digest('hex').slice(0, 6);
  const base = cleaned ? (/^[0-9]/.test(cleaned) ? `L_${cleaned}` : cleaned) : fallback;
  return `${base.slice(0, 52)}_${hash}`;
}

/**
 * Parses an Apache AGE `agtype` cell returned by node-postgres into a JS object/value.
 */
export function parseAgType<T = unknown>(raw: unknown): T {
  if (typeof raw !== 'string') {
    return raw as T;
  }

  const stripped = raw.replace(/::(vertex|edge|path|numeric|integer|float|boolean)\s*$/i, '').trim();
  return JSON.parse(stripped) as T;
}

/**
 * Manages per-knowledge Apache AGE graph schemas, Cypher query execution,
 * and synchronization with `public.knowledge_node_index`.
 */
@Injectable()
export class KnowledgeService implements GraphService {
  private readonly logger = new Logger(KnowledgeService.name);

  constructor(
    @InjectEntityManager()
    private readonly entityManager: EntityManager,
  ) {}

  async createGraph(knowledgeId: string): Promise<string> {
    const graphName = this.toGraphName(knowledgeId);

    await this.withAgeManager(async (ageManager) => {
      const existing = await ageManager.query<Array<{ exists: number }>>(
        'SELECT 1 AS exists FROM ag_catalog.ag_graph WHERE name = $1',
        [graphName],
      );
      if (existing.length === 0) {
        await ageManager.query('SELECT ag_catalog.create_graph($1::name)', [graphName]);
        this.logger.log(`Created Apache AGE graph "${graphName}"`);
      }
    });

    return graphName;
  }

  async dropGraph(knowledgeId: string): Promise<void> {
    const graphName = this.toGraphName(knowledgeId);

    await this.withAgeManager(async (ageManager) => {
      const existing = await ageManager.query<Array<{ exists: number }>>(
        'SELECT 1 AS exists FROM ag_catalog.ag_graph WHERE name = $1',
        [graphName],
      );
      if (existing.length > 0) {
        await ageManager.query('SELECT ag_catalog.drop_graph($1::name, true)', [graphName]);
        this.logger.log(`Dropped Apache AGE graph "${graphName}"`);
      }
    });
  }

  async save(graph: KnowledgeGraph): Promise<void> {
    if (!graph.id) {
      throw new BadRequestException('KnowledgeGraph.id must not be empty');
    }

    const graphName = await this.createGraph(graph.id);

    await this.withAgeManager(async (manager) => {
      for (const node of graph.nodes) {
        const ageLabel = toSafeAgeLabel(node.ontology.elementLabel, 'Entity');

        await this.executeCypher(
          manager,
          graphName,
          `MERGE (n:${ageLabel} {nodeId: $nodeId})
           SET n.ontologyId = $ontologyId,
               n.elementLabel = $elementLabel,
               n.name = $name,
               n.summary = $summary,
               n.value = $value,
               n.meta = $meta,
               n.embedding = $embedding
           RETURN n`,
          {
            nodeId: node.id,
            ontologyId: node.ontology.id ?? '',
            elementLabel: node.ontology.elementLabel,
            name: node.name ?? '',
            summary: node.summary ?? '',
            value: node.value ?? '',
            meta: node.meta ?? { position: { x: 0, y: 0 } },
            embedding: node.embeding ?? [],
          },
          ['v ag_catalog.agtype'],
        );

        await this.upsertNodeIndex(manager, {
          knowledgeId: graph.id,
          nodeId: node.id,
          elementLabel: node.ontology.elementLabel,
          name: node.name,
          normalizedName: normalizeTextKey(node.name),
          summary: node.summary,
          value: node.value,
          searchKeywords: [],
          semanticTags: [],
          sourceRefs: [],
          embedding: node.embeding?.length ? node.embeding : null,
        });
      }

      for (const rel of graph.relations) {
        const relLabel = toSafeAgeLabel(rel.ontology.relationLabel, 'RELATED_TO');

        await this.executeCypher(
          manager,
          graphName,
          `MATCH (s {nodeId: $sourceId}), (t {nodeId: $targetId})
           MERGE (s)-[r:${relLabel} {edgeId: $edgeId}]->(t)
           SET r.ontologyId = $ontologyId,
               r.relationLabel = $relationLabel,
               r.sourceId = $sourceId,
               r.targetId = $targetId
           RETURN r`,
          {
            sourceId: rel.sourceId,
            targetId: rel.targetId,
            edgeId: rel.id,
            ontologyId: rel.ontology.id ?? '',
            relationLabel: rel.ontology.relationLabel,
          },
          ['e ag_catalog.agtype'],
        );
      }

      for (const ctx of graph.contexts) {
        await this.executeCypher(
          manager,
          graphName,
          `MERGE (c:Context {contextId: $contextId})
           SET c.ontologyId = $ontologyId,
               c.contextLabel = $contextLabel,
               c.summary = $summary
           RETURN c`,
          {
            contextId: ctx.id,
            ontologyId: ctx.ontology.id ?? '',
            contextLabel: ctx.ontology.contextLabel,
            summary: ctx.summary ?? '',
          },
          ['c ag_catalog.agtype'],
        );
      }

      for (const ctxRel of graph.contextRelations) {
        await this.executeCypher(
          manager,
          graphName,
          `MATCH (c:Context {contextId: $sourceId}), (n {nodeId: $targetId})
           MERGE (c)-[r:HAS_CONTEXT {relId: $relId}]->(n)
           SET r.name = $name,
               r.sourceId = $sourceId,
               r.targetId = $targetId
           RETURN r`,
          {
            sourceId: ctxRel.sourceId,
            targetId: ctxRel.targetId,
            relId: ctxRel.id,
            name: ctxRel.name ?? '',
          },
          ['r ag_catalog.agtype'],
        );
      }
    });
  }

  async load(id: string): Promise<KnowledgeGraph> {
    const graphName = this.toGraphName(id);

    return this.withAgeManager(async (manager) => {
      const existing = await manager.query<Array<{ exists: number }>>(
        'SELECT 1 AS exists FROM ag_catalog.ag_graph WHERE name = $1',
        [graphName],
      );

      if (existing.length === 0) {
        return this.emptyGraph(id);
      }

      const vertexRows = await this.executeCypher<{ v: string }>(
        manager,
        graphName,
        'MATCH (n) RETURN n',
        {},
        ['v ag_catalog.agtype'],
      );

      const edgeRows = await this.executeCypher<{ r: string }>(
        manager,
        graphName,
        'MATCH ()-[r]->() RETURN r',
        {},
        ['r ag_catalog.agtype'],
      );

      const nodes: Node[] = [];
      const contexts: Context[] = [];

      for (const row of vertexRows) {
        const vertex = parseAgType<{
          label: string;
          properties: Record<string, unknown>;
        }>(row.v);
        const props = vertex.properties ?? {};

        if (vertex.label === 'Context' || typeof props.contextId === 'string') {
          contexts.push({
            id: String(props.contextId ?? ''),
            summary: String(props.summary ?? ''),
            ontology: {
              id: String(props.ontologyId ?? ''),
              contextLabel: String(props.contextLabel ?? vertex.label),
            },
          });
          continue;
        }

        if (typeof props.nodeId === 'string') {
          const meta = (props.meta as Node['meta'] | undefined) ?? {
            position: { x: 0, y: 0 },
          };
          nodes.push({
            id: props.nodeId,
            ontology: {
              id: String(props.ontologyId ?? ''),
              elementLabel: String(props.elementLabel ?? vertex.label),
            },
            name: String(props.name ?? ''),
            summary: String(props.summary ?? ''),
            value: String(props.value ?? ''),
            meta,
            embeding: Array.isArray(props.embedding)
              ? (props.embedding as number[])
              : [],
          });
        }
      }

      const relations: Relation[] = [];
      const contextRelations: ContextNodeRelation[] = [];

      for (const row of edgeRows) {
        const edge = parseAgType<{
          label: string;
          properties: Record<string, unknown>;
        }>(row.r);
        const props = edge.properties ?? {};

        if (edge.label === 'HAS_CONTEXT' || typeof props.relId === 'string') {
          contextRelations.push({
            id: String(props.relId ?? ''),
            name: String(props.name ?? ''),
            sourceId: String(props.sourceId ?? ''),
            targetId: String(props.targetId ?? ''),
          });
          continue;
        }

        if (typeof props.edgeId === 'string') {
          relations.push({
            id: props.edgeId,
            sourceId: String(props.sourceId ?? ''),
            targetId: String(props.targetId ?? ''),
            ontology: {
              id: String(props.ontologyId ?? ''),
              relationLabel: String(props.relationLabel ?? edge.label),
            },
          });
        }
      }

      return {
        id,
        ontologyId: '',
        name: '',
        summary: '',
        nodes,
        relations,
        contexts,
        contextRelations,
      };
    });
  }

  /**
   * Upserts a node entry into `public.knowledge_node_index` inside the active transaction/manager.
   */
  async upsertNodeIndex(
    manager: EntityManager,
    input: NodeIndexUpsertInput,
  ): Promise<void> {
    const keywords = Array.from(
      new Set(input.searchKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean)),
    );
    const tags = Array.from(
      new Set(input.semanticTags.map((t) => t.trim().toLowerCase()).filter(Boolean)),
    );
    const ftsText = [input.name, input.summary, ...keywords, ...tags].filter(Boolean).join(' ');

    await manager.query(
      `INSERT INTO public.knowledge_node_index (
         knowledge_id,
         node_id,
         element_label,
         name,
         normalized_name,
         summary,
         value,
         search_keywords,
         semantic_tags,
         source_refs,
         fts_vector,
         embedding,
         updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8::text[], $9::text[], $10::jsonb,
         setweight(to_tsvector('russian', $4), 'A')
           || setweight(to_tsvector('simple', $4), 'A')
           || setweight(to_tsvector('russian', $11), 'B')
           || setweight(to_tsvector('simple', $11), 'C'),
         $12::jsonb,
         CURRENT_TIMESTAMP
       )
       ON CONFLICT (knowledge_id, node_id) DO UPDATE SET
         element_label = EXCLUDED.element_label,
         name = EXCLUDED.name,
         normalized_name = EXCLUDED.normalized_name,
         summary = EXCLUDED.summary,
         value = EXCLUDED.value,
         search_keywords = EXCLUDED.search_keywords,
         semantic_tags = EXCLUDED.semantic_tags,
         source_refs = EXCLUDED.source_refs,
         fts_vector = EXCLUDED.fts_vector,
         embedding = COALESCE(EXCLUDED.embedding, public.knowledge_node_index.embedding),
         updated_at = CURRENT_TIMESTAMP`,
      [
        input.knowledgeId,
        input.nodeId,
        input.elementLabel,
        input.name,
        input.normalizedName || normalizeTextKey(input.name),
        input.summary,
        input.value,
        keywords,
        tags,
        JSON.stringify(input.sourceRefs),
        ftsText,
        input.embedding ? JSON.stringify(input.embedding) : null,
      ],
    );
  }

  /**
   * Executes a parameterized Cypher query against an Apache AGE graph.
   * Graph name and Cypher string must be validated/static literals as required by AGE's parser hook.
   */
  async executeCypher<R = Record<string, unknown>>(
    manager: EntityManager,
    graphName: string,
    cypherQuery: string,
    params: Record<string, unknown>,
    returnColumns: string[],
  ): Promise<R[]> {
    if (!/^knowledge_[a-zA-Z0-9_]{1,53}$/.test(graphName)) {
      throw new BadRequestException(`Invalid graph name: ${graphName}`);
    }
    if (cypherQuery.includes('$cypher$')) {
      throw new BadRequestException('Invalid cypher query delimiter');
    }

    const columnsSql = returnColumns.join(', ');
    const sql = `SELECT * FROM ag_catalog.cypher('${graphName}', $cypher$${cypherQuery}$cypher$, $1::ag_catalog.agtype) AS (${columnsSql})`;
    return manager.query<R[]>(sql, [JSON.stringify(params)]);
  }

  toGraphName(knowledgeId: string): string {
    const sanitized = knowledgeId.trim().replace(/[^a-zA-Z0-9_]/g, '_');
    if (!sanitized) {
      throw new BadRequestException('Knowledge id must not be empty');
    }

    return `knowledge_${sanitized}`.slice(0, 63);
  }

  async withAgeManager<T>(
    fn: (ageManager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (this.entityManager.queryRunner?.isTransactionActive) {
      await this.prepareAgeSession(this.entityManager);
      return fn(this.entityManager);
    }

    return this.entityManager.transaction(async (txManager) => {
      await this.prepareAgeSession(txManager);
      return fn(txManager);
    });
  }

  private async prepareAgeSession(manager: EntityManager): Promise<void> {
    await manager.query("LOAD 'age'");
    await manager.query('SET LOCAL search_path = public, ag_catalog, "$user"');
  }

  private emptyGraph(id: string): KnowledgeGraph {
    return {
      id,
      ontologyId: '',
      name: '',
      summary: '',
      nodes: [],
      relations: [],
      contexts: [],
      contextRelations: [],
    };
  }
}
