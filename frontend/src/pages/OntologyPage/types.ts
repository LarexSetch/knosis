import type {
  Association as OntologyAssociation,
  Context as OntologyContext,
  Document as OntologyDocument,
  Element as OntologyElement,
  Relation as OntologyRelation,
} from '../../../../backend/src/ontology/dto/ontology.dto';

export type {
  OntologyAssociation,
  OntologyContext,
  OntologyDocument,
  OntologyElement,
  OntologyRelation,
};

export type OntologyListItem = {
  id: string;
  name: string;
};

export type GraphSelection =
  | { kind: 'vertex'; label: string }
  | { kind: 'edge'; index: number }
  | { kind: 'draft-vertex' }
  | { kind: 'draft-edge' }
  | null;

export type DraftNewGraphItem =
  | { kind: 'vertex'; element: OntologyElement }
  | { kind: 'edge'; relation: OntologyRelation }
  | null;

export type ElementUpdateTarget =
  | { kind: 'vertex'; previousLabel: string }
  | { kind: 'edge'; index: number };
