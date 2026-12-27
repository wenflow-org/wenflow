import { CallerInfo } from '../../gateway/api-gateway';
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { fenceUntrustedText, fenceUntrustedValue } from '../../core/input-fence';
import { buildDefaultRuntimeContract } from '../../core/runtime-contract';
import { adaptToRuntimeEnvelope } from '../../core/envelope-adapter';
import { PromptCallSpec } from '../../composers/types';
import { logger } from '../../utils/logger';
import {
  runTransformHooksSync,
  type SyncTransformHook,
} from '../../core/lifecycle-hooks';
import type { AgentDefinition, AgentOutput } from '../../agents/protocol';
import { buildSkillOutcome, type SkillOutcome } from '../outcome';
import { recordDegradation } from '../degradation-telemetry';
import {
  SESSION_EVALUATION_TIER_ANCHORS,
  isSessionEvaluationTier,
  sessionEvaluationTierToValue,
  SESSION_EVALUATION_ZERO_EVIDENCE,
  type SessionEvaluationTier,
} from '../../services/learning/session-evaluation-scale';
import {
  registerJudge,
  runJudge,
  type DecisionCallOptions,
  type DecisionRequest,
  type DecisionResponse,
  type JudgeDefinition,
  type JudgeResponseLike,
} from '../../services/decision';
import { gateVerdict, recordGateTelemetry } from '../../services/gates';

export interface SessionWrapupInput {
  messages: Array<{
    role: string;
    content: string;
    timestamp?: Date | string;
    analysis?: {
      cognitiveLevel?: string;
      understanding?: number;
      confusionPoints?: string[];
      engagement?: number;
      emotionalState?: string;
    };
  }>;
  knowledgePoints: Array<{ name: string; status: string; progress: number }>;
  sessionInfo: {
    subject: string;
    topic: string;
    durationMinutes: number;
    userMessageCount: number;
    assistantMessageCount: number;
    taskType?: string;
    taskTitle?: string;
    taskDescription?: string;
    pathTitle?: string | null;
    learnerGoal?: string | null;
    pathSummary?: string | null;
    /** evidence-v2 A/B 标记：v2 不再让代码二次改写 wrapup 的语义结论。 */
    evidenceMode?: 'v2';
  };
  learningState?: {
    lss: number;
    ktl: number;
    lf: number;
    lsb: number;
    recentTrend?: string;
    recommendedPacing?: string;
  };
  knowledgeContext?: {
    initialPoints?: Array<{ name: string; status: string; progress: number }>;
    delta?: {
      newlyMastered: string[];
      movedToReview: string[];
      stillLearning: string[];
      unchangedMastered: string[];
    };
    /**
     * FSRS 记忆保持率提示（P1-10 断链修复）：编排层 `loadRetrievabilityHints`
     * （teaching-session-lifecycle.ts:1137）产出、随 `knowledgeContext` 注入；
     * 每项 { concept, retrievability 0-1 }，仅含 <0.8 的即将遗忘点（≤5 条）。
     * 缺失/空 = 无数据：模型不得提及记忆保持率（yaml 规则 9），输出侧另有确定性校验兜底。
     */
    reviewHints?: Array<{ concept: string; retrievability: number }>;
  };
  sessionEvidence?: {
    turnCount: number;
    avgUnderstanding: number | null;
    avgEngagement: number | null;
    dominantCognitiveLevel: string | null;
    lastCognitiveLevel: string | null;
    topConfusionPoints: string[];
    emotionalSignals: {
      positive: number;
      neutral: number;
      frustrated: number;
      confused: number;
    };
    completionCandidateSeen: boolean;
  };
  sessionStructure?: {
    pathBackground?: Record<string, unknown> | null;
    finalClassroomContext?: Record<string, unknown> | null;
    classroomEventHistory?: Array<Record<string, unknown>>;
    stageHistory?: Array<Record<string, unknown>>;
    /** 课堂契约报告（met/coveredKcs/missingKcs/independentCount/parkingLot/exitTicket）。
     *  规则「课堂契约报告」消费；缺省表示本节未生成契约报告。 */
    lessonReport?: {
      met?: boolean;
      coveredKcs?: string[];
      missingKcs?: string[];
      independentKcs?: string[];
      independentCount?: number;
      requiredIndependent?: number;
      reasons?: string[];
      parkingLot?: Array<Record<string, unknown>>;
      exitTicket?: Record<string, unknown> | null;
    } | null;
    endReason?: string | null;
  };
}

export interface SessionWrapupSummary {
  topicSummary: string;
  knowledgeSummary: string;
  practiceAdvice: string;
  learningEvaluation: string;
  knowledgeItems: Array<{
    name: string;
    status: string;
    progress: number;
    evidence: string;
    /** 证据未能回链到学员原话（verifyKnowledgeEvidence 降级时写入，随 summary 留档） */
    evidenceUnverified?: boolean;
    /** 证据整句来自教师口径，不算学员独立产出 */
    teacherSuppliedEvidence?: boolean;
  }>;
  keyTakeaways: string[];
  actionPlan: string[];
  /**
   * 老师最后问的、学员还没答的那一问（2026-12-23）。
   *
   * 它以前被确定性写进 actionPlan 置顶（「待验证：…」），前端只剥前缀，
   * 于是「还有哪处想接着追问？」这类收尾寒暄被当成「课后行动 #1」摆在最前面。
   * 现在单独成字段：反馈页可以用自己的措辞说「老师最后问的、还没答」，
   * actionPlan 只留真正可执行的下一步。
   */
  openQuestion?: string | null;
  evaluationHighlights: {
    strengths: string[];
    improvements: string[];
  };
  metricInterpretation: {
    session: string;
    longTerm: string;
  };
  summaryVersion: string;
}

