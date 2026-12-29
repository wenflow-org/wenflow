// 学习服务
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { enqueueBackgroundJob } from '../jobs/background-job.service';
import { captureBackgroundJobContext } from '../jobs/background-job.context';
import type { PathEnrichmentJobPayload } from '../jobs/handlers/learning-path.jobs';
import {
  applyProgressiveStageDesignRetryGate,
  claimExpiredGenerationRun,
  findProgressiveDesignTarget,
  isGenerationRunStale,
  isMootProgressiveStageDesignFailure,
  isProgressivePathTemplate,
  isStageDesignStale,
  resolveGenerationRetry,
  type PathGenerationRollbackSnapshotV1,
} from './path-generation-status';
import type { PathMutationKind, PathMutationScope } from './path-mutation-safety';

// 模块级类型 / 常量 / 纯工具函数已抽离到同目录下的 learning.types / learning.constants / learning.helpers
import {
  type CreateGoalData,
  type GeneratePathData,
  type PathReplanRequest,
  type ParsedPathGenerationStatus,
  type PathGenerationStatusPatch,
  type CompleteTaskData,
} from './learning.types';
import {
  STALE_GENERATING_PATH_MINUTES,
  ENRICHMENT_AUTO_RETRY_DELAYS_MINUTES,
  TERMINAL_STAGE_DESIGN_RETRY_CODES,
} from './learning.constants';
import {
  parsePathGenerationStatus,
  parsePathPromptTemplate,
} from './learning.helpers';
import {
  createAndClaimGenerationRun as createAndClaimGenerationRunImpl,
  reconcileMootProgressiveStageDesignFailure,
  restorePathAfterMutationConflict as restorePathAfterMutationConflictImpl,
  getActiveGenerationRun,
  updatePathGenerationStatus as updatePathGenerationStatusImpl,
} from './generation/run-lifecycle';
import {
  getNextEnrichmentRetryDelayMinutes,
  getEnrichmentRetryReferenceTime as getEnrichmentRetryReferenceTimeImpl,
  listEmptyMilestoneIds as listEmptyMilestoneIdsImpl,
  isAppendBlockedByInFlightGeneration,
  isTransientAutoRetryInfrastructureError,
} from './generation/retry-policy';
import { requestPathReplan, listPathReplanSnapshots, rollbackPathReplan } from './replan/path-replan.service';
import {
  getLearningPath,
  getPathGenerationLifecycle,
  getUserLearningPathOverview,
  getUserLearningPaths,
  getTaskDetail,
  getTaskById,
  getLearningStats,
} from './queries/path-views.queries';
import {
  createLearningGoal,
  getLearningGoals,
  updateLearningGoal,
  getTodaySchedule,
  planTodaySchedule,
} from './goals/goal-schedule.service';
import {
  generateLearningPath,
  claimPathCoreGeneration,
  markActiveGenerationFailed,
} from './generation/path-generation.core';
import { buildPreviousStageOutcome } from './generation/progressive-design';
import { ownerContextOverride } from './generation/owner-context';
import { enqueueCoreRecoveryJob } from './generation/core-recovery.jobs';
import { MANUAL_PATH_PROMPT_TEMPLATE } from './path-generation-gate';
import {
  markTaskInProgress,
  assertTaskReadyForLearning,
  deleteLearningPath,
  completeTask,
} from './tasks/task-completion.service';
import {
  updateLearningPathForUser,
  type UpdateLearningPathInput,
  type UpdatedLearningPathSummary,
} from './path-user-actions.service';

export { normalizePathHoursFromTasks } from './learning.helpers';

class LearningService {
  private createAndClaimGenerationRun(
    pathId: string,
    phase: 'core' | 'stageDesign',
    retryType: 'core' | 'stageDesign' | null = null,
    totalItems = 0,
    mutationKind?: PathMutationKind,
    expectedActiveGenerationRunId?: string | null,
    mutationScope: PathMutationScope = {}
  ): Promise<Awaited<ReturnType<typeof createAndClaimGenerationRunImpl>>> {
    return createAndClaimGenerationRunImpl(pathId, phase, retryType, totalItems, mutationKind, expectedActiveGenerationRunId, mutationScope);
  }

  private async updatePathGenerationStatus(
    pathId: string,
    patch: PathGenerationStatusPatch,
    runId?: string,
    expectedRunStatus: 'processing' | 'failed' = 'processing'
  ): Promise<void> {
    return updatePathGenerationStatusImpl(pathId, patch, runId, expectedRunStatus);
  }

  private getEnrichmentRetryReferenceTime(path: { updatedAt: Date }, generationStatus: ParsedPathGenerationStatus | null): number {
    return getEnrichmentRetryReferenceTimeImpl(path, generationStatus);
  }

  private async listEmptyMilestoneIds(pathId: string): Promise<string[]> {
    return listEmptyMilestoneIdsImpl(pathId);
  }

  private async restorePathAfterMutationConflict(
    pathId: string,
    runId: string,
    error: unknown,
    options: {
      runStatus?: 'cancelled' | 'failed';
      retryAllowed?: boolean;
      errorCode?: string;
    } = {}
  ): Promise<void> {
    return restorePathAfterMutationConflictImpl(pathId, runId, error, options);
  }

  /** 追加式补齐的目标阶段（无则空数组）：生成在途时返回空（避免与在途生成重复）。 */
  private async resolveAppendMilestoneIds(
    pathId: string,
    generationStatus: ParsedPathGenerationStatus | null,
    activeRun: Awaited<ReturnType<typeof getActiveGenerationRun>>,
    pathUpdatedAt: Date,
    progressive: boolean
  ): Promise<string[]> {
    if (isAppendBlockedByInFlightGeneration(generationStatus, activeRun, pathUpdatedAt)) return [];
    return this.limitEmptyMilestonesForProgressive(await this.listEmptyMilestoneIds(pathId), progressive);
  }

