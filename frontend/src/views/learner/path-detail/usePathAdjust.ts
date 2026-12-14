/**
 * 路径详情页「调整路径」弹窗：三场景门控、reshape 范围、409 课堂清场、
 * AI 诊断建议与确认执行。
 *
 * 从 V2LearningPathDetail.vue 拆出；请求参数、提示文案、清场后自动重试的闭环
 * 与后端错误码处理逐条保持一致。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { learningAPI } from '@/api/learning';
import type { ReplanSignalDTO } from '@/api/learning';
import { toast } from '@/utils/toast';
import {
  adjustEntryAllowedByPolicy,
  adjustPolicyBlockReason,
  getReplanActionText,
  getReplanPriorityText,
  getReplanRecommendationText,
  getReplanReasonCodeLabels,
  getReplanScopeText,
  recommendedAdjustEntry,
  replanModeForRecommendation,
  type LearnerAdjustEntry,
  type PathAdjustmentPolicyLike,
} from '@/utils/replanSignal';
import { stageNo, stageStatusRaw, stageTasks } from '@/views/learner/path-detail/pathDetailView';
import { sessionStatusLabel } from '@/views/learner/path-detail/pathDetailView';
import type { PathDetailRecord, PathStageRow } from '@/views/learner/path-detail/types';

type AdjustMode = 'rebuild' | 'reshape' | 'auto' | null;

export interface BlockingSession {
  sessionId?: string;
  taskTitle?: string;
  topic?: string;
  status?: string;
}

interface ReplanProjection {
  mastery?: { strugglingConcepts?: string[] };
  adjustmentEvidence?: { strugglingConcepts?: string[] };
}

interface ReplanPreviewRequest {
  reason?: string;
  stageNumber?: number;
  evidence?: {
    replanSignal?: ReplanSignalDTO | null;
    learnerReplanProjection?: ReplanProjection | null;
  };
}

interface ReplanPreviewPayload {
  status?: string;
  enabled?: boolean;
  message?: string;
  signal?: ReplanSignalDTO | null;
  request?: ReplanPreviewRequest | null;
  data?: ReplanPreviewPayload;
}

interface AbandonResult {
  success?: boolean;
  message?: string;
  error?: { message?: string };
  data?: {
    cleared?: Array<{ sessionId?: string }>;
    remaining?: BlockingSession[];
  };
}

interface AdjustDeps {
  pathId: Readonly<{ value: string }>;
  path: Readonly<{ value: PathDetailRecord | null }>;
  stages: Readonly<{ value: PathStageRow[] }>;
  hasLearningProgress: Readonly<{ value: boolean }>;
  load: (silent?: boolean) => Promise<void>;
  schedulePoll: () => void;
  refreshRollbackAvailability: () => Promise<void>;
}

/** 调整闭环里的失败/清理提示多处复用，收成单源避免改一处漏一处 */
const ADJUST_FAIL_MSG = '调整失败，请稍后再试';
const LESSON_END_FAIL_MSG = '结束课堂失败，请稍后再试';
const LESSON_CLEANED_MSG = '课堂已清理，正在重新提交调整…';

function apiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err !== 'object' || err === null) return fallback;
  const e = err as {
    message?: string;
    response?: { data?: { error?: { message?: string } } };
  };
  return e.response?.data?.error?.message || e.message || fallback;
}

function errorResponse(err: unknown): { status?: number; code?: string; sessions?: BlockingSession[] } {
  if (typeof err !== 'object' || err === null) return {};
  const e = err as {
    response?: {
      status?: number;
      data?: { error?: { code?: string; details?: { sessions?: BlockingSession[] } } };
    };
  };
  return {
    status: e.response?.status,
    code: e.response?.data?.error?.code,
    sessions: e.response?.data?.error?.details?.sessions,
  };
}

