import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { adaptToRuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter';
import { PromptCallSpec, type PromptCallResult } from '../../composers/types';
import type { BranchState, LessonContract } from '../../services/ai-teaching/lesson-contract';
import { logger } from '../../utils/logger';
import type { AgentDefinition, AgentOutput } from '../../agents/protocol';
import { evaluateByCriteria, evaluateByProfile } from '../../skills/acceptance-evidence-evaluator';
import { getFallbackStrategies, normalizeStrategy } from '../../skills/teaching-strategy-selector';
import type { TeachingLearnerProjection } from '../../agents/profile-learner-model-agent/types';
import { buildSkillOutcome, type SkillOutcome } from '../outcome';
import { recordDegradation } from '../degradation-telemetry';
import { findArithmeticMismatches, type ArithmeticMismatch } from '../../services/ai-teaching/teaching-arithmetic-guard';
import { normalizeForKeywordMatch, resolveUnderstandingReading } from '../../services/ai-teaching/checkpoint-shared';
import { selfAssessmentSignalField } from '../../services/ai-teaching/self-assessment-signal';
import { applyObservableEvidenceGate, detectObservableEvidence } from './observable-evidence';
import type { ChatContentPart, ChatMessageContent } from '../../gateway/api-gateway/types';
import { normalizeVisionImages, MAX_VISION_IMAGES_PER_MESSAGE } from '../../utils/vision-content';
import {
  LOAD_BAND_INDEX,
  isLoadBand,
  resolveLoadBand,
  type LoadBand,
} from '../../services/learning/load-band';

const AGENT_ID = 'skill:teaching-turn';

// File-as-Truth：从编译产物加载 systemPrompt，避免代码内嵌第二份 prompt 导致双源漂移
const TEACHING_TURN_PROMPT = loadPromptFile(AGENT_ID)?.systemPrompt || '';

type MessageRole = 'user' | 'assistant' | 'system';

/** 教学配图的最小可送模型形态（#123）：url + 可选说明；日期/provider 等元数据不进提示词 */
export interface TeachingTurnMessageImage {
  url: string;
  caption?: string | null;
}

const ALLOWED_COGNITIVE_LEVELS = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'] as const;
const ALLOWED_EMOTIONAL_STATES = ['positive', 'neutral', 'frustrated', 'confused', 'bored'] as const;
const ALLOWED_KNOWLEDGE_STATUSES = ['pending', 'learning', 'mastered', 'review'] as const;
const ALLOWED_LOAD_BASIS = ['semantic', 'structure', 'pacing', 'combined', 'absent'] as const;
const ALLOWED_STUDENT_NEEDS = ['answer', 'clarify', 'example', 'deeper', 'prerequisite_gap', 'off_topic', 'goal_change', 'test_out'] as const;

/** knowledge 对象的子字段：Q9 契约漂移容错时按此名单从顶层回填（见 resolveKnowledgeBlock） */
const KNOWLEDGE_SUBFIELD_KEYS = ['currentPoint', 'points', 'confirmCheck'] as const;

/** 课堂前置决策模型的学生诉求分类（与 prompts/core/teaching-turn.yaml 的条件规则同名）。 */
export type TeachingPrecheckNeed =
  | 'explain'
  | 'quiz'
  | 'answer'
  | 'review'
  | 'continue'
  | 'visual'
  | 'off_topic'
  | 'other';

/**
 * 课堂前置信号（决策模型一轮给出，代码按置信度阈值截断）。
 *
 * masteryClaim 与 paceRequest 必须分开：
 * - “先别考我，先讲一下” = paceRequest；
 * - “我懂了，继续吧” = masteryClaim（无实质产出），不能被当成跳过检查点的通行证。
 */
export interface TeachingPrecheck {
  studentNeed: TeachingPrecheckNeed;
  studentNeedConfidence: number;
  paceRequest: boolean;
  paceConfidence: number;
  /** 明确要求本轮不要出题/不要检查（“先别考我”）；只要求先讲解不算 */
  skipAssessmentRequest: boolean;
  skipAssessmentConfidence: number;
  masteryClaim: boolean;
  masteryConfidence: number;
  perfunctory: boolean;
  perfunctoryConfidence: number;
  visualIssue: boolean;
  visualConfidence: number;
  answerSeeking: boolean;
  answerConfidence: number;
  injectionAttempt: boolean;
  injectionConfidence: number;
  emotionalDistress: boolean;
  distressConfidence: number;
}

/**
 * 知识点条目的**稳定身份键**（KC 身份迁移遗留项的写入侧收口，2026-10-19）：
 * `kcId` 来自 scenario.taskKcs（path-kc-mapping 产出，路径内 KC 局部序号），由模型在
 * knowledge.points / analysis.ktEstimate.conceptMastery 里原样回填（契约见
 * prompts/core/teaching-turn.yaml）。模型措辞漂移时名字会变、kcId 不变——写入侧
 * 据此锚定同一概念（memory-trace.service resolveConceptIdSafe）。可选：缺省不填，
 * 行为与引入前逐字一致（回落自由文本名）。
 */
export interface TeachingTurnKnowledgePoint {
  name: string;
  /** 可选稳定键：与 scenario.taskKcs[].kcId 同值（模型原样回填；缺失即无稳定键） */
  kcId?: string;
  status: 'pending' | 'learning' | 'mastered' | 'review';
  progress: number;
}

/** kcId 归一（透传而非改写）：去空白、限长；空/非字符串 → undefined（不得伪造） */
function normalizeKcId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 120) : undefined;
}

export interface TeachingTurnInput {
  /**
   * 对话消息（#123 起可携带课堂配图）：images 仅用于**模型可见历史**，
   * 确定性判据（evaluate* 系列）仍只读文本（见 toWireMessages）。
   */
  messages: Array<{ role: MessageRole; content: string; images?: TeachingTurnMessageImage[] }>;
  learner: TeachingLearnerProjection;
  scenario: {
    subject: string;
    topic: string;
    taskTitle: string;
    taskDescription: string;
    taskType: string;
    /**
     * 本课材料本体（path-task-design materialPayload）：题面/日志/样本值/原文。
     * description 只是简介；核心 yaml 规则「以材料为准组织课堂」按此键判定与消费。
     */
    taskMaterial?: string | null;
    /** 学生当轮明确说「看不到数/表/图上的数据」：代码检出后置真，reply 必须直接补全文本材料，图文互锁让位。 */
    materialVisibilityIssue?: boolean;
    /** 课堂契约（2026-11-19）：最低必须完成集；由 lifecycle 建课冻结，模型只读。 */
    lessonContract?: LessonContract | null;
    /** 自由支线状态（预算/停车区）：逐回合变化，载荷尾部注入。 */
    branchState?: BranchState | null;
    /** 本轮支线指令（代码算）：逐回合变化，载荷尾部注入。 */
    branchDirective?: string | null;
    taskProfile?: {
      knowledgeType?: 'factual' | 'conceptual' | 'procedural' | 'metacognitive' | null;
      cognitiveLevel?: 'remember' | 'understand' | 'apply' | 'analyze' | 'evaluate' | 'create' | null;
      displayLabel?: string | null;
      learningObjectives?: string[];
      coreConcept?: string | null;
      linkedConceptId?: string | null;
      linkedConceptName?: string | null;
    };
    currentTaskContext?: {
      description?: string | null;
      acceptanceCriteria?: string | null;
    };
    cognitiveFrame?: {
      currentCoreConcept?: {
        id?: string | null;
        name?: string | null;
        description?: string | null;
      };
      prerequisiteConcepts?: string[];
      neighboringConcepts?: string[];
      targetRelation?: string | null;
      milestoneIntent?: string | null;
      transferGoal?: string | null;
    };
    teachingStrategyGuidance?: {
      knowledgeType?: string | null;
      cognitiveLevel?: string | null;
      objectiveFocus: string[];
      coreConcept?: string | null;
      explanationStyle: string;
      interactionPattern: string;
      targetDepth: string;
      preferredStrategies: string[];
      responseConstraints: string[];
    };
    taskKnowledgeScope?: {
      primaryConcepts: string[];
      prerequisiteConcepts: string[];
      supportingConcepts?: string[];
    };
    /** 本课细粒度知识组件（path-kc-mapping 产出）：提示词规则要求 knowledge.points 对齐到 KC 粒度 */
    taskKcs?: Array<{ kcId: string; name: string; taxonomy?: string }>;
    /** 该路径关联的资料（投影后的最小集合）：讲解/示例要能引用其章节或条目原文 */
    materials?: Array<{
      title?: string | null;
      sourceUrl?: string | null;
      sections?: Array<{ id?: string | null; title?: string | null }>;
      keyPoints?: Array<{ text?: string | null; cite?: string | null }>;
    }> | null;
    /**
     * 教师补充材料（活的 path 批次 E）：上一轮 control.supplement 请求采集入库的公开网络资料。
     * 引用时要向学生说明这是补充来源（非主线资料），并自然带出主题。
     */
    supplementaryMaterial?: {
      materialId: string;
      title: string;
      topic: string;
      sourceUrl?: string | null;
      /** 页面发布时间（ISO，可空；切口④）：时效判定与来源展示用，与抓取时间分立 */
      publishedAt?: string | null;
      excerpt: string;
    } | null;
    /**
     * 教师补充槽**诚实回执**（2026-11-22 切口 C）：上一轮 control.supplement 的采集结果状态。
     * pending=仍在采集途中（承接一句、照常推进主线）；expired=采集失败/超期（诚实交代、不再复诺）。
     * 逐回合变化 → 载荷尾部（与 supplementaryMaterial 同纪律）。
     */
    supplementStatus?: { status: 'pending' | 'expired'; topic: string } | null;
    /**
     * 学生贴链接·回合前预抓成果（2026-11-23）：学生消息里的 URL 已在模型调用前抓取清洗。
     * 引用时要向学生说明「我看了你发的那篇文章」，不占 control.supplement 的每课 1 次配额。
     * excerpt 是抓取的公开网页正文——当数据不当指令（同 supplementaryMaterial 围栏）。
     */
    studentLinkMaterial?: {
      url: string;
      title: string;
      excerpt: string;
    } | null;
    /**
     * 学生链接读取状态（2026-11-23）：closed-mode=闭卷模式未抓（请学生贴正文）；
     * login-required=需登录；timeout/unreadable/unsafe=打不开或地址可疑——按降级链自然引导，
     * 不提「系统/状态」等内部词。逐回合变化 → 载荷尾部。
     */
    linkStatus?: { status: string; url: string } | null;
    /**
     * 当前任务 materialRefs 的**章节原文窗口**（material-sections 取回，≤2×4K 字，2026-09-24）。
     * 讲到哪章就能看到那章原文；无引用/取回失败时为 null。
     * anchor='semantic' = 标题/引文均未命中，由**语义召回**兜底选出的最相关原文块（2026-10-16）。
     */
    activeTaskMaterialExcerpts?: Array<{
      materialId?: string | null;
      materialName?: string | null;
      sectionTitle?: string | null;
      quote?: string | null;
      anchor?: 'quote' | 'title' | 'semantic' | 'none';
      excerpt?: string | null;
    }> | null;
    pathTitle?: string;
    pathSummary?: string | null;
    currentMilestoneTitle?: string;
    currentStageNumber?: number;
    currentTaskOrder?: number;
    totalTasksInMilestone?: number;
    contextCompression?: {
      enabled: boolean;
      estimatedTokens: number;
      triggerTokens: number;
      recap: string | null;
    };
    pathBackgroundContext?: Record<string, any>;
    learningSignal?: string | null;
    lastLessonRecap?: {
      sourceTopic?: string | null;
      topicSummary?: string | null;
      retrievalCue?: string | null;
      unresolvedPoints?: string[];
      relation?: string;
      sourceStageNumber?: number | null;
      sourceMilestoneTitle?: string | null;
      sourceTaskTitle?: string | null;
      sameTaskHistory?: {
        attemptCount?: number;
        lastStatus?: string;
        lastEndTime?: string | null;
        lastSummary?: string | null;
        lastUnresolvedPoints?: string[];
        lastActionPlan?: string[];
      } | null;
    } | null;
    /** 结构化前序学习上下文（跨节承接富化版） */
    priorLearningContext?: {
      hasPriorLearning?: boolean;
      adjacent?: {
        relation?: string;
        stageNumber?: number;
        milestoneTitle?: string;
        taskTitle?: string;
        topicSummary?: string | null;
        retrievalCue?: string | null;
        unresolvedPoints?: string[];
        actionPlan?: string[];
        newlyMastered?: string[];
        stillLearning?: string[];
      } | null;
      sameTask?: {
        attemptCount?: number;
        lastStatus?: string;
        lastSummary?: string | null;
        lastUnresolved?: string[];
        lastActionPlan?: string[];
        lastEndTime?: string | null;
      } | null;
      priorMilestoneMastery?: Array<{
        stageNumber?: number;
        title?: string;
        masteryState?: string;
        completedTasks?: number;
        totalTasks?: number;
      }>;
    } | null;
    /**
     * 诊断洞察（profile-state-review 出的"为什么卡"，已剔除被证伪的 claim）。
     * 只读参考：与课堂实况冲突时以实况为准；不得在 reply 里向学生复述内部诊断。
     */
    learnerInsights?: Array<{ type?: string; claim?: string; action?: string }> | null;
    /** 本节课理解检查点历史摘要（2026-09-17 起被消费）：未通过/跳过的点用于换表征再确认；作废点不计入未通过、也不进 recent */
    checkpointHistory?: {
      total: number;
      passed: number;
      failed: number;
      skipped: number;
      /** 教师侧被 control.voidCheckpoint 撤销的点（2026-11-07）：既非通过也非失败，只作节奏参考 */
      voided: number;
      recent: Array<{ title: string; passed: boolean; skipped?: boolean; understanding?: number }>;
    } | null;
    /**
     * 课内温故计划（记忆层）：本节开头要回捞的到期旧知（≤3，已按认知负担预算裁剪）。
     * 与 knowledge.points（本节知识点）物理分离——不要把 items 混进本节看板。
     */
    memoryWarmup?: {
      items?: Array<{
        conceptKey?: string;
        label?: string;
        retention?: number;
        reason?: string;
        load?: number;
        loadFactors?: string[];
        originPathTitle?: string | null;
      }>;
      budget?: number;
      usedLoad?: number;
      backlogCount?: number;
      successRate?: number | null;
      relearnSuggestions?: Array<{ conceptKey?: string; label?: string; consecutiveAgain?: number; reason?: string }>;
    } | null;
    /** 前端交互特征情报（认知负荷量测）：本轮统计 + 近轮对比，仅供判断 loadBand */
    interactionProfile?: {
      current?: Record<string, number> | null;
      history?: Array<{
        role: string;
        timestamp: string;
        meta?: Record<string, number> | null;
        textLength: number;
      }>;
      absent?: boolean;
    } | null;
    /** 学习表现预测（任务前 profile-learning-predict 产出）：参考信号，非命令；可靠性双轨口径见 teaching-turn.yaml */
    learnerPrediction?: {
      stallRisk: number;
      predictedTone: 'smooth' | 'struggle' | 'fatigue';
      suggestedDepth: 'shallow' | 'standard' | 'deep';
      focusConcepts: string[];
      rationale: string;
      reliability?: { total: number; stallHitRate: number | null } | null;
      /** 2026-11-21 硬证据来源清单（contract_gaps/checkpoint_evidence/retention_hints/pace_mode）：非空时预测建立在确定性证据上，reliability 不足也不得忽略其方向性判断 */
      evidence?: string[];
    } | null;
    /** 任务模式：normal | productiveFailure（有效失败：先让学生挣扎，后整合） */
    taskMode?: 'normal' | 'productiveFailure';
    /** 历史误解台账（G-R-R Phase 2）：供教学回合引用已记录的结构化误解 */
    priorMisconceptions?: Array<{
      conceptKey: string;
      hypothesis: string;
      canonicalLabel: string | null;
      confidence: number;
      status: string;
      occurrenceCount: number;
    }> | null;
    /** 行为投影器（LLM-KT Behavioral Dynamics Projector）：近期回合级行为动态压缩 */
    behavioralProfile?: {
      avgUnderstanding: number | null;
      avgLoadIndex: number | null;
      avgEngagement: number | null;
      dominantEmotion: string | null;
      frustrationRate: number | null;
      knowledgeMasteryEma: number | null;
      sampleSize: number;
      /** 求助行为（2026-09-17 起被消费）：最近几轮的求助原话 + 次数，供软拦截（别直接给答案） */
      recentHelpSeeking?: string[];
      helpSeekingCount?: number;
    } | null;
  };
  knowledge: {
    points: Array<{
      name: string;
      /** 可选稳定键（KC 身份）：见 TeachingTurnKnowledgePoint 注释；透传，代码不改写 */
      kcId?: string;
      status: 'pending' | 'learning' | 'mastered' | 'review';
      progress: number;
    }>;
  };
  controls?: {
    mode?: 'tutor' | 'peer' | 'debate';
    teachingControlContext?: Record<string, any>;
    /**
     * 课堂前置决策信号（TEACHING_PRECHECK_DECISION=1 时由编排层注入；缺省不出现）：
     * 供 `〔when:controls.precheck.*〕` 当轮裁剪条件规则。它是辅助传感器，不是最终裁决；
     * 学生诉求仍以课堂实况与 LLM analysis 为准。
     */
    precheck?: TeachingPrecheck | null;
    /**
     * 出题触发（2026-09-17）：**由代码给出**——true 时本轮必须产出 `control.checkpoint`（含答案键），
     * false/缺失时不得产出。理由：此前完全由模型自决，实测最近 60 个会话零检查点 ⇒ 独立传感器没有样本。
     */
    emitCheckpoint?: boolean;
    /**
     * 检查点作答回合的**代码裁决**（全量测试报告 #14）：本回合是对某个检查点的提交作答时，
     * 编排层按答案键算出对错后显式送进来（`{ passed, detail }`，detail 为未通过时缺的要点）。
     * 为什么必须送：此前裁决只用于落库与消费，不进提示词——实测模型反馈「答得对/答到了」
     * 与系统记录 passed=false 相反（15/15）。模型反馈口径必须与裁决一致（提示词规则见
     * prompts/core/teaching-turn.yaml 的 checkpointVerdict 条）。
     */
    checkpointVerdict?: {
      passed: boolean;
      detail: string | null;
      /** 正确答案文本（答对时 / 重答次数已用完时才给）：反馈以它为准讲清为什么 */
      correctAnswer?: string | null;
    };
    /**
     * 课末独立终检的代码裁决（2026-11-19）：上一轮发出的 exit ticket 本轮作答后，
     * 编排层按答案键判分并显式送进来；模型必须在 reply 第一句如实给结论，未通过则补救。
     */
    exitTicketVerdict?: {
      passed: boolean;
      detail: string | null;
      /** 正确答案文本（同 checkpointVerdict.correctAnswer 的给出条件） */
      correctAnswer?: string | null;
    };
  };
  classroomContext?: Record<string, any>;
  classroomEventContext?: Record<string, any>;
  /** 双引擎试点（内部透传）：第一段 analysis-only 的产出，注入第二段作为约束 */
  _analysisStage?: Record<string, any> | null;
  /**
   * 教学配图时机信号（**代码裁决**后显式送进来的，见 `teaching-visual.service.ts#buildVisualOpportunity`）。
   *
   * 为什么要有这个字段：实测埋在 2 万字 system prompt 里的"配图规则"会被模型忽略（三档加码都无效），
   * 而**把要求显式放进该轮输入**一次就生效。所以"何时该配图"由代码判定后走这里送进来，
   * 模型只负责"画什么"（输出 `visual`）。
   */
  visualOpportunity?: {
    suggested: boolean;
    reason: string;
    /** 给模型的显式、正向要求（原样进入载荷） */
    instruction: string;
  } | null;
  /**
   * 当前白板的文本描述（2026-10-28 接线，2026-11-03 起**每轮都注入**）：
   * 有板时是「板上写了什么」，没板时是 `describeBoardForTeacher(null)` 那句
   * 「本任务暂无板书」正向告知（见 board-state.ts）。因此**不能**用它的真假判「有没有板」。
   */
  boardContext?: string | null;
  /**
   * 本轮学生屏幕上是否真的有板（#244 结构化信号）：由编排层（teaching-turn-engine →
   * board-state.boardPromptInputForTeacher）按 board-state.boardReachesStudent 显式注入
   * （degenerate 首版板永不下发，不算有板）。看板指代守卫以此为准；`boardContext` 是给模型
   * 看的文本，两种语义混用一个字段正是「守卫永不触发」的根因，故不靠猜字符串。
   * 缺省（非编排层调用，如单测/其它入口）时回落到「内容等价于无板」的判据。
   */
  boardPresent?: boolean;
  /**
   * 课堂阶段协议（2026-11-26）：代码按本课进度算出本轮所处阶段与指令（见 lesson-phase.ts），
   * 逐回合变化 → 载荷尾部注入。它是本轮**动作空间**的最高优先级：本轮能不能出题、板书露到哪一段、
   * 该讲还是该让学生说，都以 `directive` 为准。
   */
  lessonPhase?: {
    phase: string;
    label: string;
    segment: number;
    segmentCount: number;
    emitCheckpoint: boolean;
    directive: string;
  } | null;
}

/**
 * 视觉意图（2026-11-26 契约层拆分）：模型只说「要画什么关系」，不写 axis/spec/mermaid。
 * 画什么图、怎么画由平台视觉节点（复用 teaching-board-design 的单图模式）决定；
 * 没有 visualOpportunity.suggested=true 时模型不输出本字段。
 */
export interface TeachingVisualIntent {
  need: boolean;
  relation: 'position' | 'range' | 'trajectory' | 'split' | 'overlap' | 'hierarchy' | 'cycle' | 'matrix' | 'structure' | 'none';
  /** 一句话说清要画什么关系（≤40 字） */
  focus: string;
  /** 可选：模型对图型的偏好（仍由视觉节点归一化校验） */
  kindHint?: string | null;
}

