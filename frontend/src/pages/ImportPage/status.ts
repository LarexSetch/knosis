import { CheckCircle2, Clock, Loader2, type LucideIcon } from 'lucide-react';
import type { ImportStatus } from '../../../../backend/src/knowledge/import/import.entity';

export interface StatusDisplay {
  label: string;
  icon: LucideIcon;
  className: string;
  spin?: boolean;
}

const PROCESSING_STATUS: StatusDisplay = {
  label: 'В обработке',
  icon: Loader2,
  className: 'border-neutral-700 text-neutral-200',
  spin: true,
};

const DONE_STATUS: StatusDisplay = {
  label: 'Завершён',
  icon: CheckCircle2,
  className: 'border-neutral-700 text-neutral-200',
};

const PENDING_STATUS: StatusDisplay = {
  label: 'Ожидает',
  icon: Clock,
  className: 'border-neutral-700 text-neutral-300',
};

export function normalizeImportStatus(status: ImportStatus | string | number): 'processing' | 'done' | 'pending' {
  if (status === 0 || status === '0' || status === 'PROCESSING' || status === 'processing') {
    return 'processing';
  }
  if (status === 1 || status === '1' || status === 'DONE' || status === 'done') {
    return 'done';
  }
  return 'pending';
}

export function getImportStatusDisplay(status: ImportStatus | string | number): StatusDisplay {
  const normalized = normalizeImportStatus(status);
  if (normalized === 'processing') {
    return PROCESSING_STATUS;
  }
  if (normalized === 'done') {
    return DONE_STATUS;
  }
  return PENDING_STATUS;
}
