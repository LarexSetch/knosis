import { useCallback, useEffect, useRef, useState } from 'react';
import { chatService } from '../../api/chatService';
import type {
  ChatItem,
  ConceptGraphResponse,
  MessageItem,
} from '../../../../backend/src/chat/dto/responses.dto';
import ChatList from './components/ChatList';
import ConceptGraph from './components/ConceptGraph';
import MessageList from './components/MessageList';

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Chat page split into three parts: chats, messages, concept graph. */
export default function ChatPage() {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [graph, setGraph] = useState<ConceptGraphResponse | null>(null);
  const [isGraphLoading, setIsGraphLoading] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const selectedChat = chats.find((chat) => chat.id === selectedId);

  const loadGraph = useCallback(async (chatId: string) => {
    setIsGraphLoading(true);
    try {
      const response = await chatService.findGraph(chatId);
      if (selectedIdRef.current === chatId) {
        setGraph(response);
      }
    } catch (e) {
      setError(errorText(e, 'Не удалось загрузить граф концептов'));
    } finally {
      setIsGraphLoading(false);
    }
  }, []);

  useEffect(() => {
    chatService
      .findAll()
      .then((response) => {
        setChats(response.items);
        setSelectedId(response.items[0]?.id ?? null);
      })
      .catch((e) => setError(errorText(e, 'Не удалось загрузить чаты')));
  }, []);

  useEffect(() => {
    setMessages([]);
    setGraph(null);
    if (!selectedId) {
      return;
    }
    chatService
      .findMessages(selectedId)
      .then((response) => {
        if (selectedIdRef.current === selectedId) {
          setMessages(response.items);
        }
      })
      .catch((e) => setError(errorText(e, 'Не удалось загрузить сообщения')));
    void loadGraph(selectedId);
  }, [selectedId, loadGraph]);

  async function handleCreateChat(name: string): Promise<boolean> {
    try {
      const created = await chatService.create({ name });
      setChats((current) => [created, ...current]);
      setSelectedId(created.id);
      return true;
    } catch (e) {
      setError(errorText(e, 'Не удалось создать чат'));
      return false;
    }
  }

  async function handleDeleteChat(chat: ChatItem) {
    try {
      await chatService.delete(chat.id);
      const remaining = chats.filter((item) => item.id !== chat.id);
      setChats(remaining);
      if (selectedId === chat.id) {
        setSelectedId(remaining[0]?.id ?? null);
      }
    } catch (e) {
      setError(errorText(e, 'Не удалось удалить чат'));
    }
  }

  async function handleSend(body: string): Promise<boolean> {
    const chatId = selectedId;
    if (!chatId || isSending) {
      return false;
    }
    setIsSending(true);
    try {
      const { message, reply } = await chatService.createMessage(chatId, { body });
      if (selectedIdRef.current === chatId) {
        setMessages((current) => [...current, message, reply]);
      }
      // Move the chat to the top, as the backend orders chats by latest activity.
      setChats((current) => {
        const chat = current.find((item) => item.id === chatId);
        return chat
          ? [{ ...chat, updatedAt: reply.createdAt }, ...current.filter((item) => item.id !== chatId)]
          : current;
      });
      return true;
    } catch (e) {
      setError(errorText(e, 'Не удалось получить ответ'));
      // The user message may have been saved without a reply: reload to show it.
      try {
        const response = await chatService.findMessages(chatId);
        if (selectedIdRef.current === chatId) {
          setMessages(response.items);
        }
        const last = response.items[response.items.length - 1];
        return last?.role === 'user' && last.body === body;
      } catch {
        return false; // keep the draft so the user can retry
      }
    } finally {
      setIsSending(false);
      void loadGraph(chatId);
    }
  }

  async function handleDeleteMessage(message: MessageItem) {
    try {
      await chatService.deleteMessage(message.chatId, message.id);
      setMessages((current) => current.filter((item) => item.id !== message.id));
      void loadGraph(message.chatId);
    } catch (e) {
      setError(errorText(e, 'Не удалось удалить сообщение'));
    }
  }

  return (
    <div className="flex h-[calc(100vh-40px)] flex-col">
      {error && (
        <div className="flex justify-between bg-red-950 px-3 py-1 text-xs" role="alert">
          <span>{error}</span>
          <button onClick={() => setError(null)} type="button">Скрыть</button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <ChatList
          chats={chats}
          onCreate={handleCreateChat}
          onDelete={handleDeleteChat}
          onSelect={setSelectedId}
          selectedId={selectedId}
        />
        {selectedChat ? (
          <>
            <MessageList
              chat={selectedChat}
              isSending={isSending}
              messages={messages}
              onDelete={handleDeleteMessage}
              onSend={handleSend}
            />
            <ConceptGraph graph={graph} isLoading={isGraphLoading} />
          </>
        ) : (
          <p className="m-auto text-sm text-neutral-400">Выберите или создайте чат</p>
        )}
      </div>
    </div>
  );
}
