import type {
  GraphDiffPatch,
  ImportProgress,
  ImportResultSummary,
  ImportStatus,
} from '../pipeline/pipeline.types';

export type { ImportStatus };

export interface KnowledgeImportRelation {
  id: string;
  name: string;
}

export interface CreateKnowledgeImportResponse {
  id: string;
  name: string;
  document: string;
  status: ImportStatus;
  progress: ImportProgress | null;
  diffPatch: GraphDiffPatch | null;
  resultSummary: ImportResultSummary | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  ontology: KnowledgeImportRelation;
  knowledge: KnowledgeImportRelation;
  createdAt: string;
  updatedAt: string;
}

export type GetKnowledgeImportResponse = CreateKnowledgeImportResponse;

export interface KnowledgeImportSummaryItem {
  id: string;
  name: string;
  status: ImportStatus;
  progress: ImportProgress | null;
  resultSummary: ImportResultSummary | null;
  errorMessage: string | null;
  ontology: KnowledgeImportRelation;
  knowledge: KnowledgeImportRelation;
  createdAt: string;
  updatedAt: string;
}

export interface ListKnowledgeImportsResponse {
  items: KnowledgeImportSummaryItem[];
  total: number;
}
