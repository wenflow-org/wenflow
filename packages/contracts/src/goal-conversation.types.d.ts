/**
 * 目标对话域共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/goalConversation.ts 的消费字段同构；后端真源：
 * - backend/src/routes/goal-conversation.ts `envelopeGoalConversation`
 * - backend/src/services/learning/goal-conversation.*.ts
 *
 * schemaVersion 固定为 `agent-output-v1`（管理员投影另有 `synthetic-user-v1` 形状，
 * 不属于本契约的普通用户 DTO）。
 */

/** 目标理解结果（goal skill 的 ext.goalConversation.understanding）。 */
export interface GoalUnderstanding {
  surface_goal?: string;
  real_problem?: string;
  /** 本次进入的确定度：exploratory=只抛主题、深度/用途未定。 */
  entry_state?: 'focused' | 'exploratory';
  /** 内容分型（goal 模型判定的 intent_type）。 */
  intent_type?: string;
  motivation?: string;
  urgency?: string;
  background_experience?: string;
  background?: {
    current_level?: string;
    expected_time?: string;
    available_time?: string;
    constraints?: string[];
    strengths?: string[];
  };
  /** 过往卡点：后端派生为 string[]（旧数据可能是单个字符串）；空 = 用户未说过卡点 */
  pain_points?: string[] | string;
  /** 用户自述的具体使用场景（未提供时为空；用于判断 real_problem 是用户事实还是系统推断） */
  scenario?: string;
  current_baseline?: {
    level?: string;
    evidence?: string;
  };
  available_resources?: {
    time_budget?: string;
    time_horizon?: string;
    time_per_session?: string;
  };
  time_dimensions?: {
    sessionsLengthMin?: number | null;
    sessionsLengthSource?: 'explicit' | 'estimated' | 'default';
    objectiveScopeHours?: number | null;
    deadlineDate?: string | null;
    timeModelVersion?: number;
  };
  success_criteria?: {
    observable_result?: string;
    acceptance_check?: string;
    time_window?: string;
  };
  constraints_and_boundaries?: string[];
}

/** 统一运行契约 envelope（与后端 RuntimeEnvelope 对齐）。 */
export interface GoalRuntimeEnvelope {
  artifact?: unknown;
  businessState?: {
    domain?: string;
    phase?: string;
    status?: string;
    confidence?: number;
    isTerminal?: boolean;
    nextAction?: string | null;
    reason?: string | null;
  };
  contextUpdate?: {
    mode?: string;
    stateOwner?: string;
    nextState?: unknown | null;
  };
}

/**
 * 会话终局类型（与后端 goal-conversation.exit.ts 对齐）：
 * - path_bound：已绑定学习路径，终局不可再聊；
 * - hard_blocked：分诊硬阻断，回复补充说明可重判；
 * - answer_only：模型一句话直答收口，没有路径，可继续补充目标；
 * - no_path：历史遗留/异常无路径终局（同样按可继续补充处理）。
 */
export type GoalTerminalKind = 'path_bound' | 'hard_blocked' | 'answer_only' | 'no_path';

/** 快捷回复选项。 */
export interface GoalQuickReply {
  text: string;
  icon?: string;
}

/**
 * goal→path 分诊结论（后端 `services/learning/response-triage.ts` 的 ResponseTriage）。
 * 仅类型投影：后端在确实产出分诊时随 `ext.goalConversation.responseTriage` 下发。
 */
export interface GoalResponseTriage {
  mode:
    | 'learning_path'
    | 'combination'
    | 'emotional_support'
    | 'referral'
    | 'answer_only'
    | 'answer_then_hook';
  reasons: string[];
  confidence: 'low' | 'medium' | 'high';
  /** 静默推断的问题结构轴（缺证据时不输出，消费方须容忍 undefined） */
  coupling?: 'low' | 'medium' | 'high';
  stakes?: 'low' | 'high';
  /** 三条件测试命中数（0-3） */
  problemAxisHits?: number;
}

/** 目标对话回合 envelope（agent-output-v1）。 */
export interface GoalConversationEnvelope {
  userVisible: string;
  internal: {
    core: {
      conversationId?: string | null;
      stage: 'understanding' | 'proposing' | 'ready' | 'completed';
      confidence: number;
      isCompleted: boolean;
      learningPath?: {
        id: string;
        status?: string;
      } | null;
      /** 分诊硬阻断终局（completed 且无路径）：前端据此展示阻断说明而非「路径已创建」 */
      hardBlocked?: boolean;
      /** 显式、持久的终局类型：恢复/重开 UI 的唯一判据，不再用「completed + 无路径」猜 */
      terminalKind?: GoalTerminalKind | null;
    };
    ext: {
      goalConversation: {
        understanding: GoalUnderstanding;
        nextQuestions?: string[];
        quickReplies?: GoalQuickReply[];
        structuredData?: Record<string, unknown> | null;
        confirmedProposal?: Record<string, unknown> | null;
        confidenceScores?: Record<string, unknown> | null;
        collected?: Record<string, unknown>;
        /** 分诊结论：服务层确实产出时才下发（缺席 = 该分支不适用） */
        responseTriage?: GoalResponseTriage | null;
        /** 显式挂载列表（GET 恢复直投影）：null/缺省=未声明（自动扫库语义），数组（含 []）=显式口径 */
        materialIds?: string[] | null;
        /** 方向归属（开放专题包入口创建的会话；普通会话缺席） */
        topicPackId?: string | null;
      };
    };
  };
  /** 后端透传；存在时 stage/confidence 可优先取 businessState */
  runtimeEnvelope?: GoalRuntimeEnvelope | null;
  renderHints: {
    quickReplies?: GoalQuickReply[];
  };
  schemaVersion: 'agent-output-v1';
  meta: {
    source: string;
    timestamp: string;
    debug?: Record<string, unknown>;
    messages?: Array<{
      role: 'user' | 'ai';
      content: string;
      time: string;
    }>;
    /** 可恢复的未完成回合（GET 恢复快照）：用户消息已落库但 AI 回复尚未完成/仍在生成。 */
    pendingTurn?: {
      text: string;
      idempotencyKey?: string;
      /** 原始动作：重试必须按同一动作重放才能命中同一幂等缓存（start 回合走 /start，其余走 /reply 或 /regenerate） */
      action?: 'start' | 'reply' | 'regenerate';
      /** 服务端即时态：generating=幂等缓存里仍有同 key 在途回合；failed=不在途，可重试重新生成 */
      status?: 'generating' | 'failed';
      startedAt?: number;
    } | null;
  };
}

/** 非流式 goal 接口的统一响应信封（success + data）。 */
export interface GoalConversationApiResponse {
  success: boolean;
  data: GoalConversationEnvelope;
}

/** 上下文模式：recent=最近若干轮，full=整段会话。 */
export type GoalConversationContextMode = 'recent' | 'full';

/** 流式 goal 请求动作。 */
export type GoalStreamAction = 'start' | 'reply' | 'regenerate';
