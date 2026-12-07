import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';
import { OntologyModule } from './ontology/ontology.module';
import { KnowledgeModule } from './knowledge/knowledge.module';
import { ChatModule } from './chat/chat.module';

@Module({
  imports: [DatabaseModule, OntologyModule, KnowledgeModule, ChatModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
