import type { Prisma } from '@prisma/client';
import { runWithTransaction, type TransactionHost } from '../../utils/with-transaction';
import { PATH_GENERATION_LEASE_MS } from '../../core/lease-protocol';
import { isProgressiveStageDesignEnabled } from './generation/progressive-design';

export type PathGenerationPhase = 'core' | 'stageDesign';
export type PathGenerationRunStatus = 'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled';
export type PathGenerationRetryType = 'core' | 'stageDesign';
export type StageDesignStatus = 'pending' | 'processing' | 'succeeded' | 'failed';

export interface PersistedPathGenerationRun {
  id: string;
  phase: PathGenerationPhase | string;
  status: PathGenerationRunStatus | string;
  retryType?: string | null;
  retryAllowed?: boolean;
  progress?: number;
  completedItems?: number;
  totalItems?: number;
  heartbeatAt?: Date | string | null;
  leaseExpiresAt?: Date | string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

interface StageDesignGenerationStatus {
  core?: StageDesignStatus;
  stageDesign?: StageDesignStatus;
  updatedAt?: string | null;
  lastStageDesignRetryAt?: string | null;
}

export interface RetryDecision {
  allowed: boolean;
  retryType: PathGenerationRetryType | null;
  /** incomplete：#241「生成任务报成功、但路径仍留零任务阶段」——需要追加式补齐，不是完成态 */
  reason: 'failed' | 'stale' | 'not-failed' | 'completed' | 'incomplete';
}

/** 渐进式阶段设计判定需要的最小里程碑形状（详情/概览查询只取 stageNumber + subtasks）。 */
export interface ProgressiveDesignMilestoneLike {
  stageNumber: number;
  /** 里程碑完成态（与 progressiveDesignTarget 的 status != completed 口径对齐；可选）。 */
  status?: string | null;
  subtasks: Array<{ status?: string | null }>;
}

/**
 * 路径级渐进模式判定（lifecycle / 重试门禁 / 自动重试共用，禁止再各自读全局开关或裸解析模板）。
 *
 * 口径：
 *  1. 模板 `_generation.progressive` 显式为 boolean → 以它为准；
 *  2. 缺省（旧模板 / 首次阶段设计完成前）：若已有阶段设计产物（stageDesigns / kcAnnotation /
 *     stageDesign=succeeded）→ 老 eager 路径 → false；否则回落全局开关（默认渐进，覆盖首次
 *     阶段设计尚未落 `progressive: true` 的窗口）；
 *  3. 模板损坏 → 回落全局开关。
 */
export function isProgressivePathTemplate(aiPromptTemplate: string | null | undefined): boolean {
  if (aiPromptTemplate) {
    try {
      const template = JSON.parse(aiPromptTemplate) as {
        _generation?: Record<string, unknown>;
        stageDesigns?: unknown;
        kcAnnotation?: unknown;
      } | null;
      const explicit = template?._generation?.progressive;
      if (typeof explicit === 'boolean') return explicit;
      const hasStageDesigns = !!template?.stageDesigns
        && typeof template.stageDesigns === 'object'
        && Object.keys(template.stageDesigns as Record<string, unknown>).length > 0;
      const hasKcAnnotation = !!template?.kcAnnotation && typeof template.kcAnnotation === 'object';
      if (hasStageDesigns || hasKcAnnotation || template?._generation?.stageDesign === 'succeeded') {
        return false;
      }
    } catch {
      // 损坏模板回落到全局开关
    }
  }
  return isProgressiveStageDesignEnabled();
}

/** 阶段完成判据（lifecycle 与 progressiveDesignTarget 必须共用）：
 *  里程碑 status=completed，或已有任务且所有任务都 completed。 */
export function isProgressiveMilestoneComplete(
  milestone: ProgressiveDesignMilestoneLike | null | undefined
): boolean {
  if (!milestone) return false;
  if (milestone.status === 'completed') return true;
  const tasks = Array.isArray(milestone.subtasks) ? milestone.subtasks : [];
  return tasks.length > 0 && tasks.every((task) => task?.status === 'completed');
}

/**
 * 找出渐进式下「最早一个未完成阶段」。返回 null=全部完成/无阶段；
 * needsDesign=true 表示该阶段 0 任务，是真实待设计缺口。
 */
export function findProgressiveDesignTarget<T extends ProgressiveDesignMilestoneLike>(
  milestones: T[] | null | undefined
): { milestone: T; needsDesign: boolean } | null {
  const ordered = [...(Array.isArray(milestones) ? milestones : [])]
    .sort((a, b) => Number(a?.stageNumber || 0) - Number(b?.stageNumber || 0));
  for (const milestone of ordered) {
    const tasks = Array.isArray(milestone?.subtasks) ? milestone.subtasks : [];
    if (isProgressiveMilestoneComplete(milestone)) continue;
    return { milestone, needsDesign: tasks.length === 0 };
  }
  return null;
}

/**
 * P1-3①：渐进式路径「下一个该设计的阶段」判定（纯函数，详情/概览与重试门禁共用口径）。
 *
 * 渐进式语义是「到哪设计哪」：未来阶段为空是正常状态，不能当缺陷；
 * 但**最早未完成阶段**为空则是真实的待设计缺口（例如 stage N 完成后
 * triggerNextStageDesign 入队丢失/旧 completed 幂等键挡住）。
 *  - 已完成阶段（有任务且全部 completed）跳过；
 *  - 首个未完成阶段0任务 → true（需要设计）；
 *  - 首个未完成阶段已有任务 → false（正在学习/待完成，不是设计缺口）；
 *  - 全部完成 / 无阶段 → false。
 */
export function needsProgressiveStageDesign(
  milestones: ProgressiveDesignMilestoneLike[] | null | undefined
): boolean {
  return findProgressiveDesignTarget(milestones)?.needsDesign === true;
}

/**
 * 渐进式重试门禁（lifecycle 与 getPathGenerationRetry 必须共用）：
 * 没有待设计目标（当前阶段已有任务/全部完成）时，不对外报 stageDesign 可重试，
 * 否则 PATCH /retry 会先放行再被 retryPathEnrichment 抛「阶段任务已经准备完成」→ 400。
 */
export function applyProgressiveStageDesignRetryGate(
  decision: RetryDecision,
  progressive: boolean,
  progressiveNeedsDesign: boolean,
  // H-01：无待设计缺口、但确有陈旧 stageDesign 失败 → 放行到「对账」而非 400。
  progressiveFailureMoot = false
): RetryDecision {
  if (!progressive) return decision;
  // 无待设计缺口的陈旧失败：无论 run 的 retryAllowed 是什么，都允许「对账」收敛（不设计未来阶段）。
  if (progressiveFailureMoot) {
    return { allowed: true, retryType: 'stageDesign', reason: 'stale' };
  }
  if (!decision.allowed || decision.retryType !== 'stageDesign') return decision;
  if (!progressiveNeedsDesign) {
    return { allowed: false, retryType: null, reason: 'completed' };
  }
  return decision;
}

/**
 * H-01：渐进式「无待设计缺口时的陈旧 stageDesign 失败」判定。
 *
 * 渐进语义是「到哪设计哪」：只要最早未完成阶段已有任务（needsDesign=false），
 * 后续阶段留空就是正常状态，不存在任何待设计缺口。此时上一轮 stageDesign run 的
 * failed / 租约过期（或遗留的 legacy stageDesign=failed）只是一次针对未来阶段的历史失败，
 * 不代表当前学习受阻：
 *  - 不得长期挂红色「课程准备失败」横幅（lifecycle 应按 ready 收口）；
 *  - 重试入口不得永久 400：只做对账（stageDesign→succeeded / 清 lastError / 释放失败 run
 *    指针），不设计任何未来阶段；
 *  - 真出现缺口（needsDesign=true）或设计在途时绝不走此分支。
 */
export function isMootProgressiveStageDesignFailure(input: {
  progressive: boolean;
  needsDesign: boolean;
  canStartLearning: boolean;
  generationStatus: StageDesignGenerationStatus | null | undefined;
  activeRun: PersistedPathGenerationRun | null | undefined;
  pathUpdatedAt: Date;
  now?: number;
}): boolean {
  if (!input.progressive || input.needsDesign || !input.canStartLearning) return false;
  const now = input.now ?? Date.now();
  const run = input.activeRun;
  const runInFlight = !!run
    && (run.status === 'queued' || run.status === 'processing')
    && !isGenerationRunStale(run, now);
  const legacyStatus = input.generationStatus ?? null;
  const legacyInFlight = (legacyStatus?.stageDesign === 'processing' || legacyStatus?.stageDesign === 'pending')
    && !isStageDesignStale(legacyStatus, input.pathUpdatedAt, now);
  if (runInFlight || legacyInFlight) return false;

  // 只有确实存在 failed/stale 的阶段设计信号才需要「对账」；健康路径（succeeded）仍由原门禁拒绝。
  const runFailedOrStale = !!run
    && run.phase === 'stageDesign'
    && (run.status === 'failed' || isGenerationRunStale(run, now));
  const legacyFailedOrStale = legacyStatus?.stageDesign === 'failed'
    || isStageDesignStale(legacyStatus, input.pathUpdatedAt, now);
  return runFailedOrStale || legacyFailedOrStale;
}

export interface PathGenerationRollbackSnapshotV1 {
  version: 1;
  path: {
    activeGenerationRunId: string | null;
    aiPromptTemplate: string | null;
    status: string;
    restoreStatus: boolean;
  };
  supersededRun: {
    id: string;
    status: string;
    retryAllowed: boolean;
    finishedAt: string | null;
    leaseExpiresAt: string | null;
    errorCode: string | null;
    errorMessage: string | null;
  } | null;
}

export interface ExpiredGenerationRunClaimOutcome {
  claimed: boolean;
  pathRestored: boolean;
  pathState: {
    status: string;
    activeGenerationRunId: string | null;
    milestoneCount: number;
  } | null;
}

export class PathGenerationRunConflictError extends Error {
  readonly status = 409;
  readonly code = 'PATH_GENERATION_RUN_CHANGED';

