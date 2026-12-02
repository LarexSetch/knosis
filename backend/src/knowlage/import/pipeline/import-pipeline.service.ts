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
import type {
  ImportProgress,
  IndexedKnowledgeNode,
  VertexResolutionResult,
} from './pipeline.types';
import { StagingGraphBuilder } from './staging-graph.builder';
import { StagingSummarizerService } from './staging-summarizer.service';

export interface StartImportOptions {
  autoApprove?: boolean;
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

  private async executePipeline(
    entity: KnowledgeImportEntity,
    options: StartImportOptions,
  ): Promise<void> {
    const autoApprove = options.autoApprove ?? true;

    try {
      // Stage 1: Semantic chunking
      await this.updateProgress(entity.id, {
        stage: 'chunking',
        totalChunks: 0,
        processedChunks: 0,
        totalVertices: 0,
        summarizedVertices: 0,
        resolvedVertices: 0,
        message: 'Нарезка документа на смысловые чанки',
      });

      const chunks = this.chunker.chunk(entity.document);
      const ontology = entity.ontology.data;
      const stagingGraph = this.stagingBuilder.createGraph();

      // Stage 2: LLM Extraction + APPEND into Staging Graph
      await this.updateProgress(entity.id, {
        stage: 'extracting',
        totalChunks: chunks.length,
        processedChunks: 0,
        totalVertices: 0,
        summarizedVertices: 0,
        resolvedVertices: 0,
        message: `Извлечение графа из чанков (0/${chunks.length})`,
      });

      for (const chunk of chunks) {
        const extracted = await this.chunkExtractor.extractFromChunk(chunk, ontology);
        this.stagingBuilder.appendChunkData(
          stagingGraph,
          ontology,
          chunk.index,
          chunk.headingPath,
          extracted,
        );

        await this.updateProgress(entity.id, {
          stage: 'extracting',
          totalChunks: chunks.length,
          processedChunks: chunk.index + 1,
          totalVertices: stagingGraph.vertices.size,
          summarizedVertices: 0,
          resolvedVertices: 0,
          message: `Извлечение графа из чанков (${chunk.index + 1}/${chunks.length})`,
        });
      }

      // Stage 3: Finalize Staging Graph (SUMMARIZE 1 pass over vertices)
      const totalVertices = stagingGraph.vertices.size;
      await this.updateProgress(entity.id, {
        stage: 'summarizing',
        totalChunks: chunks.length,
        processedChunks: chunks.length,
        totalVertices,
        summarizedVertices: 0,
        resolvedVertices: 0,
        message: `Суммаризация вершин Staging Graph (0/${totalVertices})`,
      });

      await this.summarizer.summarizeGraph(stagingGraph, async (done, total) => {
        if (done === total || done % 5 === 0) {
          await this.updateProgress(entity.id, {
            stage: 'summarizing',
            totalChunks: chunks.length,
            processedChunks: chunks.length,
            totalVertices: total,
            summarizedVertices: done,
            resolvedVertices: 0,
            message: `Суммаризация вершин Staging Graph (${done}/${total})`,
          });
        }
      });

      // Stage 4: Hybrid candidate search + LLM resolution + DiffPatch build
      await this.updateProgress(entity.id, {
        stage: 'resolving',
        totalChunks: chunks.length,
        processedChunks: chunks.length,
        totalVertices,
        summarizedVertices: totalVertices,
        resolvedVertices: 0,
        message: `Поиск кандидатов и резолвинг (0/${totalVertices})`,
      });

      const resolutions = new Map<string, VertexResolutionResult>();
      const candidateLookup = new Map<string, IndexedKnowledgeNode>();
      let resolvedCount = 0;

      for (const vertex of stagingGraph.vertices.values()) {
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
          await this.updateProgress(entity.id, {
            stage: 'resolving',
            totalChunks: chunks.length,
            processedChunks: chunks.length,
            totalVertices,
            summarizedVertices: totalVertices,
            resolvedVertices: resolvedCount,
            message: `Поиск кандидатов и резолвинг (${resolvedCount}/${totalVertices})`,
          });
        }
      }

      const diffPatch = this.diffBuilder.build(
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

      // Stage 5: Commit to Apache AGE (auto-approve if clean, otherwise REVIEW)
      const shouldAutoApply = autoApprove && diffPatch.conflicts.length === 0;
      if (shouldAutoApply) {
        await this.updateProgress(entity.id, {
          stage: 'applying',
          totalChunks: chunks.length,
          processedChunks: chunks.length,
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
          result_summary: {
            applied: true,
            autoApproved: true,
            appliedAt,
            stats: diffPatch.stats,
          },
          progress: {
            stage: 'done',
            totalChunks: chunks.length,
            processedChunks: chunks.length,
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
          result_summary: {
            applied: false,
            autoApproved: false,
            stats: diffPatch.stats,
          },
          progress: {
            stage: 'review',
            totalChunks: chunks.length,
            processedChunks: chunks.length,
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
        progress: {
          stage: 'failed',
          totalChunks: 0,
          processedChunks: 0,
          totalVertices: 0,
          summarizedVertices: 0,
          resolvedVertices: 0,
          message,
        },
        finished_at: new Date(),
      });
    }
  }

  private async updateProgress(importId: string, progress: ImportProgress): Promise<void> {
    await this.importRepository.update(importId, { progress });
  }
}