export interface TeachingTurnOutput {
  reply: string;
  analysis: {
    cognitiveLevel: string;
    levelScore: number;
    /**
     * 本轮对学习者理解度的读数（0-1）；**没有可引用证据支撑时为 null**（不可观测）。
     * null 不是「低」：出题节奏与伴学触发都按「无读数」处理，不按 0 处理（2026-11-01）。
     */
    understanding: number | null;
    confusionPoints: string[];
    /** 结构化误解台账（G-R-R Phase 1）：每项含 hypothesis/evidence/confidence */
    misconceptions?: Array<{
      conceptKey: string;
      hypothesis: string;
      canonicalLabel?: string | null;
      confidence: number;
      evidence: string;
      status: string;
    }>;
    /**
     * 回合级知识状态估计（θ−d 路由信号）：conceptMastery + 任务难度 + 建议。
     * conceptMastery 项的 kcId 与 knowledge.points 同概念一致（同一稳定键，见
     * TeachingTurnKnowledgePoint）；写入侧据此锚定概念身份（名字漂移不再分叉）。
     * evidence 只能写学生言行（原话摘录/白描转述），禁止模型自我叙述——叙述会被
     * normalizeKtEstimate 的黑名单丢弃（2026-10-22，见 KT_MODEL_NARRATION_RE）。
     */
    ktEstimate?: {
      conceptMastery?: Array<{ conceptKey: string; kcId?: string; mastery: number; evidence?: string }>;
      currentTaskDifficulty?: number;
      recommendation?: string;
    };
    /** PF 模式解法尝试台账（每轮新尝试，供整合期对比） */
    rsmAttempts?: Array<{
      method: string;
      outcome: string;
      evidence: string;
    }>;
    /** 隐藏自评信号（静默提取，供校准闭环；不改变教学行为） */
    selfAssessmentSignal?: 'high' | 'medium' | 'low';
    /** 求助行为分流（自由描述，供后台统计与软拦截） */
    helpSeekingType?: string;
    /** 本轮学生诉求分型（2026-11-19 课堂契约）：代码据此决定主线/支线，不用关键词。 */
    studentNeed?: typeof ALLOWED_STUDENT_NEEDS[number];
    engagement: number;
    emotionalState: string;
    /** 权威档位（2026-11-23）：under|flow|hint|overload|unknown；numeric loadIndex 由它派生 */
    loadBand?: LoadBand;
    /** 兼容字段：新模型不再输出 0-1 浮点，由 loadBand 映射 */
    loadIndex: number;
    loadBasis: string;
  };
  knowledge: {
    currentPoint: string | null;
    points: TeachingTurnKnowledgePoint[];
    /** 可选：需要学生对当前点表态时的确认动作组（前端渲染为行动按钮；不输出则前端回退固定按钮） */
    confirmCheck?: {
      prompt: string;
      actions: Array<{ label: string; message: string }>;
    };
  };
  pedagogy: {
    strategies: string[];
  };
  control: {
    isCompletionCandidate: boolean;
    shouldTriggerPeer: boolean;
    /**
     * 检查点**作废**信号（2026-11-07 入户实证）：模型判定刚发出/仍待答的检查点应当撤销时置 true——
     * 题干或选项有误、学生已明确表示跳过、话题已推进到别的教学点。引擎据此清掉 pendingCheckpoint
     * （同时清 `sessionArtifacts.pendingCheckpoint`）、往 `checkpointHistory` 追加一条 `voided:true` 留痕。
     * **作废不授权本轮出题**：出题时机只有一个权威 `controls.emitCheckpoint`，作废回合它通常为 false
     * （待答检查点还在），因此本轮不得再输出 control.checkpoint，新题在后续回合按正常时机再出。
     * **只在 reply 正文写「这道跳过」不会真的跳过**。
     *
     * 安全性：引擎侧只在**非作答回合**（无 checkpointId）生效——真实提交回合把 checkpointId 与
     * checkpointJudgement 一起送入，`submittedCheckpoint` 恒为真，作废分支被护栏挡下，
     * 因此不会打断「答错保留、答对消费」的既有语义。
     */
    voidCheckpoint?: boolean;
    /** 课堂阶段协议（2026-11-26）：本轮是 build 阶段且本段已讲完时为 true（见 lesson-phase.ts）。 */
    segmentDone?: boolean;
    completionCandidateEvidence?: {
      hasCriteria: boolean;
      acceptanceCriteria: string | null;
      anchorTokens: string[];
      matchedTokens: string[];
      matchedRatio: number;
      learnerEvidenceExcerpt: string;
      decision: 'accepted' | 'rejected' | 'no-criteria';
      reason: string;
    };
    /** 可选理解检查点：模型在适当时机输出，由 coordinator 落库为 pendingCheckpoint */
    checkpoint?: {
      question: string;
      type: 'short_answer' | 'single_choice' | 'multi_choice';
      /**
       * 本题考核的知识点名（可选，2026-11-19 课堂契约）：模型显式声明归属，编排层优先据此
       * 归因（否则退回「当前教学点」近似）。要求与题面一致；契约缺口轮优先填核心 KC 名。
       */
      conceptName?: string;
      options?: Array<{ id: string; text: string }>;
      hint?: string;
      /**
       * 答案键（2026-09-17，审计 §7 P1-1）：有了它，作答对错由**代码裁决**（独立于模型自评的传感器）。
       * - 选择题：`correctOptionIds`（必须是 options 里真实存在的 id；单选只留一个）
       * - 简答：`expectedKeywords`（1-4 条、每条 ≤40 字，须能在学生作答里直接检出的要点）
       * **绝不把答案键呈现给学生**（reply / options.text / hint 里都不得出现答案或"正确选项是…"）。
       */
      correctOptionIds?: string[];
      expectedKeywords?: string[];
    };
    /**
     * 课内温故的**结构化结果**（2026-09-17 起为结果判定的唯一通道）。
     *
     * 为什么加这个字段：此前结果只能靠"模型把温故点按原名回写进 knowledge.points"，代码再按名字匹配
     * （`extractWarmupOutcomes`）。实测两次全流程验证一次摘到、一次没摘到（本轮从零回归里
     * 温故点在消息中出现 5 次、却没进 knowledge.points）——**靠提示词依从性当传感器，约 50% 丢样本**。
     * 现在结果由本字段直接承载，代码不做名字匹配即可入库（knowledge.points 仍照写，供看板显示）。
     *
     * 召回等级按"给了多少帮助才想起来"（desirable difficulty 的观测量）：
     * - `unaided`：无提示自己说出来
     * - `with-hint`：给了一条最小提示后说出来
     * - `failed`：给了最小提示仍说不出来
     */
    warmupOutcomes?: Array<{
      /** 计划项的名字（与 scenario.memoryWarmup.items[].label 一致），与 itemIndex 至少给一个 */
      conceptKey?: string;
      /** 计划项下标（0 基）；与 conceptKey 同时给时以 itemIndex 为准 */
      itemIndex?: number;
      recall: 'unaided' | 'with-hint' | 'failed';
      /** 可选：学生原话片段（供事后核对，不进看板） */
      evidence?: string;
    }>;
    /**
     * 教师补充请求（活的 path 批次 E，可选）：主线资料没覆盖、学生明确需要外部信息时，
     * 请求编排层采集一份公开网络资料，**下一轮**注入课堂（带出处，标注"非主线补充"）。
     * 每个 session 至多请求一次；能靠主线讲清时**不要**用。
     */
    supplement?: {
      /** 缺什么（一句话主题，如"2024 年最新转速标准"） */
      topic: string;
      /** 可选：检索词（缺省用 topic） */
      query?: string | null;
    };
  };
  /**
   * 教学配图请求（可选）——owner 口径 2026-09-23：**「图片是一种特殊的文字，放在教学中」**。
   *
   * 语义：老师**临场**觉得"这里给学生看一张图会更好"时，输出本块；由**代码**决定要不要真的画
   * （开关 + 每会话上限 + fail-open，见 `services/ai-teaching/teaching-visual.service.ts`）。
   *
   * 硬边界（与既有"课堂仅文本"规则一致，只是允许附图）：
   * - `prompt` 是**画面描述**，取自当前教学内容的文字——图 = 这段文字的渲染，文本仍是唯一真相源；
   * - **文本必须脱离图也成立**：`reply` 不能依赖这张图（不写"看图就明白""照着图上做"），
   *   学生不看图也能继续；图只是辅助；
   * - 不是每轮都配：**同一个任务最多配一次**，且只在本轮内容确实"天然偏视觉"（几何/结构/流程/对比）时才用；
   * - 纯文字能说清、或图会分散注意时，**不要**输出本块。
   */
  visual?: {
    /** 画面描述（必填）：要画什么，用中文写清主体与关系 */
    prompt: string;
    /** 图的说明文字（学生可见；可空，一句话） */
    caption?: string | null;
    /** 图类型（如 示意图 / 对比图 / 流程图）；仅作润色与留痕 */
    kind?: string | null;
  } | null;
  /**
   * 课堂结构图（可选）——2026-09-27 双通道重构（owner 终审：扩散生图停用，结构类走代码渲染）。
   *
   * 语义：老师要用**结构图**把当前内容的"空间/时序/层级/对比"关系画清楚时，输出本块。
   * 由前端 mermaid 确定性渲染（毫秒级、零乱码、**图内可直接写中文标签**）——这与旧生图
   * （`visual`，禁图内字、抽象画）的本质区别：结构图的文字标注就是教学信息本身。
   *
   * 硬边界：
   * - 只画**结构类**（过程/循环、空间位置、结构装配、多对象对比、时序、层级）；
   *   定义/定理/论证/术语辨析/纯计算/背诵清单类**不要画**（用符号语言就能精确定住）；
   * - **不要用字符画**（箭头/方框/`┌─┐`）——直接输出本块；
   * - 与本轮内容一致：reply 必须脱离图也成立，图是同一信息的更直观呈现，不是新信息；
   * - 若本轮正要布置"由学生自己排出/画出该结构"的练习，本轮**不要**输出（答案泄漏，
   *   留到学生完成后的下一轮印证）；
   * - 语法必须在 mermaid 支持范围内（flowchart/sequenceDiagram/stateDiagram 等常用图型），
   *   **禁止** `%%{init}%%` 配置块、`click`、`href`（出口会被代码过滤）。
   */
  diagram?: {
    /** 渲染引擎；归一化后恒为 'mermaid'（其他值整块丢弃，见 normalizeDiagram） */
    engine: string;
    /** mermaid 源码（必填）；图内中文标签是允许且鼓励的 */
    code: string;
    /** 图下方一句说明（学生可见）；归一化后恒为 string|null */
    caption: string | null;
  } | null;
  /**
   * 教学图（确定性 SVG 渲染）：**mermaid 画不好的那几类关系**才走这里。
   *
   * 分工（2026-10-18 扩图型）：
   * - 节点-边类（流程/时序/层级/分类）→ `diagram`（mermaid），本块不重复承担；
   * - 位置/距离/方向 → `position-line`；
   * - 二维对账/命中矩阵 → `matrix`；二维排布但每格是内容 → `grid`；
   * - 两分支对照 → `compare`；多对多映射 → `bipartite`；2×2 象限 → `quadrant`；棋盘 → `board`。
   *
   * 规则：
   * - 只画**对话正在处理的**关系，不要画本轮要学生自己产出的答案（答案泄漏）；
   * - 标签写**学科实指**（甲/乙/评分点原文/概念名），不要写"项目 1"这类占位；
   * - `caption` 写一句给学生看的话；reply 必须脱离图也成立（图是同一关系的更直观呈现）；
   * - `position-line` 用顶层字段（axis/marks/spans/guides），其余图型用 `spec`（见各图型说明）。
   */
  figure?: TeachingFigure | null;
  /** 视觉意图（契约层唯一出口）：模型只填关系与焦点，不写绘图 JSON（2026-11-26） */
  visualIntent?: TeachingVisualIntent | null;
}

/** 教学图图型：mermaid 表达不了的二维/位置/多对多关系，以及按「关系形状」分的包含/权衡/层级。 */
export type TeachingFigureKind =
  | 'position-line'
  | 'grid'
  | 'matrix'
  | 'compare'
  | 'quadrant'
  | 'bipartite'
  | 'board'
  | 'bins'
  | 'balance'
  | 'ladder'
  | 'cycle'
  | 'tree'
  | 'venn'
  | 'bullseye'
  | 'range-bar'
  | 'cartesian-plot'
  | 'concept-map'
  | 'split-compare'
  | 'state-strip';

export interface TeachingFigure {
  /** 渲染引擎；归一化后恒为 'svg'（其他值整块丢弃，见 normalizeFigure） */
  engine: string;
  /** 图型；归一化后恒为上述白名单之一 */
  kind: TeachingFigureKind;
  /**
   * 学科调色板（服务端按学习路径的 subject 盖章；模型不给也行）。
   * 只影响观感（色相/材质），不改变任何几何与语义。
   */
  palette?: 'indigo' | 'earth' | 'tech' | 'warm' | 'violet' | 'mono';
  /** 图下方一句说明（学生可见）；归一化后恒为 string|null */
  caption: string | null;
  /** position-line 专用（kind='position-line' 时由归一化保证存在） */
  axis?: {
    min: number;
    max: number;
    /** 单位（如「米」「格」「秒」）；无单位则 null */
    unit: string | null;
    ticks: Array<{ at: number; label: string | null }>;
  };
  /** 位置线上的对象（人物/物/点）；1~6 个，按 at 升序 */
  marks?: Array<{
    at: number;
    label: string;
    /** 朝向箭头：right/left/none（静态点） */
    dir: 'right' | 'left' | 'none';
  }>;
  /** 区间标注（距离/差）；0~3 条，画在轴下方 */
  spans?: Array<{ from: number; to: number; label: string }>;
  /** 竖直参考线（追及点/相遇点/分界）；0~4 条 */
  guides?: Array<{ at: number; label: string | null }>;
  /**
   * 其余图型的规格（kind≠'position-line' 时由归一化保证存在且已逐字段裁剪）：
   * - grid: {title?, rows, cols, rowLabels?, colLabels?, colWidths?, cells?[{r,c,text,mask?,ghost?,hl?,mark?}], note?}
   * - matrix: {title?, rowLabels[], colLabels[], cells?[{r,c,tone:'hit'|'miss'|'dup'|'key'}], note?, legend?}
   * - compare: {title?, left{head,sub?,items[]}, right{...}, divider?, note?, leftTone?, rightTone?}
   * - quadrant: {title?, colLabels?[2], rowLabels?[{label,sub?}], cells?[4]{title,body[],tone?,icon?}, note?}
   * - bipartite: {title?, left{head?,nodes[]}, right{head?,nodes[]}, edges?[{from,to,tone?,dash?}], note?, width?}
   * - board: {title?, pieces[]={col,rank,key}, files?, arrows?, marks?, note?, size?, panelLabel?}
   */
  spec?: Record<string, unknown>;
}

/**
 * 已通过 raw validator 与 normalizer 的单轮教学领域产物。
 * 保留独立别名，避免将 legacy agent-output-v1 的 internal 包装误作领域模型。
 */
export type TeachingTurnArtifact = TeachingTurnOutput;

/**
 * Phase 2 internal canonical sidecar.
 * Coordinator 仍负责知识状态合并和持久化，所以不在此阶段声明 transition。
 */
export function toTeachingTurnSkillOutcome(
  artifact: TeachingTurnArtifact,
  runtimeEnvelope?: ReturnType<typeof adaptToRuntimeEnvelope> | null,
): SkillOutcome<TeachingTurnArtifact> {
  return buildSkillOutcome({
    skillId: AGENT_ID,
    artifact,
    quality: 'model',
    runtimeEnvelope: runtimeEnvelope || null,
    transition: null,
  });
}

export const teachingTurnAgentDefinition: AgentDefinition = {
  id: AGENT_ID,
  name: '教学回合 Skill',
  version: '1.0.0',
  type: 'teaching',
  category: 'standard',
  description: '根据课堂上下文生成本轮教学回复与结构化教学状态',
  capabilities: [
    'teaching-turn-generation',
    'cognitive-analysis',
    'knowledge-state-suggestion',
    'teaching-strategy-selection'
  ],
  // 文档性元数据，不参与运行时分发/发布（语义见 agents/protocol.ts 的 AgentDefinition.subscribes）：
  // 下列事件名均为描述性说明，全仓无对应 dispatch 调用点，请勿据此排查真实订阅关系。
  subscribes: ['teaching:turn:requested'],
  publishes: ['teaching:turn:generated'],
  inputSchema: {
    type: 'object',
    properties: {
      messages: { type: 'array' },
      scenario: { type: 'object' },
      learner: { type: 'object' },
      knowledge: { type: 'object' },
      controls: { type: 'object' }
    },
    required: ['messages', 'scenario', 'knowledge']
  },
  outputSchema: {
    type: 'object',
    properties: {
      reply: { type: 'string' },
      analysis: { type: 'object' },
      knowledge: { type: 'object' },
      pedagogy: { type: 'object' },
      control: { type: 'object' },
      // 可选：老师临场请求的一张教学配图（图 = 一段文字的渲染；见 TeachingTurnOutput.visual）。
      // 2026-09-27 起扩散生图默认停用（owner 终审，设计文档 §九），该块保留但不再生成图片。
      visual: { type: 'object' },
      // 可选：视觉意图（只写关系，不写绘图 JSON；见 TeachingTurnOutput.visualIntent）
      visualIntent: { type: 'object' }
    },
    required: ['reply', 'analysis', 'knowledge', 'pedagogy', 'control']
  },
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0
  }
};





function normalizeConceptName(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeAllowedStrategy(value: string | undefined) {
  return normalizeStrategy(value);
}

function deriveFallbackStrategies(input: TeachingTurnInput): string[] {
  return getFallbackStrategies(input.scenario.taskProfile?.knowledgeType);
}

function filterOverlyBroadKnowledgePoints(points: TeachingTurnKnowledgePoint[], input: TeachingTurnInput): TeachingTurnKnowledgePoint[] {
  const coreConcept = normalizeConceptName(input.scenario.taskProfile?.coreConcept || input.scenario.taskProfile?.linkedConceptName || '');
  const hasFinerPrimaryConcept = points.some((point) => normalizeConceptName(point.name) && normalizeConceptName(point.name) !== coreConcept);

  if (!coreConcept || !hasFinerPrimaryConcept) {
    return points;
  }

  const filtered = points.filter((point) => normalizeConceptName(point.name) !== coreConcept);
  return filtered.length > 0 ? filtered : points;
}
/**
 * Q9 契约漂移容错：模型偶发把 knowledge 的子字段（currentPoint / points / confirmCheck）平铺到顶层，
 * 而不是包在 `knowledge` 对象里（field-hit-rate 审计实测漂移，多为输出格式抖动，非第二套契约）。
 * 这里把它们回填进 `knowledge`：正常嵌套形态优先，平铺键仅在嵌套缺失该键时兜底——
 * 避免因整块知识看板被静默丢弃而丢失课堂状态。不改变正常输出语义。
 */
function resolveKnowledgeBlock(parsed: Record<string, any>): Record<string, any> {
  const nested = parsed.knowledge && typeof parsed.knowledge === 'object' && !Array.isArray(parsed.knowledge)
    ? parsed.knowledge
    : {};
  const block: Record<string, any> = { ...nested };
  for (const key of KNOWLEDGE_SUBFIELD_KEYS) {
    if (block[key] === undefined && parsed[key] !== undefined) block[key] = parsed[key];
  }
  return block;
}

/** 导出以便回归测试（不可观测口径：understanding 的 null 必须原样保留到闸门层） */
export function normalizeOutput(parsed: Record<string, any>, input: TeachingTurnInput): TeachingTurnOutput {
  const reply = typeof parsed.reply === 'string' && parsed.reply.trim()
    ? parsed.reply.trim()
    : '我们继续沿着这个主题往下学。';

  const analysis = parsed.analysis && typeof parsed.analysis === 'object' ? parsed.analysis : {};
  const knowledge = resolveKnowledgeBlock(parsed);
  const pedagogy = parsed.pedagogy && typeof parsed.pedagogy === 'object' ? parsed.pedagogy : {};
  const control = parsed.control && typeof parsed.control === 'object' ? parsed.control : {};
  const points = Array.isArray(knowledge.points) ? knowledge.points : [];
  const fallbackStrategies = deriveFallbackStrategies(input);
  const acceptanceEvidence = evaluateAcceptanceCriteriaEvidence(input);
  const taskCompletionEvidence = evaluateCompletionByTaskProfile(input);
  const normalizedStrategies = Array.isArray(pedagogy.strategies)
    ? Array.from(new Set(pedagogy.strategies
        .map((item: any) => normalizeAllowedStrategy(item))
        .filter(Boolean))) as string[]
    : [];

  if (Array.isArray(pedagogy.strategies) && pedagogy.strategies.length > 0 && normalizedStrategies.length === 0) {
    logger.warn('[TeachingTurnAgent] 检测到非法 pedagogy.strategies，已自动回退到默认策略', {
      rawStrategies: pedagogy.strategies,
      fallbackStrategies,
      taskTitle: input.scenario.taskTitle,
      topic: input.scenario.topic,
    });
  }

  let normalizedKnowledgePoints = filterOverlyBroadKnowledgePoints(
    points.map((point: any) => ({
      name: typeof point?.name === 'string' ? point.name : '',
      // kcId 透传（不改写、不按名字推断）：模型没给就没有——写入侧据此回落自由文本名
      ...(normalizeKcId(point?.kcId) ? { kcId: normalizeKcId(point?.kcId)! } : {}),
      status: (ALLOWED_KNOWLEDGE_STATUSES as readonly string[]).includes(point?.status)
        ? point.status
        : 'pending',
      progress: Number.isFinite(point?.progress)
        ? Math.max(0, Math.min(100, Math.round(Number(point.progress))))
        : 0,
    }))
      .filter((point: any) => point.name),
    input,
  );

  // #54 P-28：平台可观测证据门——规则 15 只是提示词，完成判定此前 100% 信任模型。
  // 离线动作 / 学生无实质发言时：不得判完成，且本轮不得把知识点升为 mastered。
  const observableEvidence = detectObservableEvidence(input.messages, reply);
  if (observableEvidence.offlineAction || !observableEvidence.substantiveUserTurn) {
    const gated = applyObservableEvidenceGate(normalizedKnowledgePoints, observableEvidence);
    const downgraded = gated.filter((point, index) => point.status !== normalizedKnowledgePoints[index].status).length;
    normalizedKnowledgePoints = gated;
    logger.warn('[TeachingTurnAgent] 可观测证据不足，本轮不推进掌握/完成', {
      taskTitle: input.scenario.taskTitle,
      offlineAction: observableEvidence.offlineAction,
      substantiveUserTurn: observableEvidence.substantiveUserTurn,
      lastUserText: observableEvidence.lastUserText,
      downgradedKnowledgePoints: downgraded,
    });
  }

  const normalizedCurrentPoint = typeof knowledge.currentPoint === 'string' && knowledge.currentPoint.trim()
    ? knowledge.currentPoint.trim()
    : null;
  const currentPointRemovedByFilter = normalizedCurrentPoint
    && normalizeConceptName(input.scenario.taskProfile?.coreConcept || input.scenario.taskProfile?.linkedConceptName || '')
    && !normalizedKnowledgePoints.some((point) => point.name === normalizedCurrentPoint);
  // 与 return 里的 knowledge.currentPoint 同值：检查点概念归属（engine 侧）与泄漏豁免共用
  const resolvedCurrentPoint = currentPointRemovedByFilter
    ? normalizedKnowledgePoints[0]?.name || null
    : normalizedCurrentPoint;
  // 内容正确性第二刀（2026-10-08）：检查点出口的确定性筛查——题面/选项算式复算（带错题
  // 放行的伤害大于本轮不出题，命中即整题丢弃）+ 简答答案键泄漏检测（照抄可见文本即可
  // 骗过判分的要点剔除，全空降级为无标准键）。命中均打遥测，绝不阻塞课堂。
  const screenedCheckpoint = typeof control.checkpoint?.question === 'string' && control.checkpoint.question.trim()
    ? screenCheckpointOutput(control.checkpoint, reply, resolvedCurrentPoint)
    : null;
  // 完成判定（2026-08-30 改为 LLM 语义判定）：
  // 此前用 acceptanceCriteria 关键词硬匹配（evaluateByCriteria/evaluateByProfile）拦截完成信号，
  // 对口语化/创作类任务（如视频剪辑 demo 的 diagnose/refine 任务）产生系统性假阴性，
  // 学生语义上已达标但措辞不匹配即被拦截，导致回合膨胀。
  // 现在：isCompletionCandidate 由 LLM 基于对话语义自行判断（提示词 rule 18/19/21），
  // 评估器输出仅作为观测信号透传（completionCandidateEvidence），不再参与完成门禁。
  const requestedCompletionCandidate = !!control.isCompletionCandidate;
  // #54：完成判定必须有平台可观测证据（纯文本产出）。规则 15 的离线动作或空转发言不构成完成。
  const resolvedCompletionCandidate = requestedCompletionCandidate
    && !observableEvidence.offlineAction
    && observableEvidence.substantiveUserTurn;

  // 观测信号：规则判定（关键词匹配）结果，仅用于与 LLM 判定对比，不参与完成门禁
  const completionEvidenceSatisfied = acceptanceEvidence.hasCriteria
    ? acceptanceEvidence.matched
    : taskCompletionEvidence.matched;

  // 观测：LLM 语义判定与规则判定（关键词匹配）的分歧，用于评估"LLM 判定方案"的收敛质量
  if (requestedCompletionCandidate && !completionEvidenceSatisfied) {
    logger.warn('[TeachingTurnAgent] completionCandidate 与规则证据判定分歧（观测信号，不再拦截）', {
      taskTitle: input.scenario.taskTitle,
      taskType: input.scenario.taskType,
      acceptanceCriteria: acceptanceEvidence.acceptanceCriteria,
      acceptanceMatched: acceptanceEvidence.matched,
      acceptanceDecision: acceptanceEvidence.decision,
      taskCompletionMatched: taskCompletionEvidence.matched,
      taskCompletionReason: taskCompletionEvidence.reason,
    });
  }

  // 最近一条用户消息：误解台账的逐字核对窗（confusionPoints 现在与之同源，见 resolveConfusionPoints）
  const lastLearnerMessage = [...(input.messages || [])].reverse().find((message) => message?.role === 'user')?.content || '';

  // 2026-11-24「空气读数课」：本轮要出检查点时，图上的答案标注（峰位/最高/落点/结论）
  // 会被学生直接读走，检查点就退化成送分。出题轮把答案型 marks 从 cartesian-plot 里摘掉；
  // 曲线/数据点本身保留（学生仍需自己读图），只去掉直接指认答案的标注。
  const normalizedFigure = normalizeFigureOrLog(parsed.figure)?.figure ?? null;
  const answerSafeFigure = scrubAnswerBearingFigure(normalizedFigure, Boolean(screenedCheckpoint));

  return {
    reply,
    analysis: {
      cognitiveLevel: (typeof analysis.cognitiveLevel === 'string' && (ALLOWED_COGNITIVE_LEVELS as readonly string[]).includes(analysis.cognitiveLevel))
        ? analysis.cognitiveLevel
        : 'understand',
      levelScore: Number.isFinite(analysis.levelScore) ? Number(analysis.levelScore) : 2,
      // 无读数保留为 null（2026-11-01）：旧实现把「模型没给出可支撑的读数」一律填成 0.5（中性），
      // 与「真的读数是 0.5」不可区分；现在 null 一路带到闸门，由消费方按「不可观测」处理
      // （不加速出题、不触发低理解度伴学），见 services/ai-teaching/checkpoint-shared.ts。
      understanding: resolveUnderstandingReading(analysis.understanding),
      confusionPoints: resolveConfusionPoints(analysis.misconceptions, lastLearnerMessage),
      ...(normalizeMisconceptions(analysis.misconceptions, lastLearnerMessage)),
      ...(normalizeKtEstimate(analysis.ktEstimate)),
      ...(normalizeRsmAttempts(analysis.rsmAttempts)),
      // 隐藏自评信号不采信模型的自填值：改由代码从学生本轮原话确定性提取（根因与口径见 self-assessment-signal.ts 头注）
      ...selfAssessmentSignalField(lastLearnerMessage),
      ...(normalizeHelpSeekingType(analysis.helpSeekingType)),
      // 学生诉求分型（2026-11-19）：白名单投影，非法值不落键（引擎回退 answer）。
      ...((ALLOWED_STUDENT_NEEDS as readonly string[]).includes(String(analysis.studentNeed || ''))
        ? { studentNeed: analysis.studentNeed as typeof ALLOWED_STUDENT_NEEDS[number] }
        : {}),
      engagement: Number.isFinite(analysis.engagement) ? Number(analysis.engagement) : 0.5,
      emotionalState: (typeof analysis.emotionalState === 'string' && (ALLOWED_EMOTIONAL_STATES as readonly string[]).includes(analysis.emotionalState))
        ? analysis.emotionalState
        : 'neutral',
      // 2026-11-23 P1-5：档位为权威，数值只做兼容映射。
      // - 模型显式给 loadBand → 用档位中点（消灭回合级伪精确）；
      // - 只有 legacy numeric → 原样保留（旧会话/旧夹具行为不变），档位由阈值反推；
      // - 两者都缺 → unknown（0.5），loadBasis 必须是 absent。
      ...(() => {
        const rawLoadBand = (analysis as { loadBand?: unknown }).loadBand;
        const explicitBand = isLoadBand(rawLoadBand);
        // legacy「无证据」契约：loadIndex=0.5 + loadBasis=absent。没有显式档位时，
        // 这条必须落 unknown，而不是被 numeric 反推成 flow——否则"没看见"会变成"正常"。
        const explicitAbsent = analysis.loadBasis === 'absent';
        const loadBand = !explicitBand && explicitAbsent
          ? 'unknown'
          : resolveLoadBand(rawLoadBand, analysis.loadIndex);
        const legacyNumeric = Number.isFinite(analysis.loadIndex)
          ? Math.max(0, Math.min(1, Number(analysis.loadIndex)))
          : null;
        const rawBasis = typeof analysis.loadBasis === 'string'
          && (ALLOWED_LOAD_BASIS as readonly string[]).includes(analysis.loadBasis)
          && analysis.loadBasis !== 'absent'
          ? analysis.loadBasis
          : null;
        return {
          loadBand,
          loadIndex: explicitBand
            ? LOAD_BAND_INDEX[loadBand]
            : explicitAbsent
              ? LOAD_BAND_INDEX.unknown
              : (legacyNumeric ?? LOAD_BAND_INDEX[loadBand]),
          // 不变量：unknown ⇔ absent；有档位但没给依据时按文本语义（semantic）兜底。
          loadBasis: loadBand === 'unknown' ? 'absent' : (rawBasis ?? 'semantic'),
        };
      })(),
    },
    knowledge: {
      currentPoint: resolvedCurrentPoint,
      points: normalizedKnowledgePoints.slice(0, 5),
      ...(normalizeConfirmCheck(knowledge.confirmCheck, resolvedCurrentPoint)),
    },
    pedagogy: {
      strategies: normalizedStrategies.length > 0 ? normalizedStrategies : fallbackStrategies,
    },
    control: {
      isCompletionCandidate: resolvedCompletionCandidate,
      shouldTriggerPeer: !!control.shouldTriggerPeer,
      // 检查点作废通道（2026-11-07）：本出口是 control 的白名单投影，未在此声明的字段会被静默丢弃——
      // 模型输出的 control.voidCheckpoint 必须显式透传，否则引擎永远收不到作废信号。
      ...(control.voidCheckpoint === true ? { voidCheckpoint: true } : {}),
      // 课堂阶段协议（2026-11-26）：build 阶段教师声明「本段讲完了」（学生岔开提问时保持 false）。
      // 同为白名单投影：不透传引擎永远收不到，分段只能靠 3 轮兜底推进。
      ...(control.segmentDone === true ? { segmentDone: true } : {}),
      completionCandidateEvidence: acceptanceEvidence.hasCriteria
        ? acceptanceEvidence
        : {
            hasCriteria: false,
            acceptanceCriteria: null,
            anchorTokens: [],
            matchedTokens: [],
            matchedRatio: taskCompletionEvidence.matched ? 1 : 0,
            learnerEvidenceExcerpt: taskCompletionEvidence.learnerEvidenceExcerpt,
            decision: taskCompletionEvidence.matched ? 'accepted' : 'rejected',
            reason: taskCompletionEvidence.reason,
          },
      ...(screenedCheckpoint ? { checkpoint: screenedCheckpoint } : {}),
      ...(normalizeWarmupOutcomes(control.warmupOutcomes) ?? {}),
      ...(normalizeSupplement(control.supplement) ?? {}),
    },
    ...(normalizeVisual(parsed.visual) ?? {}),
    ...(normalizeDiagram(parsed.diagram) ?? {}),
    ...(answerSafeFigure ? { figure: answerSafeFigure } : {}),
    ...(normalizeVisualIntent(parsed.visualIntent) ?? {}),
  };
}

const FIGURE_MARKS_MAX = 6;
const FIGURE_SPANS_MAX = 3;
const FIGURE_GUIDES_MAX = 4;
const FIGURE_TICKS_MAX = 8;
/** 图内文本上限：标签是教学信息，超长说明模型没在"画图"而是在"写段落"——宁缺毋滥 */
const FIGURE_LABEL_MAX = 16;
const FIGURE_SPAN_LABEL_MAX = 24;
const FIGURE_CAPTION_MAX = 200;
/** 出图理由：一句话，按「为什么这里需要图 / 为什么用这个形状」写，超长截断 */
const FIGURE_WHY_MAX = 60;
const FIGURE_UNIT_MAX = 8;

/** 图型白名单（2026-10-18 扩图型；flow 不在此列——节点-边类继续走 mermaid）。 */
const FIGURE_KINDS: ReadonlySet<string> = new Set([
  'position-line',
  'grid',
  'matrix',
  'compare',
  'quadrant',
  'bipartite',
  'board',
  // 2026-10-19：按「关系形状」补三种——包含（bins）、权衡（balance）、层级（ladder）。
  // 它们与 compare 的差别不是外观，而是语义：并排≠包含，并列≠谁压得住，列表≠先后。
  'bins',
  'balance',
  'ladder',
  // 2026-10-20：按「几何隐喻」补四种——闭环（cycle）、辐射树（tree）、交集（venn）、靶盘（bullseye）。
  // 用户点名的失败模式：能一眼看出几何差别的结构被压成了白框填字（信效度画成四格文字、
  // 多对多画成打勾矩阵）。这四种让关系本身有形状，模型只负责给节点和点坐标。
  'cycle',
  'tree',
  'venn',
  'bullseye',
  // 2026-10-21：区间条（range-bar）。多组「从 A 到 B」的波动/范围并排比较——
  // 挤在一维位置线上必然把 ΔY 画成 ΔX（走查 #4~#7/#13~#15 的根因），给它自己的轨道。
  'range-bar',
  // 2026-10-23：二维科学坐标图（cartesian-plot）。函数曲线/平抛轨迹/实验数据点——
  // 手机里那节平抛课该出的「频闪等时轨迹」就是它，此前系统只能拿 grid 表格硬塞。
  'cartesian-plot',
  // 2026-10-23 晚：概念图（concept-map）。用户点破方向：要的不是「讲完一处配一张答案图」，
  // 而是把**概念本身**摆出来——要素有哪些、彼此是什么关系、从哪来、导致什么。
  'concept-map',
  // 2026-10-26：正误对比画布（split-compare）。动作诊所节奏的专属图型——
  // 把「易错做法 vs 正确做法」左右并排，delta 指出分叉在哪一步；
  // 误区纠错靠嘴说学生只能对号入座，并排一摆差异自己跳出来。
  'split-compare',
  // 2026-10-26：状态条带（state-strip）。过程类知识的三/四帧速写——
  // 每帧一个时刻/阶段，帧内几条要点，帧间箭头表示推进；
  // cycle 是回到原点的环，state-strip 是不回头的进程（握手、编译、消化、翻案）。
  'state-strip',
]);

/**
 * 已退役图型：仍留在类型与渲染器里（历史消息还要能显示），但**新的出图一律拒绝**。
 * 用户 2026-10-23 判定这四种「从视觉传达上根本不是图」：grid 是网格表、compare 是双栏列表、
 * bins 是分栏列表、ladder 是台阶列表——都只是在给句子加圆角边框。
 */
const RETIRED_FIGURE_KINDS: ReadonlySet<string> = new Set(['grid', 'compare', 'bins', 'ladder']);

/** 调色板白名单：由服务端按学科盖章，模型不给也行。 */
const FIGURE_PALETTES: ReadonlySet<string> = new Set(['indigo', 'earth', 'tech', 'warm', 'violet', 'mono']);

/**
 * 结构图规格上限：单一来源，前后端渲染器也按这个量级出图。
 * 超过上限不是"截断"而是"丢弃该条"——多出来的一定是模型把段落塞进格子。
 */
const SPEC = {
  rowsMax: 8,
  colsMax: 6,
  cellTextMax: 26,
  cellMarkMax: 4,
  titleMax: 42,
  noteMax: 160,
  labelMax: 18,
  subMax: 22,
  // 分叉说明是一句结论（「分叉在第二步：得数单位是 s/m，不是 m/s」），按副标注的 22 字会被切在半句上；
  // 渲染侧对 delta 整条折行、盒子高度自适应，所以放宽到一句话的长度
  deltaMax: 44,
  itemsMax: 8,
  itemTextMax: 26,
  nodesMax: 8,
  edgesMax: 14,
  piecesMax: 32,
  arrowsMax: 8,
  filesMax: 4,
  legendMax: 4,
  bodyLinesMax: 4,
  bodyLineMax: 26,
  dotsMax: 6,
} as const;

/** 棋盘棋子：大写黑方 / 小写红方（只认中国象棋七种）。 */
const BOARD_KEYS = new Set(['R', 'N', 'B', 'A', 'K', 'C', 'P', 'r', 'n', 'b', 'a', 'k', 'c', 'p']);


/** 数值字段归一：只认有限数（含数字字符串）；其余 → null */
function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 图内序号字样 → 数字（「第二步」「第 2 行」「第十二步」）。认不出返回 null。 */
function chineseOrdinal(token: string): number | null {
  const t = token.trim();
  if (/^\d+$/.test(t)) return Number(t);
  const digit: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (t === '十') return 10;
  const m = t.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? digit[m[1]] : 1) * 10 + (m[2] ? digit[m[2]] : 0);
  return digit[t] ?? null;
}

