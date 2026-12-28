// 模拟协调器 - 学习记忆回写（自 simulation.coordinator.ts 抽离，行为保持不变；无 this，仅 prisma / memoryTraceService / learner-memory / executeSkill）
import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { memoryTraceService } from '../../../services/memory/memory-trace.service';
import {
  buildLearnerMemorySnapshot,
  deriveCuratedSelfState,
  recordCompletedArtifact,
  writeProfileConceptsAfterLesson,
  type LessonKnowledgePoint,
  type SelfReportedLearnerState,
} from '../../../modules/virtual-lab/learner-memory';
import { executeSkill, virtualLearnerMemoryCuratorDefinition } from '../../../skills';
import { safeJsonParse } from '../../../utils/safe-json';
import { parseStageResultsPayload, resolveTaskConceptName } from './simulation.helpers';
import { buildMemoryRecallHints, buildSimulatedRecallReviewEvent, type MemoryRecallHint } from '../../../modules/virtual-lab/memory-recall';
import { reviewCompletedConsumer } from '../../../services/learner/ReviewCompletedConsumer';
import type { SimulationMilestone, SimulationTask, VirtualSessionWithProfile } from '../../../modules/virtual-lab/vlab-types';

/**
 * 记忆引擎 M2：教学回合后按知识看板状态增量写 memory_traces。
 * best-effort——失败不阻断教学回合；修复「卡死任务期间 learner 状态零落库」。
 */
