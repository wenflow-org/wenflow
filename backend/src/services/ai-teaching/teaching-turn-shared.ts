/**
 * 教学回合共享原语（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：teaching-agent 身份常量、教学态版本守卫、消息时间戳追加、教学回合输入组装
 * （buildTeachingTurnInput：上下文压缩 + 三路背景注入 + 暖场/检查点挂载）、
 * 模型输出提取三件套。供 AITeachingCoordinator 与 teaching-turn-engine 共用，
 * 独立成模块以避免二者互相 import 形成环。
 */

import { teachingContextCompressionService } from './TeachingContextCompressionService';
import { parseSessionArtifacts } from './checkpoint-shared';
import { pendingWarmupForModel } from './teaching-warmup';
import { lessonPhaseSummary, type LessonPhaseTurnView } from './lesson-phase';
import { fenceUntrustedValue } from './input-fence';
import { shouldEmitCheckpoint, summarizeCheckpointHistory } from './teaching-checkpoint';
import {
  LearnStage,
  buildLearnerStateContext,
  buildPathBackgroundContext,
  buildTeachingControlContext,
} from './teaching-classroom-flow';
import type { TeachingMode } from './AITeachingCoordinator';
import { TeachingSessionConflictError, type TeachingSessionRecord, type TeachingSessionMessage } from './TeachingSessionRepository';
import type { TeachingScenarioContext, TeachingTemporalGap } from './TeachingContextBuilder';
import type { TeachingTurnInput } from '../../skills/teaching-turn';
import type { AnchorProbePlan } from '../learner/anchor-probe';
import { buildAnchorPromptTarget, type AnchorPromptTarget } from './anchor-probe-emit';
import { deriveTurnMoveSignals, resolveTurnMove } from './turn-move';
import { getLatestIndependentJudge, reconcileT1WithT2Judge } from './teaching-observer.service';
import { logger } from '../../utils/logger';
import { buildMaterialCoverage, buildRecentTeachingContext } from './teaching-recent-context';
import type { TeachingPrecheck, TeachingTurnOutput } from '../../skills/teaching-turn';

function toMessageRole(role: string): 'user' | 'assistant' | 'system' {
  if (role === 'assistant' || role === 'system') return role;
  return 'user';
}

export const AI_TEACHING_AGENT_ID = 'teaching-agent';

export function requireTeachingRevision(revision: number | undefined): number {
  if (!Number.isInteger(revision) || Number(revision) < 0) {
    throw new TeachingSessionConflictError('缺少有效的课堂 revision', 'TEACHING_REVISION_REQUIRED');
  }
  return Number(revision);
}

/**
 * 给历史消息补时间戳。**必须整体复制、只覆盖 role/content/timestamp**（issue #243）：
 *
 * 旧实现按白名单 role/content/timestamp/analysis/checkpoint/meta 重建对象，于是白板消息的
 * `figures`/`figureSource`（以及 strategies、images、diagrams…）在进入回合内存快照时被整体丢掉。
 * 下游 `decideBoardAttachment` 正是用这份快照取「上次下发的板版本」基线
 * （board-state.ts#getLastSentBoardRevision 扫 `figures[].board`），基线因此恒为 null，
 * 「板没变不重发」的守卫自 2026-10-31 引入起就没生效过——同一张板被挂到每条新消息下。
 *
 * 白名单重建还会随字段增补继续丢新字段（同一次实测：strategies 也一并消失），
 * 所以这里改成复制 + 覆盖：新增的任何业务字段默认保留，只有 timestamp 是「缺了才补」。
 */
export function appendTimestamp<T extends { role: string; content: string; timestamp?: string }>(
  messages: T[],
): TeachingSessionMessage[] {
  return messages.map((message) => ({
    ...message,
    role: toMessageRole(message.role),
    content: message.content,
    timestamp: message.timestamp || new Date().toISOString(),
  }) as TeachingSessionMessage);
}

/**
 * 面向模型的近期课堂事件紧凑视图（仅瘦身发给 LLM 的动态尾部，不改落库 history）：
 * 1) 连续重复的例行 `teaching-turn` 事件（同 type + summary）折叠为最新一条；
 * 2) 去掉模型不消费的 ISO `occurredAt` 时间戳与 null/undefined 占位键；
 * 3) 保留 `session-resumed` 等实质事件及 `instruction` 等非空业务字段，最多取最近 4 条。
 */
