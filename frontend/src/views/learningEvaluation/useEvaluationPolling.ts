/**
 * LearningEvaluationPage 评估拉取/轮询/降级总结重试（拆分自页面 SFC，行为不变）。
 */
import { onMounted, onUnmounted, ref, type ComputedRef, type Ref } from 'vue';
import { aiTeachingAPI, type SessionDetail } from '@/api/aiTeaching';
import { toast } from '@/utils/toast';
import { extractApiError } from '@/utils/apiError';
import api from '@/utils/api';
import { unwrap } from '@/views/learner/unwrap';

const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 60000;
const FINALIZATION_RETRY_MAX_POLLS = 6;
const FINALIZATION_RETRY_POLL_MS = 30_000;
const REGEN_POLL_INTERVAL_MS = 15000;
const REGEN_POLL_TIMEOUT_MS = 15 * 60 * 1000;

export function useEvaluationPolling(options: {
  sessionId: ComputedRef<string>;
  taskId: ComputedRef<string>;
  pathId?: ComputedRef<string>;
  loading: Ref<boolean>;
  error: Ref<string>;
  taskCompleted: Ref<boolean>;
  nextTask?: Ref<{ id: string; title: string; pathId: string } | null>;
  finalizationRetrying: Ref<boolean>;
  sessionDetail: Ref<SessionDetail | null>;
  EVAL_NOT_FOUND_MSG: string;
  loadRetentionProbeSchedule: () => Promise<void>;
}) {
  const {
    sessionId, taskId, pathId, loading, error, taskCompleted, nextTask, finalizationRetrying,
    sessionDetail, EVAL_NOT_FOUND_MSG, loadRetentionProbeSchedule,
  } = options;

  const pollTimer = ref<number | null>(null);
  let pollStartedAt = 0;
  let pollHiddenAt = 0;
  let pollingActive = false;
  let componentUnmounted = false;
  let taskProbeDone = false;
  let finalizationRetryPolls = 0;

  /* 降级总结手动重试（2026-10-12）：后端守卫同步应答、重活后台执行（硬帽 480s+240s），
     这里触发后按 regeneratedAt 变化轮询收结果，不挂长请求；超时上限对齐后端硬帽留余量 */
  const regenBusy = ref(false);
  const regenPolling = ref(false);
  const regenNotice = ref('');
  let regenTimer: number | null = null;
  let regenStartedAt = 0;
  let regenBaselineAt = '';

  const stopPolling = () => {
    if (pollTimer.value) {
      clearTimeout(pollTimer.value);
      pollTimer.value = null;
    }
    pollingActive = false;
  };

  const shouldContinuePolling = (detail: SessionDetail | null) => {
    if (!detail) return true;
    // 终态/不可恢复状态：停止轮询，展示明确状态（不再空等 60s）
    if (['failed', 'discarded', 'superseded', 'abandoned'].includes(detail.status)) {
      stopPolling();
      error.value = '课堂未能正常完成，暂无可展示的学习反馈。';
      return false;
    }
    if (detail.status === 'finalization_failed') {
      // 后端已有有界自愈（冷却 2 分钟、≤3 次）。这里跟着它多等几轮，
      // 而不是立刻让用户「重新进入」——那等于把自动重试藏起来（#115）。
      if (finalizationRetryPolls < FINALIZATION_RETRY_MAX_POLLS) {
        finalizationRetryPolls += 1;
        finalizationRetrying.value = true;
        error.value = '';
        return true;
      }
      stopPolling();
      finalizationRetrying.value = false;
      error.value = '课堂结算暂未完成，稍后重新进入仍可查看结果。';
      return false;
    }
    finalizationRetrying.value = false;
    finalizationRetryPolls = 0;
    if (['active', 'paused', 'initializing'].includes(detail.status)) {
      stopPolling();
      error.value = '课堂还在进行中，结束后才会生成学习反馈。';
      return false;
    }
    if (!detail.wrapup) return true;
    if (!detail.wrapup.summary?.topicSummary) return true;
    return false;
  };

  /**
   * 课次是否已在路径侧计入完成（2026-11-03 走查 S4-5 根因修复）。
   *
   * 实测：评估页顶部写「本次学习已结束」，同页底部却又递一颗「完成任务」并注明"会推进路径进度"，
   * 而路径页早已把这节算进完成（阶段 1 = 1/2）——同一件事像是没做完，还能再做一遍。
   * 判据不靠页面猜，直接用课次状态（`task.status === 'completed'`），
   * 与 handleAction('continue-task') 里的 P27 探针同源。只探一次，失败按未结算处理（保持原入口）。
   */
  async function probeTaskCompleted() {
    if (taskProbeDone) return;
    taskProbeDone = true;
    try {
      const task = unwrap<{ status?: string; learningPathId?: string; milestone?: { learningPathId?: string } } | null>(await api.get(`/learning/tasks/${taskId.value}`));
      taskCompleted.value = task?.status === 'completed';
      if (taskCompleted.value && nextTask) {
        const pid = String(pathId?.value || task?.learningPathId || task?.milestone?.learningPathId || '').trim();
        if (pid) {
          try {
            const pathData = unwrap<{ milestones?: Array<{ subtasks?: Array<{ id?: string; title?: string; status?: string }>; tasks?: Array<{ id?: string; title?: string; status?: string }> }> } | null>(await api.get(`/learning/paths/${pid}`));
            const flat = (pathData?.milestones || []).flatMap((m) => (m.subtasks || m.tasks || [])).filter((t) => t && t.id);
            const curIdx = flat.findIndex((t) => t.id === taskId.value);
            if (curIdx >= 0 && curIdx + 1 < flat.length) {
              const after = flat.slice(curIdx + 1);
              const target = after.find((t) => t.status !== 'completed') || after[0];
              if (target?.id) {
                nextTask.value = { id: target.id, title: String(target.title || '下一节'), pathId: pid };
              }
            }
          } catch { /* fail-open: no nextTask button */ }
        }
      }
    } catch { /* 探测失败：按未结算处理，不改变既有入口 */ }
  }

  const schedulePoll = (delay = POLL_INTERVAL_MS) => {
    if (!pollingActive || componentUnmounted || document.hidden || pollTimer.value) return;
    pollTimer.value = window.setTimeout(() => {
      pollTimer.value = null;
      void pollEvaluation();
    }, delay);
  };

  /** 轮询快照指纹：状态/消息数/总结可用性都没变时不重赋详情，避免每 2s 让整份报告与对话重渲染。 */
  const detailSignature = (d: SessionDetail | null): string => {
    if (!d) return '';
    const w = d.wrapup;
    const msgs = Array.isArray(d.messages) ? d.messages : [];
    const tail = msgs.length ? msgs[msgs.length - 1] as { timestamp?: string; content?: string } : null;
    return [
      d.status,
      d.revision ?? '',
      msgs.length,
      tail?.timestamp || '',
      typeof tail?.content === 'string' ? tail.content.length : '',
      w?.status || '',
      w?.summary?.topicSummary ? '1' : '0',
      w?.regeneratedAt || '',
    ].join('|');
  };
  const applyDetail = (detail: SessionDetail) => {
    loading.value = false;
    if (detailSignature(sessionDetail.value) === detailSignature(detail)) return false;
    sessionDetail.value = detail;
    return true;
  };

  /* 2026-12-16 性能：轮询优先走轻量结算状态端点（无 messages / teachingState），
     只在会话完成且总结就绪时再取一次完整详情用于报告渲染；旧测试/旧客户端没有
     getFinalization 时回落 getSessionDetail，行为不变。 */
  const canPollFinalization = typeof aiTeachingAPI.getFinalization === 'function';
  async function fetchPollSnapshot(): Promise<{ detail: SessionDetail | null; light: boolean }> {
    if (!canPollFinalization) {
      return { detail: await aiTeachingAPI.getSessionDetail(sessionId.value), light: false };
    }
    const fin = await aiTeachingAPI.getFinalization(sessionId.value);
    const sessionStatus = String(fin?.session?.status || '');
    const status = sessionStatus === 'completed'
      ? 'completed'
      : sessionStatus === 'finalization_failed'
        ? 'finalization_failed'
        : ['failed', 'discarded', 'superseded', 'abandoned'].includes(sessionStatus)
          ? sessionStatus
          : fin?.status === 'failed'
            ? 'finalization_failed'
            : sessionStatus || 'active';
    return {
      detail: { status, wrapup: fin?.wrapup ?? null } as SessionDetail,
      light: true,
    };
  }

  const pollEvaluation = async () => {
    if (!pollingActive || componentUnmounted || document.hidden) return;
    // 结算自动重试期间不套用 60s 总超时：后端冷却 2 分钟/次，窗口由重试轮数约束
    if (!finalizationRetrying.value && Date.now() - pollStartedAt >= POLL_TIMEOUT_MS) {
      stopPolling();
      loading.value = false;
      error.value = '评估生成超时，请稍后重试。';
      return;
    }

    try {
      const snapshot = await fetchPollSnapshot();
      if (componentUnmounted || !pollingActive) return;
      if (!snapshot.detail) throw new Error(EVAL_NOT_FOUND_MSG);
      const detail = snapshot.detail;
      if (!snapshot.light) {
        applyDetail(detail);
      } else if (['failed', 'discarded', 'superseded', 'abandoned'].includes(detail.status)) {
        // 轻量快照也要把终态写回，error 分支才能识别「终态未完成」而不误给重试
        sessionDetail.value = { ...(sessionDetail.value || ({} as SessionDetail)), status: detail.status, wrapup: detail.wrapup ?? null } as SessionDetail;
      }
      void probeTaskCompleted();
      if (shouldContinuePolling(detail)) {
        schedulePoll(finalizationRetrying.value ? FINALIZATION_RETRY_POLL_MS : POLL_INTERVAL_MS);
      } else {
        if (snapshot.light && detail.status === 'completed') {
          try {
            const full = await aiTeachingAPI.getSessionDetail(sessionId.value);
            if (componentUnmounted) return;
            if (full) applyDetail(full);
            else { loading.value = false; error.value = EVAL_NOT_FOUND_MSG; }
          } catch (err: unknown) {
            if (componentUnmounted) return;
            const info = extractApiError(err, '加载评估失败');
            if (info.status === 404 || info.status === 401) {
              loading.value = false;
              error.value = info.message;
            } else {
              // 完整详情瞬时失败：保持 loading 继续轮询，60s 总超时兜底，不留空白页
              schedulePoll();
            }
            return;
          }
        }
        stopPolling();
        loading.value = false;
      }
    } catch (err: unknown) {
      if (componentUnmounted) return;
      // 网络类错误跳过本轮继续轮询（会话可能仍在后台结算），仅确定性失败才终止。
      // 500/502/503 是后端瞬时故障（结算/总结生成期最常见），必须留在可重试分支：
      // 旧实现把 500 与 404/401 并列当终态，一次抖动就让用户看到「加载评估失败」并停轮询，
      // 与后端自动重试窗口相悖。POLL_TIMEOUT_MS 仍是最终兜底。
      const info = extractApiError(err, '加载评估失败');
      if (info.status === 404 || info.status === 401) {
        stopPolling();
        loading.value = false;
        error.value = info.message;
        return;
      }
      schedulePoll();
    }
  };

  const stopRegenPolling = () => {
    if (regenTimer) {
      clearTimeout(regenTimer);
      regenTimer = null;
    }
    regenPolling.value = false;
  };

  const isWrapupDegradedState = (value: string | undefined) => value === 'failed' || value === 'unavailable';

  const wrapupStillDegraded = (detail: SessionDetail | null) => {
    const w = detail?.wrapup;
    if (!w) return false;
    return w.status === 'summary-only'
      || w.sources?.summary === 'fallback'
      || w.summarySource === 'fallback'
      || isWrapupDegradedState(w.sources?.evaluation)
      || isWrapupDegradedState(w.evaluationSource);
  };

  const scheduleRegenPoll = (delay = REGEN_POLL_INTERVAL_MS) => {
    if (!regenPolling.value || componentUnmounted || document.hidden || regenTimer) return;
    regenTimer = window.setTimeout(() => {
      regenTimer = null;
      void pollRegenStatus();
    }, delay);
  };

  const pollRegenStatus = async () => {
    if (!regenPolling.value || componentUnmounted || document.hidden) return;
    if (Date.now() - regenStartedAt >= REGEN_POLL_TIMEOUT_MS) {
      stopRegenPolling();
      regenNotice.value = '重试耗时较长，可稍后刷新页面查看结果';
      return;
    }
    try {
      let detail: SessionDetail | null = null;
      if (canPollFinalization) {
        const fin = await aiTeachingAPI.getFinalization(sessionId.value);
        if (componentUnmounted || !regenPolling.value) return;
        detail = { status: String(fin?.session?.status || fin?.status || 'completed'), wrapup: fin?.wrapup ?? null } as SessionDetail;
        const regenAt = String(fin?.wrapup?.regeneratedAt || '');
        if (regenAt && regenAt !== regenBaselineAt) {
          const full = await aiTeachingAPI.getSessionDetail(sessionId.value).catch(() => null);
          if (componentUnmounted || !regenPolling.value) return;
          if (full) applyDetail(full);
          stopRegenPolling();
          if (wrapupStillDegraded(full ?? detail)) {
            regenNotice.value = '这次重试仍未生成完整总结，可再试一次';
          } else {
            regenNotice.value = '';
            toast.success('学习总结已重新生成');
          }
          return;
        }
        scheduleRegenPoll();
        return;
      }
      detail = await aiTeachingAPI.getSessionDetail(sessionId.value);
      if (componentUnmounted || !regenPolling.value) return;
      if (detail) applyDetail(detail);
      // regeneratedAt 出现/变化 = 后端一轮重生成已落库（时钟无关的落库信号），按产物质量收口
      const regenAt = String(detail?.wrapup?.regeneratedAt || '');
      if (regenAt && regenAt !== regenBaselineAt) {
        stopRegenPolling();
        if (wrapupStillDegraded(detail)) {
          regenNotice.value = '这次重试仍未生成完整总结，可再试一次';
        } else {
          regenNotice.value = '';
          toast.success('学习总结已重新生成');
        }
        return;
      }
      scheduleRegenPoll();
    } catch {
      // 网络抖动跳过本轮继续等（重生成在后台跑），超时分支负责终止
      scheduleRegenPoll();
    }
  };

  const retryWrapup = async () => {
    if (regenBusy.value || regenPolling.value || !sessionId.value) return;
    regenBusy.value = true;
    regenNotice.value = '';
    try {
      regenBaselineAt = String(sessionDetail.value?.wrapup?.regeneratedAt || '');
      const result = await aiTeachingAPI.regenerateWrapup(sessionId.value);
      if (result.started) {
        regenPolling.value = true;
        regenStartedAt = Date.now();
        // 首查走常规间隔：重生成硬帽 8 分钟起步，0ms 立即查必然拿到旧产物
        scheduleRegenPoll();
      } else {
        regenNotice.value = result.skipped || result.error || '暂时无法重试，请稍后再试';
      }
    } catch (err: unknown) {
      regenNotice.value = extractApiError(err, '重试请求失败，请稍后再试').message;
    } finally {
      regenBusy.value = false;
    }
  };

  const handleVisibilityChange = () => {
    if (document.hidden) {
      if (pollingActive) {
        pollHiddenAt = Date.now();
        if (pollTimer.value) {
          clearTimeout(pollTimer.value);
          pollTimer.value = null;
        }
      }
      if (regenTimer) {
        clearTimeout(regenTimer);
        regenTimer = null;
      }
      return;
    }

    if (pollingActive) {
      if (pollHiddenAt) pollStartedAt += Date.now() - pollHiddenAt;
      pollHiddenAt = 0;
      schedulePoll(0);
    }
    if (regenPolling.value) scheduleRegenPoll(0);
  };

  const fetchEvaluation = async () => {
    stopPolling();
    loading.value = true;
    error.value = '';
    pollStartedAt = Date.now();
    pollHiddenAt = 0;
    try {
      const detail = await aiTeachingAPI.getSessionDetail(sessionId.value);
      if (componentUnmounted) return;
      sessionDetail.value = detail;
      // 已结束的会话不会再进轮询，首屏这一跳是它唯一的机会（probeTaskCompleted 自带一次守卫）
      void probeTaskCompleted();
      void loadRetentionProbeSchedule();
      if (!detail) {
        error.value = EVAL_NOT_FOUND_MSG;
        return;
      }

      if (shouldContinuePolling(detail)) {
        pollingActive = true;
        if (document.hidden) pollHiddenAt = Date.now();
        schedulePoll();
      } else {
        stopPolling();
      }
    } catch (err: unknown) {
      // 与轮询分支同口径：5xx 是结算期瞬时故障，先转进轮询（含 60s 总超时兜底），
      // 只对 404/401 这类确定性失败直接报终态。
      const info = extractApiError(err, '加载评估失败');
      if (info.status === 404 || info.status === 401) {
        error.value = info.message;
      } else {
        pollingActive = true;
        pollStartedAt = Date.now();
        if (document.hidden) pollHiddenAt = Date.now();
        schedulePoll();
      }
    } finally {
      // 首拉非 404 失败已转入轮询：保持 loading，避免正文三分支全空最长 60s；
      // 轮询拿到内容/终态或 404/401/超时后再收 loading。
      if (!pollingActive || error.value || sessionDetail.value) loading.value = false;
    }
  };

  onMounted(() => {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    void fetchEvaluation();
  });
  onUnmounted(() => {
    componentUnmounted = true;
    stopPolling();
    stopRegenPolling();
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  });

  return {
    regenBusy, regenPolling, regenNotice, retryWrapup, fetchEvaluation,
    probeTaskCompleted, handleVisibilityChange,
  };
}
