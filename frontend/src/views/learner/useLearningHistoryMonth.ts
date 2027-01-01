/**
 * 学习历史页「按月查看」数据 composable（2026-12-21 R10 从 V2LearningHistory.vue 拆出）：
 * - 月份游标与 URL 双向同步（?month=YYYY-MM / ?date=YYYY-MM-DD / 点击翻月 / 浏览器后退）；
 * - 右侧会话列表按「当前月份」分页请求（startDate/endDate + 浏览器 tz），切月先清旧行；
 * - 整月日历数据（limit=500）、月统计、日筛选、空月口径与「回到最近有记录月份」出口；
 * - 首屏一次全量第一页定位最近有记录月份 + 是否存在任意历史记录。
 * 组件只保留展示/聚合逻辑；本文件必须保持在 500 行内。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import request from '@/utils/api';
import { localDateKey } from '@/utils/date';
import { unwrap } from './unwrap';
import { browserTimeZone, hasLearningActivity, minutesByLocalDate, monthDateRange, monthKeyOf, monthTotalsOf } from './historyMonth';

export interface SessionRecord {
  id: string;
  taskId?: string | null;
  taskTitle?: string | null;
  /* 会话自身记录的主题：任务行已被删除（如路径下线后清理）时 taskTitle 为 null，
     用它兜底标题，避免学习历史把一节课显示成「未命名任务」。 */
  topic?: string | null;
  status?: string;
  startTime?: string;
  endTime?: string | null;
  durationMinutes?: number | null;
  duration?: number | null;
  teachingState?: string | null;
  messages?: string | null;
  /** 当堂小结（有则可查看反馈；数据库无 completedAt 字段，勿再依赖它判断完成） */
  wrapup?: string | null;
}

interface Cursor { year: number; month: number }

interface MonthCell {
  date: string;
  dayNum: number;
  minutes: number;
  outside: boolean;
  future: boolean;
  isToday: boolean;
  level: 0 | 1 | 2 | 3;
}

const PAGE_SIZE = 30;

