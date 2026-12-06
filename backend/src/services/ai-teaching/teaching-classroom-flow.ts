/**
 * 课堂教学阶段状态机与上下文构建（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：LearnStage 阶段集合与初值、端到端意图检测（detectEndIntent）、下一阶段决策
 * （determineNextStage）、课堂上下文组装（buildClassroomContext：路径背景/学习者状态/控制
 * 信号三路输入）、课堂事件与教学状态落库件（buildTeachingStateWithArtifacts）。
 * 自 AITeachingCoordinator 头部迁出，行为保持不变。
 */
import { simulatedNowOr } from '../../services/virtual-lab/simulation-clock-context';
import { learningStateService, type LearningStateMetrics } from '../learning/learning-state.service';
import { classifyLoad } from '../learning/learning-load-verdict';
import { SESSION_LSS_HIGH_THRESHOLD } from '../learning/session-evaluation-scale';
import type { TeachingSessionMessage, TeachingKnowledgePointState } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import { countEvidencedConfusions, resolveUnderstandingReading } from './checkpoint-shared';

/**
 * 教学阶段。
 *
 * **产出集合 = {opening, teaching, intervention, ready_to_close}**：
 * `classroomContext.stage.current` 的唯一推进来源是 `determineNextStage`；新课堂由
 * `initialClassroomStage()` 恒初始化为 `opening`。
 *
 * `checkpoint` / `wrapup` 保留在联合类型里，但它们**不是阶段值**：
 * - 检查点是**回合内控制对象**（`control.checkpoint` → `pendingCheckpoint`，只出现在回合内，
 *   见 README「检查点仅在回合内出现」），通过 `submitCheckpoint` + 代码裁决闭环；
 * - `wrapup` 是收尾语义（由 `ready_to_close` + `sessionArtifacts.endReason` 表达）。
 * 因此代码中 `stage === 'checkpoint' | 'wrapup'` 的分支均为**防御性**（兼容历史持久化值），当前不可达。
 */
export type LearnStage = 'opening' | 'teaching' | 'intervention' | 'checkpoint' | 'ready_to_close' | 'wrapup';

/** 新课堂初始阶段恒为 `opening`（开场定位）。旧实现写作 `openingMode ? 'opening' : 'opening'`（恒真三目），已收敛。 */
export function initialClassroomStage(): LearnStage {
  return 'opening';
}

function dedupeStringList(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.map((value) => typeof value === 'string' ? value.trim() : '').filter(Boolean)));
}

export function getLatestUserMessage(messages: TeachingSessionMessage[]): string {
  return [...messages].reverse().find((message) => message.role === 'user' && message.content?.trim())?.content || '';
}

export function buildPathBackgroundContext(context: TeachingScenarioContext) {
  return {
    pathPosition: {
      pathTitle: context.pathProgress.pathTitle,
      pathSummary: context.pathProgress.pathSummary,
      currentMilestoneTitle: context.pathProgress.currentMilestoneTitle,
      currentStageNumber: context.pathProgress.currentStageNumber,
      currentTaskOrder: context.pathProgress.currentTaskOrder,
      totalTasksInMilestone: context.pathProgress.totalTasksInMilestone,
    },
    entryState: context.entryState ?? null,
    // 学校体系锚（2026-09-30）：教材版本/考纲/在校进度。此前教学层拿不到——实测线代 64 回合、
    // 语文 25 回合对「同济版/统编版/新高考卷/统考」零引用，教师讲得再好也不知道「你的教材和你的考试」。
    // 空数据时为 null 值字段，提示词按缺失处理，课堂行为不变。
    schoolAnchor: context.schoolAnchor,
    taskIntent: {
      subject: context.subject,
      topic: context.topic,
      taskTitle: context.taskTitle,
      taskDescription: context.taskDescription,
      acceptanceCriteria: context.currentTaskContext.acceptanceCriteria,
      taskType: context.taskType,
      taskGoal: context.cognitiveFrame.targetRelation,
      milestoneIntent: context.cognitiveFrame.milestoneIntent,
      transferGoal: context.cognitiveFrame.transferGoal,
    },
    knowledgeBoundary: {
      primaryConcepts: context.taskKnowledgeScope.primaryConcepts,
      prerequisiteConcepts: context.taskKnowledgeScope.prerequisiteConcepts,
      learningObjectives: context.taskProfile.learningObjectives,
      coreConcept: context.taskProfile.coreConcept,
    },
    cognitiveFrame: context.cognitiveFrame,
    teachingGuidance: context.teachingStrategyGuidance,
  };
}

