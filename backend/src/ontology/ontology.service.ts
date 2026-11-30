import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import type { Document } from './dto/ontology.dto';

type AgeLabelKind = 'v' | 'e';

const DEFAULT_GRAPH_NAME = 'knosis_graph';

export const AGE_GRAPH_NAME_TOKEN = 'AgeGraphName';
export const ONTOLOGY_SERVICE_TOKEN = 'OntologyService';
export const ONTOLOGY_GRAPH_SERVICE_TOKEN = 'OntologyGraphService';

/**
 * Dependency-inversion contract implemented by the knowledge module
 * to resolve AGE graph names bound to an ontology.
 */
export interface OntologyGraphService {
  findAllByOntologyId(ontologyId: string): Promise<string[]>;
}

/**
 * Contract for synchronizing ontology vertex and edge labels with Apache AGE.
 */
export interface OntologyService {
  withGraph(graphName: string): OntologyService;
  updateGraph(ontology: Document): Promise<void>;
}

/**
 * Immutable Apache AGE implementation of {@link OntologyService}.
 */
@Injectable()
export class AgeOntologyService implements OntologyService {
  private readonly logger = new Logger(AgeOntologyService.name);
  private readonly graphName: string;

  constructor(
    private readonly db: DatabaseService,
    @Optional() @Inject(AGE_GRAPH_NAME_TOKEN) graphName?: string,
  ) {
    this.graphName = graphName?.trim() || process.env.AGE_GRAPH_NAME || DEFAULT_GRAPH_NAME;
  }

  withGraph(graphName: string): OntologyService {
    const normalized = this.normalizeLabel(graphName);
    if (!normalized) {
      throw new BadRequestException('Graph name must not be empty');
    }

    return new AgeOntologyService(this.db, normalized);
  }

  async updateGraph(ontology: Document): Promise<void> {
    const { vertexLabels, edgeLabels } = this.collectDocumentLabels(ontology);

    await this.withAgeTransaction(async (client) => {
      await this.ensureGraphExists(client);
      if (vertexLabels.size === 0 && edgeLabels.size === 0) {
        return;
      }

      const existingLabels = await this.loadExistingLabels(client);
      for (const label of vertexLabels) {
        await this.ensureLabelExists(client, label, 'v', existingLabels);
      }
      for (const label of edgeLabels) {
        await this.ensureLabelExists(client, label, 'e', existingLabels);
      }
    });
  }

  private collectDocumentLabels(ontology?: Document | null): {
    vertexLabels: Set<string>;
    edgeLabels: Set<string>;
  } {
    const vertexLabels = new Set<string>();
    const edgeLabels = new Set<string>();

    for (const element of ontology?.elements ?? []) {
      const label = this.normalizeLabel(element.label);
      if (label) {
        vertexLabels.add(label);
      }

      for (const association of element.associations ?? []) {
        const assocLabel = this.normalizeLabel(association.label);
        if (assocLabel) {
          edgeLabels.add(assocLabel);
        }
      }
    }

    for (const context of ontology?.contexts ?? []) {
      const label = this.normalizeLabel(context.label);
      if (label) {
        vertexLabels.add(label);
      }
    }

    for (const relation of ontology?.relations ?? []) {
      const label = this.normalizeLabel(relation.label);
      if (label) {
        edgeLabels.add(label);
      }
    }

    for (const label of vertexLabels) {
      if (edgeLabels.has(label)) {
        throw new BadRequestException(
          `Label "${label}" cannot be used as both a vertex label and an edge label in Apache AGE`,
        );
      }
    }

    return { vertexLabels, edgeLabels };
  }

  private normalizeLabel(label?: string): string {
    return label?.trim() ?? '';
  }

  private async withAgeTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      await client.query("LOAD 'age'");
      await client.query('SET LOCAL search_path = ag_catalog, "$user", public');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async ensureGraphExists(client: PoolClient): Promise<void> {
    const result = await client.query(
      'SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1',
      [this.graphName],
    );
    if (result.rows.length > 0) {
      return;
    }

    await client.query('SELECT ag_catalog.create_graph($1::name)', [this.graphName]);
    this.logger.log(`Created Apache AGE graph "${this.graphName}"`);
  }

  private async loadExistingLabels(client: PoolClient): Promise<Map<string, string>> {
    const result = await client.query<{ name: string; kind: string }>(
      `SELECT l.name::text AS name, l.kind::text AS kind
       FROM ag_catalog.ag_label l
       INNER JOIN ag_catalog.ag_graph g ON l.graph = g.oid
       WHERE g.name = $1`,
      [this.graphName],
    );
    return new Map(result.rows.map((row) => [row.name, row.kind]));
  }

  private async ensureLabelExists(
    client: PoolClient,
    label: string,
    expectedKind: AgeLabelKind,
    existingLabels: Map<string, string>,
  ): Promise<void> {
    const existingKind = existingLabels.get(label);
    if (existingKind === expectedKind) {
      return;
    }

    if (existingKind !== undefined) {
      throw new BadRequestException(
        `Label "${label}" already exists in graph "${this.graphName}" with kind "${existingKind}"`,
      );
    }

    const createFn = expectedKind === 'v' ? 'create_vlabel' : 'create_elabel';
    try {
      await client.query(`SELECT ag_catalog.${createFn}($1::name, $2::name)`, [
        this.graphName,
        label,
      ]);
      existingLabels.set(label, expectedKind);
      this.logger.log(
        `Created Apache AGE ${expectedKind === 'v' ? 'vertex' : 'edge'} label "${label}" in "${this.graphName}"`,
      );
    } catch (error) {
      const pgError = error as { code?: string; message?: string };
      const message = pgError?.message ?? String(error);
      if (
        pgError?.code === '42602'
        || pgError?.code === '22023'
        || /invalid|label name|identifier/i.test(message)
      ) {
        throw new BadRequestException(`Invalid Apache AGE label "${label}": ${message}`);
      }
      throw error;
    }
  }
}
