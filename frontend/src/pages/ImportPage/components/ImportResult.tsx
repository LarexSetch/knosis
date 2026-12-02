import { AlertTriangle, Check, Loader2, RotateCcw } from 'lucide-react';
import { normalizeImportStatus } from '../status';
import type { ImportDetailsData } from '../types';

type ImportResultProps = {
  item: ImportDetailsData | undefined;
  isApproving?: boolean;
  onApprove?: (knowledgeId: string, id: string) => void;
  onResume?: (knowledgeId: string, id: string) => void;
};

export default function ImportResult({
  item,
  isApproving = false,
  onApprove,
  onResume,
}: ImportResultProps) {
  if (!item) {
    return (
      <section aria-label="Результат импорта" className="flex min-w-0 flex-1 flex-col p-4">
        <h2 className="mb-4 text-sm font-medium">Результат импорта</h2>
        <div className="grid min-h-0 flex-1 place-items-center rounded border border-dashed border-neutral-800 p-6 text-center">
          <p className="text-sm text-neutral-400">Выберите импорт для просмотра результата.</p>
        </div>
      </section>
    );
  }

  const status = normalizeImportStatus(item.status);
  const patch = item.diffPatch;
  const progress = item.progress;

  return (
    <section
      aria-label="Результат импорта"
      className="flex min-w-0 flex-1 flex-col overflow-y-auto p-4"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Результат импорта</h2>
        {status === 'review' && onApprove && (
          <button
            className="inline-flex items-center gap-1.5 rounded border border-emerald-700 bg-emerald-900/50 px-3 py-1.5 text-xs font-medium text-emerald-100 hover:bg-emerald-800/60 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={isApproving}
            onClick={() => onApprove(item.knowledge.id, item.id)}
            type="button"
          >
            <Check aria-hidden="true" size={14} />
            {isApproving ? 'Применение...' : 'Применить Diff-патч'}
          </button>
        )}
      </div>

      {status === 'failed' && item.errorMessage && (
        <div className="mb-4 flex items-start justify-between gap-3 rounded border border-red-900 bg-red-950/50 p-3 text-xs text-red-200">
          <div className="min-w-0">
            <p className="font-medium">Ошибка выполнения пайплайна</p>
            <p className="mt-1 text-red-300">{item.errorMessage}</p>
          </div>
          {onResume && (
            <button
              className="inline-flex shrink-0 items-center gap-1.5 rounded border border-red-700 bg-red-900/50 px-2.5 py-1 text-xs font-medium text-red-100 hover:bg-red-800/60"
              onClick={() => onResume(item.knowledge.id, item.id)}
              type="button"
            >
              <RotateCcw aria-hidden="true" size={12} />
              Продолжить
            </button>
          )}
        </div>
      )}

      {status === 'processing' && progress && (
        <div className="mb-4 space-y-2 rounded border border-neutral-800 bg-neutral-950 p-4 text-xs">
          <div className="flex items-center gap-2 text-neutral-200">
            <Loader2 aria-hidden="true" className="animate-spin" size={14} />
            <span className="font-medium">{progress.message ?? `Этап: ${progress.stage}`}</span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-neutral-400">
            <div>
              Чанки: {progress.processedChunks}/{progress.totalChunks}
            </div>
            <div>
              Суммаризация: {progress.summarizedVertices}/{progress.totalVertices}
            </div>
            <div>
              Резолвинг: {progress.resolvedVertices}/{progress.totalVertices}
            </div>
          </div>
        </div>
      )}

      {!patch ? (
        <div className="grid min-h-0 flex-1 place-items-center rounded border border-dashed border-neutral-800 p-6 text-center">
          <div className="space-y-1">
            <p className="text-sm text-neutral-300">
              {status === 'processing'
                ? 'Пайплайн импорта выполняется...'
                : 'Результат импорта пока пуст'}
            </p>
            <p className="text-xs text-neutral-500">
              Здесь будет отображаться Diff-патч и резолвинг действий для «{item.name}».
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div className="rounded border border-neutral-800 bg-neutral-950 p-2.5">
              <p className="text-neutral-500">Создано узлов</p>
              <p className="mt-1 text-base font-medium text-emerald-300">
                +{patch.stats.nodesCreated}
              </p>
            </div>
            <div className="rounded border border-neutral-800 bg-neutral-950 p-2.5">
              <p className="text-neutral-500">Обновлено узлов</p>
              <p className="mt-1 text-base font-medium text-amber-300">
                ~{patch.stats.nodesUpdated}
              </p>
            </div>
            <div className="rounded border border-neutral-800 bg-neutral-950 p-2.5">
              <p className="text-neutral-500">Связей</p>
              <p className="mt-1 text-base font-medium text-neutral-200">
                {patch.stats.edgesUpserted}
              </p>
            </div>
            <div className="rounded border border-neutral-800 bg-neutral-950 p-2.5">
              <p className="text-neutral-500">Конфликты</p>
              <p className="mt-1 text-base font-medium text-red-300">
                {patch.stats.conflictsCount}
              </p>
            </div>
          </div>

          {patch.conflicts.length > 0 && (
            <div className="space-y-2 rounded border border-amber-900/70 bg-amber-950/30 p-3 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-amber-200">
                <AlertTriangle aria-hidden="true" size={14} />
                Обнаруженные противоречия ({patch.conflicts.length})
              </div>
              <ul className="space-y-1 text-amber-100/90">
                {patch.conflicts.map((c) => (
                  <li key={c.stagingKey}>
                    <span className="font-medium">{c.name}</span> ({c.elementLabel}): {c.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-2">
            <h3 className="text-xs font-medium text-neutral-400">
              Операции над узлами ({patch.nodes.length})
            </h3>
            <div className="space-y-1.5">
              {patch.nodes.map((node) => (
                <div
                  key={node.nodeId}
                  className="rounded border border-neutral-800 bg-neutral-950 p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-neutral-100">
                      {node.name}{' '}
                      <span className="text-neutral-500">({node.elementLabel})</span>
                    </span>
                    <span className="rounded border border-neutral-700 px-1.5 py-0.5 text-[11px] text-neutral-300">
                      {node.resolutionAction}
                    </span>
                  </div>
                  {node.summary && (
                    <p className="mt-1 line-clamp-3 text-neutral-400">{node.summary}</p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {patch.edges.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-medium text-neutral-400">
                Связи ({patch.edges.length})
              </h3>
              <div className="space-y-1">
                {patch.edges.map((edge) => (
                  <div
                    key={edge.edgeId}
                    className="rounded border border-neutral-800 bg-neutral-950 px-2.5 py-1.5 text-xs text-neutral-300"
                  >
                    {edge.sourceName} —[{edge.relationLabel}]→ {edge.targetName}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
