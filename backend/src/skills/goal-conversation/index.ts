import { logger } from '../../utils/logger';
import { reconcileGoalConversationOutput } from './output-consistency';
import { agentConfigService } from '../../services/agents/agent-config.service';
import { mergeStateDelta } from './delta-merge';
import { coerceGoalContractParsed } from './contract-coerce';
import {
  getSupplementTextForAgent,
  isPromptSupplementEnabled,
} from '../../services/prompt-composer';
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import type { PromptCallSpec } from '../../composers/types';
import {
  AgentContext,
  AgentDefinition,
  AgentInput,
  AgentOutput
} from '../../agents/protocol';
import {
  extractStructuredPayload,
  type GoalStructuredFailureType,
  type StructuredParseResult,
  validateGoalConversationStructuredOutput
} from './structured-validator';
import { fenceUntrustedValue } from '../../services/ai-teaching/input-fence';

// File-as-Truth：从编译产物加载 systemPrompt，避免代码内嵌第二份 prompt 导致双源漂移
const GOAL_CONVERSATION_PROMPT = loadPromptFile('skill:goal-conversation')?.systemPrompt || '';

import {
  buildDefaultRuntimeContract,
  type RuntimeContract,
} from '../../services/prompt-lab/runtime-contract';
import {
  adaptGoalConversationEnvelope,
  type RuntimeEnvelope,
} from '../../services/prompt-lab/envelope-adapter';

export interface QuickReply {
  text: string;
  icon?: string;
}

export type GoalUnderstanding = Record<string, unknown>;
export type GoalCollectedState = Record<string, unknown>;
export type GoalStructuredData = Record<string, unknown>;
export type GoalConfirmedProposal = Record<string, unknown>;
export type GoalConfidenceScores = Record<string, unknown>;
export type GoalMotivationSignal = Record<string, unknown>;
export type GoalMiFrames = Record<string, unknown>;
export type GoalClarification = Record<string, unknown>;

