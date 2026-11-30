import { useCallback, useEffect, useRef, useState, type FocusEvent } from 'react';
import { X } from 'lucide-react';
import { transliterateToLabel } from '../transliterate';
import type {
  DraftNewGraphItem,
  ElementUpdateTarget,
  GraphSelection,
  OntologyDocument,
  OntologyElement,
  OntologyRelation,
} from '../types';
import EdgeEditor from './EdgeEditor';
import VertexEditor from './VertexEditor';

type EditableItem = OntologyElement | OntologyRelation;

type ElementEditorProps = {
  selection: GraphSelection;
  draftNewItem: DraftNewGraphItem;
  document: OntologyDocument;
  onClose: () => void;
  onChange: (item: EditableItem, target: ElementUpdateTarget) => void;
  onCreateDraft: (item: EditableItem, selectAfterCreate: boolean) => void;
  onDelete: (selection: Exclude<GraphSelection, null>) => void;
};

function isVertexItem(item: EditableItem): item is OntologyElement {
  return 'meta' in item;
}

function serializeItem(item: EditableItem): string {
  return JSON.stringify(item);
}

function getItemNameError(draft: EditableItem | undefined): string | null {
  if (!draft) {
    return null;
  }
  return draft.name.trim() ? null : 'Название не может быть пустым';
}

function getItemLabelError(
  draft: EditableItem | undefined,
  previousLabel: string,
  document: OntologyDocument,
): string | null {
  if (!draft) {
    return null;
  }

  const trimmedLabel = draft.label.trim();
  if (!trimmedLabel) {
    return 'Label не может быть пустым';
  }

  if (!isVertexItem(draft)) {
    return null;
  }

  const isDuplicate = document.elements.some(
    (element) => element.label !== previousLabel && element.label === trimmedLabel,
  );
  return isDuplicate ? 'Элемент с таким Label уже существует' : null;
}

function selectionToTarget(selection: GraphSelection): ElementUpdateTarget | null {
  if (!selection) {
    return null;
  }
  if (selection.kind === 'vertex') {
    return { kind: 'vertex', previousLabel: selection.label };
  }
  if (selection.kind === 'edge') {
    return { kind: 'edge', index: selection.index };
  }
  return null;
}

function isLabelSyncedWithName(item: EditableItem | undefined): boolean {
  if (!item) {
    return true;
  }
  return item.label === '' || item.label === transliterateToLabel(item.name);
}

