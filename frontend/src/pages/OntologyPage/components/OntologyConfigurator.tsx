import { useState } from 'react';
import { Dialog } from 'radix-ui';
import { Plus, Trash2, X } from 'lucide-react';
import { transliterateToLabel } from '../transliterate';
import type { OntologyContext, OntologyListItem } from '../types';

type OntologyConfiguratorProps = {
  ontology: OntologyListItem;
  contexts: OntologyContext[];
  onOpenChange: (open: boolean) => void;
  onSave: (id: string, name: string, contexts: OntologyContext[]) => void;
  onDelete: (id: string) => void;
};

type DraftContextItem = {
  key: string;
  context: OntologyContext;
  isLabelAuto: boolean;
};

const fieldClassName = 'w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1.5 text-sm outline-none focus:border-neutral-500';

function getContextNameError(draftItem: DraftContextItem): string | null {
  return draftItem.context.name.trim() ? null : 'Название не может быть пустым';
}

function getContextLabelError(
  draftItem: DraftContextItem,
  allItems: DraftContextItem[],
): string | null {
  const trimmedLabel = draftItem.context.label.trim();
  if (!trimmedLabel) {
    return 'Label не может быть пустым';
  }

  const isDuplicate = allItems.some(
    (item) => item.key !== draftItem.key && item.context.label.trim() === trimmedLabel,
  );
  return isDuplicate ? 'Контекст с таким Label уже существует' : null;
}

export default function OntologyConfigurator({
  ontology,
  contexts,
  onOpenChange,
  onSave,
  onDelete,
}: OntologyConfiguratorProps) {
  const [name, setName] = useState(ontology.name);
  const [draftContexts, setDraftContexts] = useState<DraftContextItem[]>(() =>
    contexts.map((context) => ({
      key: crypto.randomUUID(),
      context,
      isLabelAuto: context.label === '' || context.label === transliterateToLabel(context.name),
    })),
  );

  const canSave = Boolean(name.trim()) && draftContexts.every(
    (item) => !getContextNameError(item) && !getContextLabelError(item, draftContexts),
  );

  function addContext() {
    setDraftContexts((current) => [
      ...current,
      {
        key: crypto.randomUUID(),
        context: { label: '', name: '', summary: '' },
        isLabelAuto: true,
      },
    ]);
  }

  function updateContextName(key: string, nextName: string) {
    setDraftContexts((current) => current.map((item) => {
      if (item.key !== key) {
        return item;
      }
      return {
        ...item,
        context: {
          ...item.context,
          name: nextName,
          label: item.isLabelAuto ? transliterateToLabel(nextName) : item.context.label,
        },
      };
    }));
  }

  function updateContextLabel(key: string, nextLabel: string) {
    setDraftContexts((current) => current.map((item) => (
      item.key === key
        ? { ...item, isLabelAuto: false, context: { ...item.context, label: nextLabel } }
        : item
    )));
  }

  function updateContextSummary(key: string, summary: string) {
    setDraftContexts((current) => current.map((item) => (
      item.key === key
        ? { ...item, context: { ...item.context, summary } }
        : item
    )));
  }

  function deleteContext(key: string) {
    setDraftContexts((current) => current.filter((item) => item.key !== key));
  }

  function save() {
    if (!canSave) {
      return;
    }
    onSave(
      ontology.id,
      name.trim(),
      draftContexts.map(({ context }) => ({
        label: context.label.trim(),
        name: context.name.trim(),
        summary: context.summary.trim(),
      })),
    );
    onOpenChange(false);
  }

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded border border-neutral-700 bg-neutral-900 p-5 shadow-lg">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-base font-medium">Настройки онтологии</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-neutral-400">
                Измените имя и контексты онтологии.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button aria-label="Закрыть" className="rounded p-1 hover:bg-neutral-800" type="button">
                <X aria-hidden="true" size={16} />
              </button>
            </Dialog.Close>
          </div>

          <label className="mb-6 block space-y-1 text-xs text-neutral-400">
            Имя онтологии
            <input
              autoFocus
              className={fieldClassName}
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
          </label>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-medium">Контексты</h3>
              <button
                className="flex items-center gap-1 rounded px-2 py-1 text-xs hover:bg-neutral-800"
                onClick={addContext}
                type="button"
              >
                <Plus aria-hidden="true" size={14} />
                Добавить контекст
              </button>
            </div>
            {draftContexts.length ? (
              <ul className="space-y-3">
                {draftContexts.map((draftItem) => {
                  const { key, context } = draftItem;
                  const nameError = getContextNameError(draftItem);
                  const labelError = getContextLabelError(draftItem, draftContexts);

                  return (
                    <li className="rounded border border-neutral-800 p-3" key={key}>
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-xs text-neutral-400">{context.name || 'Новый контекст'}</span>
                        <button
                          aria-label={`Удалить контекст ${context.name}`}
                          className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
                          onClick={() => deleteContext(key)}
                          type="button"
                        >
                          <Trash2 aria-hidden="true" size={14} />
                        </button>
                      </div>
                      <div className="space-y-2">
                        <label className="block space-y-1 text-xs text-neutral-400">
                          Название
                          <input
                            aria-label={`Название контекста ${key}`}
                            className={`${fieldClassName}${nameError ? ' border-red-700 focus:border-red-500' : ''}`}
                            onChange={(event) => updateContextName(key, event.target.value)}
                            value={context.name}
                          />
                          {nameError && (
                            <span className="block text-xs text-red-300">{nameError}</span>
                          )}
                        </label>
                        <label className="block space-y-1 text-xs text-neutral-400">
                          Label
                          <input
                            aria-label={`Label контекста ${key}`}
                            className={`${fieldClassName}${labelError ? ' border-red-700 focus:border-red-500' : ''}`}
                            onChange={(event) => updateContextLabel(key, event.target.value)}
                            value={context.label}
                          />
                          {labelError && (
                            <span className="block text-xs text-red-300">{labelError}</span>
                          )}
                        </label>
                        <label className="block space-y-1 text-xs text-neutral-400">
                          Описание
                          <textarea
                            aria-label={`Описание контекста ${key}`}
                            className={`${fieldClassName} min-h-16 resize-y`}
                            onChange={(event) => updateContextSummary(key, event.target.value)}
                            value={context.summary}
                          />
                        </label>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded border border-neutral-800 p-3 text-sm text-neutral-500">
                Контекстов пока нет.
              </p>
            )}
          </section>

          <div className="mt-6 flex items-center justify-between gap-3">
            <button
              className="rounded px-3 py-1.5 text-sm text-red-300 hover:bg-red-950"
              onClick={() => onDelete(ontology.id)}
              type="button"
            >
              Удалить онтологию
            </button>
            <div className="flex gap-2">
              <Dialog.Close asChild>
                <button className="rounded px-3 py-1.5 text-sm hover:bg-neutral-800" type="button">
                  Отмена
                </button>
              </Dialog.Close>
              <button
                className="rounded border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-sm text-neutral-100 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!canSave}
                onClick={save}
                type="button"
              >
                Сохранить
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
