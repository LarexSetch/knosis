import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  Context,
  ContextNodeRelation,
  KnowledgeGraph,
  Node,
  Relation,
} from './dto/graph.dto';

export const GRAPH_SERVICE_TOKEN = 'GraphService';

export interface GraphService {
  save(graph: KnowledgeGraph): Promise<void>;
  load(id: string): Promise<KnowledgeGraph>;
}

interface GraphElemenetModifyer {
  createNode(node: Node): Promise<void>;
  deleteNode(node: Node): Promise<void>;
  relate(relation: Relation): Promise<void>;
  contextualize(context: Context, relations: ContextNodeRelation[]): Promise<void>;
  findNodes(): Promise<Node[]>;
  findRelations(): Promise<Relation[]>;
  findContexts(): Promise<Context[]>;
  findContextRelations(): Promise<ContextNodeRelation[]>;
}

/**
 * Manages per-knowledge Apache AGE graph schemas and Cypher query execution.
 */
@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);

  constructor(private readonly dataSource: DataSource) {}

  toGraphName(knowledgeId: string): string {
    const sanitized = knowledgeId.trim().replace(/[^a-zA-Z0-9_]/g, '_');
    if (!sanitized) {
      throw new BadRequestException('Knowledge id must not be empty');
    }

    return `knowledge_${sanitized}`.slice(0, 63);
  }

  async createGraph(knowledgeId: string, manager?: EntityManager): Promise<string> {
    const graphName = this.toGraphName(knowledgeId);

    await this.withAgeManager(manager, async (ageManager) => {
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

  async dropGraph(knowledgeId: string, manager?: EntityManager): Promise<void> {
    const graphName = this.toGraphName(knowledgeId);

    await this.withAgeManager(manager, async (ageManager) => {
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

  async cypher<R = Record<string, unknown>>(
    knowledgeId: string,
    cypherQuery: string,
    columnDefinition = 'result ag_catalog.agtype',
    manager?: EntityManager,
  ): Promise<R[]> {
    const graphName = this.toGraphName(knowledgeId);
    const quoteTag = this.pickDollarQuoteTag(cypherQuery);

    return this.withAgeManager(manager, (ageManager) =>
      ageManager.query<R[]>(
        `SELECT * FROM ag_catalog.cypher('${graphName}', ${quoteTag}${cypherQuery}${quoteTag}) AS (${columnDefinition})`,
      ),
    );
  }

  private async withAgeManager<T>(
    manager: EntityManager | undefined,
    fn: (ageManager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (manager) {
      await this.prepareAgeSession(manager);
      return fn(manager);
    }

    return this.dataSource.transaction(async (txManager) => {
      await this.prepareAgeSession(txManager);
      return fn(txManager);
    });
  }

  private async prepareAgeSession(manager: EntityManager): Promise<void> {
    await manager.query("LOAD 'age'");
    await manager.query('SET LOCAL search_path = public, ag_catalog, "$user"');
  }

  private pickDollarQuoteTag(content: string): string {
    let index = 0;
    let tag = `$age_cypher_${index}$`;
    while (content.includes(tag)) {
      index += 1;
      tag = `$age_cypher_${index}$`;
    }
    return tag;
  }
}