export function persistKnowledgeState(
  userId: string,
  knowledgePoints: Array<{ name: string; status: string; progress: number }>,
  sessionId: string | null = null,
): void {
  if (!userId || !Array.isArray(knowledgePoints) || !knowledgePoints.length) return;
  const outcomes = knowledgePoints
    .filter((kp) => kp && String(kp.name || '').trim())
    .map((kp) => ({
      name: String(kp.name).trim(),
      status: (['pending', 'learning', 'mastered', 'review'].includes(kp.status)
        ? kp.status
        : 'learning') as 'pending' | 'learning' | 'mastered' | 'review',
      progress: Number.isFinite(Number(kp.progress)) ? Number(kp.progress) : 0,
    }));
  if (!outcomes.length) return;
  // B2 证据补齐（收尾批 C6）：VL 逐回合直写同样带 sessionId 落 session:outcome 证据
  memoryTraceService.recordSessionOutcome(userId, outcomes, 'derived', 'accurate', null, sessionId).catch((error) => {
    logger.warn('[simulation-coordinator] 教学回合记忆痕迹回写失败', {
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * 组装 assisted 模式的学习者记忆（learnerMemory 用）：已掌握/到期复习/易混淆 + 最近成果。
 */
export async function buildAssistedLearnerMemory(
  userId: string
): Promise<{
  mastered: string[];
  dueReview: string[];
  struggling: string[];
  recentCompleted: string[];
  recentDetails: Array<{
    title: string;
    deliverable: string | null;
    memoryDelta: string | null;
    selfCalibration: string | null;
    mastered: string[];
    struggling: string[];
  }>;
} | null> {
  const memory = await buildLearnerMemorySnapshot(userId, { limit: 8 }).catch(() => null);
  if (!memory) return null;
  return {
    mastered: memory.mastered.map((item) => item.name),
    dueReview: memory.dueReview.map((item) => item.name),
    struggling: memory.struggling.map((item) => item.name),
    recentCompleted: memory.recentTaskTitles,
    // 外部审计 P1-7：只传标题会让跨课记忆退化成"我学过 XX"；把成果物/记忆增量
    // 一并带上，学习者才能自然说出"上次我把报价单压到一页宽"这类具体操作。
    recentDetails: memory.recentCompleted
      .filter((item) => !!item.title)
      .slice(0, 4)
      .map((item) => ({
        title: item.title,
        deliverable: item.deliverable || null,
        memoryDelta: item.memoryDelta || null,
        selfCalibration: item.selfCalibration || null,
        // 两个数组在类型上是可选的（来自落库的快照）：缺省按空数组，与同处其它字段的 `|| null` 兜底同口径
        mastered: (item.masteredEvidence || []).map((evidence) => evidence.name).slice(0, 4),
        struggling: (item.struggleConcepts || []).slice(0, 4),
      })),
  };
}

/**
 * 组装 assisted 模式的「概率化提取」提示（Q4）：对到期复习点按 (会话, 天, 概念) 做确定性提取判定。
 * 只读、不改状态；失败静默返回空（不影响教学）。
 */
export async function buildAssistedMemoryRecall(
  userId: string,
  sessionId: string,
  stepIndex: number
): Promise<MemoryRecallHint[]> {
  const memory = await buildLearnerMemorySnapshot(userId, { limit: 8 }).catch(() => null);
  if (!memory) return [];
  return buildMemoryRecallHints({
    memory,
    experimentRunSeed: sessionId,
    virtualLearnerId: userId,
    sessionId,
    stepIndex: Number.isFinite(stepIndex) ? stepIndex : 0,
  });
}

/**
 * 把本回合代码裁决的提取结果回写 FSRS（2026-11-19，P2 效度闭环）。
 * 与 review:completed 消费者同一条 canonical 路径（mastery/稳定性/dueAt/lapses 一起更新），
 * 幂等键 = (teachingSessionId, dayIndex)，跨天重抽才产生新事件。
 * best-effort：失败只留日志，不影响本轮教学。
 */
const recordedRecallEvents = new Set<string>();

export async function recordAssistedMemoryRecallOutcomes(input: {
  userId: string;
  teachingSessionId: string;
  pathId?: string | null;
  dayIndex: number;
  hints: MemoryRecallHint[];
  occurredAt: Date;
}): Promise<void> {
  const event = buildSimulatedRecallReviewEvent(input);
  if (!event) return;
  // 同一进程内同一 (session, day) 只处理一次：applyReview 在 inbox 去重前会做锚点解析，
  // 每个回合都重跑会带来无谓的 DB/概念解析开销；跨进程仍由 domain_event_inbox 兜底。
  if (recordedRecallEvents.has(event.id)) return;
  recordedRecallEvents.add(event.id);
  if (recordedRecallEvents.size > 500) {
    const oldest = recordedRecallEvents.values().next().value;
    if (oldest) recordedRecallEvents.delete(oldest);
  }
  try {
    await reviewCompletedConsumer.applyReview(event);
  } catch (error) {
    logger.warn('[simulation-coordinator] 提取四态回写 FSRS 失败（不影响本轮教学）', {
      userId: input.userId,
      teachingSessionId: input.teachingSessionId,
      dayIndex: input.dayIndex,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 组装 assisted 模式的 knowledgeSnapshot：**学习者页面可见的本节知识点看板**。
 *
 * 2026-11-21（黑盒边界审计）：只放「当前任务锚点 + 本课知识点」，不再混入画像的
 * mastered/dueReview/struggling。后者是长期记忆，走 learnerMemory；混进看板会让
 * 虚拟学习者的自评过度贴合教师后台判定，掩盖 memory-curate 想捕捉的认知偏差。
 */
export function buildAssistedKnowledgeSnapshot(
  currentTask: SimulationTask | null,
  currentMilestone: SimulationMilestone | null,
  lessonKnowledgePoints: Array<{ name: string; status: string; progress: number }> = []
): Array<{ name: string; status: string; progress: number }> {
  const anchor = resolveTaskConceptName(currentTask) || currentMilestone?.coreConceptId
    || currentTask?.title || currentMilestone?.title || '当前任务概念';
  const lessonItems = lessonKnowledgePoints.filter(
    (item) => item && typeof item.name === 'string' && item.name.trim()
  );
  // 本课看板 > 当前任务锚点：同名以本课对账结果为准（含判错降级后的 learning/40）。
  const deduped = new Map<string, { name: string; status: string; progress: number }>();
  const keyOf = (item: { name: string }) => String(item.name).trim().toLowerCase();
  deduped.set(keyOf({ name: String(anchor) }), { name: String(anchor), status: 'learning', progress: 40 });
  for (const item of lessonItems) deduped.set(keyOf(item), item);
  return Array.from(deduped.values()).slice(0, 8);
}

/**
 * assisted 模式任务结算后的记忆回写：画像概念（统一出口）+ 成果物登记。
 * best-effort——失败不阻断任务完成。
 */
export async function persistAssistedLearnerMemory(
  sessionId: string,
  session: VirtualSessionWithProfile,
  task: SimulationTask,
  /**
   * 本回合刚写库的最新 teaching state。session.stageResults 是读取时的旧快照，
   * 直接用它会让最后一次收束轮的 learnerState/latestLearnerFeedback/降级记录全部丢失
   * （检查点提交后立即结算时尤其明显）。
   */
  freshLearningState?: Record<string, unknown> | null
): Promise<void> {
  try {
    const stageResults = parseStageResultsPayload(session.stageResults);
    const learningState = (freshLearningState
      || stageResults.teaching
      || {}) as Record<string, unknown>;
    const teachingSessionId = typeof learningState.teachingSessionId === 'string' ? learningState.teachingSessionId : null;
    let knowledgePoints: LessonKnowledgePoint[] = [];
    if (teachingSessionId) {
      const teaching = await prisma.teaching_sessions.findUnique({ where: { id: teachingSessionId } }).catch(() => null);
      knowledgePoints = Array.isArray(teaching?.knowledgeState)
        ? (teaching.knowledgeState as LessonKnowledgePoint[]).filter(
            (kp) => kp && typeof kp.name === 'string' && kp.name.trim()
          )
        : [];
    }
    // 授课会话已解绑/读取失败时退回本课看板（随 learningState 传递的那一份），
    // 否则画像回写会静默丢掉整节课的掌握证据。
    if (knowledgePoints.length === 0 && Array.isArray(learningState.lessonKnowledgePoints)) {
      knowledgePoints = (learningState.lessonKnowledgePoints as LessonKnowledgePoint[]).filter(
        (kp) => kp && typeof kp.name === 'string' && kp.name.trim()
      );
    }
    // 内部提炼：用模拟器自述状态（assisted 的收束轮 learnerState + learnerFeedback）
    const learnerState = (learningState.learnerState && typeof learningState.learnerState === 'object'
      ? learningState.learnerState : {}) as Record<string, unknown>;
    const feedback = (learningState.latestLearnerFeedback && typeof learningState.latestLearnerFeedback === 'object'
      ? learningState.latestLearnerFeedback : {}) as Record<string, unknown>;
    const selfState: SelfReportedLearnerState | null = {
      // 概念名只认真实任务概念列（linkedConceptName/coreConcept；真正的知识点身份）。任务标题是动作句/整句目标，
      // 写进 knownConcepts 会把画像先验污染成"任务名列表"，判决器与受控错误都会误用。
      conceptName: resolveTaskConceptName(task),
      conceptualMastery: typeof learnerState.conceptualMastery === 'number' ? learnerState.conceptualMastery : null,
      taskUnderstanding: typeof learnerState.taskUnderstanding === 'number' ? learnerState.taskUnderstanding : null,
      proceduralMastery: typeof learnerState.proceduralMastery === 'number' ? learnerState.proceduralMastery : null,
      selfReportedTaskDone: typeof feedback.selfReportedTaskDone === 'boolean' ? feedback.selfReportedTaskDone : null,
      confidence: typeof feedback.confidence === 'number' ? feedback.confidence : null,
      wantsMoreHelp: typeof feedback.wantsMoreHelp === 'boolean' ? feedback.wantsMoreHelp : null,
      remainingBlockers: Array.isArray(feedback.remainingBlockers) ? feedback.remainingBlockers : null,
      wantsHint: typeof learnerState.wantsHint === 'boolean' ? learnerState.wantsHint : null,
    };
    // 记忆提炼 skill（LLM 主路径，失败走确定性 fallback）
    const curated = await runAssistedMemoryCurator(session, learningState, task);
    // P1-2：mastery 取 curator confidence（不再写死 0.85）；taskDone 尊重学习者原话
    const effectiveSelfState: SelfReportedLearnerState | null = curated
      ? deriveCuratedSelfState(selfState, {
          mastered: curated.masteredConcepts,
          struggle: curated.struggleConcepts,
          fallbackConcept: resolveTaskConceptName(task),
        })
      : selfState;
    await writeProfileConceptsAfterLesson(session.userId, knowledgePoints, {
      source: 'assisted',
      selfState: effectiveSelfState,
      curatedConcepts: curated
        ? { mastered: curated.masteredConcepts, struggling: curated.struggleConcepts.map((s) => s.name), transferEvidence: curated.transferEvidence }
        : null,
      // 判决降级（P1-6 收口）：把本课被判错降级的概念从画像 knownConcepts 移除，
      // 否则 union-only 回写会让降级只在"本课看板"生效，下一课又读回 mastered。
      downgraded: Array.isArray(learningState.lessonDowngradedConcepts)
        ? (learningState.lessonDowngradedConcepts as Array<{ name: string; from?: string; to?: string }>)
        : null,
    });
    await recordCompletedArtifact({
      userId: session.userId,
      taskId: task.id,
      taskTitle: task.title || '当前任务',
      artifactType: typeof task.taskType === 'string' ? task.taskType : null,
      deliverable: typeof task.acceptanceCriteria === 'string' ? task.acceptanceCriteria : null,
      knowledgePoints,
      selfState: effectiveSelfState,
      memoryDelta: curated?.memoryDelta || null,
      memoryCurated: curated ? {
        // P2-32：evidence/confidence/severity 随名单落库（不再只留 name）
        mastered: curated.masteredConcepts,
        struggling: curated.struggleConcepts,
        selfCalibration: curated.selfCalibration,
        selfCalibrationBias: curated.selfCalibrationBias,
      } : undefined,
      milestoneTitle: null,
    });
  } catch (error) {
    logger.warn('[simulation-coordinator] 虚拟学习者记忆回写失败（不影响任务完成）', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** assisted 的记忆提炼 skill 调用（LLM 主路径；失败返回 null 走 fallback） */
export async function runAssistedMemoryCurator(
  session: VirtualSessionWithProfile,
  learningState: Record<string, unknown>,
  task: SimulationTask
): Promise<{
  masteredConcepts: Array<{ name: string; evidence: string; confidence: number }>;
  struggleConcepts: Array<{ name: string; blocker: string; severity: string }>;
  selfCalibration: string;
  selfCalibrationBias: 'accurate' | 'overestimate' | 'underestimate' | 'unknown';
  memoryDelta: string;
  transferEvidence: import('../../../skills/simulation-memory-curate').TransferEvidence[];
} | null> {
  try {
    const profile = session.virtual_learner_profiles;
    if (!profile) return null;
    const persona = {
      ...safeJsonParse<Record<string, unknown>>(profile.profile, {}),
      learningGoal: profile.learningGoal,
    };
    // 从 conversationHistory 构建回合序列
    const history = Array.isArray(learningState.conversationHistory) ? learningState.conversationHistory : [];
    // P1-3：收束轮的 learnerState / latestLearnerFeedback 就在本函数作用域内（:126-129），
    // 挂到最后一轮 turnSequence——否则提示词规则 2/3/8 要求「从 learnerState/learnerFeedback 找证据」
    // 时输入里根本没有这些字段（592 条 payload 实测 0 在场），模型只能对幻影字段断言。
    const closingLearnerState = (learningState.learnerState && typeof learningState.learnerState === 'object'
      ? learningState.learnerState : {}) as Record<string, unknown>;
    const closingFeedback = (learningState.latestLearnerFeedback && typeof learningState.latestLearnerFeedback === 'object'
      ? learningState.latestLearnerFeedback : {}) as Record<string, unknown>;
    // 只取学习者自己的消息（外部审计 P1-6）：旧实现把 assistant/teacher 消息也当成
    // "学习者的 reply"送进提炼器，且把收束状态挂到窗口最后一条消息上——最后一条通常是
    // 老师的收尾话，等于用老师的嘴给学习者做自评。
    const window = history
      .filter((message: Record<string, unknown>) =>
        message?.role === 'user' || message?.role === 'learner')
      .slice(-24);
    // 空窗口（历史被裁剪/异常重置）直接走确定性 fallback：把空 turnSequence 交给 LLM
    // 只会让它凭空编造掌握证据，反而污染画像。
    if (window.length === 0) return null;
    // P2-32：assisted 链的 learningState.conversationHistory 上游已被 trimLearningConversationHistory
    // 截到 ≤6 条（simulation.helpers.ts 的 trimLearningConversationHistory），**没有绝对轮号可用**——这里的 turn 就是
    // 所提供窗口内的序号（从 1 起）。yaml 输入契约已声明该语义，模型不得当作跨课绝对轮次。
    const turnSequence = window.map((m: Record<string, unknown>, index: number) => {
      // 收束轮 = 学习者最后一条发言（不是窗口最后一条消息）
      const isClosingTurn = index === window.length - 1;
      return {
        turn: index + 1,
        reply: typeof m.content === 'string' ? m.content : '',
        learnerState: isClosingTurn ? {
          phaseFocus: typeof closingLearnerState.phaseFocus === 'string' ? closingLearnerState.phaseFocus : undefined,
          conceptualMastery: typeof closingLearnerState.conceptualMastery === 'number' ? closingLearnerState.conceptualMastery : undefined,
          taskUnderstanding: typeof closingLearnerState.taskUnderstanding === 'number' ? closingLearnerState.taskUnderstanding : undefined,
          wantsHint: typeof closingLearnerState.wantsHint === 'boolean' ? closingLearnerState.wantsHint : undefined,
        } : undefined,
        learnerFeedback: isClosingTurn ? {
          selfReportedTaskDone: typeof closingFeedback.selfReportedTaskDone === 'boolean' ? closingFeedback.selfReportedTaskDone : undefined,
          confidence: typeof closingFeedback.confidence === 'number' ? closingFeedback.confidence : undefined,
          wantsMoreHelp: typeof closingFeedback.wantsMoreHelp === 'boolean' ? closingFeedback.wantsMoreHelp : undefined,
          remainingBlockers: Array.isArray(closingFeedback.remainingBlockers) ? closingFeedback.remainingBlockers : undefined,
        } : undefined,
      };
    });
    const existing = await buildLearnerMemorySnapshot(session.userId, { limit: 30 }).catch(() => null);
    const result = await executeSkill(virtualLearnerMemoryCuratorDefinition, {
      persona,
      turnSequence,
      currentTask: {
        title: task.title || null,
        linkedConcept: resolveTaskConceptName(task),
        acceptanceCriteria: typeof task.acceptanceCriteria === 'string' ? task.acceptanceCriteria : null,
      },
      existingKnown: existing?.mastered.map((m) => m.name) || [],
      existingStruggle: existing?.struggling.map((m) => m.name) || [],
    });
    // P1-1：executeSkill 已解包（skills/index.ts 的 executeSkill 直接 return result.output），
    // 返回值就是 output 本身——不能再检查 result.success（恒 undefined → 恒 return null）。
    const output = result as Record<string, unknown> | null | undefined;
    if (!output || typeof output !== 'object') return null;
    return {
      masteredConcepts: Array.isArray(output.masteredConcepts) ? output.masteredConcepts : [],
      struggleConcepts: Array.isArray(output.struggleConcepts) ? output.struggleConcepts : [],
      transferEvidence: Array.isArray(output.transferEvidence) ? output.transferEvidence : [],
      selfCalibration: typeof output.selfCalibration === 'string' ? output.selfCalibration : '',
      selfCalibrationBias: output.selfCalibrationBias === 'accurate'
        || output.selfCalibrationBias === 'overestimate'
        || output.selfCalibrationBias === 'underestimate'
        || output.selfCalibrationBias === 'unknown'
        ? output.selfCalibrationBias
        : 'unknown',
      memoryDelta: typeof output.memoryDelta === 'string' ? output.memoryDelta : '',
    };
  } catch (error) {
    logger.warn('[simulation-coordinator] 记忆提炼 skill 调用失败，走确定性 fallback', {
      sessionId: session.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * 任务完成后回写画像字段：掌握的概念 → knownConcepts，仍在学/需复习 → struggleConcepts。
 * best-effort——失败不阻断；修复「画像字段整个学习过程不更新」。
 */
export async function persistProfileConcepts(sessionId: string, userId: string, knowledgePoints: Array<{ name: string; status: string }>): Promise<void> {
  if (!userId || !Array.isArray(knowledgePoints) || !knowledgePoints.length) return;
  try {
    const profile = await prisma.virtual_learner_profiles.findUnique({ where: { userId } });
    if (!profile) return;
    const mastered = new Set<string>();
    const struggling = new Set<string>();
    for (const kp of knowledgePoints) {
      const name = String(kp?.name || '').trim();
      if (!name) continue;
      if (kp.status === 'mastered') mastered.add(name);
      else if (kp.status === 'review' || kp.status === 'learning' || kp.status === 'pending') struggling.add(name);
    }
    const profileData = safeJsonParse<Record<string, unknown>>(profile.profile, {});
    const knownConcepts = [...new Set([...((profileData.knownConcepts || []) as unknown[]), ...mastered])];
    // D13（A/B 报告 2026-10-13）：knownConcepts 是 union-only（永不移除），但 struggle 此前只按
    // 「本轮 mastered」过滤——于是已在 known 里的概念（历史掌握/人设种子）若本轮不是 mastered，
    // 会同时留在 struggle，画像对同一概念自相矛盾。改为按完整 known 集合过滤，顺带自愈存量脏数据。
    const knownSet = new Set(knownConcepts.map((c) => String(c)));
    const struggleConcepts = [...new Set([...((profileData.struggleConcepts || []) as unknown[]), ...struggling])]
      .filter((c) => !knownSet.has(String(c)));
    if (knownConcepts.length || struggleConcepts.length) {
      await prisma.virtual_learner_profiles.update({
        where: { userId },
        data: {
          profile: JSON.stringify({
            ...profileData,
            knownConcepts,
            struggleConcepts,
          }),
          knownConcepts: JSON.stringify(knownConcepts),
          struggleConcepts: JSON.stringify(struggleConcepts),
          updatedAt: new Date(),
        },
      });
      logger.info('[simulation-coordinator] 画像概念字段已回写', {
        sessionId,
        userId,
        known: knownConcepts.length,
        struggle: struggleConcepts.length,
      });
    }
  } catch (error) {
    logger.warn('[simulation-coordinator] 画像字段回写失败', {
      sessionId,
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
