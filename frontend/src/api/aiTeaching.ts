import api, { AI_REQUEST_TIMEOUT } from '../utils/api';
import { streamSsePost } from '../utils/sse';
import type {
  ActiveSessionInfo, CheckpointSubmitPayload, CheckpointSubmitResult, EndSessionResponse, FinalizationResult,
  FinalizeAction, FinalizeSessionRequest, LearningState, MessageResult, PeerMessageResult, RegenerateWrapupResponse,
  RetentionProbeAnswerResult, RetentionProbeDueItem, ReviewDueItem, SessionDetail, SessionHistoryItem,
  SseCheckpointJudgement, SseDeltaEventPayload, SseErrorEventPayload, SseFinalEventPayload,
  SseJudgementEventPayload, SseProgressEventPayload, TaskEvaluationDetail, TeachingMessageImage, TeachingSession,
  TeachingTrendPoint,
} from '@wenflow/contracts';

/**
 * 回合写入幂等键（2026-10-20）。
 *
 * 服务端 `/messages`、`/continue`、checkpoint 提交要求 `Idempotency-Key`：同一次逻辑发送的
 * 所有重试（流式→非流式回退、自动退避重试、刷新后手动重试）必须复用同一个 key，
 * 否则丢响应后的重发会重复追加用户消息/重复扣费。
 */
export function createTeachingIdempotencyKey(scope: string): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${scope}:${uuid}`;
}

// 共享 DTO 单源在 @wenflow/contracts；本模块只保留请求封装与流式回调，类型同名重导出保持调用方 import 不变。
export type {
  TeachingFigurePayload, LessonPhaseName, LessonPhaseSummary, LessonPhaseStatePayload, TeachingSession,
  LessonAnchor, LessonContract, ExitTicket, RetentionProbeDueItem, RetentionProbeAnswerResult, LessonReport,
  KnowledgePointStatus, CheckpointOption, Checkpoint, CheckpointSubmitPayload, StudentBoardPayload,
  TeachingClosureProposal, CheckpointSubmitResult, MessageResult, PeerMessageResult, TeachingMessageImage,
  LearningState, SessionHistoryItem, ActiveSessionInfo, SessionDetail, SessionEvaluation, WrapupProgressDelta,
  WrapupEvidence, WrapupArtifact, ReplanAdvisory, SessionSummary, TaskEvaluationDetail, FinalizeAction,
  SessionFinalizationState, FinalizationResult, FinalizeSessionRequest, ReviewDueItem, TeachingTrendPoint,
  EndSessionResponse, RegenerateWrapupResponse,
} from '@wenflow/contracts';

function finalizationKey() {
  // crypto.randomUUID 仅安全上下文（HTTPS/localhost）可用，非安全上下文需兜底
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `finalize_${crypto.randomUUID()}`;
  }
  return `finalize_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const finalizationStepCompleted = (result: FinalizationResult, action: FinalizeAction) => {
  if (action === 'end_only') {
    return result.session?.status === 'completed'
      && result.finalization?.sessionClosure === 'completed';
  }
  if (action === 'complete_task') {
    return result.finalization?.taskCompletion === 'completed';
  }
  return result.finalization?.reviewCompletion === 'completed';
};

const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

/**
 * 「结算现在不可能成功、重试也无意义」的服务端明确拒绝码（finalizeSessionReliably 不做状态补偿）：
 * - 三个收束门禁（teaching-closure.ts #51 P-25）：检查点未答 / 老师末问未回应 / 末次检查未过——
 *   需要用户先回应课内问答，原文有行动指引；
 * - FINALIZATION_SESSION_NOT_CLOSED：自动关课回来状态机仍未闭合（服务端文案「课堂收束尚未完成，
 *   请稍后重试」）；不再引导「先结束课堂」——那条路此时必然 409（#239）；
 * - TEACHING_SESSION_STALE：revision 已被在途回合推进，原文指引刷新/重试。
 */