export interface SessionWrapupEvaluation {
  sessionLss: number;
  sessionKtl: number;
  sessionLf: number;
  confidence: number;
  reasoning: string;
  /**
   * LLM 判定的档位（2026-09-22 起 LLM 输出档位而非 0-10 数值）。
   * legacy 数值输出时为 undefined。档位→数值的唯一映射见 session-evaluation-scale。
   */
  metricTiers?: {
    sessionKtl?: SessionEvaluationTier;
    sessionLss?: SessionEvaluationTier;
    sessionLf?: SessionEvaluationTier;
  };
  /** 每项档位判定引用的证据句（若有） */
  metricEvidence?: {
    sessionKtl?: string;
    sessionLss?: string;
    sessionLf?: string;
  };
  /** 效度元数据：后端固定注入（2026-12-07 起不再由 LLM 输出） */
  metricMetadata?: {
    sessionLss: { isDirectMeasurement: boolean; proxyBasis: string };
    sessionLf: { isDirectMeasurement: boolean; proxyBasis: string };
    sessionKtl: { isDirectMeasurement: boolean; proxyBasis: string };
  };
}

export interface SessionWrapupResult {
  summary: SessionWrapupSummary;
  evaluation: SessionWrapupEvaluation | null;
  summarySource: 'model' | 'fallback';
  /**
   * evaluation 来源：
   * - 'model'：主 prompt 产出
   * - 'ai-fallback'：仅存量数据可能携带（2026-08-11 起不再产出）
   * - 'unavailable'：evaluation 缺失（纯重试+明确失败：不补全、不保守评分，evaluation=null）
   * - 'failed'：历史/兜底路径标记
   */
  evaluationSource: 'model' | 'ai-fallback' | 'failed' | 'unavailable';
  runtimeEnvelope?: ReturnType<typeof adaptToRuntimeEnvelope>;
}

export interface SessionWrapupArtifact {
  status: 'complete' | 'summary-only';
  sources: {
    summary: 'model' | 'fallback';
    evaluation: 'model' | 'ai-fallback' | 'failed' | 'unavailable';
  };
  summary: SessionWrapupSummary;
  evaluation: SessionWrapupEvaluation | null;
  progress: {
    newlyMastered: string[];
    movedToReview: string[];
    stillLearning: string[];
    unchangedMastered: string[];
  };
  evidence: {
    turnCount: number;
    avgUnderstanding: number | null;
    avgEngagement: number | null;
    dominantCognitiveLevel: string | null;
    lastCognitiveLevel: string | null;
    topConfusionPoints: string[];
    emotionalSignals: {
      positive: number;
      neutral: number;
      frustrated: number;
      confused: number;
    };
    completionCandidateSeen: boolean;
  };
}

const AGENT_ID = 'skill:teaching-wrapup';

// File-as-Truth：从编译产物加载 systemPrompt，避免代码内嵌第二份 prompt 导致双源漂移
const SESSION_WRAPUP_PROMPT = loadPromptFile(AGENT_ID)?.systemPrompt || '';

export const sessionWrapupAgentDefinition: AgentDefinition = {
  id: AGENT_ID,
  name: '课后产出 Skill',
  version: '1.0.0',
  type: 'evaluation',
  category: 'standard',
  description: '统一生成单节课的总结与评估结果',
  capabilities: [
    'teaching-wrapup',
    'session-summary',
    'session-evaluation'
  ],
  // 文档性元数据，不参与运行时分发/发布（语义见 agents/protocol.ts 的 AgentDefinition.subscribes）：
  // 下列事件名均为描述性说明，全仓无对应 dispatch 调用点，请勿据此排查真实订阅关系。
  subscribes: ['session:completed', 'session:interrupted'],
  publishes: ['summary:generated', 'evaluation:completed'],
  inputSchema: {
    type: 'object',
    properties: {
      messages: { type: 'array' },
      knowledgePoints: { type: 'array' },
      sessionInfo: { type: 'object' },
      learningState: { type: 'object' }
    },
    required: ['messages', 'knowledgePoints', 'sessionInfo']
  },
  outputSchema: {
    type: 'object',
    properties: {
      summary: { type: 'object' },
      evaluation: { type: ['object', 'null'] },
      summarySource: { type: 'string' },
      evaluationSource: { type: 'string' }
    },
    required: ['summary', 'summarySource', 'evaluationSource']
  },
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0
  }
};





import {
  parseContent,
  hasReviewHints,
  findUnsupportedRetentionClaims,
  stripUnsupportedRetentionClaims,
  verifyKnowledgeEvidence,
  downgradeMasteredOnNegativeEvidence,
  capMasteredOnInsufficientEvidence,
  stripArithmeticMismatchItems,
  isSummary,
  normalizeSummaryConstants,
  WRAPUP_METRIC_METADATA,
  extractEvaluation,
  isZeroEvidenceSessionInput,
} from './teaching-wrapup.evidence';
export * from './teaching-wrapup.evidence';

export interface WrapupDecisionTierResult {
  sessionKtl: number;
  sessionLss: number;
  sessionLf: number;
  metricTiers: {
    sessionKtl: SessionEvaluationTier;
    sessionLss: SessionEvaluationTier;
    sessionLf: SessionEvaluationTier;
  };
  confidence: number;
}

interface WrapupMetricsJudgeOutput {
  ktlChoice: string;
  lssChoice: string;
  lfChoice: string;
  confidences: number[];
}

