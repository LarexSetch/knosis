import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OntologyEntity } from '../ontology/ontology.entity';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeEntity } from './knowledge.entity';
import { KnowledgeService } from './knowlage.service';
import { ImportController } from './import/import.controller';
import { KnowledgeImportEntity } from './import/import.entity';
import { CandidateSearchService } from './import/pipeline/candidate-search.service';
import { ChunkExtractionService } from './import/pipeline/chunk-extraction.service';
import { DiffPatchApplierService } from './import/pipeline/diff-patch-applier.service';
import { DiffPatchBuilder } from './import/pipeline/diff-patch.builder';
import { DocumentChunkerService } from './import/pipeline/document-chunker.service';
import { EntityResolverService } from './import/pipeline/entity-resolver.service';
import { ImportPipelineService } from './import/pipeline/import-pipeline.service';
import { LlmClientService } from './import/pipeline/llm-client.service';
import { StagingGraphBuilder } from './import/pipeline/staging-graph.builder';
import { StagingSummarizerService } from './import/pipeline/staging-summarizer.service';

@Module({
  imports: [TypeOrmModule.forFeature([KnowledgeEntity, OntologyEntity, KnowledgeImportEntity])],
  controllers: [KnowledgeController, ImportController],
  providers: [
    KnowledgeService,
    DocumentChunkerService,
    StagingGraphBuilder,
    LlmClientService,
    ChunkExtractionService,
    StagingSummarizerService,
    CandidateSearchService,
    EntityResolverService,
    DiffPatchBuilder,
    DiffPatchApplierService,
    ImportPipelineService,
  ],
  exports: [TypeOrmModule, KnowledgeService, ImportPipelineService],
})
export class KnowledgeModule {}
