import { DropdownMenu } from 'radix-ui';
import { Database, FileText, Plus } from 'lucide-react';
import KnowledgeList from './KnowledgeList';
import type { ImportListItem, KnowledgeListItem } from '../types';

type ImportsSidebarProps = {
  knowledgeItems: KnowledgeListItem[];
  selectedKnowledgeId: string | null;
  expandedKnowledgeIds: Record<string, boolean>;
  importsByKnowledge: Record<string, ImportListItem[]>;
  loadingKnowledgeIds: Record<string, boolean>;
  selectedImportId: string | null;
  isLoadingKnowledge?: boolean;
  onSelectKnowledge: (knowledgeId: string) => void;
  onToggleKnowledge: (knowledgeId: string, open: boolean) => void;
  onSelectImport: (knowledgeId: string, importId: string) => void;
  onCreateKnowledge: () => void;
  onCreateImport: (knowledgeId?: string) => void;
};

export default function ImportsSidebar({
  knowledgeItems,
  selectedKnowledgeId,
  expandedKnowledgeIds,
  importsByKnowledge,
  loadingKnowledgeIds,
  selectedImportId,
  isLoadingKnowledge = false,
  onSelectKnowledge,
  onToggleKnowledge,
  onSelectImport,
  onCreateKnowledge,
  onCreateImport,
}: ImportsSidebarProps) {
  const canCreateImport = knowledgeItems.length > 0;

  return (
    <aside
      aria-label="Дерево знаний и импортов"
      className="flex w-72 shrink-0 flex-col border-r border-neutral-800 p-3"
    >
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-sm font-medium">Импорты</h1>

        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            aria-label="Открыть меню создания"
            className="rounded p-1 hover:bg-neutral-800"
            type="button"
          >
            <Plus aria-hidden="true" size={16} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              className="z-50 min-w-44 rounded border border-neutral-700 bg-neutral-900 p-1 text-sm"
              sideOffset={4}
            >
              <DropdownMenu.Item
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 outline-none hover:bg-neutral-800 focus:bg-neutral-800"
                onSelect={onCreateKnowledge}
              >
                <Database aria-hidden="true" size={15} />
                Создать знания
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 outline-none hover:bg-neutral-800 focus:bg-neutral-800 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
                disabled={!canCreateImport}
                onSelect={() => onCreateImport(selectedKnowledgeId ?? knowledgeItems[0]?.id)}
              >
                <FileText aria-hidden="true" size={15} />
                Создать импорт
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <KnowledgeList
          expandedIds={expandedKnowledgeIds}
          importsByKnowledge={importsByKnowledge}
          isLoading={isLoadingKnowledge}
          items={knowledgeItems}
          loadingKnowledgeIds={loadingKnowledgeIds}
          onAddImport={(knowledgeId) => onCreateImport(knowledgeId)}
          onCreateKnowledge={onCreateKnowledge}
          onSelectImport={onSelectImport}
          onSelectKnowledge={onSelectKnowledge}
          onToggleKnowledge={onToggleKnowledge}
          selectedImportId={selectedImportId}
          selectedKnowledgeId={selectedKnowledgeId}
        />
      </div>
    </aside>
  );
}
