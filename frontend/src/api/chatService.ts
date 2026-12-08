import type {
  CreateChatRequest,
  CreateMessageRequest,
} from '../../../backend/src/chat/dto/requests.dto';
import type {
  DialogueGraphResponse,
  CreateChatResponse,
  CreateMessageResponse,
  ListChatsResponse,
  ListMessagesResponse,
} from '../../../backend/src/chat/dto/responses.dto';
import { DEFAULT_API_BASE_URL, normalizeBaseUrl, requestJson, sendRequest } from './httpClient';

/**
 * Client contract mirroring the endpoints of `ChatController` and `MessageController`.
 */
export interface ChatService {
  findAll(): Promise<ListChatsResponse>;
  create(request: CreateChatRequest): Promise<CreateChatResponse>;
  delete(id: string): Promise<void>;
  findGraph(chatId: string): Promise<DialogueGraphResponse>;
  findMessages(chatId: string): Promise<ListMessagesResponse>;
  createMessage(chatId: string, request: CreateMessageRequest): Promise<CreateMessageResponse>;
  deleteMessage(chatId: string, id: string): Promise<void>;
}

/**
 * HTTP implementation of {@link ChatService} using the Fetch API.
 */
export class HttpChatService implements ChatService {
  private readonly resourceUrl: string;

  constructor(baseUrl: string = DEFAULT_API_BASE_URL) {
    this.resourceUrl = `${normalizeBaseUrl(baseUrl)}/chat`;
  }

  findAll(): Promise<ListChatsResponse> {
    return requestJson<ListChatsResponse>(this.resourceUrl, { method: 'GET' });
  }

  create(request: CreateChatRequest): Promise<CreateChatResponse> {
    return requestJson<CreateChatResponse>(this.resourceUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  }

  async delete(id: string): Promise<void> {
    await sendRequest(`${this.resourceUrl}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  findGraph(chatId: string): Promise<DialogueGraphResponse> {
    return requestJson<DialogueGraphResponse>(`${this.resourceUrl}/${encodeURIComponent(chatId)}/graph`, {
      method: 'GET',
    });
  }

  findMessages(chatId: string): Promise<ListMessagesResponse> {
    return requestJson<ListMessagesResponse>(this.messagesUrl(chatId), { method: 'GET' });
  }

  createMessage(chatId: string, request: CreateMessageRequest): Promise<CreateMessageResponse> {
    return requestJson<CreateMessageResponse>(this.messagesUrl(chatId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  }

  async deleteMessage(chatId: string, id: string): Promise<void> {
    await sendRequest(`${this.messagesUrl(chatId)}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  private messagesUrl(chatId: string): string {
    return `${this.resourceUrl}/${encodeURIComponent(chatId)}/message`;
  }
}

export const chatService: ChatService = new HttpChatService();
