import api, { AI_REQUEST_TIMEOUT } from '../utils/api';
import { streamSsePost } from '../utils/sse';
import { FINALIZATION_REQUEST_TIMEOUT_MS, runFinalizeSessionReliably } from './teachingFinalizeReliable';
import type {
  ActiveSessionInfo, CheckpointSubmitPayload, CheckpointSubmitResult, EndSessionResponse, FinalizationResult,
  FinalizeSessionRequest, LearningState, MessageResult, PeerMessageResult, RegenerateWrapupResponse,
  RetentionProbeAnswerResult, RetentionProbeDueItem, ReviewDueItem, SessionDetail, SessionHistoryItem,
  SseBoardEventPayload, SseCheckpointJudgement, SseDeltaEventPayload, SseErrorEventPayload, SseFinalEventPayload,
  SseJudgementEventPayload, SseProgressEventPayload, StudentBoardPayload, TaskEvaluationDetail, TeachingMessageImage,
  TeachingSession, TeachingTrendPoint,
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

interface StreamErrorInfo { code?: string; status?: number; message: string }
const asServerError = (info: StreamErrorInfo) => Object.assign(new Error(info.message), {
  code: info.code, status: info.status, serverError: true
});

interface StreamHandlers {
  onDelta?: (text: string) => void;
  onRestart?: () => void;
  onProgress?: (stage: string, topic: string) => void;
  onBoard?: (board: StudentBoardPayload) => void;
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
        } else if (event === 'board') {
          const payload = data as SseBoardEventPayload | null;
          if (payload && 'board' in payload && payload.board) {
            handlers.onBoard?.(payload.board);
          }
        } else if (event === 'final') {
          receivedAnything = true;
          const payload = data as SseFinalEventPayload<T> | null;
          result = (payload?.data ?? payload) as T | null;
          // 异步白板解耦：提供 onBoard 时，收到 final 立即 resolve 让前端解锁输入框，
          // 底层 SSE 静默继续接收随后的 `board` 与 `done` 事件。
          if (mode === 'message' && result !== null && typeof handlers.onBoard === 'function' && !settled) {
            settled = true;
            resolve(result);
          }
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


/** 证据派生真值表（后端只读投影；advisory，不参与 met 硬门）。C3。 */
export interface EvidenceTruthTableBlockedReason { code: string; message: string; }
export interface EvidenceTruthTableEvidenceCard {
  evidenceId: string; sessionId?: string | null; messageId?: number | null;
  criterionId?: string | null; criterionText?: string | null; quoteText?: string | null;
  level?: string | null; independence?: string | null; independent?: boolean;
  correct?: boolean | null; wrongConcept?: string | null; confidence?: number | null;
  status?: string | null; truthCardSourceStatus?: string | null;
  occurredAt?: string | null; counted?: boolean; countedForIndependent?: boolean;
  notCountedReasons?: string[];
}
export interface EvidenceTruthTableKc {
  kcId: string; kcName?: string | null; conceptId?: string | null; truthCardStatus?: string;
  covered: boolean; independent: boolean; learned: boolean; mastered: boolean;
  blockedReasons?: EvidenceTruthTableBlockedReason[];
  evidence?: EvidenceTruthTableEvidenceCard[];
}
export interface EvidenceTruthTableView {
  version?: string; generatedAt?: string; advisory?: boolean; hardGate?: boolean;
  pathTitle?: string | null;
  labels?: { covered?: string; independent?: string; learned?: string; mastered?: string };
  kcs: EvidenceTruthTableKc[];
  totals?: { totalKcs?: number; covered?: number; independent?: number; learned?: number; mastered?: number; needsReviewRows?: number; ignoredRetentionProbeRows?: number; };
  blockedReasons?: Array<EvidenceTruthTableBlockedReason & { count?: number; kcIds?: string[] }>;
  evidenceCards?: EvidenceTruthTableEvidenceCard[];
  note?: string;
}
/** A10（学习者决定）：课后/路径调整可展示的课堂补充发现；state=accepted 表示学习者已采纳。 */
export interface AdoptableEmergentCandidate {
  candidateId: string; label: string; claim: string; kind: string; quote: string; sessionId: string;
  taskId: string | null; anchorKc: string | null; anchorNodeId: string | null; anchorNodeLabel: string | null;
  state: 'pending' | 'accepted';
}
/** A10：learner-accept 返回（accepted=后端实际采纳的 id；skipped 仅诊断用）。 */
export interface EmergentCandidateAcceptResult { accepted: string[]; skipped?: Array<{ candidateId: string; reason?: string }>; }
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
    options?: { timeout?: number; signal?: AbortSignal; idempotencyKey?: string; images?: TeachingMessageImage[]; meta?: Record<string, unknown> }
  ): Promise<MessageResult> {
    const result = await api.post(
      `/ai-teaching/sessions/${sessionId}/messages`,
      { message, revision, ...(options?.images?.length ? { images: options.images } : {}), ...(options?.meta ? { meta: options.meta } : {}) },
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
    handlers: { onDelta: (text: string) => void; onRestart?: () => void; onProgress?: (stage: string, topic: string) => void; onBoard?: (board: unknown) => void; onActivity?: () => void; signal?: AbortSignal; idempotencyKey?: string; images?: TeachingMessageImage[]; meta?: Record<string, unknown> }
  ): Promise<MessageResult> {
    return streamRequest<MessageResult>(
      `/ai-teaching/sessions/${sessionId}/messages`,
      { message, revision, ...(handlers.images?.length ? { images: handlers.images } : {}), ...(handlers.meta ? { meta: handlers.meta } : {}) }, handlers,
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
    // 2026-12-22 R19：不能用 AI_REQUEST_TIMEOUT(300s)——它比后端 wrapup 预算短，超时断开连接会
    // 经 acp-context 的 res.close→abortSignal 把服务端正在跑的 wrapup 中止并让重试继承已中止上下文。
    // 超时必须覆盖后端首试+重试（teaching-session-end.ts 的 540s）。
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/finalize`, payload, {
      timeout: FINALIZATION_REQUEST_TIMEOUT_MS, headers: { 'Idempotency-Key': operationId }
    });
    return result.data || result;
  },

  async getFinalization(sessionId: string): Promise<FinalizationResult> {
    // 结算状态是实时读数：带时间戳参数（cache-bust）+ 请求头 no-cache，双保险避免浏览器/代理
    // 缓存旧 processing 快照让轮询原地打转；后端同路返回 Cache-Control: no-store。
    const result = await api.get(`/ai-teaching/sessions/${sessionId}/finalization`, {
      params: { _t: Date.now() },
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    });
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
   * 可靠结算：POST 发出后**同时**只读轮询 GET /finalization（不 await 完 POST 才开始），
   * 任一时刻看到 action 对应步骤 completed 即收尾；细节见 teachingFinalizeReliable.ts。
   * @param onProgress 每次拿到服务端结算状态时回调（首个响应 + 每轮轮询）。结算链
   *   （自动关课 → wrapup LLM → 任务结算）实测量级可达数十秒到数分钟，调用方需要
   *   据此展示阶段进度，而不是只拿一个长时间静默的 Promise（#115 复测：60s 零反馈）。
   */
  async finalizeSessionReliably(
    sessionId: string,
    payload: FinalizeSessionRequest,
    onProgress?: (result: FinalizationResult) => void
  ): Promise<FinalizationResult> {
    return runFinalizeSessionReliably({
      postFinalize: (sid, body, key) => this.finalizeSession(sid, body, key),
      getFinalization: (sid) => this.getFinalization(sid),
      createKey: finalizationKey,
    }, sessionId, payload, onProgress);
  },

  async resetSession(sessionId: string, revision: number): Promise<number> {
    return (await api.post(`/ai-teaching/sessions/${sessionId}/reset`, { revision })).data?.revision;
  },

  async getState(): Promise<LearningState | null> {
    return (await api.get('/ai-teaching/state')).data || null;
  },

  /**
   * 证据派生真值表（只读投影；advisory，不参与 met 硬门）：结课浮层的覆盖/独立/已学会/已掌握
   * 与证据卡数据源。只读 learner_evidence(transfer:evidence)，不从 lessonReport 换算。
   * 失败/旧后端/无权限 → null（fail-open：浮层回退到契约口径，不阻塞收束、不伪造标签）。
   */
  async getEvidenceTruthTable(pathId: string, sessionId?: string | null): Promise<EvidenceTruthTableView | null> {
    try {
      const params: Record<string, string> = { pathId };
      if (sessionId) params.sessionId = sessionId;
      return (await api.get('/ai-teaching/evidence-truth-table', { params })).data || null;
    } catch {
      return null;
    }
  },

  /**
   * A10：学习者可采纳的课堂补充发现（只当前用户/路径；pending 待选 / accepted 已采纳）。
   * fail-open：无 pathId、旧后端、请求失败 → []，不阻塞课后页与调整弹窗（不伪造已采纳）。
   */
  async listAdoptableEmergentCandidates(pathId: string): Promise<AdoptableEmergentCandidate[]> {
    const id = String(pathId || '').trim();
    if (!id) return [];
    try {
      const payload = await api.get('/ai-teaching/emergent-candidates/adoptable', { params: { pathId: id } });
      const data = (payload as { data?: { items?: unknown } } | null)?.data ?? (payload as { items?: unknown } | null);
      const raw = Array.isArray(data?.items) ? data.items : [];
      const out: AdoptableEmergentCandidate[] = [];
      for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as Partial<AdoptableEmergentCandidate>;
        const candidateId = typeof item.candidateId === 'string' ? item.candidateId.trim() : '';
        const label = typeof item.label === 'string' ? item.label.trim() : '';
        if (!candidateId || !label) continue;
        out.push({ ...item, candidateId, label, claim: item.claim || '', kind: item.kind || '', quote: item.quote || '',
          sessionId: item.sessionId || '', taskId: item.taskId ?? null, anchorKc: item.anchorKc ?? null,
          anchorNodeId: item.anchorNodeId ?? null, anchorNodeLabel: item.anchorNodeLabel ?? null,
          state: item.state === 'accepted' ? 'accepted' : 'pending' });
      }
      return out;
    } catch {
      return [];
    }
  },

  /** A10：学习者显式采纳（后端 reviewerRole=learner）。返回后端实际 accepted 的 id；失败抛错（调用方 fail-open）。 */
  async acceptEmergentCandidates(pathId: string, candidateIds: string[]): Promise<EmergentCandidateAcceptResult> {
    const id = String(pathId || '').trim();
    const ids = Array.from(new Set((Array.isArray(candidateIds) ? candidateIds : []).map((c) => String(c || '').trim()).filter(Boolean)));
    if (!id || !ids.length) return { accepted: [] };
    const payload = await api.post('/ai-teaching/emergent-candidates/learner-accept', { pathId: id, candidateIds: ids });
    const data = (payload as { data?: { accepted?: unknown; skipped?: unknown } } | null)?.data ?? (payload as { accepted?: unknown; skipped?: unknown } | null);
    const accepted = Array.isArray(data?.accepted) ? data.accepted.filter((x): x is string => typeof x === 'string') : [];
    return { accepted, ...(Array.isArray(data?.skipped) ? { skipped: data.skipped as Array<{ candidateId: string; reason?: string }> } : {}) };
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

/** 模块级命名导出：等价于 aiTeachingAPI 上同名方法，便于按需导入。 */
export const listAdoptableEmergentCandidates = (pathId: string) => aiTeachingAPI.listAdoptableEmergentCandidates(pathId);
export const acceptEmergentCandidates = (pathId: string, candidateIds: string[]) => aiTeachingAPI.acceptEmergentCandidates(pathId, candidateIds);

export default aiTeachingAPI;
