import type { ConceptGraph } from '../thread/thread.types';

export interface ChatItem {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export type CreateChatResponse = ChatItem;

export interface ListChatsResponse {
  items: ChatItem[];
  total: number;
}

export type MessageRole = 'user' | 'assistant';

export interface MessageItem {
  id: string;
  chatId: string;
  role: MessageRole;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** The saved user message and the assistant's reply to it. */
export interface CreateMessageResponse {
  message: MessageItem;
  reply: MessageItem;
}

export interface ListMessagesResponse {
  items: MessageItem[];
  total: number;
}

/** The chat's concept graph: all concept versions, relations and evolutions. */
export type ConceptGraphResponse = ConceptGraph;
