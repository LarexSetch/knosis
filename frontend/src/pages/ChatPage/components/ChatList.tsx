import { useState, type FormEvent } from 'react';
import { AlertDialog, Dialog, ScrollArea } from 'radix-ui';
import { Plus, Trash2 } from 'lucide-react';
import type { ChatItem } from '../../../../../backend/src/chat/dto/responses.dto';

interface ChatListProps {
  chats: ChatItem[];
  selectedId: string | null;
  onSelect(id: string): void;
  onCreate(name: string): Promise<boolean>;
  onDelete(chat: ChatItem): Promise<void>;
}

/** Part 1: the list of chats with create and delete. */
export default function ChatList({ chats, selectedId, onSelect, onCreate, onDelete }: ChatListProps) {
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChatItem | null>(null);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (name && (await onCreate(name))) {
      setIsCreateOpen(false);
    }
  }

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-neutral-800">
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
              <button className="flex-1 truncate p-2 text-left text-sm" onClick={() => onSelect(chat.id)} type="button">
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

      <Dialog.Root onOpenChange={setIsCreateOpen} open={isCreateOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-80 -translate-x-1/2 -translate-y-1/2 rounded border border-neutral-700 bg-neutral-900 p-4">
            <Dialog.Title className="mb-3 font-medium">Новый чат</Dialog.Title>
            <Dialog.Description className="sr-only">Введите название чата.</Dialog.Description>
            <form className="flex flex-col gap-3" onSubmit={handleCreate}>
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
          <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 w-80 -translate-x-1/2 -translate-y-1/2 rounded border border-neutral-700 bg-neutral-900 p-4">
            <AlertDialog.Title className="mb-2 font-medium">Удалить чат?</AlertDialog.Title>
            <AlertDialog.Description className="mb-4 text-sm text-neutral-400">
              Чат «{deleteTarget?.name}», его сообщения и граф концептов будут удалены.
            </AlertDialog.Description>
            <div className="flex justify-end gap-2 text-sm">
              <AlertDialog.Cancel className="rounded px-3 py-1 hover:bg-neutral-800">Отмена</AlertDialog.Cancel>
              <AlertDialog.Action
                className="rounded bg-red-900 px-3 py-1"
                onClick={() => {
                  if (deleteTarget) {
                    void onDelete(deleteTarget);
                  }
                  setDeleteTarget(null);
                }}
              >
                Удалить
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </aside>
  );
}
