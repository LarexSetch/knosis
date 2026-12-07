import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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
import type { CreateChatResponse, ListChatsResponse } from './dto/responses.dto';

@Controller('chat')
export class ChatController {
  constructor(
    @InjectRepository(ChatEntity)
    private readonly chatRepository: Repository<ChatEntity>,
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
    return toChatItem(saved);
  }

  @Get()
  async findAll(): Promise<ListChatsResponse> {
    const entities = await this.chatRepository.find({ order: { updated_at: 'DESC' } });
    const items = entities.map(toChatItem);
    return { items, total: items.length };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const result = await this.chatRepository.delete(id);
    if (!result.affected) {
      throw new NotFoundException(`Chat "${id}" was not found`);
    }
  }
}