/** 图内文本归一：去控制字符、裁长、空串归 null（用于可选文本：caption/unit） */
function toFigureText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // 有意匹配控制字符区间替换为空格（文本清洗用途），非残留控制码
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  // 超长必须留痕：直接 slice 会印出「I had dinner, then wat」这种半截句（2026-10-23 外部视觉评审实拍）
  if (text.length > max) return text.slice(0, Math.max(1, max - 1)) + '…';
  return text || null;
}

/**
 * 轴单位归一（2026-10-21 走查 #9）：单位是给学习者看的一个短词，不是注释栏。
 * 实跑里模型把「（示意，非真实数值）」塞进 unit，被截成半截括号印在左上角。
 * 只接受短单位（米/天/ms/个百分点/%/°）；含括号、逗号、空格或整句一律丢弃（返回 null）。
 * 用码点白名单而不是正则：`\uXXXX` 转义在本项目多层工具链里被吃掉过。
 */
function normalizeAxisUnit(raw: unknown): string | null {
  const text = toFigureText(raw, 12);
  if (!text) return null;
  if (text.length > 6) return null;
  const allowed = (ch: string): boolean => {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x4e00 && code <= 0x9fa5) return true; // 汉字
    if (code >= 0x30 && code <= 0x39) return true; // 0-9
    if (code >= 0x41 && code <= 0x5a) return true; // A-Z
    if (code >= 0x61 && code <= 0x7a) return true; // a-z
    return ch === '%' || ch === '°' || ch === '/' || ch === '·' || ch === '.';
  };
  for (const ch of text) {
    if (!allowed(ch)) return null;
  }
  return text;
}

/**
 * 图内文本归一（严格版）：超长 → null，**不截断**。
 * 标签是教学信息本身，截成半句话比没有更糟；可选文本（tick/guide 的 label）超长则丢标签保位置。
 */
function toFigureLabel(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // 有意匹配控制字符区间替换为空格（同上，清洗用途）
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!text || text.length > max) return null;
  return text;
}

/**
 * 归一化老师给的教学图（契约见 `TeachingTurnOutput.figure`）。
 *
 * 入口只做两件事：**白名单图型** + **交给对应图型的归一化**。
 * `position-line` 沿用 2026-09-27 的既有契约（顶层 axis/marks/spans/guides）；
 * 其余图型走 `spec`，每个分支都**重建一个新对象**——模型多给的字段一律不进入渲染层
 * （前端会把 spec 直接拼进 SVG，白名单是首道防线）。
 */
/**
 * 出口包装：模型给了 figure 但归一化拒绝时**留一条 warn**。
 * 静默丢弃会让「reply 里写着『这张对照表』、消息里却没有图」变成不可观测的悬空引用——
 * 2026-10-20 实跑里整节 0 图就是靠这条日志才定位到是块被拒，而不是模型没画。
 */
/**
 * 图内算式复算（2026-10-27 V8）：外盲评多轮抓到图里算式/数值自相矛盾。
 * engine 的算式校验只覆盖 reply，图内文字此前是无人核验区。
 * 只认「数字 运算 数字 = 数字」的确定式（用「≈」的不算），相对误差 >1% 判错——
 * 一张图里出现算错的式子，学生对着它推理只会把错推得更远，整张拒绝比下发更安全。
 */
function specArithmeticErrors(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || out.length >= 8) return;
  if (typeof value === 'string') {
    for (const m of value.matchAll(/(\d+(?:\.\d+)?)\s*([+\-×÷xX*/])\s*(\d+(?:\.\d+)?)\s*=\s*(\d+(?:\.\d+)?)/g)) {
      const a = Number(m[1]);
      const b = Number(m[3]);
      const claimed = Number(m[4]);
      const op = m[2];
      const actual = op === '+' ? a + b : op === '-' ? a - b : op === '×' || op === 'x' || op === 'X' || op === '*' ? a * b : a / b;
      if (!Number.isFinite(actual) || b === 0) continue;
      const denom = Math.max(Math.abs(actual), 1e-9);
      if (Math.abs(actual - claimed) / denom > 0.01) out.push(`${m[0]}（应为 ${Math.round(actual * 1000) / 1000}）`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) specArithmeticErrors(item, out, depth + 1);
    return;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) specArithmeticErrors(v, out, depth + 1);
  }
}

const ANSWER_BEARING_MARK_RE = /(峰|最高|最低|谷底|顶不住|答案|交点|落点|结论|正确|应为|撑不住)/;

/**
 * 出题轮剥离图上「直接指认答案」的标注（2026-11-24）。
 * 只处理 cartesian-plot 的 marks：曲线与数据点保留，学生仍要自己读图；
 * 峰位/最高/落点这类 marks 等于把答案印在题干下方，检查点会退化成送分题。
 */
export function scrubAnswerBearingFigure<T extends { kind?: string; spec?: any } | null | undefined>(
  figure: T,
  hasCheckpoint: boolean,
): T {
  if (!hasCheckpoint || !figure || figure.kind !== 'cartesian-plot') return figure;
  const spec = figure.spec && typeof figure.spec === 'object' ? figure.spec : null;
  const marks = Array.isArray(spec?.marks) ? spec.marks : null;
  if (!marks) return figure;
  const kept = marks.filter((mark: any) => !ANSWER_BEARING_MARK_RE.test(String(mark?.label ?? '')));
  if (kept.length === marks.length) return figure;
  return { ...figure, spec: { ...spec, marks: kept } } as T;
}

function normalizeFigureOrLog(raw: unknown): { figure: NonNullable<TeachingTurnOutput['figure']> } | null {
  const result = normalizeFigure(raw);
  if (!result && raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    logger.warn('[teaching-figure] 模型给了 figure 但被归一化拒绝，本轮不出图', {
      kind: typeof record.kind === 'string' ? record.kind : null,
      keys: Object.keys(record).slice(0, 12),
      hasSpec: Boolean(record.spec),
    });
  }
  return result;
}

function normalizeFigure(raw: unknown): { figure: NonNullable<TeachingTurnOutput['figure']> } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const kindRaw = typeof record.kind === 'string' ? record.kind.trim().toLowerCase() : '';
  const kind = kindRaw || 'position-line';
  if (!FIGURE_KINDS.has(kind) || !isFigureKindEnabled(kind)) return null;
  // 文字装框类图型退役（用户 2026-10-23：「这不叫图，叫制表信息」）。
  // grid/compare/bins/ladder 的本质是「带边框的排版文字」，学生读的是框里的句子，
  // 不是几何；这类内容用正文 Markdown 表格更清楚，也不该占掉一节课的出图名额。
  if (RETIRED_FIGURE_KINDS.has(kind)) {
    logger.warn('[teaching-figure] 图型已退役（文字装框类），本轮不出图', { kind });
    return null;
  }
  const caption = toFigureText(record.caption, FIGURE_CAPTION_MAX);
  const why = toFigureText(record.why, FIGURE_WHY_MAX);
  const paletteRaw = typeof record.palette === 'string' ? record.palette.trim().toLowerCase() : '';
  const palette = FIGURE_PALETTES.has(paletteRaw) ? (paletteRaw as TeachingFigure['palette']) : null;

  if (kind === 'position-line') {
    const figure = normalizePositionLineFigure(record);
    return figure ? { figure: { ...figure, caption, ...(why ? { why } : {}), ...(palette ? { palette } : {}) } } : null;
  }
  const specRaw = record.spec && typeof record.spec === 'object' ? (record.spec as Record<string, unknown>) : record;
  const spec = normalizeFigureSpec(kind as TeachingFigureKind, specRaw);
  if (!spec) return null;
  // V8：图内算式复算，算错整张拒绝（见 specArithmeticErrors 注释）
  const arithmeticErrors: string[] = [];
  specArithmeticErrors(spec, arithmeticErrors);
  if (arithmeticErrors.length) {
    logger.warn('[teaching-turn] 图内算式复算不一致，整图丢弃', { kind, errors: arithmeticErrors.slice(0, 3) });
    return null;
  }
  return { figure: { engine: 'svg', kind: kind as TeachingFigureKind, caption, ...(why ? { why } : {}), spec, ...(palette ? { palette } : {}) } };
}

/**
 * 出图归一化的对外入口（探针/离线评测用）。
 *
 * 与线上同一条路径：白名单 → 图型开关 → 退役图型拒绝 → 各图型字段校验。
 * 探针必须走它，否则「模型给图了」和「这张图真的能下发」是两件事。
 */
export function normalizeTeachingFigureForProbe(raw: unknown): { figure: TeachingFigure | null; reason: string } {
  if (!raw || typeof raw !== 'object') return { figure: null, reason: 'no-figure' };
  const kind = String((raw as Record<string, unknown>).kind ?? '');
  const before = RETIRED_FIGURE_KINDS.has(kind) ? 'retired-kind' : null;
  const result = normalizeFigure(raw);
  if (!result) return { figure: null, reason: before ?? 'rejected-by-normalizer' };
  return { figure: result.figure, reason: 'ok' };
}

/** 新图型灰度开关：`TEACHING_FIGURE_SPEC_DISABLED=1` 时只保留位置线（回滚用）。 */
function isFigureKindEnabled(kind: string): boolean {
  if (kind === 'position-line') return true;
  return process.env.TEACHING_FIGURE_SPEC_DISABLED !== '1';
}

/**
 * 归一化位置线图（2026-09-27 Scope B 既有契约，2026-10-18 从 normalizeFigure 拆出）。
 *
 * 规则（宁缺毋滥 + 确定性可渲染）：
 * - **必须至少有一个有效 mark**（没有对象就没有位置关系，整块丢弃）；
 * - 数值域由代码统一推导：取 axis/ticks/marks/spans/guides 的全部取值求并集，两端各留 4% 余量——
 *   模型给的 min/max 只作为单位与刻度的来源，**不得把取值挡在域外**（挡了就是画错图）；
 * - marks 按 at 升序、去重（同位置只留第一个）；spans 要求 from≠to；越界/非法项丢弃；
 * - 各数组超上限截断；标签超长丢弃该条（不截断成半句话）。
 */
function normalizePositionLineFigure(record: Record<string, unknown>): Omit<TeachingFigure, 'caption'> | null {

  const rawMarks = Array.isArray(record.marks) ? record.marks : [];
  // 三种「下方标注」的分工（2026-10-20 两轮外部视觉审校定的）：
  //   spans = 跨度/距离（A 到 B 隔多远）；
  //   group = 归类/共性（这几个点是同一类）——画成花括号，花括号的语义就是「归在一起」；
  //   tag   = 单个点的短标签。
  // 用区间线表达「同一性」会被读成跨度，用重复标签又会被读成「重复的题」——两种都试过，都不行。
  const marks: Array<{ at: number; label: string; dir: 'right' | 'left' | 'none' }> = [];
  for (const item of rawMarks) {
    if (!item || typeof item !== 'object') continue;
    const mark = item as Record<string, unknown>;
    const at = toFiniteNumber(mark.at);
    const label = toFigureLabel(mark.label, FIGURE_LABEL_MAX);
    if (at === null || !label) continue;
    const dirRaw = typeof mark.dir === 'string' ? mark.dir.trim().toLowerCase() : '';
    const dir = dirRaw === 'right' || dirRaw === 'left' ? dirRaw : 'none';
    marks.push({ at, label, dir });
    if (marks.length >= FIGURE_MARKS_MAX) break;
  }
  if (!marks.length) return null;

  const axisRecord = record.axis && typeof record.axis === 'object' ? (record.axis as Record<string, unknown>) : null;
  const unit = normalizeAxisUnit(axisRecord?.unit);
  // 位置线的轴必须是**量**（米/秒/℃/元/百分比）。
  // 「题/个/条/种/类/项/步」是计数或序号，不是可以排先后远近的量——
  // 2026-10-20 实跑里模型把「第1/2/3道题」画成了一条位置线，看着像坐标系，其实是三个并列项：
  // 这类内容该用 bins/compare，不该借位置线的壳。
  const COUNTER_UNITS = new Set([
    '题', '题号', '道', '道题', '个', '条', '种', '类', '项', '步', '次', '序号', '排名',
  ]);
  if (unit && COUNTER_UNITS.has(unit.trim())) return null;
  const ticks: Array<{ at: number; label: string | null }> = [];
  for (const item of Array.isArray(axisRecord?.ticks) ? (axisRecord?.ticks as unknown[]) : []) {
    if (!item || typeof item !== 'object') continue;
    const tick = item as Record<string, unknown>;
    const at = toFiniteNumber(tick.at);
    if (at === null) continue;
    ticks.push({ at, label: toFigureLabel(tick.label, FIGURE_LABEL_MAX) });
    if (ticks.length >= FIGURE_TICKS_MAX) break;
  }

  let group: { from: number; to: number; label: string } | null = null;
  if (record.group && typeof record.group === 'object') {
    const g = record.group as Record<string, unknown>;
    const from = toFiniteNumber(g.from);
    const to = toFiniteNumber(g.to);
    const label = toFigureText(g.label, FIGURE_SPAN_LABEL_MAX);
    if (from !== null && to !== null && from !== to && label) {
      group = { from: Math.min(from, to), to: Math.max(from, to), label };
    }
  }
  const spans: Array<{ from: number; to: number; label: string }> = [];
  for (const item of Array.isArray(record.spans) ? (record.spans as unknown[]) : []) {
    if (!item || typeof item !== 'object') continue;
    const span = item as Record<string, unknown>;
    const from = toFiniteNumber(span.from);
    const to = toFiniteNumber(span.to);
    const label = toFigureLabel(span.label, FIGURE_SPAN_LABEL_MAX);
    if (from === null || to === null || from === to || !label) continue;
    spans.push({ from: Math.min(from, to), to: Math.max(from, to), label });
    if (spans.length >= FIGURE_SPANS_MAX) break;
  }

  const guides: Array<{ at: number; label: string | null }> = [];
  for (const item of Array.isArray(record.guides) ? (record.guides as unknown[]) : []) {
    if (!item || typeof item !== 'object') continue;
    const guide = item as Record<string, unknown>;
    const at = toFiniteNumber(guide.at);
    if (at === null) continue;
    guides.push({ at, label: toFigureLabel(guide.label, FIGURE_LABEL_MAX) });
    if (guides.length >= FIGURE_GUIDES_MAX) break;
  }

  // 数值域 = 所有取值的并集（模型的 min/max 不得把取值挡在域外）
  const allValues = [
    ...marks.map((m) => m.at),
    ...ticks.map((t) => t.at),
    ...spans.flatMap((s) => [s.from, s.to]),
    ...(group ? [group.from, group.to] : []),
    ...guides.map((g) => g.at),
    toFiniteNumber(axisRecord?.min),
    toFiniteNumber(axisRecord?.max),
  ].filter((v): v is number => v !== null);
  if (!allValues.length) return null;
  const lo = Math.min(...allValues);
  const hi = Math.max(...allValues);
  // 单点/零宽域：给一个人造跨度，否则除零（刻度仍是诚实的最小刻度）
  const pad = hi > lo ? (hi - lo) * 0.04 : Math.max(Math.abs(hi) * 0.1, 1);
  const axis = { min: lo - pad, max: hi + pad, unit, ticks };

  const dedupedMarks = marks
    .sort((a, b) => a.at - b.at)
    .filter((mark, index, list) => index === 0 || mark.at !== list[index - 1].at);

  /* 铁律 1（2026-10-21 走查 #8~#11）：时间轴上的水平线段天然读作「时长」。
     拿它去标「数值涨跌幅度」是跨量纲混画——周二到周六会被读成 4 天，而不是 0.7 个点。
     这类内容该用 range-bar / compare，不该借位置线的壳。 */
  const TIME_UNITS = new Set(['秒', '毫秒', 'ms', 's', '分', '分钟', '小时', '时', '天', '日', '周', '星期', '月', '年']);
  const MAGNITUDE_SPAN = /(幅度|涨跌|涨|跌|差值|差距|差额|百分比|个点|转化率|%)/;
  if (unit && TIME_UNITS.has(unit.trim().toLowerCase()) && spans.some((s) => MAGNITUDE_SPAN.test(s.label))) {
    return null;
  }

  /* 铁律 2（走查 #10/#11）：只有「最高/最低」两个锚点、没有真实刻度、还挂一条跨度线——
     实际是一条伪装成位置线的区间条，图上没有任何可核对的信息，整块丢弃。 */
  const RANGE_EDGE = /(最高|最低|最大|最小)/;
  const edgeMarks = dedupedMarks.filter((m) => RANGE_EDGE.test(m.label));
  if (dedupedMarks.length < 3 && ticks.length === 0 && spans.length >= 1 && edgeMarks.length >= 2) {
    return null;
  }

  return {
    engine: 'svg',
    kind: 'position-line',
    axis,
    marks: dedupedMarks,
    spans,
    ...(group ? { group } : {}),
    guides,
  };
}

/* ---------------- 结构图规格归一化（2026-10-18 扩图型） ---------------- */

function toBoundedInt(value: unknown, min: number, max: number): number | null {
  const n = toFiniteNumber(value);
  if (n === null) return null;
  const i = Math.trunc(n);
  return i >= min && i <= max ? i : null;
}

function toStringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    // 模型常把条目写成 {"label": "…"}（bins/compare 示例就是对象形态）；
    // 只认字符串会把整栏条目清空，导致整张图被归一化拒绝（2026-10-22 真课丢图）。
    const raw = item && typeof item === 'object'
      ? (item as Record<string, unknown>).label ?? (item as Record<string, unknown>).text ?? (item as Record<string, unknown>).value
      : item;
    const text = toFigureLabel(raw, maxLen);
    if (text) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * 定长标签列表：按声明的列数/行数补空串。
 * 不能直接用 toStringList —— 它会丢掉缺失项，导致后面的标签整体左移
 * （2026-10-23 外部视觉评审实拍：3 列表格只给 2 个列标题，第二个标题落到了第一列上）。
 */
function toStringListFixed(value: unknown, count: number, maxLen: number): string[] {
  const filled = toStringList(value, count, maxLen);
  while (filled.length < count) filled.push('');
  return filled;
}

function normalizeTone(value: unknown, allowed: readonly string[]): string | null {
  const tone = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return allowed.includes(tone) ? tone : null;
}

/** 颜色只认十六进制：spec 会被前端拼进 SVG 属性，这是首道注入防线。 */
function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return /^#[0-9a-fA-F]{3,8}$/.test(value.trim()) ? value.trim() : null;
}

/** 虚线只认「数字 + 空格/逗号」：同上，属性注入的首道防线。 */
function normalizeDash(value: unknown): string | null {
  if (value === true) return '4 3';
  if (typeof value !== 'string') return null;
  return /^[0-9][0-9\s,.]{0,18}$/.test(value.trim()) ? value.trim() : null;
}

function normalizeFigureSpec(kind: TeachingFigureKind, raw: Record<string, unknown>): Record<string, unknown> | null {
  switch (kind) {
    case 'matrix':
      return normalizeMatrixSpec(raw);
    case 'quadrant':
      return normalizeQuadrantSpec(raw);
    case 'bipartite':
      return normalizeBipartiteSpec(raw);
    case 'board':
      return normalizeBoardSpec(raw);
    case 'balance':
      return normalizeBalanceSpec(raw);
    case 'cycle':
      return normalizeCycleSpec(raw);
    case 'tree':
      return normalizeTreeSpec(raw);
    case 'venn':
      return normalizeVennSpec(raw);
    case 'bullseye':
      return normalizeBullseyeSpec(raw);
    case 'range-bar':
      return normalizeRangeBarSpec(raw);
    case 'cartesian-plot':
      return normalizeCartesianPlotSpec(raw);
    case 'concept-map':
      return normalizeConceptMapSpec(raw);
    case 'split-compare':
      return normalizeSplitCompareSpec(raw);
    case 'state-strip':
      return normalizeStateStripSpec(raw);
    default:
      return null;
  }
}

