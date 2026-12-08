import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  useNodesState,
  type Edge,
  type Node,
  type XYPosition,
} from '@xyflow/react';
import type { DialogueGraphResponse } from '../../../../../backend/src/chat/dto/responses.dto';
import type {
  DialogueElement,
  DialogueLink,
  DialogueState,
  ElementKind,
  ElementStatus,
  LinkType,
} from '../../../../../backend/src/chat/thread/thread.types';
import '@xyflow/react/dist/style.css';

interface ConceptGraphProps {
  graph: DialogueGraphResponse | null;
  isLoading: boolean;
}

const COLUMN_WIDTH = 230;
const ROW_HEIGHT = 90;
/** Extra space between groups of different kinds. */
const GROUP_GAP = 40;

/** Rows are grouped by kind in this order. */
const KIND_ORDER: ElementKind[] = ['intent', 'result', 'object', 'aspect', 'bound', 'reason'];

const KIND_STYLE: Record<ElementKind, { name: string; color: string }> = {
  intent: { name: 'Намерение', color: '#60a5fa' },
  result: { name: 'Результат', color: '#34d399' },
  object: { name: 'Объект', color: '#a78bfa' },
  aspect: { name: 'Аспект', color: '#94a3b8' },
  bound: { name: 'Ограничение', color: '#fb923c' },
  reason: { name: 'Причина', color: '#f87171' },
};

const STATUS_NAME: Record<ElementStatus, string> = {
  current: 'Текущая версия',
  changed: 'Заменён новой версией',
  merged: 'Объединён',
  removed: 'Удалён',
  finished: 'Завершён',
};

const STATE_STYLE: Record<DialogueState, { name: string; className: string }> = {
  init: { name: 'Начало', className: 'bg-neutral-800 text-neutral-300' },
  clarifying: { name: 'Уточнение', className: 'bg-amber-900 text-amber-200' },
  proposing: { name: 'Ожидает подтверждения результата', className: 'bg-sky-900 text-sky-200' },
  finished: { name: 'Завершён', className: 'bg-emerald-900 text-emerald-200' },
};

/** Edge colour by relation type; transform edges are animated. */
const LINK_COLOR: Record<LinkType, string> = {
  changed_to: '#a3a3a3',
  merged_into: '#c084fc',
  alternative_to: '#fbbf24',
  removed_by: '#f87171',
  finished_with: '#34d399',
  relates_to: '#737373',
  contains: '#737373',
  involve: '#60a5fa',
  requires: '#fb923c',
  constraints_by: '#fb923c',
  depends_on: '#a78bfa',
  conflicts_with: '#ef4444',
  draft: '#34d399',
};

function nodeStyle(element: DialogueElement, inIssue: boolean): CSSProperties {
  const { color } = KIND_STYLE[element.kind];
  const unmet = element.kind === 'bound' && element.boundType === 'requires' && element.satisfied === false;
  return {
    width: 190,
    padding: 6,
    fontSize: 12,
    textAlign: 'left',
    border: `2px ${unmet ? 'dashed' : 'solid'} ${color}`,
    boxShadow: inIssue ? '0 0 0 3px #f59e0b' : element.approved ? '0 0 0 3px #10b981' : undefined,
    opacity: element.status === 'current' || element.status === 'finished' ? 1 : 0.45,
    textDecoration: element.status === 'removed' ? 'line-through' : undefined,
  };
}

/**
 * Lays out each element's version path (`changed_to`) as one row, oldest left, newest right;
 * rows are grouped by kind (intents first) and ordered by when the element first appeared.
 */
