import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChatController } from './chat.controller';
import { ChatEntity } from './chat.entity';
import { MessageController } from './message.controller';
import { MessageEntity } from './message.entity';
import { ThreadModule } from './thread/thread.module';

@Module({
  imports: [TypeOrmModule.forFeature([ChatEntity, MessageEntity]), ThreadModule],
  controllers: [ChatController, MessageController],
  exports: [TypeOrmModule],
})
export class ChatModule {}
