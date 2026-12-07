import { useEffect, useMemo, useRef, useState } from 'react';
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
import type { ConceptGraphResponse } from '../../../../../backend/src/chat/dto/responses.dto';
import '@xyflow/react/dist/style.css';

interface ConceptGraphProps {
  graph: ConceptGraphResponse | null;
  isLoading: boolean;
}

const COLUMN_WIDTH = 220;
const ROW_HEIGHT = 110;

type ConceptVersion = ConceptGraphResponse['concepts'][number];

/**
 * Lays out each concept's version path as one row (oldest left, newest right);
 * rows are ordered by when the concept first appeared.
 */
function layout(graph: ConceptGraphResponse): { nodes: Node[]; edges: Edge[] } {
  const byUid = new Map(graph.concepts.map((concept) => [concept.uid, concept]));
  const next = new Map(graph.evolutions.map((edge) => [edge.source, edge.target]));
  const hasPrevious = new Set(graph.evolutions.map((edge) => edge.target));

  const roots = graph.concepts
    .filter((concept) => !hasPrevious.has(concept.uid))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const nodes: Node[] = [];
  const placed = new Set<string>();
  const place = (concept: ConceptVersion, row: number, column: number) => {
    placed.add(concept.uid);
    nodes.push({
      id: concept.uid,
      position: { x: column * COLUMN_WIDTH, y: row * ROW_HEIGHT },
      data: { label: <span title={concept.description}>{concept.name}</span> },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      // Older versions are dimmed; the current version is shown in full.
      style: concept.current ? undefined : { opacity: 0.5 },
    });
  };

  roots.forEach((root, row) => {
    let current: ConceptVersion | undefined = root;
    let column = 0;
    while (current && !placed.has(current.uid)) {
      place(current, row, column++);
      const nextUid = next.get(current.uid);
      current = nextUid ? byUid.get(nextUid) : undefined;
    }
  });
  // Versions not reachable from a root (should not happen) get their own row.
  graph.concepts
    .filter((concept) => !placed.has(concept.uid))
    .forEach((concept, index) => place(concept, roots.length + index, 0));

  const edges: Edge[] = [
    ...graph.evolutions.map((edge, index) => ({
      id: `evolution-${index}`,
      source: edge.source,
      target: edge.target,
      label: edge.predicate,
      animated: true,
      markerEnd: { type: MarkerType.ArrowClosed },
    })),
    ...graph.relations.map((edge, index) => ({
      id: `relation-${index}`,
      source: edge.source,
      target: edge.target,
      label: edge.predicate,
      markerEnd: { type: MarkerType.ArrowClosed },
    })),
  ];

  return { nodes, edges };
}

/** Part 3: the chat's concept graph, with zoom, pan and draggable nodes. */
export default function ConceptGraph({ graph, isLoading }: ConceptGraphProps) {
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const layouted = useMemo(() => (graph ? layout(graph) : { nodes: [], edges: [] }), [graph]);
  const [nodes, setNodes, onNodesChange] = useNodesState(layouted.nodes);
  const edges = layouted.edges;
  // Positions of nodes the user moved, by concept version uid: kept when the graph reloads.
  const movedPositions = useRef(new Map<string, XYPosition>());
  const [hasMoved, setHasMoved] = useState(false);
  const selected = graph?.concepts.find((concept) => concept.uid === selectedUid);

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

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <h2 className="border-b border-neutral-800 p-2 text-sm font-medium">
        Граф концептов {isLoading && <span className="font-normal text-neutral-400">· обновляется…</span>}
      </h2>
      <div className="min-h-0 flex-1">
        <ReactFlow
          // Remount on new data so the view fits the updated graph.
          key={graph ? `${graph.concepts.length}-${graph.relations.length}-${graph.evolutions.length}` : 'empty'}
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
          {hasMoved && (
            <Panel position="bottom-right">
              <button className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs hover:bg-neutral-800" onClick={resetLayout} type="button">
                Сбросить расположение
              </button>
            </Panel>
          )}
          {nodes.length === 0 && !isLoading && (
            <Panel position="top-center">
              <p className="text-sm text-neutral-400">Концептов пока нет</p>
            </Panel>
          )}
          {selected && (
            <Panel className="max-w-xs rounded border border-neutral-700 bg-neutral-900 p-2 text-sm" position="top-right">
              <p className="font-medium">{selected.name}</p>
              <p className="text-neutral-300">{selected.description}</p>
              <p className="mt-1 text-xs text-neutral-400">
                {selected.current ? 'Текущая версия' : 'Прежняя версия'} · {new Date(selected.createdAt).toLocaleString()}
              </p>
            </Panel>
          )}
        </ReactFlow>
      </div>
    </section>
  );
}
