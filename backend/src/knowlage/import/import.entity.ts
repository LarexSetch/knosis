import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  JoinColumn,
  ManyToOne,
} from 'typeorm';
import { OntologyEntity } from '../../ontology/ontology.entity';
import { KnowledgeEntity } from '../knowledge.entity';
import { ImportStatus } from './pipeline/pipeline.types';
import type {
  GraphDiffPatch,
  ImportCheckpoint,
  ImportProgress,
  ImportResultSummary,
} from './pipeline/pipeline.types';

export { ImportStatus };

@Entity({ name: 'knowledge_import', schema: 'public' })
export class KnowledgeImportEntity {
  @PrimaryColumn({ type: 'varchar', length: 255 })
  id!: string;

  @Index('idx_knowledge_import_name')
  @Column({ type: 'varchar', length: 255 })
  name!: string;

  @Column({ type: 'text', default: '', comment: 'text/plain document body' })
  document!: string;

  @Column({ type: 'varchar', length: 100, default: ImportStatus.PENDING })
  status!: ImportStatus;

  @Column({ type: 'jsonb', nullable: true })
  progress!: ImportProgress | null;

  @Column({ type: 'jsonb', nullable: true })
  diff_patch!: GraphDiffPatch | null;

  @Column({ type: 'jsonb', nullable: true })
  result_summary!: ImportResultSummary | null;

  @Column({ type: 'jsonb', nullable: true })
  checkpoint!: ImportCheckpoint | null;

  @Column({ type: 'text', nullable: true })
  error_message!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  started_at!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  finished_at!: Date | null;

  @ManyToOne(() => OntologyEntity, { nullable: false })
  @JoinColumn({ name: 'ontology_id' })
  ontology!: OntologyEntity;

  @ManyToOne(() => KnowledgeEntity, { nullable: false })
  @JoinColumn({ name: 'knowledge_id' })
  knowledge!: KnowledgeEntity;

  @CreateDateColumn({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  created_at!: Date;

  @UpdateDateColumn({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  updated_at!: Date;
}
