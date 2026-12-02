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
} from './conditional-rules';

const ALLOWED_COGNITIVE_LEVELS = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'] as const;
const ALLOWED_EMOTIONAL_STATES = ['positive', 'neutral', 'frustrated', 'confused', 'bored'] as const;
const ALLOWED_KNOWLEDGE_STATUSES = ['pending', 'learning', 'mastered', 'review'] as const;
const ALLOWED_LOAD_BASIS = ['semantic', 'structure', 'pacing', 'combined', 'absent'] as const;

/** knowledge 对象的子字段：Q9 契约漂移容错时按此名单从顶层回填（见 resolveKnowledgeBlock） */
const KNOWLEDGE_SUBFIELD_KEYS = ['currentPoint', 'points', 'confirmCheck'] as const;

/** kcId 归一（透传而非改写）：去空白、限长；空/非字符串 → undefined（不得伪造） */
function normalizeKcId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 120) : undefined;
}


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