  /**
   * 渐进式设计下，冷启动/追加自愈只能补**最早一个**空阶段（stage N 完成后才设计 N+1）。
   * 2026-11-11 真机实证：PROGRESSIVE_STAGE_DESIGN=1 时 stage 2 本应留空，但首课启动窗口
   * 里 `retryPathEnrichment` 把所有空阶段一次性补齐，stage 2 在 stage 1 未完成时就被设计，
   * previousStageOutcome 无从注入，等于退回 eager 全量设计。
   */
  private async limitEmptyMilestonesForProgressive(emptyIds: string[], progressive: boolean): Promise<string[]> {
    if (!progressive || emptyIds.length <= 1) return emptyIds;
    const first = await prisma.milestones.findFirst({
      where: { id: { in: emptyIds } },
      orderBy: { stageNumber: 'asc' },
      select: { id: true }
    });
    return first ? [first.id] : [];
  }
  /**
   * 路径归属者是虚拟学习者 → 后台任务显式打 simulation 标。
   * 调度器/恢复循环发起的后台任务没有请求上下文可继承（capture 为空），
   * 不补标会让 VL 的 enrichment/recovery 出站调用落进 platform 通道，
   * 绕开虚拟学习者 RPM 限额（2026-10-01 RPM 改造实证）。实现见 generation/owner-context。
   */
  private ownerContextOverride(userId: string | undefined): Promise<Record<string, unknown>> {
    return ownerContextOverride(userId);
  }

  private async queuePathEnrichmentRetry(
    path: {
      id: string;
      userId: string;
      title?: string | null;
      name?: string | null;
      description?: string | null;
      subject?: string | null;
      deadline?: Date | null;
      deadlineText?: string | null;
      aiPromptTemplate?: string | null;
      activeGenerationRunId?: string | null;
    },
    generationStatus: ParsedPathGenerationStatus | null
  ): Promise<{ retryCount: number; runId: string }> {
    const retryCount = (generationStatus?.stageDesignRetryCount || 0) + 1;
    const retryAt = new Date().toISOString();
    const run = await this.createAndClaimGenerationRun(
      path.id,
      'stageDesign',
      'stageDesign',
      0,
      'replace-tasks',
      path.activeGenerationRunId
    );

    await this.updatePathGenerationStatus(path.id, {
      stageDesign: 'processing',
      lastError: null,
      stageDesignRetryCount: retryCount,
      lastStageDesignRetryAt: retryAt,
      updatedAt: retryAt
    }, run.id);

    const analysis = {
      // 模板按需单行读取（2026-10-04 性能批）：轮询扫描不再携带 aiPromptTemplate 大列，
      // 仅在真正触发重试/追加（罕见）时取最新模板——对象上的旧值一律忽略，避免记忆化陈旧。
      ...parsePathPromptTemplate(
        (await prisma.learning_paths.findUnique({
          where: { id: path.id },
          select: { aiPromptTemplate: true }
        }))?.aiPromptTemplate || null
      ),
      subject: path.subject || '综合'
    };

    const payload: PathEnrichmentJobPayload = {
      pathId: path.id,
      runId: run.id,
      data: {
        userId: path.userId,
        description: path.description || path.title || path.name || '个性化学习路径',
        subject: path.subject || undefined,
        deadline: path.deadline ? path.deadline.toISOString() : null,
        deadlineText: path.deadlineText || undefined,
        sourceConversationId: generationStatus?.sourceConversationId || undefined,
        generationRunId: run.id,
        userProfile: {}
      },
      analysis,
      context: captureBackgroundJobContext(await this.ownerContextOverride(path.userId))
    };
    // 幂等键 = 本次认领的 generation run：同一 run 只允许一条阶段设计任务；
    // 新的重试轮次会创建新的 run，因此不会被历史 dedupeKey 挡住。
    await enqueueBackgroundJob({
      jobType: 'learning.path.stage-enrichment-retry',
      dedupeKey: `learning.path.stage-enrichment-retry:${run.id}`,
      payload,
      maxAttempts: 5
    });

    return { retryCount, runId: run.id };
  }

