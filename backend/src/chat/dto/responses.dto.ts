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

export interface MessageItem {
  id: string;
  chatId: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export type CreateMessageResponse = MessageItem;

export interface ListMessagesResponse {
  items: MessageItem[];
  total: number;
}
