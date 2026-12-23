/**
 * Path Agent
 * 
 * 学习路径规划 + 动态重规划
 * 
 * 概念模型：
 * - 学习路径 (learning_path)：用户的一个学习目标，如"Python Excel自动化"
 * - 里程碑 (milestone)：关键学习阶段，如"Python基础"、"Excel操作"
 * - 子任务 (subtask)：每个里程碑下的具体任务
 */

import {
  AgentDefinition,
  AgentInput,
  AgentOutput,
  AgentContext,
  MilestoneOutput
} from '../../agents/protocol';
import { CallerInfo } from '../../gateway/api-gateway';
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { adaptToRuntimeEnvelope } from '../../services/prompt-lab/envelope-adapter';
import { assessPlanningSourceHonesty } from '../../services/learning/generation/stage-subtask-quality';
import { recordDegradation } from '../degradation-telemetry';
import { resolvePathTopologyPolicy } from '../../services/learning/path-topology-policy';
import type { PathTopology } from '../../services/learning/learning.types';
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
import {
  auditMilestoneRationales,
  isClarificationEnforceEnabled,
} from '../../services/learning/goal-clarification-contract';

import { logger } from '../../utils/logger';
import { assessMaterialRefCoverage } from '../../services/materials/material-ref-coverage.service';
import { normalizeMaterialRefs } from '../../services/materials/material-refs';
import type { PromptMaterial } from '../../services/materials/material-prompt-projection';
import { resolveSubjectScope, formatScopeForPrompt, measureScopeCoverage } from '../../services/learning/subject-scopes';
import type { SubjectScope } from '../../services/learning/subject-scopes';

const AGENT_ID = 'skill:path-planning';
const PATH_AGENT_MAX_TOKENS = 64000;

// File-as-Truth：从编译产物加载 systemPrompt，避免代码内嵌第二份 prompt 导致双源漂移
const PATH_PLANNING_PROMPT = loadPromptFile(AGENT_ID)?.systemPrompt || '';

import {
  normalizePromptString,
  readClarificationFromPathInput,
  readMilestonesForRationaleAudit,
  coercePathPlanningParsed,
  reportBudgetConservation,
  fillMissingMilestoneEstimatedHours,
  buildPathValidationRepairNotice,
  validateScopeBinding,
  buildPromptFriendlyNormalizedInput,
  resolvePathPromptMaterials,
  renderReplanSection,
  validatePathPlanningOutput,
  type PathOutput,
} from './path-planning.helpers';
export * from './path-planning.helpers';
import { assessStageDescriptionCopy } from './stage-copy-quality';

export const pathAgentDefinition: AgentDefinition = {
  id: 'skill:path-planning',
  name: '学习路径规划 Skill',
  version: '2.0.0',
  type: 'path',
  category: 'standard',
  description: '根据用户目标生成里程碑式学习路径，支持动态调整',
  
  capabilities: [
    'path-generation',
    'milestone-planning',
    'dynamic-replanning',
    'time-estimation'
  ],
  
  // 文档性元数据，不参与运行时分发/发布（语义见 agents/protocol.ts 的 AgentDefinition.subscribes）：
  // 全仓没有任何调度器读取 subscribes/publishes 做派发，两个字段都只是描述性说明。
  //
  // #208：但不要因此把两段写成同一回事——
  // - `subscribes` 的 5 个 `learning:*` 事件名在全仓**没有**任何 emit 点/消费者（纯描述性，勿据此排障）；
  // - `publishes` 的 3 个事件是**真实存在**的：本 skill 的生成/重规划/完成链路经 outbox 发出
  //   path:created（services/learning/generation/path-generation.core.ts）、
  //   path:adjusted（services/learning/replan/path-replan.service.ts 两处）、
  //   path:completed（services/learning/tasks/task-completion.service.ts）。
  //   旧注释笼统写成「全仓无对应 dispatch 调用点」，对 publishes 是假话，会误导排障。
  subscribes: [
    'learning:speed:change',
    'learning:focus:shift',
    'learning:fatigue:high',
    'learning:struggle',
    'learning:mastery'
  ],
  
  publishes: [
    'path:created',
    'path:adjusted',
    'path:completed'
  ],
  
  inputSchema: {
    type: 'object',
    properties: {
      type: { type: 'string' },
      goal: { type: 'string', description: '用户的真实学习目标' },
      currentLevel: { type: 'string', description: '用户当前水平' },
      timePerDay: { type: 'string', description: '每天可用时间' },
      metadata: {
        type: 'object',
        properties: {
          availableTime: { type: 'string' },
          deadline: { type: 'string' },
          deadlineText: { type: 'string' }
        }
      },
      // 新增：完整数据包
      structuredData: {
        type: 'object',
        description: 'GoalConversationAgent 梳理的结构化信息'
      },
      confirmedProposal: {
        type: 'object',
        description: '用户确认的方案轮廓'
      },
      conversationHistory: {
        type: 'array',
        description: '完整对话历史'
      }
    },
    required: ['type', 'goal']
  },
  
  outputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          summary: { type: 'string' },
          totalMilestones: { type: 'number' },
          estimatedHours: { type: 'number' },
          cognitiveCore: { type: 'object' },
          milestones: { type: 'array' }
        }
      }
    }
  },
  
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0
  }
};

