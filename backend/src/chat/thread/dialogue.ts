import { randomUUID } from 'node:crypto';
import type {
  BoundType,
  DialogueIssue,
  DialogueState,
  ElementKind,
  ElementStatus,
  LinkLabel,
  LinkType,
  ParticipantRole,
} from './thread.types';

/**
 * Pure dialogue-graph logic, independent of storage and LLM:
 * the relation schema, element statuses, graph evaluation (the FSM's EvaluateGraph choice)
 * and applying one analysis of a user message to the graph.
 */

export const ELEMENT_KINDS: readonly ElementKind[] = ['intent', 'result', 'object', 'aspect', 'reason', 'bound'];

/** The assistant's own intent, defined statically. */
export const ASSISTANT_INTENT = {
  title: 'Help to systematize the posed question',
  description: 'The assistant helps the user to systematize the question they posed and bring it to an approved result.',
};

interface LinkRule {
  label: LinkLabel;
  from: readonly ElementKind[];
  to: readonly ElementKind[];
  /** Both ends must be of the same kind (versions, merges, alternatives). */
  sameKind?: boolean;
  /** Created by the workflow itself, never accepted from the LLM. */
  system?: boolean;
}

const VERSIONED: readonly ElementKind[] = ['intent', 'result', 'object', 'aspect', 'reason', 'bound'];

/** Which edge types may connect which vertex kinds. */
export const LINK_RULES: Record<LinkType, LinkRule> = {
  changed_to: { label: 'transform_to', from: VERSIONED, to: VERSIONED, sameKind: true },
  merged_into: { label: 'transform_to', from: ['intent', 'object'], to: ['intent', 'object'], sameKind: true },
  alternative_to: { label: 'transform_to', from: ['intent', 'object'], to: ['intent', 'object'], sameKind: true },
  removed_by: { label: 'transform_to', from: ['intent', 'object', 'aspect', 'bound'], to: ['reason'] },
  finished_with: { label: 'transform_to', from: ['intent'], to: ['result'], system: true },
  relates_to: { label: 'extends_by', from: ['object'], to: ['object'] },
  contains: { label: 'extends_by', from: ['object'], to: ['aspect'] },
  involve: { label: 'extends_by', from: ['intent', 'result'], to: ['object'] },
  requires: { label: 'bounds_by', from: ['intent'], to: ['bound'] },
  constraints_by: { label: 'bounds_by', from: ['intent', 'object'], to: ['bound'] },
  depends_on: { label: 'bounds_by', from: ['object'], to: ['object'] },
  conflicts_with: { label: 'bounds_by', from: ['object'], to: ['object'] },
  draft: { label: 'has_result', from: ['intent'], to: ['result'], system: true },
};

export function isLinkType(value: unknown): value is LinkType {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LINK_RULES, value);
}

export function isElementKind(value: unknown): value is ElementKind {
  return typeof value === 'string' && (ELEMENT_KINDS as readonly string[]).includes(value);
}

/** One vertex as stored. `label` is the AGE vertex label it is stored under. */
export interface DialogueNode {
  uid: string;
  kind: ElementKind;
  label: string;
  title: string;
  description: string;
  messageId: string;
  createdAt: string;
  role?: ParticipantRole;
  approved?: boolean;
  /** Message whose confirmation approved this result (cleared when that message is deleted). */
  approvedBy?: string;
  boundType?: BoundType;
  satisfied?: boolean;
}

export interface DialogueEdge {
  from: string;
  type: LinkType;
  to: string;
  messageId: string;
}

export interface Snapshot {
  nodes: Map<string, DialogueNode>;
  edges: DialogueEdge[];
}

export function edgeKey(edge: Pick<DialogueEdge, 'from' | 'type' | 'to'>): string {
  return `${edge.from}|${edge.type}|${edge.to}`;
}

