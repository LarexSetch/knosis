import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { AlertDialog, Dialog, Form, ScrollArea } from 'radix-ui';
import { Plus, Send, Trash2 } from 'lucide-react';
import { chatService } from '../../api/chatService';
import type { ChatItem, MessageItem } from '../../../../backend/src/chat/dto/responses.dto';

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

export default function ChatPage() {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChatItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const endRef = useRef<HTMLDivElement>(null);

  const selectedChat = chats.find((chat) => chat.id === selectedId);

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
  }, [selectedId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, isSending]);

  async function handleCreateChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) {
      return;
    }
    try {
      const created = await chatService.create({ name });
      setChats((current) => [created, ...current]);
      setSelectedId(created.id);
      setIsCreateOpen(false);
    } catch (e) {
      setError(errorText(e, 'Не удалось создать чат'));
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
    } finally {
      setDeleteTarget(null);
    }
  }

  async function sendMessage() {
    const chatId = selectedId;
    const body = draft.trim();
    if (!chatId || !body || isSending) {
      return;
    }
    setIsSending(true);
    try {
      const { message, reply } = await chatService.createMessage(chatId, { body });
      setDraft('');
      if (selectedIdRef.current === chatId) {
        setMessages((current) => [...current, message, reply]);
      }
      // Move the chat to the top, as the backend now orders it by latest activity.
      setChats((current) => {
        const chat = current.find((item) => item.id === chatId);
        return chat
          ? [{ ...chat, updatedAt: reply.createdAt }, ...current.filter((item) => item.id !== chatId)]
          : current;
      });
    } catch (e) {
      setError(errorText(e, 'Не удалось получить ответ'));
      // The user message may have been saved without a reply: reload to show it.
      try {
        const response = await chatService.findMessages(chatId);
        if (selectedIdRef.current === chatId) {
          setMessages(response.items);
          setDraft('');
        }
      } catch {
        // Keep the draft so the user can retry.
      }
    } finally {
      setIsSending(false);
    }
  }

  async function handleDeleteMessage(message: MessageItem) {
    try {
      await chatService.deleteMessage(message.chatId, message.id);
      setMessages((current) => current.filter((item) => item.id !== message.id));
    } catch (e) {
      setError(errorText(e, 'Не удалось удалить сообщение'));
    }
  }

  function handleDraftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  }

  return (
    <div className="flex h-[calc(100vh-40px)]">
      <aside className="flex w-64 flex-col border-r border-neutral-800">
        <div className="flex items-center justify-between p-2">
          <span className="text-sm font-medium">Чаты</span>
          <button aria-label="Новый чат" className="rounded p-1 hover:bg-neutral-800" onClick={() => setIsCreateOpen(true)} type="button">
            <Plus size={16} />
          </button>
        </div>
        <ScrollArea.Root className="min-h-0 flex-1">
          <ScrollArea.Viewport className="h-full">
            {chats.length === 0 && <p className="p-2 text-sm text-neutral-400">Чатов пока нет</p>}
            {chats.map((chat) => (
              <div className={`group flex items-center ${chat.id === selectedId ? 'bg-neutral-800' : ''}`} key={chat.id}>
                <button className="flex-1 truncate p-2 text-left text-sm" onClick={() => setSelectedId(chat.id)} type="button">
                  {chat.name}
                </button>
                <button aria-label={`Удалить чат ${chat.name}`} className="p-2 opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => setDeleteTarget(chat)} type="button">
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </ScrollArea.Viewport>
          <ScrollArea.Scrollbar className="w-1.5" orientation="vertical">
            <ScrollArea.Thumb className="rounded bg-neutral-700" />
          </ScrollArea.Scrollbar>
        </ScrollArea.Root>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        {error && (
          <div className="flex justify-between bg-red-950 px-3 py-1 text-xs" role="alert">
            <span>{error}</span>
            <button onClick={() => setError(null)} type="button">Скрыть</button>
          </div>
        )}

        {!selectedChat ? (
          <p className="m-auto text-sm text-neutral-400">Выберите или создайте чат</p>
        ) : (
          <>
            <h1 className="border-b border-neutral-800 p-2 text-sm font-medium">{selectedChat.name}</h1>
            <ScrollArea.Root className="min-h-0 flex-1">
              <ScrollArea.Viewport className="h-full p-3">
                <div className="flex flex-col gap-2">
                  {messages.map((message) => (
                    <div
                      className={`group max-w-[70%] rounded-lg px-3 py-2 ${message.role === 'user' ? 'self-end bg-neutral-700' : 'self-start bg-neutral-800'}`}
                      key={message.id}
                    >
                      <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
                      <div className="flex items-center justify-between gap-2">
                        <time className="text-xs text-neutral-400" dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
                        <button aria-label="Удалить сообщение" className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => void handleDeleteMessage(message)} type="button">
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                  {isSending && (
                    <>
                      <div className="max-w-[70%] self-end rounded-lg bg-neutral-700 px-3 py-2 opacity-60">
                        <p className="whitespace-pre-wrap break-words text-sm">{draft.trim()}</p>
                      </div>
                      <p className="self-start text-sm text-neutral-400">Ассистент отвечает…</p>
                    </>
                  )}
                  <div ref={endRef} />
                </div>
              </ScrollArea.Viewport>
              <ScrollArea.Scrollbar className="w-1.5" orientation="vertical">
                <ScrollArea.Thumb className="rounded bg-neutral-700" />
              </ScrollArea.Scrollbar>
            </ScrollArea.Root>

            <Form.Root
              className="flex gap-2 border-t border-neutral-800 p-2"
              onSubmit={(event) => {
                event.preventDefault();
                void sendMessage();
              }}
            >
              <Form.Field className="flex-1" name="body">
                <Form.Label className="sr-only">Сообщение</Form.Label>
                <Form.Control asChild>
                  <textarea
                    className="w-full resize-none rounded border border-neutral-700 bg-transparent p-2 text-sm"
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={handleDraftKeyDown}
                    placeholder="Сообщение… (Enter — отправить, Shift+Enter — новая строка)"
                    readOnly={isSending}
                    rows={2}
                    value={draft}
                  />
                </Form.Control>
              </Form.Field>
              <Form.Submit aria-label="Отправить" className="rounded px-3 hover:bg-neutral-800 disabled:opacity-50" disabled={isSending || !draft.trim()}>
                <Send size={16} />
              </Form.Submit>
            </Form.Root>
          </>
        )}
      </section>

      <Dialog.Root onOpenChange={setIsCreateOpen} open={isCreateOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-black/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 w-80 -translate-x-1/2 -translate-y-1/2 rounded border border-neutral-700 bg-neutral-900 p-4">
            <Dialog.Title className="mb-3 font-medium">Новый чат</Dialog.Title>
            <Dialog.Description className="sr-only">Введите название чата.</Dialog.Description>
            <form className="flex flex-col gap-3" onSubmit={handleCreateChat}>
              <input autoFocus className="rounded border border-neutral-700 bg-transparent p-2 text-sm" maxLength={255} name="name" placeholder="Название" required />
              <div className="flex justify-end gap-2 text-sm">
                <Dialog.Close className="rounded px-3 py-1 hover:bg-neutral-800" type="button">Отмена</Dialog.Close>
                <button className="rounded bg-neutral-700 px-3 py-1" type="submit">Создать</button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AlertDialog.Root onOpenChange={(open) => !open && setDeleteTarget(null)} open={deleteTarget !== null}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 bg-black/60" />
          <AlertDialog.Content className="fixed left-1/2 top-1/2 w-80 -translate-x-1/2 -translate-y-1/2 rounded border border-neutral-700 bg-neutral-900 p-4">
            <AlertDialog.Title className="mb-2 font-medium">Удалить чат?</AlertDialog.Title>
            <AlertDialog.Description className="mb-4 text-sm text-neutral-400">
              Чат «{deleteTarget?.name}» и все его сообщения будут удалены.
            </AlertDialog.Description>
            <div className="flex justify-end gap-2 text-sm">
              <AlertDialog.Cancel className="rounded px-3 py-1 hover:bg-neutral-800">Отмена</AlertDialog.Cancel>
              <AlertDialog.Action className="rounded bg-red-900 px-3 py-1" onClick={() => deleteTarget && void handleDeleteChat(deleteTarget)}>
                Удалить
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
