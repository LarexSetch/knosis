export interface Document {
  elements: Element[];
  relations: Relation[];
  contexts: Context[];
}

export interface Element {
  label: string; // system label of the element (unique)
  name: string;
  summary: string;
  meta: ElementMeta;
  associations: Association[];
}

export interface ElementMeta {
  color: string;
  position: {
    x: number;
    y: number;
  };
}

export interface Relation {
  label: string; // system label of the relation
  name: string;
  summary: string;
  sourceElementLabel: string;
  targetElementLabel: string;
}

export interface Association {
  label: string; // system label of the association
  name: string;
  summary: string;
  elementLabels: string[];
  elementsAll: boolean;
}

export interface Context {
  label: string; // system label of the context
  name: string;
  summary: string;
}