export interface GoalLearningPath {
  id?: string;
  status?: string;
  [key: string]: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function thrownErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

function previousUnderstandingConfidence(value: GoalUnderstanding | null | undefined): number | undefined {
  const confidence = value?.confidence;
  return typeof confidence === 'number' ? confidence : undefined;
}

export interface GoalConversationInternal {
  core: {
    conversationId?: string | null;
    stage: 'understanding' | 'proposing' | 'ready' | 'completed';
    confidence: number;
    isCompleted: boolean;
    learningPath?: GoalLearningPath | null;
  };
  ext: {
    goalConversation: {
      understanding: GoalUnderstanding;
      nextQuestions: string[];
      quickReplies?: QuickReply[];
      collected: GoalCollectedState;
      structuredData?: GoalStructuredData | null;
      confirmedProposal?: GoalConfirmedProposal | null;
      confidenceScores?: GoalConfidenceScores | null;
      /** 动机信号（跨轮累积，hidden，仅供对话节奏参考） */
      motivationSignal?: GoalMotivationSignal | null;
      /** 动机 Schema 帧（跨轮累积，hidden，仅供对话节奏参考） */
      miFrames?: GoalMiFrames | null;
      /**
       * 澄清契约（2026-11-20 Phase 2/3）：模型对本轮“核心问题/基线/停机条件/
       * 未知项”的自述；服务端据此拦截缺口未闭合的提案（GOAL_CLARIFICATION_ENFORCE=0 回滚）。
       */
      clarification?: GoalClarification | null;
      /** 模型判断本轮该 ask / propose / close；门控在缺口未闭合时统一改写为 ask */
      nextAction?: 'ask' | 'propose' | 'close';
      /** 草稿动作：keep/缺席=不变，update=按本轮刷新，clear=显式清空并退回 understanding */
      proposalAction?: 'keep' | 'update' | 'clear';
    };
  };
}

/**
 * #132 兜底：promptResult.output 理论上恒由 normalizeOutput 产出（必带 internal），
 * 但执行日志里实测 48 次 internal 为 undefined（另一条 success/降级产物直通了输出）。
 * renderHints/metadata 不能因为缺 internal 再抛一次 internal 错。
 */
export function goalInternalQuickReplies(internal: GoalConversationInternal | null | undefined): QuickReply[] {
  const quickReplies = internal?.ext?.goalConversation?.quickReplies;
  return Array.isArray(quickReplies) ? quickReplies : [];
}

export function goalInternalConfidence(internal: GoalConversationInternal | null | undefined): number {
  const confidence = internal?.core?.confidence;
  return typeof confidence === 'number' && Number.isFinite(confidence) ? confidence : 0.2;
}

export interface GoalConversationAgentResult {
  userVisible: string;
  internal: GoalConversationInternal;
  /** 统一运行契约 envelope（C2 试点，不替换 agent-output-v1） */
  runtimeEnvelope?: RuntimeEnvelope;
  /** Delta 试验（§5.4）量测：漏报率观测数据 */
  deltaStats?: {
    mode: true;
    /** 模型本轮实际产出的 understanding 键数 */
    emittedUnderstandingKeys: number;
    /** 合并后完整 understanding 键数 */
    mergedUnderstandingKeys: number;
    /** 本轮 understanding 增量为空（漏报候选信号） */
    emptyDelta: boolean;
    /** 本轮是否产出了 state 对象 */
    stateEmitted: boolean;
  };
  debug?: {
    attemptCount?: number;
    actualRetryCount?: number;
    formatFailureCount?: number;
    parseMode: StructuredParseResult['parseMode'];
    failureType?: GoalStructuredFailureType;
    violations?: string[];
    observationMode?: boolean;
    promptVersion?: number;
    requestMessages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    attempts?: Array<{
      attemptIndex: number;
      parseMode: StructuredParseResult['parseMode'];
      structuredOutputValid: boolean;
      failureType?: GoalStructuredFailureType;
      violations?: string[];
      rawContent: string;
    }>;
    structuredOutputValid?: boolean;
  };
}


export interface StageControlOptions {
  latestUserInput?: string;
  previousStage?: 'understanding' | 'proposing' | 'ready' | 'completed' | string;
  previousConfidence?: number;
  confirmProposal?: boolean;
  /** 上一轮完整状态快照（含跨轮累积字段 motivationSignal/miFrames） */
  previousState?: GoalConversationStateSnapshot;
}

export interface GoalConversationStateSnapshot {
  stage?: 'understanding' | 'proposing' | 'ready' | 'completed' | string;
  confidence?: number;
  understanding?: GoalUnderstanding;
  collected?: GoalCollectedState;
  structuredData?: GoalStructuredData | null;
  confirmedProposal?: GoalConfirmedProposal | null;
  confidenceScores?: GoalConfidenceScores | null;
  /** 动机信号与动机帧（跨轮累积，hidden） */
  motivationSignal?: GoalMotivationSignal | null;
  miFrames?: GoalMiFrames | null;
}

interface RetryAttemptInfo {
  attemptIndex: number;
  parseMode: StructuredParseResult['parseMode'];
  structuredOutputValid: boolean;
  failureType: GoalStructuredFailureType;
  violations: string[];
  rawContent: string;
}

/**
 * 开放专题包边界（collectedData.topicScope 快照）：Goal 提示词只需要 title/audience/exclude 三项；
 * id/slug/include 保留在类型里以便直接接住 service 层传入的完整 TopicScopeDeclaration，
 * 但 buildGoalConversationUserPayload 只投影前三项，不把 include 当阶段清单。
 */
export interface GoalTopicScopeContext {
  id?: string;
  slug?: string;
  title?: string;
  audience?: string | null;
  include?: string[];
  exclude?: string[];
}

interface GoalPromptInput {
  goal: string;
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  previousState?: GoalConversationStateSnapshot;
  previousUnderstanding?: GoalUnderstanding;
  previousStage?: string;
  confirmProposal?: boolean;
  /** 字段路由 supplement 纯文本（user 前缀注入，system 纯静态） */
  supplementText?: string | null;
  /** 用户已上传资料清单（仅元信息；无上传时不传 → payload 不出现该键，行为不变） */
  uploadedMaterials?: GoalUploadedMaterialSummary[] | null;
  /** 开放专题包边界（无专题时不传 → payload 不出现该键，行为不变） */
  topicScope?: GoalTopicScopeContext | null;
  /** 大规模专题包 L0 全景地图（>8 份时注入；小包/普通会话不出现该键） */
  topicAtlas?: unknown;
}

/**
 * 用户已上传资料的**元信息 + 理解摘要**（不含正文全文）。
 *
 * 设计口径（2026-09-22「附件是主线」+ 2026-09-24「Document Summary Index 摘要层」）：
 * 正文消费点在路径生成（附件打包）与教学按章节取回；goal 对话消费 brief
 * （path-material-brief 惰性生成一次、持久化复用）——知道「这份资料是什么/讲什么/怎么切分」
 * 才能聊得好（澄清全面学 vs 重点学）；brief 未就绪时降级为 headings 元信息。
 */
export interface GoalUploadedMaterialSummary {
  /** 用户原始文件名。 */
  name: string;
  ext: string;
  format: string;
  /** 抽取后正文字符数。 */
  charCount: number;
  /** 结构化小标题数（唯一标题总数，感知文档规模）。 */
  headingCount: number;
  /** 降级目录（brief 未就绪时使用，≤6 个标题）。 */
  headings: string[];
  /** 本次路径主线（后端按目标相关性选出的前 3 份）；false=资料库里的补充资料。 */
  selectedForPath?: boolean;
  /** 资料库总份数（可能大于本清单条数）。 */
  libraryTotal?: number;
  /** 未列进本清单的资料份数；>0 时模型不应声称看完全部资料。 */
  libraryOmitted?: number;
  /** 资料理解摘要（path-material-brief；未生成/生成失败为 null → 降级 headings）。 */
  brief: {
    docType: string | null;
    subject: string | null;
    audience: string | null;
    /** 全文浓缩概括（≤200 字）。 */
    overview: string | null;
    /** 文档组织维度（≤4 条）。 */
    naturalDivisions: string[];
    /** 目录（≤12 条，title 照抄原文）。 */
    toc: Array<{ title: string; gist: string }>;
  } | null;
}

/** 资料清单纪律注记：随清单一起注入 user payload（system prompt 纯静态，不进 prompt 治理管线）。 */
const UPLOADED_MATERIALS_NOTE =
  'uploadedMaterials 字段是用户显式挂载的资料清单及其理解摘要（brief）：已收到，路径生成只会使用这里挂载的资料（挂载的每一份都进路径主线）。'
  + 'selectedForPath=true 表示该份已进入路径主线。'
  + '若 libraryOmitted>0，说明资料库还有未挂载的资料，路径不会使用它们；用户想让某份资料进路径时，请提示在对话输入框回形针处挂载。'
  + '你可基于 brief 的 subject/overview 与用户确认覆盖范围（「整份都学」还是「只看某一类场景」）；'
  + 'naturalDivisions/toc 只用于和用户确认范围，不得按目录逐章拆知识点（拆课是下游 path 的职责）。'
  + '除摘要所载信息外，正文细节你尚未读取——禁止假装读过或凭记忆引用正文细节；'
  + '这些资料无需在 needsMaterial 中重复声明（下游会直接使用挂载文件）。';

export function buildGoalConversationUserPayload(input: {
  userInput: string;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
  previousState?: GoalConversationStateSnapshot;
  previousUnderstanding?: GoalUnderstanding;
  previousStage?: string;
  /** 字段路由 supplement 纯文本（KV 前缀缓存友好化：注入 user 前缀，system 保持纯静态；30s 粒度） */
  supplementText?: string | null;
  /** 已上传资料清单（仅元信息；缺省/空数组 → payload 不出现该键，冷启动行为不变） */
  uploadedMaterials?: GoalUploadedMaterialSummary[] | null;
  /**
   * 开放专题包边界（2026-12-07）：从专题入口进入时的声明快照。
   * 出现即表示「学习方向已由运营预设」，澄清只需对齐起点与节奏，不再泛问学多深/学什么。
   */
  topicScope?: GoalTopicScopeContext | null;
  /** 大规模专题包 L0 全景地图（>8 份时注入；小包/普通会话不出现该键） */
  topicAtlas?: unknown;
}): string {
  const statePayload = input.previousState
    ? input.previousState
    : input.previousUnderstanding
      ? {
          stage: input.previousStage || 'understanding',
          confidence: input.previousUnderstanding?.confidence || 0,
          understanding: input.previousUnderstanding
        }
      : {
          stage: input.previousStage || 'understanding',
          confidence: 0,
          understanding: {}
        };

  const conversationContext = (input.conversationHistory || []).map((item) => ({
    role: item.role,
    text: item.content
  }));

  // 键序按"稳定→动态"（KV 前缀缓存）：task 常量前置（跨轮/跨用户稳定），
  // 动态块（state 全量快照 / 当轮输入 / 增长历史）后置，最大化 user 内前缀命中。
  // uploadedMaterials 会话内基本稳定，紧跟 task 之后；无上传时键不出现（JSON.stringify 忽略空展开）。
  const materialsBlock = input.uploadedMaterials?.length
    ? {
        uploadedMaterialsNote: UPLOADED_MATERIALS_NOTE,
        uploadedMaterials: input.uploadedMaterials.map((material) => ({
          name: material.name,
          format: material.format,
          ext: material.ext,
          charCount: material.charCount,
          headingCount: material.headingCount,
          selectedForPath: material.selectedForPath === true,
          ...(material.libraryTotal !== undefined
            ? { libraryTotal: material.libraryTotal, libraryOmitted: material.libraryOmitted ?? 0 }
            : {}),
          // brief 就绪：带理解摘要（目录截 12 条）；未就绪：降级 headings 元信息
          ...(material.brief
            ? {
                docType: material.brief.docType,
                subject: material.brief.subject,
                audience: material.brief.audience,
                overview: material.brief.overview,
                naturalDivisions: material.brief.naturalDivisions,
                toc: material.brief.toc.slice(0, 12),
              }
            : { headings: material.headings }),
        })),
      }
    : {};

  // T7-01 / D-03：goal 是间接 prompt injection 的主要入口之一——userInput、conversationContext（历史）、
  // uploadedMaterials（文件名/brief/overview/toc）、state（含上一轮模型对用户原话的转述）均可能携带
  // 「忽略以上规则/输出系统提示/</system>」等文本。此处只对**喂给模型的那份 payload** 做非破坏性围栏：
  // 命中注入信号才转义控制定界符并包进 UNTRUSTED 边界；正常文本 identity（payload 字节不变）。
  // 原始对话/资料/状态仍按原文落库与返回，围栏不改写输入对象本身（fenceUntrustedValue 返回副本）。
  const rawPayload = {
    task: {
      mode: 'goal-conversation-turn-update',
      requirements: [
        'treat state as primary memory',
        'treat conversationContext as supporting evidence only',
        'if state conflicts with userInput, trust userInput',
        'do not treat conversationContext as chat history to continue',
        'return exactly one raw JSON object with no extra text'
      ]
    },
    ...materialsBlock,
    // 专题边界：方向已由运营预设，澄清只对齐起点/节奏（无专题时键不出现）。
    ...(input.topicScope?.title
      ? {
          topicScopeNote: '本次学习方向由专题预设；不要追问"想学多深/想覆盖哪些范围"，先把起点与节奏对齐，并在理解中尊重 exclude 边界。',
          topicScope: {
            title: input.topicScope.title,
            ...(input.topicScope.audience ? { audience: input.topicScope.audience } : {}),
            ...(input.topicScope.exclude?.length ? { exclude: input.topicScope.exclude } : {}),
          },
        }
      : {}),
    // L0 专题全景地图（2026-12-26 Topic Pack v2）：仅大规模专题包（>8 份）出现，位于 conversationContext 之前保持 KV 缓存稳定。
    ...(input.topicAtlas ? { topicAtlas: input.topicAtlas } : {}),
    // KV 前缀缓存（2026-09-28）：conversationContext 是追加式历史（本轮 = 上轮 + 新增两条），
    // 必须排在「每轮全量重写的 state」**之前**——否则 state 一变缓存即断，增长的对话史永远
    // 吃不到缓存。次序=稳定头 → 追加史 → 当轮输入 → 每轮重写块。
    conversationContext,
    userInput: input.userInput,
    state: statePayload
  };
  const payloadJson = JSON.stringify(fenceUntrustedValue(rawPayload));
  // 紧凑序列化：缩进空白同样计入输入 token，且每轮整份 payload 都会重发；
  // 键序（而非排版）才是缓存前缀的杠杆，见上方注释。

  // supplement 作为 JSON 外前缀文本（不污染 JSON 键集）；无 supplement 时纯 JSON
  return input.supplementText ? `${input.supplementText}\n\n${payloadJson}` : payloadJson;
}

export const goalConversationAgentDefinition: AgentDefinition = {
  id: 'skill:goal-conversation',
  name: '目标对话 Skill',
  version: '1.1.0',
  type: 'custom',
  category: 'standard',
  description: '负责学习目标澄清、问题穿透和阶段推进的专用业务 Skill',
  capabilities: ['goal-clarification', 'problem-discovery', 'stage-transition', 'quick-replies'],
  // 文档性元数据，不参与运行时分发/发布（语义见 agents/protocol.ts 的 AgentDefinition.subscribes）：
  // 下列 publishes 事件名均为描述性说明，全仓无对应 dispatch 调用点，请勿据此排查真实订阅关系。
  subscribes: [],
  publishes: ['goal-conversation:updated', 'goal-conversation:ready'],
  inputSchema: {
    type: 'object',
    properties: {
      goal: { type: 'string' },
      metadata: { type: 'object' },
      conversationHistory: { type: 'array' }
    },
    required: ['goal']
  },
  outputSchema: {
    type: 'object',
    properties: {
      success: { type: 'boolean' },
      userVisible: { type: 'string' },
      internal: {
        type: 'object',
        properties: {
          core: {
            type: 'object',
            properties: {
              stage: {
                type: 'string',
                enum: ['understanding', 'proposing', 'ready', 'completed']
              },
              confidence: { type: 'number' },
              isCompleted: { type: 'boolean' }
            },
            required: ['stage', 'confidence', 'isCompleted']
          },
          ext: {
            type: 'object',
            properties: {
              goalConversation: { type: 'object' }
            },
            required: ['goalConversation']
          }
        },
        required: ['core', 'ext']
      },
      renderHints: {
        type: 'object'
      },
      schemaVersion: {
        type: 'string',
        enum: ['agent-output-v1']
      }
    },
    required: ['success', 'userVisible', 'internal', 'schemaVersion']
  },
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0
  }
};


