/**
 * 路径生成运行（path_generation_runs）生命周期原语
 * （架构审计 §5 行动 #2：learning.service.ts 按领域拆分——生成运行域）
 *
 * 职责：run 的创建/认领、租约心跳、失败落库、冲突恢复、生成状态（aiPromptTemplate._generation）
 * 写入与阶段日志记录。与 path-generation-status.ts（纯函数，显式传 prisma）的区别：
 * 本模块绑定本仓 prisma 单例与 withTransaction 封装，供 learning.service facade 与
 * replan 域复用；行为与拆分前 learning.service 同名私有方法逐一等价。
 */
import prisma from '../../../config/database';
import telemetryPrisma from '../../../config/telemetry-database';
import type { path_generation_runs } from '@prisma/client';
import { logger } from '../../../utils/logger';
import { withTransaction } from '../../../utils/with-transaction';
import {
  PATH_GENERATION_LEASE_MS,
  PATH_GENERATION_LEASE_OWNER,
  assertGenerationRunFence,
  createAndClaimPathGenerationRun,
  isGenerationRunStale,
  type PathGenerationRollbackSnapshotV1,
  type PathGenerationPhase,
  type PathGenerationRetryType,
} from '../path-generation-status';
import {
  assertPathMutationSafe,
  isPathMutationConflictError,
  type PathMutationKind,
  type PathMutationScope,
} from '../path-mutation-safety';
import { parsePathPromptTemplate } from '../learning.helpers';
import type { PathGenerationLogPayload, PathGenerationStatusPatch } from '../learning.types';

export function createGenerationId(prefix: 'pgr' | 'pgsi'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
}

export async function createAndClaimGenerationRun(
  pathId: string,
  phase: PathGenerationPhase,
  retryType: PathGenerationRetryType | null = null,
  totalItems = 0,
  mutationKind?: PathMutationKind,
  expectedActiveGenerationRunId?: string | null,
  mutationScope: PathMutationScope = {}
): Promise<path_generation_runs> {
  const runId = createGenerationId('pgr');
  return createAndClaimPathGenerationRun(prisma, {
    runId,
    pathId,
    phase,
    retryType,
    totalItems,
    ...(expectedActiveGenerationRunId === undefined ? {} : { expectedActiveGenerationRunId }),
    guard: mutationKind
      ? (tx) => assertPathMutationSafe(tx, pathId, mutationKind, mutationScope)
      : undefined
  });
}

export async function restorePathAfterMutationConflict(
  pathId: string,
  runId: string,
  error: unknown,
  options: {
    runStatus?: 'cancelled' | 'failed';
    retryAllowed?: boolean;
    errorCode?: string;
  } = {}
): Promise<void> {
  const now = new Date();
  const errorCode = options.errorCode || (isPathMutationConflictError(error)
    ? error.code
    : 'PATH_MUTATION_CONFLICT');
  const runStatus = options.runStatus || 'cancelled';

  await withTransaction(async (tx) => {
    const path = await tx.learning_paths.findUnique({
      where: { id: pathId },
      select: {
        activeGenerationRunId: true,
        aiPromptTemplate: true,
        status: true
      }
    });
    if (!path || path.activeGenerationRunId !== runId) return;

    const run = await tx.path_generation_runs.findUnique({
      where: { id: runId },
      select: { rollbackSnapshot: true }
    });
    let rollbackSnapshot: PathGenerationRollbackSnapshotV1 | null = null;
    try {
      const parsed = run?.rollbackSnapshot ? JSON.parse(run.rollbackSnapshot) : null;
      rollbackSnapshot = parsed?.version === 1 ? parsed as PathGenerationRollbackSnapshotV1 : null;
    } catch {
      rollbackSnapshot = null;
    }

    await tx.path_generation_runs.updateMany({
      where: {
        id: runId,
        learningPathId: pathId,
        status: { in: ['queued', 'processing'] }
      },
      data: {
        status: runStatus,
        retryAllowed: options.retryAllowed === true,
        heartbeatAt: now,
        leaseExpiresAt: now,
        finishedAt: now,
        errorCode,
        errorMessage: error instanceof Error ? error.message : String(error)
      }
    });

    const restoringCorePath = rollbackSnapshot?.path.restoreStatus === true;
    if (restoringCorePath && path.status !== 'generating') return;

    const restored = await tx.learning_paths.updateMany({
      where: {
        id: pathId,
        activeGenerationRunId: runId,
        ...(restoringCorePath ? { status: 'generating' } : {})
      },
      data: {
        activeGenerationRunId: runStatus === 'failed'
          ? runId
          : rollbackSnapshot?.supersededRun
            ? null
            : rollbackSnapshot?.path.activeGenerationRunId || null,
        aiPromptTemplate: rollbackSnapshot ? rollbackSnapshot.path.aiPromptTemplate : path.aiPromptTemplate,
        ...(rollbackSnapshot?.path.restoreStatus && path.status === 'generating'
          ? { status: rollbackSnapshot.path.status }
          : {}),
        updatedAt: now
      }
    });
    if (restored.count !== 1) return;

    if (!rollbackSnapshot) {
      logger.warn('路径生成任务缺少回滚快照，仅释放当前生成指针', { pathId, runId });
    }
  });
}

