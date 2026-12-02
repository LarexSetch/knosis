import type {
  CreateKnowledgeImportRequest,
  StartKnowledgeImportRequest,
} from '../../../backend/src/knowlage/import/dto/request.dto';
import type {
  CreateKnowledgeImportResponse,
  GetKnowledgeImportResponse,
  ListKnowledgeImportsResponse,
} from '../../../backend/src/knowlage/import/dto/response.dto';
import { DEFAULT_API_BASE_URL, normalizeBaseUrl, requestJson, sendRequest } from './httpClient';

/**
 * Client contract mirroring the endpoints of `ImportController`.
 */
export interface ImportService {
  findAll(knowledgeId: string): Promise<ListKnowledgeImportsResponse>;
  findById(knowledgeId: string, id: string): Promise<GetKnowledgeImportResponse>;
  create(
    knowledgeId: string,
    request: CreateKnowledgeImportRequest,
  ): Promise<CreateKnowledgeImportResponse>;
  start(
    knowledgeId: string,
    id: string,
    request?: StartKnowledgeImportRequest,
  ): Promise<GetKnowledgeImportResponse>;
  resume(
    knowledgeId: string,
    id: string,
    request?: StartKnowledgeImportRequest,
  ): Promise<GetKnowledgeImportResponse>;
  approve(knowledgeId: string, id: string): Promise<GetKnowledgeImportResponse>;
  delete(knowledgeId: string, id: string): Promise<void>;
}

/**
 * HTTP implementation of {@link ImportService} using the Fetch API.
 */
export class HttpImportService implements ImportService {
  private readonly baseUrl: string;

  constructor(baseUrl: string = DEFAULT_API_BASE_URL) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  findAll(knowledgeId: string): Promise<ListKnowledgeImportsResponse> {
    return requestJson<ListKnowledgeImportsResponse>(this.buildResourceUrl(knowledgeId), {
      method: 'GET',
    });
  }

  findById(knowledgeId: string, id: string): Promise<GetKnowledgeImportResponse> {
    return requestJson<GetKnowledgeImportResponse>(
      `${this.buildResourceUrl(knowledgeId)}/${encodeURIComponent(id)}`,
      {
        method: 'GET',
      },
    );
  }

  create(
    knowledgeId: string,
    request: CreateKnowledgeImportRequest,
  ): Promise<CreateKnowledgeImportResponse> {
    return requestJson<CreateKnowledgeImportResponse>(this.buildResourceUrl(knowledgeId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  }

  start(
    knowledgeId: string,
    id: string,
    request: StartKnowledgeImportRequest = {},
  ): Promise<GetKnowledgeImportResponse> {
    return requestJson<GetKnowledgeImportResponse>(
      `${this.buildResourceUrl(knowledgeId)}/${encodeURIComponent(id)}/start`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      },
    );
  }

  resume(
    knowledgeId: string,
    id: string,
    request: StartKnowledgeImportRequest = {},
  ): Promise<GetKnowledgeImportResponse> {
    return requestJson<GetKnowledgeImportResponse>(
      `${this.buildResourceUrl(knowledgeId)}/${encodeURIComponent(id)}/resume`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      },
    );
  }

  approve(knowledgeId: string, id: string): Promise<GetKnowledgeImportResponse> {
    return requestJson<GetKnowledgeImportResponse>(
      `${this.buildResourceUrl(knowledgeId)}/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
      },
    );
  }

  async delete(knowledgeId: string, id: string): Promise<void> {
    await sendRequest(`${this.buildResourceUrl(knowledgeId)}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  private buildResourceUrl(knowledgeId: string): string {
    return `${this.baseUrl}/knowledge/${encodeURIComponent(knowledgeId)}/import`;
  }
}

export const importService: ImportService = new HttpImportService();
