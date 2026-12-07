import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OntologyEntity } from '../ontology/ontology.entity';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeEntity } from './knowledge.entity';
import { KnowledgeService } from './knowledge.service';

@Module({
  imports: [TypeOrmModule.forFeature([KnowledgeEntity, OntologyEntity])],
  controllers: [KnowledgeController],
  providers: [KnowledgeService],
  exports: [TypeOrmModule, KnowledgeService],
})
export class KnowledgeModule {}