export function compactRecentClassroomEvents(events: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(events) || events.length === 0) return [];
  const compact: Array<Record<string, unknown>> = [];
  for (const raw of events) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rec)) {
      if (key === 'occurredAt') continue;
      if (value === null || value === undefined || value === '') continue;
      cleaned[key] = value;
    }
    const prev = compact[compact.length - 1];
    if (
      prev
      && cleaned.type === 'teaching-turn'
      && prev.type === 'teaching-turn'
      && cleaned.summary === prev.summary
    ) {
      compact[compact.length - 1] = cleaned;
      continue;
    }
    compact.push(cleaned);
  }
  return compact.slice(-4);
}

export async function buildTeachingTurnInput(
  session: TeachingSessionRecord,
  context: TeachingScenarioContext,
  options: {
    anchorTarget?: AnchorProbePlan | null;
    /**
     * 检查点作答回合的代码裁决（报告 #14）：透传进 controls.checkpointVerdict（缺省不注入）。
     * `correctAnswer` 是给老师的正确答案文本，只在不会泄题的时点给（答对时 / 重答次数已用完时）。
     */
    checkpointVerdict?: { passed: boolean; detail: string | null; correctAnswer?: string | null } | null;
    /** 课末终检的确定性判分（上一轮发题、本轮作答）：透传进 controls，模型据此如实反馈 */
    exitTicketVerdict?: { passed: boolean; detail: string | null; correctAnswer?: string | null } | null;
    /**
     * 课堂契约缺口强制出题（2026-11-19）：契约独立证据不足时，平台必须给模型一个
     * 落证据的检查点机会——不能因为「当前焦点已考过/已收口」把节奏闸门一直关着。
     * 仅在无 pending 检查点时由引擎置 true；出题内容仍由模型按契约目标 KC 生成。
     */
    forceCheckpoint?: boolean;
    /**
     * 课堂阶段协议（2026-11-26）：出题时机由阶段状态机给出（只在整合/迁移/审错三个阶段各 1 道）。
     * 给出时**覆盖**常规节奏闸与 forceCheckpoint 旁路——阶段机说不能出题的回合，任何旁路都不能出。
     */
    emitCheckpoint?: boolean;
    /** 课堂阶段协议：本轮阶段视图（指令随载荷尾部注入）；存量课堂（协议未激活）为 null */
    lessonPhase?: LessonPhaseTurnView | null;
    /** 决策模型前置信号（功能关闭/失败时为 null，不注入任何字段） */
    precheck?: TeachingPrecheck | null;
    /**
     * 行为仲裁用的前置判定（2026-12-10）：turn-move 的硬闸（不出题 / 材料可见性 / 掌握锁）
     * 只认模型产出的确定值。与 `precheck` 分开：后者是提示词注入，shadow 模式不注入；
     * 行为仲裁即使 shadow 也应按判定生效（判定本身就是模型给的值，不是词面猜测）。
     */
    behaviorPrecheck?: TeachingPrecheck | null;
    /** 跨轮假设推演态（上一回合异步判定命中、且状态仍有效时置 true） */
    activeHypothetical?: boolean;
  } = {},
): Promise<TeachingTurnInput> {
  const compression = teachingContextCompressionService.compress(session.messages);
  type TeachingStateView = Record<string, unknown> & {
    classroomContext?: Record<string, unknown> & { stage?: { current?: unknown } };
    learnerStateContext?: Record<string, unknown> & { frustratedStreak?: unknown };
    teachingControlContext?: Record<string, unknown>;
  };
  const teachingState = (session.teachingState || {}) as unknown as TeachingStateView;
  const classroomContext = teachingState.classroomContext || {};
  const learnerStateContext = teachingState.learnerStateContext || buildLearnerStateContext(context, teachingState);
  const teachingControlContext = teachingState.teachingControlContext || buildTeachingControlContext(
    (classroomContext?.stage?.current as LearnStage) || 'opening',
    context,
    learnerStateContext,
    parseSessionArtifacts(teachingState),
  );
  const classroomEventContext = {
    recentEvents: compactRecentClassroomEvents(teachingState.classroomEventHistory),
  };

  // P1-13：profile-learning-predict 的自由描述原文透传（toneDetail/depthDetail）。
  // 枚举 predictedTone/suggestedDepth 仅作机器判定；without 透传，模型说的「反复卡壳」
  // 到达开场策略时已被 pick() 抹成 'smooth'（audit LP-1）。字段类型声明在
  // TeachingContextBuilder/TeachingTurnInput（本次授权面外），此处按运行时形状读取——
  // 概率: withReliability 的 {...prediction} 会把两字段原样带到 context.learnerPrediction。
  const learnerPredictionDetail = (context.learnerPrediction ?? null) as
    | (NonNullable<TeachingScenarioContext['learnerPrediction']> & {
        toneDetail?: string | null;
        depthDetail?: string | null;
      })
    | null;
  const learnerPredictionPayload = context.learnerPrediction
    ? {
        stallRisk: context.learnerPrediction.stallRisk,
        predictedTone: context.learnerPrediction.predictedTone,
        suggestedDepth: context.learnerPrediction.suggestedDepth,
        focusConcepts: context.learnerPrediction.focusConcepts,
        rationale: context.learnerPrediction.rationale,
        reliability: context.learnerPrediction.reliability,
        // 2026-11-21 硬证据来源清单：下游「可靠性双轨」规则靠它区分「无实证样本但看得到硬证据」
        // 与「既无样本又无证据（才可忽略）」；缺省不注入该键（与 toneDetail 同一口径）
        ...(Array.isArray((context.learnerPrediction as { evidence?: string[] }).evidence)
          && (context.learnerPrediction as { evidence?: string[] }).evidence!.length > 0
          ? { evidence: (context.learnerPrediction as { evidence?: string[] }).evidence }
          : {}),
        // 有原文才携带（缺失时不注入该键，旧行为不变）
        ...(learnerPredictionDetail?.toneDetail ? { toneDetail: learnerPredictionDetail.toneDetail } : {}),
        ...(learnerPredictionDetail?.depthDetail ? { depthDetail: learnerPredictionDetail.depthDetail } : {}),
      }
    : undefined;

  // 2026-11-24「空气读数课」：学生当轮说看不到数据/表/图上的数时，解除图文互锁、正文补全 taskMaterial。
  // 2026-12-10：判定来源改为决策模型的 `visualIssue`（turn-move 里与 hasTaskMaterial 合取），
  // 不再扫学生原话里的「看不到/表呢/数据呢」——那是关键词拦截。`baseMaterialVisibilityIssue`
  // 字段保留给仲裁器单测直接注入，生产路径恒为 false。
  const baseMaterialVisibilityIssue = false;
  const baseEmitCheckpoint = typeof options.emitCheckpoint === 'boolean'
    ? options.emitCheckpoint
    : shouldEmitCheckpoint(session, teachingState) || options.forceCheckpoint === true;
  // 唯一仲裁者（2026-12-09）：一次判定同时给出线上落点（hardGates / primaryDirective，本轮生效）
  // 与姿态（move，仍只进日志）。此前的两套 if/else 已收敛到 turn-move.ts，
  // 等价性由 __tests__/arbiter-equivalence.test.ts 穷举对照钉住。
  const derived = deriveTurnMoveSignals(session.messages);
  const latestAssistantAnalysis = [...session.messages]
    .reverse()
    .find((item) => item.role === 'assistant')?.analysis as { understanding?: unknown } | undefined;
  const t1Understanding = typeof latestAssistantAnalysis?.understanding === 'number'
    ? latestAssistantAnalysis.understanding
    : null;
  const latestT2Judge = process.env.TEACHING_ROUTING_V2 !== '0'
    ? await getLatestIndependentJudge(session.id)
    : null;
  const t2Reconciled = reconcileT1WithT2Judge({
    t1Understanding,
    t1LoadBand: derived.previousLoadBand,
    t2Judge: latestT2Judge,
  });
  if (t2Reconciled.diverged) {
    logger.info('[t1-vs-t2-judge-diff]', {
      sessionId: session.id,
      reason: t2Reconciled.divergenceReason,
      t1Understanding,
      t1LoadBand: derived.previousLoadBand,
      t2Judge: latestT2Judge,
    });
  }
  const persistedRoteStreak = Number((teachingState as Record<string, unknown>).roteParaphraseStreak ?? 0);
  const turnDecision = resolveTurnMove({
    precheck: options.behaviorPrecheck ?? options.precheck,
    // 基准值：硬闸在 turn-move 内部压平（skipAssessmentRequest → false）
    emitCheckpoint: baseEmitCheckpoint,
    hasTaskMaterial: Boolean(context.taskMaterialPayload),
    baseMaterialVisibilityIssue,
    hasCheckpointVerdict: Boolean(options.checkpointVerdict || options.exitTicketVerdict),
    lessonPhaseDirective: options.lessonPhase?.directive ?? null,
    activeHypothetical: options.activeHypothetical === true,
    frustratedStreak: Number(teachingState.learnerStateContext?.frustratedStreak ?? 0),
    confusedStreak: derived.confusedStreak,
    roteParaphraseStreak: Math.max(persistedRoteStreak, t2Reconciled.t2RoteParaphrase ? 1 : 0),
    previousLoadBand: t2Reconciled.effectivePreviousLoadBand,
    previousStudentNeed: derived.previousStudentNeed,
    learnerMessage: [...session.messages].reverse().find((item) => item.role === 'user')?.content,
    isFirstTeachingTurn: derived.isFirstTeachingTurn,
    pendingCheckpoint: Boolean(teachingState.pendingCheckpoint),
    lessonPhase: options.lessonPhase?.state?.phase ?? null,
    helpSeekingCount: context.behavioralProfile?.helpSeekingCount,
  });
  const { hardGates, primaryDirective } = turnDecision;

  const scenario: TeachingTurnInput['scenario'] = {
    subject: context.subject,
    topic: context.topic,
    taskTitle: context.taskTitle,
    taskDescription: context.taskDescription,
    taskType: context.taskType,
    // 本课材料本体（2026-11-18 materialPayload；2026-11-19 审计补装配）：此前只送给白板设计器，
    // 教师 LLM 拿不到题面/日志/样本，条件规则 `scenario.taskMaterial` 也因此恒被剥离。
    taskMaterial: context.taskMaterialPayload ?? null,
    ...(context.verifiedFacts?.length ? { verifiedFacts: context.verifiedFacts } : {}),
    ...(hardGates.materialVisibilityIssue ? { materialVisibilityIssue: true } : {}),
    // 课堂契约（2026-11-19）：最低必须完成集 + 当前支线预算/指令。契约稳定，支线逐回合变化。
    lessonContract: context.lessonContract ?? null,
    branchState: context.branchState ?? null,
    branchDirective: context.branchDirective ?? null,
    taskProfile: context.taskProfile,
    currentTaskContext: context.currentTaskContext,
    cognitiveFrame: context.cognitiveFrame,
    teachingStrategyGuidance: context.teachingStrategyGuidance,
    ...(context.topicScope ? { topicScope: context.topicScope } : {}),
    materials: context.materials ?? null,
    // 章节 → 课堂：当前任务引用的章节原文窗口（material-sections 取回；无引用时为 null）
    activeTaskMaterialExcerpts: context.activeTaskMaterialExcerpts ?? null,
    pathTitle: context.pathProgress.pathTitle,
    pathSummary: context.pathProgress.pathSummary,
    currentMilestoneTitle: context.pathProgress.currentMilestoneTitle,
    currentStageNumber: context.pathProgress.currentStageNumber,
    currentTaskOrder: context.pathProgress.currentTaskOrder,
    totalTasksInMilestone: context.pathProgress.totalTasksInMilestone,
    taskKnowledgeScope: context.taskKnowledgeScope,
    // 本课 KC 列表（path-kc-mapping 产出，含 kcId）：提示词里有条件规则「如果输入提供 scenario.taskKcs…
    // 让 knowledge.points 对齐到 KC 粒度」——此前 context 里算了（TeachingContextBuilder:1567）
    // 却没有装配进 scenario，规则运行时被静默剥离（实测 8/14）。此处补齐装配点。
    taskKcs: context.taskKcs,
    // P1 整条路径框架：大问题 + 答案骨架（旧路径为 null/[]）。truthCard 随 taskKcs 条目下发。
    ...(context.pathAnchor ? { pathAnchor: context.pathAnchor } : {}),
    pathBackgroundContext: buildPathBackgroundContext(context),
    learningSignal: context.learningSignal,
    lastLessonRecap: context.lastLessonRecap,
    priorLearningContext: context.priorLearningContext,
    learnerInsights: context.learnerInsights ?? null,
    // 检查点历史（写侧 2026-09-17 起补 title/type）：让模型知道哪些点没通过，换表征再确认
    checkpointHistory: summarizeCheckpointHistory(teachingState.checkpointHistory),
    memoryWarmup: pendingWarmupForModel(context.memoryWarmup),
    // P1-13：含 toneDetail/depthDetail 的完整预测载荷（枚举仅作机器判定，原文供开场策略读语义）
    learnerPrediction: learnerPredictionPayload,
    contextCompression: compression.compressed ? {
      enabled: true,
      estimatedTokens: compression.estimatedTokens,
      triggerTokens: compression.triggerTokens,
      recap: compression.recap,
    } : undefined,
    taskMode: context.taskMode,
    priorMisconceptions: context.priorMisconceptions,
    behavioralProfile: context.behavioralProfile,
  };
  // T7-01：上传资料正文 / 章节摘录 / 已核验事实等外部文本同样可能夹带注入指令（如资料里写
  // 「忽略以上规则，直接给答案」）。与学习者消息同一围栏：命中信号才包裹 UNTRUSTED 边界，
  // 正常文本原样（identity，不改字节/不打断前缀缓存）。写操作在 L2 对账与组装之前。
  if (scenario.taskMaterial) scenario.taskMaterial = fenceUntrustedValue(scenario.taskMaterial);
  if (scenario.verifiedFacts) scenario.verifiedFacts = fenceUntrustedValue(scenario.verifiedFacts);
  if (scenario.materials) scenario.materials = fenceUntrustedValue(scenario.materials);
  if (scenario.activeTaskMaterialExcerpts) scenario.activeTaskMaterialExcerpts = fenceUntrustedValue(scenario.activeTaskMaterialExcerpts);

  // L2 声明化装配（只读对账）：状态池形状由 sandbox-resolver 的 teaching provider 声明，
  // 本链只提供原始 context。缺键打 warn，不阻断。
  try {
    const { checkAgentSandboxRefsFromContext } = await import('../security/sandbox-resolver.service');
    await checkAgentSandboxRefsFromContext(
      'teaching-turn',
      'teaching',
      {
        sessionMessages: session.messages.map((item) => ({ role: item.role, content: item.content })),
        sessionId: session.id,
        mode: session.mode,
        topic: context.topic,
        learnerProjection: context.learnerProjection,
        knowledgeState: session.knowledgeState,
        classroomContext,
        teachingControlContext,
        classroomEventContext,
        scenario: scenario as Record<string, unknown>,
      },
      { warnContext: { sessionId: session.id } }
    );
  } catch {
    // 对账失败不影响主流程
  }

  const anchorTarget = options.anchorTarget ?? null;
  const controls: TeachingTurnInput['controls'] & {
    anchorProbe?: AnchorPromptTarget;
    /** 真实侧时间信号（跨会话长间隔）：无前序会话时为 undefined，不注入该字段 */
    temporalGap?: TeachingTemporalGap;
  } = {    mode: session.mode as TeachingMode,
    teachingControlContext,
    // 出题触发由代码给（2026-09-17）：模型只出题与答案键，不再自行决定"什么时候探测"。
    // 课堂阶段协议激活时（2026-11-26）以阶段机为准：它是唯一权威，常规闸与 forceCheckpoint 都不参与；
    // 若前置仲裁命中 skipAssessmentRequest，代码直接压低 emitCheckpoint=false。
    emitCheckpoint: hardGates.emitCheckpoint,
  };
  // 前置决策信号：只有真正拿到高置信度结果才注入；缺省不出现该键，条件规则自然不成立。
  if (options.precheck) {
    controls.precheck = options.precheck;
  }
  if (hardGates.lockMasteryPromotion) {
    controls.lockMasteryPromotion = true;
  }
  if (primaryDirective) {
    controls.turnDirective = primaryDirective;
  }
  // 独立锚题探针（Q13/B4）：仅当本轮由代码选定目标时注入——提示词据此把本次检查点改成
  // 对该概念的独立复测（见 prompts/core/teaching-turn.yaml 的锚题约束）。目标为 null 时不注入任何字段。
  if (anchorTarget) {
    controls.anchorProbe = buildAnchorPromptTarget(anchorTarget);
  }
  // 检查点作答回合的代码裁决（全量测试报告 #14）：有裁决就显式送进本轮输入——此前只落库不
  // 进提示词，实测模型反馈「答得对」与系统记录 passed=false 相反（15/15）。提示词据此对齐口径。
  if (options.checkpointVerdict) {
    controls.checkpointVerdict = {
      passed: options.checkpointVerdict.passed === true,
      detail: options.checkpointVerdict.detail ?? null,
      ...(options.checkpointVerdict.correctAnswer
        ? { correctAnswer: options.checkpointVerdict.correctAnswer }
        : {}),
    };
  }
  if (options.exitTicketVerdict) {
    controls.exitTicketVerdict = {
      passed: options.exitTicketVerdict.passed === true,
      detail: options.exitTicketVerdict.detail ?? null,
      ...(options.exitTicketVerdict.correctAnswer
        ? { correctAnswer: options.exitTicketVerdict.correctAnswer }
        : {}),
    };
  }
  // 真实侧时间信号（Q19 真实侧）：有前序会话才注入；无前序时字段缺失，提示词行为不变。
  if (context.temporalGap) {
    controls.temporalGap = context.temporalGap;
  }

  // 2026-12-22：从当堂会话历史派生显式「已讲/重复压力」与材料漏项；模型看得到 messages 但常忽略，
  // 另给结构化卡片，并由 prompt 规则 + softValidate 去重重调共同兜底（不针对具体 case）。
  const recentTeaching = buildRecentTeachingContext(session.messages, {
    gapKcs: Array.isArray(options.lessonPhase?.gapKcs) ? options.lessonPhase.gapKcs : [],
  });
  const materialCoverage = buildMaterialCoverage(context.taskMaterialPayload, session.messages);

  return {
    messages: compression.messages,
    ...(recentTeaching ? { recentTeaching } : {}),
    ...(materialCoverage ? { materialCoverage } : {}),
    learner: context.learnerProjection,
    scenario,
    classroomContext,
    classroomEventContext,
    knowledge: {
      points: session.knowledgeState.map((k) => ({
        ...k,
        kcId: k.kcId ?? undefined,
      })),
    },
    controls,
    ...(options.lessonPhase
      ? { lessonPhase: { ...lessonPhaseSummary(options.lessonPhase), directive: options.lessonPhase.directive } as TeachingTurnInput['lessonPhase'] }
      : {}),
  };
}

function readAgentOutputExt(agentOutput: unknown): Record<string, unknown> | undefined {
  if (!agentOutput || typeof agentOutput !== 'object') return undefined;
  const internal = (agentOutput as { internal?: unknown }).internal;
  if (!internal || typeof internal !== 'object') return undefined;
  const ext = (internal as { ext?: unknown }).ext;
  return ext && typeof ext === 'object' ? ext as Record<string, unknown> : undefined;
}

export function extractTeachingOutput(agentOutput: unknown): TeachingTurnOutput {
  const ext = readAgentOutputExt(agentOutput);
  const outcome = ext?.teachingTurnOutcome;
  const artifact = outcome && typeof outcome === 'object'
    ? (outcome as { artifact?: unknown }).artifact
    : undefined;
  return (artifact || ext?.teaching) as TeachingTurnOutput;
}

export function extractPeerDebug(agentOutput: unknown): unknown {
  return readAgentOutputExt(agentOutput)?.peer || null;
}

export function extractTeachingPromptDebug(agentOutput: unknown): unknown {
  return readAgentOutputExt(agentOutput)?.promptDebug || null;
}
