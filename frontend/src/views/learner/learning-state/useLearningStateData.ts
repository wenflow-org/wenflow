/**
 * 学习状态页核心数据拉取与聚合（拆分自 V2LearningState.vue）：
 * 会话时长柱 / 权威趋势 / 掌握分布 / 复习台账。
 */
import { computed, ref, type ComputedRef } from 'vue';
import request from '@/utils/api';
import { conceptBandOf } from '@/utils/graphSemantics';
import { localDateKeyFromIso } from '@/utils/date';
import { computeStreakDays } from '../streak';
import { LEARNING_SESSION_LIMIT, calendarSessionParams } from '../sessionWindow';
import { unwrap, unwrapArray } from '../unwrap';

export interface GraphNode {
  stability?: string | null;
  masteryScore?: number | null;
  extractionCount?: number;
}

export interface StateTrendRow {
  date: string;
  ktl: number | null;
  lf: number | null;
  lsb: number | null;
  mature?: boolean;
}

export function useLearningStateData(options: {
  effectiveRange: ComputedRef<7 | 30 | 90>;
}) {
  const dailyLoad = ref<Array<{ date: string; minutes: number }>>([]);
  const stateTrends = ref<StateTrendRow[]>([]);
  const trendLoading = ref(true);
  const trendError = ref(false);

  /* ---------- 会话时长柱 + 连续天数 KPI ---------- */
  const sessionsTruncated = ref(false);
  const sessionsLoaded = ref(false);
  const sessionsOk = ref(false);

  async function loadSessions() {
    sessionsLoaded.value = false;
    try {
      const sessionRes = await request.get('/users/me/sessions', {
        params: calendarSessionParams()
      });
      const list = unwrapArray(sessionRes);
      sessionsTruncated.value = list.length >= LEARNING_SESSION_LIMIT;
      const map = new Map<string, number>();
      for (const s of list) {
        const key = localDateKeyFromIso(typeof s.startTime === 'string' ? s.startTime : null);
        if (!key) continue;
        const duration = typeof s.durationMinutes === 'number' ? s.durationMinutes : 0;
        map.set(key, (map.get(key) ?? 0) + duration);
      }
      dailyLoad.value = [...map.entries()].map(([date, minutes]) => ({ date, minutes }));
      sessionsOk.value = true;
    } catch {
      sessionsOk.value = false;
    } finally {
      sessionsLoaded.value = true;
    }
  }

  const minutesByDate = computed(() => {
    const map = new Map<string, number>();
    for (const d of dailyLoad.value) map.set(d.date, d.minutes);
    return map;
  });

  const kpiStreak = computed<number | null>(() => {
    if (!sessionsOk.value) return null;
    return computeStreakDays(minutesByDate.value);
  });

  /* ---------- 掌握分布 + 「已掌握知识点」KPI ---------- */
  const masteryNodes = ref<GraphNode[]>([]);
  const masteryTotal = ref<number | null>(null);
  const masteryLoaded = ref(false);
  const masteryOk = ref(false);

  async function loadMastery() {
    masteryLoaded.value = false;
    try {
      const res = await request.get('/learning/concept-graph');
      const graph = unwrap<{ nodes?: GraphNode[]; meta?: { totalConcepts?: number } }>(res);
      masteryNodes.value = Array.isArray(graph?.nodes) ? graph.nodes : [];
      masteryTotal.value = typeof graph?.meta?.totalConcepts === 'number'
        ? graph.meta.totalConcepts
        : null;
      masteryOk.value = true;
    } catch {
      masteryOk.value = false;
    } finally {
      masteryLoaded.value = true;
    }
  }

  const masteryBuckets = computed(() => {
    const nodes = masteryNodes.value;
    const total = Math.max(masteryTotal.value ?? nodes.length, nodes.length);
    const mastered = nodes.filter((n) => conceptBandOf(n) === 'stable').length;
    const learning = nodes.filter((n) => {
      const band = conceptBandOf(n);
      return band === 'learning' || band === 'fragile';
    }).length;
    const pending = Math.max(total - mastered - learning, 0);
    const widthOf = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0);
    return {
      total,
      mastered,
      rows: [
        { key: 'mastered', name: '已掌握', count: mastered, pct: widthOf(mastered) },
        { key: 'learning', name: '进行中', count: learning, pct: widthOf(learning) },
        { key: 'pending', name: '待学习', count: pending, pct: widthOf(pending) }
      ]
    };
  });

  const kpiMastered = computed<number | null>(() => (masteryOk.value ? masteryBuckets.value.mastered : null));
  const masteryBarSegments = computed(() =>
    masteryBuckets.value.rows.filter((row) => row.key !== 'pending')
  );
  const masteryBarLabel = computed(() =>
    masteryBuckets.value.rows.map((r) => `${r.name} ${r.count}`).join('，')
  );
  const kpiLoading = computed(() => !sessionsLoaded.value || !masteryLoaded.value);

  const masteryMeta = computed(() => {
    if (!masteryLoaded.value) return '读取中';
    if (!masteryOk.value) return '';
    const { mastered, total } = masteryBuckets.value;
    return total ? `${mastered} / ${total} 个知识点` : '暂无知识点';
  });

  /* ---------- 复习台账 ---------- */
  const reviewDue = ref<Array<{ conceptKey: string; label: string; retention: number }>>([]);
  const reviewPlanned = ref<number | null>(null);
  const reviewLoading = ref(true);
  const reviewLoadFailed = ref(false);

  async function loadReviews() {
    reviewLoading.value = true;
    reviewLoadFailed.value = false;
    const [dueR, planR] = await Promise.allSettled([
      request.get('/ai-teaching/review/due'),
      request.get('/ai-teaching/review/plan')
    ]);
    if (dueR.status === 'fulfilled') {
      const body = unwrap<{ items?: Array<{ conceptKey: string; label?: string; retention?: number }> }>(dueR.value);
      reviewDue.value = (Array.isArray(body?.items) ? body.items : []).map((it) => ({
        conceptKey: String(it.conceptKey ?? ''),
        label: String(it.label || it.conceptKey || ''),
        retention: typeof it.retention === 'number' ? it.retention : 0
      }));
    } else {
      reviewDue.value = [];
      reviewLoadFailed.value = true;
    }
    if (planR.status === 'fulfilled') {
      const body = unwrap<{ items?: unknown[] }>(planR.value);
      reviewPlanned.value = Array.isArray(body?.items) ? body.items.length : null;
    } else {
      reviewPlanned.value = null;
    }
    reviewLoading.value = false;
  }

  const sortedReviewRows = computed(() =>
    reviewDue.value
      .slice()
      .sort((a, b) => a.retention - b.retention)
      .map((r) => ({
        key: r.conceptKey || r.label,
        name: r.label || r.conceptKey,
        pct: Math.min(100, Math.max(0, Math.round(r.retention * 100)))
      }))
  );
  const REVIEW_VISIBLE = 5;
  const reviewExpanded = ref(false);
  const reviewRows = computed(() =>
    reviewExpanded.value ? sortedReviewRows.value : sortedReviewRows.value.slice(0, REVIEW_VISIBLE)
  );
  const reviewMeta = computed(() => {
    const due = reviewDue.value.length;
    if (!due) return '';
    const planned = reviewPlanned.value;
    return planned != null && planned > 0 ? `到期 ${due} · 下节课复习 ${planned}` : `到期 ${due}`;
  });

  /* ---------- 权威趋势 ---------- */
  let trendSeq = 0;
  async function loadTrends() {
    const seq = ++trendSeq;
    trendLoading.value = true;
    try {
      const trendRes = await request.get('/state/trends', {
        params: { days: options.effectiveRange.value, range: 'recent' }
      });
      if (seq !== trendSeq) return;
      const trendData = unwrap<{
        trends?: Array<{ date: string; lss: number | null; ktl: number | null; lf: number | null; lsb: number | null; mature?: boolean }>;
      }>(trendRes);
      stateTrends.value = (trendData?.trends || []).map((t) => ({
        date: localDateKeyFromIso(String(t.date)),
        ktl: typeof t.ktl === 'number' ? t.ktl : null,
        lf: typeof t.lf === 'number' ? t.lf : null,
        lsb: typeof t.lsb === 'number' ? t.lsb : null,
        mature: typeof t.mature === 'boolean' ? t.mature : undefined
      }));
      trendError.value = false;
    } catch {
      if (seq !== trendSeq) return;
      trendError.value = true;
      stateTrends.value = [];
    } finally {
      if (seq === trendSeq) trendLoading.value = false;
    }
  }

  return {
    dailyLoad, stateTrends, trendLoading, trendError, loadTrends,
    sessionsTruncated, sessionsLoaded, sessionsOk, loadSessions, minutesByDate, kpiStreak,
    masteryNodes, masteryTotal, masteryLoaded, masteryOk, loadMastery, masteryBuckets,
    kpiMastered, masteryBarSegments, masteryBarLabel, kpiLoading, masteryMeta,
    reviewDue, reviewPlanned, reviewLoading, reviewLoadFailed, loadReviews,
    REVIEW_VISIBLE, reviewExpanded, sortedReviewRows, reviewRows, reviewMeta,
  };
}