export async function claimQueuedGenerationRun(pathId: string, runId: string): Promise<path_generation_runs | null> {
  const now = new Date();
  const claimed = await prisma.path_generation_runs.updateMany({
    where: {
      id: runId,
      learningPathId: pathId,
      phase: 'stageDesign',
      status: 'queued',
      learningPath: { activeGenerationRunId: runId }
    },
    data: {
      status: 'processing',
      leaseOwner: PATH_GENERATION_LEASE_OWNER,
      claimedAt: now,
      startedAt: now,
      heartbeatAt: now,
      leaseExpiresAt: new Date(now.getTime() + PATH_GENERATION_LEASE_MS)
    }
  });
  if (claimed.count !== 1) return null;
  return getActiveGenerationRun(pathId, runId);
}

export async function heartbeatGenerationRun(
  pathId: string,
  runId: string,
  progressPatch: { completedItems?: number; totalItems?: number; progress?: number } = {}
): Promise<void> {
  const now = new Date();
  const result = await prisma.path_generation_runs.updateMany({
    where: {
      id: runId,
      learningPathId: pathId,
      status: 'processing',
      learningPath: { activeGenerationRunId: runId }
    },
    data: {
      ...progressPatch,
      leaseOwner: PATH_GENERATION_LEASE_OWNER,
      heartbeatAt: now,
      leaseExpiresAt: new Date(now.getTime() + PATH_GENERATION_LEASE_MS)
    }
  });
  if (result.count !== 1) throw new Error('GENERATION_RUN_FENCED');
}

/**
 * 启动 run 心跳。
 *
 * P1-2（审计 U6）：启动瞬间立即发起一次心跳写入，而不是只等 interval 首跳。
 * 背景：重试链路先 resetGenerationRunFenceForRetry 把行复位成 processing，再在
 * normalize/材料采集之后才走到这里；只靠 interval 的话，复位与首跳之间（最长 30s~TTL/3）
 * 租约仍是上次失败写下的过期值，recoverStaleGeneratingPaths 会把正在重试的 run 判成死 run
 * 回收成 GENERATION_LEASE_EXPIRED。启动即续租把该窗口压到一次写，且此处立刻验证围栏归属。
 */