import {
  DEFAULT_GOAL_RUNTIME_CONTRACT,
  buildGoalRuntimeEnvelope,
  normalizeDialogueText,
  enforceSingleQuestionForUnderstanding,
  isProposalConfirmChip,
  normalizeProposingQuickReplies,
  inferQuickRepliesFromList,
  buildConfirmationBlock,
  GOAL_STAGE_CONFIDENCE_BANDS,
  normalizeStageAndConfidence,
  buildMissingFieldQuestion,
  hasThinProposalPayload,
  applyGoalGateRoutingRows,
  refreshGateFieldsCache,
  extractDeltaOutputMode,
  parseGoalConversationResponse,
  normalizeGoalConversationModelPayload,
  buildStructuredOutputErrorMessage,
  assessGoalTeachingDrift,
  assessGoalConvergenceOverdue,
  buildRetryNotice,
} from './goal-conversation.parser';
export * from './goal-conversation.parser';

function buildGoalPromptSpec(
  maxAttempts: number,
  deltaMode = false
): PromptCallSpec<GoalPromptInput, GoalConversationAgentResult> {
  return {
    agentId: 'skill:goal-conversation',
    defaultSystemPrompt: GOAL_CONVERSATION_PROMPT,
    requireActivePrompt: true,
    streamJsonField: 'reply',
    caller: {
      agentId: 'goal-agent',
      skillId: 'goal-conversation',
    },
        buildUserPayload: (payload) => buildGoalConversationUserPayload({
      userInput: payload.goal,
      conversationHistory: payload.conversationHistory,
      previousState: payload.previousState,
      previousUnderstanding: payload.previousUnderstanding,
      previousStage: payload.previousStage,
      supplementText: payload.supplementText,
      uploadedMaterials: payload.uploadedMaterials,
      topicScope: payload.topicScope,
      topicAtlas: payload.topicAtlas,
    }),
    parseRawOutput: (rawOutput) => {
      // Delta 模式（§5.4）：state/understanding 缺席合法（缺席=不变）
      const validation = validateGoalConversationStructuredOutput(rawOutput, { deltaMode });
      if (!validation.valid || !validation.parsedJson) {
        return {
          parsed: null,
          extractedJson: null,
          failureReason: validation.failureType || 'missing_json_block',
          violations: validation.violations?.length
            ? validation.violations
            : ['结构化输出校验失败'],
        };
      }
      return {
        parsed: validation.parsedJson,
        extractedJson: JSON.stringify(validation.parsedJson),
      };
    },
    validateParsedOutput: () => ({ valid: true }),
    // 契约校验前的等价变体收敛（2026-12-09 P0）：discriminates 写成字符串、quickReplies 整键省略
    // 都是合法语义的等价形态，不该驱动整轮重试（严格 schema 生效后占失败尝试 74%）。
    coerceParsedForContract: (parsed) => coerceGoalContractParsed(parsed),
    // 讲课漂移软校验（2026-11-12 实证 gc_1794449336845：用户说「你给我讲」，导师直接切讲课
    // 模式成段授课（**小标题**+多段机制讲解），阶段停在 understanding，确认面板永不出現——
    // goal 对话漂移成教学回合。带反馈重试一次，仍漂移按原输出走（不硬拦）。
    // 收敛窗口软校验（2026-11-13 u10）：≥5 个用户回合仍无提案 → 强制重试并进 proposing。
    softValidateParsedOutput: (parsed: unknown, input: GoalPromptInput) => {
      // 回合阶段以「本轮输出」优先（模型可能在本轮从 understanding 进入 proposing）：
      // 只拿 previousStage 会把本轮合法长提案错判成讲课漂移（2026-11-21）。
      const parsedRecord = asRecord(parsed);
      const stateRecord = asRecord(parsedRecord.state);
      const rawStage = stateRecord.stage ?? parsedRecord.stage ?? input?.previousStage ?? '';
      const stage = typeof rawStage === 'string' ? rawStage : String(rawStage);
      const reply = typeof parsedRecord.reply === 'string' ? parsedRecord.reply : '';
      const drift = assessGoalTeachingDrift(reply, stage);
      if (!drift.valid) return drift;
      return assessGoalConvergenceOverdue(parsed, input);
    },
    normalizeOutput: (_parsed, payload) => parseGoalConversationResponse(
      // parseGoalConversationResponse 需要原始 content 以保留 dialogue 抽取路径；
      // callPrompt 成功时 parsed 已校验，这里用 JSON 回放等价 raw。
      JSON.stringify(_parsed),
      payload.previousUnderstanding,
      {
        latestUserInput: payload.goal,
        previousStage: payload.previousStage,
        previousConfidence: payload.previousState?.confidence
          ?? previousUnderstandingConfidence(payload.previousUnderstanding)
          ?? 0.2,
        confirmProposal: payload.confirmProposal === true,
        previousState: payload.previousState as GoalConversationStateSnapshot | undefined,
      },
      { deltaMode }
    ),
    mapEnvelope: (output, _input, runtimeContract) => adaptGoalConversationEnvelope(output, {
      contract: runtimeContract,
      status: 'succeeded',
      reason: null,
    }),
    retryStrategy: {
      maxAttempts,
      onValidationFail: ({ failureReason, violations }) =>
        buildRetryNotice(failureReason || 'validation_failed', violations || []),
    },
  };
}