  constructor() {
    super('路径生成状态已变化，请刷新后重试');
    this.name = 'PathGenerationRunConflictError';
  }
}

// #106：TTL 权威在 virtual-lab/lease-protocol.ts（本模块只转出，不再自定义字面量）
export { PATH_GENERATION_LEASE_MS };
export const PATH_GENERATION_LEASE_OWNER = process.env.INSTANCE_ID || `process-${process.pid}`;
const STALE_STAGE_DESIGN_MINUTES = 4;
const STALE_CORE_MINUTES = 15;

export function calculateStageProgress(completedItems: number, totalItems: number) {
  if (totalItems <= 0) return { completedItems: 0, totalItems: 0, progress: 0 };
  const completed = Math.min(Math.max(0, completedItems), totalItems);
  return {
    completedItems: completed,
    totalItems,
    progress: Math.floor((completed / totalItems) * 100)
  };
}

export function assertStageTasksPresent(stageNumber: number, tasks: unknown[]): void {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error(`PATH_STAGE_DESIGN_EMPTY_TASKS:${stageNumber}`);
  }
}

export function isGenerationRunStale(
  run: Pick<PersistedPathGenerationRun, 'status' | 'leaseExpiresAt'> | null | undefined,
  now = Date.now()
): boolean {
  if (!run || (run.status !== 'queued' && run.status !== 'processing')) return false;
  if (!run.leaseExpiresAt) return run.status === 'processing';
  const leaseExpiresAt = new Date(run.leaseExpiresAt).getTime();
  return Number.isFinite(leaseExpiresAt) && leaseExpiresAt <= now;
}

