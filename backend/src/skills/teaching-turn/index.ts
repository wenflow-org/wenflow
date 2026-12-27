import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { adaptToRuntimeEnvelope } from '../../core/envelope-adapter';
import { PromptCallSpec, type PromptCallResult } from '../../composers/types';
import type { BranchState, LessonContract } from '../../services/ai-teaching/lesson-contract';
import { logger } from '../../utils/logger';
import type { AgentDefinition, AgentOutput } from '../../agents/protocol';
import { evaluateByCriteria, evaluateByProfile } from './acceptance-evidence';
import type { TeachingLearnerProjection } from '../../agents/profile-learner-model-agent/types';
import { buildSkillOutcome, type SkillOutcome } from '../outcome';
import { recordDegradation } from '../degradation-telemetry';
import { findArithmeticMismatches, type ArithmeticMismatch } from '../../core/teaching-arithmetic-guard';
import { assessRecentRepetitionFromMessages } from '../../services/ai-teaching/teaching-repetition-guard';
import { shouldDeferTeachingReplyStream } from '../../core/teaching-turn/reply-stream-gating';
import {
  evaluateBoardReferences,
  type KnowledgeCanvasBoardFacts,
  type KnowledgeCanvasBoardReferenceEvaluation,
} from '../../core/knowledge-canvas';
import { normalizeForKeywordMatch, resolveUnderstandingReading } from '../../services/ai-teaching/checkpoint-shared';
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


export * from './types';
export {
  scrubAnswerBearingFigure,
  normalizeTeachingFigureForProbe,
} from './figure-normalizer';
export {
  type ConditionalItemKind,
  type ConditionalRule,
  isConditionMet,
  splitConditionalRules,
  selectApplicableItems,
  selectApplicableRules,
  extractRuleConditionPaths,
  partitionConditionalItems,
} from './conditional-rules';

import {
  ALLOWED_STUDENT_NEEDS,
  type MessageRole,
  type TeachingTurnMessageImage,
  type TeachingTurnKnowledgePoint,
  type TeachingTurnInput,
  type TeachingTurnOutput,
  type TeachingTurnArtifact,
} from './types';
import {
  scrubAnswerBearingFigure,
  normalizeFigureOrLog,
  normalizeVisualIntent,
  normalizeDiagram,
  normalizeSupplement,
  normalizeVisual,
} from './figure-normalizer';
import {
  splitConditionalRules,
  selectApplicableItems,
  selectApplicableRules,
  partitionConditionalItems,
} from './conditional-rules';

import {
  ALLOWED_COGNITIVE_LEVELS,
  ALLOWED_EMOTIONAL_STATES,
  ALLOWED_KNOWLEDGE_STATUSES,
  ALLOWED_LOAD_BASIS,
  ANALYSIS_SUBFIELD_KEYS,
  CONTROL_SUBFIELD_KEYS,
  KNOWLEDGE_SUBFIELD_KEYS,
  SOFT_MISSING_REPLY_SENTINEL,
  normalizeKcId,
  normalizeConceptName,
  resolveAnalysisBlock,
  resolveControlBlock,
  resolveKnowledgeBlock,
  normalizeOutput,
  findCheckpointArithmeticMismatches,
  filterAnswerLeakingKeywords,
  screenCheckpointOutput,
  isVerbatimEvidence,
  sanitizeKtEvidence,
} from './teaching-turn.normalizers';
export * from './teaching-turn.normalizers';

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



/** 编译产物里的条件规则（取自默认产物；DB ACTIVE 与 .md 同源编译，判据一致）。 */
const CONDITIONAL_RULES = splitConditionalRules(TEACHING_TURN_PROMPT).rules;