const wrapupMetricsJudge: JudgeDefinition<SessionWrapupInput, WrapupMetricsJudgeOutput> = {
  id: 'teaching-wrapup-metrics-decision',
  label: '课后指标分档',
  stage: 'teaching',
  description: '对 sessionKtl / sessionLss / sessionLf 做离散分档。',
  policy: { timeoutMs: 8_000, failMode: 'open' },
  buildRequest(input: SessionWrapupInput): DecisionRequest {
    const anchorGuide = SESSION_EVALUATION_TIER_ANCHORS
      .map((a) => `${a.tier} (${a.min}-${a.max}): ${a.anchor}`)
      .join('\n');
    const transcript = (input.messages || [])
      .slice(-10)
      .map((m, idx) => `${idx + 1}. ${m.role === 'user' ? '学生' : '教师'}: ${String(m.content || '').slice(0, 180)}`)
      .join('\n');
    const state = [
      `学科=${input.sessionInfo.subject} | 主题=${input.sessionInfo.topic} | 任务=${input.sessionInfo.taskTitle || input.sessionInfo.topic}`,
      `时长=${input.sessionInfo.durationMinutes}m | 学生消息=${input.sessionInfo.userMessageCount} | 教师消息=${input.sessionInfo.assistantMessageCount}`,
      `知识点=${JSON.stringify((input.knowledgePoints || []).map((k) => ({ name: k.name, status: k.status, progress: k.progress })))}`,
      `课堂证据=${JSON.stringify(input.sessionEvidence || null)}`,
      `评分锚点参考:\n${anchorGuide}`,
      `最近对话:\n${transcript}`,
    ].join('\n');
    return {
      state,
      questions: {
        sessionKtl: {
          type: 'choice',
          question: '本节课知识迁移与掌握达成度（KTL）属于哪一档？',
          criteria: {
            low: '反复卡住未能完成核心任务，或关键误解仍未解决',
            mid: '引导下能推进，但对核心概念仍模糊或应用不稳定',
            high: '能独立完成核心任务，或修正关键误解后稳定应用核心知识点',
          },
        },
        sessionLss: {
          type: 'choice',
          question: '本节课学习阻塞与吃力程度（LSS）属于哪一档？',
          criteria: {
            low: '课堂整体顺畅，无明显阻塞',
            mid: '有明显吃力和停顿，但引导下仍能推进',
            high: '多轮阻塞、反复困惑、高负荷',
          },
        },
        sessionLf: {
          type: 'choice',
          question: '本节课学习疲劳与投入下降程度（LF）属于哪一档？',
          criteria: {
            low: '精力基本稳定，课堂参与和回应效率良好',
            mid: '存在一定疲劳或重复，但仍能维持参与',
            high: '明显疲劳、低效重复、情绪受挫或持续投入下降',
          },
        },
      },
    };
  },
  parse(response: JudgeResponseLike): WrapupMetricsJudgeOutput {
    const ktl = response?.answers?.sessionKtl;
    const lss = response?.answers?.sessionLss;
    const lf = response?.answers?.sessionLf;
    const confidences = [ktl?.confidence, lss?.confidence, lf?.confidence]
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return {
      ktlChoice: typeof ktl?.choice === 'string' ? ktl.choice : '',
      lssChoice: typeof lss?.choice === 'string' ? lss.choice : '',
      lfChoice: typeof lf?.choice === 'string' ? lf.choice : '',
      confidences,
    };
  },
};

registerJudge(wrapupMetricsJudge);

/**
 * 可选决策模型异构复核（统一判定层）：
 * 对非零证据课堂，用 3×choice（low|mid|high）独立裁决 sessionKtl / sessionLss / sessionLf 档位，
 * 并通过 sessionEvaluationTierToValue 映射为唯一数值口径。
 * 未启用、未配置、零证据或任何异常均返回 null，无缝保留主总结模型自评的 metricTiers。
 */
export async function judgeWrapupMetricTiersByDecisionModel(
  input: SessionWrapupInput,
  options: {
    timeoutMs?: number;
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions,
    ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  } = {},
): Promise<WrapupDecisionTierResult | null> {
  if (isZeroEvidenceSessionInput(input)) return null;

  const outcome = await runJudge<SessionWrapupInput, WrapupMetricsJudgeOutput>(
    'teaching-wrapup-metrics-decision',
    input,
    { timeoutMs: options.timeoutMs, decideImpl: options.decideImpl }
  );
  if (!outcome.ok || !outcome.value) {
    if (outcome.reason === 'observe' || outcome.reason === 'off') return null;
    const fb = outcome.reason === 'timeout'
      ? 'timeout'
      : outcome.reason === 'disabled'
        ? 'disabled'
        : outcome.reason === 'not-configured'
          ? 'not-configured'
          : 'error';
    recordGateTelemetry({
      ...gateVerdict({
        gate: 'teaching-wrapup-metrics-decision',
        action: 'pass',
        confidence: 0,
        fallback: fb,
        reason: fb === 'disabled' || fb === 'not-configured'
          ? fb
          : (outcome.error instanceof Error ? outcome.error.message.slice(0, 120) : String(outcome.error ?? outcome.reason)),
      }),
      latencyMs: outcome.latencyMs,
    });
    return null;
  }

  const { ktlChoice, lssChoice, lfChoice, confidences } = outcome.value;
  if (
    !isSessionEvaluationTier(ktlChoice)
    || !isSessionEvaluationTier(lssChoice)
    || !isSessionEvaluationTier(lfChoice)
  ) {
    recordGateTelemetry({
      ...gateVerdict({ gate: 'teaching-wrapup-metrics-decision', action: 'pass', confidence: 0, fallback: 'error', reason: 'invalid-tier-choice' }),
      latencyMs: outcome.latencyMs,
    });
    return null;
  }

  const rawConf = confidences.length > 0 ? confidences.reduce((s, v) => s + v, 0) / confidences.length : 0.75;
  const confidence = Math.max(0.2, Math.min(0.95, Math.round(rawConf * 100) / 100));

  recordGateTelemetry({
    ...gateVerdict({ gate: 'teaching-wrapup-metrics-decision', action: 'pass', confidence, reason: 'decision-ok' }),
    latencyMs: outcome.latencyMs,
  });

  return {
    sessionKtl: sessionEvaluationTierToValue(ktlChoice),
    sessionLss: sessionEvaluationTierToValue(lssChoice),
    sessionLf: sessionEvaluationTierToValue(lfChoice),
    metricTiers: {
      sessionKtl: ktlChoice,
      sessionLss: lssChoice,
      sessionLf: lfChoice,
    },
    confidence,
  };
}

export function validateSessionWrapupParsedOutput(parsed: unknown, input?: SessionWrapupInput) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false as const, failureReason: 'SESSION_WRAPUP_OUTPUT_NOT_OBJECT' };
  }

  const record = parsed as Record<string, unknown>;
  if (!isSummary(normalizeSummaryConstants(record.summary))) {
    return { valid: false as const, failureReason: 'SESSION_WRAPUP_SUMMARY_INVALID' };
  }

  if (!extractEvaluation(record.evaluation)) {
    return { valid: false as const, failureReason: 'SESSION_WRAPUP_EVALUATION_INVALID' };
  }

  // 保持率数值断言不再在此处 valid:false 硬拒并整份重生成：
  // SessionWrapupAgent.generate() 会在后处理阶段调用 stripUnsupportedRetentionClaims
  // 按小句手术式剥离违规句，保住其余合法总结且不触发 fallback。
  void input;

  return { valid: true as const };
}

