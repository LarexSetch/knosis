import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import AssociationEditor from './AssociationEditor';
import type { OntologyAssociation, OntologyElement } from '../types';

type AssociationsListProps = {
  associations: OntologyAssociation[];
  elements: OntologyElement[];
  onChange: (associations: OntologyAssociation[]) => void;
};

type EditingAssociationState = {
  isNew: boolean;
  previousLabel: string;
  association: OntologyAssociation;
};

export default function AssociationsList({ associations, elements, onChange }: AssociationsListProps) {
  const [editing, setEditing] = useState<EditingAssociationState | null>(null);

  function saveAssociation(association: OntologyAssociation) {
    if (!editing) {
      return;
    }

    onChange(
      editing.isNew
        ? [...associations, association]
        : associations.map((item) => (item.label === editing.previousLabel ? association : item)),
    );
    setEditing(null);
  }

  function deleteAssociation(label: string) {
    onChange(associations.filter((association) => association.label !== label));
  }

  return (
    <section className="space-y-2 border-t border-neutral-800 pt-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium text-neutral-300">Ассоциации</h3>
        <button
          aria-label="Добавить ассоциацию"
          className="rounded p-1 hover:bg-neutral-800"
          onClick={() => setEditing({
            isNew: true,
            previousLabel: '',
            association: {
              label: '',
              name: '',
              summary: '',
              elementLabels: [],
              elementsAll: false,
            },
          })}
          type="button"
        >
          <Plus aria-hidden="true" size={14} />
        </button>
      </div>
      {associations.length ? (
        <ul className="space-y-1">
          {associations.map((association) => (
            <li className="flex items-start gap-1 rounded border border-neutral-800 p-2" key={association.label}>
              <button
                className="min-w-0 flex-1 text-left"
                onClick={() => setEditing({
                  isNew: false,
                  previousLabel: association.label,
                  association,
                })}
                type="button"
              >
                <span className="block truncate text-xs text-neutral-200">{association.name}</span>
                <span className="mt-1 block text-xs text-neutral-500">
                  {association.elementsAll ? 'Все элементы' : `${association.elementLabels.length} элементов`}
                </span>
              </button>
              <button
                aria-label={`Редактировать ассоциацию ${association.name}`}
                className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
                onClick={() => setEditing({
                  isNew: false,
                  previousLabel: association.label,
                  association,
                })}
                type="button"
              >
                <Pencil aria-hidden="true" size={13} />
              </button>
              <button
                aria-label={`Удалить ассоциацию ${association.name}`}
                className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
                onClick={() => deleteAssociation(association.label)}
                type="button"
              >
                <Trash2 aria-hidden="true" size={13} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-neutral-500">Нет ассоциаций</p>
      )}

      {editing && (
        <AssociationEditor
          association={editing.association}
          elements={elements}
          existingLabels={associations
            .map((item) => item.label)
            .filter((label) => editing.isNew || label !== editing.previousLabel)}
          onOpenChange={(open) => {
            if (!open) {
              setEditing(null);
            }
          }}
          onSave={saveAssociation}
        />
      )}
    </section>
  );
}
