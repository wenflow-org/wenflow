import prisma from '../../config/database';
import { withTransaction } from '../../utils/with-transaction';
import type { DurableDomainEvent } from '../../events/contracts';
import { executeSkill } from '../../skills';
import { lessonKnowledgeEnricherDefinition, type LessonKnowledgeEnricherOutput } from '../../skills/profile-lesson-enrich';
import { mapOutboxRecord } from '../../events/outbox.repository';
import { LESSON_ENRICHMENT_EVENT_TYPE } from '../../events/lesson-enrichment-event';
import { learnerProfileService } from './LearnerProfileService';
import { learnerSnapshotRefreshService } from './LearnerSnapshotRefreshService';
import { projectWrapupForPrompt } from './wrapup-prompt-projection';
import { runKcPromotionForLesson } from './KcPromotionService';
import { logger } from '../../utils/logger';

const CONSUMER_ID = 'lesson-knowledge-enrichment-v1';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function asLessonKnowledgeEnricherOutput(value: unknown): LessonKnowledgeEnricherOutput | null {
  return value && typeof value === 'object' ? (value as LessonKnowledgeEnricherOutput) : null;
}

export class LessonKnowledgeEnrichmentConsumer {
  /**
   * 独立增强事件入口（#144）：`lesson:knowledge-enrichment` 只带源事件 id，这里回查源
   * `lesson:completed` 行（published 后行仍在）再执行增强。
   *
   * 为什么回查而不是复制 payload：源 payload（wrapup / 对话上下文）数十 KB，复制一份到增强行
   * 无意义；且源行不会在本行消费前被清理（虚拟账号清理按 userId 整批删，两行同时消失）。
   */
  async handleEnrichmentEvent(event: DurableDomainEvent): Promise<void> {
    if (event.type !== LESSON_ENRICHMENT_EVENT_TYPE) return;
    const enrichmentData = asRecord(event.data);
    const rawLessonEventId = enrichmentData?.lessonEventId;
    const lessonEventId = typeof rawLessonEventId === 'string' ? rawLessonEventId : undefined;
    if (!lessonEventId) {
      logger.warn('[lesson-knowledge-enrichment] 增强事件缺少源事件引用，跳过', { eventId: event.id });
      return;
    }
    const source = await prisma.domain_event_outbox.findUnique({ where: { id: lessonEventId } });
    if (!source) {
      // 源事件行已被清理（如虚拟账号清理）：没有可增强的对象，直接终结，不重试。
      logger.warn('[lesson-knowledge-enrichment] 源 lesson:completed 行不存在，跳过本课增强', {
        eventId: event.id,
        lessonEventId,
      });
      return;
    }

    const lessonEvent = mapOutboxRecord(source);
    await this.handle(lessonEvent);

    // 增强证据刚落库：立刻把增量推进画像。
    // 快路径（learner-event-consumer）刷新时增强证据还不存在，而它的 `lastEventId` 用的是源事件 id；
    // 这里用**增强事件自己的 id**（与源 id 不同）作 lastEventId，因此不会被 refresh 的
    // 「lastEventId 相同直接返回旧投影」短路掉——本课知识增量随增强落地即进入画像，
    // 不再等下一个学习事件或读路径 TTL（#146 的「画像持续落后一节课」）。
    const userId = lessonEvent.userId;
    if (!userId) return;
    const data = lessonEvent.data || {};
    const pathId = stringOrUndefined(data.pathId);
    const milestoneId = stringOrUndefined(data.milestoneId);
    const taskId = stringOrUndefined(data.taskId);
    learnerProfileService.clear(userId);
    // #176-2：增强证据刚落库，旧画像算出的快照缓存与画像缓存一起失效，随后立刻重算。
    learnerSnapshotRefreshService.invalidate(userId);
    await learnerSnapshotRefreshService.refresh({
      userId,
      pathId,
      milestoneId,
      taskId,
      scope: pathId ? (taskId ? 'teaching' : 'path') : 'global',
      lastEventId: event.id,
      lastEventAt: event.occurredAt,
    });
  }

