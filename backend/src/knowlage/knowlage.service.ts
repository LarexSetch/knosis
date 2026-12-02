import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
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

  private toGraphName(knowledgeId: string): string {
    const sanitized = knowledgeId.trim().replace(/[^a-zA-Z0-9_]/g, '_');
    if (!sanitized) {
      throw new BadRequestException('Knowledge id must not be empty');
    }

    return `knowledge_${sanitized}`.slice(0, 63);
  }

  private async withAgeManager<T>(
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
}
