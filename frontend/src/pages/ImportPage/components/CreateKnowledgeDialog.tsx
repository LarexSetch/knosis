import { useState } from 'react';
import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';

type CreateKnowledgeDialogProps = {
  isSubmitting?: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (payload: { name: string; summary: string }) => Promise<void> | void;
};

const fieldClassName = 'w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1.5 text-sm outline-none focus:border-neutral-500';

export default function CreateKnowledgeDialog({
  isSubmitting = false,
  onOpenChange,
  onCreate,
}: CreateKnowledgeDialogProps) {
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');

  const canSubmit = Boolean(name.trim()) && !isSubmitting;

  async function handleSubmit() {
    if (!canSubmit) {
      return;
    }

    await onCreate({
      name: name.trim(),
      summary: summary.trim(),
    });
  }

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded border border-neutral-700 bg-neutral-900 p-5 shadow-lg">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-base font-medium">Новая база знаний</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-neutral-400">
                Создайте базу знаний для группировки импортов документов.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button aria-label="Закрыть" className="rounded p-1 hover:bg-neutral-800" type="button">
                <X aria-hidden="true" size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="space-y-4">
            <label className="block space-y-1 text-xs text-neutral-400">
              Название
              <input
                autoFocus
                className={fieldClassName}
                onChange={(event) => setName(event.target.value)}
                placeholder="Например: База знаний команды"
                value={name}
              />
            </label>

            <label className="block space-y-1 text-xs text-neutral-400">
              Описание
              <textarea
                className={`${fieldClassName} min-h-20 resize-y`}
                onChange={(event) => setSummary(event.target.value)}
                placeholder="Краткое описание области знаний..."
                value={summary}
              />
            </label>
          </div>

          <div className="mt-6 flex justify-end gap-2">
            <Dialog.Close asChild>
              <button className="rounded px-3 py-1.5 text-sm hover:bg-neutral-800" type="button">
                Отмена
              </button>
            </Dialog.Close>
            <button
              className="rounded border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-sm text-neutral-100 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
              type="button"
            >
              {isSubmitting ? 'Создание...' : 'Создать'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