export default function ElementEditor({
  selection,
  draftNewItem,
  document,
  onClose,
  onChange,
  onCreateDraft,
  onDelete,
}: ElementEditorProps) {
  const sourceItem: EditableItem | undefined = selection
    ? selection.kind === 'vertex'
      ? document.elements.find((element) => element.label === selection.label)
      : selection.kind === 'edge'
        ? document.relations[selection.index]
        : selection.kind === 'draft-vertex' && draftNewItem?.kind === 'vertex'
          ? draftNewItem.element
          : selection.kind === 'draft-edge' && draftNewItem?.kind === 'edge'
            ? draftNewItem.relation
            : undefined
    : undefined;

  const isDraftSelection = selection?.kind === 'draft-vertex' || selection?.kind === 'draft-edge';

  const selectionKey = selection
    ? selection.kind === 'vertex'
      ? `vertex:${selection.label}`
      : selection.kind === 'edge'
        ? `edge:${selection.index}`
        : selection.kind
    : null;

  const [draft, setDraft] = useState<EditableItem | undefined>(sourceItem);
  const draftRef = useRef<EditableItem | undefined>(sourceItem);
  const sourceItemRef = useRef<EditableItem | undefined>(sourceItem);
  const selectionRef = useRef<GraphSelection>(selection);
  const documentRef = useRef<OntologyDocument>(document);
  const committedTargetRef = useRef<ElementUpdateTarget | null>(selectionToTarget(selection));
  const committedSnapshotRef = useRef<string>(sourceItem ? serializeItem(sourceItem) : '');
  const isLabelAutoRef = useRef<boolean>(isLabelSyncedWithName(sourceItem));
  const onChangeRef = useRef(onChange);
  const onCreateDraftRef = useRef(onCreateDraft);

  sourceItemRef.current = sourceItem;
  selectionRef.current = selection;
  documentRef.current = document;
  onChangeRef.current = onChange;
  onCreateDraftRef.current = onCreateDraft;

  const updateDraft = useCallback((nextItem: EditableItem) => {
    draftRef.current = nextItem;
    setDraft(nextItem);
  }, []);

  const commitIfDirty = useCallback((selectAfterCreate = false) => {
    const currentDraft = draftRef.current;
    const currentSelection = selectionRef.current;
    if (!currentDraft || !currentSelection) {
      return;
    }

    const isDraft = currentSelection.kind === 'draft-vertex' || currentSelection.kind === 'draft-edge';
    const target = committedTargetRef.current;

    if (getItemNameError(currentDraft)) {
      return;
    }

    if (isDraft) {
      if (getItemLabelError(currentDraft, '', documentRef.current)) {
        return;
      }

      const normalizedDraft: EditableItem = {
        ...currentDraft,
        name: currentDraft.name.trim(),
        label: currentDraft.label.trim(),
      };
      draftRef.current = undefined;
      committedTargetRef.current = null;
      committedSnapshotRef.current = '';
      onCreateDraftRef.current(normalizedDraft, selectAfterCreate);
      return;
    }

    if (!target) {
      return;
    }

    if (target.kind === 'vertex') {
      if (!documentRef.current.elements.some((element) => element.label === target.previousLabel)) {
        return;
      }
      if (getItemLabelError(currentDraft, target.previousLabel, documentRef.current)) {
        return;
      }
    } else {
      if (!documentRef.current.relations[target.index]) {
        return;
      }
      if (getItemLabelError(currentDraft, '', documentRef.current)) {
        return;
      }
    }

    const normalizedDraft: EditableItem = {
      ...currentDraft,
      name: currentDraft.name.trim(),
      label: currentDraft.label.trim(),
    };

    const serialized = serializeItem(normalizedDraft);
    if (serialized === committedSnapshotRef.current) {
      return;
    }

    draftRef.current = normalizedDraft;
    committedTargetRef.current = target.kind === 'vertex'
      ? { kind: 'vertex', previousLabel: normalizedDraft.label }
      : target;
    committedSnapshotRef.current = serialized;
    setDraft(normalizedDraft);
    onChangeRef.current(normalizedDraft, target);
  }, []);

  useEffect(() => {
    const nextSource = sourceItemRef.current;
    draftRef.current = nextSource;
    committedTargetRef.current = selectionToTarget(selectionRef.current);
    committedSnapshotRef.current = nextSource ? serializeItem(nextSource) : '';
    isLabelAutoRef.current = isLabelSyncedWithName(nextSource);
    setDraft(nextSource);

    return () => {
      commitIfDirty();
    };
  }, [selectionKey, commitIfDirty]);

  const vertexPositionX = sourceItem && isVertexItem(sourceItem) ? sourceItem.meta.position.x : null;
  const vertexPositionY = sourceItem && isVertexItem(sourceItem) ? sourceItem.meta.position.y : null;

  useEffect(() => {
    if (vertexPositionX === null || vertexPositionY === null) {
      return;
    }

    const currentDraft = draftRef.current;
    if (!currentDraft || !isVertexItem(currentDraft)) {
      return;
    }

    if (
      currentDraft.meta.position.x === vertexPositionX
      && currentDraft.meta.position.y === vertexPositionY
    ) {
      return;
    }

    const updatedDraft: OntologyElement = {
      ...currentDraft,
      meta: {
        ...currentDraft.meta,
        position: { x: vertexPositionX, y: vertexPositionY },
      },
    };
    const wasClean = serializeItem(currentDraft) === committedSnapshotRef.current;
    draftRef.current = updatedDraft;
    setDraft(updatedDraft);
    if (wasClean) {
      committedSnapshotRef.current = serializeItem(updatedDraft);
    }
  }, [vertexPositionX, vertexPositionY]);

  if (!selection || !sourceItem || !draft) {
    return null;
  }

  const previousVertexLabel = committedTargetRef.current?.kind === 'vertex'
    ? committedTargetRef.current.previousLabel
    : '';
  const nameError = getItemNameError(draft);
  const labelError = getItemLabelError(draft, previousVertexLabel, document);
  const isDirty = isDraftSelection || serializeItem(draft) !== committedSnapshotRef.current;

  function handleNameChange(nextName: string) {
    const currentDraft = draftRef.current;
    if (!currentDraft) {
      return;
    }

    const nextDraft: EditableItem = isLabelAutoRef.current
      ? { ...currentDraft, name: nextName, label: transliterateToLabel(nextName) }
      : { ...currentDraft, name: nextName };
    updateDraft(nextDraft);
  }

  function handleLabelChange(nextLabel: string) {
    const currentDraft = draftRef.current;
    if (!currentDraft) {
      return;
    }

    isLabelAutoRef.current = false;
    updateDraft({ ...currentDraft, label: nextLabel });
  }

  function handleBlur(event: FocusEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      commitIfDirty(true);
    }
  }

  function handleClose() {
    commitIfDirty();
    onClose();
  }

  function handleDelete() {
    const currentSelection = selectionRef.current;
    if (!draftRef.current || !currentSelection) {
      return;
    }

    const target = committedTargetRef.current;
    const selectionToDelete: Exclude<GraphSelection, null> =
      currentSelection.kind === 'draft-vertex' || currentSelection.kind === 'draft-edge'
        ? currentSelection
        : target?.kind === 'vertex'
          ? { kind: 'vertex', label: target.previousLabel }
          : { kind: 'edge', index: target?.index ?? 0 };

    // Clear draft refs before deleting so unmount cleanup does not commit a stale edit.
    draftRef.current = undefined;
    committedTargetRef.current = null;
    committedSnapshotRef.current = '';
    onDelete(selectionToDelete);
  }

  return (
    <aside
      aria-label="Редактор элемента"
      className="w-72 shrink-0 overflow-y-auto border-l border-neutral-800 p-4"
      onBlur={handleBlur}
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-medium">{isVertexItem(draft) ? 'Вершина' : 'Связь'}</h2>
        <button
          aria-label="Закрыть редактор элемента"
          className="rounded p-1 hover:bg-neutral-800"
          onClick={handleClose}
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>

      {isVertexItem(draft) ? (
        <VertexEditor
          elements={document.elements}
          labelError={labelError}
          nameError={nameError}
          onChange={updateDraft}
          onLabelChange={handleLabelChange}
          onNameChange={handleNameChange}
          vertex={draft}
        />
      ) : (
        <EdgeEditor
          edge={draft}
          labelError={labelError}
          nameError={nameError}
          onChange={updateDraft}
          onLabelChange={handleLabelChange}
          onNameChange={handleNameChange}
        />
      )}

      <div className="mt-4 flex items-center justify-between gap-2 border-t border-neutral-800 pt-3">
        <button
          className="rounded px-3 py-1.5 text-xs text-red-300 hover:bg-red-950"
          onClick={handleDelete}
          type="button"
        >
          Удалить
        </button>
        <button
          className="rounded border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-100 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!isDirty || Boolean(nameError) || Boolean(labelError)}
          onClick={() => commitIfDirty(true)}
          type="button"
        >
          Сохранить
        </button>
      </div>
    </aside>
  );
}