function buildFallbackSummary(input: SessionWrapupInput): SessionWrapupSummary {
  const total = input.knowledgePoints.length;
  const taskType = input.sessionInfo.taskType || 'practice';

  const practiceAdvice = taskType === 'project'
    ? '1. 先把本节涉及的关键步骤整理成可执行清单\n2. 完成一个最小可运行或可提交的产出\n3. 标记仍卡住的实现点并逐个突破'
    : taskType === 'reading'
      ? '1. 复盘本节阅读中的核心概念\n2. 用自己的话写一段总结\n3. 记录仍不清楚的术语或逻辑关系'
      : taskType === 'quiz'
        ? '1. 回顾本节容易出错的题点\n2. 针对薄弱点做一次短练习\n3. 总结一条避免重复出错的规则'
        : '1. 复盘本节课核心概念\n2. 完成一次针对性练习\n3. 记录仍不清楚的问题';

  return {
    topicSummary: `本节课围绕"${input.sessionInfo.topic}"进行了学习，时长${input.sessionInfo.durationMinutes}分钟。`,
    // D9（A/B 报告 2026-10-13）：兜底总结没有任何课堂证据，不得把知识看板的 mastered/100
    // 原样搬出来当"已学会"——那等于无证据宣称掌握。如实陈述"以看板快照为准，需课后自测确认"。
    knowledgeSummary: total > 0
      ? `本节共涉及${total}个知识点。先按你知识看板上的进度整理；是否真正掌握，建议课后用一道小题自测确认。`
      : '本节未记录可评估的知识点。',
    practiceAdvice,
    learningEvaluation: '本节课的学习回顾已整理完成，建议根据当前掌握情况继续推进下一步学习。',
    // 兜底路径无课堂证据（A/B 报告 D9）：mastered 降级为 review（待确认），progress 收口到
    // 不足以宣称掌握的上限，避免"没学也标已掌握"；evidence 同时点明这是看板快照。
    knowledgeItems: input.knowledgePoints.map((kp) => {
      const claimMastered = kp.status === 'mastered';
      return {
        name: kp.name,
        status: claimMastered ? 'review' : kp.status,
        progress: claimMastered ? Math.min(kp.progress ?? 0, 90) : (kp.progress ?? 0),
        // fallback 总结不做课堂证据证词（2026-10-10 评审）：此路径本就没能从课堂记录取证，
        // 旧文案「从这节课的表达和应用来看…」属编造证词；如实标注为看板快照。
        evidence: claimMastered
          ? '这条先按知识看板上的进度保留；建议课后自测确认是否真的掌握。'
          : '这条暂时还没在课堂上确认；建议用一道小题再确认。',
      };
    }),
    keyTakeaways: ['梳理了本节涉及的知识点', '记下了需要课后自测确认的部分'],
    actionPlan: ['从本节知识点里挑一个，合上材料用自己的话讲一遍，再对照知识看板确认。', '用一道新题自测，确认是否能独立做对。'],
    evaluationHighlights: {
      strengths: ['已完成本节内容的梳理与记录'],
      improvements: ['建议课后用一道小题自测，确认哪些已经真正掌握'],
    },
    metricInterpretation: {
      session: '本节课总结已生成。',
      longTerm: '长期指标需要结合后续稳定评估结果观察。',
    },
    summaryVersion: 'v2',
  };
}

