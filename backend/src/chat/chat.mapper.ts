import type { ChatEntity } from './chat.entity';
import type { ChatItem, MessageItem } from './dto/responses.dto';
import type { MessageEntity } from './message.entity';

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function toChatItem(entity: ChatEntity): ChatItem {
  return {
    id: entity.id,
    name: entity.name,
    createdAt: toIsoString(entity.created_at),
    updatedAt: toIsoString(entity.updated_at),
  };
}

export function toMessageItem(entity: MessageEntity): MessageItem {
  return {
    id: entity.id,
    chatId: entity.chat_id,
    role: entity.role,
    body: entity.body,
    createdAt: toIsoString(entity.created_at),
    updatedAt: toIsoString(entity.updated_at),
  };
}
