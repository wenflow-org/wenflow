/**
 * 后台调度器与启动恢复装配（架构审计 §5 行动 #3：index.ts 拆分）
 *
 * 职责：
 * - 维护型调度器（日志保留 / 审计清理 / 会话回收 / 日期模拟）；
 * - 虚拟实验室启动恢复（自动驾驶僵尸态对账、短周期收敛、RPM 限流对齐）；
 * - outbox 事件消费（durable consumer 注册 + worker 启动）；
 * - 学习侧启动恢复与周期重试（generating 路径回收、失败准备重试轮询、首页引导回填）。
 */
import { logger } from '../utils/logger';
import learningService from '../services/learning/learning.service';
import { reconcileTaskCompletionMetric } from '../services/metrics/LearningMetricService';
import { startRpmLimitSync } from '../services/agents/rpm-limit-config.service';
import { dashboardGuidanceSnapshotService } from '../services/learner/DashboardGuidanceSnapshotService';
import { DurableEventConsumerRegistry } from '../events/consumer-registry';
import { DurableOutboxWorker } from '../events/outbox.worker';
import { handleLearnerEvent, LEARNER_EVENT_TYPES } from '../events/learner-event-consumer';
import { LESSON_ENRICHMENT_EVENT_TYPE } from '../events/lesson-enrichment-event';
import { PATH_QUALITY_REVIEW_EVENT_TYPE } from '../events/path-quality-review-event';
import { observePathQualityReview } from '../services/learning/generation/path-review-observer';
import { lessonKnowledgeEnrichmentConsumer } from '../services/learner/LessonKnowledgeEnrichmentConsumer';
import { reviewCompletedConsumer } from '../services/learner/ReviewCompletedConsumer';
import { learnerProfileService } from '../services/learner/LearnerProfileService';
import { learnerSnapshotRefreshService } from '../services/learner/LearnerSnapshotRefreshService';
import type { DurableEventType } from '../events/contracts';
import {
  registerVirtualLabBackgroundJobHandlers,
  runVirtualLabStartupRecovery as runVirtualLabStartupRecoveryEntry,
  startVirtualLabSchedulers,
} from '../modules/virtual-lab';
import { startDeadlinePaceScheduler } from '../services/learner/deadline-pace-scheduler';
import { auditCleanupService } from '../services/platform/audit-cleanup.service';
import { failInterruptedValidationRuns } from '../services/topic-pack/topic-pack-validation.service';
import { logRetentionService } from '../services/platform/log-retention.service';
import { ttlCleanupService } from '../services/platform/ttl-cleanup.service';
import {
  backgroundJobFollowupWorker,
  backgroundJobWorker,
} from '../services/jobs/background-job.worker';
import { registerLearningPathBackgroundJobHandlers } from '../services/jobs/handlers/learning-path.jobs';
import { registerTeachingMaterialBackgroundJobHandlers } from '../services/jobs/handlers/teaching-material.jobs';
import { registerFollowupBackgroundJobHandlers } from '../services/jobs/handlers/learner-followup.jobs';
import { installFollowupJobActions } from './followup-job-actions';
import { installLearningPathJobDependencies } from './learning-path-job-dependencies';
import { registerMaterialCollectionBackgroundJobHandlers } from '../coordinators/path.coordinator.materials';
import { registerPathGenerationBackgroundJobHandlers } from '../coordinators/path-generation.jobs';
import { registerCoreRecoveryBackgroundJobHandlers } from '../services/learning/generation/core-recovery.jobs';
import { registerDownstreamReplanBackgroundJobHandlers } from '../services/learning/replan/path-replan.service';
import { backgroundTaskTracker, runBackgroundTask } from '../services/jobs/background-task-tracker.service';
import {
  enqueueLessonPrepNextLessonJob,
  enqueueRetentionProbeScheduleJob,
  enqueueStoryChapterJob,
} from '../services/jobs/followup-tasks';
import { installTeachingFollowupEnqueue } from '../core/teaching-followup-enqueue';
import type { ApplicationLifecycle } from '../services/platform/application-lifecycle.service';
import type { AssertActive } from './seeds';