interface ConversationMessage {
  role?: string;
  content?: string;
  [key: string]: unknown;
}

interface StageLike {
  title?: string;
  name?: string;
  [key: string]: unknown;
}

type KeyStage = string | StageLike;

interface ConfirmedProposalLike {
  learningDirection?: string | null;
  learning_direction?: string | null;
  firstDeliverable?: string | null;
  first_deliverable?: string | null;
  keyStages?: KeyStage[];
  key_stages?: KeyStage[];
  outOfScope?: string[];
  out_of_scope?: string[];
  [key: string]: unknown;
}

interface StructuredDataLike {
  learner?: {
    identity?: string;
    skill_level?: string;
    [key: string]: unknown;
  };
  end_user?: {
    pain_points?: string[];
    identity?: string;
    [key: string]: unknown;
  };
  learning_context?: {
    urgency?: string;
    motivation?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface PlanningHintsLike {
  milestoneRange?: unknown;
  [key: string]: unknown;
}

interface NormalizedInputLike {
  confirmedProposal?: ConfirmedProposalLike | null;
  successCriteria?: {
    observableResult?: string | null;
    acceptanceCheck?: string | null;
    [key: string]: unknown;
  } | null;
  planningHints?: PlanningHintsLike | null;
  pathTopologyHint?: unknown;
  schoolAnchor?: {
    examScope?: string | null;
    [key: string]: unknown;
  } | null;
  resources?: {
    materials?: unknown;
    [key: string]: unknown;
  } | null;
  learnerProfile?: {
    painPoints?: string[];
    currentBaseline?: {
      level?: string;
      [key: string]: unknown;
    } | null;
    targetDiscipline?: string;
    [key: string]: unknown;
  } | null;
  problemSpace?: {
    scenario?: string;
    currentPainPoint?: string;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

type ReplanLike = Record<string, unknown>;

interface PathMilestoneLike {
  title?: unknown;
  materialRefs?: unknown;
  [key: string]: unknown;
}

interface PathPlanningRawOutput {
  name: string;
  summary?: unknown;
  pathDeliverable?: unknown;
  totalMilestones?: number;
  estimatedHours?: unknown;
  estimatedWeeks?: unknown;
  cognitiveCore?: PathOutput['cognitiveCore'];
  cognitiveDesign?: PathOutput['cognitiveDesign'];
  topology?: unknown;
  milestones?: Array<MilestoneOutput & PathMilestoneLike>;
}

const PATH_TOPOLOGIES: readonly PathTopology[] = ['exploratory', 'builder', 'exam', 'diagnostic', 'subject'];
const TOPOLOGY_CONFIDENCE_MIN = 0.75;

interface PathTopologyJudgeInput {
  goal: string;
  subject?: string;
  context?: string;
  level?: string;
}

interface PathTopologyJudgeOutput {
  choice: string;
  confidence: number;
}

const pathTopologyJudge: JudgeDefinition<PathTopologyJudgeInput, PathTopologyJudgeOutput> = {
  id: 'path-planning-topology-decision',
  label: '路径拓扑分类',
  stage: 'path',
  description: '判定路径适用 diagnostic / subject / builder 拓扑形态。',
  policy: { timeoutMs: 8_000, failMode: 'open' },
  buildRequest(input: PathTopologyJudgeInput): DecisionRequest {
    const state = [
      `原始目标=${String(input.goal || '').slice(0, 400)}`,
      input.subject ? `学科主题=${input.subject}` : '',
      input.level ? `目标水平=${input.level}` : '',
      input.context ? `应用场景=${input.context.slice(0, 200)}` : '',
    ].filter(Boolean).join('\n');
    return {
      state,
      questions: {
        topology: {
          type: 'choice',
          question: '这个学习目标最符合哪一种路径拓扑类型？',
          criteria: {
            exploratory: '探索认知/建立视角/概念图谱型学习，无固定工程产物或考试大纲',
            builder: '动手构建/项目产出/实操交付型学习，以可运行作品或实操交付为终点',
            exam: '备考/考证/刷题提分型学习，有明确考纲与题型验收',
            diagnostic: '排障/复盘/解决具体卡点或真实问题型学习',
            subject: '完整学科体系/教材章节系统学习（非单点目标）',
          },
        },
      },
    };
  },
  parse(response: JudgeResponseLike): PathTopologyJudgeOutput {
    const ans = response.answers?.topology;
    return {
      choice: typeof ans?.choice === 'string' ? ans.choice : '',
      confidence: typeof ans?.confidence === 'number' && Number.isFinite(ans.confidence) ? ans.confidence : 0,
    };
  },
};

registerJudge(pathTopologyJudge);

/**
 * 可选决策模型前置拓扑分类（System One / 统一判定层）：
 * 在 path-planning 生成路径之前独立判定 topology（exploratory|builder|exam|diagnostic|subject），
 * 防止规划 LLM 随意自报 `subject` 以自我豁免交付物与核心概念复用契约。
 * 未启用、未配置、置信度 < 0.75 或异常一律返回 null，完全不影响原有规划链。
 */
export async function classifyPathTopologyByDecisionModel(
  input: PathTopologyJudgeInput,
  options: {
    timeoutMs?: number;
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions,
    ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  } = {},
): Promise<PathTopology | null> {
  const outcome = await runJudge<PathTopologyJudgeInput, PathTopologyJudgeOutput>(
    'path-planning-topology-decision',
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
        gate: 'path-planning-topology-decision',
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

  const { choice, confidence } = outcome.value;
  const valid = typeof choice === 'string' && (PATH_TOPOLOGIES as readonly string[]).includes(choice);
  if (!valid || confidence < TOPOLOGY_CONFIDENCE_MIN) {
    recordGateTelemetry({
      ...gateVerdict({
        gate: 'path-planning-topology-decision',
        action: 'pass',
        confidence,
        reason: valid ? 'below-confidence-threshold' : 'invalid-topology-choice',
      }),
      latencyMs: outcome.latencyMs,
    });
    return null;
  }

  recordGateTelemetry({
    ...gateVerdict({
      gate: 'path-planning-topology-decision',
      action: 'pass',
      confidence,
      reason: `topology:${choice}`,
    }),
    latencyMs: outcome.latencyMs,
  });
  return choice as PathTopology;
}

/**
 * Path Agent 处理函数
 */
export async function pathAgentHandler(
  input: AgentInput,
  context: AgentContext
): Promise<AgentOutput> {
  const startTime = Date.now();
  
  try {
    // 1. 分析用户目标
    const goalAnalysis = await analyzeGoal(input, context);
    
    // 2. 生成学习路径（包含里程碑）
    const path = await generatePath(input, context, goalAnalysis);
    
    // 注：path:created 事件由 durable outbox 承担（learning.service persistGeneratedPath），内存总线已退役

    return {
      success: true,
      userVisible: `学习路径已生成：${path.name}`,
      path,
      internal: {
        core: {
          stage: 'completed',
          confidence: goalAnalysis.confidence,
          isCompleted: true
        },
        ext: {
          path: {
            path,
            totalMilestones: path.milestones?.length || 0
          }
        },
        path,
        totalMilestones: path.milestones?.length || 0,
      },
      renderHints: {
        component: 'learning-path',
        totalMilestones: path.milestones?.length || 0,
      },
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: 'skill:path-planning',
        agentName: '学习路径规划 Skill',
        agentType: 'path',
        confidence: goalAnalysis.confidence,
        generatedAt: new Date().toISOString()
      }
    };
  } catch (error) {
    return {
      success: false,
      userVisible: '学习路径生成失败，请稍后重试',
      error: {
        code: 'PATH_AGENT_FAILED',
        message: error instanceof Error ? error.message : 'Unknown error'
      },
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: 'skill:path-planning',
        agentName: '学习路径规划 Skill',
        agentType: 'path',
        confidence: 0,
        generatedAt: new Date().toISOString()
      }
    };
  }
}

/**
 * 分析用户目标
 */
async function analyzeGoal(input: AgentInput, context: AgentContext): Promise<{
  subject: string;
  level: string;
  focus: string[];
  context: string;
  confidence: number;
  structuredData?: StructuredDataLike;
  confirmedProposal?: ConfirmedProposalLike;
  conversationHistory?: ConversationMessage[];
  scenario?: string;
  replan?: ReplanLike;
  normalizedInput?: NormalizedInputLike | null;
}> {
  const caller: CallerInfo = { agentId: 'path-agent', skillId: 'path-planning' };
   
  const structuredData = input.structuredData as StructuredDataLike | undefined;
  const confirmedProposal = input.confirmedProposal as ConfirmedProposalLike | undefined;
  const conversationHistory = (input.conversationHistory as ConversationMessage[] | undefined) || [];
  const replan = input.metadata?.replan as ReplanLike | undefined;
  const framingNormalizedInput = input.metadata?.normalizedInput && typeof input.metadata.normalizedInput === 'object'
    ? input.metadata.normalizedInput
    : null;
  const framingPainPoints = Array.isArray(framingNormalizedInput?.learnerProfile?.painPoints)
    ? framingNormalizedInput.learnerProfile.painPoints.filter(Boolean)
    : [];
  const framingContext = typeof framingNormalizedInput?.problemSpace?.scenario === 'string' && framingNormalizedInput.problemSpace.scenario.trim()
    ? framingNormalizedInput.problemSpace.scenario.trim()
    : (typeof framingNormalizedInput?.problemSpace?.currentPainPoint === 'string' && framingNormalizedInput.problemSpace.currentPainPoint.trim()
      ? framingNormalizedInput.problemSpace.currentPainPoint.trim()
      : '');
  const framingLevel = typeof framingNormalizedInput?.learnerProfile?.currentBaseline?.level === 'string' && framingNormalizedInput.learnerProfile.currentBaseline.level.trim()
    ? framingNormalizedInput.learnerProfile.currentBaseline.level.trim()
    : null;
  
  // 学科身份（2026-11-23 槽位拆分）：subject 是路径的学科身份，认 learnerProfile.targetDiscipline，
  // 不再用 input.goal 原文（实测上传手册案 subject 被写成「我有一份公司内部的产品手册…」）。
  const disciplineSubject = typeof framingNormalizedInput?.learnerProfile?.targetDiscipline === 'string'
    && framingNormalizedInput.learnerProfile.targetDiscipline.trim()
    ? framingNormalizedInput.learnerProfile.targetDiscipline.trim()
    : String(input.goal || '学习目标');

  if (structuredData) {
    logger.info('使用结构化数据', {
      learner: structuredData.learner,
      end_user: structuredData.end_user,
      context: structuredData.learning_context
    });
    
    let scenario = 'standard';
    if (structuredData.learner?.identity === '帮他人') {
      scenario = 'proxy_learning';
    } else if (structuredData.learning_context?.urgency === 'urgent') {
      scenario = 'urgent_learning';
    } else if (structuredData.learning_context?.motivation === 'interest') {
      scenario = 'interest_learning';
    }
    
    return {
      subject: disciplineSubject,
      level: framingLevel || structuredData.learner?.skill_level || input.currentLevel || 'beginner',
      focus: framingPainPoints.length > 0 ? framingPainPoints : (structuredData.end_user?.pain_points || []),
      context: framingContext || structuredData.end_user?.identity || '',
      confidence: 0.8,
      scenario,
      structuredData,
      confirmedProposal,
      conversationHistory,
      replan,
      normalizedInput: framingNormalizedInput,
    };
  }
  
  const userId = context?.userId || input?.metadata?.userId;
  // 无结构化数据时的确定性兜底分析（原 goal-analysis aux skill 已移除：
  // 主流程有 normalizedInput/structuredData 时不调用，fallback 输出也被 framing 覆盖，2026-08 去 LLM 化）
  void userId;
  const parsed = {
    subject: disciplineSubject,
    level: ['beginner', 'intermediate', 'advanced'].includes(input.currentLevel as string)
      ? input.currentLevel as string
      : 'beginner',
    focus: [] as string[],
    context: '',
    confidence: 0.5,
  };

  return {
    ...parsed,
    level: framingLevel || parsed.level,
    focus: framingPainPoints.length > 0 ? framingPainPoints : (Array.isArray(parsed.focus) ? parsed.focus : []),
    context: framingContext || parsed.context || '',
    confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.5,
    replan,
    normalizedInput: framingNormalizedInput,
  };
}

/**
 * 生成学习路径（里程碑模式）
 */
async function generatePath(
  input: AgentInput,
  context: AgentContext,
  analysis: { 
    subject: string; 
    level: string; 
    focus: string[]; 
    context: string; 
    confidence: number;
    scenario?: string;
    structuredData?: StructuredDataLike;
    confirmedProposal?: ConfirmedProposalLike;
    conversationHistory?: ConversationMessage[];
    replan?: ReplanLike;
    normalizedInput?: NormalizedInputLike | null;
  }
): Promise<PathOutput> {
  
  const confirmedProposal = analysis.confirmedProposal;
  const conversationHistory = analysis.conversationHistory;
  const replan = analysis.replan;
  const framingNormalizedInput = analysis.normalizedInput && typeof analysis.normalizedInput === 'object'
    ? analysis.normalizedInput
    : null;
  const framingConfirmedProposal = framingNormalizedInput?.confirmedProposal && typeof framingNormalizedInput.confirmedProposal === 'object'
    ? framingNormalizedInput.confirmedProposal
    : null;
  const confirmedLearningDirection = framingConfirmedProposal?.learningDirection
    || confirmedProposal?.learningDirection
    || confirmedProposal?.learning_direction
    || null;
  const confirmedFirstDeliverable = framingConfirmedProposal?.firstDeliverable
    || confirmedProposal?.firstDeliverable
    || confirmedProposal?.first_deliverable
    || null;
  const confirmedStages = Array.isArray(framingConfirmedProposal?.keyStages)
    ? framingConfirmedProposal.keyStages.filter(Boolean)
    : Array.isArray(confirmedProposal?.keyStages)
      ? confirmedProposal.keyStages.filter(Boolean)
      : Array.isArray(confirmedProposal?.key_stages)
        ? confirmedProposal.key_stages.filter(Boolean)
        : [];
  const confirmedOutOfScope = Array.isArray(framingConfirmedProposal?.outOfScope)
    ? framingConfirmedProposal.outOfScope.filter(Boolean)
    : Array.isArray(confirmedProposal?.outOfScope)
      ? confirmedProposal.outOfScope.filter(Boolean)
      : Array.isArray(confirmedProposal?.out_of_scope)
        ? confirmedProposal.out_of_scope.filter(Boolean)
        : [];
  const observableResult = framingNormalizedInput?.successCriteria?.observableResult || null;
  const acceptanceCheck = framingNormalizedInput?.successCriteria?.acceptanceCheck || null;
  // 2026-12-09 层权责收口：「上游定范围、中游出首版、进课动态调」。
  // 阶段数不再按上游静态区间硬校验——planningHints.milestoneRange（含 confirmedStages ±1 兜底）
  // 只作为给模型的软提示与复盘口径，validator 只把它写进 warnings。
  // 代码层唯一硬边界是全局 1..8（MILESTONE_COUNT_HARD_CAP），且超限也只告警不重调。
  // 这让 replan 动态重排（阶段数理应可增可减）不会被初始静态区间卡死。
  const framingMilestoneRange = framingNormalizedInput?.planningHints?.milestoneRange;
  const expectedMilestoneRange: [number, number] | null =
    Array.isArray(framingMilestoneRange)
    && framingMilestoneRange.length === 2
    && framingMilestoneRange.every((n: unknown) => Number.isInteger(n))
      ? [framingMilestoneRange[0] as number, framingMilestoneRange[1] as number]
      : (confirmedStages.length > 0
          // 旧数据/重规划兜底：围绕方向数给 ±1 的软提示区间（仅用于 warning 与提示词参考）。
          // 下限 1（2026-12-05）：单点概念的一站方案不该被兜底区间顶成两站。
          ? [Math.max(1, Math.min(8, confirmedStages.length - 1)), Math.max(1, Math.min(8, confirmedStages.length + 1))]
          : null);
  // targetMilestones 同样只是内部软建议，不再作为精确数量契约（validator 已降级为 warning）。
  const forcedMilestones: number | null = null;
  const expectedMilestones: number | null = forcedMilestones;
  const promptFriendlySceneFraming = buildPromptFriendlyNormalizedInput(framingNormalizedInput);

  // 学习范围：叙事里没有「该学什么」，这里按考试范围/学科文本解析出权威清单。
  // 命中不了就返回 null，行为与旧版一致（绝不拿错的清单去逼模型）。
  const inputNormalizedInput = input.metadata?.normalizedInput as NormalizedInputLike | undefined;
  const learningScope: SubjectScope | null = resolveSubjectScope(
    inputNormalizedInput?.schoolAnchor?.examScope,
    analysis.subject,
    analysis.context,
    input.goal,
  );
  const scopeSection = learningScope ? String.fromCharCode(10, 10) + formatScopeForPrompt(learningScope) + String.fromCharCode(10) : '';
  logger.info('[path-planning] 学习范围', { scope: learningScope ? learningScope.name : null, scopeChars: scopeSection.length, examScope: inputNormalizedInput?.schoolAnchor?.examScope ?? null, subject: analysis.subject ?? null, goal: String(input.goal || '').slice(0, 40) });

  const explicitTopologyHint = framingNormalizedInput?.pathTopologyHint;
  const decisionTopologyHint = !explicitTopologyHint
    ? await classifyPathTopologyByDecisionModel({
        goal: input.goal ?? '',
        subject: analysis.subject,
        context: analysis.context,
        level: analysis.level,
      })
    : null;

  const userPayload = `原始学习目标：${input.goal}
学习主题：${analysis.subject}
目标水平：${analysis.level}
${analysis.context ? `具体应用场景：${analysis.context}` : ''}
${analysis.focus.length > 0 ? `学习重点：${analysis.focus.join('、')}` : ''}

${confirmedProposal || framingConfirmedProposal ? `用户确认的方案轮廓：
- 学习方向：${confirmedLearningDirection || '--'}
- 首个产出：${confirmedFirstDeliverable || '--'}
- 关键阶段：${confirmedStages.join('、') || '--'}
- 暂不纳入范围：${confirmedOutOfScope.join('、') || '--'}

【重要】请基于用户确认的方案轮廓设计路径阶段，保持方向一致。` : ''}

${promptFriendlySceneFraming ? `路径前置清洗结果（高优先级参考输入）：
${JSON.stringify(promptFriendlySceneFraming, null, 2)}

【重要】如果提供了这份清洗结果，请把它视为上游已整理好的正式输入：
- 优先依据其中的 normalizedInput.problemSpace.realProblem、normalizedInput.successCriteria、normalizedInput.confirmedProposal 设计路径
- 第一阶段必须直接服务于 normalizedInput.confirmedProposal.firstDeliverable（若存在）
- 不要把 confirmedProposal.keyStages 直接抄成 coreConcept；keyStages 是阶段提示，不是隐藏概念名称。
- 每个 milestone 的 rationale 必须逐条引用 normalizedInput.clarification 的 core/baseline/stopping/constraints；最后一个 milestone 的 rationale.serves 必须是 stopping，evidence 对上 stopping.statement（subject 拓扑除外）。` : ''}

${conversationHistory && conversationHistory.length > 0 ? `
完整对话历史（用于验证关键信息）：
${conversationHistory.map((m: ConversationMessage) => `${m.role}: ${m.content}`).join('\n')}

【重要】如果对某些信息不确定（如学习者身份），请查看对话历史验证。` : ''}

${replan ? renderReplanSection(replan) : ''}

【强制要求】以下所有生成内容必须紧密围绕"${analysis.subject}"这个学科对象展开：
- 路径名称必须包含"${analysis.subject}"的核心主题关键词（提取 2-6 字即可），不得使用通用模板名称
- 每个里程碑的标题必须体现"${analysis.subject}"的具体学科阶段
- 应用背景/迁移场景（applicationContext、scenario，如「学习类 AI 讲解优化」「门店排班」）只用于例子、任务场景与迁移设计，**不得写进 milestone 标题，也不得替代学科主语**；学习时段/地点（停车午休、睡前、周末）只允许出现在 summary，禁止作为 milestone 标题前缀
- 禁止使用电商、音乐 App、房价预测、鸢尾花、泰坦尼克号等通用示例，全部替换为"${analysis.subject}"相关场景${scopeSection}

重要要求：
1. 所有里程碑标题、描述、goal 都要具体化到"${analysis.subject}"的学科内容，不要使用泛泛的通用描述

（名称口径不在此处复述：**唯一源是系统提示里的"路径名称"规则**（结果/场景名、禁交付口径水平词）。
此处曾硬编码一份"核心主题/技能 + 水平词、beginner 必须写入门/基础/从零开始"的规则，
与 core.yaml 构成双源且方向相反——payload 在 system prompt 之后，实际压过了 yaml，
导致 75% 路径名仍带"入门"（2026-09-21 实测）。已删除，避免第二份真理。）

生成前自检（必须满足）：
1. 不要把里程碑写成“内容呈现/课程交互/学习路径展示/个人数据面板”这类功能分组；如果阶段标题像功能目录，必须重组为认知递进阶段。
2. 不要输出 subtasks、tasks、acceptanceCriteria、第一周计划、执行次数或作业清单；这些由后续 path-task-design 生成。
3. 如果 ${confirmedFirstDeliverable ? `首个交付物是“${confirmedFirstDeliverable}”` : '存在首个交付物'}，第一阶段 goal 必须直接服务于它。
4. ${observableResult ? `可观察结果是“${observableResult}”，所有里程碑 goal 都必须通向它。` : '如果没有明确的可观察结果，就把首个交付物当作早期阶段目标锚点。'}
5. ${acceptanceCheck ? `验收检查要求：${acceptanceCheck}` : 'goal 必须是用户自己可以判断“是否达成”的阶段结果，但不要下钻到 task 级验收。'}
6. coreConcepts 必须先表达底层认知关系，再用于绑定里程碑；如果概念名仍像功能名、页面名、模块名、栏目名或任务动作句，必须继续抽象。`;

  const userId = context?.userId || input?.metadata?.userId;
  const systemPromptOverride = context.metadata?.pathAgentSystemPromptOverride as string | undefined;
  // 资料（投影后）：既用于提示词，也用于 materialRefs 的**逐字核对**与覆盖度观测。
  // 必须与 promptFriendlySceneFraming 用同一投影档位：专题包 12 份，其余 3 份。
  const promptMaterials = resolvePathPromptMaterials(framingNormalizedInput);
  // 引用覆盖度的相关性闸门用“路径诉求”而不是模型输出：资料是否该被引用，取决于目标
  // 与资料本身的相关性；模型若跑题，不应该反过来为无关资料补引用。
  const materialRelevanceText = [
    String(input?.goal || ''),
    confirmedLearningDirection,
    confirmedFirstDeliverable,
    observableResult,
    acceptanceCheck,
    ...confirmedStages.map((stage: KeyStage) => (
      typeof stage === 'string' ? stage : stage?.title || stage?.name || ''
    )),
  ].filter(Boolean).join(' ');
  const materialCoverageNodes = (milestones: PathMilestoneLike[]) => milestones.map((milestone: PathMilestoneLike, index: number) => ({
    label: `里程碑 ${index + 1}「${normalizePromptString(milestone?.title) || '未命名'}」`,
    refs: milestone?.materialRefs,
  }));
    const result = await callPrompt<AgentInput, PathOutput>({
    agentId: 'skill:path-planning',
    defaultSystemPrompt: PATH_PLANNING_PROMPT,
    requireActivePrompt: true,
    caller: { agentId: 'path-agent', skillId: 'path-planning' },
        buildUserPayload: () => decisionTopologyHint
          ? `${userPayload}\n\n【前置拓扑判定参考】独立判定建议 topology="${decisionTopologyHint}"；如无充分反证请优先采用，不要随意改报 subject 以豁免交付物与核心概念复用约束。`
          : userPayload,
    normalizeOutput: (rawPathData) => {
      const pathData = rawPathData as PathPlanningRawOutput;
      // estimatedHours 合法性收敛：非有限/负值/超合理上限 → 置 null（让下游 0 兜底）。
      // 保留 1 位小数：骨架期总学时是各阶段学时之和，此前取整会把 0.4h 的课标成 1h。
      const clampHours = (v: unknown): number | null => {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0 || n > 10000) return null;
        return Math.round(n * 10) / 10;
      };
      const clampWeeks = (v: unknown): number | null => {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0 || n > 104) return null;
        return n;
      };
      const estimatedWeeks = clampWeeks(pathData.estimatedWeeks);
      // 学时对账（只读，2026-12-05 起不再守恒改写）：路径总学时 = 模型各阶段学时之和。
      // 此前这里按 [0.6, 1.8]×目标学时等比放大/压缩并按结构容量钳制，实测留下过 0.17× 的
      // 扭曲（内容原样、标签被硬压）。学时是展示用粗估，不参与阶段数/课数/任务编排；
      // 参考预算只进对账报告（budgetConservation）供复盘。
      const hints = inputNormalizedInput?.planningHints || null;
      // 模型偶尔只给顶层 estimatedHours、漏写每阶段 estimatedHours；先用顶层粗估补齐，
      // 否则 stage-enrichment 会按已生成阶段的任务分钟回写，路径总学时被压成 0.8h 之类。
      if (Array.isArray(pathData.milestones)) {
        pathData.milestones = fillMissingMilestoneEstimatedHours(pathData.milestones, pathData.estimatedHours) as typeof pathData.milestones;
      }
      const conservation = reportBudgetConservation(pathData.milestones, hints);
      const estimatedHours = conservation.totalAfter > 0
        ? Math.round(conservation.totalAfter * 10) / 10
        : clampHours(pathData.estimatedHours);
      // 里程碑级 materialRefs 覆盖度（只观测）：路径层的任务引用由 path-task-design 产出，
      // 这里零引用不等于整条路径没有资料引用，故不告警、不触发重试。
      if (promptMaterials?.length) {
        const milestones = Array.isArray(pathData.milestones) ? pathData.milestones : [];
        const coverage = assessMaterialRefCoverage({
          materials: promptMaterials,
          nodes: materialCoverageNodes(milestones),
          text: materialRelevanceText,
          scope: 'PATH',
        });
        logger.info('[path-planning] 里程碑 materialRefs 覆盖度', {
          userId,
          materials: promptMaterials.length,
          milestones: milestones.length,
          relevant: coverage.relevant,
          covered: coverage.covered,
        });
      }
      return {
        id: `path_${Date.now()}`,
        name: pathData.name,
        summary: typeof pathData.summary === 'string' ? pathData.summary : undefined,
        // 路径级总成果（2026-11-25）：白名单归一必须显式透传——raw 输出里有、这里漏带，
        // 前端就永远只能回退到提案期的近端 firstDeliverable（经济只写第一阶段、高数漏中间阶段）。
        pathDeliverable: typeof pathData.pathDeliverable === 'string' && pathData.pathDeliverable.trim()
          ? pathData.pathDeliverable.trim()
          : undefined,
        subject: analysis.subject,
        totalMilestones: pathData.totalMilestones,
        estimatedHours,
        estimatedWeeks,
        cognitiveCore: pathData.cognitiveCore || pathData.cognitiveDesign,
        cognitiveDesign: pathData.cognitiveDesign || pathData.cognitiveCore,
        // 路径拓扑（2026-11-18）：白名单归一必须透传，否则模型输出会被剥掉、前端永远拿不到徽标，
        // path-task-design 也拿不到拓扑形态。缺失时留 null，由编排层回退定帧 hint。
        topology: pathData.topology || null,
        // 学时对账报告随输出透传，最终落 aiPromptTemplate._generation.budgetConservation。
        // 放在输出顶层而非 _debug：_debug 由调用方覆写（rawModelOutput/extractedJson），会被冲掉。
        budgetConservation: conservation.report,
        // materialRefs 在**这里**做逐字核对（normalizeOutput 拿得到 input 侧的投影资料）：
        // coerce 只影响契约校验，真正落库的是本函数的产物。
        milestones: (Array.isArray(pathData.milestones) ? pathData.milestones : []).map((milestone) => {
          if (!milestone || typeof milestone !== 'object') return milestone;
          const refs = normalizeMaterialRefs(milestone.materialRefs, promptMaterials);
          const next = { ...milestone };
          if (refs.length) next.materialRefs = refs;
          else delete next.materialRefs;
          return next;
        }),
        _debug: {
          rawModelOutput: '',
          extractedJson: '',
        }
      };
    },
    coerceParsedForContract: (parsed: unknown) => coercePathPlanningParsed(parsed, promptMaterials),
    validateParsedOutput: (parsed) => {
      const parsedRecord = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
      const base = validatePathPlanningOutput(parsed, expectedMilestones, expectedMilestoneRange, forcedMilestones);
      // 阶段数软提示（2026-12-09）：上游 milestoneRange / targetMilestones 已降级为 warning，
      // 这里把它记进日志供复盘——不消费掉等于白算，评审也就看不到「模型偏离了上游体量预期」。
      if (base.valid && Array.isArray(base.warnings) && base.warnings.length) {
        logger.info('[path-planning] 阶段数软提示（不重调）', {
          warnings: base.warnings,
          milestones: Array.isArray(parsedRecord.milestones) ? parsedRecord.milestones.length : 0,
          hint: expectedMilestoneRange,
          triggerSource: (input.metadata?.replan as ReplanLike | undefined)?.triggerSource ?? null,
        });
      }
      if (!base.valid) return base;
      // 离线评测要单独看 prompt 质量，不能被代码层的范围门挡住（正常运行时不受影响）
      if (process.env.PATH_EVAL_BYPASS_GATES === '1') return base;
      // Phase 3：有澄清契约时，rationale 缺失直接作为校验失败 → 带反馈重试一次。
      const clarification = readClarificationFromPathInput(input);
      if (clarification && isClarificationEnforceEnabled()) {
        const audit = auditMilestoneRationales(readMilestonesForRationaleAudit(parsed), clarification, {
          // 拓扑策略：没有单一收口作品的拓扑（教材/多单元）不强制末阶段 serves=stopping。
          requireStopping: resolvePathTopologyPolicy(parsedRecord.topology).requiresStoppingRationale,
        });
        if (!audit.ok) {
          return {
            valid: false,
            failureReason: `CLARIFICATION_RATIONALE_NOT_SATISFIED: ${audit.reasons.join('；')}`,
          };
        }
      }
      const scoped = validateScopeBinding(parsed, learningScope, { blocking: false });
      if ('flagged' in scoped && scoped.flagged) {
        logger.warn('[path-planning] 范围绑定观测（flagged-only，不重调、不阻断）', {
          failureReason: scoped.failureReason,
          milestones: Array.isArray(parsedRecord.milestones) ? parsedRecord.milestones.length : 0,
        });
        recordDegradation({
          source: 'skills/path-planning',
          faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
          severity: 'P3_NOTICE',
          impactedDimensions: ['path.scopeBinding'],
          mitigationApplied: 'flagged-only',
          rootCauseMessage: scoped.failureReason,
        });
      }
      // 范围绑定只作观测，不阻断生成（2026-12-19 非学科 builder 误杀实证）；保留阶段数软提示。
      return Array.isArray(base.warnings) && base.warnings.length
        ? { ...base, warnings: base.warnings }
        : base;
    },
    // 来源诚实（2026-11-12）：无材料时 summary/milestone 不得宣称「真实/公开记录」——
    // goal 层的口头承诺（「都是公开日志能查到的」）不得被抄进路径合同当事实。
    // 2026-12-07：这是中文词表判语义，命中后不再触发整条路径重生成（一次重调 64k），
    // 只落遥测供离线评审；文案纠正交给提示词与 eval 的 SOFT 判定。
    softValidateParsedOutput: (parsed: unknown) => {
      const plan = ((parsed as { path?: unknown } | null | undefined)?.path || parsed || {}) as { summary?: unknown; milestones?: unknown };
      const honesty = assessPlanningSourceHonesty(
        {
          summary: typeof plan.summary === 'string' ? plan.summary : undefined,
          milestones: Array.isArray(plan.milestones) ? plan.milestones : [],
        },
        { hasMaterials: (promptMaterials?.length ?? 0) > 0 },
      );
      if (!honesty.valid) {
        logger.warn('[path-planning] 来源诚实观测（flagged-only，不重调）', {
          violations: honesty.violations,
        });
        recordDegradation({
          source: 'skills/path-planning',
          faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
          severity: 'P3_NOTICE',
          impactedDimensions: ['path.sourceHonesty'],
          mitigationApplied: 'flagged-only',
          rootCauseMessage: [honesty.failureReason, ...(honesty.violations || [])].filter(Boolean).join(' | ').slice(0, 300),
        });
      }
      // R15：阶段 2/3/4 的 description 反复套同一句「回到/沿着…主线」模板。
      // 确定性检测只触发一次带反馈的重写（softValidate 语义：最后一次仍命中按当前输出继续，
      // 不阻断整条路径生成）；不在这里改文案，避免伪造内容或删掉阶段递进逻辑。
      const stageCopy = assessStageDescriptionCopy(plan.milestones);
      if (!stageCopy.valid) {
        logger.warn('[path-planning] 阶段简介模板重复（触发一次带反馈重写）', {
          failureReason: stageCopy.failureReason,
          issues: stageCopy.issues,
        });
        return {
          valid: false as const,
          failureReason: stageCopy.failureReason,
          violations: stageCopy.issues.map((issue) => `${issue.code}: stages=${issue.stageNumbers.join(',')}; sample=${issue.sample}`),
        };
      }
      return { valid: true as const };
    },
    mapEnvelope: (output, _input, runtimeContract) => adaptToRuntimeEnvelope({
      contract: runtimeContract,
      artifact: output,
      phase: 'core-path-generated',
      status: 'succeeded',
      isTerminal: true,
      nextAction: null,
      nextState: null,
    }),
    retryStrategy: {
      maxAttempts: 2,
      onValidationFail: ({ failureReason }) => `${buildPathValidationRepairNotice(failureReason)}`
        + (failureReason.includes('SCOPE_UNBOUND') && learningScope ? String.fromCharCode(10) + formatScopeForPrompt(learningScope) + String.fromCharCode(10) : '')
        + (failureReason.includes('CLARIFICATION_RATIONALE_NOT_SATISFIED')
          ? String.fromCharCode(10) + '每个 milestone 必须补 rationale：'
            + '{ "serves": "core|baseline|stopping|constraint", "evidence": "引用澄清契约的哪一条", "assumes": "可选" }；'
            + '最后一个 milestone 的 rationale.serves 必须是 stopping，且 evidence 要对上 stopping.statement（subject 拓扑除外）。'
            + '缺 rationale 或终点不服务 stopping（非 subject 拓扑）会被拒绝落库。' + String.fromCharCode(10)
          : '')
        + `上次失败原因：${failureReason}`,
    },
  }, input, { userId, ...(systemPromptOverride ? { systemPromptOverride } : {}) });

  if (!result.success || !result.output) {
    throw new Error(result.error?.message || 'PATH_AGENT_OUTPUT_INVALID');
  }

  return {
    ...result.output,
    runtimeEnvelope: result.runtimeEnvelope,
    _debug: {
      rawModelOutput: result.debug.rawModelOutput,
      extractedJson: result.debug.extractedJson || undefined,
    }
  };
}

export default pathAgentHandler;