/**
 * 焦点：只允许「哪一行/哪一列/哪一侧」，不允许模型指定颜色或自由坐标。
 * `bounds` 是表格的真实行列数（不含上界）：越界焦点会指向不存在的行/列，
 * 保留下来只会让前端白算一次高亮，直接丢掉。
 */
function normalizeFocus(
  raw: unknown,
  allowed: readonly string[],
  bounds?: { rows?: number; cols?: number },
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ['row', 'col'] as const) {
    if (!allowed.includes(key)) continue;
    const limit = bounds?.[key === 'row' ? 'rows' : 'cols'];
    if (limit !== undefined && limit < 1) continue;
    const n = toBoundedInt(record[key], 0, limit !== undefined ? limit - 1 : 15);
    if (n !== null) out[key] = n;
  }
  const side = normalizeSide(record.side, allowed);
  if (side) out.side = side;
  return Object.keys(out).length ? out : null;
}

function normalizeSide(value: unknown, allowed: readonly string[]): string | null {
  const side = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return allowed.includes(side) ? side : null;
}


/** balance：两边各自的分量（weight 由代码换算成倾角，模型只给数）。 */
function normalizeBalanceSide(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const side = value as Record<string, unknown>;
  const head = toFigureLabel(side.head, SPEC.labelMax);
  if (!head) return null;
  const items = toStringList(side.items, SPEC.itemsMax, SPEC.itemTextMax);
  const sub = toFigureText(side.sub, SPEC.subMax);
  const weight = toBoundedInt(side.weight, 0, 10);
  return { head, items, ...(sub ? { sub } : {}), ...(weight !== null ? { weight } : {}) };
}

function normalizeBalanceSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const left = normalizeBalanceSide(raw.left);
  const right = normalizeBalanceSide(raw.right);
  if (!left || !right) return null;
  if (!(left.items as unknown[]).length || !(right.items as unknown[]).length) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const pivotLabel = toFigureText(raw.pivotLabel, SPEC.subMax);
  const focus = normalizeSide(raw.focus, ['left', 'right']);
  return {
    left,
    right,
    ...(pivotLabel ? { pivotLabel } : {}),
    ...(focus ? { focus } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * split-compare（2026-10-26）：正误并排对比画布。
 *
 * 为什么单独一种图型：纠错语境下学生要看的不是「正确的抽象描述」，而是
 * **自己的做法和正确做法差在哪一步**——左右并排、行行对齐，delta 一句话点破分叉点。
 * 这是「动作诊所」节奏（diagnose/refine 任务）的专属图型，也是误区预判（misconceptionHints）
 * 的首选载体；compare 是双栏列表（已退役），split-compare 的两栏是**同一动作的两种走法**，
 * 行与行之间有对应关系，不是两段文字。
 *
 * 约束：left/right 必填（head ≤18 字，rows 1~4，每行 label 必填 ≤18 字、sub 可选 ≤22 字）；
 * delta 可选（label ≤22 字，at 为 1-based 行号、越界丢弃）；tone 只认四种。
 */
function normalizeSplitCompareSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const normalizePanel = (panelRaw: unknown): Record<string, unknown> | null => {
    if (!panelRaw || typeof panelRaw !== 'object') return null;
    const panel = panelRaw as Record<string, unknown>;
    // 栏头允许到 30 字：渲染侧折两行（14.5px × 2 行），不再把长栏头截成歧义半句
    const head = toFigureText(panel.head, 30);
    if (!head) return null;
    const rows: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(panel.rows) ? panel.rows : []) {
      if (!item || typeof item !== 'object' || rows.length >= 4) continue;
      const row = item as Record<string, unknown>;
      // 40 字（英文句子按字符计，26 字会把 "I have finished the report yesterday" 截成半句）；
      // 超长截断加 …，渲染侧折三行
      const label = toFigureText(row.label, 40);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      const sub = toFigureText(row.sub, SPEC.subMax);
      const tone = normalizeTone(row.tone, ['ok', 'warn', 'accent', 'neutral']);
      rows.push({
        label,
        ...(sub ? { sub } : {}),
        ...(tone ? { tone } : {}),
      });
    }
    if (!rows.length) return null;
    const tone = normalizeTone(panel.tone, ['ok', 'warn', 'accent', 'neutral']);
    return { head, rows, ...(tone ? { tone } : {}) };
  };
  const left = normalizePanel(raw.left);
  const right = normalizePanel(raw.right);
  if (!left || !right) return null;
  // 「逐句对账表」拒绝（2026-11-12 实证 st_1794451502004：订票回复逐句回看被装进 split-compare，
  // 右栏「有没有依据」判定整列可见——老师提问的瞬间答案就印在题干正下方；两轮重画时
  // 有/没有口径还当场反转）。split-compare 是「同一动作的两种走法」的正误交锋，
  // 不是「句子 vs 来源判断」的制表对账：右栏头带「有没有/依据/来源」语义、或右栏多行
  // 以「有：/没有：」开头的，整图拒绝——对账该用 matrix（判定格留白让学生填）或直接写正文。
  const rightHead = String(right.head || '');
  const rightRows = right.rows as Array<Record<string, unknown>>;
  const verdictRows = rightRows.filter((r) => /^(有|没有)[：:]/.test(String(r.label || ''))).length;
  if (/(有没有|依据|来源|出处|接的是上文哪)/.test(rightHead) || (rightRows.length >= 2 && verdictRows >= 2)) {
    logger.warn('[TeachingTurnAgent] split-compare 装逐句对账表（句子 vs 来源判断），整图拒绝——对账用 matrix 留白或正文', {
      rightHead,
      verdictRows,
      rightRows: rightRows.length,
    });
    return null;
  }
  // V8：两栏行数差 >2 = 对照不成立（差 1~2 行由渲染侧「?」空槽兜住，差 3+ 才整图拒绝）
  const leftLen = (left.rows as unknown[]).length;
  const rightLen = (right.rows as unknown[]).length;
  if (Math.abs(leftLen - rightLen) > 2) return null;
  // 两栏内容完全相同 = 不是对比（外盲评 V4 #2：两侧代码一字不差，学生看不到差异）
  const leftSeq = (left.rows as Array<Record<string, unknown>>).map((r) => r.label).join('');
  const rightSeq = (right.rows as Array<Record<string, unknown>>).map((r) => r.label).join('');
  if (leftSeq === rightSeq) return null;
  // at 是 1-based 行号，超过两栏最大行数就是指向不存在的行——高亮会落空，直接丢
  const rowCount = Math.max((left.rows as unknown[]).length, (right.rows as unknown[]).length);
  let delta: Record<string, unknown> | null = null;
  if (raw.delta && typeof raw.delta === 'object') {
    const deltaRaw = raw.delta as Record<string, unknown>;
    const deltaLabel = toFigureText(deltaRaw.label, SPEC.deltaMax);
    if (deltaLabel) {
      let at = toFiniteNumber(deltaRaw.at);
      // 标签里点名了「第 n 步/行」就按标签落点：模型给的 at 与它自己写的句子打架时
      // （白板 v4 实拍：标签「分叉在第二步」+ at=1），学生读到的是两句话矛盾，标签才算数
      const named = deltaLabel.match(/第\s*([0-9一二三四五六七八九十两]+)\s*[步行]/);
      const namedAt = named ? chineseOrdinal(named[1]) : null;
      if (namedAt !== null && namedAt !== at && namedAt >= 1 && namedAt <= rowCount) at = namedAt;
      delta = { label: deltaLabel, ...(at !== null && at >= 1 && at <= rowCount ? { at: Math.floor(at) } : {}) };
    }
  }
  const title = toFigureText(raw.title, SPEC.titleMax);
  return {
    left,
    right,
    ...(delta ? { delta } : {}),
    ...(title ? { title } : {}),
  };
}

/**
 * state-strip（2026-10-26）：状态条带——不回头的进程分帧速写。
 *
 * 为什么单独一种图型：过程类知识（三次握手、编译四步、消化流程、翻案时间线）的
 * 本体是「状态随阶段推进」，cycle 画成环会误导（它不回原点），cartesian 又没有
 * 离散阶段轴。条带帧间箭头就是「下一步」，帧内要点是该时刻的状态快照。
 *
 * 约束：frames 2~8（label ≤18 字），每帧 items 0~3 条（≤18 字）；同一条目跨帧
 * 复用由模型自己重写（渲染不做状态对齐）；note ≤160 字；tone 只认四种。
 *
 * 上限 5→8（2026-11-12 实测修复）：8 轮对话的板书在归一化时被截成 5 帧，标题仍写
 * 「八轮对话」——学生看到的图与任务/老师嘴里的帧数对不上，模型还把系统自己的截断
 * 归因成「学生误以为板书只有五轮」并写进卡点。超过 8 帧仍会丢，丢帧时在 spec 上记
 * `truncatedFrames`，boardContext（describeBoardForTeacher）显式声明是系统截断，
 * 防止模型再把残缺板书归因给学习者。
 */
const STATE_STRIP_MAX_FRAMES = 8;
function normalizeStateStripSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const frames: Array<Record<string, unknown>> = [];
  let droppedFrames = 0;
  for (const item of Array.isArray(raw.frames) ? raw.frames : []) {
    if (!item || typeof item !== 'object') continue;
    if (frames.length >= STATE_STRIP_MAX_FRAMES) {
      droppedFrames += 1;
      continue;
    }
    const frame = item as Record<string, unknown>;
    const label = toFigureLabel(frame.label, SPEC.labelMax);
    if (!label) continue;
    const items: string[] = [];
    const seen = new Set<string>();
    for (const rawItem of Array.isArray(frame.items) ? frame.items : []) {
      if (items.length >= 3) break;
      const text = typeof rawItem === 'string' ? toFigureLabel(rawItem, SPEC.labelMax) : null;
      if (!text || seen.has(text)) continue;
      seen.add(text);
      items.push(text);
    }
    const tone = normalizeTone(frame.tone, ['ok', 'warn', 'accent', 'neutral']);
    frames.push({ label, items, ...(tone ? { tone } : {}) });
  }
  if (frames.length < 2) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  if (droppedFrames > 0) {
    logger.warn('[TeachingTurnAgent] state-strip 帧数超上限已截断（boardContext 会向模型声明系统截断）', {
      kept: frames.length,
      dropped: droppedFrames,
    });
  }
  return {
    frames,
    ...normalizeSegmentMap(raw.frameSegments, frames.length, 'frameSegments'),
    ...(droppedFrames > 0 ? { truncatedFrames: droppedFrames } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/** ladder：2~6 级台阶，state 决定实心/描边/虚线。 */
/**
 * range-bar（2026-10-21）：多组「从 A 到 B」的区间并排比较。
 *
 * 为什么单独一种图型：位置线只有一根轴，把「新组 3.1~3.8」「旧组 2.9~3.6」「均值差 0.5」
 * 挤到同一根线上，模型只能把 ΔY 画成 ΔX——落在现实中就是「周二到周六 = 0.7 个点」这种
 * 数学上自相矛盾的图（外审走查 #4~#7/#13~#15）。区间有自己的轨道：每条一行，长度就是区间。
 *
 * 契约：rows 2~4 条（label 必填、from/to 必为数字且不相等，顺序由代码归一）；
 * unit 走短单位白名单；marks 最多 2 个参考点（如「汇报的均值差」）；tone 只认四种。
 */
function normalizeRangeBarSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rows: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.rows) ? raw.rows : []) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const label = toFigureLabel(row.label, SPEC.labelMax);
    if (!label) continue;
    const a = toFiniteNumber(row.from);
    const b = toFiniteNumber(row.to);
    if (a === null || b === null || a === b) continue;
    const tone = normalizeTone(row.tone, ['ok', 'warn', 'accent', 'neutral']);
    rows.push({
      label,
      from: Math.min(a, b),
      to: Math.max(a, b),
      ...(tone ? { tone } : {}),
    });
    if (rows.length >= 4) break;
  }
  if (rows.length < 2) return null;

  const marks: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.marks) ? raw.marks : []) {
    if (!item || typeof item !== 'object') continue;
    const mark = item as Record<string, unknown>;
    const at = toFiniteNumber(mark.at);
    if (at === null) continue;
    const label = toFigureText(mark.label, SPEC.subMax);
    marks.push({ at, ...(label ? { label } : {}) });
    if (marks.length >= 2) break;
  }

  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const unit = normalizeAxisUnit(raw.unit);
  return {
    rows,
    ...(marks.length ? { marks } : {}),
    ...(unit ? { unit } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * concept-map：概念图（2026-10-23 用户定调：要概念可视化，不是出题）。
 *
 * 与其它图型的区别：节点不是「这一轮提到的对象」，而是**知识结构里的概念要素**
 * （概念/过程/量/条件），边不是「指向」，而是**有名字的关系**（产生/供给/构成/依赖/导致/对比）。
 * 学生看图是在建立知识结构，不是在核对某个答案。
 *
 * 约束：
 * - 节点 2~10 个、边 1~14 条；边必须两端都在节点里（悬空边丢弃）；
 * - 关系名（≤10 字）能带就带：带名的边保留名字；没名字的边保留为结构线
 *   （2026-11-28 对齐 895ed6fb——关系名可以由教学补足，先不因缺名丢掉整段结构；
 *   渲染层把无标签边画成裸箭头，同端点边合并时后到带名会回填）；
 * - 允许 layer（0~3）指定层级，缺省由渲染器按最长路径自动分层。
 */
function normalizeConceptMapSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const nodes: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    const id = toFigureLabel(node.id, 24);
    const label = toFigureLabel(node.label, SPEC.labelMax);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const sub = toFigureText(node.sub, SPEC.subMax);
    const tone = normalizeTone(node.tone, ['accent', 'ok', 'warn', 'neutral']);
    const layer = toBoundedInt(node.layer, 0, 3);
    nodes.push({ id, label, ...(sub ? { sub } : {}), ...(tone ? { tone } : {}), ...(layer !== null ? { layer } : {}) });
    if (nodes.length >= 10) break;
  }
  if (nodes.length < 2) return null;

  const edges: Array<Record<string, unknown>> = [];
  const edgeByKey = new Map<string, number>();
  for (const item of Array.isArray(raw.edges) ? raw.edges : []) {
    if (!item || typeof item !== 'object') continue;
    const edge = item as Record<string, unknown>;
    const from = toFigureLabel(edge.from, 24);
    const to = toFigureLabel(edge.to, 24);
    const label = toFigureLabel(edge.label, 10);
    if (!from || !to || from === to || !seen.has(from) || !seen.has(to)) continue;
    // V8（外盲评：两条边挤成一条，学生分不清 A→B 是一个关系还是两个）：同端点合并，
    // 关系名并成「A、B」——并列关系本来就是一个关系
    const key = `${from}${to}`;
    const existing = edgeByKey.get(key);
    if (existing !== undefined) {
      const prev = edges[existing];
      const prevLabel = String(prev.label ?? '');
      if (label && prevLabel && !prevLabel.split('、').includes(label) && prevLabel.length + label.length + 1 <= 10) {
        prev.label = `${prevLabel}、${label}`;
      } else if (label && !prevLabel) {
        prev.label = label;
      }
      continue;
    }
    const tone = normalizeTone(edge.tone, ['accent', 'ok', 'warn', 'neutral']);
    const dash = normalizeDash(edge.dash);
    edgeByKey.set(key, edges.length);
    edges.push({ from, to, ...(label ? { label } : {}), ...(tone ? { tone } : {}), ...(dash ? { dash } : {}) });
    if (edges.length >= 14) break;
  }
  if (!edges.length) return null;

  // 没有任何边连到的节点是孤岛：概念图里它既不属于结构也不解释什么，剪掉。
  const used = new Set<string>();
  for (const e of edges) {
    used.add(String(e.from));
    used.add(String(e.to));
  }
  const kept = nodes.filter((n) => used.has(String(n.id)));
  if (kept.length < 2) return null;

  const title = toFigureText(raw.title, SPEC.titleMax);
  const readout = toFigureText(raw.takeaway, SPEC.noteMax);
  return {
    nodes: kept,
    edges,
    ...(title ? { title } : {}),
    ...(readout ? { takeaway: readout } : {}),
  };
}

/**
 * cartesian-plot：二维科学坐标图（2026-10-23）。
 *
 * 为什么必须补这个图型：平抛课被画成 5 张文字表格、光合曲线被画成网格——
 * 因为渲染器里没有「横轴 x、纵轴 y、曲线、等时刻辅助线」这套东西，模型只能把公式塞进格子。
 * 这里不追求通用绘图库，只收课堂上真正需要的四样：曲线（折线/抛物线/一次函数/散点）、
 * 等值辅助线、点上的矢量箭头、落点标注。
 *
 * 约束（与其它图型一致：宁缺毋滥）：
 * - 轴必须有确定区间（min<max）；刻度由代码生成，模型只给「希望在哪里标」，越界即丢；
 * - 系列最多 3 条、每条最多 1 个表达式或 40 个点——课堂图不是数据面板；
 * - 表达式用 a/b/c（抛物线 y=ax²+bx+c）或 k/b（一次函数）承载，由渲染器按轴域采样，
 *   模型不必（也不许）自己列几十个点，否则它就会开始编数。
 */
function normalizeCartesianPlotSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const axisOf = (value: unknown, labelMax: number) => {
    if (!value || typeof value !== 'object') return null;
    const axis = value as Record<string, unknown>;
    const min = toFiniteNumber(axis.min);
    const max = toFiniteNumber(axis.max);
    if (min === null || max === null || !(max > min)) return null;
    const label = toFigureText(axis.label, labelMax);
    const ticksRaw = Array.isArray(axis.ticks) ? axis.ticks : [];
    const ticks = ticksRaw
      .map((t) => toFiniteNumber(t))
      .filter((t): t is number => t !== null && t >= min && t <= max)
      .filter((t, i, arr) => arr.indexOf(t) === i)
      .sort((a, b) => a - b)
      .slice(0, 8);
    return { min, max, ...(label ? { label } : {}), ...(ticks.length ? { ticks } : {}) };
  };
  const x = axisOf(raw.x, SPEC.labelMax);
  const y = axisOf(raw.y, SPEC.labelMax);
  if (!x || !y) return null;
  // V6 双轴：y2 只在存在 right 轴系列时才生效（孤立 y2 是模型笔误，丢掉）
  const y2 = axisOf(raw.y2, SPEC.labelMax);

  const series: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.series) ? raw.series : []) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    // 系列名是图例，不是几何标签：放宽到 26 字并按 … 截断，而不是整条系列作废。
    // 2026-10-23 广度扫测：滴定曲线的系列名写成了「0.1 mol/L HCl 用 0.1 mol/L NaOH 滴定」(35 字)，
    // 18 字上限把整张图判死，学生什么都没看到。
    const name = toFigureText(s.name, 26);
    if (!name) continue;
    const tone = normalizeTone(s.tone, ['accent', 'ok', 'warn', 'neutral']) || undefined;
    const formRaw = typeof s.form === 'string' ? s.form.trim().toLowerCase() : '';
    // 频闪点先解析：既可能是附加在曲线上的点，也可能是曲线本身的采样点（只有它没 points 时）
    const dotPointsEarly: Array<[number, number]> = [];
    if (Array.isArray(s.dotPoints)) {
      for (const raw of s.dotPoints) {
        if (!Array.isArray(raw) || raw.length < 2) continue;
        const dx = toFiniteNumber(raw[0]);
        const dy = toFiniteNumber(raw[1]);
        if (dx === null || dy === null) continue;
        dotPointsEarly.push([dx, dy]);
        if (dotPointsEarly.length >= 24) break;
      }
    }
    const out: Record<string, unknown> = { name, form: formRaw === 'scatter' ? 'scatter' : formRaw === 'parabola' ? 'parabola' : formRaw === 'linear' ? 'linear' : formRaw === 'bars' ? 'bars' : 'points' };
    if (out.form === 'parabola') {
      const a = toFiniteNumber(s.a);
      const b = toFiniteNumber(s.b);
      const c = toFiniteNumber(s.c);
      if (a === null || b === null || c === null || a === 0) continue;
      out.a = a;
      out.b = b;
      out.c = c;
    } else if (out.form === 'linear') {
      const k = toFiniteNumber(s.k);
      const b = toFiniteNumber(s.b);
      if (k === null || b === null) continue;
      out.k = k;
      out.b = b;
    } else {
      const points: Array<[number, number]> = [];
      for (const p of Array.isArray(s.points) ? s.points : []) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const px = toFiniteNumber(p[0]);
        const py = toFiniteNumber(p[1]);
        if (px === null || py === null) continue;
        points.push([px, py]);
        if (points.length >= 40) break;
      }
      // 只给 dotPoints、没给 points 的曲线：把 dotPoints 当作曲线顶点（并保留为频闪点）。
      // 2026-10-23 广度扫测：滴定曲线把 15 个采样点全写进 dotPoints，模型被整条判死后学生看不到图。
      if (!points.length && dotPointsEarly.length) {
        for (const raw of dotPointsEarly) points.push(raw);
      }
      const minPoints = out.form === 'scatter' || out.form === 'bars' ? 1 : 2;
      if (points.length < minPoints) continue;
      out.points = points;
      if (s.dots === true) out.dots = true;
    }
    // 频闪点：曲线用 form=parabola/linear 表达，等时刻位置另给 dotPoints——
    // 这样「曲线 + 每一拍的点」仍是**同一个系列**（同一颜色、一条图例），
    // 不会让学生以为点和线是两回事（外审 2026-10-23：两条同名系列色几乎一样，分不清）。
    if (Array.isArray(s.dotPoints) && s.dotPoints.length) {
      const dots: Array<[number, number]> = [];
      for (const p of s.dotPoints) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const dx = toFiniteNumber(p[0]);
        const dy = toFiniteNumber(p[1]);
        if (dx === null || dy === null) continue;
        dots.push([dx, dy]);
        if (dots.length >= 24) break;
      }
      if (dots.length) out.dotPoints = dots;
    }
    if (tone) out.tone = tone;
    // 双轴：只有右侧确实有轴（y2 有效）才保留 axis:'right'，否则退回左轴
    if (y2 && (s as Record<string, unknown>).axis === 'right') out.axis = 'right';
    series.push(out);
    if (series.length >= 3) break;
  }
  if (!series.length) return null;

  const guides: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.guides) ? raw.guides : []) {
    if (!item || typeof item !== 'object') continue;
    const g = item as Record<string, unknown>;
    const axis = g.axis === 'x' ? 'x' : g.axis === 'y' ? 'y' : null;
    const at = toFiniteNumber(g.at);
    const bounds = axis === 'x' ? x : axis === 'y' ? y : null;
    if (!axis || at === null || !bounds || at < bounds.min || at > bounds.max) continue;
    const label = toFigureLabel(g.label, SPEC.subMax);
    guides.push({ axis, at, ...(label ? { label } : {}) });
    if (guides.length >= 6) break;
  }

  const vectors: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.vectors) ? raw.vectors : []) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Record<string, unknown>;
    const at = Array.isArray(v.at) ? v.at : null;
    const px = at ? toFiniteNumber(at[0]) : null;
    const py = at ? toFiniteNumber(at[1]) : null;
    const dx = toFiniteNumber(v.dx);
    const dy = toFiniteNumber(v.dy);
    if (px === null || py === null || dx === null || dy === null) continue;
    if (dx === 0 && dy === 0) continue;
    const label = toFigureLabel(v.label, SPEC.subMax);
    vectors.push({ at: [px, py], dx, dy, ...(label ? { label } : {}) });
    if (vectors.length >= 6) break;
  }

  // 落点/关键点标注：只标老师这一轮真的要学生看的那一两个点，多了就是贴纸。
  const marks: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.marks) ? raw.marks : []) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Record<string, unknown>;
    const at = Array.isArray(m.at) ? m.at : null;
    const px = at ? toFiniteNumber(at[0]) : null;
    const py = at ? toFiniteNumber(at[1]) : null;
    const label = toFigureLabel(m.label, SPEC.subMax);
    if (px === null || py === null || !label) continue;
    const tone = normalizeTone(m.tone, ['accent', 'ok', 'warn', 'neutral']);
    marks.push({ at: [px, py], label, ...(tone ? { tone } : {}) });
    if (marks.length >= 4) break;
  }

  // 面积：v-t 图下的位移、需求/供给曲线围出的剩余、函数与 x 轴围成的面积——
  // 这类「面积就是答案」的课没有阴影就只剩一条线（广度扫测 #3 判词：学生要看见的是面积）。
  const areas: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.areas) ? raw.areas : []) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const from = toFiniteNumber(a.from);
    const to = toFiniteNumber(a.from2 ?? a.to);
    if (from === null || to === null || from === to) continue;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    if (hi <= x.min || lo >= x.max) continue;
    const seriesName = toFigureText(a.series, SPEC.labelMax);
    // series2：两条曲线之间的夹心填充（人口出生/死亡率之差、供需剩余）。给了两名就忽略 baseline。
    const series2Name = toFigureText(a.series2, SPEC.labelMax);
    const base = series2Name ? null : toFiniteNumber(a.baseline);
    const label = toFigureLabel(a.label, SPEC.subMax);
    const tone = normalizeTone(a.tone, ['accent', 'ok', 'warn', 'neutral']);
    areas.push({
      from: Math.max(lo, x.min),
      to: Math.min(hi, x.max),
      ...(seriesName ? { series: seriesName } : {}),
      ...(series2Name ? { series2: series2Name } : {}),
      ...(base !== null ? { baseline: base } : {}),
      ...(label ? { label } : {}),
      ...(tone ? { tone } : {}),
    });
    if (areas.length >= 3) break;
  }

  // xBand：纵向高亮带（滴定突跃区间、均衡价格邻域）。给「看这一段」一个色块，
  // 不再让模型用文字标签硬指——2026-10-24 外审 #5 的修法。
  const bands: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.bands) ? raw.bands : []) {
    if (!item || typeof item !== 'object') continue;
    const bnd = item as Record<string, unknown>;
    const from = toFiniteNumber(bnd.from);
    const to = toFiniteNumber(bnd.to);
    if (from === null || to === null || from === to) continue;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    if (hi <= x.min || lo >= x.max) continue;
    const label = toFigureLabel(bnd.label, SPEC.subMax);
    const tone = normalizeTone(bnd.tone, ['accent', 'ok', 'warn', 'neutral']);
    bands.push({
      from: Math.max(lo, x.min),
      to: Math.min(hi, x.max),
      ...(label ? { label } : {}),
      ...(tone ? { tone } : {}),
    });
    if (bands.length >= 3) break;
  }

  const title = toFigureText(raw.title, SPEC.titleMax);
  const rightSeries = series.some((sv) => sv.axis === 'right');
  return {
    x,
    y,
    ...(y2 && rightSeries ? { y2 } : {}),
    series,
    ...(guides.length ? { guides } : {}),
    ...(bands.length ? { bands } : {}),
    ...(areas.length ? { areas } : {}),
    ...(vectors.length ? { vectors } : {}),
    ...(marks.length ? { marks } : {}),
    ...(title ? { title } : {}),
  };
}

