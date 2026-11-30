import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { OntologyGraphService } from '../ontology/ontology.service';
import type {
  Context,
  ContextNodeRelation,
  KnowledgeGraph,
  Node,
  Relation,
} from './dto/graph.dto';
import { KnowledgeEntity } from './knowledge.entity';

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
 * Resolves Apache AGE graph names for knowledge bases linked to an ontology.
 */
@Injectable()
export class KnowledgeService implements OntologyGraphService {
  constructor(
    @InjectRepository(KnowledgeEntity)
    private readonly knowledgeRepository: Repository<KnowledgeEntity>,
  ) {}

  async findAllByOntologyId(ontologyId: string): Promise<string[]> {
    const entities = await this.knowledgeRepository.find({
      where: { ontology: { id: ontologyId } },
      select: { id: true },
    });

    return entities.map((entity) => this.toGraphName(entity.id));
  }

  private toGraphName(knowledgeId: string): string {
    const sanitized = knowledgeId.trim().replace(/[^a-zA-Z0-9_]/g, '_');
    return `knowledge_${sanitized}`.slice(0, 63);
  }
}
