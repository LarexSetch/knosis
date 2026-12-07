import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { ChatEntity } from '../chat.entity';
import { toMessageItem } from '../chat.mapper';
import type { MessageItem } from '../dto/responses.dto';
import { MessageEntity } from '../message.entity';
import { ThreadLlm } from './thread.llm';
import type { ConceptGraph, ConceptRelation } from './thread.types';

export const THREAD_SERVICE = 'ThreadService';

/**
 * Extracts parts of chat conversations into a per-chat graph of immutable concepts
 * and answers the user with that graph as memory.
 */
export interface ThreadService {
  /** Creates the chat's concept graph (its own schema) if it does not exist yet. */
  init(chat: ChatEntity): Promise<void>;
  /**
   * Adds new concepts and new concept versions based on a user message, saves the assistant's
   * reply to it in the chat and returns the reply.
   */
  conceptualize(message: MessageEntity): Promise<MessageItem>;
  /** Returns the chat's whole concept graph: all versions, relations and evolutions. */
  graph(chat: ChatEntity): Promise<ConceptGraph>;
  /** Hook for message deletion: removes the concept versions the message created. */
  forget(message: MessageEntity): Promise<void>;
  /** Hook for chat deletion: removes the chat's concept graph with its whole schema. */
  destruct(chat: ChatEntity): Promise<void>;
}

/** Concept vertex: immutable once created. */
const CONCEPT = 'Concept';
/** Edge between different concepts: `depends_on`, `is_part_of`, ... */
const RELATION = 'Relation';
/** Edge from a concept version to its next version: `updated`, `changed_to`, `declined`, ... */
const EVOLVES = 'Evolves';
const DEFAULT_EVOLUTION = 'updated';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ConceptNode {
  uid: string;
  name: string;
  description: string;
  messageId: string;
  createdAt: string;
}

interface Edge {
  from: string;
  predicate: string;
  to: string;
}

interface GraphSnapshot {
  nodes: Map<string, ConceptNode>;
  relations: Edge[];
  evolutions: Edge[];
}

/**
 * {@link ThreadService} backed by Apache AGE, one graph (schema) per chat:
 * - `Concept {uid, name, description, chat_id, message_id, created_at}` vertices, never modified;
 * - `Evolves {predicate, chat_id}` edges forming each concept's path from oldest to newest version;
 * - `Relation {predicate, chat_id}` edges between concepts.
 * The latest version of a concept is the vertex without an outgoing `Evolves` edge.
 */
