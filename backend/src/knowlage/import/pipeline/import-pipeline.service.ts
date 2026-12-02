import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ImportStatus, KnowledgeImportEntity } from '../import.entity';
import { CandidateSearchService } from './candidate-search.service';
import { ChunkExtractionService } from './chunk-extraction.service';
import { DiffPatchApplierService } from './diff-patch-applier.service';
import { DiffPatchBuilder } from './diff-patch.builder';
import { DocumentChunkerService } from './document-chunker.service';
import { EntityResolverService } from './entity-resolver.service';
import type { Document as OntologyDocument } from '../../../ontology/dto/ontology.dto';
import type {
  DocumentChunk,
  GraphDiffPatch,
  ImportCheckpoint,
  ImportProgress,
  IndexedKnowledgeNode,
  SerializedStagingGraph,
  StagingGraph,
  VertexResolutionResult,
} from './pipeline.types';
import { StagingGraphBuilder } from './staging-graph.builder';
import { StagingSummarizerService } from './staging-summarizer.service';

export interface StartImportOptions {
  autoApprove?: boolean;
}

function serializeStagingGraph(graph: StagingGraph): SerializedStagingGraph {
  return {
    vertices: Array.from(graph.vertices.entries()),
    edges: Array.from(graph.edges.entries()),
    contexts: Array.from(graph.contexts.entries()),
    aliasIndex: Array.from(graph.aliasIndex.entries()),
  };
}

function deserializeStagingGraph(serialized?: SerializedStagingGraph | null): StagingGraph {
  if (!serialized) {
    return {
      vertices: new Map(),
      edges: new Map(),
      contexts: new Map(),
      aliasIndex: new Map(),
    };
  }
  return {
    vertices: new Map(serialized.vertices ?? []),
    edges: new Map(serialized.edges ?? []),
    contexts: new Map(serialized.contexts ?? []),
    aliasIndex: new Map(serialized.aliasIndex ?? []),
  };
}

/**
 * Orchestrates the 5-stage document import pipeline:
 * 1) Semantic chunking (~1300 tokens, overlap ~250)
 * 2) Per-chunk LLM extraction -> in-memory Staging Graph (APPEND)
 * 3) Staging Graph finalization (1-pass SUMMARIZE)
 * 4) Hybrid candidate search + LLM pairwise resolution -> GraphDiffPatch
 * 5) Idempotent Apache AGE Cypher MERGE commit (auto-approve or review)
 */
@Injectable()
export class ImportPipelineService {
  private readonly logger = new Logger(ImportPipelineService.name);
  private readonly activeJobs = new Set<string>();

  constructor(
    @InjectRepository(KnowledgeImportEntity)
    private readonly importRepository: Repository<KnowledgeImportEntity>,
    private readonly chunker: DocumentChunkerService,
    private readonly stagingBuilder: StagingGraphBuilder,
    private readonly chunkExtractor: ChunkExtractionService,
    private readonly summarizer: StagingSummarizerService,
    private readonly candidateSearch: CandidateSearchService,
    private readonly entityResolver: EntityResolverService,
    private readonly diffBuilder: DiffPatchBuilder,
    private readonly diffApplier: DiffPatchApplierService,
  ) {}

