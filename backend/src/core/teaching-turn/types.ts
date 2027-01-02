import type { BranchState, LessonContract } from '../../services/ai-teaching/lesson-contract';
import type { TeachingLearnerProjection } from '../../agents/profile-learner-model-agent/types';
import type { InteractiveBoardV1 } from '../interactive-board';
import type { LoadBand } from '../../services/learning/load-band';

export type MessageRole = 'user' | 'assistant' | 'system';

export const ALLOWED_STUDENT_NEEDS = ['answer', 'clarify', 'example', 'deeper', 'prerequisite_gap', 'off_topic', 'goal_change', 'test_out'] as const;

/**
 * 求助行为三档（2026-12-09：由自由文本收紧为强枚举）。
 * 此前是自由描述，现代版本 359 轮只出现 19 次（5.3%），且写法五花八门，
 * 统计与软拦截都不可用；precheck.answerSeeking 只覆盖「直接要答案」这一类。
 * none 不存在——无求助信号时整键省略。
 */
export const ALLOWED_HELP_SEEKING_TYPES = ['instrumental', 'executive', 'avoidant'] as const;
export type TeachingHelpSeekingType = typeof ALLOWED_HELP_SEEKING_TYPES[number];


/** 教学配图的最小可送模型形态（#123）：url + 可选说明；日期/provider 等元数据不进提示词 */
export interface TeachingTurnMessageImage {
  url: string;
  caption?: string | null;
}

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
  /**
   * 学生要求改变本课**已定的结构**（表格列义 / 行列顺序 / 步骤先后 / 编号基准）。
   * 只框定「要改结构」；答错顺序、复述错误、追问某个格子的含义都不算。
   * 可选：旧调用方/夹具没有该字段时按 false 处理，行为与引入前一致。
   */
  schemaChangeRequest?: boolean;
  schemaChangeConfidence?: number;
  /**
   * 学生话术的三道流程意图（2026-12-06）：跳过讲解直接练/考、结束本次课、表示不会需要帮助。
   * 由阶段机 / 伴学触发取用；可选：没有该字段表示「这次没有判定」，消费方按无该意图处理（不做词面匹配回退）。
   */
  skipExplanationRequest?: boolean;
  skipExplanationConfidence?: number;
  endLessonRequest?: boolean;
  endLessonConfidence?: number;
  helpRequest?: boolean;
  helpConfidence?: number;
  /**
   * 学生要求**把支架收回来**（2026-12-10）：表示当前跳讲直测有点乱、希望先带他一步步理一遍再考。
   * 阶段机据此把检验阶段退回建构做一次精准微补；语义比 `skipExplanationRequest` 更窄——
   * 后者是「别讲了直接考」，本字段是「先讲清楚再考」，两者可同时为 false。
   */
  reclaimExplanationRequest?: boolean;
  reclaimExplanationConfidence?: number;
  /**
   * 学生对**当前讲解/材料本身**发懵（2026-12-10）：表示没听懂刚讲的东西，而不是答不出某道题。
   * 点名阶段据此多留一轮、把材料摆出来；与 `helpRequest`（不会/需要帮助）区分：
   * 本字段只判「讲解没接住」，不判「题目不会」。
   */
  contentConfusion?: boolean;
  contentConfusionConfidence?: number;
  /**
   * 学生明确要求一个完整例子 / 完整示范 / 一步步演示（当轮直达 `demonstrate` 姿态，零一轮滞后）。
   */
  exampleRequest?: boolean;
  exampleConfidence?: number;
  /**
   * 学生在流畅复述定义、口号或老师刚说过的原话，但没有结合具体情境给出自己的因果判断或依据。
   */
  roteParaphrase?: boolean;
  roteParaphraseConfidence?: number;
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

/** 当堂最近几轮教师已讲内容（2026-12-22 复盘：模型看得到历史却仍整段复读）。
 * 只从**本会话** assistant 历史派生，供模型显式看到「已讲/已举例」并触发换法。 */
export interface RecentTeachingTurn {
  /** 第几个主教学回合（含开场=1；从 1 起） */
  turn: number;
  knowledgePoint?: string | null;
  excerpt: string;
}

export interface RecentTeachingContext {
  recentTurns: RecentTeachingTurn[];
  /** 最近 AI 回复之间已出现整段重复（跨相邻轮/同知识点重复讲） */
  repeatPressure: boolean;
  /** 最近两轮反复出现的知识点；无则 null */
  repeatedFocusKc?: string | null;
  /** 被判定为重复的片段（截断，供模型看清哪些不要再说） */
  repeatedBlocks?: Array<{ matchedTurn: number; excerpt: string; similarity: number }>;
  /** 给模型的本轮换法指令（repeatPressure=true 时非空） */
  directive: string | null;
}