@Injectable()
export class AgeThreadService implements ThreadService {
  private readonly logger = new Logger(AgeThreadService.name);
  /** Tail of the operation queue per chat: graph changes of one chat run one at a time. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    @InjectEntityManager()
    private readonly entityManager: EntityManager,
    private readonly llm: ThreadLlm,
  ) {}

  async init(chat: ChatEntity): Promise<void> {
    return this.exclusive(chat.id, async () => {
      await this.withAge((manager) => this.ensureGraph(manager, this.toGraphName(chat.id)));
    });
  }

  async destruct(chat: ChatEntity): Promise<void> {
    return this.exclusive(chat.id, async () => {
      const graph = this.toGraphName(chat.id);
      await this.withAge(async (manager) => {
        if (await this.graphExists(manager, graph)) {
          await manager.query('SELECT ag_catalog.drop_graph($1::name, true)', [graph]);
          this.logger.log(`Dropped Apache AGE graph "${graph}"`);
        }
      });
    });
  }

  async conceptualize(message: MessageEntity): Promise<MessageItem> {
    return this.exclusive(message.chat_id, async () => {
      const chatId = message.chat_id;
      const graph = this.toGraphName(chatId);
      const startedAt = Date.now();
      const tag = `[conceptualize message=${message.id} chat=${chatId}]`;
      this.logger.log(`${tag} started (${message.body.length} chars)`);

      const snapshot = await this.withAge(async (manager) => {
        await this.ensureGraph(manager, graph);
        return this.loadSnapshot(manager, graph);
      });

      const latest = this.latestNodes(snapshot);
      const latestUids = new Set(latest.map((node) => node.uid));
      const byName = this.indexByName(latest);
      this.logger.log(
        `${tag} graph "${graph}" loaded: ${snapshot.nodes.size} concept versions (${latest.length} current), ` +
          `${snapshot.evolutions.length} evolutions, ${snapshot.relations.length} relations`,
      );

      // The LLM call runs outside a transaction so no connection is held while waiting.
      const update = await this.llm.conceptualize(
        message.body,
        latest.map(({ name, description }) => ({ name, description })),
        this.toNamedRelations(snapshot, snapshot.relations.filter((r) => latestUids.has(r.from) && latestUids.has(r.to))),
      );

      this.logger.log(
        `${tag} LLM proposed ${update.concepts.length} concepts, ${update.relations.length} relations, ` +
          `reply of ${update.reply.length} chars`,
      );
      if (!update.reply) {
        throw new Error('DeepSeek returned no reply');
      }

      const createdAt = new Date().toISOString();
      const created: ConceptNode[] = [];
      const evolutions: Edge[] = [];
      const replaced = new Map<string, string>(); // previous version uid -> new version uid
      const resolve = new Map<string, string>(); // concept name -> uid of its newest version
      for (const [name, node] of byName) {
        resolve.set(name, node.uid);
      }

      for (const concept of update.concepts) {
        const name = concept.name.trim();
        if (!name) {
          continue;
        }
        // A concept returned under a current name without `previous` is still a new version of it.
        const previous = byName.get(concept.previous?.trim() ?? name);
        if (previous && replaced.has(previous.uid)) {
          this.logger.warn(`${tag} skipped "${name}": "${previous.name}" already got a new version from this message`);
          continue; // one new version per concept and message
        }

        const node: ConceptNode = {
          uid: randomUUID(),
          name,
          description: concept.description.trim(),
          messageId: message.id,
          createdAt,
        };
        created.push(node);
        if (previous) {
          const predicate = concept.predicate?.trim() || DEFAULT_EVOLUTION;
          this.logger.log(`${tag} version: "${previous.name}" -[${predicate}]-> "${name}"`);
          evolutions.push({ from: previous.uid, predicate, to: node.uid });
          replaced.set(previous.uid, node.uid);
          resolve.set(previous.name, node.uid);
        } else {
          this.logger.log(`${tag} new concept: "${name}"`);
        }
        resolve.set(name, node.uid);
      }

      const relations = new Map<string, Edge>();
      const addRelation = (edge: Edge) => {
        if (edge.from !== edge.to) {
          relations.set(`${edge.from}|${edge.predicate}|${edge.to}`, edge);
        }
      };
      // New versions inherit the relations of the versions they replace.
      for (const relation of snapshot.relations) {
        if (latestUids.has(relation.from) && latestUids.has(relation.to) && (replaced.has(relation.from) || replaced.has(relation.to))) {
          addRelation({
            from: replaced.get(relation.from) ?? relation.from,
            predicate: relation.predicate,
            to: replaced.get(relation.to) ?? relation.to,
          });
        }
      }
      for (const relation of update.relations) {
        const from = resolve.get(relation.source.trim());
        const to = resolve.get(relation.target.trim());
        const predicate = relation.predicate.trim();
        if (from && to && predicate) {
          addRelation({ from, predicate, to });
          this.logger.log(`${tag} relation: "${relation.source.trim()}" -[${predicate}]-> "${relation.target.trim()}"`);
        } else {
          this.logger.warn(
            `${tag} skipped relation "${relation.source}" -[${relation.predicate}]-> "${relation.target}": unknown concept or empty predicate`,
          );
        }
      }

      // Graph changes and the reply are stored in one transaction: both or nothing.
      const reply = await this.withAge(async (manager) => {
        for (const node of created) {
          await this.cypher(
            manager,
            graph,
            `CREATE (:${CONCEPT} {uid: $uid, name: $name, description: $description, chat_id: $chat_id, message_id: $message_id, created_at: $created_at})`,
            { uid: node.uid, name: node.name, description: node.description, chat_id: chatId, message_id: node.messageId, created_at: node.createdAt },
          );
        }
        for (const edge of evolutions) {
          await this.createEdge(manager, graph, EVOLVES, edge, chatId);
        }
        for (const edge of relations.values()) {
          await this.createEdge(manager, graph, RELATION, edge, chatId);
        }

        const saved = await manager.save(
          manager.create(MessageEntity, { chat_id: chatId, role: 'assistant', body: update.reply }),
        );
        // Bump the chat so the chat list stays ordered by latest activity.
        await manager.update(ChatEntity, chatId, { updated_at: new Date() });
        return saved;
      });

      this.logger.log(
        `${tag} stored ${created.length} concept versions, ${evolutions.length} evolutions, ` +
          `${relations.size} relations (incl. inherited) and reply ${reply.id} in ${Date.now() - startedAt} ms`,
      );
      return toMessageItem(reply);
    });
  }

  async graph(chat: ChatEntity): Promise<ConceptGraph> {
    const graph = this.toGraphName(chat.id);
    const snapshot = await this.withAge(async (manager) => {
      if (!(await this.graphExists(manager, graph))) {
        return null;
      }
      await this.ensureGraph(manager, graph);
      return this.loadSnapshot(manager, graph);
    });
    if (!snapshot) {
      return { concepts: [], relations: [], evolutions: [] };
    }

    const current = new Set(this.latestNodes(snapshot).map((node) => node.uid));
    const toEdge = (edge: Edge) => ({ source: edge.from, predicate: edge.predicate, target: edge.to });
    return {
      concepts: [...snapshot.nodes.values()].map((node) => ({ ...node, current: current.has(node.uid) })),
      relations: snapshot.relations.map(toEdge),
      evolutions: snapshot.evolutions.map(toEdge),
    };
  }

  async forget(message: MessageEntity): Promise<void> {
    return this.exclusive(message.chat_id, async () => {
      const graph = this.toGraphName(message.chat_id);
      await this.withAge(async (manager) => {
        if (!(await this.graphExists(manager, graph))) {
          return;
        }
        await this.ensureGraph(manager, graph);
        const snapshot = await this.loadSnapshot(manager, graph);
        const removed = [...snapshot.nodes.values()].filter((node) => node.messageId === message.id);
        if (removed.length === 0) {
          return;
        }

        // Keep each concept path connected: previous version -> next version, with the next edge's predicate.
        for (const node of removed) {
          const incoming = snapshot.evolutions.find((edge) => edge.to === node.uid);
          const outgoing = snapshot.evolutions.find((edge) => edge.from === node.uid);
          if (incoming && outgoing) {
            await this.createEdge(manager, graph, EVOLVES, { from: incoming.from, predicate: outgoing.predicate, to: outgoing.to }, message.chat_id);
          }
        }
        await this.cypher(manager, graph, `MATCH (c:${CONCEPT} {message_id: $message_id}) DETACH DELETE c`, {
          message_id: message.id,
        });
        this.logger.log(`Chat ${message.chat_id}: removed ${removed.length} concept versions of message ${message.id}`);
      });
    });
  }

  /**
   * Runs `fn` after every earlier operation of the same chat has finished (in this process),
   * so concurrent messages never build versions from the same stale snapshot.
   */
  private exclusive<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(chatId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    this.queues.set(chatId, tail);
    void tail.then(() => {
      if (this.queues.get(chatId) === tail) {
        this.queues.delete(chatId);
      }
    });
    return run;
  }

