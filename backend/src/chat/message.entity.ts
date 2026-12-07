import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  JoinColumn,
  ManyToOne,
} from 'typeorm';
import { ChatEntity } from './chat.entity';

/** Who wrote a message: the user, or the assistant replying via the thread service. */
export type MessageRole = 'user' | 'assistant';

/**
 * TypeORM entity representing a row in the `message` table.
 */
@Entity({ name: 'message', schema: 'public' })
@Index('idx_message_chat_id_created_at', ['chat_id', 'created_at'])
export class MessageEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  chat_id!: string;

  @ManyToOne(() => ChatEntity, (chat) => chat.messages, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chat_id' })
  chat?: ChatEntity;

  @Column({ type: 'text', default: '' })
  body!: string;

  @Column({ type: 'varchar', length: 20, default: 'user' })
  role!: MessageRole;

  @CreateDateColumn({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  created_at!: Date;

  @UpdateDateColumn({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  updated_at!: Date;
}