function buildPromptInput(input: TeachingTurnInput) {
  // KV 前缀缓存友好化：scenario 内动态子键（contextCompression 等）挪到尾部，
  // 稳定主体（任务/路径/策略上下文）保持前置，最大化 user 内前缀命中
  const {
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
    // 空气读数课视觉求助标志（2026-12-13 前缀缓存审计）：逐回合由 precheck.visualIssue 驱动，
    // 留在 scenario（并入 system）会在触发与消退两轮各击穿一次完整 KV 缓存 → 提取到尾部。
    materialVisibilityIssue: scenarioMaterialVisibilityIssue,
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
  // 真实遥测显示 scenario 每回合必变（因子键 contextCompression 等逐回合变化）。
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
      ...(scenarioMaterialVisibilityIssue ? { materialVisibilityIssue: scenarioMaterialVisibilityIssue } : {}),
      // 课堂阶段协议（2026-11-26）：本轮阶段与指令，逐回合变化 → 载荷尾部（离输出最近，最不会被忽略）
      ...(input.lessonPhase ? { lessonPhase: input.lessonPhase } : {}),
      ...(input.recentTeaching ? { recentTeaching: input.recentTeaching } : {}),
      ...(input.materialCoverage ? { materialCoverage: input.materialCoverage } : {}),
    };
  }

  return {
    scenario: {
      ...stableScenario,
      ...(scenarioCompression ? { contextCompression: scenarioCompression } : {}),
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
    // 对话历史外移为真 message（见 buildTeachingTurnMessages），载荷不再重复携带
    latestLearnerMessage,
    // 双引擎试点：第一段（推理模型）产出的 analysis 作为第二段的既定认知判定
    ...(input._analysisStage ? { analysisStage: input._analysisStage } : {}),
    ...(input.lessonPhase ? { lessonPhase: input.lessonPhase } : {}),
      ...(input.recentTeaching ? { recentTeaching: input.recentTeaching } : {}),
      ...(input.materialCoverage ? { materialCoverage: input.materialCoverage } : {}),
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
      '【本次调用为认知判定阶段】只输出 analysis 对象（含 cognitiveLevel/levelScore/understanding/confusionPoints/engagement/emotionalState/loadBand），'
      + '不输出 reply/knowledge/pedagogy/control。所有判定必须基于输入证据，无证据时按规则取默认值。',
  };
}

export function evaluateAcceptanceCriteriaEvidence(input: TeachingTurnInput) {
  return evaluateByCriteria({
    messages: toWireMessages(input.messages),
    acceptanceCriteria: input.scenario.currentTaskContext?.acceptanceCriteria ?? undefined,
    mode: 'criteria'
  });
}

