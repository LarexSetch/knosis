import type { CreateKnowledgeRequest } from '../../../backend/src/knowledge/dto/requests.dto';
import type {
  CreateKnowledgeResponse,
  GetKnowledgeResponse,
  ListKnowledgeResponse,
} from '../../../backend/src/knowledge/dto/responses.dto';
import { DEFAULT_API_BASE_URL, normalizeBaseUrl, requestJson, sendRequest } from './httpClient';

/**
 * Client contract mirroring the CRUD endpoints of `KnowledgeController`.
 */
export interface KnowledgeService {
  findAll(): Promise<ListKnowledgeResponse>;
  findById(id: string): Promise<GetKnowledgeResponse>;
  create(request: CreateKnowledgeRequest): Promise<CreateKnowledgeResponse>;
  delete(id: string): Promise<void>;
}

/**
 * HTTP implementation of {@link KnowledgeService} using the Fetch API.
 */
export class HttpKnowledgeService implements KnowledgeService {
  private readonly resourceUrl: string;

  constructor(baseUrl: string = DEFAULT_API_BASE_URL) {
    this.resourceUrl = `${normalizeBaseUrl(baseUrl)}/knowledge`;
  }

  findAll(): Promise<ListKnowledgeResponse> {
    return requestJson<ListKnowledgeResponse>(this.resourceUrl, {
      method: 'GET',
    });
  }

  findById(id: string): Promise<GetKnowledgeResponse> {
    return requestJson<GetKnowledgeResponse>(`${this.resourceUrl}/${encodeURIComponent(id)}`, {
      method: 'GET',
    });
  }

  create(request: CreateKnowledgeRequest): Promise<CreateKnowledgeResponse> {
    return requestJson<CreateKnowledgeResponse>(this.resourceUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  }

  async delete(id: string): Promise<void> {
    await sendRequest(`${this.resourceUrl}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
}

export const knowledgeService: KnowledgeService = new HttpKnowledgeService();