export function startGenerationHeartbeat(pathId: string, runId: string): () => void {
  let inFlight = false;
  const tick = () => {
    if (inFlight) return;
    inFlight = true;
    void heartbeatGenerationRun(pathId, runId)
      .catch((error) => {
        if (!(error instanceof Error) || error.message !== 'GENERATION_RUN_FENCED') {
          logger.warn('刷新路径生成任务心跳失败', {
            pathId,
            runId,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      })
      .finally(() => {
        inFlight = false;
      });
  };
  tick();
  const timer = setInterval(tick, Math.max(30_000, Math.floor(PATH_GENERATION_LEASE_MS / 3)));
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function failGenerationRun(
  pathId: string,
  runId: string,
  error: unknown,
  errorCode: string,
  retryType: PathGenerationRetryType,
  pathStatus?: 'failed' | 'active'
): Promise<boolean> {
  const now = new Date();
  const errorMessage = error instanceof Error ? error.message : String(error);

  return withTransaction(async (tx) => {
    const failed = await tx.path_generation_runs.updateMany({
      where: {
        id: runId,
        learningPathId: pathId,
        status: { in: ['queued', 'processing'] }
      },
      data: {
        status: 'failed',
        retryType,
        retryAllowed: true,
        heartbeatAt: now,
        leaseExpiresAt: now,
        finishedAt: now,
        errorCode,
        errorMessage
      }
    });
    if (failed.count !== 1) return false;

    const updatedPath = await tx.learning_paths.updateMany({
      where: {
        id: pathId,
        activeGenerationRunId: runId,
        // 'active' 只用于复位陈旧的 'generating'（#238）：archived/completed 是治理/结业态，
        // 后台失败不得把它们翻回可学。'failed' 保持原语义（core 失败无条件落库）。
        ...(pathStatus === 'active' ? { status: 'generating' } : {})
      },
      data: {
        ...(pathStatus ? { status: pathStatus } : {}),
        updatedAt: now
      }
    });
    return updatedPath.count === 1;
  });
}

/**
 * 收尾复位（#238）：learning_paths.status 只由 core 认领写成 'generating'，但 stageDesign /
 * replan 可以抢占 core run——被抢占的 core 之后必然撞 GENERATION_RUN_FENCED，永远不再写回
 * 'active'，于是路径永久卡在「生成中」（无法开课、与 generation-status 的矛盾、重试入口报错）。
 * 因此接管的 run 在成功/失败收尾时都必须负责把陈旧的 'generating' 复位。
 *
 * 只从 'generating' 复位：archived（管理员下线）/ completed（结业）等状态保持不变。
 */
/**
 * 收尾复位只用到 learning_paths.updateMany（调用方传真实 tx，测试传 mock），
 * 故把事务参数收窄到这一面，避免绑定完整 TransactionClient。
 */
interface PathSettlementTx {
  learning_paths: {
    updateMany(args: {
      where: { id: string; activeGenerationRunId: string; status: 'generating' };
      data: { status: 'active' | 'failed'; updatedAt: Date };
    }): Promise<{ count: number }>;
  };
}

export async function restorePathStatusAfterRunSettled(
  tx: PathSettlementTx,
  pathId: string,
  runId: string,
  settledStatus: 'active' | 'failed' = 'active'
): Promise<void> {
  await tx.learning_paths.updateMany({
    where: { id: pathId, activeGenerationRunId: runId, status: 'generating' },
    data: { status: settledStatus, updatedAt: new Date() }
  });
}

export async function getActiveGenerationRun(pathId: string, activeGenerationRunId?: string | null): Promise<path_generation_runs | null> {
  if (!activeGenerationRunId) return null;
  return prisma.path_generation_runs.findFirst({
    where: { id: activeGenerationRunId, learningPathId: pathId }
  });
}

/**
 * 后台重试前的围栏复位（Phase 2.4）。
 *
 * 首次尝试若已把 run 写成 failed 终态（errorCode/finishedAt 落库、active 指针被清），
 * 直接重跑会在 normalize 的 `getActiveGenerationRun` 处被自家围栏拦死
 * （GENERATION_RUN_FENCED：要求 status='processing' + learning_paths.activeGenerationRunId
 * 指回本 run）。重试前把行复位为 processing（清错误字段、恢复 active 指针）。
 * 单飞语义不变：首次尝试的后台任务已结束，复位者就是唯一在飞的重试。
 *
 * P1-2（审计 U6）：失败终态写下的 leaseExpiresAt 已被置为「失败时刻」（= 已过期）。
 * 若复位 processing 只写 heartbeatAt、不续 leaseExpiresAt，重试的 run 会带着过期租约奔跑，
 * 在首次心跳（normalize/材料采集之后才启动，interval 首跳还要再等 TTL/3）之前就被
 * recoverStaleGeneratingPaths 当成死 run 回收（GENERATION_LEASE_EXPIRED）。
 * 因此复位时按 PATH_GENERATION_LEASE_MS 续租，让重试至少拥有一条完整租期。
 * 紧随其后的 startGenerationHeartbeat 会在启动瞬间立即写一次心跳，把窗口进一步压到 0。
 *
 * 幂等：run 仍是 processing 且指针完好时两条 updateMany 都不命中，不产生写放大。
 *
 * 返回值：true=复位事务成功（或无需复位），false=DB 等瞬态错误导致复位失败。
 * 队列 handler 必须检查 false 并抛错退避重试，不能继续 enrich——否则会读到旧的 failed run、
 * 被 GENERATION_RUN_FENCED 当作迟到任务静默结束，把本轮重试丢掉。
 */
export async function resetGenerationRunFenceForRetry(
  pathId: string,
  runId: string
): Promise<boolean> {
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + PATH_GENERATION_LEASE_MS);
  try {
    await prisma.$transaction([
      prisma.learning_paths.updateMany({
        where: { id: pathId, activeGenerationRunId: null },
        data: { activeGenerationRunId: runId },
      }),
      prisma.path_generation_runs.updateMany({
        // 只复活「上次尝试写下的 failed 终态」：succeeded/cancelled 说明生成已有结论
        // （或被用户取消），重试不能把它们倒回 processing。
        where: { id: runId, learningPathId: pathId, status: 'failed' },
        data: {
          status: 'processing',
          finishedAt: null,
          errorCode: null,
          errorMessage: null,
          heartbeatAt: now,
          leaseOwner: PATH_GENERATION_LEASE_OWNER,
          leaseExpiresAt,
          // 失败终态写过 retryAllowed:true；复位为 processing 后必须清掉，否则
          // buildGenerationRunStatus 在 processing 期间仍会对外报 retryAllowed:true。
          retryAllowed: false,
        },
      }),
    ]);
    return true;
  } catch (error) {
    logger.warn('[run-lifecycle] 生成围栏复位失败（返回 false，由调用方决定退避重试或放弃）', {
      pathId,
      runId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * H-01：渐进式「无待设计缺口」的陈旧 stageDesign 失败对账（只在用户重试时触发）。
 *
 * 语义：当前阶段已有任务、未来阶段留空是渐进式正常态；上一轮 stageDesign run 的失败
 * 没有任何真实缺口可补，不能为它设计未来阶段。这里只把模板状态对账为 succeeded、
 * 清掉 lastError，并释放指向 failed / cancelled / 过期 run 的 active 指针（run 行保留作审计）。
 *
 * CAS 守卫（事务内）：
 *  - 路径 activeGenerationRunId 仍等于调用方读到的 expectedActiveRunId；
 *  - 指针非空时，该 run 仍属于本路径、phase=stageDesign，且确实是 failed/cancelled/stale；
 *  - 写路径行时带 where activeGenerationRunId：被新 run 接管则 count=0 → false。
 * 返回 false 表示状态已被并发改变（调用方不得宣称 accepted）。
 */
export async function reconcileMootProgressiveStageDesignFailure(
  pathId: string,
  expectedActiveRunId: string | null
): Promise<boolean> {
  const now = new Date();
  return withTransaction(async (tx) => {
    const path = await tx.learning_paths.findUnique({
      where: { id: pathId },
      select: { id: true, activeGenerationRunId: true, aiPromptTemplate: true }
    });
    if (!path || path.activeGenerationRunId !== expectedActiveRunId) return false;

    if (expectedActiveRunId) {
      const run = await tx.path_generation_runs.findFirst({
        where: { id: expectedActiveRunId, learningPathId: pathId },
        select: { phase: true, status: true, leaseExpiresAt: true }
      });
      if (!run || run.phase !== 'stageDesign') return false;
      const releasable = run.status === 'failed'
        || run.status === 'cancelled'
        || isGenerationRunStale(run, now.getTime());
      if (!releasable) return false;
    }

    const template = parsePathPromptTemplate(path.aiPromptTemplate);
    const currentGeneration = template._generation && typeof template._generation === 'object'
      ? template._generation as Record<string, unknown>
      : {};
    if (!expectedActiveRunId && currentGeneration.stageDesign === 'succeeded') return false;

    const updated = await tx.learning_paths.updateMany({
      where: { id: pathId, activeGenerationRunId: expectedActiveRunId },
      data: {
        activeGenerationRunId: null,
        aiPromptTemplate: JSON.stringify({
          ...template,
          _generation: {
            ...currentGeneration,
            stageDesign: 'succeeded',
            lastError: null,
            updatedAt: now.toISOString()
          }
        }),
        updatedAt: now
      }
    });
    return updated.count === 1;
  }, { label: 'learning.reconcileMootProgressiveStageDesign' });
}

export async function updatePathGenerationStatus(
  pathId: string,
  patch: PathGenerationStatusPatch,
  runId?: string,
  expectedRunStatus: 'processing' | 'failed' = 'processing'
): Promise<void> {
  try {
    await withTransaction(async (tx) => {
      if (runId) await assertGenerationRunFence(tx, pathId, runId, expectedRunStatus);
      const existing = await tx.learning_paths.findUnique({
        where: { id: pathId },
        select: { aiPromptTemplate: true }
      });
      if (!existing) return;

      const currentTemplate = parsePathPromptTemplate(existing.aiPromptTemplate);
      const currentGeneration = currentTemplate._generation && typeof currentTemplate._generation === 'object'
        ? currentTemplate._generation
        : {};

      await tx.learning_paths.update({
        where: { id: pathId },
        data: {
          aiPromptTemplate: JSON.stringify({
            ...currentTemplate,
            _generation: {
              ...currentGeneration,
              ...patch,
              updatedAt: patch.updatedAt || new Date().toISOString()
            }
          }),
          updatedAt: new Date()
        }
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'GENERATION_RUN_FENCED') throw error;
    logger.warn('更新路径生成状态失败', {
      pathId,
      patch,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

export async function recordPathGenerationStageLog(payload: PathGenerationLogPayload): Promise<void> {
  try {
    await telemetryPrisma.agent_call_logs.create({
      data: {
        id: `acl_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        agentId: 'path-agent',
        userId: payload.userId,
        sourceEntry: 'platform',
        input: JSON.stringify({
          phase: payload.phase,
          status: payload.status,
          pathId: payload.pathId || null,
          sourceConversationId: payload.sourceConversationId || null,
          triggerSource: payload.triggerSource || null,
          ...(payload.input || {})
        }),
        output: payload.output ? JSON.stringify(payload.output) : null,
        success: payload.status !== 'failed',
        durationMs: payload.durationMs || 0,
        error: payload.error || null,
        errorCode: payload.errorCode || null,
        calledAt: new Date(),
        metadata: JSON.stringify({
          eventType: 'path-generation-stage',
          executionLayer: 'flow-event',
          phase: payload.phase,
          status: payload.status,
          pathId: payload.pathId || null,
          sourceConversationId: payload.sourceConversationId || null,
          triggerSource: payload.triggerSource || null
        })
      }
    });
  } catch (error) {
    logger.warn('记录路径阶段日志失败', {
      phase: payload.phase,
      status: payload.status,
      pathId: payload.pathId,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}
