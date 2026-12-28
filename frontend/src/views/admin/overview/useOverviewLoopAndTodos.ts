import { computed, ref, type ComputedRef } from 'vue';
import type { MkStatItem } from '@/components/mk/MkStatStrip.vue';
import { adminHealthCenterApi, adminMemoryReviewApi, adminTeachingSessionsApi } from '@/api/adminApi';
import {
  overviewHideTest,
  liveVirtualRunStats,
  liveVirtualStatsError,
  liveVirtualStatsLoaded,
  liveVirtualStatsLoading,
  liveVirtualSessionStats,
  liveAutopilotConcurrency,
  liveFailures,
  retryLiveVirtualStats,
  loadLiveData,
} from '../live';
import { investigateTodayFailures } from '../store';
import { buildFailureTodo, usageFailureCounts } from '../overviewRecon';
import { failureRateTone } from '../rate-utils';
import { vlPct, type BriefData, type LoopStage, type TodoItem, type Tone } from './overviewFormatters';

export interface UseOverviewLoopAndTodosOptions {
  data: ComputedRef<BriefData | null>;
  openSceneWith: (scene: string, query: Record<string, string>) => void;
  jump: (scene: string, tab?: string, filters?: { statusFilter?: string; timeRange?: string }) => void;
  jumpToFailures: (category: string) => void;
}