/** Status of every element, from its outgoing `transform_to` edges. */
export function computeStatuses(snapshot: Snapshot): Map<string, ElementStatus> {
  const rank: Record<ElementStatus, number> = { current: 0, changed: 1, merged: 2, finished: 3, removed: 4 };
  const byType: Partial<Record<LinkType, ElementStatus>> = {
    changed_to: 'changed',
    merged_into: 'merged',
    finished_with: 'finished',
    removed_by: 'removed',
  };
  const statuses = new Map<string, ElementStatus>();
  for (const uid of snapshot.nodes.keys()) {
    statuses.set(uid, 'current');
  }
  for (const edge of snapshot.edges) {
    const status = byType[edge.type];
    const before = statuses.get(edge.from);
    if (status && before && rank[status] > rank[before]) {
      statuses.set(edge.from, status);
    }
  }
  return statuses;
}

/** The newest current result drafted for an intent. */
export function currentResult(
  snapshot: Snapshot,
  statuses: Map<string, ElementStatus>,
  intentUid: string,
): DialogueNode | undefined {
  return snapshot.edges
    .filter((edge) => edge.from === intentUid && (edge.type === 'draft' || edge.type === 'finished_with'))
    .map((edge) => snapshot.nodes.get(edge.to))
    .filter((node): node is DialogueNode => !!node && statuses.get(node.uid) === 'current')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

export interface Evaluation {
  state: DialogueState;
  issues: DialogueIssue[];
  statuses: Map<string, ElementStatus>;
  /** Current user intents that are not finished yet. */
  active: DialogueNode[];
  /** User intents that ended with an approved result. */
  finished: DialogueNode[];
}

/**
 * EvaluateGraph: alternatives, conflicts or unmet requirements → `clarifying`;
 * otherwise an open intent → `proposing`; every intent finished → `finished`.
 */
export function evaluate(snapshot: Snapshot): Evaluation {
  const statuses = computeStatuses(snapshot);
  const isCurrent = (uid: string) => statuses.get(uid) === 'current';
  const title = (uid: string) => `"${snapshot.nodes.get(uid)?.title ?? uid}"`;
  const userIntents = [...snapshot.nodes.values()].filter((node) => node.kind === 'intent' && node.role !== 'assistant');
  const active = userIntents.filter((node) => isCurrent(node.uid));
  const finished = userIntents.filter((node) => statuses.get(node.uid) === 'finished');

  const issues: DialogueIssue[] = [];
  for (const edge of snapshot.edges) {
    if (!isCurrent(edge.from) || !isCurrent(edge.to)) {
      continue;
    }
    if (edge.type === 'alternative_to') {
      issues.push({
        kind: 'alternative',
        elements: [edge.from, edge.to],
        summary: `${title(edge.to)} and ${title(edge.from)} are alternatives: one has to be chosen`,
      });
    } else if (edge.type === 'conflicts_with') {
      issues.push({
        kind: 'conflict',
        elements: [edge.from, edge.to],
        summary: `${title(edge.from)} conflicts with ${title(edge.to)}`,
      });
    } else if (edge.type === 'requires') {
      const bound = snapshot.nodes.get(edge.to);
      if (bound && bound.satisfied === false) {
        issues.push({
          kind: 'unmet_requirement',
          elements: [edge.from, edge.to],
          summary: `${title(edge.from)} requires ${title(edge.to)}, which is not known yet`,
        });
      }
    }
  }
  if (active.length === 0 && finished.length === 0) {
    const hasContent = [...snapshot.nodes.values()].some((node) => node.kind !== 'intent' || node.role !== 'assistant');
    if (hasContent) {
      issues.push({ kind: 'no_intent', elements: [], summary: 'The user intent is not identified yet' });
    }
  }

  let state: DialogueState;
  if (issues.length > 0) {
    state = 'clarifying';
  } else if (active.length > 0) {
    state = 'proposing';
  } else if (finished.length > 0) {
    state = 'finished';
  } else {
    state = 'init';
  }
  return { state, issues, statuses, active, finished };
}

/** An element proposed by the analysis; `ref` names it inside the analysis (`new…`). */
export interface ProposedElement {
  ref: string;
  kind: ElementKind;
  title: string;
  description: string;
  boundType?: BoundType;
  satisfied?: boolean;
  /** Result: ref of the intent it is the draft result of. */
  intent?: string;
}

export interface ProposedLink {
  source: string;
  type: LinkType;
  target: string;
}

/** Output of the Analyzing step (ExtractEntities, GenerateDraft, ApplyBounds, CheckApproval). */
export interface Analysis {
  elements: ProposedElement[];
  links: ProposedLink[];
  /** Refs of intents whose current draft result the user confirmed in the message. */
  approved: string[];
}

/** What one message changed in the graph. */
export interface Change {
  nodes: DialogueNode[];
  edges: DialogueEdge[];
  /** Result uids approved by the message. */
  approvals: string[];
  /** Intent uids whose draft result was created or changed by the message. */
  draftedIntents: Set<string>;
  /** Intent uids finished by the message (Intent -finished_with-> Result). */
  finishedIntents: Set<string>;
  /** Approvals that were not applied, with the reason (for the reply and the log). */
  deferredApprovals: string[];
  warnings: string[];
}

/**
 * Applies an analysis to the snapshot (in place) and returns what changed:
 * new elements, validated links, inherited links of new versions, draft results
 * (kept as they are when unchanged) and, when the graph has no contradictions,
 * the approvals (Intent -finished_with-> Result).
 */
export function applyAnalysis(
  snapshot: Snapshot,
  refs: Map<string, string>,
  analysis: Analysis,
  messageId: string,
  createdAt: string,
): Change {
  const change: Change = {
    nodes: [],
    edges: [],
    approvals: [],
    draftedIntents: new Set(),
    finishedIntents: new Set(),
    deferredApprovals: [],
    warnings: [],
  };
  const before = computeStatuses(snapshot);
  const addEdge = (edge: Omit<DialogueEdge, 'messageId'>): void => {
    const key = edgeKey(edge);
    if (edge.from !== edge.to && !snapshot.edges.some((existing) => edgeKey(existing) === key)) {
      snapshot.edges.push({ ...edge, messageId });
    }
  };
  const isNew = (uid: string) => snapshot.nodes.get(uid)?.messageId === messageId;

  // ExtractEntities: new vertices.
  const pendingResults: Array<{ ref: string; node: DialogueNode; intentRef: string | undefined }> = [];
  const resolveRef = new Map(refs);
  for (const element of analysis.elements) {
    if (resolveRef.has(element.ref)) {
      change.warnings.push(`duplicate ref "${element.ref}" skipped`);
      continue;
    }
    const node: DialogueNode = {
      uid: randomUUID(),
      kind: element.kind,
      label: AGE_VERTEX_LABELS[element.kind],
      title: element.title,
      description: element.description,
      messageId,
      createdAt,
      ...(element.kind === 'intent' ? { role: 'user' as const } : {}),
      ...(element.kind === 'result' ? { approved: false } : {}),
      ...(element.kind === 'bound'
        ? {
            boundType: element.boundType ?? 'constraints_by',
            satisfied: element.boundType === 'requires' ? element.satisfied === true : true,
          }
        : {}),
    };
    resolveRef.set(element.ref, node.uid);
    snapshot.nodes.set(node.uid, node);
    if (node.kind === 'result') {
      pendingResults.push({ ref: element.ref, node, intentRef: element.intent });
    }
  }

  // Links proposed by the analysis, checked against the schema.
  const versioned = new Set<string>();
  for (const link of analysis.links) {
    const from = resolveRef.get(link.source);
    const to = resolveRef.get(link.target);
    const source = from ? snapshot.nodes.get(from) : undefined;
    const target = to ? snapshot.nodes.get(to) : undefined;
    const rule = LINK_RULES[link.type];
    const describe = `${link.source} -[${link.type}]-> ${link.target}`;
    if (!source || !target) {
      change.warnings.push(`${describe}: unknown ref`);
      continue;
    }
    if (rule.system || !rule.from.includes(source.kind) || !rule.to.includes(target.kind) || (rule.sameKind && source.kind !== target.kind)) {
      change.warnings.push(`${describe}: ${source.kind} -> ${target.kind} is not allowed`);
      continue;
    }
    if (source.role === 'assistant' || target.role === 'assistant') {
      change.warnings.push(`${describe}: the assistant intent is fixed`);
      continue;
    }
    if (rule.label === 'transform_to' && !isNew(source.uid) && before.get(source.uid) !== 'current') {
      change.warnings.push(`${describe}: source is not current`);
      continue;
    }
    if (link.type === 'changed_to') {
      // A new version is always a new element, and an element gets at most one new version per message.
      if (!isNew(target.uid) || versioned.has(source.uid)) {
        change.warnings.push(`${describe}: target must be a new element and the only new version`);
        continue;
      }
      versioned.add(source.uid);
    }
    addEdge({ from: source.uid, type: link.type, to: target.uid });
  }

  const replacement = (): Map<string, string> =>
    new Map(
      snapshot.edges
        .filter((edge) => edge.type === 'changed_to' || edge.type === 'merged_into')
        .map((edge) => [edge.from, edge.to]),
    );
  const finalOf = (uid: string, map: Map<string, string>): string => {
    const seen = new Set<string>();
    let current = uid;
    while (map.has(current) && !seen.has(current)) {
      seen.add(current);
      current = map.get(current)!;
    }
    return current;
  };

  // GenerateDraft + CheckGraphDiff: a result is a new version of the intent's current result,
  // or nothing when it does not differ from it (KeepDraft).
  for (const { ref, node, intentRef } of pendingResults) {
    // The result this one explicitly replaces, if the analysis linked them with `changed_to`.
    const replaced = snapshot.edges.find((edge) => edge.type === 'changed_to' && edge.to === node.uid);
    const replacedResult = replaced ? snapshot.nodes.get(replaced.from) : undefined;
    const intentUid =
      (intentRef ? resolveRef.get(intentRef) : undefined) ??
      snapshot.edges.find((edge) => edge.type === 'draft' && edge.to === replacedResult?.uid)?.from;
    const intent = intentUid ? snapshot.nodes.get(finalOf(intentUid, replacement())) : undefined;
    if (!intent || intent.kind !== 'intent' || intent.role === 'assistant') {
      change.warnings.push(`result "${node.title}": unknown intent "${intentRef ?? ''}", dropped`);
      dropNode(snapshot, node.uid);
      resolveRef.delete(ref);
      continue;
    }
    const statuses = computeStatuses(snapshot);
    const previous =
      replacedResult ?? currentResult(snapshot, statuses, intent.uid) ?? findInheritedResult(snapshot, statuses, intent.uid);
    if (previous && previous.title.trim() === node.title.trim() && previous.description.trim() === node.description.trim()) {
      // Unchanged: keep the current draft and point links of the dropped duplicate to it.
      dropNode(snapshot, node.uid, previous.uid);
      resolveRef.set(ref, previous.uid);
      continue;
    }
    if (previous) {
      addEdge({ from: previous.uid, type: 'changed_to', to: node.uid });
    }
    addEdge({ from: intent.uid, type: 'draft', to: node.uid });
    change.draftedIntents.add(intent.uid);
  }

  // New versions and merge targets inherit the links of the elements they replace.
  const map = replacement();
  const statuses = computeStatuses(snapshot);
  const replacedNow = new Set(
    snapshot.edges
      .filter((e) => e.messageId === messageId && (e.type === 'changed_to' || e.type === 'merged_into'))
      .map((e) => e.from),
  );
  for (const edge of [...snapshot.edges]) {
    if (LINK_RULES[edge.type].label === 'transform_to') {
      continue;
    }
    if (!replacedNow.has(edge.from) && !replacedNow.has(edge.to)) {
      continue;
    }
    const from = finalOf(edge.from, map);
    const to = finalOf(edge.to, map);
    if (statuses.get(from) !== 'current' || statuses.get(to) !== 'current') {
      continue;
    }
    if (edge.type === 'draft' && edge.from !== from && currentResult(snapshot, statuses, from) && !replacedNow.has(edge.to)) {
      continue; // a merge target keeps its own draft result
    }
    addEdge({ from, type: edge.type, to });
  }

  // Every open user intent has a draft result.
  const afterStatuses = computeStatuses(snapshot);
  for (const intent of snapshot.nodes.values()) {
    if (intent.kind !== 'intent' || intent.role === 'assistant' || afterStatuses.get(intent.uid) !== 'current') {
      continue;
    }
    if (!currentResult(snapshot, afterStatuses, intent.uid)) {
      const node: DialogueNode = {
        uid: randomUUID(),
        kind: 'result',
        label: AGE_VERTEX_LABELS.result,
        title: intent.title,
        description: intent.description,
        messageId,
        createdAt,
        approved: false,
      };
      snapshot.nodes.set(node.uid, node);
      addEdge({ from: intent.uid, type: 'draft', to: node.uid });
      change.draftedIntents.add(intent.uid);
      change.warnings.push(`intent "${intent.title}" had no draft result: placeholder created`);
    }
  }

  // CheckApproval → Finalizing, only without contradictions and for a draft the user has already seen.
  const evaluation = evaluate(snapshot);
  for (const ref of new Set(analysis.approved)) {
    const uid = resolveRef.get(ref);
    const intent = uid ? snapshot.nodes.get(finalOf(uid, map)) : undefined;
    if (!intent || intent.kind !== 'intent' || intent.role === 'assistant') {
      change.warnings.push(`approval of unknown intent "${ref}" ignored`);
      continue;
    }
    if (evaluation.statuses.get(intent.uid) !== 'current') {
      change.deferredApprovals.push(`"${intent.title}": the intent is not open`);
      continue;
    }
    const result = currentResult(snapshot, evaluation.statuses, intent.uid);
    if (!result) {
      change.deferredApprovals.push(`"${intent.title}": there is no draft result`);
    } else if (change.draftedIntents.has(intent.uid)) {
      change.deferredApprovals.push(`"${intent.title}": the draft result changed with this message and must be confirmed again`);
    } else if (evaluation.issues.length > 0) {
      change.deferredApprovals.push(`"${intent.title}": contradictions have to be clarified first`);
    } else {
      result.approved = true;
      result.approvedBy = messageId;
      change.approvals.push(result.uid);
      addEdge({ from: intent.uid, type: 'finished_with', to: result.uid });
      change.finishedIntents.add(intent.uid);
    }
  }

  change.nodes = [...snapshot.nodes.values()].filter((node) => node.messageId === messageId);
  change.edges = snapshot.edges.filter((edge) => edge.messageId === messageId);
  return change;
}

/** AGE vertex label per kind. */
export const AGE_VERTEX_LABELS: Record<ElementKind, string> = {
  intent: 'Intent',
  result: 'Result',
  object: 'Object',
  aspect: 'Aspect',
  reason: 'Reason',
  bound: 'Bound',
};

/** AGE edge label per edge family. */
export const AGE_EDGE_LABELS: Record<LinkLabel, string> = {
  transform_to: 'TransformTo',
  extends_by: 'ExtendsBy',
  bounds_by: 'BoundsBy',
  has_result: 'HasResult',
};

/** The result of the intent this one replaces, when the new intent version has no draft yet. */
function findInheritedResult(
  snapshot: Snapshot,
  statuses: Map<string, ElementStatus>,
  intentUid: string,
): DialogueNode | undefined {
  const previous = snapshot.edges.filter(
    (edge) => edge.to === intentUid && (edge.type === 'changed_to' || edge.type === 'merged_into'),
  );
  for (const edge of previous) {
    const result = currentResult(snapshot, statuses, edge.from);
    if (result) {
      return result;
    }
  }
  return undefined;
}

/** Removes a node created by this message; its links move to `replaceWith` or are dropped. */
function dropNode(snapshot: Snapshot, uid: string, replaceWith?: string): void {
  snapshot.nodes.delete(uid);
  const edges = snapshot.edges;
  snapshot.edges = [];
  for (const edge of edges) {
    let moved = edge;
    if (edge.from === uid || edge.to === uid) {
      if (!replaceWith) {
        continue;
      }
      moved = { ...edge, from: edge.from === uid ? replaceWith : edge.from, to: edge.to === uid ? replaceWith : edge.to };
    }
    if (moved.from !== moved.to && !snapshot.edges.some((existing) => edgeKey(existing) === edgeKey(moved))) {
      snapshot.edges.push(moved);
    }
  }
}