  async startImport(
    knowledgeId: string,
    importId: string,
    options: StartImportOptions = {},
  ): Promise<KnowledgeImportEntity> {
    const entity = await this.importRepository.findOne({
      where: { id: importId, knowledge: { id: knowledgeId } },
      relations: { ontology: true, knowledge: true },
    });
    if (!entity) {
      throw new NotFoundException(
        `Import "${importId}" for knowledge "${knowledgeId}" was not found`,
      );
    }

    if (this.activeJobs.has(importId) || entity.status === ImportStatus.PROCESSING) {
      throw new ConflictException(`Import "${importId}" is already processing`);
    }

    if (!entity.document.trim()) {
      throw new BadRequestException('Import document must not be empty');
    }

    const initialProgress: ImportProgress = {
      stage: 'queued',
      totalChunks: 0,
      processedChunks: 0,
      totalVertices: 0,
      summarizedVertices: 0,
      resolvedVertices: 0,
      message: 'Импорт поставлен в очередь',
    };

    entity.status = ImportStatus.PROCESSING;
    entity.progress = initialProgress;
    entity.diff_patch = null;
    entity.result_summary = null;
    entity.checkpoint = null;
    entity.error_message = null;
    entity.started_at = new Date();
    entity.finished_at = null;
    const saved = await this.importRepository.save(entity);

    this.activeJobs.add(importId);
    void this.executePipeline(saved, options).finally(() => {
      this.activeJobs.delete(importId);
    });

    return saved;
  }

  async resumeImport(
    knowledgeId: string,
    importId: string,
    options: StartImportOptions = {},
  ): Promise<KnowledgeImportEntity> {
    const entity = await this.importRepository.findOne({
      where: { id: importId, knowledge: { id: knowledgeId } },
      relations: { ontology: true, knowledge: true },
    });
    if (!entity) {
      throw new NotFoundException(
        `Import "${importId}" for knowledge "${knowledgeId}" was not found`,
      );
    }

    if (this.activeJobs.has(importId) || entity.status === ImportStatus.PROCESSING) {
      throw new ConflictException(`Import "${importId}" is already processing`);
    }

    if (entity.status !== ImportStatus.FAILED) {
      throw new BadRequestException(
        `Only failed imports can be resumed (current status: "${entity.status}")`,
      );
    }

    if (!entity.document.trim() && !entity.diff_patch) {
      throw new BadRequestException('Import document must not be empty');
    }

    const resumeProgress: ImportProgress = {
      ...(entity.progress ?? {
        stage: 'queued',
        totalChunks: 0,
        processedChunks: 0,
        totalVertices: 0,
        summarizedVertices: 0,
        resolvedVertices: 0,
      }),
      stage: entity.checkpoint?.stage ?? (entity.diff_patch ? 'applying' : 'queued'),
      message: 'Возобновление импорта с места остановки',
    };

    entity.status = ImportStatus.PROCESSING;
    entity.progress = resumeProgress;
    entity.error_message = null;
    entity.started_at = entity.started_at ?? new Date();
    entity.finished_at = null;
    const saved = await this.importRepository.save(entity);

    this.activeJobs.add(importId);
    void this.executePipeline(
      saved,
      options,
      saved.checkpoint,
      saved.diff_patch,
    ).finally(() => {
      this.activeJobs.delete(importId);
    });

    return saved;
  }

  async approveImport(
    knowledgeId: string,
    importId: string,
  ): Promise<KnowledgeImportEntity> {
    const entity = await this.importRepository.findOne({
      where: { id: importId, knowledge: { id: knowledgeId } },
      relations: { ontology: true, knowledge: true },
    });
    if (!entity) {
      throw new NotFoundException(
        `Import "${importId}" for knowledge "${knowledgeId}" was not found`,
      );
    }

    if (!entity.diff_patch) {
      throw new BadRequestException(`Import "${importId}" does not have a diff patch to apply`);
    }

    if (entity.status === ImportStatus.PROCESSING) {
      throw new ConflictException(`Import "${importId}" is currently processing`);
    }

    entity.status = ImportStatus.PROCESSING;
    entity.progress = {
      ...(entity.progress ?? {
        stage: 'applying',
        totalChunks: entity.diff_patch.stats.chunksProcessed,
        processedChunks: entity.diff_patch.stats.chunksProcessed,
        totalVertices: entity.diff_patch.stats.stagingVertices,
        summarizedVertices: entity.diff_patch.stats.stagingVertices,
        resolvedVertices: entity.diff_patch.stats.stagingVertices,
      }),
      stage: 'applying',
      message: 'Применение подтвержденного Diff-патча в Apache AGE',
    };
    await this.importRepository.save(entity);

    try {
      await this.diffApplier.applyPatch(entity.diff_patch);

      const appliedAt = new Date().toISOString();
      entity.status = ImportStatus.DONE;
      entity.checkpoint = null;
      entity.finished_at = new Date();
      entity.progress = {
        ...entity.progress,
        stage: 'done',
        message: 'Патч успешно применен в граф знаний',
      };
      entity.result_summary = {
        applied: true,
        autoApproved: false,
        appliedAt,
        stats: entity.diff_patch.stats,
      };
      return await this.importRepository.save(entity);
    } catch (error) {
      entity.status = ImportStatus.FAILED;
      entity.error_message = (error as Error).message;
      entity.finished_at = new Date();
      entity.progress = {
        ...entity.progress,
        stage: 'failed',
        message: `Ошибка применения патча: ${(error as Error).message}`,
      };
      await this.importRepository.save(entity);
      throw error;
    }
  }