export function useOverviewLoopAndTodos(options: UseOverviewLoopAndTodosOptions) {
  const { data, jump, openSceneWith, jumpToFailures } = options;

  /* ===== 教学闭环条（原型 .loop）===== */
  const teachTotal = ref<number | null>(null);
  const memDue = ref<number | null>(null);
  type LoopExtraState = 'loading' | 'ready' | 'failed';
  const teachState = ref<LoopExtraState>('loading');
  const memState = ref<LoopExtraState>('loading');

  const loopStages = computed<LoopStage[]>(() => {
    const d = data.value;
    const evalOk = (d?.wrapup.evaluationModel ?? 0) + (d?.wrapup.evaluationAiFallback ?? 0);
    const evalFailed = d?.wrapup.evaluationFailed ?? 0;
    const pathsFailed = d?.loop.pathsFailed ?? 0;
    return [
      {
        name: '目标对话',
        val: `${d?.loop.conversationsActive ?? 0} 个对话进行中`,
        tone: 'done',
        scene: 'goal-conversations',
      },
      {
        name: '路径规划',
        val: `${d?.loop.pathsActive ?? 0} 条路径进行中`,
        tone: pathsFailed > 0 ? 'alert' : 'done',
        failN: pathsFailed > 0 ? pathsFailed : undefined,
        scene: 'learning-paths',
      },
      {
        name: '教学回合',
        val: teachState.value === 'loading'
          ? '加载中…'
          : teachState.value === 'failed'
            ? '读数获取失败'
            : `${(teachTotal.value ?? 0).toLocaleString()} 累计`,
        tone: teachState.value === 'failed' ? 'alert' : 'done',
        ringFailed: teachState.value === 'failed',
        title: teachState.value === 'failed'
          ? '教学会话累计数获取失败'
          : '教学会话累计数',
        scene: 'teaching-sessions',
      },
      {
        name: '课后评估',
        val: evalFailed > 0
          ? `${d?.wrapup.sampleSize ?? 0} 次 · 成功 ${evalOk} · 失败 ${evalFailed}`
          : (d?.wrapup.sampleSize ?? 0) === 0 && evalOk === 0
            ? '0 次评估'
            : `${d?.wrapup.sampleSize ?? 0} 次 · 成功 ${evalOk}`,
        tone: evalFailed > 0 ? 'alert' : 'done',
        scene: 'teaching-sessions',
        sceneQuery: evalFailed > 0 ? { wrap: 'eval-failed' } : undefined,
      },
      {
        name: '记忆复习',
        val: memState.value === 'loading'
          ? '加载中…'
          : memState.value === 'failed'
            ? '读数获取失败'
            : `${memDue.value ?? 0} 待办`,
        tone: memState.value === 'failed' ? 'alert' : 'done',
        ringFailed: memState.value === 'failed',
        title: memState.value === 'failed'
          ? '到期待办数获取失败'
          : '到期未复习的记忆条数',
        scene: 'memory-review',
      },
    ];
  });

  async function loadLoopExtras() {
    teachState.value = 'loading';
    memState.value = 'loading';
    try {
      const r = await adminMemoryReviewApi.overview({ limit: 1, excludeTest: overviewHideTest.value });
      memDue.value = Number(r.data?.data?.totals?.due ?? 0);
      memState.value = 'ready';
    } catch {
      memState.value = 'failed';
    }
    try {
      const r = await adminTeachingSessionsApi.list({ limit: 1, excludeTest: overviewHideTest.value });
      teachTotal.value = Number(r.data?.data?.total ?? 0);
      teachState.value = 'ready';
    } catch {
      teachState.value = 'failed';
    }
  }

  function retryLoopExtras() { void loadLoopExtras(); }

  /* 系统健康摘要：拉巡检聚合的健康清单（/health-center/summary，60s 缓存） */
  const healthCheck = ref<{ total: number; warn: number; error: number } | null>(null);
  const healthState = ref<'loading' | 'ready' | 'error' | 'empty'>('loading');

  /** 今日失败数：读 live 层结构化下发的 `todayFailed`，正则仅作旧快照兜底 */
  const todayFailed = computed(() => {
    const structured = data.value?.todayFailed;
    if (typeof structured === 'number') return structured;
    const kpi = data.value?.kpis?.find((k) => k.key === 'todaySuccessRate')
      ?? data.value?.kpis?.find((k) => k.label === '今日成功率');
    const m = /失败\s*(\d+)/.exec(kpi?.foot || '');
    return m ? Number(m[1]) : 0;
  });

  async function loadHealth() {
    try {
      const res = await adminHealthCenterApi.getSummary();
      const items = res.data?.data?.health?.items ?? [];
      if (!items.length) {
        healthState.value = 'empty';
        return;
      }
      healthCheck.value = {
        total: items.length,
        warn: items.filter((i) => i.severity === 'warn' || i.status === 'unavailable').length,
        error: items.filter((i) => i.severity === 'error').length,
      };
      healthState.value = 'ready';
    } catch {
      healthState.value = 'error';
    }
  }

  /* 仿真通道摘要 */
  const runStats = liveVirtualRunStats;
  const simTone = computed<Tone>(() => {
    if (liveVirtualStatsError.value) return 'warn';
    if (!liveVirtualStatsLoaded.value) return 'muted';
    const r = runStats.value;
    if (!r.totalSessions && !r.todayCalls) return 'muted';
    return failureRateTone(r.systemFailureRate, r.failed);
  });

  const simHeadline = computed(() => {
    if (liveVirtualStatsError.value) return '统计加载失败';
    if (!liveVirtualStatsLoaded.value) return '统计加载中';
    const r = runStats.value;
    if (!r.totalSessions && !r.todayCalls) return '仿真空闲';
    if (r.systemFailureRate >= 20) return `需要关注：虚拟学习者系统失败率 ${r.systemFailureRate}%`;
    if (r.failed > 0) return `仿真系统失败 ${r.failed} 场`;
    return '运行平稳';
  });

  const simTitle = computed(() => {
    const parts: string[] = ['虚拟学习者 / 仿真运行情况（仅统计虚拟学习者与测试账号）'];
    const r = runStats.value;
    if (r.totalSessions) {
      parts.push(`系统失败率 = 系统失败会话 ${r.failed} ÷ 全部仿真会话 ${r.totalSessions}（人为终止不计入分子，也不是近 7 天）`);
    }
    if (liveVirtualStatsError.value) parts.push(`统计加载失败：${liveVirtualStatsError.value}`);
    else if (!liveVirtualStatsLoaded.value) parts.push('统计加载中…');
    return parts.join(' · ');
  });

  const { failed7d, aborted7d, upstreamFailed7d, rawFailed7d } = usageFailureCounts(data);
  const logFailed7d = computed(() => data.value?.usage?.logFailed7d);

  /* ===================== row3 第三卡：虚拟学习者看板 ===================== */
  const vlBoardState = computed<'loading' | 'error' | 'ready'>(() => {
    if (liveVirtualStatsError.value || liveFailures.value.virtuals) return 'error';
    if (liveVirtualStatsLoading.value || !liveVirtualStatsLoaded.value) return 'loading';
    return 'ready';
  });

  function vlValue(ready: string): string {
    if (vlBoardState.value === 'loading') return '…';
    if (vlBoardState.value === 'error') return '—';
    return ready;
  }

  const vlConcurrency = computed(() => {
    const c = liveAutopilotConcurrency.value;
    return { used: Number(c?.used ?? 0), limit: Math.max(1, Number(c?.limit ?? 10)), queued: Number(c?.queued ?? 0) };
  });

  const vlTiles = computed<MkStatItem[]>(() => {
    const r = runStats.value;
    const s = liveVirtualSessionStats.value;
    const c = vlConcurrency.value;
    const hasSessions = r.totalSessions > 0;
    const ready = vlBoardState.value === 'ready';
    const failTone = failureRateTone(r.systemFailureRate, r.failed);
    return [
      {
        label: '学习者',
        value: vlValue(String(r.profileCount)),
        title: '含测试账号',
      },
      {
        label: '在跑运行',
        value: vlValue(String(s.running)),
        title: '当前真正在跑的会话数，含人工手动发起的。「自动运行名额」只统计系统自动推进的运行，两个数不一样是正常的',
      },
      {
        label: '自动运行名额',
        value: vlValue(`${c.used}/${c.limit}`),
        tone: ready && c.used >= c.limit ? 'warn' : '',
        title: c.used >= c.limit
          ? `自动运行名额已满（${c.used}/${c.limit}），排队 ${c.queued ?? 0} 个。空位后自动启动，排队期间不占模型调用`
          : `自动运行名额已用 ${c.used} 个，上限 ${c.limit}，排队 ${c.queued ?? 0} 个。只统计系统自动推进的运行，不含人工手动发起`,
      },
      {
        label: '无响应会话',
        value: vlValue(String(r.staleCount)),
        title: '超过回收阈值仍未写入的会话，管理员暂停的不计入',
        tone: ready && r.staleCount > 0 ? 'warn' : '',
      },
      {
        label: '完成率',
        value: vlValue(hasSessions ? vlPct(r.completionRate) : '—'),
        title: hasSessions
          ? `已完成 ${r.completed} 条 ÷ 全部 ${r.totalSessions} 条虚拟会话（全量，不限今日；仍在跑/排队的会话也计入分母）`
          : '全部虚拟会话中已完成的比例；当前没有会话，所以不显示 0%',
      },
      {
        label: '系统失败率',
        value: vlValue(hasSessions ? vlPct(r.systemFailureRate) : '—'),
        tone: ready && hasSessions && failTone !== 'muted' ? failTone : '',
        title: hasSessions
          ? `系统/上游失败 ${r.failed} 条 ÷ 全部 ${r.totalSessions} 条虚拟会话；人为终止（${r.abandoned} 条）不计入`
          : '系统/上游失败 ÷ 全部虚拟会话；人为终止不计入。当前没有会话，所以不显示 0%',
      },
    ];
  });

  function retryVlBoard() {
    if (vlBoardState.value !== 'error') return;
    void retryLiveVirtualStats();
    void loadLiveData();
  }

  const hasWrapupStats = computed(() => {
    const w = data.value?.wrapup;
    if (!w) return false;
    return w.summaryModel > 0 || w.summaryFallback > 0 || w.evaluationModel > 0 || w.evaluationAiFallback > 0 || w.evaluationFailed > 0;
  });

  const wrapupIssue = computed(() => {
    const w = data.value?.wrapup;
    if (!w || !hasWrapupStats.value) return null;
    const parts: string[] = [];
    if (w.summaryFallback > 0) parts.push(`${w.summaryFallback} 次总结为备用生成`);
    if (w.evaluationFailed > 0) parts.push(`${w.evaluationFailed} 次评估未生成`);
    if (!parts.length) return null;
    const detailText = parts.join(' · ');
    return {
      tone: w.evaluationFailed > 0 ? 'bad' : 'warn',
      text: detailText,
      title: `最近 ${w.sampleSize} 次课后总结：${detailText}`,
    };
  });

  const failingTopSkillCount = computed(
    () => (data.value?.topSkills || []).filter((s) => Number(s.failed) > 0).length,
  );

  const todoItems = computed<TodoItem[]>(() => {
    const items: TodoItem[] = [];

    if (failed7d.value > 0 || todayFailed.value > 0) {
      const item = buildFailureTodo({
        todayFailed: todayFailed.value,
        failed7d: failed7d.value,
        logFailed7d: logFailed7d.value,
        aborted7d: aborted7d.value,
        upstreamFailed7d: upstreamFailed7d.value,
        rawFailed7d: rawFailed7d.value,
        failingTopSkillCount: failingTopSkillCount.value,
        onToday: investigateTodayFailures,
        onJump: () => jumpToFailures(''),
      });
      if (item) items.push(item);
    }

    if (healthState.value === 'error') {
      items.push({
        key: 'health-run',
        text: '健康检查读数不可用',
        main: '健康检查读数不可用',
        title: '健康检查接口本次未能返回数据，可进入健康中心重试',
        tone: 'warn',
        actLabel: '健康中心',
        action: () => jump('health-center'),
      });
    } else if (healthState.value === 'ready' && healthCheck.value) {
      const hc = healthCheck.value;
      const bits: string[] = [];
      let healthHasError = false;
      if (hc.error > 0) { bits.push(`${hc.error} 项异常`); healthHasError = true; }
      if (hc.warn > 0) bits.push(`${hc.warn} 项需关注`);
      if (bits.length) {
        const healthPart = `健康检查 ${bits.join('、')}`;
        items.push({
          key: 'health-run',
          text: healthPart,
          main: healthPart,
          title: `含「异常」与「需关注」两档，与健康中心「检查异常」同一统计方式，共 ${hc.error + hc.warn} 项`,
          tone: healthHasError ? 'bad' : 'warn',
          actLabel: '健康中心',
          action: () => jump('health-center'),
        });
      }
    }

    const simPart = !liveVirtualStatsError.value && (simTone.value === 'bad' || simTone.value === 'warn')
      ? (runStats.value.systemFailureRate >= 20
        ? `仿真系统失败率 ${runStats.value.systemFailureRate}%`
        : simHeadline.value)
      : '';
    if (simPart) {
      items.push({
        key: 'sim-run',
        text: simPart,
        main: simPart,
        title: simTitle.value,
        tone: simTone.value === 'bad' ? 'bad' : 'warn',
        actLabel: '虚拟学习者',
        action: () => jump('virtual-learners'),
      });
    }

    const w = wrapupIssue.value;
    if (w) {
      items.push({
        key: 'wrapup',
        text: w.text,
        main: w.text,
        title: w.title,
        tone: w.tone as Tone,
        actLabel: '教学会话',
        action: () => openSceneWith('teaching-sessions', {
          wrap: w.tone === 'bad' ? 'eval-failed' : 'degraded',
        }),
      });
    }

    return items.slice(0, 3);
  });

  return {
    teachTotal,
    memDue,
    teachState,
    memState,
    loopStages,
    loadLoopExtras,
    retryLoopExtras,
    healthCheck,
    healthState,
    loadHealth,
    simTone,
    simHeadline,
    simTitle,
    vlBoardState,
    vlTiles,
    retryVlBoard,
    todayFailed,
    hasWrapupStats,
    wrapupIssue,
    todoItems,
  };
}