const ENRICHMENT_RETRY_POLL_INTERVAL_MS = 60 * 1000;

/** 维护型调度器：日志保留、审计清理、到期数据 TTL 清理、会话回收、日期模拟自动推进 */
export function startMaintenanceSchedulers(lifecycle: ApplicationLifecycle): void {
  logRetentionService.start(lifecycle);
  auditCleanupService.start(lifecycle);
  ttlCleanupService.start(lifecycle);
  // 重型任务队列（Phase 2.4）：先注册 handler，再启动 worker（无注册 handler 时不启定时器）
  registerLearningPathBackgroundJobHandlers();
  registerTeachingMaterialBackgroundJobHandlers();
  registerMaterialCollectionBackgroundJobHandlers();
  registerPathGenerationBackgroundJobHandlers();
  registerCoreRecoveryBackgroundJobHandlers();
  registerDownstreamReplanBackgroundJobHandlers();
  registerVirtualLabBackgroundJobHandlers();
  installLearningPathJobDependencies();
  // ai-teaching 收束后的课后跟进入队经 core 端口反转：教学域不直接 import jobs，
  // 由组合根在此注入三个 enqueue 实现（生产启动必经此处）。
  installTeachingFollowupEnqueue({
    enqueueRetentionProbeScheduleJob,
    enqueueLessonPrepNextLessonJob,
    enqueueStoryChapterJob,
  });
  installFollowupJobActions();
  registerFollowupBackgroundJobHandlers();
  // P1-8：队列 worker 不能在初始化前启动（Prompt seed/网关未就绪），改由 startOutboxWorker()
  // 在 initializeGateway 之后调 startBackgroundJobWorkers()。
  // 出站 RPM 限流配置对齐（平台全局 + 虚拟学习者专属两条通道）：平台级配置，始终启动
  startRpmLimitSync();
  // 虚拟实验室域（可选挂载）：ENABLE_VIRTUAL_LAB 关闭时不启动回收/日期模拟调度器
  startVirtualLabSchedulers(lifecycle);
  // deadline 落后评估（不访问状态页的学习者也要被判落后；只评估+去重通知，不自动重排）
  startDeadlinePaceScheduler();
}

/**
 * 虚拟实验室启动恢复（委托 modules/virtual-lab）：
 * - 进程重启后复位残留的 running/queued 僵尸态、清理残留租约与在途收据；
 * - 重启后立即做一次短周期收敛（仅虚拟会话）；
 * - 启动 autopilot 周期对账。
 * `ENABLE_VIRTUAL_LAB=false` 时入口内部直接跳过（零数据库写入）。
 * RPM 限流配置对齐属于平台级配置，已移到 startMaintenanceSchedulers 中始终启动。
 */