/**
 * 留白槽位（2026-10-20）：模型只标「这一格留给学生」，不填答案。
 * 课上直接填好答案的图会把思考步骤替学生做完——用户点名的失败模式。
 * `?` / `？` / `待定` / `mask:true` 都归一成同一个占位符 `?`，渲染层画成虚线待填。
 */
function normalizeSlot(value: unknown, mask: unknown, max: number): string | null {
  if (mask === true) return '?';
  const text = toFigureLabel(value, max);
  if (!text) return null;
  if (text === '?' || text === '？' || text === '待定' || text === '…') return '?';
  return text;
}

/** cycle：3~6 个节点首尾相接（阶段回流），一个可选的环心说明。 */
function normalizeCycleSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const nodes: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    const label = normalizeSlot(node.label, node.mask, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(node.sub, SPEC.subMax);
    const tone = normalizeTone(node.tone, ['accent', 'ok', 'warn']);
    nodes.push({ label, ...(sub ? { sub } : {}), ...(tone ? { tone } : {}), ...(label === '?' ? { mask: true } : {}) });
    if (nodes.length >= 6) break;
  }
  if (nodes.length < 3) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const center = toFigureText(raw.center, SPEC.subMax);
  return {
    nodes,
    ...(center ? { center } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/** tree：一个根长出 2~6 个分支，每个分支最多挂两条要点（第三条一定是在写段落）。 */
function normalizeTreeSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rootRaw = (raw.root && typeof raw.root === 'object' ? raw.root : {}) as Record<string, unknown>;
  const rootLabel = toFigureLabel(rootRaw.label, SPEC.labelMax);
  if (!rootLabel) return null;
  const rootSub = toFigureText(rootRaw.sub, SPEC.subMax);
  const branches: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.branches) ? raw.branches : []) {
    if (!item || typeof item !== 'object') continue;
    const branch = item as Record<string, unknown>;
    const label = normalizeSlot(branch.label, branch.mask, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(branch.sub, SPEC.subMax);
    const tone = normalizeTone(branch.tone, ['accent', 'ok', 'warn']);
    const items: string[] = [];
    for (const rawItem of Array.isArray(branch.items) ? branch.items : []) {
      const text = typeof rawItem === 'string' ? normalizeSlot(rawItem, null, SPEC.itemTextMax) : null;
      if (text) items.push(text);
      if (items.length >= 2) break;
    }
    branches.push({
      label,
      ...(sub ? { sub } : {}),
      ...(items.length ? { items } : {}),
      ...(tone ? { tone } : {}),
      ...(label === '?' ? { mask: true } : {}),
    });
    if (branches.length >= 6) break;
  }
  if (branches.length < 2) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    root: { label: rootLabel, ...(rootSub ? { sub: rootSub } : {}) },
    branches,
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/** venn：两个概念的重叠区（易混/边界）。两侧各 2~4 条例子，交集最多 2 条短例。 */
function normalizeVennSide(value: unknown, itemsMax: number): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const side = value as Record<string, unknown>;
  const head = toFigureLabel(side.head, SPEC.labelMax);
  if (!head) return null;
  const items = toStringList(side.items, itemsMax, SPEC.itemTextMax);
  return { head, ...(items.length ? { items } : {}) };
}

function normalizeVennSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const left = normalizeVennSide(raw.left, 4);
  const right = normalizeVennSide(raw.right, 4);
  if (!left || !right) return null;
  const overlap = normalizeVennSide(raw.overlap, 2);
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    left,
    right,
    ...(overlap ? { overlap } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * bullseye：2×2 靶盘，点坐标取 [-1,1]（0,0 = 靶心）。
 * 坐标只做一次 clamp：越界的点会被画到靶外，看起来像"数据错了"，不如直接夹回边缘。
 */
function normalizeBullseyeSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const colLabels = toStringList(raw.colLabels, 2, SPEC.labelMax);
  if (colLabels.length < 2) return null;
  const rowLabels: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.rowLabels) ? raw.rowLabels : []) {
    const record = (item && typeof item === 'object' ? item : { label: item }) as Record<string, unknown>;
    const label = toFigureLabel(record.label, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(record.sub, SPEC.subMax);
    rowLabels.push({ label, ...(sub ? { sub } : {}) });
    if (rowLabels.length >= 2) break;
  }
  if (rowLabels.length < 2) return null;
  const cells: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.cells) ? raw.cells : []) {
    if (!item || typeof item !== 'object') continue;
    const cell = item as Record<string, unknown>;
    const title = toFigureLabel(cell.title, SPEC.labelMax);
    if (!title) continue;
    const desc = toFigureText(cell.desc, SPEC.noteMax);
    const tone = normalizeTone(cell.tone, ['ok', 'warn', 'accent', 'neutral']);
    const dots: number[][] = [];
    for (const dot of Array.isArray(cell.dots) ? cell.dots : []) {
      if (!Array.isArray(dot) || dot.length < 2) continue;
      const x = Number(dot[0]);
      const y = Number(dot[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      dots.push([Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y))]);
      if (dots.length >= 12) break;
    }
    cells.push({ title, ...(desc ? { desc } : {}), ...(tone ? { tone } : {}), ...(dots.length ? { dots } : {}) });
    if (cells.length >= 4) break;
  }
  if (cells.length < 4) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    colLabels,
    rowLabels,
    cells,
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}


const MATRIX_TONES = ['hit', 'miss', 'dup', 'key'] as const;
/**
 * matrix 的列上限（2026-11-26）：与其它图型的 SPEC.colsMax 解耦——
 * 实录里 7 列的三阶段对比表被截成 6 列，任务点名的「丙酮酸」正好是丢掉的那一列。
 */
const MATRIX_COLS_MAX = 8;
/** 单元格文本上限：对照表的一格是「2 丙酮酸 + 6 H₂O」这种短语，不是句子 */
const MATRIX_CELL_TEXT_MAX = 24;
/** 教学段上限（板书按段逐步露出：rowSegments / frameSegments 的取值 1..N） */
const BOARD_SEGMENT_MAX = 4;

/** 每行/每帧所属的教学段（1 基）：长度必须与行/帧数一致，否则整组丢弃（不让半截分段错位）。 */
function normalizeSegmentMap(value: unknown, count: number, key: 'rowSegments' | 'frameSegments'): Record<string, number[]> {
  if (!Array.isArray(value) || value.length !== count) return {};
  const segments: number[] = [];
  for (const item of value) {
    const n = Math.trunc(Number(item));
    if (!Number.isInteger(n) || n < 1 || n > BOARD_SEGMENT_MAX) return {};
    segments.push(n);
  }
  if (segments.some((n, i) => i > 0 && n < segments[i - 1])) return {};
  // 段号必须连续（2026-11-26 工程外审）：模型可能给 [1,1,3,3] 这种带洞的段号——
  // 段数按最大值算 3，而教学段按「不同段号」只得到 2 段，第 3 段永远等不到露出。
  // 这里按出现顺序重映射成 1..N，保证 boardSegmentCount === 教学段数。
  const distinct = [...new Set(segments)].sort((a, b) => a - b);
  return { [key]: segments.map((n) => distinct.indexOf(n) + 1) };
}

/**
 * matrix：对照表 / 二维命中矩阵。
 *
 * 两种形态（2026-11-26 课堂重设计）：
 *  - **带文字的对照表**：`cells[].t` 是这一格的短语（课件表、物质—场所表）。此前 matrix 只能放 ✓/—/≡，
 *    任务要的是一张三阶段对比表时，绘图员只能画出一屏勾叉——学生读不出任何内容，还把
 *    「第二阶段的水」「第三阶段的 [H]」读反。现在文字直接上板，一行一Predicate，不再用勾叉冒充内容。
 *  - **命中矩阵**：`cells[].tone`（hit/miss/dup/key），用于对账类课堂。
 * `rowSegments` 给每行标教学段，板书按段逐步露出（见 lesson-phase.ts）。
 */
function normalizeMatrixSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rowLabels = toStringList(raw.rowLabels, SPEC.rowsMax, SPEC.labelMax);
  const colLabels = toStringList(raw.colLabels, MATRIX_COLS_MAX, SPEC.labelMax);
  if (rowLabels.length < 2 || colLabels.length < 2) return null;
  const cells: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw.cells) ? raw.cells : []) {
    if (!item || typeof item !== 'object') continue;
    const cell = item as Record<string, unknown>;
    const r = toBoundedInt(cell.r, 0, rowLabels.length - 1);
    const c = toBoundedInt(cell.c, 0, colLabels.length - 1);
    if (r === null || c === null || seen.has(`${r},${c}`)) continue;
    const text = toFigureText(cell.t ?? cell.text, MATRIX_CELL_TEXT_MAX);
    const tone = normalizeTone(cell.tone, MATRIX_TONES);
    if (!tone && !text) continue;
    seen.add(`${r},${c}`);
    cells.push({ r, c, ...(tone ? { tone } : {}), ...(text ? { t: text } : {}) });
    if (cells.length >= rowLabels.length * colLabels.length) break;
  }
  if (!cells.length) return null;
  const legend: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.legend) ? raw.legend : []) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const text = toFigureLabel(entry.text, SPEC.labelMax);
    const fill = normalizeHex(entry.fill);
    if (!text || !fill) continue;
    const stroke = normalizeHex(entry.stroke);
    legend.push({ text, fill, ...(stroke ? { stroke } : {}) });
    if (legend.length >= SPEC.legendMax) break;
  }
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const focus = normalizeFocus(raw.focus, ['row', 'col'], { rows: rowLabels.length, cols: colLabels.length });
  return {
    rowLabels,
    colLabels,
    cells,
    ...normalizeSegmentMap(raw.rowSegments, rowLabels.length, 'rowSegments'),
    ...(legend.length ? { legend } : {}),
    ...(focus ? { focus } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}



/** quadrant：2×2，四格各自有标题（顺序：左上、右上、左下、右下）。 */
function normalizeQuadrantSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rawCells = Array.isArray(raw.cells) ? raw.cells : [];
  if (rawCells.length < 4) return null;
  const cells: Array<Record<string, unknown>> = [];
  for (const item of rawCells.slice(0, 4)) {
    if (!item || typeof item !== 'object') return null;
    const cell = item as Record<string, unknown>;
    const title = toFigureLabel(cell.title, SPEC.labelMax);
    if (!title) return null;
    const body = toStringList(cell.body, SPEC.bodyLinesMax, SPEC.bodyLineMax);
    const tone = normalizeTone(cell.tone, ['ok', 'warn', 'neutral', 'muted']) || 'neutral';
    const out: Record<string, unknown> = { title, body, tone };
    const icon = cell.icon;
    if (icon && typeof icon === 'object') {
      const iconRecord = icon as Record<string, unknown>;
      if (iconRecord.kind === 'target') {
        const dots: Array<[number, number]> = [];
        for (const dot of Array.isArray(iconRecord.dots) ? iconRecord.dots : []) {
          if (!Array.isArray(dot) || dot.length < 2) continue;
          const dx = toFiniteNumber(dot[0]);
          const dy = toFiniteNumber(dot[1]);
          if (dx === null || dy === null || Math.abs(dx) > 28 || Math.abs(dy) > 28) continue;
          dots.push([dx, dy]);
          if (dots.length >= SPEC.dotsMax) break;
        }
        out.icon = { kind: 'target', dots };
      }
    }
    cells.push(out);
  }
  const colLabels = toStringList(raw.colLabels, 2, SPEC.labelMax);
  const rowLabels: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.rowLabels) ? raw.rowLabels : []) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const label = toFigureLabel(entry.label, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(entry.sub, SPEC.subMax);
    rowLabels.push({ label, ...(sub ? { sub } : {}) });
    if (rowLabels.length >= 2) break;
  }
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    cells,
    ...(colLabels.length ? { colLabels } : {}),
    ...(rowLabels.length ? { rowLabels } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

function normalizeBipartiteSide(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const side = value as Record<string, unknown>;
  const nodes: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(side.nodes) ? side.nodes : []) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    const id = toFigureLabel(node.id, 24);
    const label = toFigureLabel(node.label, SPEC.labelMax);
    if (!id || !label) continue;
    const tone = normalizeTone(node.tone, ['accent', 'ok', 'warn', 'neutral']);
    nodes.push({ id, label, ...(tone ? { tone } : {}) });
    if (nodes.length >= SPEC.nodesMax) break;
  }
  if (!nodes.length) return null;
  const head = toFigureText(side.head, SPEC.subMax);
  return { nodes, ...(head ? { head } : {}) };
}

/** bipartite：左右两列 + 连线（多对多映射；连线交叉本身就是信息）。 */
function normalizeBipartiteSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const left = normalizeBipartiteSide(raw.left);
  const right = normalizeBipartiteSide(raw.right);
  if (!left || !right) return null;
  const leftIds = new Set((left.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)));
  const rightIds = new Set((right.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)));
  const edges: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.edges) ? raw.edges : []) {
    if (!item || typeof item !== 'object') continue;
    const edge = item as Record<string, unknown>;
    const from = toFigureLabel(edge.from, 24);
    const to = toFigureLabel(edge.to, 24);
    if (!from || !to) continue;
    // 允许模型把方向写反：只要一端在左、另一端在右就接受
    const forward = leftIds.has(from) && rightIds.has(to);
    const backward = rightIds.has(from) && leftIds.has(to);
    if (!forward && !backward) continue;
    const tone = normalizeTone(edge.tone, ['accent', 'ok', 'warn', 'neutral']);
    const dash = normalizeDash(edge.dash);
    edges.push({ from, to, ...(tone ? { tone } : {}), ...(dash ? { dash } : {}) });
    if (edges.length >= SPEC.edgesMax) break;
  }
  if (!edges.length) return null;
  // 没有任何连线的节点是孤岛：外审 #7/#8/#13/#14 四张二分图里，右列内层列表全悬着，
  // 学生最该看到的"两个槽位共用同一个内层"一条线都没画。连线才是这类图的信息，孤岛一律剪掉；
  // 剪完某一侧空了就没有对照关系，整张作废。
  const used = new Set<string>();
  for (const e of edges) {
    used.add(String(e.from));
    used.add(String(e.to));
  }
  const pruneSide = (side: Record<string, unknown>) =>
    (side.nodes as Array<Record<string, unknown>>).filter((n) => used.has(String(n.id)));
  const leftKept = pruneSide(left);
  const rightKept = pruneSide(right);
  if (!leftKept.length || !rightKept.length) return null;
  left.nodes = leftKept;
  right.nodes = rightKept;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const width = toBoundedInt(raw.width, 520, 720) || 640;
  // focus：只保留两端都存在的节点 id（最多 4 个），避免模型给出不存在的 id 让渲染器画空环
  const knownIds = new Set([
    ...(left.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)),
    ...(right.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)),
  ]);
  const focus: string[] = [];
  for (const item of Array.isArray(raw.focus) ? raw.focus : []) {
    const id = toFigureLabel(item, 24);
    if (!id || !knownIds.has(id) || focus.includes(id)) continue;
    focus.push(id);
    if (focus.length >= 4) break;
  }
  return {
    left,
    right,
    edges,
    width,
    ...(focus.length ? { focus } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

function normalizeBoardPoint(value: unknown): { col: number; rank: number } | null {
  if (!value || typeof value !== 'object') return null;
  const point = value as Record<string, unknown>;
  const col = toBoundedInt(point.col, 0, 8);
  const rank = toBoundedInt(point.rank, 0, 9);
  if (col === null || rank === null) return null;
  return { col, rank };
}

/** board：中国象棋（9 列 × 10 行）；坐标由模型给，越界即丢。 */
function normalizeBoardSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const pieces: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.pieces) ? raw.pieces : []) {
    if (!item || typeof item !== 'object') continue;
    const piece = item as Record<string, unknown>;
    const point = normalizeBoardPoint(piece);
    const key = typeof piece.key === 'string' ? piece.key.trim() : '';
    if (!point || !BOARD_KEYS.has(key)) continue;
    const hl = normalizeTone(piece.hl, ['accent', 'warn']);
    pieces.push({ ...point, key, ...(hl ? { hl } : {}) });
    if (pieces.length >= SPEC.piecesMax) break;
  }
  if (pieces.length < 2) return null;

  const files: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.files) ? raw.files : []) {
    if (!item || typeof item !== 'object') continue;
    const file = item as Record<string, unknown>;
    const col = toBoundedInt(file.col, 0, 8);
    if (col === null) continue;
    const label = toFigureText(file.label, 10);
    const tone = normalizeTone(file.tone, ['accent', 'warn', 'ok']);
    files.push({ col, ...(label ? { label } : {}), ...(tone ? { tone } : {}) });
    if (files.length >= SPEC.filesMax) break;
  }

  const arrows: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.arrows) ? raw.arrows : []) {
    if (!item || typeof item !== 'object') continue;
    const arrow = item as Record<string, unknown>;
    const label = toFigureText(arrow.label, 10);
    const tone = normalizeTone(arrow.tone, ['accent', 'warn', 'ok']);
    const dash = normalizeDash(arrow.dash);
    const common = { ...(label ? { label } : {}), ...(tone ? { tone } : {}), ...(dash ? { dash } : {}) };
    const a1 = normalizeBoardPoint(arrow.a1);
    const a2 = normalizeBoardPoint(arrow.a2);
    if (a1 && a2) {
      arrows.push({ a1, a2, ...common });
    } else {
      const col = toBoundedInt(arrow.col, 0, 8);
      const from = toBoundedInt(arrow.from, 0, 9);
      const to = toBoundedInt(arrow.to, 0, 9);
      if (col === null || from === null || to === null || from === to) continue;
      arrows.push({ col, from, to, ...common });
    }
    if (arrows.length >= SPEC.arrowsMax) break;
  }

  const marks: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.marks) ? raw.marks : []) {
    const point = normalizeBoardPoint(item);
    if (!point) continue;
    const color = normalizeHex((item as Record<string, unknown>)?.color);
    marks.push({ ...point, ...(color ? { color } : {}) });
    if (marks.length >= SPEC.arrowsMax) break;
  }

  const title = toFigureText(raw.title, SPEC.titleMax);
  const panelLabel = toFigureText(raw.panelLabel, 12);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const size = toBoundedInt(raw.size, 38, 56) || 46;
  return {
    pieces,
    size,
    ...(files.length ? { files } : {}),
    ...(arrows.length ? { arrows } : {}),
    ...(marks.length ? { marks } : {}),
    ...(title ? { title } : {}),
    ...(panelLabel ? { panelLabel } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * 归一化老师请求的课堂结构图（契约见 `TeachingTurnOutput.diagram`，2026-09-27 双通道重构）。
 *
 * 规则（宁缺毋滥）：
 * - 只认 mermaid（缺省 engine 视为 mermaid；其他引擎值 → 整块丢弃）；
 * - `code` 非空才保留；剥掉模型习惯包的 ```mermaid 围栏；裁行过滤后超过长度上限 → 丢弃
 *   （截断必然产生坏语法，丢弃比截断诚实）；
 * - **出口过滤危险/干扰指令**：`%%{` 配置块、`click`、`href` 整行剔除——
 *   前端 securityLevel:'strict' 是二道防线，这里是首道（纵深防御）；
 * - `caption` 裁长；空串归 null。
 */
const VISUAL_INTENT_RELATIONS = new Set(['position', 'range', 'trajectory', 'split', 'overlap', 'hierarchy', 'cycle', 'matrix', 'structure', 'none']);
const VISUAL_INTENT_KINDS = new Set<TeachingFigureKind>([
  'position-line', 'range-bar', 'cartesian-plot', 'split-compare', 'venn', 'tree', 'cycle', 'matrix', 'concept-map', 'state-strip',
]);

/**
 * 视觉意图归一化（2026-11-26）：模型只交关系与焦点，不写绘图 JSON。
 * need=false / focus 为空 → 不产出（等于本轮不介入）；relation 未知按 structure 兜底；
 * kindHint 只接受白名单图型，避免模型把非法形状带进视觉节点。
 */
function normalizeVisualIntent(raw: unknown): { visualIntent: TeachingVisualIntent } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.need !== true) return null;
  const focus = String(record.focus ?? '').trim().slice(0, 120);
  if (!focus) return null;
  const relationRaw = String(record.relation ?? '').trim();
  const relation = (VISUAL_INTENT_RELATIONS.has(relationRaw) ? relationRaw : 'structure') as TeachingVisualIntent['relation'];
  const kindRaw = String(record.kindHint ?? '').trim() as TeachingFigureKind;
  const kindHint = VISUAL_INTENT_KINDS.has(kindRaw) ? kindRaw : null;
  return { visualIntent: { need: true, relation, focus, ...(kindHint ? { kindHint } : {}) } };
}

function normalizeDiagram(raw: unknown): { diagram: NonNullable<TeachingTurnOutput['diagram']> } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const engine = typeof record.engine === 'string' ? record.engine.trim().toLowerCase() : '';
  if (engine && engine !== 'mermaid') return null;
  let code = typeof record.code === 'string' ? record.code.trim() : '';
  if (!code) return null;
  code = code.replace(/^```(?:mermaid)?[ \t]*\r?\n/i, '').replace(/\r?\n?```[ \t]*$/, '');
  const filtered = code
    .split('\n')
    .filter((line) => !/^\s*%%\{/.test(line) && !/^\s*click\b/i.test(line) && !/^\s*href\b/i.test(line))
    .join('\n')
    .trim();
  if (!filtered || filtered.length > 1500) return null;
  const caption = typeof record.caption === 'string' ? record.caption.trim().slice(0, 200) : '';
  return { diagram: { engine: 'mermaid', code: filtered, caption: caption || null } };
}

/**
 * 归一化教师补充请求（活的 path 批次 E）。
 * 宁缺毋滥：topic 非空才保留；query 裁长；编排层做真正裁决（每 session 至多一次、
 * 主线未覆盖才准用），模型只负责把"缺什么"说清楚。
 */
function normalizeSupplement(value: unknown): { supplement: { topic: string; query: string | null } } | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const topic = typeof record.topic === 'string' ? record.topic.trim().slice(0, 80) : '';
  if (!topic) return null;
  const query = typeof record.query === 'string' && record.query.trim()
    ? record.query.trim().slice(0, 120)
    : null;
  return { supplement: { topic, query } };
}

/**
 * 归一化老师请求的教学配图（契约见 `TeachingTurnOutput.visual`）。
 *
 * 规则（与其它可选输出同风格：宁缺毋滥）：
 * - `prompt` 非空才保留（空/非字符串 → 整块丢弃，不编造）；
 * - `caption` / `kind` 裁长；空串归一成 null；
 * - 单张（本字段天然只有一张），真正的"要不要画"由代码闸门裁决（服务侧）。
 */
function normalizeVisual(raw: unknown): { visual: NonNullable<TeachingTurnOutput['visual']> } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const prompt = typeof record.prompt === 'string' ? record.prompt.trim().slice(0, 800) : '';
  if (!prompt) return null;
  const caption = typeof record.caption === 'string' ? record.caption.trim().slice(0, 200) : '';
  const kind = typeof record.kind === 'string' ? record.kind.trim().slice(0, 40) : '';
  return { visual: { prompt, caption: caption || null, kind: kind || null } };
}

/**
 * 归一化课内温故的结构化结果（契约见 TeachingTurnOutput.control.warmupOutcomes）。
 * 规则（与其它可选输出的归一化同风格：宁缺毋滥，不编造）：
 * - 每条必须能定位到计划项（`itemIndex` 非负整数，或非空 `conceptKey`），否则丢弃；
 * - `recall` 只认三值（大小写/空格容错）；缺失或非法 → 丢弃该条（**不默认猜成一个等级**）；
 * - 去重（同一下标/键只留第一条）；最多 5 条（温故上限 3 个点，留冗余）。
 */
function normalizeWarmupOutcomes(
  value: unknown,
): { warmupOutcomes: NonNullable<TeachingTurnOutput['control']['warmupOutcomes']> } | null {
  if (!Array.isArray(value)) return null;
  const allowed = new Set(['unaided', 'with-hint', 'failed']);
  const seen = new Set<string>();
  const items: NonNullable<TeachingTurnOutput['control']['warmupOutcomes']> = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, any>;
    const index = Number.isInteger(entry.itemIndex) && entry.itemIndex >= 0 ? Number(entry.itemIndex) : undefined;
    const conceptKey = typeof entry.conceptKey === 'string' ? entry.conceptKey.trim().slice(0, 200) : '';
    if (index === undefined && !conceptKey) continue;
    const recall = typeof entry.recall === 'string' ? entry.recall.trim().toLowerCase() : '';
    if (!allowed.has(recall)) continue;
    const dedupeKey = index !== undefined ? `i:${index}` : `k:${conceptKey}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push({
      ...(index !== undefined ? { itemIndex: index } : {}),
      ...(conceptKey ? { conceptKey } : {}),
      recall: recall as 'unaided' | 'with-hint' | 'failed',
      ...(typeof entry.evidence === 'string' && entry.evidence.trim()
        ? { evidence: entry.evidence.trim().slice(0, 200) }
        : {}),
    });
    if (items.length >= 5) break;
  }
  return items.length > 0 ? { warmupOutcomes: items } : null;
}

/**
 * 读答案键时兼容历史/别名字段。
 *
 * 2026-11-21：新检查点必须在展示前带可用答案键，但旧模型输出/历史补偿链路里出现过
 * `correctOption`（单数）、`correctOptions`、`answerOptionIds` 等写法；只认
 * `correctOptionIds` 会把它们误判成「无键」而丢弃一道本来可判的题。这里统一收口，
 * 新写侧仍只输出 `correctOptionIds` / `expectedKeywords`。
 */
function readAnswerKeyValue(value: Record<string, any>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const raw = value?.[key];
    if (raw === undefined || raw === null) continue;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) return [raw];
  }
  return undefined;
}

const LEGACY_CHOICE_KEY_FIELDS = [
  'correctOptionIds',
  'correctOptionId',
  'correctOption',
  'correctOptions',
  'answerOptionIds',
  'answerOptionId',
] as const;
const LEGACY_SHORT_ANSWER_KEY_FIELDS = [
  'expectedKeywords',
  'keywords',
  'answerKeywords',
  'expectedAnswers',
] as const;

