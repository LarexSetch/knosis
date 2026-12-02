import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { Repository } from 'typeorm';
import { KnowledgeEntity } from '../knowledge.entity';
import { OntologyEntity } from '../../ontology/ontology.entity';
import type {
  CreateKnowledgeImportRequest,
  DeleteKnowledgeImportRequest,
  GetKnowledgeImportRequest,
  ListKnowledgeImportsRequest,
  StartKnowledgeImportRequest,
} from './dto/request.dto';
import type {
  CreateKnowledgeImportResponse,
  GetKnowledgeImportResponse,
  KnowledgeImportRelation,
  KnowledgeImportSummaryItem,
  ListKnowledgeImportsResponse,
} from './dto/response.dto';
import { ImportStatus, KnowledgeImportEntity } from './import.entity';
import { ImportPipelineService } from './pipeline/import-pipeline.service';

@Controller(['knowledge/:knowledgeId/import', 'knowlage/:knowledgeId/import'])
export class ImportController {
  constructor(
    @InjectRepository(KnowledgeImportEntity)
    private readonly importRepository: Repository<KnowledgeImportEntity>,
    @InjectRepository(OntologyEntity)
    private readonly ontologyRepository: Repository<OntologyEntity>,
    @InjectRepository(KnowledgeEntity)
    private readonly knowledgeRepository: Repository<KnowledgeEntity>,
    private readonly importPipeline: ImportPipelineService,
  ) {}

  @Post()
  async create(
    @Param() params: ListKnowledgeImportsRequest,
    @Body() request: CreateKnowledgeImportRequest,
  ): Promise<CreateKnowledgeImportResponse> {
    const ontology = await this.ontologyRepository.findOne({
      where: { id: request.ontologyId },
    });
    if (!ontology) {
      throw new NotFoundException(`Ontology "${request.ontologyId}" was not found`);
    }

    const knowledge = await this.knowledgeRepository.findOne({
      where: { id: params.knowledgeId },
    });
    if (!knowledge) {
      throw new NotFoundException(`Knowledge "${params.knowledgeId}" was not found`);
    }

    const entity = this.importRepository.create({
      id: randomUUID(),
      name: request.name,
      document: request.document,
      status: ImportStatus.PENDING,
      progress: null,
      diff_patch: null,
      result_summary: null,
      error_message: null,
      started_at: null,
      finished_at: null,
      ontology,
      knowledge,
    });
    const saved = await this.importRepository.save(entity);

    return this.toDetailResponse(saved, ontology, knowledge);
  }

  @Get()
  async findAll(
    @Param() params: ListKnowledgeImportsRequest,
  ): Promise<ListKnowledgeImportsResponse> {
    const entities = await this.importRepository.find({
      where: { knowledge: { id: params.knowledgeId } },
      relations: { ontology: true, knowledge: true },
      order: { updated_at: 'DESC' },
    });
    const items: KnowledgeImportSummaryItem[] = entities.map((entity) => ({
      id: entity.id,
      name: entity.name,
      status: entity.status,
      progress: entity.progress ?? null,
      resultSummary: entity.result_summary ?? null,
      errorMessage: entity.error_message ?? null,
      ontology: this.toRelation(entity.ontology),
      knowledge: this.toRelation(entity.knowledge),
      createdAt: this.toIsoString(entity.created_at),
      updatedAt: this.toIsoString(entity.updated_at),
    }));

    return { items, total: items.length };
  }

  @Get(':id')
  async findById(
    @Param() params: GetKnowledgeImportRequest,
  ): Promise<GetKnowledgeImportResponse> {
    const entity = await this.importRepository.findOne({
      where: { id: params.id, knowledge: { id: params.knowledgeId } },
      relations: { ontology: true, knowledge: true },
    });
    if (!entity) {
      throw new NotFoundException(
        `Import "${params.id}" for knowledge "${params.knowledgeId}" was not found`,
      );
    }

    return this.toDetailResponse(entity, entity.ontology, entity.knowledge);
  }

  @Post(':id/start')
  @HttpCode(HttpStatus.ACCEPTED)
  async start(
    @Param() params: GetKnowledgeImportRequest,
    @Body() request?: StartKnowledgeImportRequest,
  ): Promise<GetKnowledgeImportResponse> {
    const entity = await this.importPipeline.startImport(
      params.knowledgeId,
      params.id,
      { autoApprove: request?.autoApprove },
    );

    return this.toDetailResponse(entity, entity.ontology, entity.knowledge);
  }

  @Post(':id/resume')
  @HttpCode(HttpStatus.ACCEPTED)
  async resume(
    @Param() params: GetKnowledgeImportRequest,
    @Body() request?: StartKnowledgeImportRequest,
  ): Promise<GetKnowledgeImportResponse> {
    const entity = await this.importPipeline.resumeImport(
      params.knowledgeId,
      params.id,
      { autoApprove: request?.autoApprove },
    );

    return this.toDetailResponse(entity, entity.ontology, entity.knowledge);
  }

  @Post(':id/approve')
  async approve(
    @Param() params: GetKnowledgeImportRequest,
  ): Promise<GetKnowledgeImportResponse> {
    const entity = await this.importPipeline.approveImport(
      params.knowledgeId,
      params.id,
    );

    return this.toDetailResponse(entity, entity.ontology, entity.knowledge);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@Param() params: DeleteKnowledgeImportRequest): Promise<void> {
    const entity = await this.importRepository.findOne({
      where: { id: params.id, knowledge: { id: params.knowledgeId } },
    });
    if (!entity) {
      throw new NotFoundException(
        `Import "${params.id}" for knowledge "${params.knowledgeId}" was not found`,
      );
    }

    await this.importRepository.delete(entity.id);
  }

  private toDetailResponse(
    entity: KnowledgeImportEntity,
    ontology: OntologyEntity,
    knowledge: KnowledgeEntity,
  ): CreateKnowledgeImportResponse {
    return {
      id: entity.id,
      name: entity.name,
      document: entity.document,
      status: entity.status,
      progress: entity.progress ?? null,
      diffPatch: entity.diff_patch ?? null,
      resultSummary: entity.result_summary ?? null,
      errorMessage: entity.error_message ?? null,
      startedAt: entity.started_at ? this.toIsoString(entity.started_at) : null,
      finishedAt: entity.finished_at ? this.toIsoString(entity.finished_at) : null,
      ontology: this.toRelation(ontology),
      knowledge: this.toRelation(knowledge),
      createdAt: this.toIsoString(entity.created_at),
      updatedAt: this.toIsoString(entity.updated_at),
    };
  }

  private toRelation(entity: { id: string; name: string }): KnowledgeImportRelation {
    return { id: entity.id, name: entity.name };
  }

  private toIsoString(value: Date | string): string {
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  }
}
