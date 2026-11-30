import type { ImportDetailsData } from '../types';

type ImportResultProps = {
  item: ImportDetailsData | undefined;
};

export default function ImportResult({ item }: ImportResultProps) {
  return (
    <section aria-label="Результат импорта" className="flex min-w-0 flex-1 flex-col p-4">
      <h2 className="mb-4 text-sm font-medium">Результат импорта</h2>
      <div className="grid min-h-0 flex-1 place-items-center rounded border border-dashed border-neutral-800 p-6 text-center">
        {item ? (
          <div className="space-y-1">
            <p className="text-sm text-neutral-300">Результат импорта пока пуст</p>
            <p className="text-xs text-neutral-500">
              Здесь будет отображаться резолвинг действий для «{item.name}».
            </p>
          </div>
        ) : (
          <p className="text-sm text-neutral-400">Выберите импорт для просмотра результата.</p>
        )}
      </div>
    </section>
  );
}