export function resolveGenerationRetry(
  pathStatus: string | null | undefined,
  generationStatus: StageDesignGenerationStatus | null,
  activeRun: PersistedPathGenerationRun | null | undefined,
  pathUpdatedAt: Date,
  now = Date.now(),
  // #241：run.status=succeeded 不等于「路径可学」——rebuild-all 后核心骨架已重建、阶段设计
  // 被取消时会留下「run 成功 + 全部阶段零子任务」的空壳。此时 retryAllowed 必须为真（走追加式
  // 补齐），否则 PATCH /retry 判「已完成」回 400，而 POST /retry-stage-design 会补齐 → 自相矛盾。
  hasEmptyMilestones = false
): RetryDecision {
  // 阶段设计在途（processing 未过期）：空阶段只是因为还没写完，不得判可重试
  //（与 retryPathEnrichment 的 generationInFlight 同口径）。
  const designInFlight = generationStatus?.stageDesign === 'processing'
    && !isStageDesignStale(generationStatus, pathUpdatedAt, now);
  if (activeRun) {
    if (activeRun.status === 'succeeded') {
      if (activeRun.phase === 'core' && generationStatus?.stageDesign === 'failed') {
        return { allowed: true, retryType: 'stageDesign', reason: 'failed' };
      }
      if (activeRun.phase === 'core' && isStageDesignStale(generationStatus, pathUpdatedAt, now)) {
        return { allowed: true, retryType: 'stageDesign', reason: 'stale' };
      }
      if (hasEmptyMilestones && !designInFlight) {
        return { allowed: true, retryType: 'stageDesign', reason: 'incomplete' };
      }
      return { allowed: false, retryType: null, reason: 'completed' };
    }
    if (activeRun.status === 'failed' && activeRun.retryAllowed !== false) {
      return {
        allowed: true,
        retryType: activeRun.phase === 'stageDesign' ? 'stageDesign' : 'core',
        reason: 'failed'
      };
    }
    if (isGenerationRunStale(activeRun, now)) {
      return {
        allowed: true,
        retryType: activeRun.phase === 'stageDesign' ? 'stageDesign' : 'core',
        reason: 'stale'
      };
    }
    // 被重建流程取消的 stageDesign run（真实事故现场）不满足成功/失败/过期任一判定，
    // 但它下面的路径若仍零任务，同样是「未完成」——交给追加式补齐。
    if (activeRun.status === 'cancelled' && hasEmptyMilestones && !designInFlight) {
      return { allowed: true, retryType: 'stageDesign', reason: 'incomplete' };
    }
    // queued/processing 且未过期：生成在途，绝不叠加第二次重试
    return { allowed: false, retryType: null, reason: 'not-failed' };
  }

  if (generationStatus?.core === 'failed' || pathStatus === 'failed') {
    return { allowed: true, retryType: 'core', reason: 'failed' };
  }
  if (generationStatus?.stageDesign === 'failed') {
    return { allowed: true, retryType: 'stageDesign', reason: 'failed' };
  }
  if (isStageDesignStale(generationStatus, pathUpdatedAt, now)) {
    return { allowed: true, retryType: 'stageDesign', reason: 'stale' };
  }
  if (pathStatus === 'generating' && now - pathUpdatedAt.getTime() >= STALE_CORE_MINUTES * 60 * 1000) {
    return { allowed: true, retryType: 'core', reason: 'stale' };
  }
  // 无活动 run 的历史态同样要认「零任务阶段」（stageDesign 已完成/缺失但路径为空）：
  // 只要不是核心生成在途（generating）或阶段设计在途（processing），就允许补齐。
  if (hasEmptyMilestones && pathStatus !== 'generating' && !designInFlight) {
    return { allowed: true, retryType: 'stageDesign', reason: 'incomplete' };
  }
  return { allowed: false, retryType: null, reason: 'not-failed' };
}

