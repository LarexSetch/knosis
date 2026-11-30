import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KnowledgeModule } from '../knowlage/knowledge.module';
import { OntologyController } from './ontology.controller';
import { OntologyEntity } from './ontology.entity';
import { AgeOntologyService, ONTOLOGY_SERVICE_TOKEN } from './ontology.service';

@Module({
  imports: [TypeOrmModule.forFeature([OntologyEntity]), KnowledgeModule],
  controllers: [OntologyController],
  providers: [
    {
      provide: ONTOLOGY_SERVICE_TOKEN,
      useClass: AgeOntologyService,
    },
  ],
  exports: [ONTOLOGY_SERVICE_TOKEN],
})
export class OntologyModule {}