  async executePipeline(
    entity: KnowledgeImportEntity,
    options: StartImportOptions,
    resumeCheckpoint?: ImportCheckpoint | null,
    existingDiffPatch?: GraphDiffPatch | null,
  ): Promise<void> {
    const autoApprove = resumeCheckpoint?.autoApprove ?? options.autoApprove ?? true;

    let chunks: DocumentChunk[] = resumeCheckpoint?.chunks?.length
      ? [...resumeCheckpoint.chunks]
      : [];
    const ontology = entity.ontology.data;
    const stagingGraph = resumeCheckpoint?.stagingGraph
      ? deserializeStagingGraph(resumeCheckpoint.stagingGraph)
      : this.stagingBuilder.createGraph();
    const completedChunkIndices = new Set<number>(
      resumeCheckpoint?.completedChunkIndices ?? [],
    );
    const summarizedVertexKeys = new Set<string>(
      resumeCheckpoint?.summarizedVertexKeys ?? [],
    );
    const resolutions = new Map<string, VertexResolutionResult>(
      resumeCheckpoint?.resolutions ?? [],
    );
    const candidateLookup = new Map<string, IndexedKnowledgeNode>(
      resumeCheckpoint?.candidateLookup ?? [],
    );
    let currentStage: ImportCheckpoint['stage'] = resumeCheckpoint?.stage ?? 'extracting';
    let diffPatch: GraphDiffPatch | null = existingDiffPatch ?? null;

    let lastProgress: ImportProgress = entity.progress ?? {
      stage: 'chunking',
      totalChunks: chunks.length,
      processedChunks: completedChunkIndices.size,
      totalVertices: stagingGraph.vertices.size,
      summarizedVertices: summarizedVertexKeys.size,
      resolvedVertices: resolutions.size,
    };

    const trackProgress = async (progress: ImportProgress): Promise<void> => {
      lastProgress = progress;
      await this.updateProgress(entity.id, progress);
    };

    const buildCheckpoint = (): ImportCheckpoint => ({
      stage: currentStage,
      autoApprove,
      chunks,
      completedChunkIndices: Array.from(completedChunkIndices),
      stagingGraph: serializeStagingGraph(stagingGraph),
      summarizedVertexKeys: Array.from(summarizedVertexKeys),
      resolutions: Array.from(resolutions.entries()),
      candidateLookup: Array.from(candidateLookup.entries()),
      updatedAt: new Date().toISOString(),
    });

    try {
      if (!diffPatch) {
        // Stage 1: Semantic chunking
        if (chunks.length === 0) {
          await trackProgress({
            stage: 'chunking',
            totalChunks: 0,
            processedChunks: 0,
            totalVertices: 0,
            summarizedVertices: 0,
            resolvedVertices: 0,
            message: 'Нарезка документа на смысловые чанки',
          });

          chunks = this.chunker.chunk(entity.document);
          currentStage = 'extracting';
          await this.saveCheckpoint(entity.id, buildCheckpoint());
        }

        // Stage 2: LLM Extraction + APPEND into Staging Graph (with retry cycle for errored chunks)
        if (currentStage === 'extracting') {
          const remainingChunks = chunks.filter((c) => !completedChunkIndices.has(c.index));

          await trackProgress({
            stage: 'extracting',
            totalChunks: chunks.length,
            processedChunks: completedChunkIndices.size,
            totalVertices: stagingGraph.vertices.size,
            summarizedVertices: 0,
            resolvedVertices: 0,
            message: `Извлечение графа из чанков (${completedChunkIndices.size}/${chunks.length})`,
          });

          if (remainingChunks.length > 0) {
            await this.extractChunksWithRetry(
              entity.id,
              remainingChunks,
              ontology,
              stagingGraph,
              2,
              {
                totalChunks: chunks.length,
                completedOriginalIndices: completedChunkIndices,
                onProgress: trackProgress,
                onChunkCompleted: async () => {
                  if (
                    completedChunkIndices.size % 3 === 0
                    || completedChunkIndices.size === chunks.length
                  ) {
                    await this.saveCheckpoint(entity.id, buildCheckpoint());
                  }
                },
              },
            );
          }

          currentStage = 'summarizing';
          await this.saveCheckpoint(entity.id, buildCheckpoint());
        }

        // Stage 3: Finalize Staging Graph (SUMMARIZE 1 pass over vertices)
        const totalVertices = stagingGraph.vertices.size;
        if (currentStage === 'summarizing') {
          await trackProgress({
            stage: 'summarizing',
            totalChunks: chunks.length,
            processedChunks: chunks.length,
            totalVertices,
            summarizedVertices: summarizedVertexKeys.size,
            resolvedVertices: 0,
            message: `Суммаризация вершин Staging Graph (${summarizedVertexKeys.size}/${totalVertices})`,
          });

          await this.summarizer.summarizeGraph(
            stagingGraph,
            async (done, total, vertexKey) => {
              summarizedVertexKeys.add(vertexKey);
              if (done === total || done % 5 === 0) {
                await trackProgress({
                  stage: 'summarizing',
                  totalChunks: chunks.length,
                  processedChunks: chunks.length,
                  totalVertices: total,
                  summarizedVertices: done,
                  resolvedVertices: 0,
                  message: `Суммаризация вершин Staging Graph (${done}/${total})`,
                });
                await this.saveCheckpoint(entity.id, buildCheckpoint());
              }
            },
            summarizedVertexKeys,
          );

          currentStage = 'resolving';
          await this.saveCheckpoint(entity.id, buildCheckpoint());
        }

        // Stage 4: Hybrid candidate search + LLM resolution + DiffPatch build
        if (currentStage === 'resolving') {
          await trackProgress({
            stage: 'resolving',
            totalChunks: chunks.length,
            processedChunks: chunks.length,
            totalVertices,
            summarizedVertices: totalVertices,
            resolvedVertices: resolutions.size,
            message: `Поиск кандидатов и резолвинг (${resolutions.size}/${totalVertices})`,
          });

          let resolvedCount = resolutions.size;
          for (const vertex of stagingGraph.vertices.values()) {
            if (resolutions.has(vertex.key)) {
              continue;
            }

            const candidates = await this.candidateSearch.findCandidates(
              entity.knowledge.id,
              vertex,
            );
            for (const c of candidates) {
              candidateLookup.set(c.nodeId, c);
            }

            const resolution = await this.entityResolver.resolveVertex(vertex, candidates);
            resolutions.set(vertex.key, resolution);
            resolvedCount += 1;

            if (resolvedCount === totalVertices || resolvedCount % 5 === 0) {
              await trackProgress({
                stage: 'resolving',
                totalChunks: chunks.length,
                processedChunks: chunks.length,
                totalVertices,
                summarizedVertices: totalVertices,
                resolvedVertices: resolvedCount,
                message: `Поиск кандидатов и резолвинг (${resolvedCount}/${totalVertices})`,
              });
              await this.saveCheckpoint(entity.id, buildCheckpoint());
            }
          }

          diffPatch = this.diffBuilder.build(
            {
              importId: entity.id,
              importName: entity.name,
              knowledgeId: entity.knowledge.id,
              ontologyId: entity.ontology.id,
              chunksProcessed: chunks.length,
            },
            stagingGraph,
            resolutions,
            candidateLookup,
          );

          currentStage = 'applying';
          await this.importRepository.update(entity.id, {
            diff_patch: diffPatch,
            checkpoint: buildCheckpoint(),
          });
        }
      }

      if (!diffPatch) {
        throw new Error('Failed to build DiffPatch for import');
      }

      const chunksCount = chunks.length || diffPatch.stats.chunksProcessed;
      const totalVertices = stagingGraph.vertices.size || diffPatch.stats.stagingVertices;

      // Stage 5: Commit to Apache AGE (auto-approve if clean, otherwise REVIEW)
      const shouldAutoApply = autoApprove && diffPatch.conflicts.length === 0;
      if (shouldAutoApply) {
        await trackProgress({
          stage: 'applying',
          totalChunks: chunksCount,
          processedChunks: chunksCount,
          totalVertices,
          summarizedVertices: totalVertices,
          resolvedVertices: totalVertices,
          message: 'Идемпотентный коммит Diff-патча в Apache AGE',
        });

        await this.diffApplier.applyPatch(diffPatch);

        const appliedAt = new Date().toISOString();
        await this.importRepository.update(entity.id, {
          status: ImportStatus.DONE,
          diff_patch: diffPatch,
          checkpoint: null,
          result_summary: {
            applied: true,
            autoApproved: true,
            appliedAt,
            stats: diffPatch.stats,
          },
          progress: {
            stage: 'done',
            totalChunks: chunksCount,
            processedChunks: chunksCount,
            totalVertices,
            summarizedVertices: totalVertices,
            resolvedVertices: totalVertices,
            message: 'Импорт завершен и применен в граф знаний',
          },
          finished_at: new Date(),
        });
      } else {
        await this.importRepository.update(entity.id, {
          status: ImportStatus.REVIEW,
          diff_patch: diffPatch,
          checkpoint: null,
          result_summary: {
            applied: false,
            autoApproved: false,
            stats: diffPatch.stats,
          },
          progress: {
            stage: 'review',
            totalChunks: chunksCount,
            processedChunks: chunksCount,
            totalVertices,
            summarizedVertices: totalVertices,
            resolvedVertices: totalVertices,
            message:
              diffPatch.conflicts.length > 0
                ? `Обнаружены противоречия (${diffPatch.conflicts.length}); требуется подтверждение патча`
                : 'Diff-патч готов к проверке и применению',
          },
          finished_at: new Date(),
        });
      }
    } catch (error) {
      const message = (error as Error).message || 'Неизвестная ошибка пайплайна импорта';
      this.logger.error(`Import pipeline failed for "${entity.id}": ${message}`, (error as Error).stack);
      await this.importRepository.update(entity.id, {
        status: ImportStatus.FAILED,
        error_message: message,
        diff_patch: diffPatch,
        checkpoint: buildCheckpoint(),
        progress: {
          ...lastProgress,
          stage: 'failed',
          message,
        },
        finished_at: new Date(),
      });
    }
  }