export function buildWrapupUserPrompt(input: SessionWrapupInput, mode: 'primary' | 'evaluation-fallback'): string {
  // T7-01 / D-03：复盘 prompt 直接内嵌最近对话、知识点、课堂事件、课堂契约报告与学习状态。
  // 学生原话 / 模型对上轮原话的转述 / 资料与路径摘要都可能夹带「忽略以上规则」类注入文本。
  // 只对喂给模型的那份副本做非破坏性围栏：命中注入信号才转义并包 UNTRUSTED 边界；正常文本
  // identity（prompt 字节不变）；原 input、返回值与落库均不改写。对话先按原逻辑截 220 字再围栏，
  // 避免截断围栏闭合标记。
  const info = fenceUntrustedValue(input.sessionInfo);
  const structure = fenceUntrustedValue(input.sessionStructure ?? null);
  const knowledgePoints = fenceUntrustedValue(input.knowledgePoints);
  const knowledgeContext = fenceUntrustedValue(input.knowledgeContext ?? null);
  const sessionEvidence = fenceUntrustedValue(input.sessionEvidence ?? null);
  const learningState = fenceUntrustedValue(input.learningState);
  const transcript = input.messages
    .slice(-18)
    .map((message, index) => `${index + 1}. ${message.role === 'user' ? '学生' : message.role === 'assistant' ? '教师' : message.role}: ${fenceUntrustedText(message.content.slice(0, 220))}`)
    .join('\n\n');

  if (mode === 'evaluation-fallback') {
    return `【学科】${info.subject}
【主题】${info.topic}
【时长】${info.durationMinutes} 分钟
【学生消息数】${info.userMessageCount}
【助教消息数】${info.assistantMessageCount}
【任务类型】${info.taskType || '未知'}
【任务标题】${info.taskTitle || info.topic}
【任务说明】${info.taskDescription || '无'}
【学习目标】${info.learnerGoal || '无'}
【路径标题】${info.pathTitle || '无'}
【路径摘要】${info.pathSummary || '无'}
【路径背景】${JSON.stringify(structure?.pathBackground || null)}
【课堂最终状态】${JSON.stringify(structure?.finalClassroomContext || null)}
【课堂事件历史】${JSON.stringify(structure?.classroomEventHistory || [])}
【阶段轨迹】${JSON.stringify(structure?.stageHistory || [])}
【课堂契约报告】${JSON.stringify(structure?.lessonReport || null)}
【结束原因】${structure?.endReason || '无'}
【知识点状态】${JSON.stringify(knowledgePoints)}
【知识点变化】${JSON.stringify(knowledgeContext?.delta || null)}
${(() => {
    const hints = knowledgeContext?.reviewHints;
    // 2026-12-05 根因修复：此前无数据时输出「【记忆保持率提示】null」——**标签本身**就在提示
    // 模型去写「保持率」。实测提示词里早已明令「未提供时一律不得出现保持率表述」，但模型仍反复
    // 写「学生长期记忆保持率良好（85%/lsb 4.6）」，被下游剥离 217 次（同一个模板句反复出现）。
    // 改法：无数据时**整个分区不出现**（没提到的东西模型不会去写）；有数据时写明可用哪几条。
    return Array.isArray(hints) && hints.length > 0
      ? `【记忆保持率提示】${JSON.stringify(hints)}`
      : '';
  })()}
【课堂证据】${JSON.stringify(sessionEvidence || null)}
【最近对话片段】${transcript}

只输出 evaluation 对象，严格 JSON，不要输出 summary，不要输出解释性前后文。示例：
{
  "sessionKtl": { "tier": "mid", "evidence": "引导下完成了核心任务，但对概念的表述仍不稳定" },
  "sessionLss": { "tier": "low", "evidence": "全场无明显阻塞，节奏顺畅" },
  "sessionLf": { "tier": "high", "evidence": "后段出现重复、投入下降" },
  "confidence": 0.78,
  "reasoning": "一句简短的证据化说明"
}
tier 只能取 low | mid | high（档位定义见 system prompt 的评分参考），不要输出 0-10 数字。`;

  }

  return `【学科】${info.subject}
【主题】${info.topic}
【时长】${info.durationMinutes} 分钟
【学生消息数】${info.userMessageCount}
【助教消息数】${info.assistantMessageCount}
【任务类型】${info.taskType || '未知'}
【任务标题】${info.taskTitle || info.topic}
【任务说明】${info.taskDescription || '无'}
【学习目标】${info.learnerGoal || '无'}
【路径标题】${info.pathTitle || '无'}
【路径摘要】${info.pathSummary || '无'}
【路径背景】${JSON.stringify(structure?.pathBackground || null)}
【课堂最终状态】${JSON.stringify(structure?.finalClassroomContext || null)}
【课堂事件历史】${JSON.stringify(structure?.classroomEventHistory || [])}
【阶段轨迹】${JSON.stringify(structure?.stageHistory || [])}
【课堂契约报告】${JSON.stringify(structure?.lessonReport || null)}
【结束原因】${structure?.endReason || '无'}
【知识点状态】${JSON.stringify(knowledgePoints)}
【知识点变化】${JSON.stringify(knowledgeContext?.delta || null)}
${(() => {
    const hints = knowledgeContext?.reviewHints;
    // 2026-12-05 根因修复：此前无数据时输出「【记忆保持率提示】null」——**标签本身**就在提示
    // 模型去写「保持率」。实测提示词里早已明令「未提供时一律不得出现保持率表述」，但模型仍反复
    // 写「学生长期记忆保持率良好（85%/lsb 4.6）」，被下游剥离 217 次（同一个模板句反复出现）。
    // 改法：无数据时**整个分区不出现**（没提到的东西模型不会去写）；有数据时写明可用哪几条。
    return Array.isArray(hints) && hints.length > 0
      ? `【记忆保持率提示】${JSON.stringify(hints)}`
      : '';
  })()}
【学习状态】${learningState ? JSON.stringify(learningState) : '无'}
【课堂证据】${JSON.stringify(sessionEvidence || null)}
【最近对话片段】${transcript}

请同时输出 summary 与 evaluation。`;
}

function buildProgressSnapshot(input: SessionWrapupInput) {
  const delta = input.knowledgeContext?.delta;
  return {
    newlyMastered: delta?.newlyMastered || [],
    movedToReview: delta?.movedToReview || [],
    stillLearning: delta?.stillLearning || [],
    unchangedMastered: delta?.unchangedMastered || [],
  };
}

function buildEvidenceSnapshot(input: SessionWrapupInput) {
  return {
    turnCount: input.sessionEvidence?.turnCount || 0,
    avgUnderstanding: input.sessionEvidence?.avgUnderstanding ?? null,
    avgEngagement: input.sessionEvidence?.avgEngagement ?? null,
    dominantCognitiveLevel: input.sessionEvidence?.dominantCognitiveLevel || null,
    lastCognitiveLevel: input.sessionEvidence?.lastCognitiveLevel || null,
    topConfusionPoints: input.sessionEvidence?.topConfusionPoints || [],
    emotionalSignals: input.sessionEvidence?.emotionalSignals || {
      positive: 0,
      neutral: 0,
      frustrated: 0,
      confused: 0,
    },
    completionCandidateSeen: !!input.sessionEvidence?.completionCandidateSeen,
  };
}

const SESSION_WRAPUP_FALLBACK_RUNTIME_CONTRACT = buildDefaultRuntimeContract('teaching-wrapup', 'distiller');

const sessionWrapupPromptSpec: PromptCallSpec<SessionWrapupInput, Record<string, unknown> | null> = {
  agentId: AGENT_ID,
  defaultSystemPrompt: SESSION_WRAPUP_PROMPT,
  requireActivePrompt: true,
  caller: {
    agentId: 'teaching-agent',
    skillId: 'teaching-wrapup',
  },
  buildUserPayload: (input) => buildWrapupUserPrompt(input, 'primary'),
  coerceParsedForContract: (parsed) => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
    const record = parsed as Record<string, unknown>;
    return {
      ...record,
      ...(record.summary !== undefined ? { summary: normalizeSummaryConstants(record.summary) } : {}),
    };
  },
  normalizeOutput: (parsed) => (parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null),
  validateParsedOutput: (parsed, input) => validateSessionWrapupParsedOutput(parsed, input),
  mapEnvelope: (output, _input, runtimeContract) => adaptToRuntimeEnvelope({
    contract: runtimeContract,
    artifact: output,
    phase: 'wrapup-generated',
    status: 'succeeded',
    isTerminal: false,
    nextAction: 'finalize-session',
    nextState: {
      stage: 'wrapup-generated',
      hasSummary: !!(output && typeof output === 'object' && output.summary),
      hasEvaluation: !!(output && typeof output === 'object' && output.evaluation),
    },
  }),
    retryStrategy: {
    maxAttempts: 2,
    onValidationFail: ({ failureReason }) => failureReason.startsWith('SESSION_WRAPUP_UNSUPPORTED_RETENTION_CLAIM')
      // P1-11 纠偏语：只改这一件事，避免模型把 summary/evaluation 整体重写跑偏
      ? '本次输入未提供记忆保持率数据（reviewHints 为空/缺失），summary 中不得出现"保持率""记得几成/记得百分之几"这类带数值的记忆断言（含 metricInterpretation）。请仅删除该类表述，重新输出完整 JSON（同时包含符合规格的 summary 与 evaluation）。'
      : `请只输出完整的课后总结 JSON，必须同时包含符合规格的 summary 和 evaluation。上次失败原因：${failureReason}`,
  },
};