function layout(graph: DialogueGraphResponse, onlyCurrent: boolean): { nodes: Node[]; edges: Edge[] } {
  const visible = (element: DialogueElement) =>
    !onlyCurrent || element.status === 'current' || element.status === 'finished' || element.approved === true;
  const elements = graph.elements.filter(visible);
  const byUid = new Map(elements.map((element) => [element.uid, element]));
  const versions = graph.links.filter((link) => link.type === 'changed_to' && byUid.has(link.source) && byUid.has(link.target));
  const next = new Map(versions.map((link) => [link.source, link.target]));
  const hasPrevious = new Set(versions.map((link) => link.target));
  const inIssue = new Set(graph.issues.flatMap((issue) => issue.elements));

  const nodes: Node[] = [];
  const placed = new Set<string>();
  let y = 0;
  for (const kind of KIND_ORDER) {
    const roots = elements
      .filter((element) => element.kind === kind && !hasPrevious.has(element.uid))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (roots.length === 0) {
      continue;
    }
    for (const root of roots) {
      let current: DialogueElement | undefined = root;
      let column = 0;
      while (current && !placed.has(current.uid)) {
        placed.add(current.uid);
        nodes.push({
          id: current.uid,
          position: { x: column++ * COLUMN_WIDTH, y },
          data: {
            label: (
              <div title={current.description}>
                <div style={{ color: KIND_STYLE[kind].color, fontSize: 10 }}>
                  {KIND_STYLE[kind].name}
                  {current.role === 'assistant' && ' · ассистент'}
                  {current.kind === 'bound' && (current.boundType === 'requires' ? ' · условие' : ' · ограничение')}
                  {current.approved && ' · утверждён'}
                </div>
                <div>{current.title}</div>
              </div>
            ),
          },
          sourcePosition: Position.Right,
          targetPosition: Position.Left,
          style: nodeStyle(current, inIssue.has(current.uid)),
        });
        const nextUid = next.get(current.uid);
        current = nextUid ? byUid.get(nextUid) : undefined;
      }
      y += ROW_HEIGHT;
    }
    y += GROUP_GAP;
  }

  const edges: Edge[] = graph.links
    .filter((link) => byUid.has(link.source) && byUid.has(link.target))
    .map((link: DialogueLink, index) => {
      const color = LINK_COLOR[link.type];
      return {
        id: `${link.label}-${index}`,
        source: link.source,
        target: link.target,
        label: link.type,
        animated: link.label === 'transform_to',
        style: {
          stroke: color,
          strokeDasharray: link.type === 'alternative_to' || link.type === 'draft' ? '6 4' : undefined,
        },
        labelStyle: { fill: color, fontSize: 10 },
        markerEnd: { type: MarkerType.ArrowClosed, color },
      };
    });

  return { nodes, edges };
}

