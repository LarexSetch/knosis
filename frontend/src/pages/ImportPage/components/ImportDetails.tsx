import { Separator } from 'radix-ui';
import { FileText, Layers3, Play, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { getImportStatusDisplay, normalizeImportStatus } from '../status';
import type { ImportDetailsData } from '../types';

type ImportDetailsProps = {
  item: ImportDetailsData | undefined;
  hasKnowledge: boolean;
  isLoading?: boolean;
  onStart: (knowledgeId: string, id: string) => void;
  onResume: (knowledgeId: string, id: string) => void;
  onDelete: (knowledgeId: string, id: string) => void;
  onCreateKnowledge: () => void;
};

function formatDocumentSize(content: string): string {
  const bytes = new Blob([content]).size;
  if (bytes < 1024) {
    return `${bytes} Б`;
  }
  return `${(bytes / 1024).toFixed(1)} КБ`;
}

export default function ImportDetails({
  item,
  hasKnowledge,
  isLoading = false,
  onStart,
  onResume,
  onDelete,
  onCreateKnowledge,
}: ImportDetailsProps) {
  if (!hasKnowledge) {
    return (
      <section
        aria-label="Выбранный импорт"
        className="grid w-96 shrink-0 place-items-center border-r border-neutral-800 p-4 text-center"
      >
        <div className="space-y-3">
          <p className="text-sm text-neutral-400">Баз знаний пока нет.</p>
          <button
            className="inline-flex items-center gap-1.5 rounded border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-100 hover:bg-neutral-700"
            onClick={onCreateKnowledge}
            type="button"
          >
            <Plus aria-hidden="true" size={14} />
            Создать знания
          </button>
        </div>
      </section>
    );
  }

  if (isLoading && !item) {
    return (
      <section
        aria-label="Выбранный импорт"
        className="grid w-96 shrink-0 place-items-center border-r border-neutral-800 p-4 text-sm text-neutral-400"
      >
        Загрузка импорта...
      </section>
    );
  }

  if (!item) {
    return (
      <section
        aria-label="Выбранный импорт"
        className="grid w-96 shrink-0 place-items-center border-r border-neutral-800 p-4 text-sm text-neutral-400"
      >
        Выберите импорт в дереве слева.
      </section>
    );
  }

  const status = getImportStatusDisplay(item.status);
  const StatusIcon = status.icon;
  const normalizedStatus = normalizeImportStatus(item.status);
  const canStart = normalizedStatus === 'pending' || normalizedStatus === 'failed';
  const canResume = normalizedStatus === 'failed';

  return (
    <section
      aria-label="Выбранный импорт"
      className="flex w-96 shrink-0 flex-col overflow-y-auto border-r border-neutral-800 p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-neutral-400">Выбранный импорт</p>
          <h2 className="truncate text-base font-medium">{item.name}</h2>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-xs ${status.className}`}
        >
          <StatusIcon
            aria-hidden="true"
            className={status.spin ? 'animate-spin' : undefined}
            size={12}
          />
          {status.label}
        </span>
      </div>

      <Separator.Root className="my-4 h-px bg-neutral-800" decorative />

      <div className="space-y-4">
        <div className="space-y-1.5">
          <h3 className="text-xs text-neutral-400">Файл</h3>
          <div className="flex items-center justify-between gap-2 rounded border border-neutral-800 px-3 py-2 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              <FileText aria-hidden="true" className="shrink-0 text-neutral-400" size={16} />
              <span className="truncate">{item.name}</span>
            </span>
            <span className="shrink-0 text-xs text-neutral-500">
              {formatDocumentSize(item.document)}
            </span>
          </div>
          {item.document ? (
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded border border-neutral-800 bg-neutral-950 p-3 text-xs text-neutral-300">
              {item.document}
            </pre>
          ) : (
            <p className="rounded border border-neutral-800 p-3 text-xs text-neutral-500">
              Содержимое документа пустое.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <h3 className="text-xs text-neutral-400">Онтология</h3>
          <div className="flex items-center gap-2 rounded border border-neutral-800 px-3 py-2 text-sm">
            <Layers3 aria-hidden="true" className="shrink-0 text-neutral-400" size={16} />
            <span className="min-w-0 truncate">{item.ontology.name}</span>
          </div>
        </div>
      </div>

      <Separator.Root className="my-4 h-px bg-neutral-800" decorative />

      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {canResume && (
            <button
              className="inline-flex items-center gap-1.5 rounded border border-emerald-700 bg-emerald-900/50 px-3 py-1.5 text-xs font-medium text-emerald-100 hover:bg-emerald-800/60"
              onClick={() => onResume(item.knowledge.id, item.id)}
              type="button"
            >
              <RotateCcw aria-hidden="true" size={14} />
              Продолжить
            </button>
          )}
          <button
            className="inline-flex items-center gap-1.5 rounded border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-100 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!canStart}
            onClick={() => onStart(item.knowledge.id, item.id)}
            type="button"
          >
            <Play aria-hidden="true" size={14} />
            {canResume ? 'Начать заново' : 'Начать импорт'}
          </button>
        </div>

        <button
          className="inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs text-red-300 hover:bg-red-950"
          onClick={() => onDelete(item.knowledge.id, item.id)}
          type="button"
        >
          <Trash2 aria-hidden="true" size={14} />
          Удалить
        </button>
      </div>
    </section>
  );
}
