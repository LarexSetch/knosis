import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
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
import { THREAD_SERVICE, type ThreadService } from './thread/thread.service';

@Controller('chat/:chatId/message')
export class MessageController {
  private readonly logger = new Logger(MessageController.name);

  constructor(
    @InjectRepository(ChatEntity)
    private readonly chatRepository: Repository<ChatEntity>,
    @InjectRepository(MessageEntity)
    private readonly messageRepository: Repository<MessageEntity>,
    private readonly dataSource: DataSource,
    @Inject(THREAD_SERVICE)
    private readonly threadService: ThreadService,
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

      const message = await manager.save(manager.create(MessageEntity, { chat_id: chatId, role: 'user', body }));
      // Bump the chat so the chat list stays ordered by latest activity.
      await manager.update(ChatEntity, chatId, { updated_at: new Date() });
      return message;
    });

    // Hook: run the dialogue workflow on the message and get the assistant's reply (waits for the LLM).
    try {
      const reply = await this.threadService.respond(saved);
      return { message: toMessageItem(saved), reply };
    } catch (error) {
      this.logger.error(`Responding to message ${saved.id} failed: ${String(error)}`);
      // The user message stays saved; the client reloads the messages to show it.
      throw new BadGatewayException(`Message ${saved.id} was saved, but no reply could be generated`);
    }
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

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @Param('chatId', ParseUUIDPipe) chatId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    const message = await this.findMessage(chatId, id);

    // Hook: remove the graph elements this message created, then the message.
    await this.threadService.forget(message);
    await this.messageRepository.delete(message.id);
  }

  private async findMessage(chatId: string, id: string): Promise<MessageEntity> {
    const message = await this.messageRepository.findOne({ where: { id, chat_id: chatId } });
    if (!message) {
      throw new NotFoundException(`Message "${id}" of chat "${chatId}" was not found`);
    }
    return message;
  }
}
