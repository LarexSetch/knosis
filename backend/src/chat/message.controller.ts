import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ChatEntity } from './chat.entity';
import { toMessageItem } from './chat.mapper';
import type { CreateMessageRequest } from './dto/requests.dto';
import type { CreateMessageResponse, ListMessagesResponse } from './dto/responses.dto';
import { MessageEntity } from './message.entity';

@Controller('chat/:chatId/message')
export class MessageController {
  constructor(
    @InjectRepository(ChatEntity)
    private readonly chatRepository: Repository<ChatEntity>,
    @InjectRepository(MessageEntity)
    private readonly messageRepository: Repository<MessageEntity>,
    private readonly dataSource: DataSource,
  ) {}

  @Post()
  async create(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Body() request: CreateMessageRequest,
  ): Promise<CreateMessageResponse> {
    const body = typeof request?.body === 'string' ? request.body : '';
    if (!body.trim()) {
      throw new BadRequestException('Field "body" must be a non-empty string');
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const chat = await manager.findOne(ChatEntity, { where: { id: chatId } });
      if (!chat) {
        throw new NotFoundException(`Chat "${chatId}" was not found`);
      }

      const message = await manager.save(manager.create(MessageEntity, { chat_id: chatId, body }));
      // Bump the chat so the chat list stays ordered by latest activity.
      await manager.update(ChatEntity, chatId, { updated_at: new Date() });
      return message;
    });

    return toMessageItem(saved);
  }

  @Get()
  async findAll(@Param('chatId', ParseUUIDPipe) chatId: string): Promise<ListMessagesResponse> {
    const chatExists = await this.chatRepository.exists({ where: { id: chatId } });
    if (!chatExists) {
      throw new NotFoundException(`Chat "${chatId}" was not found`);
    }

    const entities = await this.messageRepository.find({
      where: { chat_id: chatId },
      order: { created_at: 'ASC' },
    });
    const items = entities.map(toMessageItem);
    return { items, total: items.length };
  }
}