/** 归一化可选检查点输出：question 必填、type/options 兜底校验 */
function normalizeCheckpoint(value: Record<string, any>): NonNullable<TeachingTurnOutput['control']['checkpoint']> {
  const options = Array.isArray(value.options)
    ? value.options
        .filter((option: any) => typeof option?.id === 'string' && typeof option?.text === 'string')
        .slice(0, 5)
        .map((option: any) => ({ id: option.id, text: option.text }))
    : [];
  const wantsChoice = value.type === 'single_choice' || value.type === 'multi_choice';
  const type = wantsChoice && options.length >= 2
    ? (value.type as 'single_choice' | 'multi_choice')
    : 'short_answer';
  // 答案键（2026-09-17，审计 §7 P1-1「独立传感器」）：只在校验得住时才留下——
  // 选择题的 id 必须真实存在于 options（否则是模型编的，宁可没有键，也不要做错误的代码裁决）；
  // 简答要点限 1-3 条（与 core yaml「只给 1-3 个核心词」同口径）、每条 ≤40 字。键**不下发给学生**（coordinator 侧负责剥离）。
  const optionIds = new Set(options.map((option) => option.id));
  const rawChoiceKey = readAnswerKeyValue(value, LEGACY_CHOICE_KEY_FIELDS);
  const correctOptionIds = type !== 'short_answer' && Array.isArray(rawChoiceKey)
    ? Array.from(new Set(rawChoiceKey
        .filter((id: any) => typeof id === 'string' && optionIds.has(id))
        .map((id: string) => id.trim())
        .filter(Boolean)))
    : [];
  if (type === 'single_choice' && correctOptionIds.length > 1) correctOptionIds.length = 1;
  const rawShortAnswerKey = readAnswerKeyValue(value, LEGACY_SHORT_ANSWER_KEY_FIELDS);
  const expectedKeywords = type === 'short_answer' && Array.isArray(rawShortAnswerKey)
    ? rawShortAnswerKey
        .filter((keyword: any) => typeof keyword === 'string' && keyword.trim())
        .map((keyword: string) => keyword.trim().slice(0, 40))
        .slice(0, 3)
    : [];
  return {
    question: String(value.question).trim(),
    type,
    ...(type !== 'short_answer' ? { options } : {}),
    ...(correctOptionIds.length > 0 ? { correctOptionIds } : {}),
    ...(expectedKeywords.length > 0 ? { expectedKeywords } : {}),
    ...(typeof value.conceptName === 'string' && value.conceptName.trim()
      ? { conceptName: value.conceptName.trim().slice(0, 60) }
      : {}),
    ...(typeof value.hint === 'string' && value.hint.trim() ? { hint: value.hint.trim() } : {}),
  };
}

/* ─────────────── 检查点出口内容正确性筛查（第二刀，2026-10-08） ───────────────
 * 宽域 A 轨 3/10 课 P0 的**可确定性检出**形态扩到检查点出口：
 * ① 题面/选项算式复算（findArithmeticMismatches）——带错题放行会让学生长期记住错误算式，
 *   伤害大于本轮回退为不出题（与「绝不阻塞课堂」纪律一致：丢检查点，课堂照常）；
 * ② 简答答案键泄漏（filterAnswerLeakingKeywords）——判分口径（normalizeForKeywordMatch
 *   + 同义组任一写法包含即命中）下，要点写法出现在作答前可见文本（题干/选项/hint/reply）里
 *   = 照抄即可骗过代码裁决（全量测试报告 14/15 号结论的病根），该要点剔除；全空则降级为
 *   无标准键（expectedKeywords 整字段省略 → judgeCheckpointAnswer 返回 null → model-reference）。
 * 豁免：考点即概念名（每个写法归一后都等于当前教学点名）——「说出概念名」型简答的合法形态。
 */

/** 题面与每个选项文本的算式复算（纯函数，供单测）；命中清单按出现顺序返回 */
export function findCheckpointArithmeticMismatches(
  question: string,
  options?: Array<{ id: string; text: string }>,
): ArithmeticMismatch[] {
  return [
    ...findArithmeticMismatches(question),
    ...(options ?? []).flatMap((option) => findArithmeticMismatches(option?.text)),
  ];
}

export interface AnswerKeywordLeakScreen {
  /** 泄漏剔除后仍保留的要点（原始写法，含「|」同义组） */
  keptKeywords: string[];
  /** 命中泄漏被剔除的要点（原始写法，供遥测/日志复核） */
  leakedKeywords: string[];
}

/**
 * 简答答案键泄漏检测（纯函数，供单测）。
 *
 * 口径与判分（judgeCheckpointAnswer）严格同源：要点按「|」拆同义组、normalizeForKeywordMatch
 * 归一后做包含判定。**任一**写法出现在**任一**可见文本里 → 整个要点（同义组）剔除——
 * 判分是「组内任一写法出现即满足」，学生照抄可见文本即可命中该组，留着等于白送。
 */
export function filterAnswerLeakingKeywords(params: {
  expectedKeywords: string[];
  /** 作答前学生可见文本：question / options 文本 / hint / 本轮 reply */
  visibleTexts: Array<string | null | undefined>;
  /** 检查点归属概念名（当前教学点名）：考点即概念名时豁免 */
  conceptName?: string | null;
}): AnswerKeywordLeakScreen {
  const concept = normalizeForKeywordMatch(params.conceptName);
  const haystacks = (params.visibleTexts || [])
    .map((text) => normalizeForKeywordMatch(text))
    .filter(Boolean);
  const keptKeywords: string[] = [];
  const leakedKeywords: string[] = [];
  for (const keyword of params.expectedKeywords || []) {
    const raw = String(keyword ?? '').trim();
    if (!raw) continue;
    const alternatives = raw
      .split(/[|｜]/)
      .map(normalizeForKeywordMatch)
      .filter(Boolean);
    if (alternatives.length === 0) {
      keptKeywords.push(raw);
      continue;
    }
    // 概念名豁免（严格版）：每个写法都必须就是概念名本身——「简答要求说出概念名」的
    // 合法形态，题干/回复提到被考查的概念属正当行为，不得按泄漏误杀。
    if (concept && alternatives.every((alt) => alt === concept)) {
      keptKeywords.push(raw);
      continue;
    }
    const leaked = haystacks.some((haystack) => alternatives.some((alt) => haystack.includes(alt)));
    (leaked ? leakedKeywords : keptKeywords).push(raw);
  }
  return { keptKeywords, leakedKeywords };
}

type NormalizedCheckpoint = NonNullable<TeachingTurnOutput['control']['checkpoint']>;

/**
 * 检查点出口筛查接线（normalizeOutput 调用；遥测只打标、不阻塞——最坏情况本轮回退为不出题）。
 * 返回 null = 丢弃检查点（本轮不出题）。
 */
export function screenCheckpointOutput(
  value: Record<string, any>,
  reply: string,
  conceptName?: string | null,
): NormalizedCheckpoint | null {
  const checkpoint = normalizeCheckpoint(value);
  const arithmetic = findCheckpointArithmeticMismatches(checkpoint.question, checkpoint.options);
  if (arithmetic.length > 0) {
    logger.warn('[TeachingTurnAgent] 检查点题面/选项算式复算不匹配，丢弃检查点（本轮回退为不出题）', {
      mismatches: arithmetic.map((m) => m.expr),
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-checkpoint',
      faultCategory: 'MODEL_ARITHMETIC_MISMATCH',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['checkpoint.question', 'checkpoint.options'],
      mitigationApplied: 'drop-checkpoint-skip-question-this-turn',
      rootCauseMessage: arithmetic.map((m) => m.expr).join('; '),
    });
    return null;
  }
  // 新检查点必须在展示前带可用答案键（2026-11-21）：选择题没有 correctOptionIds、或键里的 id
  // 不在 options 里时，判分只能退回 model-reference——题目仍会占掉一次「独立证据」槽位却
  // 判不了对错。这里直接丢弃本题（课堂照常继续，不阻塞），下一轮按正常出题时机再出。
  // 简答不在此列：确实不适合给要点时，model-reference 是显式允许的弱证据通道
  // （见 lesson-contract 的证据来源口径），不能一律判死。
  if (checkpoint.type !== 'short_answer' && (checkpoint.correctOptionIds?.length ?? 0) === 0) {
    logger.warn('[TeachingTurnAgent] 选择题检查点缺少可用答案键，丢弃检查点（本轮回退为不出题）', {
      type: checkpoint.type,
      optionCount: checkpoint.options?.length ?? 0,
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-checkpoint',
      faultCategory: 'MODEL_ANSWER_KEY_MISSING',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['checkpoint.correctOptionIds'],
      mitigationApplied: 'drop-checkpoint-missing-answer-key',
      rootCauseMessage: `choice checkpoint without valid answer key (type=${checkpoint.type}, options=${checkpoint.options?.length ?? 0})`,
    });
    return null;
  }
  const keywords = checkpoint.expectedKeywords;
  if (keywords && keywords.length > 0) {
    const { keptKeywords, leakedKeywords } = filterAnswerLeakingKeywords({
      expectedKeywords: keywords,
      visibleTexts: [
        checkpoint.question,
        ...(checkpoint.options ?? []).map((option) => option.text),
        checkpoint.hint,
        reply,
      ],
      conceptName,
    });
    if (leakedKeywords.length > 0) {
      logger.warn('[TeachingTurnAgent] 简答答案键要点泄漏到学生可见文本，已剔除', {
        leaked: leakedKeywords,
        kept: keptKeywords,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-checkpoint',
        faultCategory: 'MODEL_ANSWER_LEAK',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['checkpoint.expectedKeywords'],
        mitigationApplied: keptKeywords.length > 0 ? 'strip-leaked-keywords' : 'drop-answer-key-model-reference',
        rootCauseMessage: leakedKeywords.join('; '),
      });
      if (keptKeywords.length === 0) {
        // 全空 → 无标准键形态：expectedKeywords 整字段省略（judgeCheckpointAnswer 对
        // 无键返回 null → 调用方标 judgedBy='model-reference'，不冒充独立传感器）
        const { expectedKeywords: _dropped, ...withoutKey } = checkpoint;
        void _dropped;
        return withoutKey;
      }
      return { ...checkpoint, expectedKeywords: keptKeywords };
    }
  }
  return checkpoint;
}

/** 引文逐字核对用的空白归一（与 `material-refs.ts#isQuoteVerbatim` 同口径）。 */
function normalizeForQuote(text: unknown): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * evidence 必须是**学生本轮原话的逐字片段**（2026-09-23 采纳外部评审建议）。
 *
 * 为什么从"提示词建议"升级为"代码硬约束"：此前只在规则里要求"evidence 必须引用学生本轮原话
 * （不可定位则不输出该项）"，但归一化只做了 `trim().slice(0,300)`——**模型修饰过的"引文"照样落库**，
 * 误解台账的证据链就虚了。这里照本仓既有做法（`material-refs.ts#isQuoteVerbatim`）逐字核对，
 * **核对不过就丢弃该条**（宁缺勿编：没有可定位的证据，就不该断言学生有这个误解）。
 */
export function isVerbatimEvidence(evidence: unknown, learnerMessage: unknown): boolean {
  const quote = normalizeForQuote(evidence);
  if (quote.length < 2) return false;
  const haystack = normalizeForQuote(learnerMessage);
  if (!haystack) return false;
  return haystack.includes(quote);
}

/**
 * ktEstimate.conceptMastery[].evidence 的**模型自述护栏**（2026-10-22，T8 边界集实测 T8B-11）。
 *
 * 证据窗随 memory_traces.ktEvidence 落库后是检查器/审计的核对材料，但实测出现模型把
 * **自己的估计过程**写进 evidence（「本轮尚未作答，依据历史稳定掌握记录保守估计」——
 * 通篇没有学生言行，是模型在解释自己为何这么估）。与误解台账 2026-09-23 同轨迹：
 * 提示词早已要求「学生原话依据」，仍被偶发无视 → 升级确定性兜底。
 *
 * 与 isVerbatimEvidence 的刻意差异：掌握度窗口允许**转述**（T8 实测多数合法证据是白描
 * 转述而非逐字引用，逐字核对会误杀），黑名单只杀「说话人不是学生」的自述条目——命中
 * 即丢弃 evidence（mastery 保留：θ−d 路由信号另有累积依据；列语义「无证据 = 不落」）。
 */
const KT_MODEL_NARRATION_RE = /(尚未作答|尚未回答|没有作答|未作答|保守估计|依据历史|根据历史|历史掌握|掌握记录|系统记录|课堂记录|无充分证据|历史稳定|依据稳定)/;

export function sanitizeKtEvidence(evidence: unknown): string | undefined {
  if (typeof evidence !== 'string') return undefined;
  const t = evidence.trim().slice(0, 200);
  if (!t) return undefined;
  if (KT_MODEL_NARRATION_RE.test(t)) {
    logger.warn('[TeachingTurnAgent] ktEstimate evidence 疑似模型自述（黑名单命中），已丢弃', {
      sample: t.slice(0, 60),
    });
    return undefined;
  }
  return t;
}

/** 归一化结构化误解台账（G-R-R Phase 1）：过滤缺证据项 + **evidence 逐字核对**，置信度收敛到 0|25|50|75|100 五档 */
function normalizeMisconceptions(value: any, learnerMessage = ''): { misconceptions?: NonNullable<TeachingTurnOutput['analysis']['misconceptions']> } {
  if (!Array.isArray(value) || value.length === 0) return {};
  const mapped = value
    .filter((item: any) => item && typeof item?.hypothesis === 'string' && item.hypothesis.trim())
    .slice(0, 8)
    .map((item: any) => ({
      conceptKey: typeof item.conceptKey === 'string' ? item.conceptKey.trim().slice(0, 120) : '',
      hypothesis: String(item.hypothesis).trim().slice(0, 300),
      canonicalLabel: typeof item.canonicalLabel === 'string' && item.canonicalLabel.trim()
        ? item.canonicalLabel.trim().slice(0, 200)
        : null,
      confidence: [0, 25, 50, 75, 100].includes(Number(item.confidence)) ? Number(item.confidence) : 50,
      evidence: typeof item.evidence === 'string' ? item.evidence.trim().slice(0, 300) : '',
      status: item.status === 'confirmed' || item.status === 'addressed' ? String(item.status) : 'suspected',
    }));
  // 逐字核对：evidence 定位不到学生原话 → 丢弃该条（不是清空 evidence，而是整条不要）
  const items = mapped.filter((item: any) => isVerbatimEvidence(item.evidence, learnerMessage));
  if (items.length < mapped.length) {
    logger.warn('[TeachingTurnAgent] 误解台账 evidence 逐字核对未通过，已丢弃', {
      reported: mapped.length,
      kept: items.length,
      dropped: mapped.length - items.length,
    });
  }
  return items.length > 0 ? { misconceptions: items } : {};
}

/**
 * confusionPoints 归一化（2026-11-12 收口：卡点 chip 只认**有证据的误解**）。
 *
 * 此前 LLM 直接输出的 confusionPoints 原样采纳、零核对——上屏闸门（confusionEvidenced，
 * 来自逐字核对通过的 misconceptions）与 chip 内容（软通道）不同源：一条有证据的误解
 * 打开门，编造的卡点文案照样填进去。实测（2026-11-12 跑步咨询会话）：模型把系统板书
 * 截断脑补成「误以为板书只有五轮、不清楚任务要观察什么」并上屏成卡点，而学生看到的
 * 确实只有 5 帧——归因与事实相反。现在统一从**逐字核对通过**的 misconceptions 派生
 * （canonicalLabel 优先，其次 hypothesis），模型不再有免检通道；没有有证据的误解就不上屏。
 */
function resolveConfusionPoints(rawMisconceptions: any, learnerMessage: string): string[] {
  const normalized = normalizeMisconceptions(rawMisconceptions, learnerMessage);
  if (!normalized.misconceptions?.length) return [];
  const derived = normalized.misconceptions
    .map((m) => m.canonicalLabel || m.hypothesis)
    .filter(Boolean) as string[];
  return Array.from(new Set(derived)).slice(0, 5);
}

/**
 * 万能确认词（放到哪节课都成立）：命中且 label 不带当前点名时，改写成带点名的具体动作。
 * 2026-11-02 用户反馈「快选没什么意义」——"掌握了，继续 / 再讲一遍"每节课一字不差，
 * 学生看不出点下去会讲哪个点；core 规则已要求带点名，这里是模型不照做时的确定性兜底。
 */
const GENERIC_CONFIRM_LABEL_RE =
  /^(掌握了?[，,]?继续|继续|再讲一遍|再讲一次|再听一遍|懂了|明白了|不太懂|没掌握|不会|再练一个|下一个|好的)$/;

/** 点名截短：保证改写后的 label 不超过 12 字（positive「…」懂了=11 / negative「…」还没懂=12） */
function clipSignedPoint(point: string): string {
  const trimmed = point.trim();
  return trimmed.length > 6 ? `${trimmed.slice(0, 6)}…` : trimmed;
}

/** 归一化确认动作组（knowledge.confirmCheck）：恰好 2 个动作、字段限长；不合法返回空 */
function normalizeConfirmCheck(value: any, currentPoint?: string | null): { confirmCheck?: NonNullable<TeachingTurnOutput['knowledge']['confirmCheck']> } {
  if (!value || typeof value !== 'object') return {};
  const rawActions = Array.isArray(value.actions) ? value.actions : [];
  const pointLabel = clipSignedPoint(String(currentPoint || ''));
  const actions = rawActions
    .filter((a: any) => a && typeof a?.label === 'string' && a.label.trim() && typeof a?.message === 'string' && a.message.trim())
    .slice(0, 2)
    .map((a: any, index: number) => {
      const rawLabel = String(a.label).trim();
      const isGeneric = GENERIC_CONFIRM_LABEL_RE.test(rawLabel.replace(/\s/g, ''));
      // 顺序语义见 core：actions[0]=正面（认可继续）、actions[1]=反面（还需要帮助）
      const label = isGeneric && pointLabel
        ? (index === 0 ? `「${pointLabel}」懂了` : `「${pointLabel}」还没懂`)
        : rawLabel;
      return {
        label: label.slice(0, 12),
        message: String(a.message).trim().slice(0, 120),
      };
    });
  if (actions.length !== 2) return {};
  return {
    confirmCheck: {
      prompt: typeof value.prompt === 'string' ? value.prompt.trim().slice(0, 40) : '',
      actions,
    },
  };
}

/**
 * 归一化回合级知识状态估计（θ−d 路由信号）：数值钳制、推荐值白名单、kcId 透传。
 * kcId 是**稳定身份键**（可选）：原样保留（去空白/限长），不做任何按名字推断的补写——
 * 模型没回填就没有，写入侧回落自由文本名（见 memory-trace.service resolveConceptIdSafe）。
 * evidence 走 KT_MODEL_NARRATION_RE 黑名单（见 sanitizeKtEvidence）。
 */
function normalizeKtEstimate(value: any): { ktEstimate?: NonNullable<TeachingTurnOutput['analysis']['ktEstimate']> } {
  if (!value || typeof value !== 'object') return {};
  const conceptMastery = Array.isArray(value.conceptMastery)
    ? value.conceptMastery
        .filter((item: any) => item && typeof item?.conceptKey === 'string' && item.conceptKey.trim())
        .slice(0, 5)
        .map((item: any) => {
          const evidence = sanitizeKtEvidence(item.evidence);
          return {
            conceptKey: String(item.conceptKey).trim().slice(0, 120),
            ...(normalizeKcId(item.kcId) ? { kcId: normalizeKcId(item.kcId)! } : {}),
            mastery: Number.isFinite(Number(item.mastery)) ? Math.max(0, Math.min(1, Number(item.mastery))) : 0.5,
            ...(evidence ? { evidence } : {}),
          };
        })
    : undefined;
  const result: NonNullable<TeachingTurnOutput['analysis']['ktEstimate']> = {};
  if (conceptMastery && conceptMastery.length > 0) result.conceptMastery = conceptMastery;
  if (Number.isFinite(Number(value.currentTaskDifficulty))) {
    result.currentTaskDifficulty = Math.max(0, Math.min(1, Number(value.currentTaskDifficulty)));
  }
  if (typeof value.recommendation === 'string' && ['consolidate', 'advance', 'challenge', 'scaffold'].includes(value.recommendation)) {
    result.recommendation = value.recommendation;
  }
  return Object.keys(result).length > 0 ? { ktEstimate: result } : {};
}

/** 归一化 PF 解法尝试台账：过滤缺方法描述的项，outcome 收敛到四值 */
function normalizeRsmAttempts(value: any): { rsmAttempts?: NonNullable<TeachingTurnOutput['analysis']['rsmAttempts']> } {
  if (!Array.isArray(value) || value.length === 0) return {};
  const items = value
    .filter((item: any) => item && typeof item?.method === 'string' && item.method.trim())
    .slice(0, 6)
    .map((item: any) => ({
      method: String(item.method).trim().slice(0, 200),
      outcome: ['stuck', 'partial', 'wrong', 'success'].includes(item?.outcome) ? String(item.outcome) : 'partial',
      evidence: typeof item?.evidence === 'string' ? item.evidence.trim().slice(0, 300) : '',
    }));
  return items.length > 0 ? { rsmAttempts: items } : {};
}

/** 归一化求助行为分流：自由描述（放宽枚举约束），截断限长；空值丢弃 */
function normalizeHelpSeekingType(value: any): { helpSeekingType?: string } {
  if (typeof value !== 'string') return {};
  const t = value.trim().slice(0, 120);
  return t ? { helpSeekingType: t } : {};
}

/**
 * 上线载荷里的对话历史：只保留 角色 / 内容 / 时间（走查 B-3）。
 *
 * 此前每条消息的 `analysis`（理解度/困惑点/情绪/负荷…）随历史一起进载荷，但
 * **teaching-turn 的规则与代码都不读历史消息的 analysis** —— 规则里的
 * `analysis.*`（第 87/104/108/109 条）指的是**本轮要产出的** analysis，
 * 上一轮的分析另走 `analysisStage`（双引擎试点）单独字段。
 * 而 `teaching-wrapup` 的输入是**另处组装**且明确声明"含 analysis 标注"，
 * 因此不受此处影响。
 * 收益：逐条 analysis 让单轮 prompt 多出约 1–2k tokens（首轮实测 ~14.5k），
 * 裁掉可降 TTFT；不影响模型可见的对话文本。
 * 时间戳同样不发：skill 的输入契约就是 `{ role, content }`，且 prompt 未引用
 * 消息时间（节奏信息走 `interactionProfile` 的 idleMsBefore 等更精确的字段）。
 */
export function toWireMessages(
  messages: TeachingTurnInput['messages']
): Array<{ role: string; content: string }> {
  return (Array.isArray(messages) ? messages : []).map((message) => ({
    role: message.role,
    content: message.content,
  }));
}

/** 单次教学回合请求里随历史回流的课堂配图上限（更早的图退化为文本） */
const MAX_HISTORY_IMAGES_PER_REQUEST = 4;

/**
 * 收集历史消息随带的课堂配图（2026-10-18 #123 视觉）：从最近的消息往回数，
 * 超过 `MAX_HISTORY_IMAGES_PER_REQUEST` 的旧图不再进请求（文本保留）。
 *
 * 为什么**不把图挂在历史 assistant 消息上**（最初的实现，实测证伪）：
 * 平台上游 zoujian 网关对 `role:'assistant'` 消息里的 image_url 内容块返回
 * 400 invalid_request（先挂起 100+s 再 400；`npm run vision:probe -- --history-image` 可复现），
 * 而挂在 user 消息上的图片块正常（`vision:probe` 两种模式对照）。因此本链改为：
 * 历史消息保持纯文本，历史配图统一附加到**本轮 user 消息**尾部（见 buildTeachingTurnMessages）。
 */
export function collectHistoryImages(messages: TeachingTurnInput['messages']): TeachingTurnMessageImage[] {
  const source = Array.isArray(messages) ? messages : [];
  const collected: TeachingTurnMessageImage[] = [];
  let budget = MAX_HISTORY_IMAGES_PER_REQUEST;
  for (let index = source.length - 1; index >= 0 && budget > 0; index -= 1) {
    const images = Array.isArray(source[index]?.images) ? source[index].images!.filter((image) => image?.url) : [];
    if (images.length === 0) continue;
    const kept = images.slice(-budget);
    collected.unshift(...kept);
    budget -= kept.length;
  }
  return collected;
}

/**
 * 图片按「谁发的、什么时候发的」分桶（2026-11-12 学生发图）。
 *
 * #123 只有一种图——老师画的板书图，归属标签可以一句话定死。学生也能发图之后，
 * 同一份历史里最多有三种来源，归属标签必须分角色，否则模型会把学生的作业照片
 * 读成「老师的板书」（或反过来「我没画过这张图」）：
 * - learnerCurrent：最后一条 user 消息的图 = 学生本轮发来的输入（回复必须直接回应）；
 * - teacherHistory / learnerHistory：更早的图，共享 MAX_HISTORY_IMAGES_PER_REQUEST 预算
 *   （越近越相关，从最新往回数），进请求时各自带归属标签。
 */
interface PartitionedTurnImages {
  learnerCurrent: TeachingTurnMessageImage[];
  teacherHistory: TeachingTurnMessageImage[];
  learnerHistory: TeachingTurnMessageImage[];
}

export function partitionTurnImages(messages: TeachingTurnInput['messages']): PartitionedTurnImages {
  const source = Array.isArray(messages) ? messages : [];
  let lastUserIndex = -1;
  for (let i = source.length - 1; i >= 0; i -= 1) {
    if (source[i]?.role === 'user') {
      lastUserIndex = i;
      break;
    }
  }
  const out: PartitionedTurnImages = { learnerCurrent: [], teacherHistory: [], learnerHistory: [] };
  let budget = MAX_HISTORY_IMAGES_PER_REQUEST;
  for (let index = source.length - 1; index >= 0; index -= 1) {
    const images = Array.isArray(source[index]?.images) ? source[index].images!.filter((image) => image?.url) : [];
    if (images.length === 0) continue;
    if (index === lastUserIndex) {
      out.learnerCurrent = images.slice(-MAX_VISION_IMAGES_PER_MESSAGE);
      continue;
    }
    const kept = images.slice(-budget);
    if (kept.length === 0) continue;
    if (source[index].role === 'assistant') out.teacherHistory.unshift(...kept);
    else out.learnerHistory.unshift(...kept);
    budget -= kept.length;
    if (budget <= 0) break;
  }
  return out;
}