  async handle(event: DurableDomainEvent): Promise<void> {
    if (event.type !== 'lesson:completed' || !event.userId) return;
    // 收窄后的 userId 落到局部常量：event.userId 的类型收窄进不了下方的事务回调
    const userId = event.userId;

    const receipt = await prisma.domain_event_inbox.findUnique({
      where: { consumerId_eventId: { consumerId: CONSUMER_ID, eventId: event.id } }
    });
    if (receipt) return;

    const data = event.data || {};
    const wrapupSource = asRecord(data.wrapup);
    const sessionStructure = asRecord(wrapupSource?.sessionStructure);
    const sessionStructureHistory = sessionStructure?.classroomEventHistory;
    const knowledgeState = Array.isArray(data.knowledgeState) ? data.knowledgeState : [];
    const visibleDialogueContext = Array.isArray(data.visibleDialogueContext) ? data.visibleDialogueContext : [];
    const classroomEventHistory = Array.isArray(data.classroomEventHistory)
      ? data.classroomEventHistory
      : Array.isArray(sessionStructureHistory)
        ? sessionStructureHistory
        : [];
    // 断链修复 P0-5：任务的可迁移目标（由 lesson:completed 事件携带）
    const transferGoal = typeof data.transferGoal === 'string' && data.transferGoal.trim()
      ? data.transferGoal.trim()
      : null;
    // 课堂契约报告（2026-11-19）：平台确定式产出，与 wrapup 冲突时优先——
    // missingKcs 是「本节未取得证据」的权威事实，增强侧据此把概念放进不稳定前置而不是按 wrapup 乐观判掌握。
    const lessonReport = data.lessonReport && typeof data.lessonReport === 'object'
      ? (data.lessonReport as Record<string, unknown>)
      : null;

    // 呈现层投影（B1）：wrapup 里的**执行信封元数据**（runtimeEnvelope/debug）对知识蒸馏无信息量，
    // 实测每次稳定 ~2.4–2.8KB（占单次 payload 的 10~30%），发前剔除。
    // 2026-11-08 全 skill 缓存调查：本 skill 的提示词只声明了 1 个契约键（transferGoal），
    // 载荷是 buildUserPayload=(payload)=>payload 恒等透传 → persistedWrapup 里 shadowDeterministic
    // （源码自述「不被任何消费方读取」）/closureAudit/extensionObservability/sources 等审计块
    // 全部原样发给模型。改为走共用投影（与 guidance 侧同一份清单，防漂移）。
    const { debug: _wrapupDebug, ...wrapupWithoutDebug } = (wrapupSource || {}) as Record<string, unknown>;
    const projectedWrapup = wrapupSource ? projectWrapupForPrompt(wrapupWithoutDebug) : null;
    // 全部键都被投影剔除时按「无 wrapup」处理（与改造前的 null 语义一致）
    const wrapupPayload = projectedWrapup && Object.keys(projectedWrapup).length > 0 ? projectedWrapup : null;

    // 单次 LLM 调用完成知识台账蒸馏 + 隐性概念抽取（原两个 skill 合并）
    // 隔离语义：enricher 失败 → 不写证据、不写 receipt → 抛错给 outbox worker
    // （指数退避重投，MAX_ATTEMPTS=8 后 dead）；证据 ID 固定 + receipt 与证据同事务 → 重投幂等安全。
    // 快照/投影链不受影响：enricher 未写证据仅少一层 enrichment，确定性基底照常；快照读路径自愈重建。
    const wrapupProgress = asRecord(wrapupSource?.progress);
    const pathId = stringOrNull(data.pathId);
    const milestoneId = stringOrNull(data.milestoneId);
    const taskId = stringOrNull(data.taskId);
    const sessionId = stringOrNull(data.sessionId);
    let enriched: LessonKnowledgeEnricherOutput | null = null;
    try {
      enriched = asLessonKnowledgeEnricherOutput(await executeSkill(lessonKnowledgeEnricherDefinition, {
        transferGoal,
        knowledgeState,
        knowledgeDelta: wrapupProgress
          ? {
              newlyMastered: wrapupProgress.newlyMastered || [],
              movedToReview: wrapupProgress.movedToReview || [],
              stillLearning: wrapupProgress.stillLearning || [],
              unchangedMastered: wrapupProgress.unchangedMastered || []
            }
          : null,
        wrapup: wrapupPayload,
        lessonReport,
        taskContext: { learningPathId: data.pathId, taskId: data.taskId },
        sessionEvidence: data.performance || null,
        visibleDialogueContext,
        classroomEventHistory,
      }));
    } catch (error) {
      logger.warn('[lesson-knowledge-enrichment] 课后知识增强失败，跳过本课证据写入（outbox 将退避重投）', {
        eventId: event.id,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    const sessionKnowledge = {
      conceptLedger: enriched?.conceptLedger || [],
      reusableFoundations: enriched?.reusableFoundations || [],
      blockedFoundations: enriched?.blockedFoundations || [],
      transferSignals: enriched?.transferSignals || [],
      // 知识状态自然语言摘要：供预测器（profile-learning-predict）与教学决策直接读取
      knowledgeStateSummary: typeof enriched?.knowledgeStateSummary === 'string' ? enriched.knowledgeStateSummary : '',
    };
    const dialogueKnowledge = {
      recurringConfusions: enriched?.recurringConfusions || [],
      transferSignals: enriched?.transferSignals || [],
    };

    await withTransaction(async (tx) => {
      const consumed = await tx.domain_event_inbox.findUnique({
        where: { consumerId_eventId: { consumerId: CONSUMER_ID, eventId: event.id } }
      });
      if (consumed) return;

      await tx.learner_evidence.createMany({
        data: [
          {
            id: `lev_${event.id}_session_knowledge_v1`,
            eventId: event.id,
            evidenceKey: 'lesson:session-knowledge-distiller:v1',
            userId: userId,
            pathId,
            milestoneId,
            taskId,
            sessionId,
            evidenceType: 'session-knowledge-distilled',
            payload: JSON.stringify(sessionKnowledge || {}),
            occurredAt: event.occurredAt
          },
          {
            id: `lev_${event.id}_dialogue_concepts_v1`,
            eventId: event.id,
            evidenceKey: 'lesson:dialogue-concept-extractor:v1',
            userId: userId,
            pathId,
            milestoneId,
            taskId,
            sessionId,
            evidenceType: 'dialogue-concepts-extracted',
            payload: JSON.stringify(dialogueKnowledge || {}),
            occurredAt: event.occurredAt
          }
        ]
      });
      await tx.domain_event_inbox.create({
        data: {
          id: `inbox_${CONSUMER_ID}_${event.id}`,
          consumerId: CONSUMER_ID,
          eventId: event.id
        }
      });
    }, { label: 'learner.lesson-knowledge-enrichment-consumer' });

    // 用户 KC 升格判定（2026-12-03）：独立于增强证据事务，失败 fail-closed、不回滚上面的证据。
    await runKcPromotionForLesson({
      userId: userId,
      pathId,
      sessionId,
      eventId: event.id,
      occurredAt: event.occurredAt,
    });
  }
}

export const lessonKnowledgeEnrichmentConsumer = new LessonKnowledgeEnrichmentConsumer();