export function evaluateCompletionByTaskProfile(input: TeachingTurnInput) {
  return evaluateByProfile({
    messages: toWireMessages(input.messages),
    taskType: input.scenario.taskType,
    knowledgeType: input.scenario.taskProfile?.knowledgeType ?? undefined,
    cognitiveLevel: input.scenario.taskProfile?.cognitiveLevel ?? undefined,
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

type TeachingTurnInputWithBoardFacts = TeachingTurnInput & {
  boardFacts?: KnowledgeCanvasBoardFacts | null;
  boardRevision?: number | null;
};

/**
 * D3 教师真看板 guard（facts 版）：只在 typed knowledge-canvas 板存在时生效。
 * facts 与 boardContext 同源（board-state.boardPromptInputForTeacher 一并注入 turnInput）；
 * 返回 null = 没有 facts（legacy 板/无板）→ 不改变既有行为。
 * 校验的是「reply 里的结构指代能否在 facts 里找到」的引用完整性，不判学科语义。
 */
export function evaluateTeachingTurnBoardReferences(
  parsed: unknown,
  input: TeachingTurnInput,
): KnowledgeCanvasBoardReferenceEvaluation | null {
  if (!parsed || typeof parsed !== 'object') return null;
  if (!hasRealBoard(input)) return null;
  const withFacts = input as TeachingTurnInputWithBoardFacts;
  const facts = withFacts.boardFacts;
  if (!facts || typeof facts !== 'object') return null;
  const replyRaw = (parsed as { reply?: unknown }).reply;
  const reply = typeof replyRaw === 'string' ? replyRaw : '';
  if (!reply.trim()) return null;
  const revision = typeof withFacts.boardRevision === 'number' && Number.isFinite(withFacts.boardRevision)
    ? withFacts.boardRevision
    : facts.patchSeq;
  return evaluateBoardReferences({ reply, facts, revision });
}

export function validateTeachingTurnOutput(parsed: unknown, input: TeachingTurnInput) {
  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, failureReason: 'TEACHING_TURN_OUTPUT_NOT_OBJECT' };
  }
  const output = parsed as Record<string, unknown>;

  // reply 缺失在这里仍返回失败原因，但由 validateParsedOutput/softValidateParsedOutput 降级
  // 为软失败（2026-12-07 真人测试）：模型偶发只回 analysis+control 就停，硬失败两次后整轮
  // throw → 接口 500，学员这条消息不落库（校内学业 场景二实测：学员刚答对一道迁移题，
  // 下一句「明白了…」直接被吞，重发才接上）。与 #252「无板指代」同一条纪律——宁可降级也要
  // 保住学员输入：先带「必须包含 reply」指令重试；最后一次仍缺就按 normalizeOutput 的中性
  // 兜底句继续（回合照常提交，下一轮可正常接话），并留遥测。
  if (typeof output.reply !== 'string' || !output.reply.trim() || output.reply.trim() === SOFT_MISSING_REPLY_SENTINEL) {
    return { valid: false, failureReason: 'TEACHING_TURN_REPLY_MISSING' };
  }

  // Q9 + 2026-12-27 契约漂移容错：
  // 1) knowledge / analysis / control 三块对称支持顶层平铺回收；
  // 2) 当 reply 非空且三块中至少产出 1 块有效结构（例如常规讲解轮偶发省略全 false 的 control
  //    或未变化的 knowledge）时，不再整轮作废重调（2026-12-27 实测占 teaching-turn 重试大头、
  //    把单轮耗时从 22s 翻倍到 40–67s），由 coerceParsedForContract / normalizeOutput 补保守默认；
  // 3) 若三块全部缺失（纯 `{ reply: "..." }` 无任何结构信号），继续硬拒触发一次重试。
  const hasNestedAnalysis = !!output.analysis && typeof output.analysis === 'object' && !Array.isArray(output.analysis);
  const hasFlatAnalysis = ANALYSIS_SUBFIELD_KEYS.some((key) => output[key] !== undefined);
  const hasAnalysis = hasNestedAnalysis || hasFlatAnalysis;

  const knowledge = output.knowledge;
  const hasNestedKnowledge = !!knowledge
    && typeof knowledge === 'object'
    && !Array.isArray(knowledge);
  const hasFlatKnowledge = KNOWLEDGE_SUBFIELD_KEYS.some((key) => output[key] !== undefined);
  const hasKnowledge = hasNestedKnowledge || hasFlatKnowledge;

  const hasNestedControl = !!output.control && typeof output.control === 'object' && !Array.isArray(output.control);
  const hasFlatControl = CONTROL_SUBFIELD_KEYS.some((key) => output[key] !== undefined);
  const hasControl = hasNestedControl || hasFlatControl;

  const presentBlocks = Number(hasAnalysis) + Number(hasKnowledge) + Number(hasControl);
  if (presentBlocks === 0) {
    return { valid: false, failureReason: 'TEACHING_TURN_REQUIRED_BLOCK_MISSING' };
  }
  if (presentBlocks < 3) {
    logger.warn('[skill:teaching-turn] 偶发缺省单个结构块，按保守默认补齐不触发整轮重调', {
      hasAnalysis,
      hasKnowledge,
      hasControl,
    });
  }

  const reply = typeof output.reply === 'string' ? output.reply.trim() : '';
  // #163（缺口③）：此前这里用「模型自称完成 + input.knowledge.points 全 mastered」派生
  // `completionLanguageAllowed`。但课中 points 含冻结的 pending 点，该门禁几乎恒 false，
  // 且这里的 mastered 读数发生在知识合并之前（引擎后续会以「冻结目标集」与 soft 收口重判）——
  // 于是任何命中收束措辞的合法回合都会被整轮判废（issue 点名的「误伤面是常态而非边界」）。
  // 改为**信任模型自己的完成信号**（与收束判据完全同源）：`control.isCompletionCandidate=true`
  // 即放行收束措辞，其正确性由引擎的冻结目标集 / soft 收口门禁兜底（虚假完成仍会被 soft-AND 拦）。
  // 收窄后的 `PREMATURE_COMPLETION_LANGUAGE` 只捕获会被硬门禁误伤的边界，不会放大检查成本。
  const rawCompletionCandidate = (output.control as { isCompletionCandidate?: unknown } | null)?.isCompletionCandidate === true;
  const hasPrematureCompletionLanguage = PREMATURE_COMPLETION_LANGUAGE.some((pattern) => pattern.test(reply));
  const completionLanguageAllowed = rawCompletionCandidate;

  if (hasPrematureCompletionLanguage && !completionLanguageAllowed) {
    logger.warn('[skill:teaching-turn] 未宣称完成候选时正文出现收束措辞（已降级为观测，交由下游 completionReady 裁决）', {
      replyPreview: reply.slice(0, 80),
    });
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
  const emittedVisualThisTurn = hasRealBoard(input) && !!(
    output.figure || output.diagram
    || (Array.isArray(output.figures) && output.figures.length)
    || (Array.isArray(output.diagrams) && output.diagrams.length)
  );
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

/**
 * 整节课恒定不变的条件路径白名单（legacy fallback；core.yaml 显式声明 `scope: session | path | turn` 时优先按 scope 分桶）：
 * 仅当未声明 `scope` 的条件规则引用的全部路径都在此集合内时，wire 组装阶段才把该条款从尾部动态 `user`
 * 提升到 `systemContent`（第 2 回合起全额复用 KV 缓存）。
 *
 * 注意：`lessonPhase` 仅精确匹配裸路径（表示阶段协议开关本身，整课恒定），
 * 其子路径（如 `lessonPhase.phase`/`lessonPhase.directive`）逐回合变化，不在白名单内。
 */
const SESSION_STABLE_RULE_EXACT_PATHS = new Set(['lessonPhase']);
const SESSION_STABLE_RULE_PREFIXES = [
  'scenario.pathBackgroundContext',
  'scenario.lastLessonRecap',
  'scenario.materials',
  'scenario.priorLearningContext',
  'scenario.taskKcs',
  'scenario.currentTaskContext',
  'scenario.taskMaterial',
  'scenario.teachingStrategyGuidance',
  'scenario.lessonContract',
  'scenario.taskMode',
  'scenario.cognitiveFrame',
  'scenario.taskProfile',
  'scenario.activeTaskMaterialExcerpts',
  'scenario.verifiedFacts',
  'scenario.learnerPrediction',
  'scenario.learnerInsights',
  'controls.temporalGap',
  'learner.stableProfile',
  'learner.pathContext',
  'learner.teachingHints',
  'learner.backgroundKnowledge',
];

export function isTeachingTurnSessionStableRulePath(path: string): boolean {
  if (SESSION_STABLE_RULE_EXACT_PATHS.has(path)) return true;
  return SESSION_STABLE_RULE_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}.`)
  );
}

function formatConditionalRuleLines(items: readonly { kind: string; text: string }[]): string[] {
  return items.map((item) => (item.kind === 'constraint' ? '- 【边界约束】' : '- ') + item.text);
}

function buildTeachingTurnMessages(args: {
  input: TeachingTurnInput;
  systemPrompt: string;
  userPayload: string;
  retryMessage?: string | null;
}): Array<{ role: 'system' | 'user' | 'assistant'; content: ChatMessageContent }> {
  // 历史外移为真 message（前缀缓存修正，2026-09-25）；形态保持纯文本（判据与缓存前缀都不动）。
  // 压缩摘要（role==='system'）不伪装成 user 对话轮，而是并入 systemContent 尾部（4 轮块对齐稳定）。
  const wire = toWireMessages(args.input.messages);
  const recapLines = wire
    .filter((message) => message.role === 'system' && typeof message.content === 'string' && message.content.trim().length > 0)
    .map((message) => message.content.trim());
  const history = wire
    .filter((message) => message.role !== 'system')
    .map((message) => ({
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
        // 2026-12-13 前缀缓存深化 ①：learner.liveState（lss/ktl/lf/lsb/trend/pacing/fatigueRisk）
        // 随课中状态与快照刷新变化，不该留在 system 体内打断整段缓存 → wire 层剥到 dynamic 尾部。
        let stableLearnerForWire = stable.learner;
        if (stableLearnerForWire && typeof stableLearnerForWire === 'object' && !Array.isArray(stableLearnerForWire)) {
          const learnerRecord = stableLearnerForWire as Record<string, unknown>;
          if ('liveState' in learnerRecord && learnerRecord.liveState !== undefined) {
            const { liveState, ...restLearner } = learnerRecord;
            stableLearnerForWire = restLearner;
            dynamic.learnerLiveState = liveState;
          }
        }
        const stableForWire = { ...stable, learner: stableLearnerForWire };

        // 2026-12-13 前缀缓存深化 ②：将「整课恒定」的条件条款（如 lessonContract/lessonPhase开关/
        // taskMaterial/materials/taskKcs/teachingStrategyGuidance 等，约 3K+ tok）从尾部 user
        // 提升至 system 尾部，第 2 轮起全额进入 KV 缓存；仅把逐回合动态条件条款留在 user 载荷。
        let sessionStableRulesBlock = '';
        if (typeof dynamic.conditionalRules === 'string' && args.input) {
          const applicable = selectApplicableItems(CONDITIONAL_RULES, args.input);
          const { stable: stableRules, dynamic: dynamicRules } = partitionConditionalItems(
            applicable,
            isTeachingTurnSessionStableRulePath
          );
          if (stableRules.length > 0) {
            sessionStableRulesBlock =
              '\n\n【本课常驻适用规则】以下条款由本课固定上下文确定，整节课持续有效（承接常驻的执行规则与边界约束，同等生效）：\n'
              + formatConditionalRuleLines(stableRules).join('\n');
            if (dynamicRules.length > 0) {
              dynamic.conditionalRules =
                '【本轮适用规则】以下条款按本轮输入按需下发（承接常驻的执行规则与边界约束，同等生效）：\n'
                + formatConditionalRuleLines(dynamicRules).join('\n');
            } else {
              delete dynamic.conditionalRules;
            }
          }
        }

        const recapBlock = recapLines.length > 0
          ? `\n\n【课堂历史摘要】\n${recapLines.join('\n')}`
          : '';
        systemContent = `${args.systemPrompt}\n\n【课堂稳定上下文】以下是本节课内保持不变的背景数据（任务情境与学习者画像），全程有效、与动态状态配合使用：\n${JSON.stringify(stableForWire)}${sessionStableRulesBlock}${recapBlock}`;
        userContent = `${JSON.stringify(dynamic)}${suffix}`;
      }
    } catch {
      // userPayload 非法 JSON（不应发生）时退回整体载荷形态
    }
  }
  if (recapLines.length > 0 && systemContent === args.systemPrompt) {
    systemContent = `${args.systemPrompt}\n\n【课堂历史摘要】\n${recapLines.join('\n')}`;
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

  return [
    { role: 'system', content: systemContent },
    ...history,
    {
      role: 'user',
      content: buildUserMessageContent({ userContent, turnImages, suffix, imageHints }),
    },
  ];
}

/**
 * 本轮 user 消息内容（#123 + 2026-11-12 学生发图）：
 * - 无图 → 纯文本（`userContent` 与改动前逐字节一致，请求形态与缓存前缀都不动）；
 * - 有图 → 内容块数组，**顺序为 [载荷文本, 配图说明, 学生本轮的图, 老师板书图, 学生历史图, 输出契约尾]**：
 *   配图说明随本轮 user 消息发出（不进 systemContent），避免图片进入/老化时整段破坏 KV 前缀缓存；
 *   学生本轮的图紧跟载荷（它就是学生这句话的一部分）；历史配图随后（属于「课堂状态数据」）；
 *   契约尾必须保持离输出最近（模型把它当"这是结构化任务"的最后一道信号）。每张图前插一行
 *   **分角色归属标签**（partitionTurnImages 分桶），模型不需要自己猜图是谁发的。
 */
function buildUserMessageContent(args: {
  userContent: string;
  turnImages: PartitionedTurnImages;
  suffix: string;
  imageHints?: string[];
}): ChatMessageContent {
  const { learnerCurrent, teacherHistory, learnerHistory } = args.turnImages;
  if (learnerCurrent.length === 0 && teacherHistory.length === 0 && learnerHistory.length === 0) {
    return args.userContent;
  }
  // userContent 此时可能已含 suffix（旧形状兜底路径）——先剥离，重新按 [载荷][说明][图][契约尾] 组装
  const payloadText = args.suffix && args.userContent.endsWith(args.suffix)
    ? args.userContent.slice(0, -args.suffix.length)
    : args.userContent;
  const parts: ChatContentPart[] = [{ type: 'text', text: payloadText }];
  if (args.imageHints && args.imageHints.length > 0) {
    parts.push({
      type: 'text',
      text: `【课堂配图说明】本轮用户消息里附有：${args.imageHints.join('；')}。不要说"我看不到图/没有图"。`,
    });
  }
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
  // JSON 顶层 reply 已在首位：常规讲解轮实时流式透传正文；高泄答案风险轮（判错重答未共享答案键 /
  // 本轮出题）延后至后置防泄硬闸过检后由 emitEarlyReplyDelta 释放，杜绝流式先闪答案再撤回。
  streamJsonField: 'reply',
  shouldDeferReplyStream: (input) => shouldDeferTeachingReplyStream(input),
  normalizeOutput: (parsed, input) => normalizeOutput(parsed as unknown as Record<string, unknown>, input),
  // Q9 契约漂移容错 + reply 软降级桥接：
  // 1) 把平铺的 knowledge 子字段收敛回 knowledge 对象；
  // 2) 当其余结构块已齐备但 reply 缺失/空白时注入内部哨兵，避免 fields 契约校验在
  //    softValidateParsedOutput 之前硬失败熔断（softValidateParsedOutput 会识别哨兵并重试一次，
  //    最后一次仍缺则由 normalizeOutput 替换为中性兜底句）。
  coerceParsedForContract: (parsed) => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
    const record = parsed as Record<string, unknown>;
    const resolvedAnalysis = resolveAnalysisBlock(record);
    const resolvedControl = resolveControlBlock(record);
    const hasKnowledge = (!!record.knowledge && typeof record.knowledge === 'object' && !Array.isArray(record.knowledge))
      || KNOWLEDGE_SUBFIELD_KEYS.some((key) => record[key] !== undefined);
    const presentBlocks = Number(Boolean(resolvedAnalysis)) + Number(hasKnowledge) + Number(Boolean(resolvedControl));
    const replyText = typeof record.reply === 'string' ? record.reply.trim() : '';

    const coerced: Record<string, unknown> = {
      ...record,
      knowledge: resolveKnowledgeBlock(record),
    };
    if (resolvedAnalysis) {
      coerced.analysis = resolvedAnalysis;
    } else if (replyText && presentBlocks > 0) {
      coerced.analysis = {};
    }
    if (resolvedControl) {
      coerced.control = resolvedControl;
    } else if (replyText && presentBlocks > 0) {
      coerced.control = { isCompletionCandidate: false, shouldTriggerPeer: false };
    }
    const hasCoreBlocks = !!coerced.analysis && typeof coerced.analysis === 'object'
      && !!coerced.control && typeof coerced.control === 'object';
    if (!replyText && hasCoreBlocks) {
      coerced.reply = SOFT_MISSING_REPLY_SENTINEL;
    }
    return coerced;
  },
  // #252：无板指代（TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD）从硬失败降为**软**失败。
  // 硬失败时两次改写都救不回来就整轮 throw → 接口 500，而引擎只在成功路径提交回合状态，
  // 学生这一轮输入随之丢失（实测：三连回合里两个回合 attempt2 改写成功、最后一个回合两次
  // 都失败 → 500 + 消息不落库）。降为软失败后语义不变——仍是「先带改写指令重试」，
  // 只是最后一次仍命中时按当前输出继续（prompt-composer 的软校验语义），
  // 代价是极少数回合正文里残留一处不存在的板书指代，换掉「报错 + 丢输入」。
  validateParsedOutput: (parsed, input) => {
    const result = validateTeachingTurnOutput(parsed, input);
    // D3 指板遥测（每个结构合法的回合一条，带 revision）：离线按 revision 聚合可查「每 revision ≥1 次准确指板」。
    // 遥测只是观测，不改写/不拦截；真正的「错指 → 重写一次」在 softValidateParsedOutput。
    if (result.valid) {
      const boardRef = evaluateTeachingTurnBoardReferences(parsed, input);
      if (boardRef) {
        logger.info('[teaching-turn] board-reference telemetry', {
          revision: boardRef.revision,
          factsVersion: boardRef.factsVersion,
          referencedBoard: boardRef.referencedBoard,
          accurate: boardRef.accurate,
          accurateReferences: boardRef.accurateReferences,
          mismatchCount: boardRef.mismatches.length,
          mismatches: boardRef.mismatches.slice(0, 4).map((m) => `${m.kind}:${m.text}`),
        });
      }
    }
    if (!result.valid && result.failureReason === 'TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD') {
      return { valid: true as const };
    }
    if (!result.valid && result.failureReason === 'TEACHING_TURN_REPLY_MISSING') {
      // reply 缺失降为软失败（2026-12-07 真人测试）：硬失败会整轮 500、吞掉学员这条消息。
      // 软失败仍带「必须包含 reply」指令重试一次；最后一次仍缺就按 normalizeOutput 的兜底句
      // 提交回合——保住输入，下一轮照常接话。
      recordDegradation({
        source: 'ai-teaching/teaching-turn',
        // 结构违约（缺顶层 reply 字段）——本类别只留真正的结构违约，业务判定各有专属类别。
        faultCategory: 'SCHEMA_VIOLATION',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply'],
        mitigationApplied: 'soft-retry-then-fallback-reply',
        rootCauseMessage: 'model output missing reply field',
      });
      return { valid: true as const };
    }
    return result;
  },
  softValidateParsedOutput: (parsed, input) => {
    const result = validateTeachingTurnOutput(parsed, input);
    if (!result.valid && result.failureReason === 'TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD') {
      return result;
    }
    if (!result.valid && result.failureReason === 'TEACHING_TURN_REPLY_MISSING') {
      return result;
    }
    // D3：reply 指称了 facts 里不存在的结构（行/轴号/端点/连线/拖动/左右侧）→ 软失败带反馈重写一次；
    // 最后一次仍命中由 prompt-composer 放行（fail-open，不因指代措辞丢掉学员这一轮输入）。
    const boardRef = evaluateTeachingTurnBoardReferences(parsed, input);
    if (boardRef && boardRef.mismatches.length > 0) {
      return {
        valid: false as const,
        failureReason: 'TEACHING_TURN_BOARD_REFERENCE_MISMATCH',
        violations: boardRef.mismatches.slice(0, 4).map((m) => `${m.kind}:${m.text}`),
      };
    }
    // 2026-12-22：段级重复（跨相邻轮/同知识点复读）→ 带「去重换法」指令软重试一次；
    // 学生明确要求回顾时豁免（assessRecentRepetitionFromMessages 内处理）。
    const replyForRepeat = (parsed as { reply?: unknown } | null)?.reply;
    if (typeof replyForRepeat === 'string' && replyForRepeat.trim()) {
      const repeat = assessRecentRepetitionFromMessages(input.messages, replyForRepeat);
      if (repeat.repeated) {
        return {
          valid: false as const,
          failureReason: 'TEACHING_TURN_REPLY_REPEATS_RECENT',
          violations: repeat.hits.slice(0, 3).map((hit) => `重复段：「${hit.block}」`),
        };
      }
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
    onValidationFail: ({ failureReason, violations }) => `上一次输出未通过校验，原因是：${failureReason}。请重新输出一个严格 JSON，特别注意：`
      // reply 是**用户可见文本**：实测（2026-09-22）模型有时只给了 knowledge/pedagogy 而漏掉 reply，
      // 导致整轮以 TEACHING_TURN_REPLY_MISSING 失败（用户看到"这节课没回应"）。这里点名要求。
      + `0) **必须包含全部顶层块**：reply（非空字符串，老师这一轮真正说给学生听的话，Markdown 文本）、analysis（对象）、`
      + `knowledge（对象，含 points 数组）、control（对象）；缺任一块整轮都会失败，不能只给其中一部分；`
      + `1) knowledge.points 要围绕当前任务、验收标准和最近课堂对话动态生成，不要偏题；`
      + `2) 保持当前任务的 core concept 与 target relation 不偏移。`
      // 无板指代（2026-11-04 实锤，见 validateTeachingTurnOutput 守卫注释）：点名改写路径。
      // #244：本轮**没有**真实板书，模型自出的 figure/diagram 会被引擎丢弃（学生看不到），
      // 因此这里只能给一条路——写进正文。旧文案的「或真的产出一张图」在无板回合是死路，
      // 重试也会再次被同一守卫拦下（且图随后被删），两轮用完整轮失败。
      + (failureReason === 'TEACHING_TURN_BOARD_DEIXIS_WITHOUT_BOARD'
        ? `\n4) 你的 reply 引用了不存在的板书/图（如「左边那栏」「右边第 N 条」「如图」），但本轮没有任何板书，学生屏幕上找不到所指内容。把想引用的两栏/条目内容**直接写成正文文字**（Markdown 列表），并用文字把方位关系说清楚；本轮不要输出 figure/diagram——它会因为无板书而被丢弃。`
        : '')
      + (failureReason === 'TEACHING_TURN_REPLY_COMPLETION_MISMATCH'
        ? `\n4) reply 里不得出现**整节课/本任务整体**的收束结论或推进指令：只有当 control.isCompletionCandidate=true 时，`
          + `才允许写「本节/本任务已完成」「已满足要求」这类整体结论，或「进入下一环节/下一个任务」这类推进语；`
          + `本轮 control.isCompletionCandidate 为 false，请改写为仍在当前环节推进的说法——`
          + `子步骤的进度陈述是允许的（例如「这个练习已完成了一半」「第一个小任务已完成」），`
          + `不要用它们宣告整节课结束。`
        : '')
      + (failureReason === 'TEACHING_TURN_BOARD_REFERENCE_MISMATCH'
        ? '\n4) 你的 reply 指称了当前板面 facts 里不存在的结构（行/轴号/端点/连线/拖动/左右侧等）。请只按 boardContext 里「板面事实」列出的元素指称：存在的轴写「第 N 条轴」或端点名；没有真实控件就不要说拖动/滑块；没有连线就不要说连起来；没有行就不要说第 N 行；把不存在的方位指代删掉或改成事实清单里的名称。'
        : '')
      + (failureReason === 'TEACHING_TURN_REPLY_REPEATS_RECENT'
        ? `\n4) 你的 reply 与最近教师回复有整段重复：${(violations || []).slice(0, 3).join('；')}。本轮必须带来新增量：只保留一句承接，删除与上轮重复的定义/结论/例子，换一个新情境/新反例，或改为让学生独立判断、对照、产出；不要把同一段改几个词再讲一遍。`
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
  normalizeOutput: (parsed) => ({ ...(parsed as Record<string, unknown>) } as unknown as TeachingTurnOutput),
  validateParsedOutput: (parsed) => {
    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, failureReason: 'TEACHING_TURN_ANALYSIS_MISSING' };
    }
    const candidate = parsed as { analysis?: unknown };
    if (!candidate.analysis || typeof candidate.analysis !== 'object') {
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