export function isStageDesignStale(
  generationStatus: StageDesignGenerationStatus | null,
  pathUpdatedAt: Date,
  now = Date.now()
): boolean {
  if (generationStatus?.stageDesign !== 'pending' && generationStatus?.stageDesign !== 'processing') {
    return false;
  }

  const rawTime = generationStatus.updatedAt
    || generationStatus.lastStageDesignRetryAt
    || pathUpdatedAt?.toISOString?.()
    || pathUpdatedAt;
  const timestamp = new Date(rawTime).getTime();
  return Number.isFinite(timestamp) && now - timestamp >= STALE_STAGE_DESIGN_MINUTES * 60 * 1000;
}

export function buildGenerationRunStatus(run: PersistedPathGenerationRun | null | undefined) {
  if (!run) return null;
  const retryAllowed = run.retryAllowed === true || isGenerationRunStale(run);
  return {
    runId: run.id,
    phase: run.phase,
    status: run.status,
    heartbeatAt: run.heartbeatAt ? new Date(run.heartbeatAt).toISOString() : null,
    leaseExpiresAt: run.leaseExpiresAt ? new Date(run.leaseExpiresAt).toISOString() : null,
    progress: run.progress || 0,
    completedItems: run.completedItems || 0,
    totalItems: run.totalItems || 0,
    error: run.errorMessage || null,
    errorCode: run.errorCode || null,
    retryType: run.retryType || (retryAllowed ? (run.phase === 'stageDesign' ? 'stageDesign' : 'core') : null),
    retryAllowed
  };
}

