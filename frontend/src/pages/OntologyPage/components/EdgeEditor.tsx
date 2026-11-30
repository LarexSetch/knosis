import type { OntologyRelation } from '../types';

type EdgeEditorProps = {
  edge: OntologyRelation;
  nameError?: string | null;
  labelError?: string | null;
  onNameChange: (name: string) => void;
  onLabelChange: (label: string) => void;
  onChange: (edge: OntologyRelation) => void;
};

const fieldClassName = 'w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1.5 text-sm outline-none focus:border-neutral-500';

export default function EdgeEditor({
  edge,
  nameError,
  labelError,
  onNameChange,
  onLabelChange,
  onChange,
}: EdgeEditorProps) {
  return (
    <div className="space-y-4">
      <label className="block space-y-1 text-xs text-neutral-400">
        Название
        <input
          className={`${fieldClassName}${nameError ? ' border-red-700 focus:border-red-500' : ''}`}
          onChange={(event) => onNameChange(event.target.value)}
          value={edge.name}
        />
        {nameError && (
          <span className="block text-xs text-red-300">{nameError}</span>
        )}
      </label>
      <label className="block space-y-1 text-xs text-neutral-400">
        Label
        <input
          className={`${fieldClassName}${labelError ? ' border-red-700 focus:border-red-500' : ''}`}
          onChange={(event) => onLabelChange(event.target.value)}
          value={edge.label}
        />
        {labelError && (
          <span className="block text-xs text-red-300">{labelError}</span>
        )}
      </label>
      <label className="block space-y-1 text-xs text-neutral-400">
        Описание
        <textarea
          className={`${fieldClassName} min-h-20 resize-y`}
          onChange={(event) => onChange({ ...edge, summary: event.target.value })}
          value={edge.summary}
        />
      </label>
    </div>
  );
}
