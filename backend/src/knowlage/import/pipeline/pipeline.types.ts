export enum ImportStatus {
  PROCESSING = 'processing',
  DONE = 'done',
  PENDING = 'pending',
  REVIEW = 'review',
  FAILED = 'failed',
}

export type ImportPipelineStage =
  | 'queued'
  | 'chunking'
  | 'extracting'
  | 'summarizing'
  | 'resolving'
  | 'applying'
  | 'review'
  | 'done'
  | 'failed';

export interface ImportProgress {
  stage: ImportPipelineStage;
  totalChunks: number;
  processedChunks: number;
  totalVertices: number;
  summarizedVertices: number;
  resolvedVertices: number;
  message?: string;
}

export interface DocumentChunk {
  index: number;
  text: string;
  tokenCount: number;
  headingPath: string[];
  charStart: number;
  charEnd: number;
}

export interface StagingFact {
  chunkIndex: number;
  text: string;
  headingPath: string[];
}

export interface SourceRef {
  importId: string;
  importName: string;
  chunkIndices: number[];
}

export interface StagingVertex {
  key: string;
  name: string;
  normalizedName: string;
  elementLabel: string;
  aliases: string[];
  rawFacts: StagingFact[];
  summary: string;
  searchKeywords: string[];
  semanticTags: string[];
  sourceChunks: number[];
}

export interface StagingEdge {
  key: string;
  sourceKey: string;
  targetKey: string;
  relationLabel: string;
  rawFacts: StagingFact[];
  summary: string;
  sourceChunks: number[];
}

export interface StagingContext {
  key: string;
  contextLabel: string;
  summary: string;
  vertexKeys: string[];
}

export interface StagingGraph {
  vertices: Map<string, StagingVertex>;
  edges: Map<string, StagingEdge>;
  contexts: Map<string, StagingContext>;
  aliasIndex: Map<string, string>;
}

export interface ExtractedVertexPayload {
  name: string;
  elementLabel: string;
  fact_text: string;
  search_keywords: string[];
  semantic_tags: string[];
  aliases?: string[];
}

export interface ExtractedEdgePayload {
  sourceName: string;
  sourceElementLabel: string;
  targetName: string;
  targetElementLabel: string;
  relationLabel: string;
  fact_text?: string;
}

export interface ExtractedContextPayload {
  contextLabel: string;
  summary?: string;
  vertexNames: string[];
}

export interface ExtractedChunkData {
  vertices: ExtractedVertexPayload[];
  edges: ExtractedEdgePayload[];
  contexts: ExtractedContextPayload[];
}

export interface IndexedKnowledgeNode {
  knowledgeId: string;
  nodeId: string;
  elementLabel: string;
  name: string;
  normalizedName: string;
  summary: string;
  value: string;
  searchKeywords: string[];
  semanticTags: string[];
  sourceRefs: SourceRef[];
  score: number;
}

export type ResolutionAction = 'CREATE' | 'TOUCH' | 'MERGE' | 'REPLACE' | 'SPLIT';

export interface VertexResolutionResult {
  stagingKey: string;
  action: ResolutionAction;
  targetNodeId?: string;
  targetNodeName?: string;
  mergedName: string;
  mergedSummary: string;
  mergedKeywords: string[];
  mergedTags: string[];
  confidence: number;
  hasConflict: boolean;
  conflictReason?: string;
  reason?: string;
}

export interface DiffNodeOperation {
  op: 'CREATE_NODE' | 'UPDATE_NODE' | 'TOUCH_NODE';
  stagingKey: string;
  nodeId: string;
  elementLabel: string;
  name: string;
  summary: string;
  value: string;
  searchKeywords: string[];
  semanticTags: string[];
  sourceRef: SourceRef;
  previousSummary?: string;
  resolutionAction: ResolutionAction;
  hasConflict: boolean;
  conflictReason?: string;
}

export interface DiffEdgeOperation {
  op: 'UPSERT_EDGE';
  edgeId: string;
  relationLabel: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourceName: string;
  targetName: string;
  summary: string;
}

export interface DiffContextOperation {
  op: 'UPSERT_CONTEXT';
  contextId: string;
  contextLabel: string;
  summary: string;
  nodeIds: string[];
}

export interface DiffConflict {
  stagingKey: string;
  nodeId?: string;
  name: string;
  elementLabel: string;
  reason: string;
}

export interface GraphDiffPatch {
  importId: string;
  knowledgeId: string;
  ontologyId: string;
  createdAt: string;
  nodes: DiffNodeOperation[];
  edges: DiffEdgeOperation[];
  contexts: DiffContextOperation[];
  conflicts: DiffConflict[];
  stats: {
    chunksProcessed: number;
    stagingVertices: number;
    stagingEdges: number;
    nodesCreated: number;
    nodesUpdated: number;
    nodesTouched: number;
    edgesUpserted: number;
    contextsUpserted: number;
    conflictsCount: number;
  };
}

export interface ImportResultSummary {
  applied: boolean;
  autoApproved: boolean;
  appliedAt?: string;
  stats: GraphDiffPatch['stats'];
}

export interface SerializedStagingGraph {
  vertices: Array<[string, StagingVertex]>;
  edges: Array<[string, StagingEdge]>;
  contexts: Array<[string, StagingContext]>;
  aliasIndex: Array<[string, string]>;
}

export interface ImportCheckpoint {
  stage: 'extracting' | 'summarizing' | 'resolving' | 'applying';
  autoApprove: boolean;
  chunks: DocumentChunk[];
  completedChunkIndices: number[];
  stagingGraph: SerializedStagingGraph;
  summarizedVertexKeys: string[];
  resolutions: Array<[string, VertexResolutionResult]>;
  candidateLookup: Array<[string, IndexedKnowledgeNode]>;
  updatedAt: string;
}