/** Part 3: the chat's dialogue graph (intents, results, objects and their relations), with zoom, pan and draggable nodes. */
export default function ConceptGraph({ graph, isLoading }: ConceptGraphProps) {
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [onlyCurrent, setOnlyCurrent] = useState(false);
  const layouted = useMemo(() => (graph ? layout(graph, onlyCurrent) : { nodes: [], edges: [] }), [graph, onlyCurrent]);
  const [nodes, setNodes, onNodesChange] = useNodesState(layouted.nodes);
  const edges = layouted.edges;
  // Positions of nodes the user moved, by element uid: kept when the graph reloads.
  const movedPositions = useRef(new Map<string, XYPosition>());
  const [hasMoved, setHasMoved] = useState(false);
  const selected = graph?.elements.find((element) => element.uid === selectedUid);
  const state = STATE_STYLE[graph?.state ?? 'init'];

  useEffect(() => {
    setNodes(
      layouted.nodes.map((node) => ({ ...node, position: movedPositions.current.get(node.id) ?? node.position })),
    );
  }, [layouted, setNodes]);

  function resetLayout() {
    movedPositions.current.clear();
    setHasMoved(false);
    setNodes(layouted.nodes);
  }

  function selectedLinks(uid: string): string[] {
    const title = (id: string) => graph?.elements.find((element) => element.uid === id)?.title ?? '?';
    return (graph?.links ?? [])
      .filter((link) => link.source === uid || link.target === uid)
      .map((link) => (link.source === uid ? `→ ${link.type} → ${title(link.target)}` : `← ${link.type} ← ${title(link.source)}`));
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <h2 className="flex items-center gap-2 border-b border-neutral-800 p-2 text-sm font-medium">
        Граф диалога
        <span className={`rounded px-1.5 py-0.5 text-xs font-normal ${state.className}`}>{state.name}</span>
        {isLoading && <span className="font-normal text-neutral-400">· обновляется…</span>}
        <label className="ml-auto flex items-center gap-1 text-xs font-normal text-neutral-400">
          <input checked={onlyCurrent} onChange={(event) => setOnlyCurrent(event.target.checked)} type="checkbox" />
          Только актуальные
        </label>
      </h2>
      {graph && graph.issues.length > 0 && (
        <ul className="border-b border-neutral-800 px-3 py-1 text-xs text-amber-300">
          {graph.issues.map((issue, index) => (
            <li key={index}>• {issue.summary}</li>
          ))}
        </ul>
      )}
      <div className="min-h-0 flex-1">
        <ReactFlow
          // Remount on new data so the view fits the updated graph.
          key={graph ? `${graph.elements.length}-${graph.links.length}-${onlyCurrent}` : 'empty'}
          colorMode="dark"
          edges={edges}
          fitView
          maxZoom={2}
          minZoom={0.1}
          nodes={nodes}
          nodesConnectable={false}
          onNodeClick={(_, node) => setSelectedUid(node.id)}
          onNodeDragStop={(_, __, moved) => {
            for (const node of moved) {
              movedPositions.current.set(node.id, node.position);
            }
            setHasMoved(true);
          }}
          onNodesChange={onNodesChange}
          onPaneClick={() => setSelectedUid(null)}
        >
          <Background />
          <Controls showInteractive={false} />
          <Panel className="flex flex-wrap gap-2 rounded bg-neutral-900/80 p-1 text-[10px]" position="bottom-center">
            {KIND_ORDER.map((kind) => (
              <span key={kind} style={{ color: KIND_STYLE[kind].color }}>
                ■ {KIND_STYLE[kind].name}
              </span>
            ))}
          </Panel>
          {hasMoved && (
            <Panel position="bottom-right">
              <button className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs hover:bg-neutral-800" onClick={resetLayout} type="button">
                Сбросить расположение
              </button>
            </Panel>
          )}
          {nodes.length === 0 && !isLoading && (
            <Panel position="top-center">
              <p className="text-sm text-neutral-400">Элементов диалога пока нет</p>
            </Panel>
          )}
          {selected && (
            <Panel className="max-w-xs rounded border border-neutral-700 bg-neutral-900 p-2 text-sm" position="top-right">
              <p className="text-xs" style={{ color: KIND_STYLE[selected.kind].color }}>
                {KIND_STYLE[selected.kind].name}
                {selected.kind === 'bound' && (selected.boundType === 'requires' ? ' · условие (requires)' : ' · ограничение (constraints_by)')}
              </p>
              <p className="font-medium">{selected.title}</p>
              {selected.description && <p className="whitespace-pre-wrap text-neutral-300">{selected.description}</p>}
              {selected.kind === 'result' && (
                <p className="mt-1 text-xs">{selected.approved ? '✔ Утверждён пользователем' : 'Черновик, не утверждён'}</p>
              )}
              {selected.kind === 'bound' && selected.boundType === 'requires' && (
                <p className="mt-1 text-xs">{selected.satisfied ? 'Условие известно' : 'Условие ещё не известно'}</p>
              )}
              <ul className="mt-1 text-xs text-neutral-400">
                {selectedLinks(selected.uid).map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-neutral-400">
                {STATUS_NAME[selected.status]} · {new Date(selected.createdAt).toLocaleString()}
              </p>
            </Panel>
          )}
        </ReactFlow>
      </div>
    </section>
  );
}
