/**
 * 路径详情页的数据装配：详情拉取、生成轮询、KC 补全、回退与调整历史。
 *
 * 从 V2LearningPathDetail.vue 拆出后只搬位置：请求顺序、静默刷新、
 * 轮询熔断阈值、KV 轮询时长与文案全部保持原样。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { learningAPI } from '@/api/learning';
import { toast } from '@/utils/toast';
import { askConfirm } from '@/views/admin/useConfirm';
import { retryOnceOnTransient } from '@/utils/retry';
import { buildGenerationProgress, buildGenerationRetryCopy, isDesignPollingActive } from '@/views/learner/learningPathProgress';
import { resolvePathDisplayTitle } from '@/views/learner/learningPathCardModel';
import { stageStatusRaw, stageTasks } from '@/views/learner/path-detail/pathDetailView';
import { takePrefetchedPathDetail } from './pathDetailCache';
import type { PathDetailRecord, PathReplanLineage, PathStageRow, ReplanSnapshot } from '@/views/learner/path-detail/types';

const REPLAN_MODE_LABELS: Record<string, string> = {
  overwrite: '整条路径重新生成',
  new_version: '生成新版本路径',
};
const REPLAN_TRIGGER_LABELS: Record<string, string> = {
  'goal-conversation': '在目标对话中调整',
  'profile-learner-model-agent': '根据学习画像调整',
  'ai-teaching': '根据课堂表现调整',
  'profile-learner-model': '根据学习画像调整',
  admin: '管理员调整',
  system: '系统自动调整',
  api: '你在页面上调整',
  learn: '学习过程中调整',
  'path-reviewer': '系统检查后调整',
};

/** 后端 replanReason 是审计口径；这里只翻译给学习者看的常见值，未知原因原样保留。 */
export function humanizeLineageReason(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  if (text === '用户选择整条重建') return '你选择了整条重新生成';
  if (text === '太短了，不深入') return '你觉得内容太赶，希望学得更深入';
  return text
    .replace(/（\s*[A-Za-z][^）]*）/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 调整时间取当前这一版路径的创建时间（overwrite 即重新生成的时间）。 */
export function formatLineageTime(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function apiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err !== 'object' || err === null) return fallback;
  const e = err as {
    message?: string;
    response?: { data?: { error?: { message?: string } } };
  };
  return e.response?.data?.error?.message || e.message || fallback;
}

/** 404 代表路径确实不存在（重试不会自愈）；统一兼容已归一化的 status 与原始 axios response。 */
function requestStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as { status?: unknown; response?: { status?: unknown } };
  if (typeof e.status === 'number') return e.status;
  return typeof e.response?.status === 'number' ? e.response.status : null;
}