export function getSafeGenerationErrorMessage(
  phase: PathGenerationPhase | string | null | undefined,
  status: string | null | undefined,
  errorCode?: string | null
): string | null {
  if (status !== 'failed' && status !== 'stale') return null;
  if (errorCode === 'GENERATION_LEASE_EXPIRED' || status === 'stale') {
    return phase === 'stageDesign'
      ? '阶段任务准备长时间没有更新，可以重新准备阶段任务。'
      : '路径主结构长时间没有更新，可以重新生成主结构。';
  }
  if (errorCode === 'PATH_STAGE_DESIGN_ZERO_TASKS') {
    return '部分阶段没有生成有效任务，可以重新准备阶段任务。';
  }
  return phase === 'stageDesign'
    ? '阶段任务准备失败，路径主结构已保留，可以重新准备阶段任务。'
    : '路径主结构生成失败，可以重新生成主结构。';
}

export async function assertGenerationRunFence(
  tx: Prisma.TransactionClient,
  pathId: string,
  runId: string,
  expectedStatus: PathGenerationRunStatus = 'processing'
): Promise<void> {
  const [path, run] = await Promise.all([
    tx.learning_paths.findFirst({
      where: { id: pathId, activeGenerationRunId: runId },
      select: { id: true }
    }),
    tx.path_generation_runs.findFirst({
      where: { id: runId, learningPathId: pathId, status: expectedStatus },
      select: { id: true }
    })
  ]);

  if (!path || !run) {
    throw new Error('GENERATION_RUN_FENCED');
  }
}

export async function createAndClaimPathGenerationRun(
  prisma: Prisma.TransactionClient,
  input: {
    runId: string;
    pathId: string;
    phase: PathGenerationPhase;
    retryType?: PathGenerationRetryType | null;
    totalItems?: number;
    now?: Date;
    guard?: (tx: Prisma.TransactionClient) => Promise<void>;
    expectedActiveGenerationRunId?: string | null;
  }
) {
  const now = input.now || new Date();
  return runWithTransaction(prisma as unknown as TransactionHost<Prisma.TransactionClient>, async (tx) => {
    const path = await tx.learning_paths.findUnique({
      where: { id: input.pathId },
      select: {
        id: true,
        status: true,
        aiPromptTemplate: true,
        activeGenerationRunId: true
      }
    });
    if (!path) throw new Error('学习路径不存在');

    const expectedActiveRunId = input.expectedActiveGenerationRunId === undefined
      ? path.activeGenerationRunId
      : input.expectedActiveGenerationRunId;
    if (
      input.expectedActiveGenerationRunId !== undefined
      && path.activeGenerationRunId !== input.expectedActiveGenerationRunId
    ) {
      throw new PathGenerationRunConflictError();
    }

    const lockedPath = await tx.learning_paths.updateMany({
      where: {
        id: input.pathId,
        activeGenerationRunId: expectedActiveRunId
      },
      data: { updatedAt: now }
    });
    if (lockedPath.count !== 1) {
      throw new PathGenerationRunConflictError();
    }

    if (input.guard) await input.guard(tx);

    const previousRun = expectedActiveRunId
      ? await tx.path_generation_runs.findUnique({ where: { id: expectedActiveRunId } })
      : null;
    const rollbackSnapshot: PathGenerationRollbackSnapshotV1 = {
      version: 1,
      path: {
        activeGenerationRunId: expectedActiveRunId,
        aiPromptTemplate: path.aiPromptTemplate,
        status: path.status,
        restoreStatus: input.phase === 'core'
      },
      supersededRun: previousRun && ['queued', 'processing'].includes(previousRun.status)
        ? {
            id: previousRun.id,
            status: previousRun.status,
            retryAllowed: previousRun.retryAllowed,
            finishedAt: previousRun.finishedAt?.toISOString?.() || null,
            leaseExpiresAt: previousRun.leaseExpiresAt?.toISOString?.() || null,
            errorCode: previousRun.errorCode,
            errorMessage: previousRun.errorMessage
          }
        : null
    };

    const attempt = await tx.path_generation_runs.count({
      where: { learningPathId: input.pathId, phase: input.phase }
    }) + 1;
    const run = await tx.path_generation_runs.create({
      data: {
        id: input.runId,
        learningPathId: input.pathId,
        phase: input.phase,
        status: 'queued',
        retryType: input.retryType || null,
        retryAllowed: false,
        attempt,
        totalItems: input.totalItems || 0,
        completedItems: 0,
        progress: 0,
        rollbackSnapshot: JSON.stringify(rollbackSnapshot)
      }
    });

    const claimedPath = await tx.learning_paths.updateMany({
      where: {
        id: input.pathId,
        activeGenerationRunId: expectedActiveRunId
      },
      data: {
        activeGenerationRunId: input.runId,
        ...(input.phase === 'core' ? { status: 'generating' } : {}),
        updatedAt: now
      }
    });
    if (claimedPath.count !== 1) {
      throw new PathGenerationRunConflictError();
    }

    if (rollbackSnapshot.supersededRun) {
      await tx.path_generation_runs.updateMany({
        where: {
          id: rollbackSnapshot.supersededRun.id,
          learningPathId: input.pathId,
          status: { in: ['queued', 'processing'] }
        },
        data: {
          status: 'cancelled',
          retryAllowed: false,
          finishedAt: now,
          leaseExpiresAt: now,
          errorCode: 'SUPERSEDED',
          errorMessage: '已由新的生成任务接管'
        }
      });
    }

    const leaseExpiresAt = new Date(now.getTime() + PATH_GENERATION_LEASE_MS);
    const claimed = await tx.path_generation_runs.updateMany({
      where: {
        id: input.runId,
        learningPathId: input.pathId,
        status: 'queued',
        learningPath: { activeGenerationRunId: input.runId }
      },
      data: {
        status: 'processing',
        leaseOwner: PATH_GENERATION_LEASE_OWNER,
        claimedAt: now,
        startedAt: now,
        heartbeatAt: now,
        leaseExpiresAt
      }
    });
    if (claimed.count !== 1) throw new Error('GENERATION_RUN_CLAIM_FAILED');

    return {
      ...run,
      status: 'processing',
      claimedAt: now,
      startedAt: now,
      heartbeatAt: now,
      leaseExpiresAt
    };
  }, { label: 'path-generation.createAndClaimRun' });
}