const FINALIZATION_UNACTIONABLE_ERROR_CODES = new Set([
  'FINALIZATION_PENDING_CHECKPOINT',
  'FINALIZATION_OPEN_QUESTION',
  'FINALIZATION_LAST_CHECKPOINT_FAILED',
  'FINALIZATION_SESSION_NOT_CLOSED',
  'TEACHING_SESSION_STALE',
  // 课堂契约未达成（2026-11-19）：重试无意义，必须先补核心 KC 的证据或走 end_only
  'LESSON_CONTRACT_NOT_MET',
]);

interface StreamErrorInfo { code?: string; status?: number; message: string }
const asServerError = (info: StreamErrorInfo) => Object.assign(new Error(info.message), {
  code: info.code, status: info.status, serverError: true
});

interface StreamHandlers {
  onDelta?: (text: string) => void;
  onRestart?: () => void;
  onProgress?: (stage: string, topic: string) => void;
  onJudgement?: (judgement: SseCheckpointJudgement) => void;
  onActivity?: () => void;
  signal?: AbortSignal;
}

type StreamMode = 'message' | 'peer' | 'checkpoint';

/**
 * 统一 SSE 回合收集器：
 * - message：delta/restart/progress/final/error，已收到内容后干净 EOF 无 final 标 partialStream；
 * - peer：final/error（无 partialStream 语义）；
 * - checkpoint：额外消费 judgement/done，带内 error 立即 reject，无内容 EOF 标 transport。
 */
function streamRequest<T>(
  url: string, body: Record<string, unknown>, handlers: StreamHandlers,
  options: { mode: StreamMode; errorFallback: string; headers?: Record<string, string> }
): Promise<T> {
  const { mode, errorFallback, headers } = options;
  return new Promise<T>((resolve, reject) => {
    let result: T | null = null;
    let receivedAnything = false;
    let serverError: StreamErrorInfo | null = null;
    let settled = false;
    const settleReject = (error: unknown) => { if (!settled) { settled = true; reject(error); } };
    const settleOnEnd = () => {
      if (settled) return;
      if (mode === 'checkpoint') {
        if (serverError) { settleReject(asServerError(serverError)); return; }
        if (result) { settled = true; resolve(result); return; }
        settleReject(Object.assign(new Error('未收到最终结果'), { transport: !receivedAnything }));
        return;
      }
      if (result) { settled = true; resolve(result); return; }
      if (serverError) { settleReject(asServerError(serverError)); return; }
      const noFinal = new Error('未收到最终结果') as Error & { partialStream?: boolean };
      if (mode === 'message' && receivedAnything) noFinal.partialStream = true;
      settleReject(noFinal);
    };
    streamSsePost(url, body, {
      signal: handlers.signal, onActivity: handlers.onActivity, idleTimeoutMs: 120_000,
      ...(headers ? { headers } : {}),
      onEvent: (event, data) => {
        if (event === 'delta') {
          const payload = data as SseDeltaEventPayload | null;
          if (typeof payload?.text === 'string') { receivedAnything = true; handlers.onDelta?.(payload.text); }
        } else if (event === 'restart') {
          receivedAnything = true;
          handlers.onRestart?.();
        } else if (event === 'progress') {
          const payload = data as SseProgressEventPayload | null;
          handlers.onProgress?.(String(payload?.stage || ''), String(payload?.topic || ''));
        } else if (event === 'judgement' && mode === 'checkpoint') {
          receivedAnything = true;
          const payload = data as SseJudgementEventPayload | null;
          const judged = payload && 'judgement' in payload
            ? payload.judgement : (payload as SseCheckpointJudgement | null);
          if (judged) handlers.onJudgement?.(judged);
        } else if (event === 'final') {
          receivedAnything = true;
          const payload = data as SseFinalEventPayload<T> | null;
          result = (payload?.data ?? payload) as T | null;
        } else if (event === 'error') {
          receivedAnything = true;
          const payload = data as SseErrorEventPayload | null;
          serverError = { code: payload?.code, status: payload?.status, message: String(payload?.message || errorFallback) };
          if (mode === 'checkpoint') settleReject(asServerError(serverError));
        } else if (event === 'done') {
          // done 是服务端「本轮已完整结束」的显式信号：所有模式都据此收尾，不再等 TCP EOF
          // （代理/浏览器可能在 final+done 后不立刻关连接，旧实现要等到 idle 超时才报错）。
          settleOnEnd();
        }
      }
    }).then(
      () => settleOnEnd(),
      (error) => {
        if (settled) return;
        // final 已到（结果完整）之后连接才被代理截断/重置：按成功收尾，不能当 partialStream
        // 把已经到手的完整回复丢掉（2026-12-20 P0：final 已到 + 流尾异常 → 旧实现 reject）。
        if (result !== null) { settled = true; resolve(result); return; }
        settled = true;
        if (mode === 'checkpoint') {
          reject(Object.assign(error instanceof Error ? error : new Error('提交失败'), { transport: !receivedAnything }));
          return;
        }
        const e = error as { partialStream?: boolean; transport?: boolean; serverError?: boolean; cancelled?: boolean };
        if (receivedAnything) e.partialStream = true;
        else if (!e.serverError && !e.cancelled) e.transport = true;
        reject(error);
      }
    );
  });
}

