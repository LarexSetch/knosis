import { Collapsible } from 'radix-ui';
import { ChevronDown, ChevronRight, Database, FileText, Plus } from 'lucide-react';
import { getImportStatusDisplay } from '../status';
import type { ImportListItem, KnowledgeListItem } from '../types';

type KnowledgeListProps = {
  items: KnowledgeListItem[];
  selectedKnowledgeId: string | null;
  expandedIds: Record<string, boolean>;
  importsByKnowledge: Record<string, ImportListItem[]>;
  loadingKnowledgeIds: Record<string, boolean>;
  selectedImportId: string | null;
  isLoading?: boolean;
  onSelectKnowledge: (knowledgeId: string) => void;
  onToggleKnowledge: (knowledgeId: string, open: boolean) => void;
  onSelectImport: (knowledgeId: string, importId: string) => void;
  onAddImport: (knowledgeId: string) => void;
  onCreateKnowledge: () => void;
};

export default function KnowledgeList({
  items,
  selectedKnowledgeId,
  expandedIds,
  importsByKnowledge,
  loadingKnowledgeIds,
  selectedImportId,
  isLoading = false,
  onSelectKnowledge,
  onToggleKnowledge,
  onSelectImport,
  onAddImport,
  onCreateKnowledge,
}: KnowledgeListProps) {
  if (isLoading) {
    return <p className="py-4 text-xs text-neutral-500">Загрузка знаний...</p>;
  }

  if (!items.length) {
    return (
      <div className="space-y-3 py-4">
        <p className="text-xs text-neutral-500">Знаний пока нет.</p>
        <button
          className="inline-flex items-center gap-1.5 rounded border border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-xs text-neutral-100 hover:bg-neutral-700"
          onClick={onCreateKnowledge}
          type="button"
        >
          <Plus aria-hidden="true" size={14} />
          Создать знания
        </button>
      </div>
    );
  }

  return (
    <ul aria-label="Список знаний" className="space-y-1" role="tree">
      {items.map((knowledge) => {
        const isOpen = Boolean(expandedIds[knowledge.id]);
        const isKnowledgeSelected = selectedKnowledgeId === knowledge.id;
        const imports = importsByKnowledge[knowledge.id];
        const isLoadingImports = Boolean(loadingKnowledgeIds[knowledge.id]);

        return (
          <li
            aria-expanded={isOpen}
            className="min-w-0"
            key={knowledge.id}
            role="treeitem"
          >
            <Collapsible.Root
              onOpenChange={(open) => onToggleKnowledge(knowledge.id, open)}
              open={isOpen}
            >
              <div
                className={`group flex min-w-0 items-center gap-1 rounded px-1 ${isKnowledgeSelected ? 'bg-neutral-800/80' : 'hover:bg-neutral-900'}`}
              >
                <Collapsible.Trigger asChild>
                  <button
                    aria-label={isOpen ? `Свернуть ${knowledge.name}` : `Раскрыть ${knowledge.name}`}
                    className="shrink-0 rounded p-1 text-neutral-400 hover:bg-neutral-700 hover:text-white"
                    type="button"
                  >
                    {isOpen ? (
                      <ChevronDown aria-hidden="true" size={14} />
                    ) : (
                      <ChevronRight aria-hidden="true" size={14} />
                    )}
                  </button>
                </Collapsible.Trigger>

                <button
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-sm"
                  onClick={() => onSelectKnowledge(knowledge.id)}
                  type="button"
                >
                  <Database aria-hidden="true" className="shrink-0 text-neutral-400" size={14} />
                  <span className="truncate">{knowledge.name}</span>
                </button>

                <button
                  aria-label={`Добавить импорт в ${knowledge.name}`}
                  className="invisible shrink-0 rounded p-1 text-neutral-400 group-hover:visible group-focus-within:visible hover:bg-neutral-700 hover:text-white"
                  onClick={() => onAddImport(knowledge.id)}
                  type="button"
                >
                  <Plus aria-hidden="true" size={14} />
                </button>
              </div>

              <Collapsible.Content>
                <ul
                  className="ml-3 mt-1 space-y-1 border-l border-neutral-800 pl-2"
                  role="group"
                >
                  {isLoadingImports && !imports ? (
                    <li className="px-2 py-1.5 text-xs text-neutral-500">Загрузка импортов...</li>
                  ) : imports && imports.length > 0 ? (
                    imports.map((item) => {
                      const status = getImportStatusDisplay(item.status);
                      const StatusIcon = status.icon;
                      const isImportSelected = isKnowledgeSelected && selectedImportId === item.id;

                      return (
                        <li
                          className={`rounded ${isImportSelected ? 'bg-neutral-800' : 'hover:bg-neutral-900'}`}
                          key={item.id}
                          role="treeitem"
                        >
                          <button
                            className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs"
                            onClick={() => onSelectImport(knowledge.id, item.id)}
                            type="button"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <FileText
                                aria-hidden="true"
                                className="shrink-0 text-neutral-400"
                                size={12}
                              />
                              <span className="truncate text-sm">{item.name}</span>
                            </span>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] ${status.className}`}
                            >
                              <StatusIcon
                                aria-hidden="true"
                                className={status.spin ? 'animate-spin' : undefined}
                                size={10}
                              />
                              {status.label}
                            </span>
                          </button>
                        </li>
                      );
                    })
                  ) : (
                    <li className="px-2 py-1.5">
                      <p className="text-xs text-neutral-500">Импортов пока нет</p>
                      <button
                        className="mt-1 inline-flex items-center gap-1 text-xs text-neutral-300 hover:text-white"
                        onClick={() => onAddImport(knowledge.id)}
                        type="button"
                      >
                        <Plus aria-hidden="true" size={12} />
                        Добавить импорт
                      </button>
                    </li>
                  )}
                </ul>
              </Collapsible.Content>
            </Collapsible.Root>
          </li>
        );
      })}
    </ul>
  );
}
