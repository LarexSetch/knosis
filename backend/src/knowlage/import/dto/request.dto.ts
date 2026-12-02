export interface CreateKnowledgeImportRequest {
  name: string;
  document: string;
  ontologyId: string;
}

export interface StartKnowledgeImportRequest {
  autoApprove?: boolean;
}

export interface ListKnowledgeImportsRequest {
  knowledgeId: string;
}

export interface GetKnowledgeImportRequest {
  knowledgeId: string;
  id: string;
}

export interface DeleteKnowledgeImportRequest {
  knowledgeId: string;
  id: string;
}
