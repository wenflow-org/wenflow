import { computed, type ComputedRef, type Ref } from 'vue';
import {
  METRIC_TIPS,
  fmtMetric,
  metricOptions,
  stateBandOf,
  toneOf,
  type TrendPoint,
} from './learningStateMetrics';

export interface UseLearningStateChartAndVitalsOptions {
  current: Ref<Record<string, unknown> | null>;
  currentLoadFailed: Ref<boolean>;
  dailyLoad: Ref<Array<{ date: string; minutes: number }>>;
  stateTrends: Ref<Array<{ date: string; ktl: number | null; lf: number | null; lsb: number | null; mature?: boolean }>>;
  activeSeries: ComputedRef<Array<Omit<TrendPoint, 'x' | 'ky' | 'ly' | 'sy' | 'bx' | 'by' | 'bh'>>>;
  points: ComputedRef<TrendPoint[]>;
  displayDay: ComputedRef<TrendPoint | null>;
  hoverDay: Ref<TrendPoint | null>;
  sessionsOk: Ref<boolean>;
  learnerCenter: Ref<{ profile?: { narrativeInsights?: { contentReceptionPattern?: string | null; practicePreferenceNote?: string | null; supportStyleNote?: string | null } | null } | null } | null>;
  chartH: number;
  yPad: number;
  plotH: number;
  plotX0: number;
  plotX1: number;
}