/** 本课材料逐项覆盖（通用材料清单，不针对具体 case）：缺失项必须在收束前补齐。 */
export interface MaterialCoverageContext {
  total: number;
  covered: string[];
  missing: string[];
  /** 给模型的覆盖指令（missing 非空时） */
  directive: string | null;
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
    /**
     * 已核验学科事实（可选槽位，2026-12-11 SSOT 事故）：出题期确定性脚本/人工核验写入。
     * 与 taskMaterial 一起构成学科事实真源；boardContext 只负责视觉与编号，不得覆盖这里。
     */
    verifiedFacts?: string[] | null;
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
    pathBackgroundContext?: Record<string, unknown>;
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
    teachingControlContext?: Record<string, unknown>;
    /**
     * 课堂前置决策信号（TEACHING_PRECHECK_MODE=on（默认）且决策网关已接入时由编排层注入；off/observe/shadow 不出现）：
     * 供 `〔when:controls.precheck.*〕` 当轮裁剪条件规则。它是辅助传感器，不是最终裁决；
     * 学生诉求仍以课堂实况与 LLM analysis 为准。
     */
    precheck?: TeachingPrecheck | null;
    /** 代码仲裁锁：仅口头掌握宣称（masteryClaim=true）时置 true，禁止本轮晋升 mastered */
    lockMasteryPromotion?: boolean;
    /** 代码仲裁后的唯一本轮对话姿态主指令（优先级高于普通平级规则） */
    turnDirective?: {
      source: 'verdict' | 'schemaChange' | 'emotionalDistress' | 'answerSeeking' | 'perfunctory' | 'challenge' | 'lessonPhase';
      directive: string;
    } | null;
    /** 本轮内联微交互建议（TEACHING_ROUTING_V2，带 2 轮冷却，软建议可省略） */
    widgetOpportunity?: {
      suggested: true;
      preferredKind: 'viewpoint-clash' | 'criteria-matrix' | 'param-explorer';
      reason: string;
    } | null;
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
  classroomContext?: Record<string, unknown>;
  classroomEventContext?: Record<string, unknown>;
  /** 双引擎试点（内部透传）：第一段 analysis-only 的产出，注入第二段作为约束 */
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

  /** 2026-12-22：本会话最近教师回复的显式摘要 + 重复压力；模型看历史仍会复读时靠它强制换法。 */
  recentTeaching?: RecentTeachingContext | null;
  /** 2026-12-22：本课清单材料逐项覆盖（缺失项提示）。 */
  materialCoverage?: MaterialCoverageContext | null;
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
      conceptMastery?: Array<{ conceptKey: string; kcId?: string; mastery: number; /** 2026-12-22：离散掌握判定（完成门只看 verdict；mastery 仅连续遥测）。 */ verdict?: 'pass' | 'partial' | 'fail'; evidence?: string; /** 2026-12-24：这次 pass 是否是在无提示条件下独立答出（unaided|hinted|answer_revealed；缺省按旧数据 unaided 兼容）。 */ independence?: 'unaided' | 'hinted' | 'answer_revealed'; /** R22：边界/反例辨析闸（学生自己回答“什么条件下失效/直觉陷阱”） */ depthCheck?: { kind?: string; evidence?: string; passed?: boolean } }>;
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
    /** 求助行为三档（强枚举，供后台统计与软拦截；无求助信号时省略） */
    helpSeekingType?: TeachingHelpSeekingType;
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
    /**
     * 本轮回复是否在等学员作答（2026-12-07）：reply 以提问/请学员产出收尾时置 true，
     * 纯讲解或收束时置 false。收束入口据此做 409 硬门，不再扫正文问号/祈使句。
     */
    awaitingLearnerResponse?: boolean;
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
       * - 简答：`expectedKeywords`（1-4 条、每条 ≤40 字，作为“考察焦点”提示喂给 rubric 模型，
       *   不再做字面包含匹配；语义与事实由 rubric 模型复核）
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
  /** 导师同源产出的当轮微交互组件（interactive-board/v1，按需内联在当轮回复下） */
  interactiveWidget?: InteractiveBoardV1 | null;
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
  | 'state-strip'
  | 'visual-canvas';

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