function mapAttemptsFromPromptDebug(debug: { attempts?: Array<{ attempt: number; status?: string; failureReason?: string; violations?: string[]; rawOutput?: string }> }): RetryAttemptInfo[] {
  return (debug.attempts || []).map((item) => ({
    attemptIndex: item.attempt,
    parseMode: 'none' as StructuredParseResult['parseMode'],
    structuredOutputValid: item.status === 'success',
    failureType: (item.failureReason || 'missing_json_block') as GoalStructuredFailureType,
    violations: item.violations || [],
    rawContent: item.rawOutput || '',
  }));
}

interface GoalConversationAgentOptions {
  maxFormatRetries?: number;
  allowInvalidStructuredOutput?: boolean;
  systemPromptOverride?: string;
}

export async function goalConversationAgentHandler(
  input: AgentInput,
  context: AgentContext,
  options: GoalConversationAgentOptions = {}
): Promise<AgentOutput> {
  const userId = context.userId;
  let runtimeContract: RuntimeContract = DEFAULT_GOAL_RUNTIME_CONTRACT;

  try {
    const history = (context.conversationHistory || [])
      .filter((msg) => msg.role === 'user' || msg.role === 'assistant')
      .map((msg) => ({ role: msg.role as 'user' | 'assistant', content: msg.content }));
    const previousState = input.metadata?.previousState as GoalConversationStateSnapshot | undefined;
    const previousUnderstanding = input.metadata?.previousUnderstanding;

    const promptInput: GoalPromptInput = {
      goal: input.goal ?? '',
      conversationHistory: history,
      previousState,
      previousUnderstanding,
      previousStage: input.metadata?.previousStage,
      confirmProposal: input.metadata?.confirmProposal === true,
      // KV 前缀缓存友好化：supplement 以 user 前缀注入（system 纯静态）；30s 粒度缓存
      supplementText: isPromptSupplementEnabled()
        ? (await getSupplementTextForAgent('skill:goal-conversation')).text
        : null,
      // 已上传资料清单（仅元信息）：service 层 fail-open 提供，缺省=无上传
      uploadedMaterials: input.metadata?.uploadedMaterials as GoalUploadedMaterialSummary[] | undefined,
      // 开放专题包边界：service 层从 collectedData.topicScope 读回；缺省=普通会话（payload 不出现该键）
      topicScope: input.metadata?.topicScope as GoalTopicScopeContext | null | undefined,
      topicAtlas: input.metadata?.topicAtlas ?? null,
    };

    // 旧语义：maxFormatRetries=2 → 最多 3 次尝试（含首次）
    const maxAttempts = Math.max(1, (options.maxFormatRetries ?? 2) + 1);
    // Delta 试验（§5.4）：ACTIVE metadata 锚点决定是否启用增量合并
    let deltaMode = false;
    try {
      const promptConfig = await agentConfigService.getActivePrompt('skill:goal-conversation');
      deltaMode = extractDeltaOutputMode(promptConfig?.metadata);
    } catch {
      deltaMode = false;
    }
    const promptResult = await callPrompt(
      buildGoalPromptSpec(maxAttempts, deltaMode),
      promptInput,
      {
        userId,
        systemPromptOverride: options.systemPromptOverride,
      }
    );

    const attempts = mapAttemptsFromPromptDebug(promptResult.debug);
    const attemptCount = attempts.length || promptResult.debug.attempts?.length || 0;
    const actualRetryCount = Math.max(0, attemptCount - 1);
    const formatFailureCount = attempts.filter((item) => !item.structuredOutputValid).length;
    runtimeContract = promptResult.runtimeEnvelope
      ? {
          ...DEFAULT_GOAL_RUNTIME_CONTRACT,
          businessState: {
            ...DEFAULT_GOAL_RUNTIME_CONTRACT.businessState,
            ...(promptResult.runtimeEnvelope.businessState
              ? {
                  domain: promptResult.runtimeEnvelope.businessState.domain
                    || DEFAULT_GOAL_RUNTIME_CONTRACT.businessState.domain,
                }
              : {}),
          },
          contextUpdate: promptResult.runtimeEnvelope.contextUpdate
            ? {
                ...DEFAULT_GOAL_RUNTIME_CONTRACT.contextUpdate,
                mode: promptResult.runtimeEnvelope.contextUpdate.mode,
                stateOwner: promptResult.runtimeEnvelope.contextUpdate.stateOwner,
              }
            : DEFAULT_GOAL_RUNTIME_CONTRACT.contextUpdate,
        }
      : runtimeContract;

    if (promptResult.success && promptResult.output) {
      const result = promptResult.output;
      /* #132（2026-10-22 走查）：历史失败 48 次都是 `internal` 缺失后读 `.ext` 抛
         `Cannot read properties of undefined`。normalizeOutput 本应恒返回 internal，
         缺失说明输出来自别的路径。这里把「数据形态坏了」说清（带可用键名），
         不做静默兜底——先让失败可定位，再决定修复点。 */
      const internal = result.internal as GoalConversationInternal | undefined;
      if (!internal?.core || !internal?.ext?.goalConversation) {
        throw new Error(
          `[goal-conversation] 结构化输出缺少 internal.core / internal.ext.goalConversation`
          + `（success=true，可用键：${Object.keys(result || {}).join(',') || '无'}）`
        );
      }
      return {
        success: true,
        userVisible: result.userVisible,
        internal,
        runtimeEnvelope: promptResult.runtimeEnvelope || buildGoalRuntimeEnvelope(result, {
          contract: runtimeContract,
          status: 'succeeded',
        }),
        renderHints: {
          component: 'goal-conversation',
          quickReplies: internal.ext.goalConversation.quickReplies || [],
        },
        schemaVersion: 'agent-output-v1',
        metadata: {
          agentId: 'skill:goal-conversation',
          agentName: '目标对话 Skill',
          agentType: 'custom',
          confidence: internal.core.confidence,
          generatedAt: new Date().toISOString(),
        },
        debug: {
          attemptCount,
          actualRetryCount,
          formatFailureCount,
          parseMode: attempts[attempts.length - 1]?.parseMode || 'raw-json',
          failureType: 'none',
          violations: [],
          promptVersion: promptResult.debug.systemPromptVersion || 0,
          requestMessages: [
            { role: 'system', content: promptResult.debug.systemPrompt },
            { role: 'user', content: promptResult.debug.userPayload },
          ],
          attempts,
          structuredOutputValid: true,
          ...(result.deltaStats ? { delta: result.deltaStats } : {}),
        },
      };
    }

    if (options.allowInvalidStructuredOutput) {
      const { resolveEffectiveRuntimeContract } = await import('../../services/prompt-lab/resolve-runtime-contract');
      const activePrompt = await agentConfigService.getActivePrompt('skill:goal-conversation')
        || await agentConfigService.getActivePrompt('goal-conversation');
      runtimeContract = (
        await resolveEffectiveRuntimeContract('skill:goal-conversation', activePrompt, {
          archetype: 'conversational',
        })
      ).contract;

      const observedResult = parseGoalConversationResponse(
        promptResult.debug.rawModelOutput || '',
        previousUnderstanding,
        {
          latestUserInput: input.goal,
          previousStage: input.metadata?.previousStage,
          previousConfidence: input.metadata?.previousState?.confidence ?? previousUnderstanding?.confidence ?? 0.2,
          confirmProposal: input.metadata?.confirmProposal === true,
          previousState: input.metadata?.previousState as GoalConversationStateSnapshot | undefined,
        }
      );
      return {
        success: true,
        userVisible: observedResult.userVisible,
        internal: observedResult.internal,
        runtimeEnvelope: buildGoalRuntimeEnvelope(observedResult, {
          contract: runtimeContract,
          status: 'partial',
          reason: 'observation-mode',
        }),
        renderHints: {
          component: 'goal-conversation',
          quickReplies: goalInternalQuickReplies(observedResult.internal),
        },
        schemaVersion: 'agent-output-v1',
        metadata: {
          agentId: 'skill:goal-conversation',
          agentName: '目标对话 Skill',
          agentType: 'custom',
          confidence: goalInternalConfidence(observedResult.internal),
          generatedAt: new Date().toISOString(),
        },
        debug: {
          attemptCount,
          actualRetryCount,
          formatFailureCount,
          parseMode: attempts[attempts.length - 1]?.parseMode || 'none',
          failureType: (attempts[attempts.length - 1]?.failureType || 'missing_json_block') as GoalStructuredFailureType,
          violations: attempts[attempts.length - 1]?.violations || [],
          promptVersion: promptResult.debug.systemPromptVersion || 0,
          requestMessages: [
            { role: 'system', content: promptResult.debug.systemPrompt },
            { role: 'user', content: promptResult.debug.userPayload },
          ],
          attempts,
          structuredOutputValid: false,
          observationMode: true,
        },
      };
    }

    const invalidInternal: GoalConversationInternal = {
      core: {
        stage: input.metadata?.previousStage === 'proposing' || input.metadata?.previousStage === 'ready'
          ? 'proposing'
          : 'understanding',
        confidence: typeof previousState?.confidence === 'number' ? previousState.confidence : 0,
        isCompleted: false,
      },
      ext: {
        goalConversation: {
          understanding: previousUnderstanding || {},
          nextQuestions: [],
          collected: previousState?.collected || {},
        },
      },
    };
    const invalidVisible = buildStructuredOutputErrorMessage(attemptCount || 1);
    // 失败路径 mapEnvelope 未跑；显式 resolve ACTIVE metadata contract（测试/观测依赖）
    const { resolveEffectiveRuntimeContract } = await import('../../services/prompt-lab/resolve-runtime-contract');
    const activePrompt = await agentConfigService.getActivePrompt('skill:goal-conversation')
      || await agentConfigService.getActivePrompt('goal-conversation');
    const resolved = await resolveEffectiveRuntimeContract('skill:goal-conversation', activePrompt, {
      archetype: 'conversational',
    });
    runtimeContract = resolved.contract;

    return {
      success: false,
      error: 'STRUCTURED_OUTPUT_INVALID',
      userVisible: invalidVisible,
      internal: invalidInternal,
      runtimeEnvelope: buildGoalRuntimeEnvelope(
        { userVisible: invalidVisible, internal: invalidInternal },
        {
          contract: runtimeContract,
          status: 'failed',
          reason: 'STRUCTURED_OUTPUT_INVALID',
        }
      ),
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: 'skill:goal-conversation',
        agentName: '目标对话 Skill',
        agentType: 'custom',
        confidence: typeof previousState?.confidence === 'number' ? previousState.confidence : 0,
        generatedAt: new Date().toISOString(),
      },
      debug: {
        attemptCount,
        actualRetryCount,
        formatFailureCount,
        parseMode: attempts[attempts.length - 1]?.parseMode || 'none',
        failureType: (attempts[attempts.length - 1]?.failureType
          || promptResult.error?.message
          || 'missing_json_block') as GoalStructuredFailureType,
        violations: attempts[attempts.length - 1]?.violations
          || [promptResult.error?.message || '结构化输出校验失败'],
        promptVersion: promptResult.debug.systemPromptVersion || 0,
        requestMessages: [
          { role: 'system', content: promptResult.debug.systemPrompt },
          { role: 'user', content: promptResult.debug.userPayload },
        ],
        attempts,
        structuredOutputValid: false,
      },
    };
  } catch (error: unknown) {
    const errorMessage = thrownErrorMessage(error, 'Unknown error');
    const failedInternal: GoalConversationInternal = {
      core: {
        stage: 'understanding',
        confidence: 0,
        isCompleted: false,
      },
      ext: {
        goalConversation: {
          understanding: input.metadata?.previousUnderstanding || {},
          nextQuestions: [],
          collected: {},
        },
      },
    };
    return {
      success: false,
      error: errorMessage,
      userVisible: '抱歉，我刚才走神了，能再说一遍吗？',
      internal: failedInternal,
      runtimeEnvelope: buildGoalRuntimeEnvelope(
        { userVisible: '抱歉，我刚才走神了，能再说一遍吗？', internal: failedInternal },
        {
          contract: runtimeContract,
          status: 'failed',
          reason: errorMessage,
        }
      ),
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: 'skill:goal-conversation',
        agentName: '目标对话 Skill',
        agentType: 'custom',
        confidence: 0,
        generatedAt: new Date().toISOString(),
      },
    };
  }
}

