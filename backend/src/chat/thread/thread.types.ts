/**
 * Dialogue graph model: every chat is a graph of immutable vertices (dialogue objects) connected by
 * typed relations. A change never edits a vertex: it adds a new one and a `transform_to` edge to it.
 * Raw messages stay in the `message` table; every vertex and edge points to the message it came from.
 */

/** Vertex kinds. `Message` vertices are the rows of the `message` table, referenced by `messageId`. */
export type ElementKind = 'intent' | 'result' | 'object' | 'aspect' | 'reason' | 'bound';

/** Edge families (AGE edge labels). `has_result` links an intent to its draft results. */
export type LinkLabel = 'transform_to' | 'extends_by' | 'bounds_by' | 'has_result';

export type TransformType = 'changed_to' | 'merged_into' | 'alternative_to' | 'removed_by' | 'finished_with';
export type ExtendsType = 'relates_to' | 'contains' | 'involve';
export type BoundsType = 'requires' | 'constraints_by' | 'depends_on' | 'conflicts_with';
/** `draft`: the `has_result` edge from an intent to a (not yet approved) result. */
export type LinkType = TransformType | ExtendsType | BoundsType | 'draft';

/** `Bound.type`: a condition the intent needs, or a constraint it must respect. */
export type BoundType = 'requires' | 'constraints_by';

export type ParticipantRole = 'user' | 'assistant';

/**
 * Where an element is in its life:
 * `current` (latest version), `changed`/`merged` (replaced by a newer element),
 * `removed` (cancelled, with a Reason), `finished` (intent that ended with an approved Result).
 */
export type ElementStatus = 'current' | 'changed' | 'merged' | 'removed' | 'finished';

/**
 * State of the dialogue after the last message (see the workflow FSM):
 * `init` – nothing to work with yet; `clarifying` – the graph has alternatives, conflicts or unmet
 * requirements; `proposing` – a draft result waits for the user's confirmation;
 * `finished` – every user intent ended with an approved result.
 */
export type DialogueState = 'init' | 'clarifying' | 'proposing' | 'finished';

/** One immutable vertex of the dialogue graph. */
export interface DialogueElement {
  uid: string;
  kind: ElementKind;
  /** Title (Intent, Result, Object) or summary (Aspect, Reason, Bound). */
  title: string;
  description: string;
  messageId: string;
  createdAt: string;
  status: ElementStatus;
  /** Intent: whose intent it is. */
  role?: ParticipantRole;
  /** Result: confirmed by the user. */
  approved?: boolean;
  /** Bound: condition or constraint. */
  boundType?: BoundType;
  /** Bound of type `requires`: false while the condition is still unknown (an "empty requires"). */
  satisfied?: boolean;
}

/** A typed edge between two elements, by `uid`. */
export interface DialogueLink {
  source: string;
  label: LinkLabel;
  type: LinkType;
  target: string;
  messageId: string;
}

export type DialogueIssueKind = 'no_intent' | 'alternative' | 'conflict' | 'unmet_requirement';

/** Something the assistant has to clarify before a result can be proposed or approved. */
export interface DialogueIssue {
  kind: DialogueIssueKind;
  /** Uids of the elements involved. */
  elements: string[];
  summary: string;
}

/** The whole dialogue graph of a chat with its evaluated state. */
export interface DialogueGraph {
  state: DialogueState;
  issues: DialogueIssue[];
  elements: DialogueElement[];
  links: DialogueLink[];
}
