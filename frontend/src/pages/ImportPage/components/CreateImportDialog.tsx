import { useState, type ChangeEvent } from 'react';
import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';
import type { CreateKnowledgeImportRequest } from '../../../../../backend/src/knowledge/import/dto/request.dto';
import type { KnowledgeListItem, OntologyOption } from '../types';

type CreateImportDialogProps = {
  knowledgeItems: KnowledgeListItem[];
  initialKnowledgeId?: string | null;
  ontologies: OntologyOption[];
  isSubmitting?: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (knowledgeId: string, request: CreateKnowledgeImportRequest) => Promise<void> | void;
};

const fieldClassName = 'w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1.5 text-sm outline-none focus:border-neutral-500';

export default function CreateImportDialog({
  knowledgeItems,
  initialKnowledgeId,
  ontologies,
  isSubmitting = false,
  onOpenChange,
  onCreate,
}: CreateImportDialogProps) {
  const [knowledgeId, setKnowledgeId] = useState(
    initialKnowledgeId && knowledgeItems.some((item) => item.id === initialKnowledgeId)
      ? initialKnowledgeId
      : (knowledgeItems[0]?.id ?? ''),
  );
  const [name, setName] = useState('');
  const [document, setDocument] = useState('');
  const [ontologyId, setOntologyId] = useState(ontologies[0]?.id ?? '');

  const canSubmit = Boolean(knowledgeId && name.trim() && ontologyId) && !isSubmitting;

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    if (!name.trim()) {
      setName(file.name);
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDocument(reader.result);
      }
    };
    reader.readAsText(file);
  }

  async function handleSubmit() {
    if (!canSubmit) {
      return;
    }

    await onCreate(knowledgeId, {
      name: name.trim(),
      document,
      ontologyId,
    });
  }

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded border border-neutral-700 bg-neutral-900 p-5 shadow-lg">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-base font-medium">Новый импорт</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-neutral-400">
                Выберите базу знаний, документ и онтологию.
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
              База знаний
              <select
                className={fieldClassName}
                onChange={(event) => setKnowledgeId(event.target.value)}
                value={knowledgeId}
              >
                {knowledgeItems.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1 text-xs text-neutral-400">
              Название импорта / файла
              <input
                autoFocus
                className={fieldClassName}
                onChange={(event) => setName(event.target.value)}
                placeholder="Например: architecture.md"
                value={name}
              />
            </label>

            <label className="block space-y-1 text-xs text-neutral-400">
              Файл
              <input
                accept=".txt,.md,.markdown"
                className={fieldClassName}
                onChange={handleFileChange}
                type="file"
              />
            </label>

            <label className="block space-y-1 text-xs text-neutral-400">
              Онтология
              <select
                className={fieldClassName}
                disabled={ontologies.length === 0}
                onChange={(event) => setOntologyId(event.target.value)}
                value={ontologyId}
              >
                {ontologies.length ? (
                  ontologies.map((ontology) => (
                    <option key={ontology.id} value={ontology.id}>
                      {ontology.name}
                    </option>
                  ))
                ) : (
                  <option value="">Нет доступных онтологий</option>
                )}
              </select>
            </label>

            {ontologies.length === 0 && (
              <p className="text-xs text-neutral-400">
                Сначала создайте онтологию в разделе «Онтология».
              </p>
            )}

            <label className="block space-y-1 text-xs text-neutral-400">
              Текст документа
              <textarea
                className={`${fieldClassName} min-h-24 resize-y`}
                onChange={(event) => setDocument(event.target.value)}
                placeholder="Содержимое документа..."
                value={document}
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
