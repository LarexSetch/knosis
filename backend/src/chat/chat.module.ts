import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChatController } from './chat.controller';
import { ChatEntity } from './chat.entity';
import { MessageController } from './message.controller';
import { MessageEntity } from './message.entity';

@Module({
  imports: [TypeOrmModule.forFeature([ChatEntity, MessageEntity])],
  controllers: [ChatController, MessageController],
  exports: [TypeOrmModule],
})
export class ChatModule {}