  /**
   * 追加式补齐：仅对"零子任务"阶段生成任务（不删除、不覆盖既有任务）。
   *
   * 场景：`replace-tasks` 被路径变更保护拦下（路径已有已完成课堂证据）而阶段却为空的死局
   * （实测：3 条路径共 11 个零子任务里程碑）——**创建任务不构成"删除或覆盖"**，
   * 故走 `append-tasks` 契约（自带"必须限定到空白阶段"约束），合规且不丢任何证据。
   */
  private async queuePathEnrichmentAppend(
    path: {
      id: string; userId: string; subject?: string | null; description?: string | null;
      title?: string | null; name?: string | null; deadline?: Date | null; deadlineText?: string | null;
      aiPromptTemplate?: string | null; activeGenerationRunId?: string | null;
    },
    generationStatus: ParsedPathGenerationStatus | null,
    milestoneIds: string[],
    progressive: boolean
  ): Promise<{ retryCount: number; runId: string }> {
    // P0-2：追加式自愈（自动 60s 轮询与手动 retry 共用）入队时必须带上一阶段学习者信号。
    // 此前只有 stage-design-next 首次入队构造 previousStageOutcome，append 通道 options 漏传，
    // 导致 stage-enrichment 的 progressive 注入分支永远拿不到信号。渐进模式一次只补最早一个阶段，
    // 目标阶段的 stageNumber - 1 即上一阶段。
    let previousStageOutcome: Awaited<ReturnType<typeof buildPreviousStageOutcome>> = null;
    if (progressive && milestoneIds.length === 1) {
      const targetMilestone = await prisma.milestones.findUnique({
        where: { id: milestoneIds[0] },
        select: { stageNumber: true },
      });
      const targetStageNumber = Number(targetMilestone?.stageNumber);
      if (Number.isFinite(targetStageNumber) && targetStageNumber > 1) {
        previousStageOutcome = await buildPreviousStageOutcome(path.id, path.userId, targetStageNumber - 1);
      }
    }
    const appendCount = (generationStatus?.stageDesignAppendCount || 0) + 1;
    const retryAt = new Date().toISOString();
    const run = await this.createAndClaimGenerationRun(
      path.id,
      'stageDesign',
      'stageDesign',
      0,
      'append-tasks',
      path.activeGenerationRunId,
      { milestoneIds }
    );

    await this.updatePathGenerationStatus(path.id, {
      stageDesign: 'processing',
      lastError: null,
      // 独立预算：不占用 replace 的重试次数（replace 可能已被永久冲突耗尽）
      stageDesignAppendCount: appendCount,
      lastStageDesignRetryAt: retryAt,
      updatedAt: retryAt
    }, run.id);

    const analysis = {
      // 模板按需单行读取（2026-10-04 性能批）：轮询扫描不再携带 aiPromptTemplate 大列，
      // 仅在真正触发重试/追加（罕见）时取最新模板——对象上的旧值一律忽略，避免记忆化陈旧。
      ...parsePathPromptTemplate(
        (await prisma.learning_paths.findUnique({
          where: { id: path.id },
          select: { aiPromptTemplate: true }
        }))?.aiPromptTemplate || null
      ),
      subject: path.subject || '综合'
    };

    const payload: PathEnrichmentJobPayload = {
      pathId: path.id,
      runId: run.id,
      data: {
        userId: path.userId,
        description: path.description || path.title || path.name || '个性化学习路径',
        subject: path.subject || undefined,
        deadline: path.deadline ? path.deadline.toISOString() : null,
        deadlineText: path.deadlineText || undefined,
        sourceConversationId: generationStatus?.sourceConversationId || undefined,
        generationRunId: run.id,
        userProfile: {}
      },
      analysis,
      options: {
        appendOnly: true,
        // 2026-11-11 三次真机：append 分支此前只传 appendOnly，stage-enrichment 内部又按
        // listEmptyMilestoneIds 全量枚举 → 渐进模式下 stage 2 仍被一次性补齐。这里把调用方
        // 已算好的目标阶段传下去，渐进模式再打 progressive（设计输入带学习者信号）。
        restrictMilestoneIds: milestoneIds,
        ...(progressive ? { progressive: true } : {}),
        ...(previousStageOutcome ? { previousStageOutcome } : {}),
      },
      context: captureBackgroundJobContext(await this.ownerContextOverride(path.userId))
    };
    // 幂等键 = 本次认领的 generation run（追加轮次同样新建 run）：同一 run 不重复设计。
    await enqueueBackgroundJob({
      jobType: 'learning.path.stage-enrichment-append',
      dedupeKey: `learning.path.stage-enrichment-append:${run.id}`,
      payload,
      maxAttempts: 5
    });

    return { retryCount: appendCount, runId: run.id };
  }
  async recoverStaleGeneratingPaths(): Promise<number> {
    const now = new Date();
    const staleRuns = await prisma.path_generation_runs.findMany({
      where: {
        status: { in: ['queued', 'processing'] },
        OR: [
          { leaseExpiresAt: { lte: now } },
          { status: 'processing', leaseExpiresAt: null }
        ]
      },
      select: {
        id: true,
        learningPathId: true,
        phase: true,
        attempt: true,
        inputSnapshot: true,
        rollbackSnapshot: true,
        learningPath: { select: { activeGenerationRunId: true } }
      }
    });
    let recoveredRuns = 0;
    for (const run of staleRuns) {
      if (run.learningPath.activeGenerationRunId !== run.id) {
        await prisma.path_generation_runs.updateMany({
          where: { id: run.id, status: { in: ['queued', 'processing'] } },
          data: {
            status: 'cancelled',
            retryAllowed: false,
            leaseExpiresAt: now,
            finishedAt: now,
            errorCode: 'SUPERSEDED',
            errorMessage: '已由新的生成任务接管'
          }
        });
        continue;
      }
      let inputSnapshot: GeneratePathData | null = null;
      let rollbackSnapshot: PathGenerationRollbackSnapshotV1 | null = null;
      try {
        inputSnapshot = run.inputSnapshot ? JSON.parse(run.inputSnapshot) as GeneratePathData : null;
      } catch {
        inputSnapshot = null;
      }
      try {
        const parsed = run.rollbackSnapshot ? JSON.parse(run.rollbackSnapshot) : null;
        rollbackSnapshot = parsed?.version === 1 ? parsed as PathGenerationRollbackSnapshotV1 : null;
      } catch {
        rollbackSnapshot = null;
      }
      const restoreExistingCorePath = run.phase === 'core'
        && inputSnapshot?.createdPlaceholder !== true
        && rollbackSnapshot?.path.status !== 'generating'
        && rollbackSnapshot?.path.status !== 'failed'
        && rollbackSnapshot?.path.restoreStatus === true;
      const claimOutcome = await claimExpiredGenerationRun(prisma, {
        runId: run.id,
        pathId: run.learningPathId,
        expiredAt: now,
        restorePath: restoreExistingCorePath && rollbackSnapshot
          ? {
              status: rollbackSnapshot.path.status,
              aiPromptTemplate: rollbackSnapshot.path.aiPromptTemplate
            }
          : undefined
      });
      if (claimOutcome.claimed) {
        const pathStateChanged = claimOutcome.pathState?.status !== 'generating';
        const hasExistingContent = run.phase === 'core'
          && inputSnapshot?.createdPlaceholder !== true
          && (claimOutcome.pathState?.milestoneCount || 0) > 0;
        const unsafeExistingCoreState = run.phase === 'core'
          && inputSnapshot?.createdPlaceholder !== true
          && (!rollbackSnapshot || !claimOutcome.pathRestored)
          && hasExistingContent;
        const existingPathRestoreFailed = restoreExistingCorePath && !claimOutcome.pathRestored;
        const preserveCurrentPath = run.phase === 'core'
          && (pathStateChanged || unsafeExistingCoreState || existingPathRestoreFailed);

        if (!claimOutcome.pathRestored && !preserveCurrentPath) {
          await this.updatePathGenerationStatus(run.learningPathId, run.phase === 'stageDesign'
            ? { stageDesign: 'failed', lastError: 'GENERATION_LEASE_EXPIRED' }
            : { core: 'failed', lastError: 'GENERATION_LEASE_EXPIRED' }, run.id, 'failed');
        }
        if (run.phase === 'core' && !claimOutcome.pathRestored && !preserveCurrentPath) {
          await prisma.learning_paths.updateMany({
            where: {
              id: run.learningPathId,
              activeGenerationRunId: run.id,
              status: 'generating'
            },
            data: { status: 'failed', updatedAt: new Date() }
          });
        }
        recoveredRuns += 1;
        const canAutoReplace = run.phase === 'core'
          && inputSnapshot
          && run.attempt < 3
          && !pathStateChanged
          && !unsafeExistingCoreState
          && (inputSnapshot.createdPlaceholder === true || claimOutcome.pathRestored);
        if (canAutoReplace && inputSnapshot) {
          try {
            const replacement = await this.createAndClaimGenerationRun(
              run.learningPathId,
              'core',
              'core',
              0,
              undefined,
              run.id
            );
            const recoveredInput: GeneratePathData = {
              ...inputSnapshot,
              existingPathId: run.learningPathId,
              generationRunId: replacement.id,
              createdPlaceholder: inputSnapshot.createdPlaceholder,
              deadline: inputSnapshot.deadline ? new Date(inputSnapshot.deadline) : undefined
            };
            await enqueueCoreRecoveryJob({
              pathId: run.learningPathId,
              runId: replacement.id,
              data: recoveredInput,
              contextOverride: await this.ownerContextOverride(recoveredInput.userId),
            });
          } catch (error) {
            logger.warn('核心路径生成输入快照不可恢复', {
              pathId: run.learningPathId,
              runId: run.id,
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }
      }
    }

    const staleBefore = new Date(Date.now() - STALE_GENERATING_PATH_MINUTES * 60 * 1000);

    const stalePaths = await prisma.learning_paths.findMany({
      where: {
        status: 'generating',
        activeGenerationRunId: null,
        updatedAt: { lt: staleBefore }
      },
      select: { id: true }
    });

    const result = await prisma.learning_paths.updateMany({
      where: {
        status: 'generating',
        activeGenerationRunId: null,
        updatedAt: { lt: staleBefore }
      },
      data: {
        status: 'failed',
        updatedAt: new Date()
      }
    });

    if (result.count > 0) {
      logger.warn('发现并回收陈旧 generating 路径', {
        staleMinutes: STALE_GENERATING_PATH_MINUTES,
        recoveredCount: result.count
      });

      await Promise.all(stalePaths.map((path) => this.updatePathGenerationStatus(path.id, {
        core: 'failed',
        lastError: 'GENERATION_TIMEOUT_ORPHANED'
      })));
    }

    // #238：generating + activeGenerationRunId 非空、但该 run 已经终结（succeeded/cancelled/failed）
    // 的行此前永不命中任何回收规则（上面的孤儿规则要求 activeGenerationRunId 为空，租约规则
    // 只扫 queued/processing），于是一条被 stageDesign/replan 抢占过的路径会永久卡在
    // 「生成中」——开不了课，接口互相矛盾。这里按 run 的终态把 status 归一：
    //   · succeeded（阶段设计完成）→ active（任务已全部落库，路径可学）
    //   · cancelled（被接管后释放）→ 有里程碑则 active，空壳才落 failed
    //   · failed（上面租约分支对 stageDesign 只写 _generation、不碰 path.status：进程崩溃
    //     导致的租约过期同样会把行留在 generating）→ stageDesign 且已有里程碑则 active
    //     （与失败收尾「骨架仍可学」同口径），core 或空壳落 failed
    // 留 60s 宽限，避免与正在进行的事务收尾抢写。宽限读 **run 的 finishedAt** 而不是
    // path.updatedAt：上面租约分支的 updatePathGenerationStatus 刚落过 _generation（会把
    // path.updatedAt 顶到当前），用 path.updatedAt 判新鲜度会让刚被回收的 run 永远错过本规则。
    const settledGeneratingPaths = await prisma.learning_paths.findMany({
      where: {
        status: 'generating',
        activeGenerationRunId: { not: null },
        activeGenerationRun: { status: { in: ['succeeded', 'cancelled', 'failed'] } }
      },
      select: {
        id: true,
        activeGenerationRun: { select: { id: true, status: true, phase: true, finishedAt: true } }
      }
    });

    let recoveredSettled = 0;
    for (const path of settledGeneratingPaths) {
      const settledRun = path.activeGenerationRun;
      if (!settledRun) continue;
      const settledAt = settledRun.finishedAt ? new Date(settledRun.finishedAt).getTime() : 0;
      if (Number.isFinite(settledAt) && settledAt > Date.now() - 60 * 1000) continue;
      const milestoneCount = await prisma.milestones.count({ where: { learningPathId: path.id } });
      // core = 主结构：它失败（含租约过期）就没有可学的骨架，落 failed——即便库里还留着
      // 上一轮的里程碑也不能谎称可学。其余情形沿用既有权重：成功，或有里程碑即 active
      //（stageDesign 失败只毁阶段任务，骨架路径仍可学，与失败收尾同口径）。
      const nextStatus = settledRun.status === 'failed' && settledRun.phase === 'core'
        ? 'failed'
        : (settledRun.status === 'succeeded' || milestoneCount > 0 ? 'active' : 'failed');
      const updated = await prisma.learning_paths.updateMany({
        where: {
          id: path.id,
          status: 'generating',
          activeGenerationRunId: settledRun.id
        },
        data: { status: nextStatus, updatedAt: new Date() }
      });
      if (updated.count === 1) {
        recoveredSettled += 1;
        logger.warn('已按生成任务终态复位卡住的 generating 路径', {
          pathId: path.id,
          runId: settledRun.id,
          runStatus: settledRun.status,
          runPhase: settledRun.phase,
          nextStatus
        });
        if (nextStatus === 'failed') {
          await this.updatePathGenerationStatus(path.id, settledRun.phase === 'stageDesign'
            ? { stageDesign: 'failed', lastError: 'GENERATION_RUN_SETTLED_WITHOUT_CONTENT' }
            : { core: 'failed', lastError: 'GENERATION_RUN_SETTLED_WITHOUT_CONTENT' });
        }
      }
    }

    return recoveredRuns + result.count + recoveredSettled;
  }

  /**
   * 渐进式设计：只看**最早一个未完成阶段**。未来阶段为空是正常状态（stage N 完成后才设计
   * N+1），不得当成绩效/重试目标。返回 null=没有未完成阶段；needsDesign=false=当前阶段已有任务。
   *
   * 判据与 lifecycle 完全同源（findProgressiveDesignTarget）：milestone.status=completed 或
   * 任务全 completed 的阶段都算完成，避免两入口在「状态与任务完成不一致」时给出相反结论。
   */
  private async progressiveDesignTarget(pathId: string): Promise<{ id: string; needsDesign: boolean } | null> {
    const milestones = await prisma.milestones.findMany({
      where: { learningPathId: pathId, status: { not: 'completed' } },
      orderBy: { stageNumber: 'asc' },
      select: {
        id: true,
        stageNumber: true,
        status: true,
        subtasks: { select: { status: true } }
      }
    });
    const target = findProgressiveDesignTarget(milestones);
    if (!target) return null;
    return { id: target.milestone.id, needsDesign: target.needsDesign };
  }

  /**
   * 单路径自动重试判定与排队（全量测试报告 #52：逐路径独立执行——单条路径的瞬时 DB 故障
   * 不再拖垮整轮轮询；瞬时故障不消耗重试预算、不推进退避档位）。
   * 返回 true=本轮确实发起了重试。
   */
  private async retryOnePreparedPath(path: {
    id: string;
    status: string;
    userId: string;
    title?: string | null;
    name?: string | null;
    description?: string | null;
    subject?: string | null;
    deadline?: Date | null;
    deadlineText?: string | null;
    aiPromptTemplate?: string | null;
    activeGenerationRunId?: string | null;
    updatedAt: Date;
  }): Promise<boolean> {
    const templateText = await this.getPathTemplateMemoized(path.id, path.updatedAt);
    const generationStatus = parsePathGenerationStatus(templateText);
    const progressive = isProgressivePathTemplate(templateText);
    let progressiveTargetId: string | null = null;
    if (progressive) {
      const target = await this.progressiveDesignTarget(path.id);
      // 当前阶段已有任务或路径已完成 → 不是阶段设计失败；未来阶段留空是渐进语义
      if (!target || !target.needsDesign) return false;
      progressiveTargetId = target.id;
    }
    const activeRun = await getActiveGenerationRun(path.id, path.activeGenerationRunId);
    const retry = resolveGenerationRetry(path.status, generationStatus, activeRun, path.updatedAt);
    const canReplace = retry.allowed && retry.retryType === 'stageDesign';
    const replaceBudgetLeft = (generationStatus?.stageDesignRetryCount || 0) < ENRICHMENT_AUTO_RETRY_DELAYS_MINUTES.length;
    const useReplace = !progressiveTargetId && canReplace && replaceBudgetLeft;

    // 追加式自愈（两个入口）：
    //  ① replace 不可用（既非 failed 也非 stale）；或
    //  ② replace 预算已被耗尽（典型：被课堂证据永久冲突反复顶满）
    // 只要仍有"空白阶段"就改走追加通道（只创建、不删除，不会与证据冲突）。
    // 生成在途时一律不追加（resolveAppendMilestoneIds 内已判，避免与在途生成重复）。
    let appendMilestoneIds: string[] = [];
    if (!useReplace) {
      // 生成在途一律不追加，渐进目标也不例外。progressiveTarget 只回答「该设计哪个阶段」，
      // 不回答「现在能不能设计」：此前渐进分支绕开了 resolveAppendMilestoneIds 的在途判定，
      // 60s 轮询会把正在跑的 stageDesign run 顶成 SUPERSEDED（2026-11-21 实测：首阶段设计
      // 心跳正常、completedItems 已到 1/1，收尾前被轮询新建的 run 顶掉，已完成阶段项作废、
      // 整个阶段从头重设计，路径创建期平白多花一轮）。在途口径与 retryPathEnrichment 的
      // generationInFlight / 通用追加通道同源（run 活跃未过期 / stageDesign processing 未 stale）。
      if (isAppendBlockedByInFlightGeneration(generationStatus, activeRun, path.updatedAt)) return false;
      appendMilestoneIds = progressiveTargetId
        ? [progressiveTargetId]
        : await this.resolveAppendMilestoneIds(path.id, generationStatus, activeRun, path.updatedAt, progressive);
      if (appendMilestoneIds.length === 0) return false;
    }

    const retryCount = useReplace
      ? (generationStatus?.stageDesignRetryCount || 0)
      : (generationStatus?.stageDesignAppendCount || 0);
    if (retryCount >= ENRICHMENT_AUTO_RETRY_DELAYS_MINUTES.length) {
      return false;
    }

    const retryReferenceTime = this.getEnrichmentRetryReferenceTime(path, generationStatus);
    const requiredDelayMs = getNextEnrichmentRetryDelayMinutes(retryCount) * 60 * 1000;
    if (Date.now() - retryReferenceTime < requiredDelayMs) {
      return false;
    }

    try {
      if (useReplace) {
        await this.queuePathEnrichmentRetry(path, generationStatus);
      } else {
        await this.queuePathEnrichmentAppend(path, generationStatus, appendMilestoneIds, progressive);
      }
      return true;
    } catch (error) {
      const rawCode = (error as { code?: unknown })?.code;
      const errorCode = typeof rawCode === 'string' ? rawCode : '';
      // P4：失败也必须把重试计数落库。原实现只在 queuePathEnrichmentRetry 成功、
      // 且预检通过之后才自增计数（createAndClaimGenerationRun 的 guard 在计数写入之前），
      // 预检一抛错计数就停在 0，于是每分钟按「第 1 次、延迟 1 分钟」无限重试。
      // 对不可自愈的路径变更冲突直接把次数顶到上限，终止自动重试
      //（replace 顶满后，下一次轮询会自动改用追加通道，见上）。
      // 瞬时基础设施故障（P1008 SQLite 查询超时 / busy 等，报告 #52 实测 07:48:38 卡点）：
      // 排队压根没成功，重试没真正发出——不消费预算、不推进退避档位，参照时间保持原值，
      // 下一轮轮询（60s）按原档位原地重试。
      const transient = isTransientAutoRetryInfrastructureError(error);
      const terminal = TERMINAL_STAGE_DESIGN_RETRY_CODES.has(errorCode);
      const nextRetryCount = transient
        ? retryCount
        : terminal
          ? ENRICHMENT_AUTO_RETRY_DELAYS_MINUTES.length
          : retryCount + 1;
      await this.updatePathGenerationStatus(path.id, {
        ...(transient
          ? {}
          : {
              ...(useReplace
                ? { stageDesignRetryCount: nextRetryCount }
                : { stageDesignAppendCount: nextRetryCount }),
              lastStageDesignRetryAt: new Date().toISOString()
            }),
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: transient
          ? (generationStatus?.updatedAt || new Date().toISOString())
          : new Date().toISOString()
      });
      logger.warn(transient ? '自动继续生成阶段任务失败（瞬时 DB 故障，预算与退避档位不消耗）' : '自动继续生成阶段任务失败', {
        pathId: path.id,
        retryCount: nextRetryCount,
        appendMode: !useReplace,
        terminal,
        transient,
        ...(errorCode ? { errorCode } : {}),
        error: error instanceof Error ? error.message : String(error)
      });
      return false;
    }
  }

  /** pathId → { updatedAt 戳, 模板文本 }：模板读取记忆化（2026-10-04 性能批）。
   *  updatedAt 是所有模板写入方的变更戳（updatePathGenerationStatus / kc-annotation /
   *  path-generation.core 场景写均落 updatedAt）；戳一致即模板未变，直接复用。 */
  private pathTemplateMemo = new Map<string, { stampMs: number; template: string | null }>();

  private async getPathTemplateMemoized(pathId: string, updatedAt: Date): Promise<string | null> {
    const stampMs = new Date(updatedAt).getTime();
    const hit = this.pathTemplateMemo.get(pathId);
    if (hit && hit.stampMs === stampMs) return hit.template;
    const row = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      select: { aiPromptTemplate: true }
    });
    const template = row?.aiPromptTemplate ?? null;
    this.pathTemplateMemo.set(pathId, { stampMs, template });
    return template;
  }

  async retryEligibleFailedPathPreparations(): Promise<number> {
    const candidatePaths = await prisma.learning_paths.findMany({
      where: {
        status: 'active',
        aiGenerated: true
      },
      select: {
        id: true,
        status: true,
        userId: true,
        title: true,
        name: true,
        description: true,
        subject: true,
        deadline: true,
        deadlineText: true,
        // 不含 aiPromptTemplate（2026-10-04 性能批）：833 条 active 路径 × ~150KB 模板
        // = 125MB/轮，60s 一次且 3001/3010 两进程各跑——改由 getPathTemplateMemoized
        // 按 (id, updatedAt) 记忆化按需读取（常态只剩变更行单行读）
        activeGenerationRunId: true,
        updatedAt: true
      },
      orderBy: { updatedAt: 'desc' }
    });

    let retriedCount = 0;
    const seenIds = new Set<string>();

    for (const path of candidatePaths) {
      seenIds.add(path.id);
      try {
        if (await this.retryOnePreparedPath(path)) {
          retriedCount += 1;
        }
      } catch (error) {
        // 单路径处理失败（P1008 查询超时等）不再拖垮整轮轮询（报告 #52）：跳过本路径，其余继续
        logger.warn('自动重试轮询：单路径处理失败，跳过本路径', {
          pathId: path.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    // 记忆表裁剪：只保留本轮仍在 active 集合中的路径（防无界增长）
    for (const memoId of [...this.pathTemplateMemo.keys()]) {
      if (!seenIds.has(memoId)) this.pathTemplateMemo.delete(memoId);
    }

    if (retriedCount > 0) {
      logger.info('已触发阶段任务自动继续生成', { retriedCount });
    }

    return retriedCount;
  }
  async createLearningPath(data: {
    userId: string;
    name: string;
    title?: string;
    description?: string;
  }) {
    try {
      const learningPath = await prisma.learning_paths.create({
        data: {
          id: `lp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          userId: data.userId,
          name: data.name,
          title: data.title || data.name,
          description: data.description || '',
          // 手工建的路径没有任何 goal 层输入，显式标记「无 goal 判定」（#227）。
          // 此前留 aiPromptTemplate=null，而「旧数据（可能是 goal 链产物）也常是 null」，
          // 一个空值同时表示两件事：重建闸门与人工复核都无从区分。
          aiPromptTemplate: MANUAL_PATH_PROMPT_TEMPLATE,
          updatedAt: new Date()
        }
      });

      logger.info(`学习路径创建：${learningPath.id}`);

      return learningPath;
    } catch (error) {
      logger.error('创建学习路径失败:', error);
      throw error;
    }
  }

  // 使用 AI 生成学习路径 (阶段化设计)
  async generateLearningPath(data: GeneratePathData) {
    return generateLearningPath(data);
  }

  async retryPathEnrichment(pathId: string, userId: string) {
    const path = await prisma.learning_paths.findUnique({
      where: { id: pathId }
    });

    if (!path) {
      throw new Error('学习路径不存在');
    }

    if (path.userId !== userId) {
      throw new Error('无权访问此学习路径');
    }

    const generationStatus = parsePathGenerationStatus(path.aiPromptTemplate);
    const activeRun = await getActiveGenerationRun(path.id, path.activeGenerationRunId);
    const retry = resolveGenerationRetry(path.status, generationStatus, activeRun, path.updatedAt);

    // #238：闸门必须与 resolveGenerationRetry 用同一条判定。此前这里只看 path.status，
    // 于是「core 早已产出主结构、只是 status 被并发抢占停在 generating」的路径在
    // retry-allowed 的 stageDesign 重试上被判死（PATCH /retry 一路 500）。
    // 只对 generating 开这个口子：archived（管理员下线）/ failed 等仍是原语义，不放行。
    const staleGeneratingWithCoreDone = path.status === 'generating'
      && retry.allowed
      && retry.retryType === 'stageDesign';
    if (path.status !== 'active' && !staleGeneratingWithCoreDone) {
      throw new Error('学习路径主结构尚未完成，暂不能继续生成阶段任务');
    }

    // 渐进式设计：未来阶段为空是正常语义，不得触发 replace 全量设计；只看最早未完成阶段。
    const progressive = isProgressivePathTemplate(path.aiPromptTemplate);
    let progressiveTargetId: string | null = null;
    if (progressive) {
      const target = await this.progressiveDesignTarget(path.id);
      if (!target || !target.needsDesign) {
        // H-01：当前阶段已有任务（无待设计缺口）时，上一轮 stageDesign 的 failed / 租约过期
        // 只是针对未来阶段的历史失败。不能为它设计未来阶段（违反渐进语义），也不能永远 400：
        // 对账为 succeeded / 清 lastError / 释放失败 run 指针后返回 accepted，随后轮询即 ready。
        const progressiveFailureMoot = isMootProgressiveStageDesignFailure({
          progressive,
          needsDesign: target?.needsDesign === true,
          canStartLearning: path.status === 'active' && generationStatus?.core !== 'failed',
          generationStatus,
          activeRun,
          pathUpdatedAt: path.updatedAt,
        });
        if (progressiveFailureMoot) {
          const reconciled = await reconcileMootProgressiveStageDesignFailure(path.id, path.activeGenerationRunId ?? null);
          if (reconciled) {
            logger.info('渐进式路径无待设计缺口：已对账陈旧阶段设计失败', {
              pathId: path.id,
              runId: activeRun?.id ?? null,
            });
            return {
              accepted: true,
              retryType: 'stageDesign' as const,
              mode: 'reconciled' as const,
              retryCount: generationStatus?.stageDesignRetryCount || 0,
              runId: activeRun?.id ?? null,
            };
          }
          // 并发改变（例如新 run 已接管 / 另一请求刚完成对账）：不宣称 accepted。
          throw new Error('阶段任务仍在生成中，请稍后查看');
        }
        throw new Error('阶段任务已经准备完成，无需重试');
      }
      progressiveTargetId = target.id;
    }

    if (!progressiveTargetId && retry.allowed && retry.retryType === 'stageDesign') {
      const queued = await this.queuePathEnrichmentRetry(path, generationStatus);
      return {
        accepted: true,
        retryType: 'stageDesign' as const,
        mode: 'replace' as const,
        retryCount: queued.retryCount,
        runId: queued.runId
      };
    }

    // 标准 replace-tasks 不可用（典型：路径已有课堂证据被保护，删除/覆盖被拒）时，
    // 若仍存在"空白阶段"，用**追加式**补齐（只创建、不删除 → 合规且不丢证据）。
    // 注意：生成仍在进行中（且未超时）时不得追加，否则与在途生成重复。
    const generationInFlight = (activeRun != null
        && (activeRun.status === 'queued' || activeRun.status === 'processing')
        && !isGenerationRunStale(activeRun))
      || (generationStatus?.stageDesign === 'processing'
        && !isStageDesignStale(generationStatus, path.updatedAt));
    if (!generationInFlight) {
      const emptyMilestoneIds = await this.limitEmptyMilestonesForProgressive(
        await this.listEmptyMilestoneIds(path.id),
        progressive
      );
      if (emptyMilestoneIds.length > 0) {
        const queued = await this.queuePathEnrichmentAppend(path, generationStatus, emptyMilestoneIds, progressive);
        return {
          accepted: true,
          retryType: 'stageDesign' as const,
          mode: 'append' as const,
          retryCount: queued.retryCount,
          runId: queued.runId,
          emptyMilestoneCount: emptyMilestoneIds.length
        };
      }
    }

    throw new Error(activeRun?.status === 'succeeded' || generationStatus?.stageDesign === 'succeeded'
      ? '阶段任务已经准备完成，无需重试'
      : '阶段任务仍在生成中，请稍后查看');
  }

  async getPathGenerationRetry(pathId: string, userId: string) {
    const path = await prisma.learning_paths.findUnique({ where: { id: pathId } });
    if (!path) throw new Error('学习路径不存在');
    if (path.userId !== userId) throw new Error('无权访问此学习路径');

    const generationStatus = parsePathGenerationStatus(path.aiPromptTemplate);
    const activeRun = await getActiveGenerationRun(path.id, path.activeGenerationRunId);
    // #241：同一状态必须给出同一判定。此前只看 run.status=succeeded 就判「已完成」，
    // 于是「重建后 active 但全路径零任务」在 PATCH /retry 回 400、POST /retry-stage-design
    // 却能追加补齐（200）——两个入口对同一次用户操作给出相反答案。
    // 零任务阶段是「未完成」，不是「已完成」：retryAllowed 必须为真，且由 retryPathEnrichment
    // 走 append-tasks 自愈（只创建、不覆盖，不会与课堂证据冲突）。
    // P1-3②：渐进式「需要设计」只看最早未完成阶段是否为 0 任务（与 retryPathEnrichment 的
    // progressiveDesignTarget 同口径），不再把「后续阶段尚未设计」的任意空里程碑当 incomplete，
    // 否则健康路径会 allowed:true → 调 retryPathEnrichment 立刻 400。
    // 与 lifecycle 共用同一路径级判定（模板 `_generation.progressive` 优先，缺省回落见 helper），
    // 不再直接读全局开关——否则「全局 ON + 旧 eager 模板」时两入口结论相反。
    const progressive = isProgressivePathTemplate(path.aiPromptTemplate);
    const progressiveTarget = progressive ? await this.progressiveDesignTarget(path.id) : null;
    const progressiveNeedsDesign = progressiveTarget?.needsDesign === true;
    const emptyMilestoneIds = progressive ? [] : await this.listEmptyMilestoneIds(path.id);
    const decision = resolveGenerationRetry(
      path.status,
      generationStatus,
      activeRun,
      path.updatedAt,
      Date.now(),
      progressive ? progressiveNeedsDesign : emptyMilestoneIds.length > 0
    );
    // 渐进式没有待设计目标时（当前阶段已有任务/全部完成），不对外报 stageDesign 可重试；
    // 否则 PATCH /retry 会先放行再被 retryPathEnrichment 抛「阶段任务已经准备完成」→ 400。
    // H-01 例外：确有 failed/stale 的阶段设计失败且无在途设计 → 允许重试去「对账」，
    // 否则红色失败态与两个重试入口会不一致（POST 对账 200、PATCH 却 400）。
    const progressiveFailureMoot = isMootProgressiveStageDesignFailure({
      progressive,
      needsDesign: progressiveNeedsDesign,
      canStartLearning: path.status === 'active' && generationStatus?.core !== 'failed',
      generationStatus,
      activeRun,
      pathUpdatedAt: path.updatedAt,
    });
    const effectiveDecision = applyProgressiveStageDesignRetryGate(
      decision,
      progressive,
      progressiveNeedsDesign,
      progressiveFailureMoot
    );
    return {
      ...effectiveDecision,
      expectedActiveGenerationRunId: path.activeGenerationRunId
    };
  }

  async claimPathCoreGeneration(
    pathId: string,
    expectedActiveGenerationRunId?: string | null,
    options: { allowCompleted?: boolean; inputSnapshot?: Partial<GeneratePathData> } = {}
  ): Promise<string> {
    return claimPathCoreGeneration(pathId, expectedActiveGenerationRunId, options);
  }

  async markActiveGenerationFailed(pathId: string, error: unknown, runId?: string): Promise<void> {
    return markActiveGenerationFailed(pathId, error, runId);
  }

  // 预留：基于已学内容重调学习路径（默认 new_version）


  async markTaskInProgress(taskId: string, userId: string) {
    return markTaskInProgress(taskId, userId);
  }

  async assertTaskReadyForLearning(
    taskId: string,
    userId: string,
    options: { requireTaskIncomplete?: boolean; allowCompletedPath?: boolean } = {}
  ) {
    return assertTaskReadyForLearning(taskId, userId, options);
  }

  // 删除学习路径
  async deleteLearningPath(pathId: string, userId: string) {
    return deleteLearningPath(pathId, userId);
  }

  /** 用户级路径操作：重命名 / 置顶 / 归档（归属校验与状态边界见 path-user-actions.service） */
  async updateLearningPath(
    pathId: string,
    userId: string,
    input: UpdateLearningPathInput,
  ): Promise<UpdatedLearningPathSummary> {
    return updateLearningPathForUser(pathId, userId, input);
  }

  async requestPathReplan(data: PathReplanRequest) {
    return requestPathReplan(data);
  }

  /** 重排快照列表与回退（R8 选项 B：快照 + 一键回退） */
  async listPathReplanSnapshots(data: { pathId: string; userId: string }) {
    return listPathReplanSnapshots(data);
  }

  async rollbackPathReplan(data: { pathId: string; userId: string; snapshotId?: string | null }) {
    return rollbackPathReplan(data);
  }


  // 完成任务
  async completeTask(data: CompleteTaskData) {
    return completeTask(data);
  }

  async getLearningPath(pathId: string) {
    return getLearningPath(pathId);
  }

  async getPathGenerationLifecycle(pathId: string, userId: string) {
    return getPathGenerationLifecycle(pathId, userId);
  }

  async getUserLearningPaths(userId: string) {
    return getUserLearningPaths(userId);
  }

  async getUserLearningPathOverview(userId: string) {
    return getUserLearningPathOverview(userId);
  }

  async getTaskDetail(taskId: string, userId?: string) {
    return getTaskDetail(taskId, userId);
  }

  async getTaskById(taskId: string, userId?: string) {
    return getTaskById(taskId, userId);
  }

  async getLearningStats(userId: string) {
    return getLearningStats(userId);
  }

  async createLearningGoal(data: CreateGoalData) {
    return createLearningGoal(data);
  }

  async getLearningGoals(userId: string, status?: string) {
    return getLearningGoals(userId, status);
  }

  async updateLearningGoal(
    userId: string,
    goalId: string,
    data: {
      status?: 'active' | 'paused' | 'completed' | 'archived';
      pathId?: string | null;
      priority?: number;
      plannedMinutesPerDay?: number | null;
      cognitiveBandwidth?: string | null;
    }
  ) {
    return updateLearningGoal(userId, goalId, data);
  }

  async getTodaySchedule(userId: string) {
    return getTodaySchedule(userId);
  }

  async planTodaySchedule(userId: string, plan: Array<{ goalId: string; budgetMinutes: number; plannedTasks?: string[] }>) {
    return planTodaySchedule(userId, plan);
  }
}

export default new LearningService();
