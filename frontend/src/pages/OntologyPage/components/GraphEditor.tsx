import { useEffect, useMemo, useRef } from 'react';
import {
  Background,
  ConnectionMode,
  Controls,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { Plus } from 'lucide-react';
import type {
  DraftNewGraphItem,
  GraphSelection,
  OntologyDocument,
  OntologyRelation,
} from '../types';
import '@xyflow/react/dist/style.css';

type HandleSide = 'top' | 'right' | 'bottom' | 'left';
type SideCounts = Record<HandleSide, number>;

type OntologyNodeData = {
  label: string;
  color: string;
  sideCounts: SideCounts;
};

type OntologyFlowNode = Node<OntologyNodeData, 'ontology'>;

const DEFAULT_NODE_WIDTH = 120;
const DEFAULT_NODE_HEIGHT = 36;
const EDGE_KEY_PREFIX = 'edge-';
const DRAFT_VERTEX_KEY = '__draft_vertex__';
const DRAFT_EDGE_KEY = '__draft_edge__';
const HANDLE_SIDES: readonly HandleSide[] = ['top', 'right', 'bottom', 'left'];
const SIDE_TO_POSITION: Record<HandleSide, Position> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
};

function createEdgeKey(index: number): string {
  return `${EDGE_KEY_PREFIX}${index}`;
}

function parseEdgeKey(edgeKey: string): number | null {
  if (!edgeKey.startsWith(EDGE_KEY_PREFIX)) {
    return null;
  }

  const parsed = Number(edgeKey.slice(EDGE_KEY_PREFIX.length));
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function createDefaultSideCounts(): SideCounts {
  return { top: 1, right: 1, bottom: 1, left: 1 };
}

function areSideCountsEqual(a: SideCounts, b: SideCounts): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
}

function getHandleStyle(side: HandleSide, index: number, count: number) {
  const offset = `${((index + 1) / (count + 1)) * 100}%`;
  return side === 'top' || side === 'bottom' ? { left: offset } : { top: offset };
}

function OntologyNode({ id, data, selected }: NodeProps<OntologyFlowNode>) {
  const updateNodeInternals = useUpdateNodeInternals();
  const { top, right, bottom, left } = data.sideCounts;

  useEffect(() => {
    updateNodeInternals(id);
  }, [id, top, right, bottom, left, updateNodeInternals]);

  return (
    <div
      className="relative rounded px-3 py-2 text-xs text-neutral-100"
      style={{
        background: data.color,
        border: selected ? '1px solid #d4d4d4' : '1px solid #737373',
      }}
    >
      {HANDLE_SIDES.map((side) => {
        const count = Math.max(1, data.sideCounts[side]);
        return Array.from({ length: count }, (_, index) => (
          <Handle
            id={`${side}-${index}`}
            key={`${side}-${index}`}
            position={SIDE_TO_POSITION[side]}
            style={getHandleStyle(side, index, count)}
            type="source"
          />
        ));
      })}
      <span>{data.label}</span>
    </div>
  );
}

const nodeTypes = {
  ontology: OntologyNode,
};

function getNodeCenter(node: OntologyFlowNode): { x: number; y: number } {
  const width = node.measured?.width ?? DEFAULT_NODE_WIDTH;
  const height = node.measured?.height ?? DEFAULT_NODE_HEIGHT;
  return {
    x: node.position.x + width / 2,
    y: node.position.y + height / 2,
  };
}

function getAdaptiveSides(
  sourceNode: OntologyFlowNode | undefined,
  targetNode: OntologyFlowNode | undefined,
): { sourceSide: HandleSide; targetSide: HandleSide } {
  if (!sourceNode || !targetNode) {
    return { sourceSide: 'bottom', targetSide: 'top' };
  }

  const sourceCenter = getNodeCenter(sourceNode);
  const targetCenter = getNodeCenter(targetNode);
  const dx = targetCenter.x - sourceCenter.x;
  const dy = targetCenter.y - sourceCenter.y;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { sourceSide: 'right', targetSide: 'left' }
      : { sourceSide: 'left', targetSide: 'right' };
  }

  return dy >= 0
    ? { sourceSide: 'bottom', targetSide: 'top' }
    : { sourceSide: 'top', targetSide: 'bottom' };
}

