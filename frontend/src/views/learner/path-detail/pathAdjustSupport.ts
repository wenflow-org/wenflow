/**
 * 路径调整弹窗的纯类型与错误处理辅助（从 usePathAdjust.ts 拆出，行为不变）。
 * 拆出目的：给 A10 课堂补充发现的采纳接线留出行数，usePathAdjust.ts 不增行。
 */
import type { ReplanSignalDTO } from '@/api/learning';

export interface BlockingSession {
  sessionId?: string;
  taskTitle?: string;
  topic?: string;
  status?: string;
}

export interface ReplanProjection {
  mastery?: { strugglingConcepts?: string[] };
  adjustmentEvidence?: { strugglingConcepts?: string[] };
}

export interface ReplanPreviewRequest {
  reason?: string;
  stageNumber?: number;
  evidence?: {
    replanSignal?: ReplanSignalDTO | null;
    learnerReplanProjection?: ReplanProjection | null;
  };
}

export interface ReplanPreviewPayload {
  status?: string;
  enabled?: boolean;
  message?: string;
  signal?: ReplanSignalDTO | null;
  request?: ReplanPreviewRequest | null;
  data?: ReplanPreviewPayload;
}

export interface AbandonResult {
  success?: boolean;
  message?: string;
  error?: { message?: string };
  data?: {
    cleared?: Array<{ sessionId?: string }>;
    remaining?: BlockingSession[];
  };
}

/** 调整闭环里的失败/清理提示多处复用，收成单源避免改一处漏一处 */
export const ADJUST_FAIL_MSG = '调整失败，请稍后再试';
export const LESSON_END_FAIL_MSG = '放弃课堂失败，请稍后再试';
export const LESSON_CLEANED_MSG = '已放弃未完成课堂，正在继续调整…';

export function apiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err !== 'object' || err === null) return fallback;
  const e = err as {
    message?: string;
    response?: { data?: { error?: { message?: string } } };
  };
  return e.response?.data?.error?.message || e.message || fallback;
}

export function errorResponse(err: unknown): { status?: number; code?: string; sessions?: BlockingSession[] } {
  if (typeof err !== 'object' || err === null) return {};
  const e = err as {
    response?: {
      status?: number;
      data?: { error?: { code?: string; details?: { sessions?: BlockingSession[] } } };
    };
  };
  return {
    status: e.response?.status,
    code: e.response?.data?.error?.code,
    sessions: e.response?.data?.error?.details?.sessions,
  };
}