export function useLearningHistoryMonth() {
  const route = useRoute();
  const router = useRouter();

  const sessions = ref<SessionRecord[]>([]);
  const loading = ref(true);
  /** 首屏失败：整页错误态（列表还没内容，只能整页重试） */
  const loadError = ref('');
  /** 翻页失败：内联横幅，已加载行保留 */
  const pageError = ref('');
  const hasMore = ref(true);

  /** 日历点选的当天筛选：命中即只渲染这一天（数据取自整月请求，不受列表分页限制）。
   *  也接受学习台日历带过来的 `?date=YYYY-MM-DD`（明细只在这一页维护）。 */
  function dateFromQuery(): string {
    const raw = Array.isArray(route.query.date) ? route.query.date[0] : route.query.date;
    return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
  }
  /** 月历游标的 URL 口径：`?date=` 优先（深链最具体），其次 `?month=YYYY-MM`。 */
  function monthFromQuery(): Cursor | null {
    const date = dateFromQuery();
    if (date) {
      const [year, month] = date.split('-').map(Number);
      return { year, month: month - 1 };
    }
    const raw = Array.isArray(route.query.month) ? route.query.month[0] : route.query.month;
    if (typeof raw === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) {
      const [year, month] = raw.split('-').map(Number);
      return { year, month: month - 1 };
    }
    return null;
  }
  const selectedDate = ref(dateFromQuery());

  /* ---------- 整月日历（原型 wf-day 384-399 的整月版；月导航/7 列格/图例归本页） ----------
     数据独立于列表分页：/users/me/sessions 带 startDate/endDate + limit=500 拉整月。
     请求必须排在列表分页请求之后（回归测试锁 listCalls[0] = {page:1, limit:30}）。 */
  const monthSessions = ref<SessionRecord[]>([]);
  const initialMonth = monthFromQuery();
  const monthCursor = ref<Cursor>(initialMonth ?? { year: new Date().getFullYear(), month: new Date().getMonth() });
  const todayStr = localDateKey(new Date());
  /* 月历请求失败标记：失败清空格子≠该月真无记录，空月提示句须避让（不误导） */
  const monthFailed = ref(false);
  /* 整月请求在途 / 当前游标尚无数据：渲染「读取中」，不得把空数组当 0 分钟事实 */
  const monthLoading = ref(true);
  /* 整月请求最近一次落定的月份键：切换月份在途时不等于 currentMonthKey */
  const monthLoadedFor = ref('');
  /* 默认月（最近一条学习记录所在月）与「是否存在任意历史记录」：来自首屏一次全量第一页定位 */
  const latestMonth = ref<Cursor | null>(null);
  const hasAnyHistory = ref<boolean | null>(null);
  const currentMonthKey = computed(() => monthKeyOf(monthCursor.value));

  /** 是否有任何历史记录（true 才能把「空列表」解释为「这个月没有记录」，而不是「还没开始学习」）。 */
  const showMonthEmpty = computed(() => !sessions.value.length && hasAnyHistory.value === true);
  const latestMonthLabel = computed(() => (latestMonth.value ? `${latestMonth.value.year}年${latestMonth.value.month + 1}月` : ''));
  /** 月卡显隐（R13）：即使 0 记录也展示可浏览的月历与上/下月控件；仅整页读取失败时隐藏
   *  （失败不能读成 0 分钟空月历）。首屏 discovery 未落定前仍不铺，避免闪一下假月份。 */
  const showMonthCard = computed(() =>
    !loadError.value
    && (hasAnyHistory.value !== null || sessions.value.length > 0 || monthLoadedFor.value === currentMonthKey.value)
  );

  /* GL-08（2027-01-01）：日期筛选走整月 limit=500 数据（见 visibleGroups），不再依赖列表分页。
     因此筛选态下「加载更多」没有意义——它只会去翻与当天无关的下一页；月历读取失败时才回退到
     已加载的列表，此时保留加载更多作为补数据出口。 */
  const showLoadMore = computed(() => hasMore.value && (!selectedDate.value || monthFailed.value));
  const showListEnd = computed(() => sessions.value.length > 0 || (!!selectedDate.value && !monthFailed.value));
  const listEndText = computed(() => {
    if (selectedDate.value) {
      return monthFailed.value ? '— 月历读取失败，以上为已加载的记录 —' : '— 已显示该日全部记录 —';
    }
    return '— 已加载本月全部记录 —';
  });

  const monthLabel = computed(() => `${monthCursor.value.year}年${monthCursor.value.month + 1}月`);
  /** 月标题的机器口径（title 悬停）：YYYY-MM，与列表 M月D日的展示规则互补 */
  const monthLabelIso = computed(
    () => `${monthCursor.value.year}-${String(monthCursor.value.month + 1).padStart(2, '0')}`
  );
  const isCurrentMonth = computed(() => {
    const now = new Date();
    return monthCursor.value.year === now.getFullYear() && monthCursor.value.month === now.getMonth();
  });
  /** 统计行的月份限定词：看当月写「本月」，翻到历史月就写“10月”，不再把历史月数据叫本月。 */
  const monthScopeLabel = computed(() => (isCurrentMonth.value ? '本月' : `${monthCursor.value.month + 1}月`));

  /** 热力等级 0-3：<0 / <30 / ≤60 / >60 分钟（与原型图例四档一致） */
  function heatLevel(m: number): 0 | 1 | 2 | 3 {
    if (m <= 0) return 0;
    if (m < 30) return 1;
    if (m <= 60) return 2;
    return 3;
  }

  /* 翻月竞态：快速连点时慢的旧请求后到会覆盖新月份，只接受最后一次发起的结果 */
  let monthSeq = 0;

  async function fetchMonthSessions(cursor: Cursor) {
    const tz = browserTimeZone();
    const res = await request.get('/users/me/sessions', {
      // tz：日期键按浏览器本地日解析，与列表/streak 的 localDateKey 归组同源（跨时区不再错位）
      params: { ...monthDateRange(cursor), limit: 500, ...(tz ? { tz } : {}) }
    });
    const data = unwrap<{ sessions?: SessionRecord[] }>(res);
    const list = Array.isArray(data) ? (data as unknown as SessionRecord[]) : data?.sessions || [];
    // R15：只打开开场未学（durationMinutes=0）的会话不算学习记录，月历/月统计/日筛选共用这份口径
    return list.filter(hasLearningActivity);
  }

  /* P2-33②：空月提示的「上月 N 项」——按月缓存避免反复请求；取回后按同一口径排除 0 分钟仅打开行 */
  const prevMonthCount = ref<number | null>(null);
  const prevMonthCountCache = new Map<string, number>();
  async function queryPrevMonthCount(cursor: Cursor) {
    const d = new Date(cursor.year, cursor.month - 1, 1);
    const prev = { year: d.getFullYear(), month: d.getMonth() };
    const ym = monthKeyOf(prev);
    const cached = prevMonthCountCache.get(ym);
    if (cached !== undefined) { prevMonthCount.value = cached; return; }
    try {
      const tz = browserTimeZone();
      const res = await request.get('/users/me/sessions', {
        params: { ...monthDateRange(prev), limit: 500, ...(tz ? { tz } : {}) }
      });
      const data = unwrap<{ sessions?: SessionRecord[] }>(res);
      const list = Array.isArray(data) ? (data as unknown as SessionRecord[]) : data?.sessions || [];
      const n = list.filter(hasLearningActivity).length;
      prevMonthCountCache.set(ym, n);
      prevMonthCount.value = n;
    } catch {
      prevMonthCount.value = null;
    }
  }

  async function loadMonth() {
    const seq = ++monthSeq;
    const cursor = { ...monthCursor.value };
    const key = monthKeyOf(cursor);
    monthLoading.value = true;
    try {
      const list = await fetchMonthSessions(cursor);
      if (seq === monthSeq) {
        monthSessions.value = list;
        monthFailed.value = false;
        monthLoading.value = false;
        monthLoadedFor.value = key;
        /* P2-33②：空月时按需查上月条数，供「N 月暂无记录 · 上月 N 项」提示句使用 */
        prevMonthCount.value = null;
        /* 0 记录的新用户没有「上月 N 项」可言，不做无意义的轻量查询（也不显示「上月 0 项」） */
        if (!list.length && hasAnyHistory.value === true) void queryPrevMonthCount(cursor);
      }
    } catch {
      /* 月历失败不影响列表：清空即全部格子无色 */
      if (seq === monthSeq) {
        monthSessions.value = [];
        monthFailed.value = true;
        monthLoading.value = false;
        monthLoadedFor.value = key;
      }
    }
  }

  const monthKey = monthKeyOf;

  /** 把游标切到指定月份：右侧会话列表与整月日历一起重拉，月份变更时先清掉旧月列表（不拿上月记录冒充新月）。 */
  function applyMonth(cursor: Cursor): boolean {
    const changed = cursor.year !== monthCursor.value.year || cursor.month !== monthCursor.value.month;
    if (!changed) return false;
    monthCursor.value = cursor;
    if (selectedDate.value && !selectedDate.value.startsWith(monthKey(cursor))) selectedDate.value = '';
    sessions.value = [];
    hasMore.value = false;
    void load(true);
    void loadMonth();
    return true;
  }

  /** 翻月/深链统一入口：游标、URL、月历与列表请求一起走，避免“页面在 10 月、URL 还在 11 月”。 */
  function setMonthCursor(cursor: Cursor, syncQuery = true) {
    const changed = cursor.year !== monthCursor.value.year || cursor.month !== monthCursor.value.month;
    const nextMonth = monthKey(cursor);
    if (changed && selectedDate.value && !selectedDate.value.startsWith(nextMonth)) {
      selectedDate.value = '';
    }
    if (syncQuery) {
      const nextQuery: Record<string, string | null | (string | null)[] | undefined> = { ...route.query, month: nextMonth };
      if (changed || !selectedDate.value) delete nextQuery.date;
      void router.replace({ query: nextQuery });
    }
    applyMonth(cursor);
  }

  function shiftMonth(dir: number) {
    if (dir > 0 && isCurrentMonth.value) return;
    const d = new Date(monthCursor.value.year, monthCursor.value.month + dir, 1);
    setMonthCursor({ year: d.getFullYear(), month: d.getMonth() });
  }

  const minutesByDate = computed(() => minutesByLocalDate(monthSessions.value));

  /** 月格：周一为一周之始（与日历图例口径一致），前后补满整周 */
  const monthCells = computed<MonthCell[]>(() => {
    const { year, month } = monthCursor.value;
    const first = new Date(year, month, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevDays = new Date(year, month, 0).getDate();
    const cells: MonthCell[] = [];
    for (let i = startOffset - 1; i >= 0; i--) {
      cells.push({ date: '', dayNum: prevDays - i, minutes: 0, outside: true, future: false, isToday: false, level: 0 });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const future = date > todayStr;
      const minutes = future ? 0 : minutesByDate.value.get(date) ?? 0;
      cells.push({ date, dayNum: d, minutes, outside: false, future, isToday: date === todayStr, level: heatLevel(minutes) });
    }
    const tail = (7 - (cells.length % 7)) % 7;
    for (let d = 1; d <= tail; d++) {
      cells.push({ date: '', dayNum: d, minutes: 0, outside: true, future: false, isToday: false, level: 0 });
    }
    return cells;
  });

  const monthTotals = computed(() => monthTotalsOf(minutesByDate.value, monthSessions.value));

  /** 本月时长的数字与单位分开渲染（b 只包数字）；≥120 分钟与学习状态页同口径切小时 */
  const monthTotalParts = computed(() => {
    const m = monthTotals.value.minutes;
    return m >= 120
      ? { value: (m / 60).toFixed(1), unit: '小时' }
      : { value: String(m), unit: '分钟' };
  });

  /** 点选当天筛选列表（再点同一天取消）；选中的格子必须落在已加载的整月数据里 */
  function toggleDay(cell: MonthCell) {
    if (cell.outside || cell.future) return;
    setDayFilter(selectedDate.value === cell.date ? '' : cell.date);
  }

  /** 筛选状态与 URL 同步：日期、月份、刷新/后退/「查看全部」必须是同一份状态 */
  function setDayFilter(date: string) {
    selectedDate.value = date;
    const query: Record<string, string | string[] | undefined> = { ...route.query, date: date || undefined };
    if (date) {
      // 点选某天同时把月历游标带到该月：跨月深链/上月点选不会出现“右侧筛 10 月、左侧还停在 11 月”
      const [year, month] = date.split('-').map(Number);
      const cursor = { year, month: month - 1 };
      applyMonth(cursor);
    }
    // 「查看全部」也要保留当前月份：只清日期，刷新后仍停在同一月的整月视图
    query.month = monthKey(monthCursor.value);
    void router.replace({ query });
  }

  /* 列表请求竞态：换月连点时只接受最后一次发起的结果（旧月响应不能覆盖新月列表） */
  let listSeq = 0;
  /** 已取回的原始行数（含 0 分钟仅打开行）：分页页码按原始行数推进，避免过滤后重复拉同一页 */
  let rawLoaded = 0;

  async function load(reset = false) {
    // 翻页中拦截并发；首屏/换月（reset）总是允许进入并让旧请求失效
    if (!reset && loading.value) return;
    const seq = ++listSeq;
    const cursor = { ...monthCursor.value };
    loading.value = true;
    loadError.value = '';
    pageError.value = '';
    // 只有首屏失败才进整页错误态；翻页失败必须保住已加载的列表
    const isFirstScreen = reset || sessions.value.length === 0;
    if (reset) {
      rawLoaded = 0;
      sessions.value = [];
      hasMore.value = true;
    }
    try {
      let added = 0;
      for (let guard = 0; guard < 20; guard += 1) {
        const page = Math.floor(rawLoaded / PAGE_SIZE) + 1;
        const tz = browserTimeZone();
        /* 右侧会话列表与左侧日历同月：带 startDate/endDate + 浏览器 tz 按月重拉（分页仍在月内翻页）。
           此前这里是不带日期窗的全量列表，切月只重拉月卡，导致「11 月 0 分钟」旁还列着 12 月会话。 */
        const res = await request.get('/users/me/sessions', {
          params: { page, limit: PAGE_SIZE, ...monthDateRange(cursor), ...(tz ? { tz } : {}) }
        });
        if (seq !== listSeq) return;
        const data = unwrap<{ sessions?: SessionRecord[] }>(res);
        const items = Array.isArray(data) ? data as unknown as SessionRecord[] : data?.sessions || [];
        rawLoaded += items.length;
        const learning = items.filter(hasLearningActivity);
        if (learning.length) {
          const seen = new Set(sessions.value.map((s) => s.id));
          const fresh = learning.filter((s) => !seen.has(s.id));
          if (fresh.length) { sessions.value = [...sessions.value, ...fresh]; added += fresh.length; }
        }
        hasMore.value = items.length >= PAGE_SIZE;
        // 只打开开场未学（0 分钟）行不产生会话：本页全是这类行且后面还有数据时继续翻页，
        // 不能因为第一页全是 0 分钟就把有真实学习的记录判成空历史。
        if (!hasMore.value || added > 0) break;
      }
    } catch {
      if (seq !== listSeq) return;
      // 翻页失败不动 sessions：已加载行保留，页码由 length 推出、天然落在失败的那一页
      if (isFirstScreen) {
        loadError.value = '无法读取学习记录，请稍后重试。';
      } else {
        pageError.value = '本页加载失败，已加载的记录仍保留。';
      }
    } finally {
      if (seq === listSeq) loading.value = false;
    }
  }

  function loadMore() {
    void load(false);
  }

  /** 从已加载会话里取最近一条所在月（按时间戳数值比较，避免不同时区偏移的字符串误判）。 */
  function latestMonthOf(items: SessionRecord[]): Cursor | null {
    let best: Date | null = null;
    for (const s of items) {
      const d = new Date(String(s.startTime || s.endTime || ''));
      if (Number.isNaN(d.getTime())) continue;
      if (!best || d.getTime() > best.getTime()) best = d;
    }
    return best ? { year: best.getFullYear(), month: best.getMonth() } : null;
  }

  /** 无 URL 指定月份时的默认月：有历史 → 最近一条记录所在月；无记录/未知 → 当前月。 */
  function defaultMonthForView(): Cursor {
    if (latestMonth.value) return latestMonth.value;
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  }

  /** 首屏一次全量第一页定位：最近有记录的月份 + 是否存在任意历史（不给 `limit=1`，避免与「上月 N 项」轻量查询混用）。 */
  async function discoverDefaultMonth() {
    try {
      const seen = new Set<string>();
      const real: SessionRecord[] = [];
      for (let page = 1; page <= 20; page += 1) {
        const res = await request.get('/users/me/sessions', { params: { page, limit: PAGE_SIZE } });
        const data = unwrap<{ sessions?: SessionRecord[] }>(res);
        const items = Array.isArray(data) ? data as unknown as SessionRecord[] : data?.sessions || [];
        let fresh = 0;
        for (const item of items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          fresh += 1;
          if (hasLearningActivity(item)) real.push(item);
        }
        // 第一页已有真实学习即可定位最近月；整页全是仅打开行（或最后一页）才继续翻页。
        if (real.length || items.length < PAGE_SIZE || fresh === 0) break;
      }
      hasAnyHistory.value = real.length > 0;
      latestMonth.value = latestMonthOf(real);
    } catch {
      /* 定位默认月失败不单独报错：带 ?month 的深链仍按 URL 拉当月；无 URL 时随后的列表请求会照常报错 */
    }
  }

  /** 空月出口：回到最近有记录的月份（并与 URL 同步）。 */
  function goLatestMonth() {
    if (latestMonth.value) setMonthCursor(latestMonth.value);
  }

  /** 首屏加载与整页「重新加载」共用：先全量第一页定默认月，再按月拉列表与月卡（回归锁 listCalls[0] = page1/limit30）。 */
  async function retryHistory() {
    loadError.value = '';
    await discoverDefaultMonth();
    if (!monthFromQuery() && latestMonth.value) monthCursor.value = latestMonth.value;
    await Promise.all([load(true), loadMonth()]);
  }

  /**
   * 筛选态与 URL 双向同步（2026-12-01 全链走查 P1-2）：
   * 日期/月份/「查看全部」/浏览器后退/刷新必须是同一份状态。
   * 此前「查看全部」直接清 selectedDate，URL 仍留着 ?date=；翻月只改内部游标，深链刷新又跳回旧月。
   */
  watch(
    () => [route.query.date, route.query.month],
    () => {
      const nextDate = dateFromQuery();
      if (nextDate !== selectedDate.value) selectedDate.value = nextDate;
      // URL 没写月份（浏览器后退回默认入口 / 清掉 query）时回到最近有记录的月份，避免游标停在上一个历史月
      const nextMonth = monthFromQuery() ?? defaultMonthForView();
      applyMonth(nextMonth);
    }
  );

  onMounted(() => { void retryHistory(); });

  return {
    sessions, loading, loadError, pageError, hasMore,
    selectedDate, monthSessions, monthLoading, monthFailed, monthLoadedFor, currentMonthKey,
    showMonthEmpty, showMonthCard, latestMonth, latestMonthLabel,
    monthLabel, monthLabelIso, isCurrentMonth, monthScopeLabel,
    monthTotals, monthTotalParts, prevMonthCount, monthCells,
    showLoadMore, showListEnd, listEndText,
    setDayFilter, shiftMonth, toggleDay, loadMonth, retryHistory, goLatestMonth, loadMore,
  };
}
