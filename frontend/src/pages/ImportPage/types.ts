import type { KnowledgeSummaryItem } from '../../../../backend/src/knowledge/dto/responses.dto';
import type {
  CreateKnowledgeImportResponse,
  GetKnowledgeImportResponse,
  KnowledgeImportSummaryItem,
} from '../../../../backend/src/knowledge/import/dto/response.dto';
import type { OntologySummaryItem } from '../../../../backend/src/ontology/dto/responses.dto';

export type KnowledgeListItem = KnowledgeSummaryItem;
export type ImportListItem = KnowledgeImportSummaryItem;
export type ImportDetailsData = GetKnowledgeImportResponse | CreateKnowledgeImportResponse;
export type OntologyOption = OntologySummaryItem;
