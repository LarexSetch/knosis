import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Form, ScrollArea } from 'radix-ui';
import { Send, Trash2 } from 'lucide-react';
import type { ChatItem, MessageItem } from '../../../../../backend/src/chat/dto/responses.dto';

interface MessageListProps {
  chat: ChatItem;
  messages: MessageItem[];
  isSending: boolean;
  /** Resolves to true when the message was sent and the draft can be cleared. */
  onSend(body: string): Promise<boolean>;
  onDelete(message: MessageItem): Promise<void>;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

/** Part 2: messages of the selected chat (user and assistant) with the message box. */
export default function MessageList({ chat, messages, isSending, onSend, onDelete }: MessageListProps) {
  const [draft, setDraft] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, isSending]);

  async function send() {
    const body = draft.trim();
    if (body && !isSending && (await onSend(body))) {
      setDraft('');
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col border-r border-neutral-800">
      <h1 className="border-b border-neutral-800 p-2 text-sm font-medium">{chat.name}</h1>
      <ScrollArea.Root className="min-h-0 flex-1">
        <ScrollArea.Viewport className="h-full p-3">
          <div className="flex flex-col gap-2">
            {messages.map((message) => (
              <div
                className={`group max-w-[80%] rounded-lg px-3 py-2 ${message.role === 'user' ? 'self-end bg-neutral-700' : 'self-start bg-neutral-800'}`}
                key={message.id}
              >
                <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
                <div className="flex items-center justify-between gap-2">
                  <time className="text-xs text-neutral-400" dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
                  <button aria-label="Удалить сообщение" className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => void onDelete(message)} type="button">
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
            {isSending && (
              <>
                <div className="max-w-[80%] self-end rounded-lg bg-neutral-700 px-3 py-2 opacity-60">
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
          void send();
        }}
      >
        <Form.Field className="flex-1" name="body">
          <Form.Label className="sr-only">Сообщение</Form.Label>
          <Form.Control asChild>
            <textarea
              className="w-full resize-none rounded border border-neutral-700 bg-transparent p-2 text-sm"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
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
    </section>
  );
}