  private latestNodes(snapshot: GraphSnapshot): ConceptNode[] {
    const evolved = new Set(snapshot.evolutions.map((edge) => edge.from));
    return [...snapshot.nodes.values()].filter((node) => !evolved.has(node.uid));
  }

  /** Latest versions by name; if names collide, the newest version wins. */
  private indexByName(nodes: ConceptNode[]): Map<string, ConceptNode> {
    const index = new Map<string, ConceptNode>();
    for (const node of [...nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      index.set(node.name, node);
    }
    return index;
  }

  private toNamedRelations(snapshot: GraphSnapshot, edges: Edge[]): ConceptRelation[] {
    return edges.flatMap((edge) => {
      const source = snapshot.nodes.get(edge.from);
      const target = snapshot.nodes.get(edge.to);
      return source && target ? [{ source: source.name, predicate: edge.predicate, target: target.name }] : [];
    });
  }

  private async loadSnapshot(manager: EntityManager, graph: string): Promise<GraphSnapshot> {
    // Sequential: all queries share the transaction's single connection.
    const nodes = await this.cypher<[string, string, string | null, string | null, string | null]>(
      manager,
      graph,
      `MATCH (c:${CONCEPT}) RETURN c.uid, c.name, c.description, c.message_id, c.created_at`,
      {},
      ['uid', 'name', 'description', 'message_id', 'created_at'],
    );
    const relations = await this.findEdges(manager, graph, RELATION);
    const evolutions = await this.findEdges(manager, graph, EVOLVES);

    return {
      nodes: new Map(
        nodes
          .filter(([uid]) => typeof uid === 'string')
          .map(([uid, name, description, messageId, createdAt]) => [
            uid,
            { uid, name, description: description ?? '', messageId: messageId ?? '', createdAt: createdAt ?? '' },
          ]),
      ),
      relations,
      evolutions,
    };
  }

  private async findEdges(manager: EntityManager, graph: string, label: string): Promise<Edge[]> {
    const rows = await this.cypher<[string, string, string]>(
      manager,
      graph,
      `MATCH (a:${CONCEPT})-[e:${label}]->(b:${CONCEPT}) RETURN a.uid, e.predicate, b.uid`,
      {},
      ['from_uid', 'predicate', 'to_uid'],
    );
    return rows.map(([from, predicate, to]) => ({ from, predicate, to }));
  }

  private async createEdge(manager: EntityManager, graph: string, label: string, edge: Edge, chatId: string): Promise<void> {
    await this.cypher(
      manager,
      graph,
      `MATCH (a:${CONCEPT} {uid: $from}), (b:${CONCEPT} {uid: $to})
       MERGE (a)-[:${label} {predicate: $predicate, chat_id: $chat_id}]->(b)`,
      { from: edge.from, to: edge.to, predicate: edge.predicate, chat_id: chatId },
    );
  }

  /**
   * Runs a Cypher query on a graph with parameters passed as one agtype map (`$name` inside the query).
   * Returned columns must be scalars or maps, which agtype prints as JSON.
   * `graph` is always produced by {@link toGraphName}, so it is safe to inline.
   */
  private async cypher<T extends unknown[] = []>(
    manager: EntityManager,
    graph: string,
    query: string,
    params: Record<string, unknown>,
    columns: string[] = [],
  ): Promise<T[]> {
    const returns = columns.length > 0 ? columns.map((column) => `${column} agtype`).join(', ') : 'result agtype';
    const rows = await manager.query<Array<Record<string, string | null>>>(
      `SELECT * FROM ag_catalog.cypher('${graph}', $$ ${query} $$, $1) AS (${returns})`,
      [JSON.stringify(params)],
    );
    return rows.map((row) => columns.map((column) => this.parseAgtype(row[column])) as T);
  }

  private parseAgtype(value: string | null | undefined): unknown {
    return value === null || value === undefined ? null : JSON.parse(value);
  }

  /** One graph per chat: `chat_<uuid without dashes>` (37 chars, within the 63-char name limit). */
  private toGraphName(chatId: string): string {
    if (!UUID_PATTERN.test(chatId)) {
      throw new Error(`Invalid chat id "${chatId}"`);
    }
    return `chat_${chatId.toLowerCase().replace(/-/g, '')}`;
  }

  private async graphExists(manager: EntityManager, graph: string): Promise<boolean> {
    const rows = await manager.query('SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1', [graph]);
    return rows.length > 0;
  }

  private async ensureGraph(manager: EntityManager, graph: string): Promise<void> {
    if (!(await this.graphExists(manager, graph))) {
      await manager.query('SELECT ag_catalog.create_graph($1::name)', [graph]);
      this.logger.log(`Created Apache AGE graph "${graph}"`);
    }
    for (const [label, create] of [
      [CONCEPT, 'create_vlabel'],
      [EVOLVES, 'create_elabel'],
      [RELATION, 'create_elabel'],
    ] as const) {
      const existing = await manager.query(
        `SELECT 1 FROM ag_catalog.ag_label l JOIN ag_catalog.ag_graph g ON l.graph = g.graphid
         WHERE g.name = $1 AND l.name = $2`,
        [graph, label],
      );
      if (existing.length === 0) {
        // create_vlabel/create_elabel take cstring arguments, which cannot be bound as parameters.
        // Both values are safe literals: `graph` comes from toGraphName (validated UUID), `label` is a constant.
        await manager.query(`SELECT ag_catalog.${create}('${graph}', '${label}')`);
      }
    }
  }

  private async withAge<T>(fn: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.entityManager.transaction(async (manager) => {
      await manager.query("LOAD 'age'");
      await manager.query('SET LOCAL search_path = public, ag_catalog, "$user"');
      return fn(manager);
    });
  }
}
