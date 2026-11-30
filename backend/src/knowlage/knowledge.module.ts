import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DatabaseService } from '../database/database.service';
import { OntologyEntity } from '../ontology/ontology.entity';
import { ONTOLOGY_GRAPH_SERVICE_TOKEN } from '../ontology/ontology.service';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeEntity } from './knowledge.entity';
import { KnowledgeService } from './knowlage.service';
import { ImportController } from './import/import.controller';
import { KnowledgeImportEntity } from './import/import.entity';

@Module({
  imports: [TypeOrmModule.forFeature([KnowledgeEntity, OntologyEntity, KnowledgeImportEntity])],
  controllers: [KnowledgeController, ImportController],
  providers: [
    DatabaseService,
    KnowledgeService,
    {
      provide: ONTOLOGY_GRAPH_SERVICE_TOKEN,
      useExisting: KnowledgeService,
    },
  ],
  exports: [TypeOrmModule, ONTOLOGY_GRAPH_SERVICE_TOKEN],
})
export class KnowledgeModule {}