export function useLearningStateChartAndVitals(options: UseLearningStateChartAndVitalsOptions) {
  const {
    current,
    currentLoadFailed,
    dailyLoad,
    stateTrends,
    activeSeries,
    points,
    displayDay,
    hoverDay,
    sessionsOk,
    learnerCenter,
    chartH,
    yPad,
    plotH,
    plotX0,
    plotX1,
  } = options;

  const metricCards = computed(() =>
    metricOptions.map((m) => {
      if (currentLoadFailed.value) {
        return { ...m, value: '—', unit: '分', tone: 'red', color: 'var(--red-ink)', note: '读取失败', tip: METRIC_TIPS[m.key] };
      }
      const rawVal = current.value?.[m.key];
      const v = typeof rawVal === 'number' ? rawVal : null;
      const mature = typeof current.value?.mature === 'boolean' ? current.value.mature : undefined;
      const ktl = typeof current.value?.ktl === 'number' ? current.value.ktl : undefined;
      const lf = typeof current.value?.lf === 'number' ? current.value.lf : undefined;
      const t = toneOf(m.key, v, mature, ktl, lf);
      const verdict = current.value?.verdict as { fatigueRisk?: string } | undefined;
      const risk = verdict?.fatigueRisk;
      const relativeTone = m.key === 'lf' && risk === 'high'
        ? { tone: 'red', color: 'var(--red-ink)', note: '过高' }
        : m.key === 'lf' && risk === 'medium' && t.tone === 'green'
          ? { tone: 'amber', color: 'var(--amber-ink)', note: '偏高' } : t;
      return { ...m, value: fmtMetric(v), unit: '分', ...relativeTone, tip: METRIC_TIPS[m.key] };
    }),
  );

  const statusVerdict = computed<{ tone: string; text: string } | null>(() => {
    if (currentLoadFailed.value) return { tone: 'red', text: '状态读取失败，稍后重试或刷新页面。' };
    const c = current.value;
    if (!c) return null;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const ktl = num(c.ktl);
    const lf = num(c.lf);
    if (lf !== null && lf > 85) {
      return { tone: 'red', text: '疲劳已到「过高」档：今天优先休息，或只做轻量复习，等疲劳降下来再加量。' };
    }
    if (lf !== null && lf > 60) {
      return { tone: 'amber', text: '疲劳开始累积：今天可以按计划学习，但建议减少新内容、多做巩固。' };
    }
    const band = stateBandOf(ktl, lf, typeof c.mature === 'boolean' ? c.mature : undefined);
    return { tone: band.tone, text: band.verdict };
  });

  const vitalsLoading = computed(() => current.value === null && !currentLoadFailed.value);

  const earliestDataOffset = computed(() => {
    let earliest = 0;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const offsetOf = (date: string) =>
      Math.round((startOfToday.getTime() - new Date(date + 'T00:00:00').getTime()) / 86400000);
    for (const d of dailyLoad.value) {
      if (d.minutes > 0) earliest = Math.max(earliest, offsetOf(d.date));
    }
    for (const t of stateTrends.value) {
      if (t.ktl !== null || t.lf !== null || t.lsb !== null) {
        earliest = Math.max(earliest, offsetOf(t.date));
      }
    }
    return earliest;
  });

  const observedDayCount = computed(() => {
    const days = new Set<string>();
    for (const d of dailyLoad.value) if (d.minutes > 0) days.add(d.date);
    for (const t of stateTrends.value) {
      if (t.ktl !== null || t.lf !== null || t.lsb !== null) days.add(t.date);
    }
    return days.size;
  });

  const stateDayCount = computed(() => stateTrends.value.filter((t) => t.ktl !== null || t.lf !== null || t.lsb !== null).length);

  const historyDays = computed(() => {
    const dates = stateTrends.value
      .filter((t) => t.ktl !== null || t.lf !== null || t.lsb !== null)
      .map((t) => t.date)
      .filter(Boolean)
      .sort();
    if (dates.length < 2) return dates.length;
    const first = new Date(dates[0]).getTime();
    const last = new Date(dates[dates.length - 1]).getTime();
    if (Number.isNaN(first) || Number.isNaN(last)) return dates.length;
    return Math.round((last - first) / 86400000) + 1;
  });

  const valueDomain = computed<{ lo: number; hi: number; step: number }>(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const d of activeSeries.value) {
      for (const v of [d.ktl, d.lf, d.lsb]) {
        if (v === null) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!Number.isFinite(lo)) return { lo: 0, hi: 10, step: 5 };
    const pad = Math.max(4, (hi - lo) * 0.12);
    const rawLo = lo >= 0 ? 0 : Math.min(lo - pad, 0);
    const rawHi = Math.max(hi + pad, 10);
    const step = [5, 10, 20, 40, 50, 100].find((s) => (rawHi - rawLo) / s <= 5) ?? 100;
    return {
      lo: Math.floor(rawLo / step) * step,
      hi: Math.ceil(rawHi / step) * step,
      step,
    };
  });

  const zeroY = computed<number | null>(() => {
    const { lo, hi } = valueDomain.value;
    if (lo > 0 || hi < 0) return null;
    const span = hi - lo || 1;
    return chartH - yPad - ((0 - lo) / span) * plotH;
  });

  const maxMinutes = computed(() => Math.max(10, ...activeSeries.value.map((d) => d.minutes)));
  const hasDurationBars = computed(() => activeSeries.value.some((d) => d.minutes > 0));

  const barW = computed(() => {
    const n = activeSeries.value.length || 1;
    return Math.max(2, Math.min(10, ((plotX1 - plotX0) / n) * 0.55));
  });

  const xTickEvery = computed(() => {
    const n = activeSeries.value.length;
    return [1, 2, 3, 4, 5, 7, 10, 15, 30].find((s) => n / s <= 7) ?? 30;
  });

  const yTicks = computed(() => {
    const { lo, hi, step } = valueDomain.value;
    const span = hi - lo || 1;
    const count = Math.max(1, Math.round(span / step));
    return Array.from({ length: count + 1 }, (_, i) => {
      const v = hi - step * i;
      return { v, top: ((yPad + ((hi - v) / span) * plotH) / chartH) * 100, text: String(v) };
    });
  });

  function linePath(key: 'ktl' | 'lf' | 'lsb') {
    const pts = points.value;
    if (!pts.length) return '';
    const parts: string[] = [];
    let pen: string | null = null;
    for (const p of pts) {
      const y = key === 'ktl' ? p.ky : key === 'lf' ? p.ly : p.sy;
      if (y === null) { pen = null; continue; }
      if (pen === null) {
        parts.push(`M${p.x.toFixed(1)},${y.toFixed(1)}`);
        pen = 'L';
      } else {
        parts.push(`L${p.x.toFixed(1)},${y.toFixed(1)}`);
      }
    }
    return parts.join(' ');
  }

  const ktlLineD = computed(() => linePath('ktl'));
  const lfLineD = computed(() => linePath('lf'));
  const lsbLineD = computed(() => linePath('lsb'));

  const todayKey = computed(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

  const latestDay = computed<TrendPoint | null>(() => {
    const hit = points.value.find((p) => p.date === todayKey.value);
    if (hit) return hit;
    const past = points.value.filter((p) => p.date <= todayKey.value);
    return (past.length ? past[past.length - 1] : points.value[points.value.length - 1]) ?? null;
  });

  const srDayText = computed(() => {
    const d = displayDay.value;
    if (!d) return '';
    const parts = [d.label];
    if (d.date <= todayKey.value) parts.push(!sessionsOk.value ? '时长未读取' : `时长 ${d.minutes} 分钟`);
    if (d.ktl !== null || d.lf !== null || d.lsb !== null) {
      parts.push(`负荷 ${fmtMetric(d.ktl)}`, `疲劳 ${fmtMetric(d.lf)}`);
      if (d.lsb !== null) parts.push(d.zone?.label || '暂不定档');
    } else {
      parts.push('该日暂无状态记录');
    }
    return parts.join('，');
  });

  function onChartHover(e: MouseEvent | TouchEvent, chartW: number) {
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const x = 'touches' in e ? e.touches[0]?.clientX : e.clientX;
    if (x === undefined) return;
    const relX = ((x - rect.left) / rect.width) * chartW;
    let best: TrendPoint | null = null;
    let bestDist = Infinity;
    for (const p of points.value) {
      const dist = Math.abs(p.x - relX);
      if (dist < bestDist) {
        bestDist = dist;
        best = p;
      }
    }
    hoverDay.value = best;
  }

  function moveHoverTo(index: number) {
    const list = points.value;
    if (!list.length) return;
    const i = Math.min(list.length - 1, Math.max(0, index));
    hoverDay.value = list[i];
  }

  function moveHover(dir: -1 | 1) {
    const list = points.value;
    if (!list.length) return;
    const cur = hoverDay.value ?? displayDay.value;
    const idx = cur ? list.findIndex((p) => p.date === cur.date) : -1;
    const base = idx >= 0 ? idx : list.length - 1;
    moveHoverTo(base + dir);
  }

  const preferenceItems = computed(() => {
    const items: Array<{ label: string; value: string }> = [];
    const narrative = learnerCenter.value?.profile?.narrativeInsights;
    if (narrative?.contentReceptionPattern) items.push({ label: '适合的方式', value: narrative.contentReceptionPattern });
    if (narrative?.practicePreferenceNote) items.push({ label: '练习偏好', value: narrative.practicePreferenceNote });
    if (narrative?.supportStyleNote) items.push({ label: '支持方式', value: narrative.supportStyleNote });
    return items;
  });

  const preferenceSummary = computed(() => {
    const items = preferenceItems.value;
    if (!items.length) return '';
    const head = items.slice(0, 2).map((p) => p.value).join(' · ');
    return items.length > 2 ? `${head} 等 ${items.length} 项` : head;
  });

  return {
    metricCards,
    statusVerdict,
    vitalsLoading,
    earliestDataOffset,
    observedDayCount,
    stateDayCount,
    historyDays,
    valueDomain,
    zeroY,
    maxMinutes,
    hasDurationBars,
    barW,
    xTickEvery,
    yTicks,
    ktlLineD,
    lfLineD,
    lsbLineD,
    todayKey,
    latestDay,
    srDayText,
    onChartHover,
    moveHoverTo,
    moveHover,
    preferenceItems,
    preferenceSummary,
  };
}
