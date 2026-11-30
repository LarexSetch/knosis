import type {
  CreateOntologyRequest,
  UpdateOntologyRequest,
} from '../../../backend/src/ontology/dto/requests.dto';
import type {
  CreateOntologyResponse,
  GetOntologyResponse,
  ListOntologiesResponse,
  UpdateOntologyResponse,
} from '../../../backend/src/ontology/dto/responses.dto';
import { DEFAULT_API_BASE_URL, normalizeBaseUrl, requestJson, sendRequest } from './httpClient';

/**
 * Client contract mirroring the endpoints of `OntologyController`.
 */
export interface OntologyService {
  create(request: CreateOntologyRequest): Promise<CreateOntologyResponse>;
  findAll(): Promise<ListOntologiesResponse>;
  find(id: string): Promise<GetOntologyResponse>;
  update(id: string, request: UpdateOntologyRequest): Promise<UpdateOntologyResponse>;
  delete(id: string): Promise<void>;
}

/**
 * HTTP implementation of {@link OntologyService} using the Fetch API.
 */
export class HttpOntologyService implements OntologyService {
  private readonly resourceUrl: string;

  constructor(baseUrl: string = DEFAULT_API_BASE_URL) {
    this.resourceUrl = `${normalizeBaseUrl(baseUrl)}/ontology`;
  }

  create(request: CreateOntologyRequest): Promise<CreateOntologyResponse> {
    return requestJson<CreateOntologyResponse>(this.resourceUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  }

  findAll(): Promise<ListOntologiesResponse> {
    return requestJson<ListOntologiesResponse>(this.resourceUrl, {
      method: 'GET',
    });
  }

  find(id: string): Promise<GetOntologyResponse> {
    return requestJson<GetOntologyResponse>(`${this.resourceUrl}/${encodeURIComponent(id)}`, {
      method: 'GET',
    });
  }

  update(id: string, request: UpdateOntologyRequest): Promise<UpdateOntologyResponse> {
    return requestJson<UpdateOntologyResponse>(`${this.resourceUrl}/${encodeURIComponent(id)}`, {
      method: 'PUT',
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

export const ontologyService: OntologyService = new HttpOntologyService();