type EndpointAttachment = {
  edgeKey: string;
  otherCenterAxis: number;
  orderIndex: number;
};

type AdaptiveLayout = {
  sideCountsByNode: Map<string, SideCounts>;
  handlesByEdgeKey: Map<string, { sourceHandle: string; targetHandle: string }>;
};

function computeAdaptiveLayout(
  nodes: OntologyFlowNode[],
  relations: Array<{ key: string; relation: OntologyRelation }>,
): AdaptiveLayout {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const endpointsByKey = new Map<string, EndpointAttachment[]>();
  const sidesByEdgeKey = new Map<string, { sourceSide: HandleSide; targetSide: HandleSide }>();

  relations.forEach(({ key: edgeKey, relation }, orderIndex) => {
    const sourceNode = nodeMap.get(relation.sourceElementLabel);
    const targetNode = nodeMap.get(relation.targetElementLabel);
    const { sourceSide, targetSide } = getAdaptiveSides(sourceNode, targetNode);
    sidesByEdgeKey.set(edgeKey, { sourceSide, targetSide });

    const sourceCenter = sourceNode ? getNodeCenter(sourceNode) : { x: 0, y: 0 };
    const targetCenter = targetNode ? getNodeCenter(targetNode) : { x: 0, y: 0 };

    const addEndpoint = (nodeLabel: string, side: HandleSide, otherCenter: { x: number; y: number }) => {
      const endpointKey = `${nodeLabel}:${side}`;
      const list = endpointsByKey.get(endpointKey) ?? [];
      list.push({
        edgeKey,
        otherCenterAxis: side === 'top' || side === 'bottom' ? otherCenter.x : otherCenter.y,
        orderIndex,
      });
      endpointsByKey.set(endpointKey, list);
    };

    addEndpoint(relation.sourceElementLabel, sourceSide, targetCenter);
    addEndpoint(relation.targetElementLabel, targetSide, sourceCenter);
  });

  const sideCountsByNode = new Map<string, SideCounts>();
  nodes.forEach((node) => sideCountsByNode.set(node.id, createDefaultSideCounts()));

  const slotIndexByKey = new Map<string, number>();

  endpointsByKey.forEach((attachments, endpointKey) => {
    attachments.sort(
      (a, b) => a.otherCenterAxis - b.otherCenterAxis || a.orderIndex - b.orderIndex,
    );

    const separatorIndex = endpointKey.lastIndexOf(':');
    const nodeLabel = endpointKey.slice(0, separatorIndex);
    const side = endpointKey.slice(separatorIndex + 1) as HandleSide;

    const counts = sideCountsByNode.get(nodeLabel) ?? createDefaultSideCounts();
    counts[side] = Math.max(1, attachments.length);
    sideCountsByNode.set(nodeLabel, counts);

    attachments.forEach((attachment, index) => {
      slotIndexByKey.set(`${attachment.edgeKey}:${endpointKey}`, index);
    });
  });

  const handlesByEdgeKey = new Map<string, { sourceHandle: string; targetHandle: string }>();
  relations.forEach(({ key: edgeKey, relation }) => {
    const sides = sidesByEdgeKey.get(edgeKey) ?? { sourceSide: 'bottom', targetSide: 'top' };
    const sourceSlot = slotIndexByKey.get(`${edgeKey}:${relation.sourceElementLabel}:${sides.sourceSide}`) ?? 0;
    const targetSlot = slotIndexByKey.get(`${edgeKey}:${relation.targetElementLabel}:${sides.targetSide}`) ?? 0;

    handlesByEdgeKey.set(edgeKey, {
      sourceHandle: `${sides.sourceSide}-${sourceSlot}`,
      targetHandle: `${sides.targetSide}-${targetSlot}`,
    });
  });

  return { sideCountsByNode, handlesByEdgeKey };
}

