import type {
  LearningPath,
  LearningPathDetail,
  LearningPathOverviewItem,
  Task,
  GenerationLifecycleDTO,
} from '@wenflow/contracts';

/*
 * 以下 Wire 别名只放宽「序列化前/历史数据」与契约 JSON 形状的差异
 * （lifecycle 在服务层是 string、可选字段在 Prisma 行里可能为 null），
 * 其余字段继续由契约约束。
 */
export type DesignProgressDTOWire = Omit<GenerationLifecycleDTO['design'], 'status'> & { status: string | null };
export type GenerationLifecycleDTOWire = Omit<GenerationLifecycleDTO, 'lifecycle' | 'retryType' | 'design'> & {
  lifecycle: string;
  retryType: string | null;
  design: DesignProgressDTOWire;
};
export type LearningPathOverviewItemWire = Omit<LearningPathOverviewItem, 'generationLifecycle'> & {
  generationLifecycle: GenerationLifecycleDTOWire;
};
export type TaskLearningPathWire = Omit<NonNullable<Task['learningPath']>, 'name' | 'subject' | 'generationStatus'> & {
  name: string | null;
  subject: string | null;
  /** 任务详情里透传的是完整 learning_paths 行，生成状态未按契约收窄 */
  generationStatus?: Record<string, unknown> | null;
};
export type TaskWire = Omit<
  Task,
  | 'description'
  | 'taskType'
  | 'status'
  | 'estimatedMinutes'
  | 'completionRate'
  | 'actualMinutes'
  | 'acceptanceCriteria'
  | 'latestWrapupStatus'
  | 'learningPath'
> & {
  description: string | null;
  taskType: string | null;
  status: string | null;
  estimatedMinutes: number | null;
  completionRate?: number | null;
  actualMinutes?: number | null;
  acceptanceCriteria: string | null;
  latestWrapupStatus: string | null;
  learningPath?: TaskLearningPathWire | null;
};

export function readErrorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return '';
}

export function readErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

export type { LearningPath, LearningPathDetail };