export function usePathAdjust(deps: AdjustDeps) {
  const {
    pathId,
    path,
    stages,
    hasLearningProgress,
    load,
    schedulePoll,
    refreshRollbackAvailability,
  } = deps;

  /* ---------- 调整策略门控 ---------- */
  /** 调整策略门控：后端随路径下发 adjustmentPolicy（旧路径无此字段 = 不限制，全放行）。
      口径照抄后端动作语义：rebuild/auto 落 replan，reshape 落 expand/compress（详见 replanSignal.ts）。 */
  const adjustPolicy = computed<PathAdjustmentPolicyLike | null>(() => (path.value?.adjustmentPolicy ?? null));
  // 策略说 replan 时，有学习记录才推荐 AI 诊断；还没开始学则推荐整条重排——
  // 零进度下 AI 没有诊断依据（预览只会回 keep），推荐它等于把人送进死路。
  const recommendedEntry = computed<LearnerAdjustEntry | null>(() => {
    const rec = recommendedAdjustEntry(adjustPolicy.value);
    return rec === 'auto' && !hasLearningProgress.value ? 'rebuild' : rec;
  });

  function adjustEntryAllowed(entry: LearnerAdjustEntry): boolean {
    if (!adjustEntryAllowedByPolicy(adjustPolicy.value, entry)) return false;
    // 零进度：AI 诊断没有学习证据，只会在预览里回「无需调整」；入口禁用并说明原因。
    if (entry === 'auto' && !hasLearningProgress.value) return false;
    return true;
  }
  /** 禁用原因（一行副文案 + title tooltip）；未禁用返回空串 */
  function adjustEntryBlockReason(entry: LearnerAdjustEntry): string {
    // 策略禁用优先：它说明的是「这条路径当前只开放什么」，比零进度提示更根本。
    if (!adjustEntryAllowedByPolicy(adjustPolicy.value, entry)) {
      return adjustPolicyBlockReason(adjustPolicy.value, entry);
    }
    if (entry === 'auto' && !hasLearningProgress.value) {
      return '还没有学习记录，暂无法诊断。';
    }
    return '';
  }
  /** 策略推荐入口（含放行校验）：弹窗默认选中 + 场景卡「推荐」引导标记 */
  function isRecommendedEntry(entry: LearnerAdjustEntry | null): boolean {
    return !!entry && recommendedEntry.value === entry && adjustEntryAllowed(entry);
  }

  /* ---------- 弹窗状态 ---------- */
  const adjustDialogOpen = ref(false);
  /* Esc 关闭调整弹窗（批18）：此前只能点遮罩/关闭钮 */
  function onAdjustDialogKey(e: KeyboardEvent) {
    if (e.key === 'Escape') adjustDialogOpen.value = false;
  }
  watch(adjustDialogOpen, (open) => {
    if (open) window.addEventListener('keydown', onAdjustDialogKey);
    else window.removeEventListener('keydown', onAdjustDialogKey);
  });
  onBeforeUnmount(() => window.removeEventListener('keydown', onAdjustDialogKey));

  const adjustText = ref('');
  const adjusting = ref(false);
  const adjustMode = ref<AdjustMode>(null);
  /** reshape 调整范围：'next'（仅当前活动阶段，默认/老行为）| 'rest'（当前及之后所有未学阶段）| 'from'（自选起始阶段） */
  const adjustScope = ref<'next' | 'rest' | 'from'>('next');
  /** reshape 自选起始阶段（stageNumber，仅 adjustScope='from' 时使用） */
  const adjustFromStage = ref<number | null>(null);
  /** 409 拦截：调整范围内未结束课堂清单（来自后端 details.sessions），非空时展示清场视图 */
  const blockingSessions = ref<BlockingSession[]>([]);
  /** 清场中（逐 session 放弃收尾） */
  const clearingSessions = ref(false);
  /** 本次已放弃的课堂 id（清场后自动重试时透传后端，放行其记录被重排覆盖） */
  const clearedSessionIds = ref<string[]>([]);
  /** 上次因课堂拦截而未完成的调整意图（收尾成功后自动重试） */
  const pendingAdjustRetry = ref<(() => Promise<void>) | null>(null);
  /** 清场成功后重试中 */
  const retryingAfterClear = ref(false);
  /** AI 诊断结果（auto 场景）：非空时展示「建议卡」，用户确认后才执行调整 */
  const aiAdvice = ref<{
    signal: ReplanSignalDTO | null;
    projection: ReplanProjection | null;
    reason: string;
    stageNumber: number | null;
  } | null>(null);

  /** 可被选为「从该阶段起调整」的未学阶段（status 非 completed，且不含进行中任务） */
  const reshapeFromOptions = computed(() => stages.value
    .filter((s) => {
      const tasks = stageTasks(s);
      return !tasks.every((t) => t.status === 'completed')
        && !tasks.some((t) => t.status === 'in_progress');
    })
    .map((s) => ({ stageNumber: stageNo(s, 0), title: s.title || s.name || `第 ${stageNo(s, 0)} 阶段` })));

  /** MkSelect 选项：label 与原 option 文案逐字一致，value 保留 stageNumber（number，不做字符串化） */
  const reshapeFromStageOptions = computed<ReadonlyArray<{ value: number | null; label: string }>>(() =>
    reshapeFromOptions.value.map((opt) => ({
      value: opt.stageNumber,
      label: `${opt.stageNumber} 阶段${opt.title ? ` · ${opt.title}` : ''}`,
    }))
  );

  /** 第一个未完成阶段号（用作「从当前起」默认选项） */
  const firstOpenStageNo = computed(() => {
    const idx = stages.value.findIndex((s) => stageStatusRaw(s) !== 'done');
    return idx >= 0 ? stageNo(stages.value[idx], idx) : null;
  });

  /** 第 1 阶段且零进度时，「从当前阶段改到末尾」等价于整条重建，不再单列一个选项 */
  const restScopeEqualsRebuild = computed(() => (firstOpenStageNo.value ?? 1) === 1 && !hasLearningProgress.value);

  /** reshape 范围选择是否可用（需至少存在一个未学阶段，且该阶段无进行中任务） */
  const reshapeScopeUsable = computed(() => stages.value.some((s) => {
    const tasks = stageTasks(s);
    return !tasks.every((t) => t.status === 'completed') && !tasks.some((t) => t.status === 'in_progress');
  }));

  /** 只剩「只改当前阶段」一个可选范围（2026-12-05 走查）：
   *  后续阶段还没生成时，另两项范围都收起，留下一颗孤零零亮蓝框的单选卡——
   *  它既不像选项又在暗示还有别的可选。此态改为一句静默说明 + 阶段内微调的占位符。 */
  const reshapeSingleScope = computed(() => !!restScopeEqualsRebuild.value);

  const adjustPlaceholder = computed(() => {
    if (adjustMode.value === 'rebuild') return '选填：例如排得太短、太偏理论，想多安排实操…';
    if (adjustMode.value === 'reshape') {
      // 占位符必须跟着范围走：范围锁死在当前阶段时，再教「从第 3 阶段起」就自相矛盾。
      if (reshapeSingleScope.value) return '例如：这一阶段理论太多，想多安排些实操，或把顺序倒过来。';
      return '例如：第二阶段太难，想先补基础，或从第 3 阶段起多安排实操。';
    }
    if (adjustMode.value === 'auto') return '例如：最近学得吃力，卡在……。先帮我看看怎么调。';
    return '说说你想怎么调整……';
  });

  const adjustConfirmText = computed(() => {
    if (adjustMode.value === 'rebuild') return hasLearningProgress.value ? '确认重新规划整条路径' : '确认重新规划';
    if (adjustMode.value === 'reshape') return '确认调整未学部分';
    if (adjustMode.value === 'auto') return '先让 AI 诊断';
    return '确认';
  });

  function selectAdjustMode(mode: NonNullable<AdjustMode>) {
    if (!adjustEntryAllowed(mode)) return; // 策略禁用的入口不响应（按钮已 disabled，这里兜底键盘/程序调用）
    adjustMode.value = mode;
    adjustText.value = '';
    aiAdvice.value = null;
    adjustScope.value = 'next';
    adjustFromStage.value = null;
    blockingSessions.value = [];
    pendingAdjustRetry.value = null;
    clearedSessionIds.value = [];
  }

  function openAdjustDialog() {
    adjustMode.value = null;
    adjustText.value = '';
    aiAdvice.value = null;
    adjustScope.value = 'next';
    adjustFromStage.value = null;
    blockingSessions.value = [];
    pendingAdjustRetry.value = null;
    clearedSessionIds.value = [];
    // 回退可用性打开时刷新（paths/iphone/2）：面板内的「回退上次调整」入口与
    // 保障句都要跟随最新快照状态，不吃页面加载时的旧值
    void refreshRollbackAvailability();
    // recommendedMode 默认选中：直接落到推荐场景的填写步（场景选择页仍可「换一种方式」改选）
    const rec = recommendedEntry.value;
    if (rec && adjustEntryAllowed(rec)) adjustMode.value = rec;
    adjustDialogOpen.value = true;
  }

  /** ?adjust=ai 直达：策略禁用 auto 时不直落诊断步，留在场景选择页看原因。 */
  function openAdjustForQuery() {
    openAdjustDialog();
    adjustMode.value = adjustEntryAllowed('auto') ? 'auto' : null;
  }

  /** 实际执行一次调整（mode 已定）；供「提交」与「课堂清场后自动重试」共用 */
  async function runAdjustIntent(mode: NonNullable<AdjustMode>, t: string, fromStageNumber?: number, clearedIds: string[] = []) {
    const cleared = clearedIds.length > 0 ? clearedIds : undefined;
    if (mode === 'rebuild') {
      // 整条重建：显式声明覆盖当前规划（有进度时后端放行 replace-path）
      const res = await learningAPI.regeneratePath(pathId.value, t, { mode: 'rebuild-all', ...(cleared ? { clearedSessionIds: cleared } : {}) });
      adjustDialogOpen.value = false;
      // 空说明是「按原目标重排」，不能再提示“按你的说明”，否则用户没写也会被安上一句说明。
      toast.success(t.trim()
        ? (res?.message || '正在按你的说明重新规划整条路径')
        : '正在按原目标重新规划整条路径');
      schedulePoll();
      setTimeout(() => { void load(true); }, 1500);
    } else if (mode === 'reshape') {
      // 调整剩余：保留已完成，重设计后续
      //   scope='next' → 仅当前活动阶段（老行为）
      //   scope='rest'/'from' → 从某未学阶段起重排到末尾（多阶段）
      const res = await learningAPI.regeneratePath(pathId.value, t, { fromStageNumber, ...(cleared ? { clearedSessionIds: cleared } : {}) });
      adjustDialogOpen.value = false;
      const data = res?.data as { status?: string } | undefined;
      const status = data?.status;
      if (fromStageNumber) {
        // 多阶段重排：后台执行，前端轮询 lifecycle 直到 ready
        toast.success(res?.message || `正在从第 ${fromStageNumber} 阶段起调整后面的部分`);
        schedulePoll();
        setTimeout(() => { void load(true); }, 1500);
      } else if (status === 'redesigned-stage') {
        toast.success(res?.message || '已按你的说明调整当前阶段');
        setTimeout(() => { void load(true); }, 1500);
      } else if (status === 'awaiting-confirmation') {
        toast.info('调整方案已生成，需确认后生效');
      } else {
        toast.success(res?.message || '正在调整当前阶段');
        schedulePoll();
        setTimeout(() => { void load(true); }, 1500);
      }
    } else {
      // 系统按学习情况诊断：先只诊断不执行（previewOnly），把建议展示给用户，确认后再调 confirmAiAdvice 执行
      const result = await learningAPI.requestPathReplan(pathId.value, {
        mode: 'overwrite',
        reason: t,
        triggerSource: 'system',
        previewOnly: true,
      }) as unknown as ReplanPreviewPayload;
      const data = result?.data ?? result;
      if (data?.status === 'awaiting-confirmation' || data?.signal) {
        // 诊断完成：展示 AI 建议卡，等用户确认
        aiAdvice.value = {
          signal: data?.signal ?? data?.request?.evidence?.replanSignal ?? null,
          projection: data?.request?.evidence?.learnerReplanProjection ?? null,
          reason: data?.request?.reason || t,
          stageNumber: data?.request?.stageNumber ?? null,
        };
      } else if (data?.status === 'no-signal') {
        aiAdvice.value = {
          signal: { shouldSuggest: false, recommendation: 'keep', rationale: data?.request?.reason || '当前无需调整路径。' },
          projection: null,
          reason: data?.request?.reason || t,
          stageNumber: null,
        };
      } else if (data?.status === 'redesigned-stage') {
        // 非 preview 执行结果（兜底）
        adjustDialogOpen.value = false;
        toast.success('已结合学习情况调整后续安排');
        setTimeout(() => { void load(true); }, 1500);
      } else {
        aiAdvice.value = {
          signal: { shouldSuggest: false, recommendation: 'keep' },
          projection: null,
          reason: t,
          stageNumber: null,
        };
      }
    }
  }

  /** 409 拦截统一处理（submitAdjust / confirmAiAdvice 两入口共用）：调整范围内有未结束课堂 →
      弹窗内列出，供一键放弃后自动重试原调整；返回是否命中 */
  function handleSessionConflict(err: unknown, retry: () => Promise<void>): boolean {
    const { status, code, sessions } = errorResponse(err);
    if (
      status === 409
      && (code === 'PATH_MUTATION_HAS_OPEN_SESSION' || code === 'PATH_MUTATION_HAS_IN_PROGRESS')
      && Array.isArray(sessions)
      && sessions.length > 0
    ) {
      clearedSessionIds.value = [];
      blockingSessions.value = sessions;
      pendingAdjustRetry.value = retry;
      toast.info(`还有 ${sessions.length} 个未结束课堂，结束它们即可继续调整`);
      return true;
    }
    return false;
  }

  async function submitAdjust() {
    const t = adjustText.value.trim();
    const mode = adjustMode.value;
    if (!mode) return;
    if (!t && mode !== 'rebuild') {
      // 校验提示就在输入框下方：不再飘右上角 toast，把焦点送回输入框即可。
      // 「整条重新规划」允许空说明——直接按原目标重排（后端 rebuild-all 的默认 reason）。
      document.querySelector<HTMLTextAreaElement>('.adjust-dialog__textarea')?.focus();
      return;
    }
    if (adjusting.value) return;
    adjusting.value = true;
    /* 409 重试闭包在 catch 里也引用起点，故声明提到 try 外（const 在 try 内对 catch 不可见） */
    let fromStageNumber: number | undefined;
    try {
      fromStageNumber = mode === 'reshape'
        ? (adjustScope.value === 'rest' && firstOpenStageNo.value
          ? firstOpenStageNo.value
          : (adjustScope.value === 'from' && adjustFromStage.value
            ? adjustFromStage.value
            : undefined))
        : undefined;
      pendingAdjustRetry.value = () => runAdjustIntent(mode, t, fromStageNumber, clearedSessionIds.value);
      await runAdjustIntent(mode, t, fromStageNumber);
    } catch (err) {
      const msg = apiErrorMessage(err, ADJUST_FAIL_MSG);
      // 409：调整范围内有未结束课堂 → 弹窗内列出，供一键放弃后自动重试
      if (handleSessionConflict(err, () => runAdjustIntent(mode, t, fromStageNumber, clearedSessionIds.value))) {
        adjusting.value = false;
        return;
      }
      toast.error(msg);
      // 冲突类错误（有未结束课堂等）保持弹窗打开，用户可改文案或方式
      if (errorResponse(err).status !== 409) {
        adjustMode.value = null;
      }
    } finally {
      adjusting.value = false;
    }
  }

  /** 记录本次清场已放弃的课堂 id（透传后端放行记录覆盖） */
  function recordClearedSessions(res: AbandonResult) {
    const cleared = res?.data?.cleared;
    if (Array.isArray(cleared) && cleared.length) {
      const ids = cleared.map((c) => c.sessionId).filter((id): id is string => !!id);
      clearedSessionIds.value = [...new Set([...clearedSessionIds.value, ...ids])];
    }
  }

  /** 一键收尾单个挡路课堂（放弃）并自动重试调整 */
  async function clearSessionAndRetry(session: BlockingSession) {
    if (clearingSessions.value || retryingAfterClear.value) return;
    clearingSessions.value = true;
    try {
      const sessionId = session?.sessionId;
      const res = await learningAPI.abandonOpenSessions(pathId.value, { sessionIds: sessionId ? [sessionId] : undefined }) as AbandonResult;
      recordClearedSessions(res);
      if (res?.success !== false) {
        toast.success(res?.message || '已结束该课堂');
      } else {
        toast.error(res?.error?.message || LESSON_END_FAIL_MSG);
      }
      // 重新拉取仍挡路的课堂
      const leftover = res?.data?.remaining || [];
      if (leftover.length === 0) {
        blockingSessions.value = [];
        if (pendingAdjustRetry.value) {
          retryingAfterClear.value = true;
          toast.info(LESSON_CLEANED_MSG);
          await pendingAdjustRetry.value();
        }
      } else {
        blockingSessions.value = leftover;
      }
    } catch (err) {
      toast.error(apiErrorMessage(err, LESSON_END_FAIL_MSG));
    } finally {
      clearingSessions.value = false;
      retryingAfterClear.value = false;
    }
  }

  /** 一键收尾全部挡路课堂（放弃）并自动重试调整 */
  async function clearAllSessionsAndRetry() {
    if (clearingSessions.value || retryingAfterClear.value) return;
    if (!pendingAdjustRetry.value) return;
    clearingSessions.value = true;
    try {
      const res = await learningAPI.abandonOpenSessions(pathId.value) as AbandonResult;
      recordClearedSessions(res);
      if (res?.success !== false) {
        toast.success(res?.message || '已结束未完成课堂');
      }
      const leftover = res?.data?.remaining || [];
      if (leftover.length === 0) {
        blockingSessions.value = [];
        retryingAfterClear.value = true;
        toast.info(LESSON_CLEANED_MSG);
        await pendingAdjustRetry.value();
      } else {
        blockingSessions.value = leftover;
        toast.error(`还有 ${leftover.length} 个课堂未能结束，请稍后重试`);
      }
    } catch (err) {
      toast.error(apiErrorMessage(err, LESSON_END_FAIL_MSG));
    } finally {
      clearingSessions.value = false;
      retryingAfterClear.value = false;
    }
  }

  function dismissBlockingSessions() {
    blockingSessions.value = [];
    pendingAdjustRetry.value = null;
    clearedSessionIds.value = [];
  }

  /** AI 建议展示所需派生文案（signal → 中文解释） */
  const aiAdviceSignal = computed(() => aiAdvice.value?.signal || null);
  const aiRecommendationText = computed(() => getReplanRecommendationText(aiAdviceSignal.value?.recommendation));
  const aiActionText = computed(() => getReplanActionText(aiAdviceSignal.value));
  const aiPriorityText = computed(() => getReplanPriorityText(aiAdviceSignal.value?.priority));
  const aiScopeText = computed(() => getReplanScopeText(aiAdviceSignal.value?.scope));
  const aiReasonLabels = computed(() => getReplanReasonCodeLabels(aiAdviceSignal.value?.reasonCodes || []));
  const aiStrugglingConcepts = computed(() => {
    const proj = aiAdvice.value?.projection;
    return proj?.mastery?.strugglingConcepts || proj?.adjustmentEvidence?.strugglingConcepts || [];
  });

  /** 采纳 AI 建议：携带诊断 reason 真正执行 replan */
  async function confirmAiAdvice() {
    if (!aiAdvice.value || adjusting.value) return;
    adjusting.value = true;
    try {
      const result = await learningAPI.requestPathReplan(pathId.value, {
        mode: replanModeForRecommendation(aiAdvice.value.signal?.recommendation),
        reason: aiAdvice.value.reason,
        triggerSource: 'system',
        requireConfirmation: false,
        ...(aiAdvice.value.stageNumber ? { stageNumber: aiAdvice.value.stageNumber } : {}),
        ...(clearedSessionIds.value.length ? { clearedSessionIds: [...clearedSessionIds.value] } : {}),
      }) as unknown as ReplanPreviewPayload;
      const data = result?.data ?? result;
      clearedSessionIds.value = [];
      adjustDialogOpen.value = false;
      aiAdvice.value = null;
      if (data?.status === 'redesigned-stage') {
        toast.success('已按 AI 建议调整后续安排');
        setTimeout(() => { void load(true); }, 1500);
      } else if (data?.enabled === false && data?.status === 'awaiting-confirmation') {
        toast.info('诊断状态已变化，请重试');
      } else {
        toast.success('已按 AI 建议调整');
        schedulePoll();
        setTimeout(() => { void load(true); }, 1500);
      }
    } catch (err) {
      // 与 submitAdjust 对齐：409 课堂拦截复用「清场 → 自动重试」闭环（重试时 aiAdvice 仍在，原诊断 reason 原样再执行）
      if (handleSessionConflict(err, () => confirmAiAdvice())) {
        adjusting.value = false;
        return;
      }
      toast.error(apiErrorMessage(err, ADJUST_FAIL_MSG));
    } finally {
      adjusting.value = false;
    }
  }

  /** 关闭诊断建议视图（返回填写态或关闭弹窗） */
  function dismissAiAdvice() {
    aiAdvice.value = null;
    adjustMode.value = null;
    adjustDialogOpen.value = false;
  }

  return {
    adjustPolicy,
    recommendedEntry,
    adjustEntryAllowed,
    adjustEntryBlockReason,
    isRecommendedEntry,
    adjustDialogOpen,
    adjustText,
    adjusting,
    adjustMode,
    adjustScope,
    adjustFromStage,
    blockingSessions,
    clearingSessions,
    clearedSessionIds,
    pendingAdjustRetry,
    retryingAfterClear,
    aiAdvice,
    reshapeFromOptions,
    reshapeFromStageOptions,
    firstOpenStageNo,
    restScopeEqualsRebuild,
    reshapeScopeUsable,
    reshapeSingleScope,
    adjustPlaceholder,
    adjustConfirmText,
    selectAdjustMode,
    openAdjustDialog,
    openAdjustForQuery,
    runAdjustIntent,
    submitAdjust,
    clearSessionAndRetry,
    clearAllSessionsAndRetry,
    dismissBlockingSessions,
    sessionStatusLabel,
    aiAdviceSignal,
    aiRecommendationText,
    aiActionText,
    aiPriorityText,
    aiScopeText,
    aiReasonLabels,
    aiStrugglingConcepts,
    confirmAiAdvice,
    dismissAiAdvice,
  };
}

export type PathAdjust = ReturnType<typeof usePathAdjust>;