export async function runVirtualLabStartupRecovery(): Promise<void> {
  await runVirtualLabStartupRecoveryEntry();
  // 专题验课也是后台跑批：进程重启后 DB 里的 running 行没人收尾，
  // 不对账的话抽屉会永远显示「跑批中」。
  await failInterruptedValidationRuns().catch((err) => {
    logger.warn('[startup] 专题验课僵尸运行对账失败（不阻断启动）', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
}

/** 课后增强泳道拾取的事件类型（#144：与学习者线分开取数，不占主泳道的批处理时间） */
const ENRICHMENT_EVENT_TYPES: ReadonlySet<DurableEventType> = new Set([LESSON_ENRICHMENT_EVENT_TYPE]);

/**
 * 路径质量评审泳道（2026-11-21）：模型评审是 10s+ 级 LLM 调用，不能占住学习者有序泳道，
 * 也不能与课后增强互相排队。独立泳道只拾取 `path:quality-review`，并发执行。
 */
const PATH_REVIEW_EVENT_TYPES: ReadonlySet<DurableEventType> = new Set([PATH_QUALITY_REVIEW_EVENT_TYPE]);
const PATH_REVIEW_LANE_CONCURRENCY = 2;

/** 主泳道排除的后台 LLM 事件（两条独立泳道各自持有） */
const BACKGROUND_LLM_EVENT_TYPES: ReadonlySet<DurableEventType> = new Set([
  LESSON_ENRICHMENT_EVENT_TYPE,
  PATH_QUALITY_REVIEW_EVENT_TYPE,
]);

/**
 * 课后增强泳道的并发度（#144）。
 *
 * 一次增强是 10–20s 的 LLM 调用：串行时第 N 个收课的用户要等前面 N-1 次跑完（线性积压）。
 * 3 路并发足以让「并发收课」不再线性排队，同时不给上游 LLM 配额添压力。
 */
const ENRICHMENT_LANE_CONCURRENCY = 3;

/** outbox 事件消费：注册 durable consumers 并启动 worker（主泳道 + 课后增强泳道） */
export function startOutboxWorker(): DurableOutboxWorker {
  const durableConsumers = new DurableEventConsumerRegistry();
  durableConsumers.register(['task:completed'], reconcileTaskCompletionMetric);
  // 断链修复 P0-1：复习结果事件消费者（写 learner_evidence + memory_traces，幂等）
  durableConsumers.register(['review:completed'], async (event) => {
    await reviewCompletedConsumer.handle(event);
    // #157：复习结果此前只写证据/痕迹，不清画像缓存、不刷快照——复习带来的 trace 变化
    //（fragile/stable、FSRS 到期）要等下一次学习事件或被 5min 内存 / 10min 持久化投影
    // 缓存窗口放过才可见。这里与 learner 线（learner-event-consumer）对齐：清缓存 + 重算快照。
    // 会话所属路径随事件 payload 带出（warmup-writeback），旧事件无 pathId → 回落 global。
    if (event.userId) {
      learnerProfileService.clear(event.userId);
      // #176-2：与清画像缓存同源——快照缓存里是旧画像算出的结果，必须一起失效。
      learnerSnapshotRefreshService.invalidate(event.userId);
      const data = (event.data || {}) as { pathId?: string | null };
      await learnerSnapshotRefreshService.refresh({
        userId: event.userId,
        pathId: data.pathId || undefined,
        scope: data.pathId ? 'path' : 'global',
        lastEventId: event.id,
        lastEventAt: event.occurredAt,
      });
    }
  });
  durableConsumers.register(LEARNER_EVENT_TYPES, handleLearnerEvent);
  // #144：课后知识增强的 LLM 不在学习者线链路上——它由独立的增强事件驱动（见 events/lesson-enrichment-event.ts）
  durableConsumers.register([LESSON_ENRICHMENT_EVENT_TYPE], (event) =>
    lessonKnowledgeEnrichmentConsumer.handleEnrichmentEvent(event));

  // 路径质量评审（2026-11-21）：与 learner 线、课后增强都分开的独立泳道。
  durableConsumers.register([PATH_QUALITY_REVIEW_EVENT_TYPE], (event) => observePathQualityReview(event));

  // 主泳道：串行，保持批内同用户队头语义；排除后台 LLM 事件（增强/路径评审各有泳道，不抢同一行）
  const worker = new DurableOutboxWorker(durableConsumers, {
    excludeEventTypes: BACKGROUND_LLM_EVENT_TYPES,
  });
  // 增强泳道：只拾取增强事件，并发执行；唤醒由主泳道转发、关闭由主泳道一并停
  worker.attachSecondary(new DurableOutboxWorker(durableConsumers, {
    includeEventTypes: ENRICHMENT_EVENT_TYPES,
    concurrency: ENRICHMENT_LANE_CONCURRENCY,
    ownsWakeListener: false,
  }));
  // 路径评审泳道：只拾取 path:quality-review，并发执行；失败只影响评审状态，不影响路径
  worker.attachSecondary(new DurableOutboxWorker(durableConsumers, {
    includeEventTypes: PATH_REVIEW_EVENT_TYPES,
    concurrency: PATH_REVIEW_LANE_CONCURRENCY,
    ownsWakeListener: false,
  }));
  worker.start();
  // P1-8：startup-sequence 在 initializeGateway 之后才调用本函数；后台任务队列 worker
  // 同样必须在此启动（而不能在 startMaintenanceSchedulers 里提前 kick）。
  startBackgroundJobWorkers();
  return worker;
}

/** 学习侧启动恢复：回收因进程中断遗留的 generating 路径（quick-learn 已于 2026-10-18 下线） */
export async function runLearningStartupRecovery(assertActive: AssertActive): Promise<void> {
  // 回收因进程中断等原因遗留的 generating 路径
  await learningService.recoverStaleGeneratingPaths();
  assertActive();
}

/**
 * 持续自动重试仍在阶段任务生成失败中的路径。
 * 返回停止函数（清掉定时器），供优雅关闭时调用。
 */
export function startEnrichmentRetryLoop(): () => void {
  let enrichmentRetryInFlight: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (enrichmentRetryInFlight) return;
    const run = backgroundTaskTracker.track('learning.path.recovery-poll', async () => {
      // 两阶段互相隔离（全量测试报告 #52）：实测租约恢复的 P1008（SQLite 查询超时）会把
      // .then 链整段打断，同一 tick 的自动重试因此一次都没跑——而 DB 一忙正是最需要自愈时。
      await learningService.recoverStaleGeneratingPaths().catch((error) => {
        logger.warn('路径生成租约恢复失败（不阻断自动重试轮询）', {
          error: error instanceof Error ? error.message : String(error)
        });
      });
      await learningService.retryEligibleFailedPathPreparations().catch((error) => {
        logger.warn('路径阶段任务自动重试轮询失败', {
          error: error instanceof Error ? error.message : String(error)
        });
      });
    })
      .catch((error) => {
        logger.warn('路径生成租约恢复与自动重试轮询失败', {
          error: error instanceof Error ? error.message : String(error)
        });
      }).then(() => undefined).finally(() => {
        if (enrichmentRetryInFlight === run) enrichmentRetryInFlight = null;
      });
    enrichmentRetryInFlight = run;
    void run;
  }, ENRICHMENT_RETRY_POLL_INTERVAL_MS);
  timer.unref?.();

  return () => {
    clearInterval(timer);
    enrichmentRetryInFlight = null;
  };
}

/** 首页引导快照回填（后台任务，不阻塞启动） */
export function runDashboardGuidanceBackfill(): void {
  runBackgroundTask('dashboard-guidance.startup-backfill', async () => {
    const result = await dashboardGuidanceSnapshotService.backfillMissingForActiveUsers(200);
    logger.info('首页引导快照回填完成', result);
  });
}

/**
 * Token 成本缓存预热 + 周期刷新（2026-10-04 页面加载性能批）：延迟 90s 算一次默认口径进 5min TTL 缓存，
 * 此后每 4 分钟后台刷新（< 5min TTL）→ 成本分析页恒命中缓存，消除 TTL 边界上的重算停顿（实测冷算 9.7s）；
 * 失败静默（用户访问成本分析页时自然重算，口径/新鲜度约束不变）。
 * 2026-12-16：首次预热从 20s 错峰到 90s，与 overview 预热(25s)/冷读预热(65s) 分开，
 * 避免 SQLite 单连接下多个重算任务同时排队阻塞用户请求。
 */
export function runTokenCostCacheWarmup(): void {
  const refresh = (logFirst = false) => {
    runBackgroundTask('token-cost.cache-warmup', async () => {
      const { warmTokenCostCache } = await import('../routes/admin/token-cost');
      const data = await warmTokenCostCache();
      if (logFirst) logger.info('Token 成本缓存预热完成', { days: 7, tokens: data.totals.tokens });
    });
  };
  const timer = setTimeout(() => refresh(true), 90_000);
  timer.unref?.();
  const interval = setInterval(() => refresh(false), 4 * 60 * 1000);
  interval.unref?.();
}

/**
 * 总览统计缓存预热 + 周期刷新（2026-10-04 页面加载性能批）：
 * 延迟 25s 首次预热（避开启动高峰与日志保留清理的 IO 争抢），此后每 4 分钟后台刷新一次
 * （< 5min 主 TTL）→ 管理端每次进页/切页都命中缓存，重算成本移出用户请求路径；
 * 失败静默（后台任务记账），请求路径仍会按需重算，无功能依赖。
 */
export function runOverviewStatsCacheWarmup(): void {
  const refresh = () => {
    runBackgroundTask('overview.stats.cache-refresh', async () => {
      const { warmOverviewStatsCache } = await import('../routes/admin/platform');
      await warmOverviewStatsCache();
    });
  };
  const timer = setTimeout(refresh, 25_000);
  timer.unref?.();
  const interval = setInterval(refresh, 4 * 60 * 1000);
  interval.unref?.();
}

/**
 * 管理端页面冷读预热（一次性，延迟 30s 避开启动高峰）：
 * - 技能目录页统计（默认 7d + 可选 all）填进路由 5min 缓存；
 * - 执行日志默认视图的统计 + 两档行样本进进程内缓存，并由 60s 周期刷新保活
 *  （2026-10-04 性能批四段：页缓存被夜批写入持续冲刷，「焐热」不可靠；内存缓存才稳）；
 * - 学习状态页列表投影：按页面默认参数（limit 500 / 排除测试）走一次，
 *   把 60 分钟新鲜度窗内到期的 281 人投影分批重建挪到后台（冷首触实测 ~2s）。
 */
export function runAdminPageColdWarmup(): void {
  // 65s 错峰：避开 overview 预热（25s 起，冷算可达 20s+）与 token 成本预热（90s 起）。
  const timer = setTimeout(() => {
    runBackgroundTask('admin.pages.cold-warmup', async () => {
      const [{ warmSkillListStatsCache }, { warmExecLogsStatsCache }, { learnerSnapshotRefreshService }] = await Promise.all([
        import('../routes/admin/skills'),
        import('../routes/admin/platform'),
        import('../services/learner/LearnerSnapshotRefreshService'),
      ]);
      await warmSkillListStatsCache();
      await warmExecLogsStatsCache();
      await learnerSnapshotRefreshService.listForAdmin({ limit: 500 });
      logger.info('管理端页面冷读预热完成');
    });
  }, 65_000);
  timer.unref?.();

  // 执行日志默认视图缓存保活：120s force 刷新（读路径 SWR 兜底，条目 180s 才过期）；
  // 夜批争抢下重算可长达数秒，force+SWR 保证用户请求永不为重算等待。
  // 2026-12-16：60s→120s 降低后台重算占单连接的频率，仍早于 180s 过期留出重算窗口。
  const refresh = setInterval(() => {
    runBackgroundTask('admin.exec-logs.cache-refresh', async () => {
      const { refreshExecLogsCache } = await import('../routes/admin/platform');
      await refreshExecLogsCache();
    });
  }, 120_000);
  refresh.unref?.();
}

/**
 * 启动 durable 后台任务队列 worker（主泳道 + 课后跟进泳道）。
 * P1-8：调用点必须在 Prompt seed 与 initializeGateway 之后（startOutboxWorker 内），
 * 让重启积压任务能读到 ACTIVE prompt / 已水合的模型与网络配置。
 */
export function startBackgroundJobWorkers(): void {
  backgroundJobWorker.start();
  backgroundJobFollowupWorker.start();
}