export function buildLearnerStateContext(
  context: TeachingScenarioContext,
  teachingState: Record<string, any> | null | undefined,
  latestAnalysis?: any,
) {
  const previous = teachingState?.learnerStateContext || {};
  const ktEstimate = latestAnalysis?.ktEstimate;
  const frustratedStreak = latestAnalysis?.emotionalState === 'frustrated'
    ? (previous.frustratedStreak ?? 0) + 1
    : 0;
  const selfAssessmentSignal = latestAnalysis?.selfAssessmentSignal ?? previous.selfAssessmentSignal ?? null;
  return {
    currentUnderstanding: latestAnalysis?.understanding ?? previous.currentUnderstanding ?? null,
    currentCognitiveLevel: latestAnalysis?.cognitiveLevel || previous.currentCognitiveLevel || null,
    currentConfusionPoints: latestAnalysis?.confusionPoints || previous.currentConfusionPoints || [],
    emotionalState: latestAnalysis?.emotionalState || previous.emotionalState || null,
    engagement: latestAnalysis?.engagement ?? previous.engagement ?? null,
    struggleDetected: previous.struggleDetected === true,
    frustratedStreak,
    selfAssessmentSignal,
    // θ−d 路由信号（回合级知识状态估计）：供 wrapup 证据消费与 session_load 聚合
    ...(ktEstimate ? { ktEstimate } : {}),
  };
}

export function extractTeachingStateMetrics(teachingState: Record<string, any> | null | undefined): LearningStateMetrics | null {
  return learningStateService.coerceMetrics(teachingState);
}

export function deriveTeachingRuntimeSignals(context: TeachingScenarioContext) {
  const lss = Number(context.learningState?.lss ?? 0);
  const ktl = Number(context.learningState?.ktl ?? 0);
  const lf = Number(context.learningState?.lf ?? 0);
  const lsb = Number(context.learningState?.lsb ?? 0);
  // 相对量判据（尺度无关）：疲劳由 ACWR 定、恢复由 form 定——绝对 `lf>=6` 在 PMC 日负荷口径下失效
  const verdict = classifyLoad({ ktl, lf });

  const recommendedPacing: 'slow' | 'moderate' | 'fast' = verdict.fatigueRisk === 'high' || lss >= SESSION_LSS_HIGH_THRESHOLD
    ? 'slow'
    : verdict.recovered && lss <= 4
      ? 'fast'
      : 'moderate';

  const recentTrend: 'improving' | 'stable' | 'declining' = verdict.fatigueRisk === 'high' || verdict.imbalanced
    ? 'declining'
    : verdict.recovered && lss <= 4
      ? 'improving'
      : 'stable';

  const confidenceLevel: 'confident' | 'moderate' | 'anxious' = verdict.imbalanced || verdict.fatigueRisk === 'high'
    ? 'anxious'
    : verdict.recovered && lss <= 4
      ? 'confident'
      : 'moderate';

  return {
    confidenceLevel,
    recentTrend,
    recommendedPacing,
  };
}

export function buildTeachingControlContext(
  stage: LearnStage,
  context: TeachingScenarioContext,
  learnerStateContext: Record<string, any>,
  sessionArtifacts: Record<string, any>,
) {
  const canTriggerPeer = stage === 'intervention' || learnerStateContext.struggleDetected === true;
  const runtimeSignals = deriveTeachingRuntimeSignals(context);
  const recommendedApproach = runtimeSignals.confidenceLevel === 'anxious'
    ? '先给低压切入口，确认学生能跟上后再继续推进'
    : context.taskType === 'project' || context.taskType === 'practice'
      ? '以小步执行和即时反馈推进'
      : context.taskProfile.knowledgeType === 'procedural'
        ? '先示范步骤，再引导学生完成关键一步'
        : context.taskProfile.knowledgeType === 'conceptual'
          ? '先澄清关系，再用贴题例子验证'
          : context.taskProfile.knowledgeType === 'metacognitive'
            ? '先让学生说出判断与策略，再帮助其澄清和校正'
            : '先简洁解释，再做一次小检核';
  return {
    priority: stage === 'opening'
      ? '定位首个焦点知识点'
      : stage === 'intervention'
        ? '先脱离卡点并恢复推进'
        : stage === 'ready_to_close'
          ? '确认本任务已达到收束条件'
        : stage === 'checkpoint'
          ? '验证当前知识点是否真正建立'
          : stage === 'wrapup'
            ? '收束当前课堂并准备评估'
            : '围绕当前焦点知识点继续推进',
    recommendedApproach,
    targetDepth: context.teachingStrategyGuidance.targetDepth,
    allowPrerequisiteRecovery: true,
    allowPeerSupport: canTriggerPeer,
    allowCheckpoint: stage === 'checkpoint' || stage === 'teaching' || stage === 'ready_to_close',
    // 闭卷模式（2026-11-23 同轮复调配套）：会话级 allowWebSupplement=false 时提示词同步禁发
    // control.supplement——编排层闸（teaching-supplement.service supplementSyncPlan）之外的第二道
    allowWebSupplement: sessionArtifacts?.allowWebSupplement !== false,
    nearWrapup: sessionArtifacts.endReason === 'completion-candidate' || stage === 'ready_to_close' || stage === 'wrapup',
  };
}