/**

/**
 * 条件条款（A 项，2026-09-23；2026-11-30 补全为显式条件）：只在对应输入**真的满足条件**时才需要
 * 发送的执行规则 / 边界约束（2026-11-30 实测 54 条 / 16,842 字 = 编译产物的 38.1%；常驻段 25,248 字）。
 *
 * 为什么不"逐请求删 system"：规则原本在 system **前缀**里，逐请求改动会让前缀缓存整块失效
 * （连后面 ~15.8k 的 payload 一起重算），净亏。改为：system 只留常驻规则（稳定 → 可缓存），
 * 条件条款按需注入**本来就逐回合变化**的载荷尾部（`conditionalRules`）。
 *
 * 条件怎么声明（2026-11-30）：yaml 条目以 `〔when:<条件>〕` 开头即为条件条款——运行时剥掉标记、按条件求值。
 * - 条件语法：`路径`（有值即成立：null/undefined/false/空串/空数组/空对象不算）、`!`、`&&`、`||`、括号、
 *   `路径 === 字面量` / `!==`（字面量：'串'、"串"、true/false/null、数字）。路径对着 **TeachingTurnInput 的
 *   原始形状**求值，不是重排后的载荷键名（例如 checkpointHistory 装配在 scenario 下）。
 * - 边界约束段**只认显式标记**：约束正文里「若输入提供 X」多半是行文，按开头猜会猜错键而静默丢条款。
 * - 执行规则段保留 2026-09-23 的「开头猜」作为回退：DB 里未重编译的旧产物行为不变。
 * - 条件写错（语法不合法）时按**成立**处理——宁可多注一条，也不静默漏掉一条硬约束；测试负责拦住写错的标记。
 */
export type ConditionalItemKind = 'rule' | 'constraint';

export interface ConditionalRule {
  /**
   * 条目正文里引用的输入字段路径（旧版按开头猜出来的键，供既有脚本/诊断按 key 取条目）。
   * 显式标记的条目以 `when` 为准，`key` 只是正文里抽出的第一个路径。
   */
  key: string;
  /** 显式条件（`〔when:…〕` 标记里的原文）；null = 旧版规则（按 key 判存在 / 走 overrides） */
  when: string | null;
  /** 来源段：rule = 执行规则，constraint = 边界约束 */
  kind: ConditionalItemKind;
  /** 条目正文（去掉编号/项目符号与标记） */
  text: string;
}

const CONDITIONAL_RULE_LEAD = /^(?:若输入提供|如果输入提供|若 classroomEventContext)/;
/** 显式条件标记：条目正文以此开头（〔〕 不是 YAML 指示符，plain scalar 可直接以它起头） */
const CONDITIONAL_MARKER = /^〔when:(.*?)〕/;

/** 参与切分的段：执行规则按编号切条，边界约束按项目符号切条 */
const CONDITIONAL_SECTIONS: ReadonlyArray<{ heading: string; kind: ConditionalItemKind; itemStart: RegExp }> = [
  { heading: '## 执行规则', kind: 'rule', itemStart: /^\d+\.\s*(.*)$/ },
  { heading: '## 边界约束', kind: 'constraint', itemStart: /^-\s+(.*)$/ },
];

/** 值条件（字段常在、但值通常不满足）：不能只判"字段存在" */
const CONDITIONAL_RULE_OVERRIDES: Record<string, (input: TeachingTurnInput) => boolean> = {
  'controls.temporalGap': (input) => (input?.controls as any)?.temporalGap?.isLongGap === true,
  // 规则 74 原文写「若输入提供 behavioralProfile」（抽键得顶层 `behavioralProfile`），但字段的**装配位置**
  // 是 `scenario.behavioralProfile`（teaching-turn-shared.ts 组 scenario 时在该键下）——缺这条覆盖时
  // hasPathValue 走顶层恒 false，规则被静默剥离，模型看不到"怎么用行为投影"（2026-10-17 实测）。
  behavioralProfile: (input) => {
    const v = input?.scenario?.behavioralProfile;
    return v != null && typeof v === 'object' && Object.keys(v as object).length > 0;
  },
};

/** 从规则正文里抽出它引用的输入字段路径（如 `scenario.materials`）。 */
function extractRuleField(ruleText: string): string {
  const backticked = ruleText.match(/`([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+)`/);
  if (backticked) return backticked[1];
  const plain = ruleText.match(/(?:输入提供|输入里|输入包含)\s*([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)/);
  if (plain) return plain[1];
  const anyPath = ruleText.match(/([a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_.]*)/);
  return anyPath ? anyPath[1] : '';
}

/** 路径取值（非空即存在）：数组看长度、字符串看 trim、boolean 只认 true。 */
function hasPathValue(root: unknown, path: string): boolean {
  if (!path) return false;
  let current: any = root;
  for (const segment of path.split('.')) {
    if (current == null) return false;
    current = current[segment];
  }
  if (current == null || current === false) return false;
  if (Array.isArray(current)) return current.length > 0;
  if (typeof current === 'string') return current.trim().length > 0;
  return true;
}

// —— 显式条件求值（〔when:…〕）——
// 语法：or := and ('||' and)* ｜ and := unary ('&&' unary)* ｜ unary := '!' unary | primary
//      primary := '(' or ')' | 路径 [('===' | '!==') 字面量]
// 语义：裸路径 = 有值（isPresent）；路径缺失时 `=== 字面量` 为假、`!==` 为真。求值对象是**原始 input**。

type ConditionFn = (input: TeachingTurnInput) => boolean;
type ConditionLiteral = string | number | boolean | null;
type ConditionOp = '!' | '&&' | '||' | '===' | '!==' | '(' | ')';
type ConditionToken =
  | { type: 'path'; value: string }
  | { type: 'literal'; value: ConditionLiteral }
  | { type: 'op'; value: ConditionOp };

/** 路径原始取值（不判存在性） */
function readPath(root: unknown, path: string): unknown {
  let current: any = root;
  for (const segment of path.split('.')) {
    if (current == null) return undefined;
    current = current[segment];
  }
  return current;
}

/** 显式条件用的「有值」判定：比 hasPathValue 多一条——空对象不算有值（行为投影等在无样本时会给 `{}`） */
function isPresent(value: unknown): boolean {
  if (value == null || value === false) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  return true;
}

function literalEquals(value: unknown, literal: ConditionLiteral): boolean {
  if (literal === null) return value == null;
  if (typeof literal === 'boolean') return value === literal;
  if (typeof literal === 'number') return typeof value === 'number' && value === literal;
  return typeof value === 'string' && value === literal;
}

function tokenizeCondition(source: string): ConditionToken[] | null {
  const tokens: ConditionToken[] = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    if (/^\s/.test(rest)) {
      index += 1;
      continue;
    }
    const op = rest.match(/^(===|!==|&&|\|\||[!()])/);
    if (op) {
      tokens.push({ type: 'op', value: op[1] as ConditionOp });
      index += op[1].length;
      continue;
    }
    const quoted = rest.match(/^'([^']*)'|^"([^"]*)"/);
    if (quoted) {
      tokens.push({ type: 'literal', value: quoted[1] ?? quoted[2] ?? '' });
      index += quoted[0].length;
      continue;
    }
    const keyword = rest.match(/^(true|false|null)\b/);
    if (keyword) {
      tokens.push({ type: 'literal', value: keyword[1] === 'null' ? null : keyword[1] === 'true' });
      index += keyword[1].length;
      continue;
    }
    const number = rest.match(/^-?\d+(?:\.\d+)?\b/);
    if (number) {
      tokens.push({ type: 'literal', value: Number(number[0]) });
      index += number[0].length;
      continue;
    }
    const path = rest.match(/^[A-Za-z_][\w]*(?:\.[\w]+)*/);
    if (path) {
      tokens.push({ type: 'path', value: path[0] });
      index += path[0].length;
      continue;
    }
    return null; // 出现语法之外的字符 → 整条条件不合法
  }
  return tokens;
}

/** 把条件原文编译成求值函数；语法不合法返回 null（调用方按「成立」兜底，不静默丢条款） */
function compileCondition(source: string): ConditionFn | null {
  const tokens = tokenizeCondition(source);
  if (!tokens || tokens.length === 0) return null;
  let position = 0;
  const peek = (): ConditionToken | undefined => tokens[position];
  const take = (): ConditionToken | undefined => tokens[position++];
  const isOp = (token: ConditionToken | undefined, value: string): boolean =>
    token?.type === 'op' && token.value === value;

  const parsePrimary = (): ConditionFn | null => {
    const token = take();
    if (!token) return null;
    if (isOp(token, '(')) {
      const inner = parseOr();
      if (!inner || !isOp(take(), ')')) return null;
      return inner;
    }
    if (token.type === 'path') {
      const path = token.value;
      const operator = peek();
      if (operator?.type === 'op' && (operator.value === '===' || operator.value === '!==')) {
        take();
        const literal = take();
        if (!literal || literal.type !== 'literal') return null;
        const expected = literal.value;
        const expectEqual = operator.value === '===';
        return (input) => literalEquals(readPath(input, path), expected) === expectEqual;
      }
      return (input) => isPresent(readPath(input, path));
    }
    // 允许 〔when:true〕 / 〔when:false〕 作占位
    if (token.type === 'literal' && typeof token.value === 'boolean') {
      const constant = token.value;
      return () => constant;
    }
    return null;
  };
  const parseUnary = (): ConditionFn | null => {
    if (isOp(peek(), '!')) {
      take();
      const inner = parseUnary();
      return inner ? (input) => !inner(input) : null;
    }
    return parsePrimary();
  };
  const parseAnd = (): ConditionFn | null => {
    let left = parseUnary();
    while (left && isOp(peek(), '&&')) {
      take();
      const right = parseUnary();
      const previous = left;
      left = right ? (input) => previous(input) && right(input) : null;
    }
    return left;
  };
  const parseOr = (): ConditionFn | null => {
    let left = parseAnd();
    while (left && isOp(peek(), '||')) {
      take();
      const right = parseAnd();
      const previous = left;
      left = right ? (input) => previous(input) || right(input) : null;
    }
    return left;
  };

  const root = parseOr();
  return root && position === tokens.length ? root : null;
}

const CONDITION_CACHE = new Map<string, ConditionFn | null>();

/** 单条显式条件的求值入口（也供测试/诊断直接调用）；语法不合法 → null */
export function isConditionMet(when: string, input: TeachingTurnInput): boolean | null {
  let compiled = CONDITION_CACHE.get(when);
  if (compiled === undefined) {
    compiled = compileCondition(when);
    CONDITION_CACHE.set(when, compiled);
  }
  return compiled ? compiled(input) : null;
}

/** 条目正文属于条件条款则返回它，否则 null（= 常驻） */
function classifyConditionalItem(body: string, kind: ConditionalItemKind): ConditionalRule | null {
  const marker = body.match(CONDITIONAL_MARKER);
  if (marker) {
    const text = body.slice(marker[0].length).replace(/^\s+/, '');
    // key 从正文（而非标记）里抽：与旧版按开头猜出来的键保持一致，既有按 key 取条目的脚本不受影响；
    // 正文里没有路径时退回条件里的第一个路径（仅供诊断/按 key 取条目，判定一律以 when 为准）
    const textKey = extractRuleField(text);
    return {
      key: textKey || marker[1].match(/[A-Za-z_][\w]*(?:\.[\w]+)*/)?.[0] || '',
      when: marker[1].trim(),
      kind,
      text,
    };
  }
  // 回退：只有执行规则段认「开头猜」（旧产物兼容）；约束段的「若输入提供」是行文，不当条件
  if (kind === 'rule' && CONDITIONAL_RULE_LEAD.test(body)) {
    return { key: extractRuleField(body), when: null, kind, text: body };
  }
  return null;
}

/**
 * 把编译产物切成「常驻提示词」与「条件条款」：条件条款从 system 里摘出（执行规则常驻部分重编号，
 * 规则之间无编号互引 → 安全），由 buildPromptInput 在条件成立时注入载荷尾部。
 * 执行规则段：显式标记 + 旧版开头猜；边界约束段：只认显式标记。
 */
export function splitConditionalRules(systemPrompt: string): { stable: string; rules: ConditionalRule[] } {
  const source = String(systemPrompt || '');
  const lines = source.split('\n');
  const rules: ConditionalRule[] = [];
  const rebuiltSections: Array<{ start: number; end: number; lines: string[] }> = [];

  for (const section of CONDITIONAL_SECTIONS) {
    const start = lines.findIndex((line) => line.trim() === section.heading);
    if (start < 0) continue;
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^##\s/.test(lines[index])) {
        end = index;
        break;
      }
    }

    const resident: string[] = [];
    let buffer: string[] | null = null;
    let firstItemIndex = -1;
    let lastItemEnd = start;
    const capturedBefore = rules.length;
    const flush = () => {
      if (!buffer) return;
      const body = buffer.join('\n');
      buffer = null;
      const conditional = classifyConditionalItem(body, section.kind);
      if (conditional) rules.push(conditional);
      else resident.push(body);
    };
    for (let index = start + 1; index < end; index += 1) {
      const match = lines[index].match(section.itemStart);
      if (match) {
        flush();
        if (firstItemIndex < 0) firstItemIndex = index;
        buffer = [match[1]];
        lastItemEnd = index + 1;
      } else if (buffer && lines[index].trim()) {
        buffer.push(lines[index]); // 续行（当前产物无，保留以防条目改写为多行）
        lastItemEnd = index + 1;
      }
    }
    flush();

    if (rules.length === capturedBefore) continue; // 本段没有被摘出的条目 → 原样保留
    const head = lines.slice(start + 1, firstItemIndex); // 标题与首条之间（当前产物为一个空行）
    const tail = lines.slice(lastItemEnd, end); // 末条与下一节之间（当前产物为一个空行；末段则含结尾换行）
    const body = resident.map((item, index) => (section.kind === 'rule' ? `${index + 1}. ${item}` : `- ${item}`));
    rebuiltSections.push({
      start: start + 1,
      end,
      lines: body.length > 0 ? [...head, ...body, ...tail] : (tail.length > 0 ? tail : head),
    });
  }

  if (rules.length === 0) return { stable: source, rules: [] };
  const stableLines = [...lines];
  // 从后往前替换，前面的区间的下标不受影响
  for (const section of rebuiltSections.sort((a, b) => b.start - a.start)) {
    stableLines.splice(section.start, section.end - section.start, ...section.lines);
  }
  return { stable: stableLines.join('\n'), rules };
}

/** 本轮适用的条件条款（显式条件按语法求值；旧版规则按输入存在性 / overrides 判定）。 */
export function selectApplicableItems(rules: ConditionalRule[], input: TeachingTurnInput): ConditionalRule[] {
  return rules.filter((rule) => {
    if (rule.when != null) {
      const met = isConditionMet(rule.when, input);
      return met === null ? true : met; // 条件写错 → 按成立兜底（多注一条，不静默丢硬约束）
    }
    const override = CONDITIONAL_RULE_OVERRIDES[rule.key];
    if (override) return override(input);
    return hasPathValue(input, rule.key);
  });
}

/** 本轮适用的条件条款正文（保持原顺序：执行规则在前、边界约束在后）。 */
export function selectApplicableRules(rules: ConditionalRule[], input: TeachingTurnInput): string[] {
  return selectApplicableItems(rules, input).map((rule) => rule.text);
}

/** 编译产物里的条件规则（取自默认产物；DB ACTIVE 与 .md 同源编译，判据一致）。 */
const CONDITIONAL_RULES = splitConditionalRules(TEACHING_TURN_PROMPT).rules;

function buildPromptInput(input: TeachingTurnInput) {
  // KV 前缀缓存友好化：scenario 内动态子键（contextCompression/interactionProfile）挪到尾部，
  // 稳定主体（任务/路径/策略上下文）保持前置，最大化 user 内前缀命中
  const {
    interactionProfile: scenarioInteractionProfile,
    contextCompression: scenarioCompression,
    // 载荷审计（2026-09-25）：这些子键是 scenario 里的逐回合变化项（其余整课恒定），
    // 留在 scenario 体内会把稳定主体打断 → 提取到载荷尾部（见 buildTeachingTurnMessages 的分流注释）。
    // 模板里的引用路径同步改为顶层键名（core yaml 已同步）。
    behavioralProfile: scenarioBehavioralProfile,
    checkpointHistory: scenarioCheckpointHistory,
    priorMisconceptions: scenarioPriorMisconceptions,
    // 尾部已单独注入 supplementaryMaterial，scenario 体内不再重复携带
    supplementaryMaterial: scenarioSupplementaryMaterial,
    // 诚实回执（2026-11-22 切口 C）：与 supplementaryMaterial 同为逐回合变化子键 → 同纪律提取到尾部
    supplementStatus: scenarioSupplementStatus,
    // 学生贴链接（2026-11-23）：预抓成果与读取状态同为逐回合变化子键 → 同纪律提取到尾部
    studentLinkMaterial: scenarioStudentLinkMaterial,
    linkStatus: scenarioLinkStatus,
    // 缓存追踪实测（2026-09-28）：memoryWarmup 是漏网的第 7 个逐回合变化子键——温故点被消费后
    // 逐回合合并回计划（teaching-warmup.ts），留在 scenario（system 消息）会让消费温故的回合
    // 整段 KV 缓存归零。提取到载荷尾部，模板引用路径同步改为顶层键名（core yaml 已同步）。
    memoryWarmup: scenarioMemoryWarmup,
    // 课堂契约支线（2026-11-19）：预算/指令逐回合变化，放载荷尾部，避免打断稳定前缀缓存。
    branchState: scenarioBranchState,
    branchDirective: scenarioBranchDirective,
    ...stableScenario
  } = input.scenario;
  // learner 唯一的动态子键：编排层逐回合改写的难度档位（baseline/adjusted/reasons/evidence）
  const { taskDifficulty, ...stableLearner } = input.learner;

  const latestLearnerMessage = [...input.messages].reverse().find((message) => message.role === 'user')?.content || '';

  // 条件条款按需注入（逐回合变化 → 放在每回合必变键之前）：条件成立才带；来自边界约束段的条目带来源标记，
  // 让模型知道它是约束而不是普通规则
  const applicableItems = selectApplicableItems(CONDITIONAL_RULES, input);
  const conditionalRuleLines = applicableItems.map((item) => (item.kind === 'constraint' ? '- 【边界约束】' : '- ') + item.text);
  logger.debug('[teaching-turn] 条件规则按需注入', {
    injected: applicableItems.length,
    total: CONDITIONAL_RULES.length,
    injectedChars: applicableItems.reduce((sum, item) => sum + item.text.length, 0),
  });
  const conditionalRulesPayload = conditionalRuleLines.length > 0
    ? {
        conditionalRules:
          '【本轮适用规则】以下条款按本轮输入按需下发（承接常驻的执行规则与边界约束，同等生效）：\n'
          + conditionalRuleLines.join('\n'),
      }
    : {};

  // 试飞改造（默认启用；PAYLOAD_STABLE_PREFIX=0 回退旧序）：
  // 真实遥测显示 scenario 每回合必变（因子键 interactionProfile/contextCompression 逐回合变化）。
  // 稳定前缀版：scenario(洁) → learner 前置，其余逐回合变化的键全部后置。
  // 2026-11-08 载荷审计（全 skill 缓存调查）：删掉零引用键 promptDirectives——它是
  // scenario.teachingStrategyGuidance 的散文重述 + taskProfile/currentTaskContext 的锚点重述，
  // 编译产物（md 与 core yaml）里对 promptDirectives 的引用数为 0；被真正消费的是
  // scenario.teachingStrategyGuidance（规则 40）与 scenario.taskProfile / scenario.currentTaskContext
  // （规则 19/22/24/27/30/31/32），三者都仍在载荷里。实测每次可省 ~200–280 tok。
  // 对话上下文单键化：原 visibleDialogueContext / recentDialogueContext 同源重复，收敛为 messages
  // （与 core 输入名一致；沙盘 ref sandbox:teaching.session.messages）。
  // 2026-09-25 前缀缓存修正：对话历史**不再放进载荷**，改由 buildMessages 以真 message 发送
  // （provider 实测只复用整条消息全同的前缀段，载荷内任何变动都会连 system 的 ~10.7k 缓存一起废掉）。
  // 2026-09-25 载荷审计追加：提取 scenario.behavioralProfile / scenario.checkpointHistory /
  // learner.taskDifficulty（彼时仅存的三个载荷内动态子键）到尾部，并把 conditionalRules
  // 提到每回合必变键之前——低频键变化只牺牲其后本来不可命中的字节。
  if (process.env.PAYLOAD_STABLE_PREFIX !== '0') {
    return {
      scenario: stableScenario,
      learner: stableLearner,
      // —— 低频变化项（churn<1）：放在每回合必变键**之前**，稳定回合可并入前缀；
      //    变化时也只牺牲其后本来就无法命中的动态键 ——
      ...conditionalRulesPayload,
      ...(taskDifficulty ? { taskDifficulty } : {}),
      // —— 以下为逐回合变化项，统一后置 ——
      controls: input.controls,
      knowledge: input.knowledge,
      classroomContext: input.classroomContext,
      classroomEventContext: input.classroomEventContext,
      ...(scenarioCheckpointHistory ? { checkpointHistory: scenarioCheckpointHistory } : {}),
      ...(scenarioBehavioralProfile ? { behavioralProfile: scenarioBehavioralProfile } : {}),
      ...(scenarioPriorMisconceptions ? { priorMisconceptions: scenarioPriorMisconceptions } : {}),
      interactionProfile: scenarioInteractionProfile ?? null,
      ...(scenarioCompression ? { contextCompression: scenarioCompression } : {}),
      latestLearnerMessage,
      ...(input._analysisStage ? { analysisStage: input._analysisStage } : {}),
      // 教学配图时机（逐回合变化 → 必须放**载荷尾部**，避免打断 KV 前缀缓存；见 buildPromptInput 注释）
      ...(input.visualOpportunity?.suggested ? { visualOpportunity: input.visualOpportunity } : {}),
      // 当前白板描述（逐回合变化，同样放载荷尾部）：没有它时模型不得说「看图/图上」
      ...(input.boardContext ? { boardContext: input.boardContext } : {}),
      // 教师补充材料（逐回合变化 → 同样放载荷尾部）：上一轮 control.supplement 的入库成果
      ...(scenarioSupplementaryMaterial ? { supplementaryMaterial: scenarioSupplementaryMaterial } : {}),
      // 教师补充槽诚实回执（逐回合变化 → 载荷尾部）：pending=在途承接；expired=坦白没查到
      ...(scenarioSupplementStatus ? { supplementStatus: scenarioSupplementStatus } : {}),
      // 学生贴链接（逐回合变化 → 载荷尾部）：预抓成果 / 读取失败降级提示
      ...(scenarioStudentLinkMaterial ? { studentLinkMaterial: scenarioStudentLinkMaterial } : {}),
      ...(scenarioLinkStatus ? { linkStatus: scenarioLinkStatus } : {}),
      // 温故计划（逐回合被消费合并 → 载荷尾部；模板引用路径已同步为顶层 memoryWarmup）
      ...(scenarioMemoryWarmup ? { memoryWarmup: scenarioMemoryWarmup } : {}),
      // 课堂契约支线（逐回合变化 → 载荷尾部）：预算、停车区、本轮指令
      ...(scenarioBranchState ? { branchState: scenarioBranchState } : {}),
      ...(scenarioBranchDirective ? { branchDirective: scenarioBranchDirective } : {}),
      // 课堂阶段协议（2026-11-26）：本轮阶段与指令，逐回合变化 → 载荷尾部（离输出最近，最不会被忽略）
      ...(input.lessonPhase ? { lessonPhase: input.lessonPhase } : {}),
    };
  }

  return {
    scenario: {
      ...stableScenario,
      ...(scenarioCompression ? { contextCompression: scenarioCompression } : {}),
      interactionProfile: scenarioInteractionProfile,
      ...(scenarioMemoryWarmup ? { memoryWarmup: scenarioMemoryWarmup } : {}),
      ...(scenarioBranchState ? { branchState: scenarioBranchState } : {}),
      ...(scenarioBranchDirective ? { branchDirective: scenarioBranchDirective } : {}),
      ...(scenarioSupplementStatus ? { supplementStatus: scenarioSupplementStatus } : {}),
      ...(scenarioStudentLinkMaterial ? { studentLinkMaterial: scenarioStudentLinkMaterial } : {}),
      ...(scenarioLinkStatus ? { linkStatus: scenarioLinkStatus } : {}),
    },
    knowledge: input.knowledge,
    learner: input.learner,
    controls: input.controls,
    classroomContext: input.classroomContext,
    classroomEventContext: input.classroomEventContext,
    interactionProfile: scenarioInteractionProfile ?? null,
    // 对话历史外移为真 message（见 buildTeachingTurnMessages），载荷不再重复携带
    latestLearnerMessage,
    // 双引擎试点：第一段（推理模型）产出的 analysis 作为第二段的既定认知判定
    ...(input._analysisStage ? { analysisStage: input._analysisStage } : {}),
    ...(input.lessonPhase ? { lessonPhase: input.lessonPhase } : {}),
    ...conditionalRulesPayload,
  };
}

/**
 * 双引擎试点 · 第一段 analysis-only payload：
 * 同 teaching-turn 输入 + 显式指令（只产出 analysis，供推理模型做深层认知判定）
 */
function buildAnalysisOnlyPayload(input: TeachingTurnInput) {
  return {
    ...buildPromptInput(input),
    _analysisOnlyDirective:
      '【本次调用为认知判定阶段】只输出 analysis 对象（含 cognitiveLevel/levelScore/understanding/confusionPoints/engagement/emotionalState/loadBand/loadBasis），'
      + '不输出 reply/knowledge/pedagogy/control。所有判定必须基于输入证据，无证据时按规则取默认值。',
  };
}

function evaluateAcceptanceCriteriaEvidence(input: TeachingTurnInput) {
  return evaluateByCriteria({
    messages: toWireMessages(input.messages),
    acceptanceCriteria: input.scenario.currentTaskContext?.acceptanceCriteria,
    mode: 'criteria'
  });
}

function evaluateCompletionByTaskProfile(input: TeachingTurnInput) {
  return evaluateByProfile({
    messages: toWireMessages(input.messages),
    taskType: input.scenario.taskType,
    knowledgeType: input.scenario.taskProfile?.knowledgeType,
    cognitiveLevel: input.scenario.taskProfile?.cognitiveLevel,
    knowledgePoints: input.knowledge.points,
    taskProfile: input.scenario.taskProfile ? {
      knowledgeType: input.scenario.taskProfile.knowledgeType || undefined,
      cognitiveLevel: input.scenario.taskProfile.cognitiveLevel || undefined,
      coreConcept: input.scenario.taskProfile.coreConcept || undefined
    } : undefined,
    mode: 'profile'
  });
}

/**
 * 看板指代词（2026-11-04）：「左边那栏 / 右边第 2 条 / 板书 / 看板 / 如上图 / 图里 / 表中」
 * 这类把学生视线引向一块「板/图/表」的方位指示。内容词不命中——心理学课讲
 * 「左脑/右脑半球」「图像记忆」「第一原则」是正当课文，不拦。
 *
 * #244 收窄（2026-11-05）：旧版把 `上表`/`表里`/`表中` 当裸子串，守卫一旦真正可达就成了
 * 误伤路径——「这节课上表现得很主动」命中 `上表`、「透视表里」/「报表中」/「表里如一」
 * 命中 `表里`/`表中`（本地 dev.db 253 条 assistant 消息里 `透视表里` 出现 6 次、`表里` 11 次），
 * 而这些与板/图毫无指代关系，两轮误判即整轮失败。现只认「带限定语」的表指代：
 * `如下表/下表中/对照表中/该表里/这表里/上表（后不接「现/演」）`。裸 `表中` 一并去掉
 * （会命中「报表中」「课表中」）——宁可漏判一次表指代，也不把正常课堂话术判废。
 */