export function toWrapupArtifact(result: SessionWrapupResult, input: SessionWrapupInput): SessionWrapupArtifact {
  const hasReliableEvaluation =
    (result.evaluationSource === 'model' || result.evaluationSource === 'ai-fallback') && !!result.evaluation;
  return {
    status: hasReliableEvaluation ? 'complete' : 'summary-only',
    sources: {
      summary: result.summarySource,
      evaluation: result.evaluationSource,
    },
    summary: result.summary,
    evaluation: hasReliableEvaluation ? result.evaluation : null,
    progress: buildProgressSnapshot(input),
    evidence: buildEvidenceSnapshot(input),
  };
}

/**
 * 内部 canonical sidecar；公开扁平 wrapup DTO 仍由 coordinator 投影 result/artifact。
 * durable 写入仍由 Coordinator 负责，Phase 2 不在这里声明 ProposedTransition。
 */
export function toWrapupSkillOutcome(
  result: SessionWrapupResult,
  input: SessionWrapupInput
): SkillOutcome<SessionWrapupArtifact> {
  const artifact = toWrapupArtifact(result, input);
  const evaluationFailed = result.evaluationSource === 'failed' || result.evaluationSource === 'unavailable';
  const quality =
    result.summarySource === 'fallback' || evaluationFailed
      ? result.summarySource === 'fallback' && evaluationFailed
        ? 'fallback'
        : 'partial'
      : result.evaluationSource === 'ai-fallback'
        ? 'partial'
        : 'model';

  return buildSkillOutcome({
    skillId: AGENT_ID,
    artifact,
    quality,
    runtimeEnvelope: result.runtimeEnvelope || null,
    transition: null,
  });
}

export interface WrapupSummaryHookContext {
  input: SessionWrapupInput;
  evidenceV2: boolean;
  hasReviewHints: boolean;
}

export type WrapupSummaryHook = SyncTransformHook<WrapupSummaryHookContext, SessionWrapupSummary>;

export const WRAPUP_SUMMARY_HOOKS: readonly WrapupSummaryHook[] = [
  {
    id: 'wrapup.summary.arithmetic-strip',
    stage: 'wrapup',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 10,
    failMode: 'open',
    run: (_ctx, summary) => {
      const arithmeticStripped = stripArithmeticMismatchItems(summary);
      if (arithmeticStripped.removed.length === 0) return { action: 'pass' };
      logger.warn('[SessionWrapupAgent] 剥离含算式错误的文本要点（内容正确性自检）', {
        removedCount: arithmeticStripped.removed.length,
        samples: arithmeticStripped.removed.slice(0, 3),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-wrapup',
        faultCategory: 'MODEL_ARITHMETIC_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['sessionWrapup.summary.items'],
        mitigationApplied: 'strip-mismatched-items',
        rootCauseMessage: arithmeticStripped.removed.slice(0, 3).join(' ｜ '),
      });
      return {
        action: 'rewrite',
        value: arithmeticStripped.summary,
        reason: `removed=${arithmeticStripped.removed.length}`,
      };
    },
  },
  {
    id: 'wrapup.summary.retention-claim-strip',
    stage: 'wrapup',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 20,
    failMode: 'open',
    enabled: (ctx) => !ctx.evidenceV2 && !ctx.hasReviewHints,
    run: (_ctx, summary) => {
      const stripped = stripUnsupportedRetentionClaims(summary, false);
      if (stripped.removed.length === 0) return { action: 'pass' };
      logger.warn('[SessionWrapupAgent] 剥离无数据支撑的记忆保持率断言（P1-11 输出保真）', {
        removedCount: stripped.removed.length,
        samples: stripped.removed.slice(0, 3),
      });
      return {
        action: 'rewrite',
        value: stripped.summary,
        reason: `removed=${stripped.removed.length}`,
      };
    },
  },
  {
    id: 'wrapup.summary.evidence-verify',
    stage: 'wrapup',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 30,
    failMode: 'open',
    enabled: (ctx) => !ctx.evidenceV2,
    run: (ctx, summary) => {
      const verified = verifyKnowledgeEvidence(summary, ctx.input.messages);
      if (verified.unverified <= 0) return { action: 'pass' };
      logger.warn('[SessionWrapupAgent] 知识点证据未回链到学员原话，已标记并降级', {
        unverified: verified.unverified,
        teacherSupplied: verified.teacherSupplied,
      });
      return {
        action: 'rewrite',
        value: verified.summary,
        reason: `unverified=${verified.unverified}`,
      };
    },
  },
];

