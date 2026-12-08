import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { ChatEntity } from '../chat.entity';
import { toMessageItem } from '../chat.mapper';
import type { MessageItem } from '../dto/responses.dto';
import { MessageEntity } from '../message.entity';
import {
  AGE_EDGE_LABELS,
  AGE_VERTEX_LABELS,
  ASSISTANT_INTENT,
  LINK_RULES,
  applyAnalysis,
  currentResult,
  evaluate,
  isLinkType,
  type Change,
  type DialogueEdge,
  type DialogueNode,
  type Evaluation,
  type Snapshot,
} from './dialogue';
import { ThreadLlm, type PromptMessage } from './thread.llm';
import type { BoundType, DialogueGraph, ElementKind, LinkLabel, LinkType, ParticipantRole } from './thread.types';

export const THREAD_SERVICE = 'ThreadService';

/**
 * Runs the dialogue of a chat as a graph of intents, results and dialogue objects
 * and answers the user according to the state that graph evaluates to.
 */
export interface ThreadService {
  /** Creates the chat's dialogue graph (its own schema) with the assistant's intent, if needed. */
  init(chat: ChatEntity): Promise<void>;
  /**
   * One pass of the workflow for a user message: Analyzing → EvaluateGraph →
   * Clarifying / ProposingResult / Finalizing. Saves the assistant's reply in the chat and returns it.
   */
  respond(message: MessageEntity): Promise<MessageItem>;
  /** Returns the chat's whole dialogue graph with its evaluated state. */
  graph(chat: ChatEntity): Promise<DialogueGraph>;
  /** Hook for message deletion: removes the elements, links and approvals the message created. */
  forget(message: MessageEntity): Promise<void>;
  /** Hook for chat deletion: removes the chat's dialogue graph with its whole schema. */
  destruct(chat: ChatEntity): Promise<void>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Messages before the new one shown to the LLM for context. */
const HISTORY_SIZE = 6;

/** Labels of the earlier concept-graph model, read as objects with `changed_to`/`relates_to` edges. */
const LEGACY_VERTEX = 'Concept';
const LEGACY_EDGES: Record<string, LinkType> = { Evolves: 'changed_to', Relation: 'relates_to' };

const KIND_BY_LABEL = new Map<string, ElementKind>(
  Object.entries(AGE_VERTEX_LABELS).map(([kind, label]) => [label, kind as ElementKind]),
);
const FAMILY_BY_LABEL = new Map<string, LinkLabel>(
  Object.entries(AGE_EDGE_LABELS).map(([family, label]) => [label, family as LinkLabel]),
);

/**
 * {@link ThreadService} backed by Apache AGE, one graph (schema) per chat.
 * Vertices `Intent`, `Result`, `Object`, `Aspect`, `Reason`, `Bound`
 * `{uid, title, description, chat_id, message_id, created_at, ...}` are never modified
 * (except `Result.approved` on finalization); edges `TransformTo`, `ExtendsBy`, `BoundsBy`, `HasResult`
 * carry `{type, chat_id, message_id}`.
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
      await this.withAge((manager) => this.prepareGraph(manager, chat.id));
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

  async respond(message: MessageEntity): Promise<MessageItem> {
    return this.exclusive(message.chat_id, async () => {
      const chatId = message.chat_id;
      const graph = this.toGraphName(chatId);
      const startedAt = Date.now();
      const tag = `[respond message=${message.id} chat=${chatId}]`;
      this.logger.log(`${tag} started (${message.body.length} chars)`);

      const { snapshot, history } = await this.withAge(async (manager) => ({
        snapshot: await this.prepareGraph(manager, chatId),
        history: await this.loadHistory(manager, message),
      }));
      const before = evaluate(snapshot);
      this.logger.log(
        `${tag} graph "${graph}" loaded: ${snapshot.nodes.size} elements, ${snapshot.edges.length} links, state=${before.state}`,
      );

      // Analyzing (LLM, outside a transaction so no connection is held while waiting).
      const { view, refs } = this.toAnalysisView(snapshot, before);
      const analysis = await this.llm.analyze(view, history, message.body);
      this.logger.log(
        `${tag} analysis: ${analysis.elements.length} elements, ${analysis.links.length} links, approved=[${analysis.approved.join(', ')}]`,
      );

      // GenerateDraft, ApplyBounds, CheckApproval → EvaluateGraph (in memory).
      const createdAt = new Date().toISOString();
      const change = applyAnalysis(snapshot, refs, analysis, message.id, createdAt);
      for (const warning of change.warnings) {
        this.logger.warn(`${tag} ${warning}`);
      }
      const after = evaluate(snapshot);
      this.logger.log(
        `${tag} state ${before.state} -> ${after.state}: ${change.nodes.length} new elements, ${change.edges.length} new links, ` +
          `${change.finishedIntents.size} finalized, ${after.issues.length} issues`,
      );

      // Clarifying / ProposingResult / Finalizing: the reply for the evaluated state.
      const reply = await this.llm.respond(this.toReplyContext(snapshot, after, change), history, message.body);
      if (!reply) {
        throw new Error('DeepSeek returned no reply');
      }

      // Graph changes and the reply are stored in one transaction: both or nothing.
      const saved = await this.withAge(async (manager) => {
        await this.persist(manager, chatId, snapshot, change);
        const entity = await manager.save(manager.create(MessageEntity, { chat_id: chatId, role: 'assistant', body: reply }));
        // Bump the chat so the chat list stays ordered by latest activity.
        await manager.update(ChatEntity, chatId, { updated_at: new Date() });
        return entity;
      });

      this.logger.log(`${tag} stored the graph changes and reply ${saved.id} in ${Date.now() - startedAt} ms`);
      return toMessageItem(saved);
    });
  }

  async graph(chat: ChatEntity): Promise<DialogueGraph> {
    const graph = this.toGraphName(chat.id);
    const snapshot = await this.withAge(async (manager) => {
      if (!(await this.graphExists(manager, graph))) {
        return null;
      }
      await this.ensureLabels(manager, graph);
      return this.loadSnapshot(manager, graph);
    });
    if (!snapshot) {
      return { state: 'init', issues: [], elements: [], links: [] };
    }

    const { state, issues, statuses } = evaluate(snapshot);
    return {
      state,
      issues,
      elements: [...snapshot.nodes.values()].map((node) => ({
        uid: node.uid,
        kind: node.kind,
        title: node.title,
        description: node.description,
        messageId: node.messageId,
        createdAt: node.createdAt,
        status: statuses.get(node.uid) ?? 'current',
        ...(node.role ? { role: node.role } : {}),
        ...(node.kind === 'result' ? { approved: node.approved === true } : {}),
        ...(node.boundType ? { boundType: node.boundType, satisfied: node.satisfied !== false } : {}),
      })),
      links: snapshot.edges.map((edge) => ({
        source: edge.from,
        label: LINK_RULES[edge.type].label,
        type: edge.type,
        target: edge.to,
        messageId: edge.messageId,
      })),
    };
  }

  async forget(message: MessageEntity): Promise<void> {
    return this.exclusive(message.chat_id, async () => {
      const graph = this.toGraphName(message.chat_id);
      await this.withAge(async (manager) => {
        if (!(await this.graphExists(manager, graph))) {
          return;
        }
        await this.ensureLabels(manager, graph);
        const snapshot = await this.loadSnapshot(manager, graph);
        const removed = [...snapshot.nodes.values()].filter((node) => node.messageId === message.id);
        const removedUids = new Set(removed.map((node) => node.uid));
        const edges = snapshot.edges.filter((edge) => edge.messageId === message.id);
        const approved = [...snapshot.nodes.values()].filter((node) => node.approvedBy === message.id);
        if (removed.length === 0 && edges.length === 0 && approved.length === 0) {
          return;
        }

        // Keep version paths connected: previous version -> next version (owned by the next version's message).
        for (const node of removed) {
          const incoming = snapshot.edges.find((e) => e.type === 'changed_to' && e.to === node.uid && !removedUids.has(e.from));
          const outgoing = snapshot.edges.find((e) => e.type === 'changed_to' && e.from === node.uid && !removedUids.has(e.to));
          const next = outgoing ? snapshot.nodes.get(outgoing.to) : undefined;
          if (incoming && next) {
            await this.createEdge(manager, graph, snapshot, { from: incoming.from, type: 'changed_to', to: next.uid, messageId: next.messageId }, message.chat_id);
          }
        }
        await this.cypher(manager, graph, `MATCH ()-[e {message_id: $message_id}]->() DELETE e`, { message_id: message.id });
        await this.cypher(manager, graph, `MATCH (v {message_id: $message_id}) DETACH DELETE v`, { message_id: message.id });
        await this.cypher(
          manager,
          graph,
          `MATCH (r:${AGE_VERTEX_LABELS.result} {approved_by: $message_id}) SET r.approved = false, r.approved_by = null`,
          { message_id: message.id },
        );
        this.logger.log(
          `Chat ${message.chat_id}: message ${message.id} forgotten: ${removed.length} elements, ` +
            `${edges.length} links, ${approved.length} approvals`,
        );
      });
    });
  }

  /** The current part of the graph shown to the analysis, with short refs instead of uids. */
  private toAnalysisView(snapshot: Snapshot, evaluation: Evaluation): { view: unknown; refs: Map<string, string> } {
    const refs = new Map<string, string>();
    const refOf = new Map<string, string>();
    const counters = new Map<ElementKind, number>();
    const shown = [...snapshot.nodes.values()]
      .filter((node) => node.role !== 'assistant')
      .filter((node) => {
        const status = evaluation.statuses.get(node.uid);
        return status === 'current' || (status === 'finished' && node.kind === 'intent');
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const node of shown) {
      const count = (counters.get(node.kind) ?? 0) + 1;
      counters.set(node.kind, count);
      const ref = `${node.kind}${count}`;
      refs.set(ref, node.uid);
      refOf.set(node.uid, ref);
    }

    const describe = (node: DialogueNode) => ({
      ref: refOf.get(node.uid),
      title: node.title,
      ...(node.description ? { description: node.description } : {}),
      ...(node.boundType ? { type: node.boundType } : {}),
      ...(node.boundType === 'requires' ? { satisfied: node.satisfied !== false } : {}),
    });
    const intents = shown
      .filter((node) => node.kind === 'intent')
      .map((node) => {
        const result = currentResult(snapshot, evaluation.statuses, node.uid);
        return {
          ...describe(node),
          status: evaluation.statuses.get(node.uid),
          result: result ? { ...describe(result), approved: result.approved === true } : null,
        };
      });
    const view = {
      intents,
      results: shown.filter((node) => node.kind === 'result').map(describe),
      objects: shown.filter((node) => node.kind === 'object').map(describe),
      aspects: shown.filter((node) => node.kind === 'aspect').map(describe),
      bounds: shown.filter((node) => node.kind === 'bound').map(describe),
      reasons: shown.filter((node) => node.kind === 'reason').map(describe),
      links: snapshot.edges
        .filter((edge) => refOf.has(edge.from) && refOf.has(edge.to) && edge.type !== 'draft')
        .map((edge) => ({ source: refOf.get(edge.from), type: edge.type, target: refOf.get(edge.to) })),
    };
    return { view, refs };
  }

  /** What the reply has to know: the state, its issues and the open/just finished intents. */
  private toReplyContext(snapshot: Snapshot, evaluation: Evaluation, change: Change): unknown {
    const title = (uid: string) => snapshot.nodes.get(uid)?.title ?? '';
    const linked = (uid: string, types: LinkType[]) =>
      snapshot.edges
        .filter((edge) => edge.from === uid && types.includes(edge.type) && evaluation.statuses.get(edge.to) === 'current')
        .map((edge) => snapshot.nodes.get(edge.to)!)
        .filter(Boolean);
    const intent = (node: DialogueNode) => {
      const result = currentResult(snapshot, evaluation.statuses, node.uid);
      return {
        intent: { title: node.title, description: node.description },
        result: result ? { title: result.title, description: result.description, approved: result.approved === true } : null,
        draft_changed: change.draftedIntents.has(node.uid),
        objects: linked(node.uid, ['involve']).map((object) => ({
          title: object.title,
          description: object.description,
          aspects: linked(object.uid, ['contains']).map((aspect) => aspect.title),
        })),
        bounds: linked(node.uid, ['requires', 'constraints_by']).map((bound) => ({
          type: bound.boundType,
          summary: bound.title,
          ...(bound.boundType === 'requires' ? { satisfied: bound.satisfied !== false } : {}),
        })),
      };
    };
    return {
      state: evaluation.state,
      issues: evaluation.issues.map((issue) => ({ kind: issue.kind, summary: issue.summary, elements: issue.elements.map(title) })),
      intents: evaluation.active.map(intent),
      finalized: [...change.finishedIntents].map((uid) => intent(snapshot.nodes.get(uid)!)),
      deferred_approvals: change.deferredApprovals,
    };
  }

  /** Stores the elements, links and approvals of one change. */
  private async persist(manager: EntityManager, chatId: string, snapshot: Snapshot, change: Change): Promise<void> {
    const graph = this.toGraphName(chatId);
    for (const node of change.nodes) {
      await this.createVertex(manager, graph, node, chatId);
    }
    for (const edge of change.edges) {
      await this.createEdge(manager, graph, snapshot, edge, chatId);
    }
    for (const uid of change.approvals) {
      const result = snapshot.nodes.get(uid);
      await this.cypher(
        manager,
        graph,
        `MATCH (r:${result?.label ?? AGE_VERTEX_LABELS.result} {uid: $uid}) SET r.approved = true, r.approved_by = $message_id`,
        { uid, message_id: result?.approvedBy ?? '' },
      );
    }
  }

  /** Graph with its labels and the assistant's static intent; returns its snapshot. */
  private async prepareGraph(manager: EntityManager, chatId: string): Promise<Snapshot> {
    const graph = this.toGraphName(chatId);
    await this.ensureGraph(manager, graph);
    const snapshot = await this.loadSnapshot(manager, graph);
    const hasAssistantIntent = [...snapshot.nodes.values()].some((node) => node.kind === 'intent' && node.role === 'assistant');
    if (!hasAssistantIntent) {
      const node: DialogueNode = {
        uid: randomUUID(),
        kind: 'intent',
        label: AGE_VERTEX_LABELS.intent,
        title: ASSISTANT_INTENT.title,
        description: ASSISTANT_INTENT.description,
        messageId: '',
        createdAt: new Date().toISOString(),
        role: 'assistant',
      };
      await this.createVertex(manager, graph, node, chatId);
      snapshot.nodes.set(node.uid, node);
      this.logger.log(`Chat ${chatId}: assistant intent created`);
    }
    return snapshot;
  }

  private async loadHistory(manager: EntityManager, message: MessageEntity): Promise<PromptMessage[]> {
    const rows = await manager
      .createQueryBuilder(MessageEntity, 'm')
      .where('m.chat_id = :chatId', { chatId: message.chat_id })
      .andWhere('m.id <> :id', { id: message.id })
      .andWhere('m.created_at <= :createdAt', { createdAt: message.created_at })
      .orderBy('m.created_at', 'DESC')
      .limit(HISTORY_SIZE)
      .getMany();
    return rows.reverse().map((row) => ({ role: row.role, body: row.body }));
  }

  /**
   * Runs `fn` after every earlier operation of the same chat has finished (in this process),
   * so concurrent messages never build on the same stale snapshot.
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

  private async loadSnapshot(manager: EntityManager, graph: string): Promise<Snapshot> {
    // Sequential: all queries share the transaction's single connection.
    const vertices = await this.cypher<[string, Record<string, unknown> | null]>(
      manager,
      graph,
      `MATCH (v) RETURN label(v), properties(v)`,
      {},
      ['vertex_label', 'props'],
    );
    const nodes = new Map<string, DialogueNode>();
    for (const [label, props] of vertices) {
      const node = this.toNode(label, props ?? {});
      if (node) {
        nodes.set(node.uid, node);
      }
    }

    const rows = await this.cypher<[string, string, Record<string, unknown> | null, string]>(
      manager,
      graph,
      `MATCH (a)-[e]->(b) RETURN a.uid, label(e), properties(e), b.uid`,
      {},
      ['from_uid', 'edge_label', 'props', 'to_uid'],
    );
    const edges: DialogueEdge[] = [];
    for (const [from, label, props, to] of rows) {
      const type = FAMILY_BY_LABEL.has(label) ? props?.type : LEGACY_EDGES[label];
      if (isLinkType(type) && nodes.has(from) && nodes.has(to)) {
        edges.push({ from, type, to, messageId: typeof props?.message_id === 'string' ? props.message_id : '' });
      }
    }
    return { nodes, edges };
  }

  private toNode(label: string, props: Record<string, unknown>): DialogueNode | null {
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const uid = text(props.uid);
    const kind = label === LEGACY_VERTEX ? 'object' : KIND_BY_LABEL.get(label);
    if (!uid || !kind) {
      return null;
    }
    return {
      uid,
      kind,
      label,
      title: text(props.title) || text(props.name),
      description: text(props.description),
      messageId: text(props.message_id),
      createdAt: text(props.created_at),
      ...(kind === 'intent' ? { role: (props.role === 'assistant' ? 'assistant' : 'user') as ParticipantRole } : {}),
      ...(kind === 'result' ? { approved: props.approved === true, ...(text(props.approved_by) ? { approvedBy: text(props.approved_by) } : {}) } : {}),
      ...(kind === 'bound'
        ? { boundType: (props.bound_type === 'requires' ? 'requires' : 'constraints_by') as BoundType, satisfied: props.satisfied !== false }
        : {}),
    };
  }

  private async createVertex(manager: EntityManager, graph: string, node: DialogueNode, chatId: string): Promise<void> {
    const props: Record<string, unknown> = {
      uid: node.uid,
      title: node.title,
      description: node.description,
      chat_id: chatId,
      message_id: node.messageId,
      created_at: node.createdAt,
      ...(node.role ? { role: node.role } : {}),
      ...(node.kind === 'result' ? { approved: node.approved === true } : {}),
      ...(node.boundType ? { bound_type: node.boundType, satisfied: node.satisfied !== false } : {}),
    };
    // Property keys are fixed identifiers above; values go through parameters.
    const assignments = Object.keys(props).map((key) => `${key}: $${key}`).join(', ');
    await this.cypher(manager, graph, `CREATE (:${node.label} {${assignments}})`, props);
  }

  private async createEdge(manager: EntityManager, graph: string, snapshot: Snapshot, edge: DialogueEdge, chatId: string): Promise<void> {
    const from = snapshot.nodes.get(edge.from);
    const to = snapshot.nodes.get(edge.to);
    if (!from || !to) {
      this.logger.warn(`Chat ${chatId}: link ${edge.from} -[${edge.type}]-> ${edge.to} skipped: unknown element`);
      return;
    }
    const label = AGE_EDGE_LABELS[LINK_RULES[edge.type].label];
    await this.cypher(
      manager,
      graph,
      `MATCH (a:${from.label} {uid: $from}), (b:${to.label} {uid: $to})
       CREATE (a)-[:${label} {type: $type, chat_id: $chat_id, message_id: $message_id}]->(b)`,
      { from: edge.from, to: edge.to, type: edge.type, chat_id: chatId, message_id: edge.messageId },
    );
  }

  /**
   * Runs a Cypher query on a graph with parameters passed as one agtype map (`$name` inside the query).
   * Returned columns must be scalars or maps, which agtype prints as JSON.
   * `graph` is always produced by {@link toGraphName} and labels are constants, so both are safe to inline.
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
    if (value === null || value === undefined) {
      return null;
    }
    // Maps and lists may carry a type annotation suffix such as `::vertex`; scalars print as plain JSON.
    return JSON.parse(value.replace(/::[a-z]+$/, ''));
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
    await this.ensureLabels(manager, graph);
  }

  private async ensureLabels(manager: EntityManager, graph: string): Promise<void> {
    const labels = [
      ...Object.values(AGE_VERTEX_LABELS).map((label) => [label, 'create_vlabel'] as const),
      ...Object.values(AGE_EDGE_LABELS).map((label) => [label, 'create_elabel'] as const),
    ];
    const existing = await manager.query<Array<{ name: string }>>(
      `SELECT l.name FROM ag_catalog.ag_label l JOIN ag_catalog.ag_graph g ON l.graph = g.graphid WHERE g.name = $1`,
      [graph],
    );
    const names = new Set(existing.map((row) => row.name));
    for (const [label, create] of labels) {
      if (!names.has(label)) {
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