  async extractChunksWithRetry(
    importId: string,
    chunks: DocumentChunk[],
    ontology: OntologyDocument,
    stagingGraph: StagingGraph,
    maxRetryRounds = 2,
    options?: {
      totalChunks?: number;
      completedOriginalIndices?: Set<number>;
      onProgress?: (progress: ImportProgress) => Promise<void>;
      onChunkCompleted?: (chunkIndex: number) => Promise<void>;
    },
  ): Promise<void> {
    interface ErroredChunkTask {
      originalIndex: number;
      chunk: DocumentChunk;
      lastError: Error;
    }

    const totalChunks = options?.totalChunks ?? chunks.length;
    const completedOriginalIndices =
      options?.completedOriginalIndices ?? new Set<number>();
    const reportProgress =
      options?.onProgress ?? ((progress: ImportProgress) => this.updateProgress(importId, progress));
    let erroredTasks: ErroredChunkTask[] = [];

    for (const chunk of chunks) {
      try {
        const extracted = await this.chunkExtractor.extractFromChunk(chunk, ontology);
        this.stagingBuilder.appendChunkData(
          stagingGraph,
          ontology,
          chunk.index,
          chunk.headingPath,
          extracted,
        );
        completedOriginalIndices.add(chunk.index);
        if (options?.onChunkCompleted) {
          await options.onChunkCompleted(chunk.index);
        }
      } catch (error) {
        const err = error as Error;
        this.logger.warn(
          `Chunk ${chunk.index + 1}/${totalChunks} failed parsing (${err.message}); queued for retry cycle.`,
        );
        erroredTasks.push({
          originalIndex: chunk.index,
          chunk,
          lastError: err,
        });
      }

      await reportProgress({
        stage: 'extracting',
        totalChunks,
        processedChunks: completedOriginalIndices.size,
        totalVertices: stagingGraph.vertices.size,
        summarizedVertices: 0,
        resolvedVertices: 0,
        message:
          erroredTasks.length > 0
            ? `Извлечение графа из чанков (${completedOriginalIndices.size}/${totalChunks}, ошибок в очереди: ${erroredTasks.length})`
            : `Извлечение графа из чанков (${completedOriginalIndices.size}/${totalChunks})`,
      });
    }

    for (let round = 1; round <= maxRetryRounds && erroredTasks.length > 0; round += 1) {
      this.logger.warn(
        `Starting errored chunk retry cycle round ${round}/${maxRetryRounds} for ${erroredTasks.length} task(s).`,
      );

      await reportProgress({
        stage: 'extracting',
        totalChunks,
        processedChunks: completedOriginalIndices.size,
        totalVertices: stagingGraph.vertices.size,
        summarizedVertices: 0,
        resolvedVertices: 0,
        message: `Повторный парсинг чанков с ошибками (цикл ${round}/${maxRetryRounds}, осталось: ${erroredTasks.length})`,
      });

      const nextErrored: ErroredChunkTask[] = [];
      const pendingByOriginal = new Map<number, number>();

      const expandedTasks = erroredTasks.flatMap((task) => {
        const parts = round >= 2 ? this.splitChunkForRetry(task.chunk) : [task.chunk];
        pendingByOriginal.set(
          task.originalIndex,
          (pendingByOriginal.get(task.originalIndex) ?? 0) + parts.length,
        );
        return parts.map((part) => ({
          originalIndex: task.originalIndex,
          chunk: part,
          lastError: task.lastError,
        }));
      });

      for (const task of expandedTasks) {
        try {
          const extracted = await this.chunkExtractor.extractFromChunk(task.chunk, ontology, {
            temperature: 0,
          });
          this.stagingBuilder.appendChunkData(
            stagingGraph,
            ontology,
            task.originalIndex,
            task.chunk.headingPath,
            extracted,
          );
          const remaining = (pendingByOriginal.get(task.originalIndex) ?? 1) - 1;
          pendingByOriginal.set(task.originalIndex, remaining);
          if (remaining <= 0) {
            completedOriginalIndices.add(task.originalIndex);
            if (options?.onChunkCompleted) {
              await options.onChunkCompleted(task.originalIndex);
            }
          }
        } catch (error) {
          const err = error as Error;
          this.logger.warn(
            `Retry round ${round}/${maxRetryRounds} failed for chunk ${task.originalIndex + 1}: ${err.message}`,
          );
          nextErrored.push({
            originalIndex: task.originalIndex,
            chunk: task.chunk,
            lastError: err,
          });
        }

        await reportProgress({
          stage: 'extracting',
          totalChunks,
          processedChunks: completedOriginalIndices.size,
          totalVertices: stagingGraph.vertices.size,
          summarizedVertices: 0,
          resolvedVertices: 0,
          message: `Повторный парсинг чанков с ошибками (цикл ${round}/${maxRetryRounds}): ${completedOriginalIndices.size}/${totalChunks}`,
        });
      }

      erroredTasks = nextErrored;
    }

    if (erroredTasks.length > 0) {
      const failedIndices = Array.from(
        new Set(erroredTasks.map((t) => t.originalIndex + 1)),
      ).join(', ');
      const firstErr = erroredTasks[0].lastError;
      const error = new Error(
        `Failed to parse chunk(s) [${failedIndices}] after ${maxRetryRounds} retry cycles: ${firstErr.message}`,
      );
      error.stack = firstErr.stack;
      throw error;
    }
  }