export const aiTeachingAPI = {
  async startSession(taskId: string, mode?: 'tutor' | 'review', options?: { allowWebSupplement?: boolean }): Promise<TeachingSession> {
    const result = await api.post(`/ai-teaching/tasks/${taskId}/session`, {
      ...(mode ? { mode } : {}),
      // 闭卷模式（2026-11-23 同轮复调配套）：仅显式 false 时下发（缺省允许联网补充）
      ...(options?.allowWebSupplement === false ? { allowWebSupplement: false } : {}),
    }, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /** 到期复习清单（复习闭环） */
  async getReviewDue(): Promise<ReviewDueItem[]> {
    return (await api.get('/ai-teaching/review/due')).data?.items || [];
  },

  /** 24–72h 延迟保持探针：到期清单（不含答案键） */
  async getRetentionProbesDue(): Promise<RetentionProbeDueItem[]> {
    return (await api.get('/ai-teaching/retention/probes/due')).data?.items || [];
  },

  /** 延迟保持探针：作答（未通过时后端会降级掌握度） */
  async answerRetentionProbe(probeId: string, answer: string): Promise<RetentionProbeAnswerResult> {
    const result = await api.post(
      `/ai-teaching/retention/probes/${probeId}/answer`, { answer }, { timeout: AI_REQUEST_TIMEOUT }
    );
    return result.data || result;
  },

  /** 开始复习课（mode=review，knowledgeState 注入到期复习点） */
  async startReviewSession(taskId: string): Promise<TeachingSession> {
    const result = await api.post('/ai-teaching/review/sessions', { taskId }, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /** 开始延伸课（mode=extension，#124）：基于已完成的本课做额外学习；不结算任务，一期只观测。 */
  async startExtensionSession(taskId: string): Promise<TeachingSession> {
    const result = await api.post(`/ai-teaching/tasks/${taskId}/extension-session`, {}, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /**
   * 非流式发送（也是流式失败后的回退通道）。
   * options.signal 必须支持：回退请求最长可跑几十秒，用户点「停止」时要能真正中止它（#111）。
   * options.images：随消息发给老师的图片（视觉通道，压缩后的 data URL，最多 4 张）。
   */
  async sendMessage(
    sessionId: string,
    message: string,
    revision: number,
    options?: { timeout?: number; signal?: AbortSignal; idempotencyKey?: string; images?: TeachingMessageImage[] }
  ): Promise<MessageResult> {
    const result = await api.post(
      `/ai-teaching/sessions/${sessionId}/messages`,
      { message, revision, ...(options?.images?.length ? { images: options.images } : {}) },
      {
        timeout: options?.timeout ?? AI_REQUEST_TIMEOUT,
        ...(options?.signal ? { signal: options.signal } : {}),
        headers: { 'Idempotency-Key': options?.idempotencyKey || createTeachingIdempotencyKey('msg') },
      }
    );
    return result.data || result;
  },

  /**
   * SSE 流式发送消息：delta 事件逐段回调 onDelta，final 事件返回完整 MessageResult。
   * 失败时 reject，错误对象携带来源标记：
   * - transport=true：连接层失败且未收到任何内容，调用方可安全重发（非流式）
   * - serverError=true：服务端业务失败（event: error），不可重发
   * - partialStream=true：已收到部分内容后断连，不可重发
   */
  async streamSendMessage(
    sessionId: string, message: string, revision: number,
    handlers: { onDelta: (text: string) => void; onRestart?: () => void; onProgress?: (stage: string, topic: string) => void; onActivity?: () => void; signal?: AbortSignal; idempotencyKey?: string; images?: TeachingMessageImage[] }
  ): Promise<MessageResult> {
    return streamRequest<MessageResult>(
      `/ai-teaching/sessions/${sessionId}/messages`,
      { message, revision, ...(handlers.images?.length ? { images: handlers.images } : {}) }, handlers,
      { mode: 'message', errorFallback: '生成失败',
        headers: { 'Idempotency-Key': handlers.idempotencyKey || createTeachingIdempotencyKey('msg') } }
    );
  },

  /** 恢复续讲（resume-continue）：无学生新输入，后端跑纯续讲回合；不落库伪用户消息、不污染历史。 */
  async streamContinueSession(
    sessionId: string, revision: number,
    handlers: { onDelta: (text: string) => void; onRestart?: () => void; onActivity?: () => void; signal?: AbortSignal; idempotencyKey?: string }
  ): Promise<MessageResult> {
    return streamRequest<MessageResult>(
      `/ai-teaching/sessions/${sessionId}/continue`, { revision }, handlers,
      { mode: 'message', errorFallback: '恢复续讲失败',
        headers: { 'Idempotency-Key': handlers.idempotencyKey || createTeachingIdempotencyKey('cont') } }
    );
  },

  async sendPeerMessage(sessionId: string, message: string): Promise<PeerMessageResult> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/peer/messages`, { message }, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /**
   * SSE 流式伴学消息：final 事件返回完整结果；
   * 失败标记与 streamSendMessage 一致（transport 可安全回退，serverError 不可）。
   */
  async streamSendPeerMessage(
    sessionId: string, message: string, handlers: { signal?: AbortSignal }
  ): Promise<PeerMessageResult> {
    return streamRequest<PeerMessageResult>(
      `/ai-teaching/sessions/${sessionId}/peer/messages`, { message }, handlers,
      { mode: 'peer', errorFallback: '生成失败' }
    );
  },

  async endSession(sessionId: string, revision: number): Promise<EndSessionResponse> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/end`, { revision }, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /** 调整建议处置埋点（保留/稍后再看/预览/已采用）：只记账不执行，见后端 advisory-response 端点 */
  async recordAdvisoryResponse(
    sessionId: string, action: 'keep' | 'later' | 'preview' | 'adopt'
  ): Promise<void> {
    await api.post(`/ai-teaching/sessions/${sessionId}/advisory-response`, { action });
  },

  async pauseSession(sessionId: string, reason: 'manual' | 'pagehide' | 'hidden', revision: number): Promise<number> {
    return (await api.post(`/ai-teaching/sessions/${sessionId}/pause`, { reason, revision })).data?.revision;
  },

  async resumeSession(sessionId: string, revision: number): Promise<number> {
    return (await api.post(`/ai-teaching/sessions/${sessionId}/resume`, { revision })).data?.revision;
  },

  async finalizeSession(
    sessionId: string, payload: FinalizeSessionRequest, operationId = finalizationKey()
  ): Promise<FinalizationResult> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/finalize`, payload, {
      timeout: AI_REQUEST_TIMEOUT, headers: { 'Idempotency-Key': operationId }
    });
    return result.data || result;
  },

  async getFinalization(sessionId: string): Promise<FinalizationResult> {
    const result = await api.get(`/ai-teaching/sessions/${sessionId}/finalization`);
    return result.data || result;
  },

  /**
   * 降级总结手动重生成：后端守卫同步判定（仅完结+已退化+冷却），重活后台执行立即返回。
   * started=true 后由调用方轮询 getSessionDetail 观察 sources 升级 / regeneratedAt 变化。
   */
  async regenerateWrapup(sessionId: string): Promise<RegenerateWrapupResponse> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/wrapup/regenerate`, {});
    return result.data || result;
  },

  /**
   * @param onProgress 每次拿到服务端结算状态时回调（首个响应 + 每轮轮询）。结算链
   *   （自动关课 → wrapup LLM → 任务结算）实测量级可达数十秒到数分钟，调用方需要
   *   据此展示阶段进度，而不是只拿一个长时间静默的 Promise（#115 复测：60s 零反馈）。
   */
  async finalizeSessionReliably(
    sessionId: string,
    payload: FinalizeSessionRequest,
    onProgress?: (result: FinalizationResult) => void
  ): Promise<FinalizationResult> {
    let result: FinalizationResult;
    try {
      result = await this.finalizeSession(sessionId, payload, finalizationKey());
    } catch (error) {
      // 「现在根本结不了」的明确拒绝必须原样抛出：吞掉原文换成 getFinalization 的
      // not_started，用户只会看到无行动指引的「课堂结束处理尚未完成」（#115 稳定复现
      // 的根因——收束门禁 409「老师刚提了一个问题/检查点未答」被这条补偿分支吃掉）。
      // 幂等键复用等其他 409 不在此列：服务端可能已收束、只差键不一致，仍走下方补偿。
      const errorCode = String(
        (error as { code?: string })?.code
        || (error as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
        || ''
      );
      if (FINALIZATION_UNACTIONABLE_ERROR_CODES.has(errorCode)) throw error;
      const recovered = await this.getFinalization(sessionId).catch(() => null);
      // 连结算状态都拿不到：无法安全补偿，原样抛出。
      if (!recovered) throw error;
      // 首次失败但服务端已有结算状态：落到下方统一的「未完成则换新 key 补一次」补偿。
      // P1 修复：原实现在这里只要步骤未完成且非 processing 就直接 throw，
      // 导致下面那段换新 Idempotency-Key 的补偿分支永远不可达（用户点了也白点）。
      result = recovered;
    }

    /* 轮询窗口对齐后端收尾预算（2026-10-02 完课 7 分钟假失败修复）：
       收尾链在服务端同步执行——wrapup LLM 实测单次可达 6.8 分钟（后端已加 8 分钟硬帽，
       归因另有 90s 硬帽）；而首次 POST 受 AI_REQUEST_TIMEOUT(5min) 约束必然先断，
       走到这里时窗口只剩 60s 旧值，于是「服务端 6 分钟后成功、前端 1 分钟就报尚未完成」。
       窗口放到 11 分钟（8min wrapup + 90s 归因 + 落库余量）。 */
    const deadline = Date.now() + 660_000;
    const reportProgress = (state: FinalizationResult) => {
      // 进度回调只服务于展示，不能反过来打断结算（回调里抛错就吞掉继续轮询）
      try { onProgress?.(state); } catch { /* ignore */ }
    };
    const pollUntilSettled = async (initial: FinalizationResult): Promise<FinalizationResult> => {
      let current = initial;
      reportProgress(current);
      while (current.status === 'processing' && Date.now() < deadline) {
        await wait(current.pollAfterMs || 1500);
        current = await this.getFinalization(sessionId);
        reportProgress(current);
      }
      return current;
    };
    result = await pollUntilSettled(result);

    if (!finalizationStepCompleted(result, payload.action)) {
      const targetStep = payload.action === 'end_only'
        ? result.finalization?.sessionClosure
        : payload.action === 'complete_task'
          ? result.finalization?.taskCompletion
          : result.finalization?.reviewCompletion;
      if (targetStep === 'not_started' || targetStep === 'skipped') {
        // 此重试携带「服务端当前 revision」——属于不同的课堂结束请求，必须换新的 Idempotency-Key。
        // 复用同一 key + 变更 revision 会被后端以 FINALIZATION_IDEMPOTENCY_KEY_REUSED(409) 拒绝。
        result = await this.finalizeSession(sessionId, {
          ...payload,
          revision: result.revision
        }, finalizationKey());
        result = await pollUntilSettled(result);
      }
    }
    if (!finalizationStepCompleted(result, payload.action)) {
      const error = new Error(result.finalization?.lastErrorCode || '课堂结束处理尚未完成');
      (error as Error & { finalization?: FinalizationResult }).finalization = result;
      throw error;
    }
    return result;
  },

  async resetSession(sessionId: string, revision: number): Promise<number> {
    return (await api.post(`/ai-teaching/sessions/${sessionId}/reset`, { revision })).data?.revision;
  },

  async getState(): Promise<LearningState | null> {
    return (await api.get('/ai-teaching/state')).data || null;
  },

  async getTrends(days = 7): Promise<TeachingTrendPoint[]> {
    return (await api.get(`/ai-teaching/trends?days=${days}`)).data || [];
  },

  async getActiveSessions(taskId?: string): Promise<ActiveSessionInfo[]> {
    const url = taskId ? `/ai-teaching/sessions/active?taskId=${taskId}` : '/ai-teaching/sessions/active';
    return (await api.get(url)).data || [];
  },

  async getHistory(): Promise<SessionHistoryItem[]> {
    return (await api.get('/ai-teaching/sessions/history')).data || [];
  },

  async getSessionDetail(sessionId: string): Promise<SessionDetail | null> {
    return (await api.get(`/ai-teaching/sessions/${sessionId}/detail`)).data || null;
  },

  async getLatestTaskEvaluation(taskId: string): Promise<TaskEvaluationDetail | null> {
    return (await api.get(`/ai-teaching/tasks/${taskId}/evaluation/latest`)).data || null;
  },

  async submitCheckpoint(sessionId: string, checkpointId: string, payload: CheckpointSubmitPayload, revision: number, idempotencyKey?: string): Promise<CheckpointSubmitResult> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/checkpoints/${checkpointId}/submit`,
      { ...payload, revision }, {
        timeout: AI_REQUEST_TIMEOUT,
        headers: { 'Idempotency-Key': idempotencyKey || createTeachingIdempotencyKey(`cp-${checkpointId}`) },
      });
    return result.data || result;
  },

  /** SSE 流式提交检查点：先推 `judgement`（代码裁决），再推讲解 `delta`，最后 `final`。
   *  失败语义同 streamSendMessage：transport=未收到任何内容可回退；serverError=业务失败不可重发。 */
  async streamSubmitCheckpoint(
    sessionId: string, checkpointId: string, payload: CheckpointSubmitPayload, revision: number,
    handlers: {
      onJudgement?: (judgement: SseCheckpointJudgement) => void;
      onDelta?: (text: string) => void;
      onRestart?: () => void;
      /** 传输层活动（含 `: hb` 心跳注释行）：讲解回合 final 前可整段无字节，心跳也要喂上层停滞看门狗。 */
      onActivity?: () => void;
      signal?: AbortSignal;
      idempotencyKey?: string;
    } = {}
  ): Promise<CheckpointSubmitResult> {
    return streamRequest<CheckpointSubmitResult>(
      `/ai-teaching/sessions/${sessionId}/checkpoints/${checkpointId}/submit/stream`,
      { ...payload, revision }, handlers,
      {
        mode: 'checkpoint', errorFallback: '提交失败',
        // 同 streamSendMessage：讲解回合 final 前可整段无字节，60s 默认会误杀慢回合（后端每 15s 一条 `: hb`）。
        headers: { 'Idempotency-Key': handlers.idempotencyKey || createTeachingIdempotencyKey(`cp-${checkpointId}`) },
      }
    );
  }
};

export default aiTeachingAPI;