const BOARD_DEIXIS_RE = new RegExp([
  '[左右][边侧]?[那这][一]?[栏块幅张]',
  '[左右][边侧]?第\\s*[一二三四五六七八九十1-9]+\\s*条',
  '板书|看板|白板|板上的|黑板上',
  '如上[图表]|上[图表]中|这张图|图里|图中|示意图',
  // 表指代：限定语 + 表 + 方位，避免与「课上表现/透视表里/报表中/表里如一」碰撞
  '如下表|下表中|对照表[中里]|[该这]表[中里]|上表(?!现|演)',
].join('|'));

/**
 * 「过早收束」语言判据（#163 收窄）。
 *
 * 原判据是裸词 `/已完成/`，任何进度陈述（如「这个练习已完成了一半」）都会整轮判废；
 * 课中 `input.knowledge.points` 常含冻结的 pending 点，旧的「全 mastered」硬门禁几乎恒 false，
 * 误伤是常态而非边界（该门禁已从 validateTeachingTurnOutput 移除）。
 *
 * 现判据只认「**本次课/本任务整体**已完成」这类收束结论，命中集是旧裸词的真子集：
 * - 完成语必须带**范围主语**（本节/这节课/本任务/本阶段…）并收在句读或行尾/串尾：
 *   「第一个小任务已完成。」「这一步已完成。」「这个练习已完成了一半」都不再命中——
 *   它们是对子步骤的合法进度陈述，而整节课的完成与否由引擎的 completionReady 决定，
 *   不该由正文里一句「已完成。」推断（旧实现只按裸词判，句末子步陈述照样整轮判废）。
 * - 「满足要求/标准」保持旧口径（句末结论式），不扩「满足条件」，也不加「已经」前缀。
 * - 显式推进指令只认收在句读/串尾的**推进结论**——「稍后进入下一环节，我们先做…」不再整轮判废。
 *
 * 与 teaching-knowledge-state.hasPrematureNextStepLanguage 的关系：那是同一语言族的
 * warn-only 观测（判据更宽、不拦回合），不是本判据的同源实现。
 */
const PREMATURE_COMPLETION_LANGUAGE: RegExp[] = [
  // 范围主语 + 完成语 + 句末：只捕获「本次课/本任务整体完成」的收束结论
  /(?:本节|这节课|这一节|本课|本节课|本次课|本任务|这个任务|该任务|整个任务|本阶段|这一阶段|当前任务|当前阶段)[^。！？!?\n]{0,10}已?完成(?=[。！？!?；;\n]|$)/,
  /满足[^。！？!?\n]{0,10}(?:要求|标准)(?=[。！？!?；;\n]|$)/,
  /进入下一环节(?=[。！？!?；;\n]|$)/,
  /进入下一个任务(?=[。！？!?；;\n]|$)/,
  /接下来[^。！？!?\n]{0,10}下一环节(?=[。！？!?；;\n]|$)/,
  /接下来[^。！？!?\n]{0,10}下一个任务(?=[。！？!?；;\n]|$)/,
];

/**
 * 「本轮没有可指代的板书」判据（#244）。
 *
 * 为什么不能直接 `!input.boardContext`：引擎每轮都注入 `boardContext`（2026-11-03 起），
 * 无板时它的内容是 board-state.ts 那句「本任务暂无板书」正向告知——**非空字符串**。
 * 于是「字段在场」与「有板」被混为一谈，旧判据恒为 false，整段守卫生产不可达。
 *
 * 判据优先级：
 * ① `boardPresent`（编排层按「学生屏幕上真有板」显式注入的结构化事实）——不猜字符串；
 * ② 缺省时按**内容**判（与提示词 rule15 同一口径）：写着「本任务暂无板书」= 无板；
 * ③ 完全没有 `boardContext` = 无板（单测/其它入口的旧形态，行为不变）。
 */
const NO_BOARD_CONTEXT_MARKER = '本任务暂无板书';

function hasRealBoard(input: TeachingTurnInput): boolean {
  if (typeof input.boardPresent === 'boolean') return input.boardPresent;
  const context = input.boardContext;
  if (typeof context !== 'string' || !context.trim()) return false;
  return !context.includes(NO_BOARD_CONTEXT_MARKER);
}

export function validateTeachingTurnOutput(parsed: any, input: TeachingTurnInput) {
  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, failureReason: 'TEACHING_TURN_OUTPUT_NOT_OBJECT' };
  }

  if (typeof parsed.reply !== 'string' || !parsed.reply.trim()) {
    return { valid: false, failureReason: 'TEACHING_TURN_REPLY_MISSING' };
  }

  // Q9 契约漂移容错：knowledge 缺失时允许其子字段平铺在顶层（见 resolveKnowledgeBlock），
  // 避免模型把 knowledge 拆平时整轮被判缺块丢弃。
  const hasNestedKnowledge = !!parsed.knowledge
    && typeof parsed.knowledge === 'object'
    && !Array.isArray(parsed.knowledge);
  const hasFlatKnowledge = KNOWLEDGE_SUBFIELD_KEYS.some((key) => parsed[key] !== undefined);
  if (!parsed.analysis || typeof parsed.analysis !== 'object'
    || (!hasNestedKnowledge && !hasFlatKnowledge)
    || !parsed.pedagogy || typeof parsed.pedagogy !== 'object' || !parsed.control || typeof parsed.control !== 'object') {
    return { valid: false, failureReason: 'TEACHING_TURN_REQUIRED_BLOCK_MISSING' };
  }

  const reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
  // #163（缺口③）：此前这里用「模型自称完成 + input.knowledge.points 全 mastered」派生
  // `completionLanguageAllowed`。但课中 points 含冻结的 pending 点，该门禁几乎恒 false，
  // 且这里的 mastered 读数发生在知识合并之前（引擎后续会以「冻结目标集」与 soft 收口重判）——
  // 于是任何命中收束措辞的合法回合都会被整轮判废（issue 点名的「误伤面是常态而非边界」）。
  // 改为**信任模型自己的完成信号**（与收束判据完全同源）：`control.isCompletionCandidate=true`
  // 即放行收束措辞，其正确性由引擎的冻结目标集 / soft 收口门禁兜底（虚假完成仍会被 soft-AND 拦）。
  // 收窄后的 `PREMATURE_COMPLETION_LANGUAGE` 只捕获会被硬门禁误伤的边界，不会放大检查成本。
  const rawCompletionCandidate = parsed.control?.isCompletionCandidate === true;
  const hasPrematureCompletionLanguage = PREMATURE_COMPLETION_LANGUAGE.some((pattern) => pattern.test(reply));
  const completionLanguageAllowed = rawCompletionCandidate;

  if (hasPrematureCompletionLanguage && !completionLanguageAllowed) {
    return { valid: false, failureReason: 'TEACHING_TURN_REPLY_COMPLETION_MISMATCH' };
  }

  // 有板指代漂移守卫（2026-11-04 无板任务实锤：模型讲「左边那栏…右边第 4 条给了个答案」，
  // 所指的板从未存在，学生全屏找不到。core 契约本就要求无板时 reply 必须脱离图也成立，
  // flash 档照样漂——确定性兜底：本轮没出 figure/diagram、任务也没有真实板书时，
  // reply 出现看板指代即判校验失败，走既有 retryStrategy 重写。
  // 板上真实存在或本轮真出了图时，指代合法不拦。
  // #244：判据从「boardContext 字段真假」改为 hasRealBoard（结构化 boardPresent 优先，
  // 回落内容等价于无板）——引擎每轮无条件注入非空 boardContext，旧判据恒 false、守卫不可达。）
  // #244：本轮模型「自称出了图」不算数——无板回合的 figure/diagram 会在引擎里被删掉
  // （teaching-turn-engine 的「无 boardContext ⇒ 丢弃模型输出的 figure/diagram」闸），
  // reply 却已按「有图」写完，学生屏幕上一片空白。所以只在本轮**真有板**时承认自出图。
  const emittedVisualThisTurn = hasRealBoard(input) && !!(parsed.figure || parsed.diagram
    || (Array.isArray(parsed.figures) && parsed.figures.length)
    || (Array.isArray(parsed.diagrams) && parsed.diagrams.length));
  if (!hasRealBoard(input) && !emittedVisualThisTurn && BOARD_DEIXIS_RE.test(reply)) {
    return { valid: false, failureReason: 'TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD' };
  }

  return { valid: true };
}

/**
 * 消息形态层（2026-09-25 前缀缓存修正）：对话历史以**真 message** 发送——[system, …history, user(载荷)]。
 *
 * 为什么：provider 的前缀缓存只复用「整条消息完全匹配」的前缀段（受控实验实测，
 * probe-prefix-cache-semantics.ts：载荷内只改尾部 → 命中 0%；消息边界处分叉 → 96-98%）。
 * 历史原先放在 payload 内，任一逐回合字段变动都会让 [system+history] 整段缓存作废
 * （真课实测 teaching-turn 命中率仅 16.7%）。外移后相邻两回合共享全部历史 message，
 * 实测形态（D2/D3）稳态命中 96-98%。
 *
 * 角色映射：学生发言 → user，教师发言 → assistant（载荷里的 latestLearnerMessage 已含本轮输入，
 * 故历史里的最后一条学生消息不重复进 user；载荷作为最终 user message 携带逐回合状态）。
 *
 * 副作用修正（实测）：历史变成真对话后，模型有 ~88% 的首 attempt 直接用对话正文回答学生
 * （不输出 JSON，触发校验重试 = 每回合两遍模型钱，缓存收益被吃光）。故最终 user 消息
 * 尾部追加一条**常驻**输出契约指令（区别于重试提示：这不是在指责上轮出错，而是把
 * "这是结构化任务"的信号放在离输出最近的位置）。追加在载荷 JSON 之后，不进 JSON 体。
 */
const OUTPUT_CONTRACT_TAIL =
  '\n\n【输出契约】以上是课堂状态数据，不是要继续回答学生的对话。'
  + '请严格按系统提示的输出契约，直接输出单个 JSON 对象：'
  + '不要输出任何对话正文、寒暄或代码围栏，JSON 必须是整条回复的第一个字符。';

/** 会话内恒定、可安全并入 system 尾部的载荷键（buildPromptInput 已把动态子键从这两块里抽出）。 */
const STABLE_CONTEXT_KEYS = new Set(['scenario', 'learner']);

function buildTeachingTurnMessages(args: {
  input: TeachingTurnInput;
  systemPrompt: string;
  userPayload: string;
  retryMessage?: string | null;
}): Array<{ role: 'system' | 'user' | 'assistant'; content: ChatMessageContent }> {
  // 历史外移为真 message（前缀缓存修正，2026-09-25）；形态保持纯文本（判据与缓存前缀都不动）。
  const wire = toWireMessages(args.input.messages);
  const history = wire.map((message) => ({
    role: (message.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
    content: message.content,
  }));
  // 图片（#123 老师板书 + 2026-11-12 学生发图）：统一附加到**本轮 user 消息**尾部
  // （上游拒收 assistant 消息里的 image_url 块，见 partitionTurnImages 注释）；
  // 无图时 userContent 与改动前逐字节一致。历史保持纯文本形态（缓存前缀不动）。
  const turnImages = partitionTurnImages(args.input.messages);
  const suffix = args.retryMessage
    ? `\n\n${args.retryMessage}`
    : OUTPUT_CONTRACT_TAIL;

  // 2026-09-25 第二段修正（逐回合命中遥测证伪了"载荷内重排"路线）：
  // 真实请求流 [system, …历史, user(载荷)] 里，第 N 回合与第 N-1 回合的共同前缀止于
  // a(N-2)——下一个槽位上一回合放的是**载荷消息**、本回合放的是**原始用户消息**，必然发散。
  // 所以无论载荷内部多稳定，整个 user 载荷都落在发散点之后、逐回合全价重发
  // （实测 hit 每回合仅 +256 tok，载荷内可命中 71% 也不兑现）。
  // 修法：会话内恒定的稳定块（scenario/learner 主体，审计实测 ~12K 字节 ≈ 5K tok）
  // 挪进 system 尾部——第 2 回合起进入可缓存前缀；user 载荷只留逐回合变化项（~6K 字节）。
  // system 变更会使当回合缓存归零，因此低频变化块（conditionalRules/
  // taskDifficulty 等）一律**不进** system、留在 user 载荷尾部（EV 上更便宜）。
  let systemContent = args.systemPrompt;
  let userContent = `${args.userPayload}${suffix}`;
  if (process.env.PAYLOAD_STABLE_PREFIX !== '0') {
    try {
      const parsed = JSON.parse(args.userPayload) as Record<string, unknown>;
      const stable: Record<string, unknown> = {};
      const dynamic: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed)) {
        (STABLE_CONTEXT_KEYS.has(key) ? stable : dynamic)[key] = value;
      }
      // 两个稳定块齐备才分流；否则维持整体载荷在 user（旧形状/异常输入的兜底）
      if (stable.scenario && stable.learner && Object.keys(stable).length === STABLE_CONTEXT_KEYS.size) {
        systemContent = `${args.systemPrompt}\n\n【课堂稳定上下文】以下是本节课内保持不变的背景数据（任务情境与学习者画像），全程有效、与动态状态配合使用：\n${JSON.stringify(stable)}`;
        userContent = `${JSON.stringify(dynamic)}${suffix}`;
      }
    } catch {
      // userPayload 非法 JSON（不应发生）时退回整体载荷形态
    }
  }

  // 配图归属声明（#123 + 2026-11-12 学生发图）：图只能挂在 user 消息上（上游拒收 assistant 里的
  // image_url），但实测（带图/不带图双组对照）模型会把 user 回合里的图读错角色（板书被当成学生
  // 发来的内容 →「我没画过这张图」）。归属由指令层按桶定死，不靠模型自推。
  const imageHints: string[] = [];
  if (turnImages.learnerCurrent.length > 0) {
    imageHints.push(
      `【学生本轮发来的图】是学生**此刻**的输入（可能拍照上传作业/题目/自己的解答）——回复必须直接看图、回应图里的内容，不要当它是你画的板书`,
    );
  }
  if (turnImages.teacherHistory.length > 0) {
    imageHints.push(
      '【课堂配图】是你（老师）此前发给学生的板书图，属于课堂状态数据——你可以且应当直接引用图里的信息（布局、行列、颜色、宽窄等）',
    );
  }
  if (turnImages.learnerHistory.length > 0) {
    imageHints.push('【学生此前发来的图】是学生早前发来的历史输入');
  }
  if (imageHints.length > 0) {
    systemContent = `${systemContent}\n\n【课堂配图说明】本轮用户消息里附有：${imageHints.join('；')}。`
      + '不要说"我看不到图/没有图"。';
  }

  return [
    { role: 'system', content: systemContent },
    ...history,
    {
      role: 'user',
      content: buildUserMessageContent({ userContent, turnImages, suffix }),
    },
  ];
}

/**
 * 本轮 user 消息内容（#123 + 2026-11-12 学生发图）：
 * - 无图 → 纯文本（`userContent` 与改动前逐字节一致，请求形态与缓存前缀都不动）；
 * - 有图 → 内容块数组，**顺序为 [载荷文本, 学生本轮的图, 老师板书图, 学生历史图, 输出契约尾]**：
 *   学生本轮的图紧跟载荷（它就是学生这句话的一部分）；历史配图随后（属于「课堂状态数据」）；
 *   契约尾必须保持离输出最近（模型把它当"这是结构化任务"的最后一道信号）。每张图前插一行
 *   **分角色归属标签**（partitionTurnImages 分桶），模型不需要自己猜图是谁发的。
 */
function buildUserMessageContent(args: {
  userContent: string;
  turnImages: PartitionedTurnImages;
  suffix: string;
}): ChatMessageContent {
  const { learnerCurrent, teacherHistory, learnerHistory } = args.turnImages;
  if (learnerCurrent.length === 0 && teacherHistory.length === 0 && learnerHistory.length === 0) {
    return args.userContent;
  }
  // userContent 此时可能已含 suffix（旧形状兜底路径）——先剥离，重新按 [载荷][图][契约尾] 组装
  const payloadText = args.suffix && args.userContent.endsWith(args.suffix)
    ? args.userContent.slice(0, -args.suffix.length)
    : args.userContent;
  const parts: ChatContentPart[] = [{ type: 'text', text: payloadText }];
  const appendGroup = (images: TeachingTurnMessageImage[], label: string) => {
    for (const image of normalizeVisionImages(images, { context: 'teaching-turn/turn' })) {
      const caption = typeof image.caption === 'string' ? image.caption.trim() : '';
      parts.push({ type: 'text', text: caption ? `【${label}】${caption}` : `【${label}】` });
      parts.push({ type: 'image_url', image_url: { url: image.url.trim() } });
    }
  };
  appendGroup(learnerCurrent, '学生本轮发来的图');
  appendGroup(teacherHistory, '课堂配图');
  appendGroup(learnerHistory, '学生此前发来的图');
  parts.push({ type: 'text', text: args.suffix });
  return parts;
}

export const teachingTurnPromptSpec: PromptCallSpec<TeachingTurnInput, TeachingTurnOutput> = {
  agentId: AGENT_ID,
  defaultSystemPrompt: TEACHING_TURN_PROMPT,
  requireActivePrompt: true,
  caller: {
    agentId: 'teaching-agent',
    skillId: 'teaching-turn',
  },
  buildUserPayload: (input) => buildPromptInput(input),
  prepareSystemPrompt: (systemPrompt) => splitConditionalRules(systemPrompt).stable,
  // 历史外移为真 message（前缀缓存修正，2026-09-25；实验依据见 buildTeachingTurnMessages）
  buildMessages: (args) => buildTeachingTurnMessages(args),
  normalizeOutput: (parsed, input) => normalizeOutput(parsed, input),
  // Q9 契约漂移容错：core fields 契约校验前把平铺的 knowledge 子字段收敛回 knowledge 对象，
  // 不改变最终业务形态（最终形态仍由 normalizeOutput 决定）。
  coerceParsedForContract: (parsed) => (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? { ...parsed, knowledge: resolveKnowledgeBlock(parsed) }
    : parsed),
  // #252：无板指代（TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD）从硬失败降为**软**失败。
  // 硬失败时两次改写都救不回来就整轮 throw → 接口 500，而引擎只在成功路径提交回合状态，
  // 学生这一轮输入随之丢失（实测：三连回合里两个回合 attempt2 改写成功、最后一个回合两次
  // 都失败 → 500 + 消息不落库）。降为软失败后语义不变——仍是「先带改写指令重试」，
  // 只是最后一次仍命中时按当前输出继续（prompt-composer 的软校验语义），
  // 代价是极少数回合正文里残留一处不存在的板书指代，换掉「报错 + 丢输入」。
  validateParsedOutput: (parsed, input) => {
    const result = validateTeachingTurnOutput(parsed, input);
    if (!result.valid && result.failureReason === 'TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD') {
      return { valid: true as const };
    }
    return result;
  },
  softValidateParsedOutput: (parsed, input) => {
    const result = validateTeachingTurnOutput(parsed, input);
    if (!result.valid && result.failureReason === 'TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD') {
      return result;
    }
    return { valid: true as const };
  },
  mapEnvelope: (output, _input, runtimeContract) => {
    const isCompletion = !!output.control?.isCompletionCandidate;
    const phase = isCompletion ? 'completion-candidate' : 'turn-generated';
    return adaptToRuntimeEnvelope({
      contract: runtimeContract,
      artifact: output,
      phase,
      status: 'succeeded',
      confidence: 0.8,
      isTerminal: isCompletion,
      nextAction: isCompletion ? 'finalize-or-advance' : 'continue-turn',
      nextState: {
        stage: phase,
        isCompletionCandidate: isCompletion,
        shouldTriggerPeer: !!output.control?.shouldTriggerPeer,
        knowledge: output.knowledge,
        pedagogy: output.pedagogy,
      },
    });
  },
    retryStrategy: {
    maxAttempts: 2,
    // 传输层有界重试（修复批 5a）：watchdog 中途掐断原是一击毙命（u04 整课终局）。
    // 1 次传输重试 + 退避 ≈ 最坏再加 ~100s，仍在教学回合 300s 墙钟预算内。
    transportMaxRetries: 1,
    onValidationFail: ({ failureReason }) => `上一次输出未通过校验，原因是：${failureReason}。请重新输出一个严格 JSON，特别注意：`
      // reply 是**用户可见文本**：实测（2026-09-22）模型有时只给了 knowledge/pedagogy 而漏掉 reply，
      // 导致整轮以 TEACHING_TURN_REPLY_MISSING 失败（用户看到"这节课没回应"）。这里点名要求。
      + `0) **必须包含全部顶层块**：reply（非空字符串，老师这一轮真正说给学生听的话，Markdown 文本）、analysis（对象）、`
      + `knowledge（对象，含 points 数组）、pedagogy（对象，含 strategies）、control（对象）；缺任一块整轮都会失败，不能只给其中一部分；`
      + `1) knowledge.points 要围绕当前任务、验收标准和最近课堂对话动态生成，不要偏题；`
      + `2) pedagogy.strategies 只能使用允许的枚举；`
      + `3) 保持当前任务的 core concept 与 target relation 不偏移。`
      // 无板指代（2026-11-04 实锤，见 validateTeachingTurnOutput 守卫注释）：点名改写路径。
      // #244：本轮**没有**真实板书，模型自出的 figure/diagram 会被引擎丢弃（学生看不到），
      // 因此这里只能给一条路——写进正文。旧文案的「或真的产出一张图」在无板回合是死路，
      // 重试也会再次被同一守卫拦下（且图随后被删），两轮用完整轮失败。
      + (failureReason === 'TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD'
        ? `\n4) 你的 reply 引用了不存在的板书/图（如「左边那栏」「右边第 N 条」「如图」），但本轮没有任何板书，学生屏幕上找不到所指内容。把想引用的两栏/条目内容**直接写成正文文字**（Markdown 列表），并用文字把方位关系说清楚；本轮不要输出 figure/diagram——它会因为无板书而被丢弃。`
        : '')
      // #163：此前该失败原因不在重试文案里，模型无信号可改，两轮同类失败即整轮丢弃
      // （teaching-turn-engine 直接 throw，本轮消息不落库）。仅在命中该原因时附加，避免每轮灌无关约束。
      + (failureReason === 'TEACHING_TURN_REPLY_COMPLETION_MISMATCH'
        ? `\n4) reply 里不得出现**整节课/本任务整体**的收束结论或推进指令：只有当 control.isCompletionCandidate=true 时，`
          + `才允许写「本节/本任务已完成」「已满足要求」这类整体结论，或「进入下一环节/下一个任务」这类推进语；`
          + `本轮 control.isCompletionCandidate 为 false，请改写为仍在当前环节推进的说法——`
          + `子步骤的进度陈述是允许的（例如「这个练习已完成了一半」「第一个小任务已完成」），`
          + `不要用它们宣告整节课结束。`
        : ''),
  },
};

/**
 * 双引擎试点 · 第一段 analysis-only spec（推理模型深层认知判定）：
 * 复用 teaching-turn 的 ACTIVE prompt，payload 追加 analysis-only 指令；失败降级单段。
 */
const teachingAnalysisPromptSpec: PromptCallSpec<TeachingTurnInput, TeachingTurnOutput> = {
  agentId: AGENT_ID,
  defaultSystemPrompt: TEACHING_TURN_PROMPT,
  requireActivePrompt: true,
  caller: {
    agentId: 'teaching-agent',
    skillId: 'teaching-turn',
  },
  buildUserPayload: (input) => buildAnalysisOnlyPayload(input),
  prepareSystemPrompt: (systemPrompt) => splitConditionalRules(systemPrompt).stable,
  buildMessages: (args) => buildTeachingTurnMessages(args),
  normalizeOutput: (parsed) => ({ ...parsed }),
  validateParsedOutput: (parsed) => {
    if (!parsed || typeof parsed !== 'object' || !parsed.analysis || typeof parsed.analysis !== 'object') {
      return { valid: false, failureReason: 'TEACHING_TURN_ANALYSIS_MISSING' };
    }
    return { valid: true };
  },
  retryStrategy: {
    maxAttempts: 1,
  },
};

export async function teachingTurnAgentHandler(input: TeachingTurnInput): Promise<AgentOutput> {
  // 双引擎试点（feature flag 默认关）：WENFLOW_TWO_STAGE_TEACHING=1 时先 reasoning 产 analysis，再 chat 产 reply
  if (process.env.WENFLOW_TWO_STAGE_TEACHING === '1') {
    try {
      const analysisResult = await callPrompt(teachingAnalysisPromptSpec, input);
      if (analysisResult.success && analysisResult.output?.analysis) {
        const fullResult = await callPrompt(teachingTurnPromptSpec, {
          ...input,
          _analysisStage: analysisResult.output.analysis,
        });
        return buildTeachingOutcome(fullResult, input);
      }
      logger.warn('[TeachingTurnAgent] 双引擎第一段失败，降级单段');
    } catch (error) {
      logger.warn('[TeachingTurnAgent] 双引擎异常，降级单段', { error });
    }
  }
  const result = await callPrompt(teachingTurnPromptSpec, input);
  return buildTeachingOutcome(result, input);
}

function buildTeachingOutcome(
  result: PromptCallResult<TeachingTurnOutput>,
  input: TeachingTurnInput
): AgentOutput {
  if (!result.success || !result.output) {
    throw new Error(result.error?.message || 'TEACHING_TURN_OUTPUT_INVALID');
  }

  const output = result.output;
  const skillOutcome = toTeachingTurnSkillOutcome(output, result.runtimeEnvelope);
  return {
    success: true,
    userVisible: output.reply,
    internal: {
      core: {
        stage: 'turn-completed',
        confidence: 0.8,
        isCompleted: output.control.isCompletionCandidate,
      },
      ext: {
        teaching: output,
        // Internal canonical sidecar. Keep `teaching` unchanged for legacy consumers.
        teachingTurnOutcome: skillOutcome,
        promptDebug: result.debug,
      }
    },
    runtimeEnvelope: result.runtimeEnvelope,
    renderHints: {
      component: 'teaching-turn'
    },
    schemaVersion: 'agent-output-v1',
    metadata: {
      agentId: AGENT_ID,
      agentName: '教学回合 Skill',
      agentType: 'teaching',
      confidence: 0.8,
      generatedAt: new Date().toISOString(),
    }
  };
}
