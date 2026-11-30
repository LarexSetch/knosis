import { ontologyService, type OntologyService } from '../../api/ontologyService';
import type {
  CreateOntologyRequest,
  UpdateOntologyRequest,
} from '../../../../backend/src/ontology/dto/requests.dto';
import type {
  CreateOntologyResponse,
  GetOntologyResponse,
  OntologySummaryItem,
  UpdateOntologyResponse,
} from '../../../../backend/src/ontology/dto/responses.dto';
import { createEmptyDocument } from './mockData';
import type {
  ElementUpdateTarget,
  OntologyAssociation,
  OntologyContext,
  OntologyDocument,
  OntologyElement,
  OntologyListItem,
  OntologyRelation,
} from './types';

export interface LoadedOntology {
  ontology: OntologyListItem;
  document: OntologyDocument;
}

export interface CreateOntologyParams {
  id?: string;
  name?: string;
  document?: OntologyDocument;
}

export interface UpdateOntologyParams {
  name?: string;
  document?: OntologyDocument;
}

type OntologyResponse = CreateOntologyResponse | GetOntologyResponse | UpdateOntologyResponse;

type LegacyAssociation = Partial<OntologyAssociation> & { id?: string; elementIds?: string[] };
type LegacyElement = Partial<OntologyElement> & { id?: string; associations?: LegacyAssociation[] };
type LegacyRelation = Partial<OntologyRelation> & {
  id?: string;
  sourceElementId?: string;
  targetElementId?: string;
};
type LegacyContext = Partial<OntologyContext> & { id?: string };

function normalizeAssociation(association: LegacyAssociation): OntologyAssociation {
  return {
    label: association.label ?? association.id ?? '',
    name: association.name ?? '',
    summary: association.summary ?? '',
    elementLabels: association.elementLabels ?? association.elementIds ?? [],
    elementsAll: association.elementsAll ?? false,
  };
}

function normalizeElement(element: LegacyElement): OntologyElement {
  return {
    label: element.label ?? element.id ?? '',
    name: element.name ?? '',
    summary: element.summary ?? '',
    meta: {
      color: element.meta?.color ?? '#525252',
      position: element.meta?.position ?? { x: 80, y: 80 },
    },
    associations: (element.associations ?? []).map(normalizeAssociation),
  };
}

function normalizeRelation(relation: LegacyRelation): OntologyRelation {
  return {
    label: relation.label ?? relation.id ?? '',
    name: relation.name ?? '',
    summary: relation.summary ?? '',
    sourceElementLabel: relation.sourceElementLabel ?? relation.sourceElementId ?? '',
    targetElementLabel: relation.targetElementLabel ?? relation.targetElementId ?? '',
  };
}

function normalizeContext(context: LegacyContext): OntologyContext {
  return {
    label: context.label ?? context.id ?? '',
    name: context.name ?? '',
    summary: context.summary ?? '',
  };
}

/**
 * Maps a backend summary or full ontology DTO to the sidebar list item shape.
 */
export function toOntologyListItem(
  source: Pick<OntologySummaryItem | OntologyResponse, 'id' | 'name'>,
): OntologyListItem {
  return {
    id: source.id,
    name: source.name,
  };
}

/**
 * Normalizes a backend document payload so all expected collections use `label` fields.
 */
export function toOntologyDocument(document?: Partial<OntologyDocument> | null): OntologyDocument {
  return {
    elements: (document?.elements ?? []).map((element) => normalizeElement(element)),
    relations: (document?.relations ?? []).map((relation) => normalizeRelation(relation)),
    contexts: (document?.contexts ?? []).map((context) => normalizeContext(context)),
  };
}

/**
 * Extracts page-ready ontology metadata and document from a full backend response.
 */
export function toLoadedOntology(response: OntologyResponse): LoadedOntology {
  return {
    ontology: toOntologyListItem(response),
    document: toOntologyDocument(response.data),
  };
}

/**
 * Builds a `CreateOntologyRequest` payload with sensible page defaults.
 */
export function buildCreateOntologyRequest(
  params: CreateOntologyParams = {},
): CreateOntologyRequest {
  return {
    id: params.id ?? crypto.randomUUID(),
    name: params.name ?? 'Новая онтология',
    data: toOntologyDocument(params.document ?? createEmptyDocument()),
  };
}

/**
 * Builds an `UpdateOntologyRequest` payload from page domain values.
 */
export function buildUpdateOntologyRequest(params: UpdateOntologyParams): UpdateOntologyRequest {
  const request: UpdateOntologyRequest = {};

  if (params.name !== undefined) {
    request.name = params.name;
  }
  if (params.document !== undefined) {
    request.data = toOntologyDocument(params.document);
  }

  return request;
}

/**
 * Returns a copy of `document` with updated ontology contexts.
 */
export function applyOntologyContexts(
  document: OntologyDocument,
  contexts: OntologyContext[],
): OntologyDocument {
  return {
    ...document,
    contexts,
  };
}