export function buildClassroomEvent(
  type: string,
  summary: string,
  payload: Record<string, any> = {},
) {
  return {
    type,
    summary,
    occurredAt: simulatedNowOr().toISOString(),
    payload,
  };
}

export function detectEndIntent(message: string) {
  // 防御：非字符串入参（如 123 / {} / [] / true）不得让 `.trim` 抛 TypeError 升级成 500；
  // 统一归一为字符串后再判空。
  const text = String(message ?? '').trim();
  if (!text) return { isEndIntent: false, reason: '' };

  const patterns = [
    /结束(本节|这节|课程|课堂|学习)/,
    /(这节|本节|这堂|这一节|今天|这次|这)课(就)?结束了/,
    /到此结束/,
    /现在结束/,
    /请.*结束/,
    /标记.*结束/,
    /本节课结束/,
    /停止学习/,
    /不学了/,
    // 「不能只看前二十分钟就结束吧」「是在 confidence 那里结束吧？」是在聊内容，不是下课
    /(?<![不没]能.{0,12})结束吧(?![？?])/,
    // 2026-11-26 真课实录（Case A3 第 12 回合）：学生说「今天就到这里，谢谢。」
    // ——旧词表不认识这种最自然的结束语，阶段机停在审错、待答检查点也一直挂着。
    //
    // 2026-12-06 按语料重整：仿真学习者语料里人工标注了 273 条（179 条真结束语），旧判据只认出
    // 71 条（查全 40%）——「这节课就到这儿」「今晚就到这儿」「那就到这儿」「收工」「下课」「再见」
    // 「先撤了」全都漏掉，漏掉的那一半课堂收不了口；同时把「这题/这一步/这条 先到这儿」这种
    // 只说一个局部对象的说法误判成下课（查准 90%）。新判据同一条标注集查准 99%、查全 97%。
    //   - 带课级主语（今天/今晚/这次/这节…）的「到这儿」；
    //   - 小句开头的「那就到这儿 / 先到这儿」——前面挂了别的对象（这题、这条、那部分）的不算；
    //   - 收工 / 下课 / 再见 / 先撤了 / 先去忙 / 先下了。
    /(今天|今晚|今儿|这次|这回|这[节堂]课?|这一节|这课)[^。！？\n，,]{0,6}?(就|先|又)?(到|学到|说到|讲到|聊到|教到|收到|忙到)(这里|这儿|这)(了|吧|，|。|；|—|$)/,
    /任务(就)?(到这里|到这儿|到这)(就)?(收束|结束|完成|收)/,
    /(^|[，,。；])(那|嗯)?(我)?(就)?(先)?(到|学到|说到|讲到|聊到|教到|收到|忙到)(这里|这儿|这)(了|吧|，|。|；|—|$)/,
    /下次(再|接着)(继续|学|聊)/,
    /^谢谢(您|你|老师)?[。！!]?$|[,，]\s*谢谢(您|你|老师)?[。！!]?$/,
    /(^|[，,。；！!])下课(了|吧)?([。！!；，,]|$)/,
    /再见|拜拜/,
    /(^|[，,。；])(那|嗯|好|行)?(我)?先(撤了|去忙|下了|走了|失陪)/,
    /(^|[，,。；])(那)?(我)?(今晚|今天|这节|这课|任务|筛选任务|这)?(就)?(先)?收工(了|吧|收得|[。，！!；]|$)/,
    /(^|[，,。；])到这儿就收/,
  ];

  if (patterns.some((pattern) => pattern.test(text))) {
    return { isEndIntent: true, reason: '检测到显式结束课堂意图' };
  }

  return { isEndIntent: false, reason: '' };
}

/**
 * 阶段推进的**唯一来源**。产出仅 `{opening, teaching, intervention, ready_to_close}`——
 * 不产出 `checkpoint`/`wrapup`（见 `LearnStage` 注释：检查点是回合内控制对象，wrapup 是收尾语义）。
 */
