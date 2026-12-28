import { computed, ref, type ComputedRef } from 'vue';
import { adminDashboardApi } from '@/api/adminApi';
import { closureTrackText } from '../statusText';
import { formatUsd } from '../costFormat';
import {
  CLOSURE_LABEL,
  WEEKDAYS,
  barPct,
  computeTopBarWidths,
  type BriefData,
  type ClosureSummary,
  type KpiCard,
} from './overviewFormatters';

export function useOverviewKpisAndCharts(options: { data: ComputedRef<BriefData | null> }) {
  const { data } = options;

  /* A1-2（2026-10-29 夜审）：KPI 数值落定前显「—」。live 里的总览快照跨页常驻（boot 旧值、
     后端冷启动 0），首帧直接渲染会先出 0/旧值、1-2s 后被本轮刷新跳成真实值。 */
  const kpisSettled = ref(false);

  /* 今日预估成本（2026-12-02）：金额来自 overview/stats 的今日网关 token 行，按模型单价估算
     （不含 KV 缓存折扣，属保守高估）；有调用但全部未定价时显「—」，不拿 $0 冒充。 */
  const todayCostKpi = computed<KpiCard>(() => {
    const u = data.value?.usage;
    const usd = u?.todayCostUsd;
    const missing = Number(u?.todayCostMissingCalls ?? 0);
    const priced = u?.todayCostPricingKnown !== false;
    let value = '—';
    if (kpisSettled.value) {
      if (typeof usd === 'number') value = `≈ $${formatUsd(usd)}`;
      else if (usd === null) value = '—';
    }
    const allUsd = u?.todayCostUsdAll;
    const hasVirtualDiff = typeof allUsd === 'number' && typeof usd === 'number' && allUsd - usd >= 0.0001;
    const foot = missing > 0
      ? `${missing} 次调用未配置单价`
      : hasVirtualDiff
        ? `含虚拟/测试 ≈ $${formatUsd(allUsd)}`
        : '';
    const hint = usd === null
      ? '今日有调用，但涉及的模型都没有配置单价，金额无法估算'
      : '今日 00:00 至今 · 真实用户 · 按模型单价估算';
    return {
      key: 'todayCost',
      label: '今日预估成本',
      value,
      foot,
      hint,
      note: priced || !foot ? '' : foot,
    };
  });

  const kpiCards = computed<KpiCard[]>(() => {
    const src = data.value?.kpis ?? [];
    const removedAt = src.findIndex((k) => k.key === 'goalConversations');
    const cards = src
      .filter((k) => k.key !== 'goalConversations')
      .map((k): KpiCard => ({
        key: k.key,
        label: k.label,
        value: kpisSettled.value ? k.value : '—',
        /* R12：成功率注记以「/」开头，仅本卡补前导空格（同「 人」），不动共享原语与其它卡。 */
        valueNote: k.key === 'todaySuccessRate' && k.valueNote && !k.valueNote.startsWith(' ') ? ` ${k.valueNote}` : k.valueNote,
        foot: k.foot,
        hint: k.hint,
        note: k.note,
        trend: k.trend,
      }));
    const at = removedAt < 0 ? cards.length : Math.min(removedAt, cards.length);
    cards.splice(at, 0, todayCostKpi.value);
    return cards;
  });

  /* ===== 完课量（#105 读侧接入，2026-10-19；2026-11-04 口径对齐 #186）===== */
  const closureState = ref<'loading' | 'ready' | 'error'>('loading');
  const closureSummary = ref<ClosureSummary | null>(null);

  async function loadClosure() {
    try {
      const res = await adminDashboardApi.getClosureSummary();
      const body = (res.data?.data ?? res.data ?? {}) as Partial<ClosureSummary>;
      closureSummary.value = {
        total: Number(body.total ?? 0),
        byTrack: (body.byTrack || {}) as Record<string, number>,
        bySource: (body.bySource || {}) as Record<string, number>,
        virtualCount: Number(body.virtualCount ?? 0),
        pathCompletions: Number(body.pathCompletions ?? 0),
      };
      closureState.value = 'ready';
    } catch {
      closureState.value = 'error'; // 不伪造 0：次态由卡片 hint 如实呈报
    }
  }

  /** 完课量卡失败态的就地重试 */
  function retryClosure() { void loadClosure(); }

  const closureKpi = computed(() => {
    if (closureState.value !== 'ready' || !closureSummary.value) {
      return {
        label: CLOSURE_LABEL,
        value: '—',
        note: '',
        hint: closureState.value === 'error' ? '读数加载失败' : '',
        hintTone: (closureState.value === 'error' ? 'warn' : '') as '' | 'warn',
        title: '',
      };
    }
    const s = closureSummary.value;
    const human = s.byTrack.human ?? 0;
    const unmarked = (s.byTrack.legacy ?? 0) + (s.byTrack.unknown ?? 0);
    const unmarkedLabel = closureTrackText('legacy');
    const residualVirtual = s.byTrack['virtual-learner'] ?? 0;
    const virtual = s.virtualCount ?? 0;
    const hintParts: string[] = [];
    if (human > 0) hintParts.push(`真实 ${human}`);
    if (unmarked > 0) hintParts.push(`${unmarkedLabel} ${unmarked}`);
    if (residualVirtual > 0) hintParts.push(`${closureTrackText('virtual-learner')} ${residualVirtual}`);
    if (virtual > 0) hintParts.push(`未计入虚拟 ${virtual}`);
    const title = `只统计当前真实账号的完课记录（虚拟学习者与测试/审计账号不计入）。行内按完成时的轨道分组：「真实」与「未标记」之外，「虚拟」是账号当时为虚拟学习者、现已转为真实账号的记录，各桶相加即总数。当前虚拟学习者账号的记录单独列出、不计入总数；测试/审计账号的记录不进入任何读数。完课量按任务完成事件计，教学会话页的「完结率」按课次计，两者单位不同。整条路径完成 ${s.pathCompletions} 次（仅真实账号），按路径计，不计入任务完课量。`;
    return {
      label: CLOSURE_LABEL,
      value: `${s.total}`,
      note: hintParts.join(' · '),
      hint: '',
      hintTone: '' as const,
      title,
    };
  });

  const closureTitle = computed(() =>
    closureState.value === 'ready'
      ? `${closureKpi.value.title} · 点击前往教学会话`
      : closureKpi.value.title,
  );

  const closureAria = computed(() =>
    closureState.value === 'ready'
      ? `完课量 ${closureKpi.value.value}，点击前往教学会话`
      : undefined,
  );

  /* ===== 近 7 天活跃学习者（OvBars 全站统一柱图语言，2026-10-02 P1#2）===== */
  const todayKey = computed(() => {
    if (data.value?.todayKey) return data.value.todayKey;
    const n = new Date();
    const p = (x: number) => String(x).padStart(2, '0');
    return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
  });

  /* 分母下限 5：全窗口只有 1 人时柱高不超过 1/5，避免「1 人顶天立地」误读成高峰 */
  const activeMax = computed(() => Math.max(5, ...(data.value?.growth7d.map((g) => g.activeUsers) || [])));

  const barchartCols = computed(() => (data.value?.growth7d || []).map((g) => {
    const d = new Date(`${g.date}T00:00:00`);
    const active = g.activeUsers || 0;
    const isToday = g.date === todayKey.value;
    const cap = Number.isNaN(d.getTime()) ? g.date.slice(5) : WEEKDAYS[d.getDay()];
    return {
      key: g.date,
      label: isToday ? '今日' : cap,
      today: isToday,
      num: String(active),
      title: `${g.date}：活跃 ${active} 人 · 新增 ${g.newUsers}${isToday ? ' · 今日数据截至现在（非全日）' : ''}`,
      bars: [{ pct: barPct(active, activeMax.value), tone: 'blue' as const }],
    };
  }));

  /** 稀疏窗口：7 天里只有 1 天有活跃值时不画柱图，改为一行读数 */
  const sparseActiveDay = computed(() => {
    const days = (data.value?.growth7d || []).filter((g) => (g.activeUsers || 0) > 0);
    return days.length === 1 ? days[0] : null;
  });

  /** 整窗零活跃：与「无 growth7d」同样走空态 */
  const allZeroActive = computed(
    () => barchartCols.value.length > 0 && barchartCols.value.every((c) => c.num === '0'),
  );

  /** 周活结论：去重人数由后端跨天 userId 并集给出；日均 = 逐日去重人数均值（人次） */
  const weekActiveSummary = computed(() => {
    const days = data.value?.growth7d || [];
    if (!days.length) return null;
    const total = days.reduce((sum, g) => sum + (g.activeUsers || 0), 0);
    const unique = data.value?.activeUsers7d;
    return {
      unique: typeof unique === 'number' && Number.isFinite(unique) ? unique : null,
      total,
      avg: (total / days.length).toFixed(1),
      peak: Math.max(0, ...days.map((g) => g.activeUsers || 0)),
    };
  });

  const topMaxCalls = computed(() => Math.max(1, ...(data.value?.topSkills || []).map((s) => Number(s.calls) || 0)));

  function topBarWidths(s: { calls: number; failed: number }) {
    return computeTopBarWidths(s, topMaxCalls.value);
  }

  return {
    kpisSettled,
    todayCostKpi,
    kpiCards,
    closureState,
    closureSummary,
    loadClosure,
    retryClosure,
    closureKpi,
    closureTitle,
    closureAria,
    todayKey,
    activeMax,
    barchartCols,
    sparseActiveDay,
    allZeroActive,
    weekActiveSummary,
    topMaxCalls,
    topBarWidths,
  };
}