export function usePathDetailData() {
  const route = useRoute();
  const router = useRouter();
  const pathId = ref(String(route.params.id || ''));

  /* 路由守卫/列表悬停预取会先把详情放进短 TTL 缓存；setup 里 take 走它，首帧直接进入
     有数据的正常态（loading=false），后续 onMounted 的 load() 只做静默刷新。
     2026-12-17 用户走查：此前这里恒为 null + loading=true，切换路径必然先闪一帧整页 loading。 */
  const initialPath = takePrefetchedPathDetail(pathId.value);
  const path = ref<PathDetailRecord | null>(initialPath);
  const lifecycle = ref<import('@/api/learning').GenerationLifecycleDTO | null>(initialPath?.generationLifecycle ?? null);
  /* 生成条副行的「最近一次进展 X 前」需要一个会走的时钟：#112 剩余半——阶段数满后原本文案
     会停 4 分钟，加心跳年龄后用户能看出进程还活着。每次轮询（5s）推进一次，不额外起定时器。 */
  const genNowTick = ref(Date.now());
  const genProgress = computed(() =>
    lifecycle.value ? buildGenerationProgress(lifecycle.value, genNowTick.value) : null
  );
  const loading = ref(!initialPath);
  const loadError = ref(false);
  const loadErrorNotFound = ref(false);
  const retrying = ref(false);
  const openStages = ref<number[]>([]);

  /** 生成中/失败占位行（title 仍是「个性化学习路径」）用目标主题当 H1；正式标题到位/完成态原样用。 */
  const pathTitle = computed(() => {
    const p = path.value;
    if (!p) return '';
    const lc = lifecycle.value;
    if (lc && lc.phase !== 'ready' && lc.canStartLearning !== true) {
      const failed = lc.status === 'failed' || lc.status === 'stale';
      return resolvePathDisplayTitle(p, failed ? 'failed' : 'generating');
    }
    return p.title || p.name || '未命名路径';
  });
  /** KC 映射降级（2026-12-01）：任务已生成但图谱不完整，不能再当“一切正常”展示。 */
  const kcDegraded = computed(() => path.value?.kcStatus?.status === 'degraded');
  const kcRetrying = ref(false);
  let kcPollTimer = 0;

  /** 触发后台补全并轮询详情：最多看 3 分钟，成功后横幅自动消失。已下线路径不允许再触发。 */
  async function retryKcMapping() {
    if (!path.value?.id || kcRetrying.value || pathOffline.value) return;
    kcRetrying.value = true;
    try {
      await learningAPI.retryPathKc(String(path.value.id));
      toast.info('已开始补全知识图谱，完成后会自动更新');
    } catch (error) {
      kcRetrying.value = false;
      toast.error(apiErrorMessage(error, '补全请求没有提交成功，请稍后再试'));
      return;
    }
    window.clearInterval(kcPollTimer);
    const startedAt = Date.now();
    kcPollTimer = window.setInterval(async () => {
      if (Date.now() - startedAt > 180_000) {
        window.clearInterval(kcPollTimer);
        kcRetrying.value = false;
        if (path.value?.kcStatus?.status === 'degraded') {
          toast.info('知识图谱补全耗时较长，请稍后刷新查看结果');
        }
        return;
      }
      await load(true);
      if (path.value?.kcStatus?.status === 'complete') {
        window.clearInterval(kcPollTimer);
        kcRetrying.value = false;
        toast.success('知识图谱已补全');
      }
    }, 5_000);
  }
  onBeforeUnmount(() => window.clearInterval(kcPollTimer));

  const stages = computed<PathStageRow[]>(() => {
    const list = path.value?.milestones || path.value?.weeks || [];
    return [...list].sort((a, b) => (a.stageNumber ?? a.weekNumber ?? 0) - (b.stageNumber ?? b.weekNumber ?? 0));
  });

  /** 默认展开：当前未完成且有课表的阶段（含上一个有课阶段作上下文）。
      2026-11-29 用户走查：待解锁阶段（课表还没生成）展开后只有一条与其它阶段
      一模一样的「按表现解锁」灰条，既重复又拉长页面；这类空阶段默认折叠。 */
  function applyDefaultOpenStages() {
    const idx = stages.value.findIndex((s) => stageStatusRaw(s) !== 'done');
    const candidates = idx >= 0 ? [Math.max(0, idx - 1), idx] : stages.value.map((_, i) => i);
    openStages.value = [...new Set(candidates)].filter((i) => stageTasks(stages.value[i]).length > 0);
  }
  if (initialPath) applyDefaultOpenStages();

  const lifecycleFailed = computed(() => lifecycle.value && (lifecycle.value.status === 'failed' || lifecycle.value.status === 'stale'));
  /** 后续设计 run 真正在 queued/processing（只在这时轮询；已有阶段可学也不影响） */
  const designActive = computed(() => isDesignPollingActive(lifecycle.value));
  /**
   * 生成中且「不可学」：阶段/课程尚未备好，hero 指标与横幅口径需对齐（EG24）。
   * 渐进式后续阶段设计进行中/失败时 canStartLearning 仍为 true——已就绪阶段必须照常展示
   * 学习进度、允许开课，不能把整条路径按「准备中」藏起来。
   */
  const lifecyclePreparing = computed(() => (
    !!lifecycle.value
    && lifecycle.value.phase !== 'ready'
    && lifecycle.value.canStartLearning !== true
  ));
  /* 已下线：管理员在内容治理里下架了这条路径。学习端列表已不再返回，
     但旧链接/书签仍可能直达详情，这里明确表态并禁掉开课（后端也会拒绝）。 */
  const pathOffline = computed(() => path.value?.status === 'archived');
  const canLearn = computed(() => (
    !pathOffline.value
    && (!lifecycle.value || lifecycle.value.canStartLearning === true || lifecycle.value.phase === 'ready')
  ));

  // ---- 重排回退（R8 选项 B：调整前安排自动留存，一键回退） ----
  const rollbackAvailable = ref(false);
  const rollingBack = ref(false);
  /** 最近一次同路径重排快照：既是回退依据，也是「调整历史」在没有 replanLineage 时的显示来源 */
  const latestReplanSnapshot = ref<ReplanSnapshot | null>(null);

  async function refreshRollbackAvailability() {
    try {
      const snaps = await learningAPI.listPathReplanSnapshots(pathId.value);
      rollbackAvailable.value = Array.isArray(snaps) && snaps.length > 0;
      latestReplanSnapshot.value = Array.isArray(snaps) && snaps.length > 0
        ? (snaps[0] as ReplanSnapshot)
        : null;
    } catch {
      rollbackAvailable.value = false;
      latestReplanSnapshot.value = null;
    }
  }

  async function confirmRollback() {
    if (rollingBack.value) return;
    // 与全站一致：走设计内的确认弹层（焦点管理/Esc/busy 防重），不用原生 window.confirm
    const ok = await askConfirm({
      title: '回退本次调整',
      message: '回退到最近一次调整前的安排？已开始的课堂进度不会被倒退，重排后新增的任务会被移除。',
      confirmText: '回退'
    });
    if (!ok) return;
    rollingBack.value = true;
    try {
      const r = await learningAPI.rollbackPathReplan(pathId.value);
      const warn = Array.isArray(r?.warnings) && r.warnings.length ? `（${r.warnings.join('；')}）` : '';
      toast.success(`已回退到 ${new Date(r.snapshotCreatedAt).toLocaleString('zh-CN',{hour12:false})} 的安排${warn}`);
      rollbackAvailable.value = false;
      await load(true);
    } catch (e) {
      toast.error(apiErrorMessage(e, '回退失败，请稍后再试'));
    } finally {
      rollingBack.value = false;
    }
  }

  /* ---------- 调整历史（replanLineage） ----------
     后端只投影上一跳（sourcePathId/replanMode/triggerSource[/reason]），非链状 → 单条行展示；
     旧路径无 lineage（null/全空）时整卡不渲染，不出空态卡。 */
  const lineage = computed<PathReplanLineage | null>(() => (path.value?.replanLineage ?? null));
  /** 这次路径是否真的被调整过：后端 replanLineage 恒下发对象（全 null 也是对象），
   *  所以「有 lineage」不等于「调整过」。只有 replanMode / triggerSource / reason /
   *  指向他条路径的 sourcePathId 至少一项有值，才算一次真实调整。 */
  const lineageHasAdjustment = computed(() => {
    const ln = lineage.value;
    if (!ln) return false;
    const mode = typeof ln.replanMode === 'string' && ln.replanMode.trim();
    const trigger = typeof ln.triggerSource === 'string' && ln.triggerSource.trim();
    const reason = typeof ln.reason === 'string' && ln.reason.trim();
    return !!(mode || trigger || reason || lineageSourcePathId.value);
  });

  const lineageRows = computed(() => {
    const ln = lineage.value;
    const rows: Array<{ label: string; value: string }> = [];
    if (ln) {
      const mode = typeof ln.replanMode === 'string' && ln.replanMode ? (REPLAN_MODE_LABELS[ln.replanMode] || ln.replanMode) : '';
      if (mode) rows.push({ label: '调整方式', value: mode });
      const trigger = typeof ln.triggerSource === 'string' && ln.triggerSource ? (REPLAN_TRIGGER_LABELS[ln.triggerSource] || ln.triggerSource) : '';
      if (trigger) rows.push({ label: '触发来源', value: trigger });
      const rawReason = typeof ln.reason === 'string' ? ln.reason.trim() : '';
      // 「用户选择整条重建」与上面的调整方式同义，不再复读一行审计原因。
      const genericOverwriteReason = ln.replanMode === 'overwrite' && /^用户选择整条重建$/.test(rawReason);
      const reason = genericOverwriteReason ? '' : humanizeLineageReason(rawReason);
      if (reason) rows.push({ label: '调整原因', value: reason.length > 60 ? `${reason.slice(0, 60)}…` : reason });
    }
    /* 同路径重排没有 replanLineage（那是「覆盖生成新路径」的单跳链），
       但会留下重排快照。没有 lineage 时用最新快照补一张「调整记录」，
       否则重排过的路径仍显示「还没有调整过」（2026-12-14 E2E 走查）。 */
    if (!rows.length && latestReplanSnapshot.value) {
      const snap = latestReplanSnapshot.value;
      const mode = typeof snap.mode === 'string' && snap.mode ? (REPLAN_MODE_LABELS[snap.mode] || snap.mode) : '';
      if (mode) rows.push({ label: '调整方式', value: mode });
      const trigger = typeof snap.triggerSource === 'string' && snap.triggerSource
        ? (REPLAN_TRIGGER_LABELS[snap.triggerSource] || snap.triggerSource)
        : '';
      if (trigger) rows.push({ label: '触发来源', value: trigger });
      const reason = humanizeLineageReason(typeof snap.reason === 'string' ? snap.reason.trim() : '');
      if (reason) rows.push({ label: '调整原因', value: reason.length > 60 ? `${reason.slice(0, 60)}…` : reason });
      const stageNumbers = Array.isArray(snap.stageNumbers) ? snap.stageNumbers.filter((n: unknown) => Number.isFinite(Number(n))) : [];
      if (stageNumbers.length) {
        const first = Math.min(...stageNumbers.map(Number));
        const last = Math.max(...stageNumbers.map(Number));
        rows.push({ label: '调整范围', value: first === last ? `第 ${first} 阶段` : `第 ${first}–${last} 阶段` });
      }
    }
    /* 时间只在确有调整时给，并标成「调整时间」（2026-12-05 走查）：
       此前无条件把路径创建时间写成「调整时间」，新路径点开「调整历史」看到的是
       一条「调整时间 12月4日 19:58」——明明没调过。没有调整记录时整段不渲染；
       2026-12-17 走查起也不再补「还没有调整过，初始创建于 …」占位说明。 */
    const adjustedAt = formatLineageTime(path.value?.updatedAt ?? path.value?.createdAt)
      || formatLineageTime(latestReplanSnapshot.value?.createdAt);
    if (rows.length && adjustedAt) rows.push({ label: '调整时间', value: adjustedAt });
    return rows;
  });
  /** 覆盖式重建（overwrite）的 sourcePathId 就是当前路径自身，自指时不出「查看来源」链接 */
  const lineageSourcePathId = computed(() => {
    const src = typeof lineage.value?.sourcePathId === 'string' ? String(lineage.value.sourcePathId) : '';
    return src && src !== path.value?.id ? src : '';
  });

  /* ---------- 生成轮询 ---------- */
  let pollTimer = 0;
  /** 状态查询连续失败计数：超过阈值熔断，停止空转轮询（对齐列表页断路器） */
  let pollFailCount = 0;
  function schedulePoll() {
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(pollOnce, 5000);
  }
  async function pollOnce() {
    try {
      const lc = await learningAPI.getPathGenerationStatus(pathId.value);
      pollFailCount = 0;
      if (lc.phase === 'ready' || lc.status === 'failed' || lc.status === 'stale') {
        // 生成完成/失败：静默刷新详情，避免整页 loading 闪烁
        await load(true);
        return;
      }
      genNowTick.value = Date.now();
      lifecycle.value = lc;
    } catch {
      // 静默失败不该无限轮询：连续 6 次失败说明状态接口异常，熔断并交还用户手动刷新
      pollFailCount += 1;
      if (pollFailCount >= 6) {
        toast.error('生成状态查询失败，已停止自动刷新，请稍后手动刷新页面');
        return;
      }
    }
    schedulePoll();
  }

  const retryCopy = computed(() => buildGenerationRetryCopy(lifecycle.value?.retryType, lifecycle.value?.errorMessage));
  async function doRetry() {
    if (retrying.value || !lifecycle.value) return;
    retrying.value = true;
    try {
      if (lifecycle.value.retryType === 'stage_design') {
        await learningAPI.retryPathEnrichment(pathId.value);
      } else {
        await learningAPI.retryPathGeneration(pathId.value);
      }
      toast.info(retryCopy.value.submitted);
      lifecycle.value = { ...lifecycle.value, status: 'processing' };
      schedulePoll();
    } catch {
      toast.error(retryCopy.value.submitError);
    } finally {
      retrying.value = false;
    }
  }

  /** load() 读到 ?adjust=ai 时置位；由页面把「打开哪个场景」交给调整 composable（策略门控在那边）。 */
  const adjustQueryRequested = ref(false);

  async function load(silent = false) {
    const id = pathId.value;
    /* 已有当前路径数据（预取缓存 / 上一次加载）时不再清空页面切到整页 loading：
       切换路径、静默刷新都直接在新内容上替换，只有真正的冷启动才出 loading。 */
    const hasCurrent = !!path.value && path.value.id === id;
    if (!silent && !hasCurrent) loading.value = true;
    loadError.value = false;
    loadErrorNotFound.value = false;
    try {
      // 启动/重启窗口内的 5xx 会自己好（走查 N3）：静默重试一次再报错
      const p = await retryOnceOnTransient(() => learningAPI.getPathDetail(id)) as unknown as PathDetailRecord;
      // 切换路径时旧请求晚到：不能拿旧路径覆盖新路径。
      if (pathId.value !== id) return;
      path.value = p;
      genNowTick.value = Date.now();
      lifecycle.value = p.generationLifecycle ?? null;
      if (p.generationLifecycle && p.generationLifecycle.phase !== 'ready') {
        if (p.generationLifecycle.status === 'processing' || p.generationLifecycle.status === 'queued') {
          schedulePoll();
        }
      }
      applyDefaultOpenStages();
      // 回退可用性：有重排快照才显示「回退上次调整」（静默，失败不拦截页面）
      void refreshRollbackAvailability();
      // 学习状态页调控卡「查看建议」直达（2026-09-27）：?adjust=ai 打开调整弹窗的 AI 诊断场景，
      // 用完即清，避免刷新时再次弹出。策略禁用 auto 时不直落诊断步，留在场景选择页看原因。
      if (route.query.adjust === 'ai') {
        adjustQueryRequested.value = true;
        void router.replace({ query: { ...route.query, adjust: undefined } }).catch(() => {});
      }
    } catch (error) {
      // 预取已经显示当前路径时，后台刷新失败不把已有内容换成整页错误态。
      if (!silent && !hasCurrent) {
        loadError.value = true;
        loadErrorNotFound.value = requestStatus(error) === 404;
      }
    } finally {
      if (pathId.value === id) loading.value = false;
    }
  }

  /** 路由复用（/learning-path/a → /learning-path/b）时消费守卫预取的 B；取到就立即
      换成 B 的内容（loading 不置 true），再静默刷新。取不到才走原来的 loading + 拉取。 */
  function applyPrefetchedPath(next: PathDetailRecord) {
    path.value = next;
    lifecycle.value = next.generationLifecycle ?? null;
    loadError.value = false;
    loading.value = false;
    applyDefaultOpenStages();
    void load(true);
  }

  // 同一路由组件在 /learning-path/a → /learning-path/b 间复用时重新加载
  watch(
    () => route.params.id,
    (next) => {
      if (typeof next !== 'string' || next === pathId.value) return;
      pathId.value = next;
      path.value = null;
      openStages.value = [];
      const prefetched = takePrefetchedPathDetail(next);
      if (prefetched) applyPrefetchedPath(prefetched);
      else void load();
    }
  );

  onBeforeUnmount(() => window.clearTimeout(pollTimer));

  return {
    pathId,
    path,
    lifecycle,
    genNowTick,
    genProgress,
    loading,
    loadError,
    loadErrorNotFound,
    retrying,
    openStages,
    pathTitle,
    kcDegraded,
    kcRetrying,
    retryKcMapping,
    stages,
    lifecycleFailed,
    designActive,
    lifecyclePreparing,
    pathOffline,
    canLearn,
    rollbackAvailable,
    rollingBack,
    latestReplanSnapshot,
    refreshRollbackAvailability,
    confirmRollback,
    lineage,
    lineageHasAdjustment,
    lineageRows,
    lineageSourcePathId,
    retryCopy,
    doRetry,
    schedulePoll,
    adjustQueryRequested,
    load,
  };
}

export type PathDetailData = ReturnType<typeof usePathDetailData>;