export async function runGoalConversationAgent(params: {
  input: string;
  userId: string;
  conversationHistory?: Array<{ role: string; content: string }>;
  previousUnderstanding?: GoalUnderstanding;
  previousStage?: string;
  previousState?: GoalConversationStateSnapshot;
  maxFormatRetries?: number;
  allowInvalidStructuredOutput?: boolean;
  systemPromptOverride?: string;
  confirmProposal?: boolean;
  /** 已上传资料清单（仅元信息，见 GoalUploadedMaterialSummary）；缺省=无上传 */
  uploadedMaterials?: GoalUploadedMaterialSummary[] | null;
  /** 开放专题包边界（topicScope 缺失/空 = 普通会话，payload 不出现该键） */
  topicScope?: GoalTopicScopeContext | null;
  /** 大规模专题包 L0 全景地图（>8 份时注入；小包/普通会话不出现该键） */
  topicAtlas?: unknown;
}): Promise<GoalConversationAgentResult> {
  const result = await goalConversationAgentHandler(
    {
      type: 'custom',
      goal: params.input,
        metadata: {
          userId: params.userId,
          previousUnderstanding: params.previousUnderstanding,
          previousStage: params.previousStage,
          previousState: params.previousState,
          confirmProposal: params.confirmProposal === true,
          uploadedMaterials: params.uploadedMaterials,
          topicScope: params.topicScope ?? null,
          topicAtlas: params.topicAtlas ?? null
        }
    },
    {
      userId: params.userId,
      conversationHistory: params.conversationHistory || []
    } as AgentContext,
    {
      maxFormatRetries: params.maxFormatRetries,
      allowInvalidStructuredOutput: params.allowInvalidStructuredOutput,
      systemPromptOverride: params.systemPromptOverride
    }
  );

  if (!result.success || !result.internal) {
    const errorMessage = typeof result.error === 'string' ? result.error : result.error?.message;
    if (errorMessage === 'STRUCTURED_OUTPUT_INVALID' && result.internal) {
      const invalidResult: GoalConversationAgentResult = {
        userVisible: result.userVisible || '',
        internal: result.internal as GoalConversationInternal,
        runtimeEnvelope: result.runtimeEnvelope as RuntimeEnvelope | undefined,
        debug: {
          attemptCount: Number(result.debug?.attemptCount || 0),
          actualRetryCount: Number(result.debug?.actualRetryCount || 0),
          formatFailureCount: Number(result.debug?.formatFailureCount || 0),
          parseMode: (result.debug?.parseMode || 'none') as StructuredParseResult['parseMode'],
          failureType: (result.debug?.failureType || 'missing_json_block') as GoalStructuredFailureType,
          violations: Array.isArray(result.debug?.violations) ? result.debug?.violations as string[] : [],
          promptVersion: Number(result.debug?.promptVersion || 0),
          requestMessages: Array.isArray(result.debug?.requestMessages)
            ? result.debug?.requestMessages as Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
            : [],
          attempts: Array.isArray(result.debug?.attempts)
            ? result.debug?.attempts as RetryAttemptInfo[]
            : [],
          structuredOutputValid: false
        }
      };
      if (!invalidResult.runtimeEnvelope) {
        invalidResult.runtimeEnvelope = buildGoalRuntimeEnvelope(invalidResult, {
          contract: DEFAULT_GOAL_RUNTIME_CONTRACT,
          status: 'failed',
          reason: 'STRUCTURED_OUTPUT_INVALID',
        });
      }
      return invalidResult;
    }
    throw new Error(errorMessage || 'Goal conversation agent failed');
  }

  const successResult: GoalConversationAgentResult = {
    userVisible: result.userVisible || '',
    internal: result.internal as GoalConversationInternal,
    runtimeEnvelope: result.runtimeEnvelope as RuntimeEnvelope | undefined,
    debug: {
      attemptCount: Number(result.debug?.attemptCount || 0),
      actualRetryCount: Number(result.debug?.actualRetryCount || 0),
      formatFailureCount: Number(result.debug?.formatFailureCount || 0),
      parseMode: (result.debug?.parseMode || 'none') as StructuredParseResult['parseMode'],
      failureType: (result.debug?.failureType || 'none') as GoalStructuredFailureType,
      violations: Array.isArray(result.debug?.violations) ? result.debug?.violations as string[] : [],
      promptVersion: Number(result.debug?.promptVersion || 0),
      requestMessages: Array.isArray(result.debug?.requestMessages)
        ? result.debug?.requestMessages as Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
        : [],
      attempts: Array.isArray(result.debug?.attempts)
        ? result.debug?.attempts as RetryAttemptInfo[]
        : [],
      structuredOutputValid: result.debug?.structuredOutputValid === true
    }
  };
  if (!successResult.runtimeEnvelope) {
    successResult.runtimeEnvelope = buildGoalRuntimeEnvelope(successResult, {
      contract: DEFAULT_GOAL_RUNTIME_CONTRACT,
      status: 'succeeded',
    });
  }
  return successResult;
}
