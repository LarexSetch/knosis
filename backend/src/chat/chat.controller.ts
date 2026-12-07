import {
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
import { Repository } from 'typeorm';
import { ChatEntity } from './chat.entity';
import { toChatItem } from './chat.mapper';
import type { CreateChatRequest } from './dto/requests.dto';
import type { ConceptGraphResponse, CreateChatResponse, ListChatsResponse } from './dto/responses.dto';
import { THREAD_SERVICE, type ThreadService } from './thread/thread.service';

@Controller('chat')
export class ChatController {
  private readonly logger = new Logger(ChatController.name);

  constructor(
    @InjectRepository(ChatEntity)
    private readonly chatRepository: Repository<ChatEntity>,
    @Inject(THREAD_SERVICE)
    private readonly threadService: ThreadService,
  ) {}

  @Post()
  async create(@Body() request: CreateChatRequest): Promise<CreateChatResponse> {
    const name = typeof request?.name === 'string' ? request.name.trim() : '';
    if (!name) {
      throw new BadRequestException('Field "name" must be a non-empty string');
    }
    if (name.length > 255) {
      throw new BadRequestException('Field "name" must be at most 255 characters');
    }

    const saved = await this.chatRepository.save(this.chatRepository.create({ name }));

    // Hook: create the chat's concept graph. Not fatal: conceptualize creates it on demand.
    try {
      await this.threadService.init(saved);
    } catch (error) {
      this.logger.warn(`Concept graph for chat ${saved.id} was not created: ${String(error)}`);
    }

    return toChatItem(saved);
  }

  @Get()
  async findAll(): Promise<ListChatsResponse> {
    const entities = await this.chatRepository.find({ order: { updated_at: 'DESC' } });
    const items = entities.map(toChatItem);
    return { items, total: items.length };
  }

  @Get(':id/graph')
  async graph(@Param('id', ParseUUIDPipe) id: string): Promise<ConceptGraphResponse> {
    const chat = await this.chatRepository.findOne({ where: { id } });
    if (!chat) {
      throw new NotFoundException(`Chat "${id}" was not found`);
    }
    return this.threadService.graph(chat);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const chat = await this.chatRepository.findOne({ where: { id } });
    if (!chat) {
      throw new NotFoundException(`Chat "${id}" was not found`);
    }

    // Hook: drop the chat's concept graph, then the chat (messages go with it by cascade).
    await this.threadService.destruct(chat);
    await this.chatRepository.delete(id);
  }
}