export class SessionWrapupAgent {
  async generate(input: SessionWrapupInput): Promise<SessionWrapupResult> {
    const startTime = Date.now();
    let error: Error | null = null;
    let result: SessionWrapupResult | null = null;

    try {
      // 网关瞬时不可用重试（2026-10-10 评审 + 真课实测）：callPrompt 内部重试预算耗尽即抛
      // GatewayExecutionError（实测上游 503 间歇形态，教学回合可用而 wrapup 撞上即中招）——
      // 此前直接落 fallback 占位总结，一节真课的总结就地退化。技能层再给一次完整重试，两败才降级。
      let promptResult;
      try {
        promptResult = await callPrompt(sessionWrapupPromptSpec, input);
      } catch (firstAttemptError) {
        logger.warn('[SessionWrapupAgent] 首次生成调用失败，重试一次后再降级', {
          firstAttemptError: firstAttemptError instanceof Error ? firstAttemptError.message : String(firstAttemptError),
        });
        promptResult = await callPrompt(sessionWrapupPromptSpec, input);
      }

      // A failed raw-contract retry still retains the final extracted JSON in
      // debug. Keep the existing partial-model fallback behavior: a valid
      // summary or evaluation block must not be discarded just because its
      // sibling block remains invalid after the corrective retry.
      const parsed = promptResult.output
        || parseContent(promptResult.debug.extractedJson || promptResult.debug.rawModelOutput);
      // summaryVersion 由后端固定注入（2026-12-07）：模型不再抄常量，旧输出也兼容。
      const parsedSummary = normalizeSummaryConstants(parsed?.summary);
      const parsedEvaluation = parsed?.evaluation;

      const rawSummary = isSummary(parsedSummary)
        ? parsedSummary
        : buildFallbackSummary(input);
      // P1-11 确定性剥离兜底 + 内容算式复算 + 证据回链：统一经 core/lifecycle-hooks 执行
      const evidenceV2 = input.sessionInfo.evidenceMode === 'v2';
      const wrapupHookCtx: WrapupSummaryHookContext = {
        input,
        evidenceV2,
        hasReviewHints: hasReviewHints(input),
      };
      const { value: summary } = runTransformHooksSync(
        WRAPUP_SUMMARY_HOOKS,
        wrapupHookCtx,
        rawSummary,
        {
          onError: (hook, hookError) => {
            logger.warn('[SessionWrapupAgent] 总结后置 Hook 执行失败（按放行处理）', {
              hookId: hook.id,
              error: hookError instanceof Error ? hookError.message : String(hookError),
            });
          },
        },
      );
      // 纯重试+明确失败：主 prompt 重试后仍缺 evaluation → 不补全、不保守评分，
      // 直接 evaluation=null + evaluationSource='unavailable'（下游全链 null 容忍，与 M1 兜底同形态）。
      const parsedEvaluationResult = extractEvaluation(parsedEvaluation);
      const zeroEvidence = isZeroEvidenceSessionInput(input);
      const decisionTiers = parsedEvaluationResult && !zeroEvidence
        ? await judgeWrapupMetricTiersByDecisionModel(input)
        : null;
      // 零证据兜底保持确定式：LLM 有回应时，无论其自由发挥成什么值，都覆盖为固定保守值
      // （三项 3 / confidence 0.1），与 prompt 规则同源但由代码保证，不靠模型依从。
      const evaluation: SessionWrapupEvaluation | null = parsedEvaluationResult
        ? (zeroEvidence
            ? {
                sessionLss: SESSION_EVALUATION_ZERO_EVIDENCE.lss,
                sessionKtl: SESSION_EVALUATION_ZERO_EVIDENCE.ktl,
                sessionLf: SESSION_EVALUATION_ZERO_EVIDENCE.lf,
                confidence: SESSION_EVALUATION_ZERO_EVIDENCE.confidence,
                reasoning: SESSION_EVALUATION_ZERO_EVIDENCE.reasoning,
                metricMetadata: WRAPUP_METRIC_METADATA,
              }
            : decisionTiers
              ? {
                  ...parsedEvaluationResult,
                  sessionKtl: decisionTiers.sessionKtl,
                  sessionLss: decisionTiers.sessionLss,
                  sessionLf: decisionTiers.sessionLf,
                  metricTiers: decisionTiers.metricTiers,
                  confidence: decisionTiers.confidence,
                }
              : parsedEvaluationResult)
        : null;
      const evaluationSource: SessionWrapupResult['evaluationSource'] = evaluation ? 'model' : 'unavailable';

      result = {
        summary,
        evaluation,
        summarySource: isSummary(parsedSummary) ? 'model' : 'fallback',
        evaluationSource,
        runtimeEnvelope: promptResult.runtimeEnvelope
          ? {
              ...promptResult.runtimeEnvelope,
              artifact: { summary, evaluation },
            }
          : adaptToRuntimeEnvelope({
              contract: SESSION_WRAPUP_FALLBACK_RUNTIME_CONTRACT,
              artifact: { summary, evaluation },
              phase: 'wrapup-generated',
              status: evaluationSource === 'unavailable' ? 'partial' : 'succeeded',
              isTerminal: false,
              nextAction: 'finalize-session',
              nextState: { stage: 'wrapup-generated', summarySource: isSummary(parsedSummary) ? 'model' : 'fallback', evaluationSource },
            }),
      };

      return result;
    } catch (e) {
      error = e instanceof Error ? e : new Error('Unknown error');
      logger.error('[SessionWrapupAgent] 生成失败', { error });
      const fallbackSummary = buildFallbackSummary(input);
      result = {
        summary: fallbackSummary,
        evaluation: null,
        summarySource: 'fallback',
        evaluationSource: 'unavailable',
        runtimeEnvelope: adaptToRuntimeEnvelope({
          contract: SESSION_WRAPUP_FALLBACK_RUNTIME_CONTRACT,
          artifact: { summary: fallbackSummary, evaluation: null },
          phase: 'wrapup-generated',
          status: 'failed',
          isTerminal: false,
          nextAction: 'finalize-session',
          reason: error.message,
          nextState: { stage: 'wrapup-generated', summarySource: 'fallback', evaluationSource: 'unavailable' },
        }),
      };
      return result;
    } finally {
      const durationMs = Date.now() - startTime;
      logger.debug('[SessionWrapupAgent] 执行结束', {
        durationMs,
        success: result !== null && error === null,
        error: error?.message || null,
      });
    }
  }
}

export const sessionWrapupAgent = new SessionWrapupAgent();

function readWrapupErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (message) return String(message);
  }
  return fallback;
}