export function determineNextStage(params: {
  currentStage: LearnStage;
  teachingOutput: TeachingTurnOutput;
  peerTriggered: boolean;
  learnerMessage: string;
  taskMode?: 'normal' | 'productiveFailure';
  frustratedStreak?: number;
}): { stage: LearnStage; reason: string } {
  const { currentStage, teachingOutput, peerTriggered, learnerMessage, taskMode, frustratedStreak } = params;
  // 理解度读数可能是 null（本轮不可观测，见 checkpoint-shared）：进入条件上按中性 0.5 处理
  // （不因「测不出」而升级干预），但**退出干预**这类「好转结论」必须有真实读数支撑。
  const understandingReading = resolveUnderstandingReading(teachingOutput.analysis?.understanding);
  const understanding = understandingReading ?? 0.5;
  const emotion = teachingOutput.analysis?.emotionalState;
  // 「卡点」改走硬口径（2026-11-01）：软通道 confusionPoints 无证据要求，实测过半回合都有——
  // 拿 `>= 2` 驱动阶段机等于让每两轮就进一次 intervention（「每句话都在挖卡点」的机制成因）。
  // 硬通道（misconceptions 的 evidence 必须逐字定位到学生原话）才配得上「学生出现明显卡点」。
  // 软通道不再参与阶段判定，仍留在 analysis 里供遥测与复盘。
  const evidencedConfusions = countEvidencedConfusions(teachingOutput.analysis);
  const completionCandidate = teachingOutput.control?.isCompletionCandidate === true;
  // loadIndex 作为 intervention 的辅助证据（认知过载 >0.8 且理解不足时倾向干预，
  // 而非仅依赖情绪/困惑点显式信号；M1 感知层消费接入）。
  // 过载线 0.8 与提示词三路由对齐（0.6-0.8 愤悱带 / >0.8 过载）——原 0.85 留出 0.8-0.85 空白带。
  const loadIndex = Number(teachingOutput.analysis?.loadIndex);
  const highLoad = Number.isFinite(loadIndex) && loadIndex > 0.8;
  // θ−d 路由（回合级知识追踪信号）：mastery 显著低于任务难度或建议 scaffold 时，
  // 视同"知识状态层面的卡点"，与负荷路由（瞬态）互补作为 intervention 辅助证据
  const ktEstimate = teachingOutput.analysis?.ktEstimate;
  const ktLowMastery = Array.isArray(ktEstimate?.conceptMastery)
    ? ktEstimate!.conceptMastery!.some((c) => Number.isFinite(c.mastery) && c.mastery < 0.4)
    : false;
  const ktHighDifficulty = Number.isFinite(ktEstimate?.currentTaskDifficulty) && (ktEstimate!.currentTaskDifficulty as number) > 0.6;
  const ktStruggle = ktEstimate?.recommendation === 'scaffold' || (ktLowMastery && ktHighDifficulty);

  if (completionCandidate) {
    return { stage: 'ready_to_close', reason: '检测到完成候选，当前任务已接近收束' };
  }

  // PF 逃生舱：连续 2 轮 frustrated 或 loadIndex > 0.8 → 强制退出 PF 模式（标记可收束，跳过整合）
  if (taskMode === 'productiveFailure' && ((frustratedStreak ?? 0) >= 2 || highLoad)) {
    return { stage: 'ready_to_close', reason: `PF 逃生舱触发：${highLoad ? '认知过载' : `连续 ${frustratedStreak} 轮受挫`}，退出有效失败模式` };
  }

  if (peerTriggered || understanding < 0.35 || emotion === 'frustrated' || evidencedConfusions >= 2 || (highLoad && understanding < 0.6) || (ktStruggle && understanding < 0.6)) {
    return { stage: 'intervention', reason: highLoad ? '认知负荷过高，进入干预降载' : ktStruggle ? '当前任务略超掌握度，已切入针对性辅导' : '学生出现明显卡点，进入干预阶段' };
  }

  if (currentStage === 'opening' && learnerMessage.trim()) {
    return { stage: 'teaching', reason: '已完成开场定位，进入正常推进' };
  }

  // 退出干预＝「卡点已缓解」的结论：**必须有真实读数**。此前 `Number(null ?? 0.5)` 让一个
  // 不可观测的回合以 0.5 释放干预，等于凭空宣布「好了」（2026-11-01 修复）。
  if (currentStage === 'intervention' && understandingReading !== null && understandingReading >= 0.5) {
    return { stage: 'teaching', reason: '卡点已缓解，回到授课推进' };
  }

  if ((currentStage === 'checkpoint' || currentStage === 'ready_to_close') && understanding < 0.5) {
    return { stage: 'teaching', reason: '检核信号不足，回到授课推进' };
  }

  return { stage: currentStage === 'opening' ? 'teaching' : currentStage, reason: '保持当前教学推进阶段' };
}