/**
 * Builds a new graph vertex (`OntologyElement`) with a non-overlapping default position.
 */
export function buildNewOntologyElement(existingElements: OntologyElement[]): OntologyElement {
  const offset = (existingElements.length % 6) * 40;
  return {
    label: '',
    name: '',
    summary: '',
    meta: {
      color: '#525252',
      position: { x: 80 + offset, y: 80 + offset },
    },
    associations: [],
  };
}

/**
 * Builds a new graph relation (`OntologyRelation`) connecting two elements.
 */
export function buildNewOntologyRelation(
  sourceElementLabel: string,
  targetElementLabel: string,
): OntologyRelation {
  return {
    label: '',
    name: '',
    summary: '',
    sourceElementLabel,
    targetElementLabel,
  };
}

/**
 * Applies an updated vertex or relation to the document, cascading vertex label renames
 * across relations and element associations.
 */
export function applyElementUpdate(
  document: OntologyDocument,
  item: OntologyElement | OntologyRelation,
  target: ElementUpdateTarget,
): OntologyDocument {
  if (target.kind === 'edge') {
    if ('meta' in item) {
      return document;
    }

    return {
      ...document,
      relations: document.relations.map((relation, index) => (index === target.index ? item : relation)),
    };
  }

  if (!('meta' in item)) {
    return document;
  }

  const { previousLabel } = target;
  const renamed = item.label !== previousLabel;
  const elements = document.elements.map((element) => {
    const nextElement = element.label === previousLabel ? item : element;
    if (!renamed) {
      return nextElement;
    }

    return {
      ...nextElement,
      associations: nextElement.associations.map((association) => ({
        ...association,
        elementLabels: association.elementLabels.map((label) => (label === previousLabel ? item.label : label)),
      })),
    };
  });

  const relations = renamed
    ? document.relations.map((relation) => ({
        ...relation,
        sourceElementLabel:
          relation.sourceElementLabel === previousLabel ? item.label : relation.sourceElementLabel,
        targetElementLabel:
          relation.targetElementLabel === previousLabel ? item.label : relation.targetElementLabel,
      }))
    : document.relations;

  return {
    ...document,
    elements,
    relations,
  };
}

/**
 * Removes a vertex from the document along with any relations and association references pointing to it.
 */
export function removeElement(document: OntologyDocument, elementLabel: string): OntologyDocument {
  return {
    ...document,
    elements: document.elements
      .filter((element) => element.label !== elementLabel)
      .map((element) => ({
        ...element,
        associations: element.associations.map((association) => ({
          ...association,
          elementLabels: association.elementLabels.filter((label) => label !== elementLabel),
        })),
      })),
    relations: document.relations.filter(
      (relation) =>
        relation.sourceElementLabel !== elementLabel && relation.targetElementLabel !== elementLabel,
    ),
  };
}

/**
 * Updates `sourceElementLabel` and `targetElementLabel` for a reconnected relation.
 */
export function reconnectRelation(
  document: OntologyDocument,
  relationIndex: number,
  sourceElementLabel: string,
  targetElementLabel: string,
): OntologyDocument {
  return {
    ...document,
    relations: document.relations.map((relation, index) => (index === relationIndex
      ? { ...relation, sourceElementLabel, targetElementLabel }
      : relation)),
  };
}

/**
 * Removes a relation (`OntologyRelation`) from the document by index.
 */
export function removeRelation(document: OntologyDocument, relationIndex: number): OntologyDocument {
  return {
    ...document,
    relations: document.relations.filter((_, index) => index !== relationIndex),
  };
}

/**
 * Page-level adapter over {@link OntologyService} that prepares request DTOs
 * and converts responses into structures consumed by `OntologyPage`.
 */
export class OntologyPageApi {
  constructor(private readonly service: OntologyService = ontologyService) {}

  async loadList(): Promise<OntologyListItem[]> {
    const response = await this.service.findAll();
    return response.items.map(toOntologyListItem);
  }

  async loadById(id: string): Promise<LoadedOntology> {
    const response = await this.service.find(id);
    return toLoadedOntology(response);
  }

  async create(params?: CreateOntologyParams): Promise<LoadedOntology> {
    const request = buildCreateOntologyRequest(params);
    const response = await this.service.create(request);
    return toLoadedOntology(response);
  }

  async updateDocument(id: string, document: OntologyDocument): Promise<LoadedOntology> {
    const request = buildUpdateOntologyRequest({ document });
    const response = await this.service.update(id, request);
    return toLoadedOntology(response);
  }

  async updateConfiguration(
    id: string,
    name: string,
    document: OntologyDocument,
    contexts: OntologyContext[],
  ): Promise<LoadedOntology> {
    const nextDocument = applyOntologyContexts(document, contexts);
    const request = buildUpdateOntologyRequest({ name, document: nextDocument });
    const response = await this.service.update(id, request);
    return toLoadedOntology(response);
  }

  async remove(id: string): Promise<void> {
    await this.service.delete(id);
  }
}

export const ontologyPageApi = new OntologyPageApi();