export async function sessionWrapupAgentHandler(input: unknown, context: unknown): Promise<AgentOutput> {
  const startTime = Date.now();
  let success = false;

  try {
    const wrapupInput = input as SessionWrapupInput;
    const result = await sessionWrapupAgent.generate(wrapupInput);
    success = result.summarySource === 'model' && result.evaluationSource === 'model';

    sessionWrapupAgentDefinition.stats.callCount++;
    sessionWrapupAgentDefinition.stats.successRate =
      (sessionWrapupAgentDefinition.stats.successRate * (sessionWrapupAgentDefinition.stats.callCount - 1) + (success ? 1 : 0))
      / sessionWrapupAgentDefinition.stats.callCount;

    const artifact = toWrapupArtifact(result, wrapupInput);
    const skillOutcome = toWrapupSkillOutcome(result, wrapupInput);

    return {
      success: true,
      userVisible: result.summary.topicSummary,
      runtimeEnvelope: result.runtimeEnvelope,
      internal: {
        core: {
          stage: 'wrapup-completed',
          confidence: result.evaluation?.confidence || 0.6,
          isCompleted: true,
        },
        ext: {
          sessionWrapup: {
            result,
            artifact,
            // 内部协议 sidecar；coordinator 继续读 result/artifact，公开 DTO 不变
            skillOutcome,
          },
        }
      },
      renderHints: {
        component: 'teaching-wrapup',
        sections: ['topicSummary', 'knowledgeSummary', 'practiceAdvice', 'learningEvaluation'],
        metrics: ['sessionLss', 'sessionKtl', 'sessionLf', 'confidence']
      },
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: AGENT_ID,
        agentName: '课后产出 Skill',
        agentType: 'evaluation',
        confidence: result.evaluation?.confidence || 0.6,
        generatedAt: new Date().toISOString(),
      }
    };
  } catch (error) {
    sessionWrapupAgentDefinition.stats.callCount++;
    sessionWrapupAgentDefinition.stats.successRate =
      (sessionWrapupAgentDefinition.stats.successRate * (sessionWrapupAgentDefinition.stats.callCount - 1))
      / sessionWrapupAgentDefinition.stats.callCount;

    return {
      success: false,
      userVisible: '课后产出生成失败，请稍后重试。',
      error: {
        code: 'SESSION_WRAPUP_FAILED',
        message: readWrapupErrorMessage(error, 'SessionWrapupAgent execution failed')
      },
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: AGENT_ID,
        agentName: '课后产出 Skill',
        agentType: 'evaluation',
        confidence: 0,
        generatedAt: new Date().toISOString(),
      }
    };
  } finally {
    const duration = Date.now() - startTime;
    sessionWrapupAgentDefinition.stats.avgLatency =
      (sessionWrapupAgentDefinition.stats.avgLatency * (sessionWrapupAgentDefinition.stats.callCount - 1) + duration)
      / sessionWrapupAgentDefinition.stats.callCount;
  }
}

export default sessionWrapupAgentHandler;

/* ──────────── 无据问题指控剥离（修复批 15-①，交流体验 §24.1 wrapup 归因偏差 agnes 形态） ────────────
 * 病历单形态（u01 批 14 critical）：wrapup 改进建议指控学员「需更主动地确认『唯一性约束』的
 * 适用边界」，但课内证据显示学习者已准确推断、教师已肯定——总结指控了**不存在的问题**，
 * 学员读到假批评（体验伤害）且记录被污染。
 * 判定（可复算，保守面）：整节课**零负证据**（无未通过/跳过的检查点行、无误解命中）时，
 * 改进建议/行动计划里带问题指控措辞（需注意/容易混淆/欠缺/薄弱/待加强…）的条目无据可挂
 * → 剥离该条（与算式剥离第二刀同形态：数组项剔除，契约形状不变）。有任何负证据的课不判
 * （问题指控可能合法）——保守漏判可接受，误删真实批评不可接受。
 */
const UNFOUNDED_PROBLEM_FRAME
  = /(需(要)?(更)?(注意|主动|确认|警惕|加强)|容易(混淆|误)|混淆|欠缺|不足|待加强|仍会|反复冒头|薄弱|易错|没(有)?(掌握|吃透|走稳)|卡(壳|在))/;

export function stripUnfoundedProblemAdvice(
  summary: SessionWrapupSummary,
  evidence: { checkpointHistory?: unknown; misconceptionConceptNames?: string[] },
): { summary: SessionWrapupSummary; stripped: string[] } {
  if (!summary || !Array.isArray((summary as { knowledgeItems?: unknown }).knowledgeItems)) {
    return { summary, stripped: [] };
  }
  const rows = Array.isArray(evidence?.checkpointHistory)
    ? (evidence.checkpointHistory as Array<Record<string, unknown>>)
    : [];
  const negatives = rows.filter((row) => row?.voided !== true && (row?.passed === false || row?.skipped === true));
  const hasLessonNegative = negatives.length > 0
    || (Array.isArray(evidence?.misconceptionConceptNames) && evidence.misconceptionConceptNames.length > 0);
  if (hasLessonNegative) return { summary, stripped: [] };

  const stripList = (items: unknown): { kept: unknown; removed: string[] } => {
    if (!Array.isArray(items)) return { kept: items, removed: [] };
    const kept: unknown[] = [];
    const removed: string[] = [];
    for (const item of items) {
      const text = String(item ?? '');
      if (text && UNFOUNDED_PROBLEM_FRAME.test(text)) removed.push(text.slice(0, 80));
      else kept.push(item);
    }
    return { kept, removed };
  };
  const stripped: string[] = [];
  let next: SessionWrapupSummary = summary;
  // ① evaluationHighlights.improvements：问题指控条剥离
  const highlights = summary.evaluationHighlights;
  if (highlights && Array.isArray((highlights as { improvements?: unknown }).improvements)) {
    const result = stripList((highlights as { improvements?: unknown }).improvements);
    if (result.removed.length > 0) {
      next = { ...next, evaluationHighlights: { ...highlights, improvements: result.kept as string[] } };
      stripped.push(...result.removed);
    }
  }
  // ② actionPlan：问题指控条剥离，但保底留 1 条（间隔迁移微挑战契约）
  if (Array.isArray(summary.actionPlan) && summary.actionPlan.length > 1) {
    const result = stripList(summary.actionPlan);
    if (result.removed.length > 0 && (result.kept as unknown[]).length >= 1) {
      next = { ...next, actionPlan: result.kept as string[] };
      stripped.push(...result.removed);
    }
  }
  if (stripped.length === 0) return { summary, stripped };
  return { summary: next, stripped };
}