export async function claimExpiredGenerationRun(
  prisma: Prisma.TransactionClient,
  input: {
    runId: string;
    pathId: string;
    expiredAt: Date;
    now?: Date;
    restorePath?: {
      status: string;
      aiPromptTemplate: string | null;
    };
  }
): Promise<ExpiredGenerationRunClaimOutcome> {
  const now = input.now || new Date();
  return runWithTransaction(prisma as unknown as TransactionHost<Prisma.TransactionClient>, async (tx) => {
    const path = await tx.learning_paths.findUnique({
      where: { id: input.pathId },
      select: {
        status: true,
        activeGenerationRunId: true,
        _count: { select: { milestones: true } }
      }
    });
    const pathState = path
      ? {
          status: path.status,
          activeGenerationRunId: path.activeGenerationRunId,
          milestoneCount: path._count?.milestones || 0
        }
      : null;

    const claimed = await tx.path_generation_runs.updateMany({
      where: {
        id: input.runId,
        learningPathId: input.pathId,
        status: { in: ['queued', 'processing'] },
        OR: [
          { leaseExpiresAt: { lte: input.expiredAt } },
          { status: 'processing', leaseExpiresAt: null }
        ],
        learningPath: { activeGenerationRunId: input.runId }
      },
      data: {
        status: 'failed',
        retryAllowed: true,
        heartbeatAt: now,
        leaseExpiresAt: now,
        finishedAt: now,
        errorCode: 'GENERATION_LEASE_EXPIRED',
        errorMessage: 'GENERATION_LEASE_EXPIRED'
      }
    });
    if (claimed.count !== 1) {
      return { claimed: false, pathRestored: false, pathState };
    }

    let pathRestored = false;
    if (input.restorePath) {
      const restored = await tx.learning_paths.updateMany({
        where: {
          id: input.pathId,
          activeGenerationRunId: input.runId,
          status: 'generating'
        },
        data: {
          ...input.restorePath,
          updatedAt: now
        }
      });
      pathRestored = restored.count === 1;
    }

    return { claimed: true, pathRestored, pathState };
  }, { label: 'path-generation.claimExpiredRun' });
}