  private splitChunkForRetry(chunk: DocumentChunk): DocumentChunk[] {
    const text = chunk.text.trim();
    if (text.length < 200) {
      return [chunk];
    }

    const mid = Math.floor(text.length / 2);
    const searchMin = Math.floor(text.length * 0.25);
    const searchMax = Math.floor(text.length * 0.75);

    let splitAt = -1;
    const doubleNewlineBefore = text.lastIndexOf('\n\n', mid);
    const doubleNewlineAfter = text.indexOf('\n\n', mid);
    if (doubleNewlineBefore >= searchMin && doubleNewlineBefore <= searchMax) {
      splitAt = doubleNewlineBefore;
    } else if (doubleNewlineAfter >= searchMin && doubleNewlineAfter <= searchMax) {
      splitAt = doubleNewlineAfter;
    }

    if (splitAt < 0) {
      const newlineBefore = text.lastIndexOf('\n', mid);
      const newlineAfter = text.indexOf('\n', mid);
      if (newlineBefore >= searchMin && newlineBefore <= searchMax) {
        splitAt = newlineBefore;
      } else if (newlineAfter >= searchMin && newlineAfter <= searchMax) {
        splitAt = newlineAfter;
      }
    }

    if (splitAt < 0) {
      const spaceBefore = text.lastIndexOf(' ', mid);
      if (spaceBefore >= searchMin && spaceBefore <= searchMax) {
        splitAt = spaceBefore;
      }
    }

    if (splitAt <= 0 || splitAt >= text.length - 1) {
      splitAt = mid;
    }

    const firstText = text.slice(0, splitAt).trim();
    const secondText = text.slice(splitAt).trim();
    if (!firstText || !secondText) {
      return [chunk];
    }

    return [
      {
        index: chunk.index,
        text: firstText,
        tokenCount: Math.max(1, Math.ceil(chunk.tokenCount * (firstText.length / text.length))),
        headingPath: chunk.headingPath,
        charStart: chunk.charStart,
        charEnd: chunk.charStart + firstText.length,
      },
      {
        index: chunk.index,
        text: secondText,
        tokenCount: Math.max(1, Math.ceil(chunk.tokenCount * (secondText.length / text.length))),
        headingPath: chunk.headingPath,
        charStart: chunk.charStart + splitAt,
        charEnd: chunk.charEnd,
      },
    ];
  }

  private async updateProgress(importId: string, progress: ImportProgress): Promise<void> {
    await this.importRepository.update(importId, { progress });
  }

  private async saveCheckpoint(
    importId: string,
    checkpoint: ImportCheckpoint,
  ): Promise<void> {
    await this.importRepository.update(importId, { checkpoint });
  }
}