export function buildClassroomContext(params: {
  previousState: Record<string, any> | null | undefined;
  stage: LearnStage;
  stageReason: string;
  teachingOutput?: TeachingTurnOutput | null;
  learnerMessage: string;
  context: TeachingScenarioContext;
  knowledgeState: TeachingKnowledgePointState[];
  learnerStateContext: Record<string, any>;
  peerTriggered?: boolean;
  peerMessage?: string;
}) {
  const {
    previousState,
    stage,
    stageReason,
    teachingOutput,
    learnerMessage,
    context,
    knowledgeState,
    learnerStateContext,
    peerTriggered,
  } = params;
  const previousClassroom = previousState?.classroomContext || {};
  const currentFocus = teachingOutput?.knowledge?.currentPoint
    || previousClassroom?.focus?.currentKnowledgePoint
    || knowledgeState.find((point) => point.status === 'learning')?.name
    || knowledgeState[0]?.name
    || context.taskProfile.coreConcept
    || null;
  const progressed = knowledgeState.filter((point) => point.progress > 0).map((point) => point.name);
  const pending = knowledgeState.filter((point) => point.status === 'pending').map((point) => point.name);
  const recovering = knowledgeState.filter((point) => point.status === 'review').map((point) => point.name);
  const mastered = knowledgeState.filter((point) => point.status === 'mastered').map((point) => point.name);
  const confusionPoints = learnerStateContext.currentConfusionPoints || [];

  return {
    stage: {
      current: stage,
      goal: stage === 'opening'
        ? '完成本节课切入点定位'
        : stage === 'intervention'
          ? '先处理当前卡点并恢复可推进状态'
          : stage === 'ready_to_close'
            ? '确认本任务已达到结束课堂条件'
          : stage === 'checkpoint'
            ? '验证当前焦点知识点是否真正建立'
            : stage === 'wrapup'
              ? '完成课堂收束并准备课后评估'
              : '围绕焦点知识点继续推进理解与应用',
      reason: stageReason,
    },
    focus: {
      currentKnowledgePoint: currentFocus,
      linkedTaskGoal: context.cognitiveFrame.targetRelation,
      latestLearnerMessage: learnerMessage,
    },
    progress: {
      progressedKnowledgePoints: dedupeStringList(progressed),
      pendingKnowledgePoints: dedupeStringList(pending),
      recoveringKnowledgePoints: dedupeStringList(recovering),
      initiallyMasteredKnowledgePoints: dedupeStringList(mastered),
    },
    risk: {
      confusionPoints,
      emotionalState: learnerStateContext.emotionalState || null,
      engagement: learnerStateContext.engagement ?? null,
      struggleDetected: learnerStateContext.struggleDetected === true,
      peerSupportActive: peerTriggered === true,
    },
    nextStep: {
      suggestedAction: stage === 'opening'
        ? '继续定位首个焦点知识点'
        : stage === 'intervention'
          ? '先降阶讲解或触发伴学'
          : stage === 'ready_to_close'
            ? '结束课堂并进入评估'
          : stage === 'checkpoint'
            ? '组织验证性追问或小检核'
            : stage === 'wrapup'
              ? '准备结束课堂并进入评估'
              : '继续围绕焦点知识点推进',
    },
  };
}

export function buildTeachingStateWithArtifacts(
  teachingState: Record<string, any> | null | undefined,
  sessionArtifacts: Record<string, any>
) {
  return {
    ...(teachingState || {}),
    sessionArtifacts,
  };
}

/**
 * wall-clock 超时 + **协作式取消**：promise(signal) 拿到的 signal 在 ms 到点时先 abort、随后 reject。
 *
 * 为什么参数是一段函数而不是现成的 Promise：只有让调用方在**构造底层调用时**就拿到同一个 signal，
 * 才能把它透传给 gateway.execute（executeSkill 的 abortSignal），超时才会真正停掉底层模型调用。
 * 若像旧版 withTimeout 那样自己 new 一个 controller 却没人消费，超时只是「上层不再等」——
 * 底层还在跑，调用方却已释放操作租约，后续请求会与新回合并发烧同一份预算（175-3）。
 * 因此调用方必须把 signal 交给底层；本函数自身不做任何「取消」，只负责发出信号。
 */
export async function withTimeoutSignal<T>(
  promise: (signal: AbortSignal) => Promise<T>,
  ms: number,
  errorMessage: string
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const controller = new AbortController();
  try {
    return await Promise.race([
      promise(controller.signal),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(errorMessage));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