type GraphEditorProps = {
  document: OntologyDocument;
  selection: GraphSelection;
  draftNewItem: DraftNewGraphItem;
  onSelect: (selection: GraphSelection) => void;
  onMoveVertex: (label: string, position: { x: number; y: number }) => void;
  onMoveDraftVertex: (position: { x: number; y: number }) => void;
  onAddVertex: () => void;
  onConnect: (sourceElementLabel: string, targetElementLabel: string) => void;
  onReconnect: (relationIndex: number, sourceElementLabel: string, targetElementLabel: string) => void;
  onDeleteEdge: (relationIndex: number) => void;
};

export default function GraphEditor({
  document,
  selection,
  draftNewItem,
  onSelect,
  onMoveVertex,
  onMoveDraftVertex,
  onAddVertex,
  onConnect,
  onReconnect,
  onDeleteEdge,
}: GraphEditorProps) {
  const initialNodes = useMemo<OntologyFlowNode[]>(() => {
    const savedNodes: OntologyFlowNode[] = document.elements.map((element) => ({
      id: element.label,
      type: 'ontology',
      position: element.meta.position,
      data: {
        label: element.name,
        color: element.meta.color,
        sideCounts: createDefaultSideCounts(),
      },
    }));

    if (draftNewItem?.kind === 'vertex') {
      savedNodes.push({
        id: DRAFT_VERTEX_KEY,
        type: 'ontology',
        position: draftNewItem.element.meta.position,
        data: {
          label: draftNewItem.element.name || 'Новый элемент',
          color: draftNewItem.element.meta.color,
          sideCounts: createDefaultSideCounts(),
        },
      });
    }

    return savedNodes;
  }, [document.elements, draftNewItem]);

  const allRelations = useMemo(() => {
    const list = document.relations.map((relation, index) => ({
      key: createEdgeKey(index),
      relation,
      isSelected: selection?.kind === 'edge' && selection.index === index,
    }));

    if (draftNewItem?.kind === 'edge') {
      list.push({
        key: DRAFT_EDGE_KEY,
        relation: draftNewItem.relation,
        isSelected: selection?.kind === 'draft-edge',
      });
    }

    return list;
  }, [document.relations, draftNewItem, selection]);

  const [nodes, setNodes, onNodesChange] = useNodesState<OntologyFlowNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const reconnectSuccessfulRef = useRef(true);

  useEffect(() => {
    setNodes((currentNodes) => {
      const currentById = new Map(currentNodes.map((node) => [node.id, node]));

      return initialNodes.map((node) => {
        const existing = currentById.get(node.id);
        return existing
          ? {
              ...existing,
              position: node.position,
              selected: node.id === DRAFT_VERTEX_KEY
                ? selection?.kind === 'draft-vertex'
                : selection?.kind === 'vertex' && selection.label === node.id,
              data: {
                ...node.data,
                sideCounts: existing.data.sideCounts,
              },
            }
          : {
              ...node,
              selected: node.id === DRAFT_VERTEX_KEY
                ? selection?.kind === 'draft-vertex'
                : selection?.kind === 'vertex' && selection.label === node.id,
            };
      });
    });
  }, [initialNodes, selection, setNodes]);

  useEffect(() => {
    const { sideCountsByNode, handlesByEdgeKey } = computeAdaptiveLayout(nodes, allRelations);

    setNodes((currentNodes) => {
      let hasChanges = false;
      const nextNodes = currentNodes.map((node) => {
        const nextCounts = sideCountsByNode.get(node.id) ?? createDefaultSideCounts();
        if (areSideCountsEqual(node.data.sideCounts, nextCounts)) {
          return node;
        }
        hasChanges = true;
        return {
          ...node,
          data: { ...node.data, sideCounts: nextCounts },
        };
      });

      return hasChanges ? nextNodes : currentNodes;
    });

    setEdges(
      allRelations.map(({ key: edgeKey, relation, isSelected }) => {
        const handles = handlesByEdgeKey.get(edgeKey) ?? {
          sourceHandle: 'bottom-0',
          targetHandle: 'top-0',
        };

        return {
          id: edgeKey,
          source: relation.sourceElementLabel,
          target: relation.targetElementLabel,
          sourceHandle: handles.sourceHandle,
          targetHandle: handles.targetHandle,
          label: relation.name || (edgeKey === DRAFT_EDGE_KEY ? 'Новая связь' : ''),
          selected: isSelected,
          interactionWidth: 28,
          labelStyle: { fill: '#a3a3a3', fontSize: 11 },
          labelBgStyle: { fill: '#111111' },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#737373' },
          style: { stroke: '#737373' },
        };
      }),
    );
  }, [nodes, allRelations, setNodes, setEdges]);

  function handleConnect(connection: Connection) {
    if (
      !connection.source
      || !connection.target
      || connection.source === connection.target
      || connection.source === DRAFT_VERTEX_KEY
      || connection.target === DRAFT_VERTEX_KEY
    ) {
      return;
    }

    onConnect(connection.source, connection.target);
  }

  function handleReconnectStart() {
    reconnectSuccessfulRef.current = false;
  }

  function handleReconnect(oldEdge: Edge, newConnection: Connection) {
    reconnectSuccessfulRef.current = true;
    const edgeIndex = parseEdgeKey(oldEdge.id);
    if (
      edgeIndex === null
      || !newConnection.source
      || !newConnection.target
      || newConnection.source === newConnection.target
      || newConnection.source === DRAFT_VERTEX_KEY
      || newConnection.target === DRAFT_VERTEX_KEY
    ) {
      return;
    }

    onReconnect(edgeIndex, newConnection.source, newConnection.target);
  }

  function handleReconnectEnd(_: MouseEvent | TouchEvent, edge: Edge) {
    if (!reconnectSuccessfulRef.current) {
      const edgeIndex = parseEdgeKey(edge.id);
      if (edgeIndex !== null) {
        onDeleteEdge(edgeIndex);
      }
    }
    reconnectSuccessfulRef.current = true;
  }

  return (
    <div className="h-full min-h-0 min-w-0 flex-1">
      <ReactFlow
        colorMode="dark"
        connectionMode={ConnectionMode.Loose}
        connectionRadius={44}
        reconnectRadius={24}
        nodeTypes={nodeTypes}
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={handleConnect}
        onReconnectStart={handleReconnectStart}
        onReconnect={handleReconnect}
        onReconnectEnd={handleReconnectEnd}
        onNodeClick={(_, node) => {
          onSelect(
            node.id === DRAFT_VERTEX_KEY
              ? { kind: 'draft-vertex' }
              : { kind: 'vertex', label: node.id },
          );
        }}
        onEdgeClick={(_, edge) => {
          if (edge.id === DRAFT_EDGE_KEY) {
            onSelect({ kind: 'draft-edge' });
            return;
          }

          const edgeIndex = parseEdgeKey(edge.id);
          if (edgeIndex !== null) {
            onSelect({ kind: 'edge', index: edgeIndex });
          }
        }}
        onPaneClick={() => onSelect(null)}
        onNodeDragStop={(_, node) => {
          if (node.id === DRAFT_VERTEX_KEY) {
            onMoveDraftVertex(node.position);
            return;
          }
          onMoveVertex(node.id, node.position);
        }}
        minZoom={0.1}
        maxZoom={2}
        fitView
        fitViewOptions={{ padding: 0.3 }}
        nodesDraggable
        nodesConnectable
        edgesReconnectable
        elevateEdgesOnSelect
        elementsSelectable
      >
        <Background color="#404040" gap={24} size={1} />
        <Panel position="top-left">
          <button
            className="flex items-center gap-1.5 rounded border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-xs font-medium text-neutral-100 shadow hover:bg-neutral-800"
            onClick={onAddVertex}
            type="button"
          >
            <Plus aria-hidden="true" size={14} />
            Добавить элемент
          </button>
        </Panel>
        <Controls position="top-right" showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
