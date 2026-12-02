import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  type LucideIcon,
} from 'lucide-react';
import type { ImportStatus } from '../../../../backend/src/knowlage/import/dto/response.dto';

export type NormalizedImportStatus = 'processing' | 'done' | 'review' | 'failed' | 'pending';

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
  className: 'border-emerald-800 text-emerald-300',
};

const REVIEW_STATUS: StatusDisplay = {
  label: 'На проверке',
  icon: Eye,
  className: 'border-amber-800 text-amber-300',
};

const FAILED_STATUS: StatusDisplay = {
  label: 'Ошибка',
  icon: AlertCircle,
  className: 'border-red-800 text-red-300',
};

const PENDING_STATUS: StatusDisplay = {
  label: 'Ожидает',
  icon: Clock,
  className: 'border-neutral-700 text-neutral-300',
};

export function normalizeImportStatus(status: ImportStatus | string | number): NormalizedImportStatus {
  if (status === 0 || status === '0' || status === 'PROCESSING' || status === 'processing') {
    return 'processing';
  }
  if (status === 1 || status === '1' || status === 'DONE' || status === 'done') {
    return 'done';
  }
  if (status === 'REVIEW' || status === 'review') {
    return 'review';
  }
  if (status === 'FAILED' || status === 'failed') {
    return 'failed';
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
  if (normalized === 'review') {
    return REVIEW_STATUS;
  }
  if (normalized === 'failed') {
    return FAILED_STATUS;
  }
  return PENDING_STATUS;
}
