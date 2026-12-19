<template>
  <!-- 页头副文「按时间回看你的学习会话：学了什么、学多久、完成情况。」已撤
       （2026-10-29 全站副文审计）：它把下方会话卡的表头逐项念了一遍，属自述装配 -->
  <CapabilityShell title="学习历史">
    <!-- 页头由 CapabilityShell 提供（个人中心 kicker + 标题） -->
    <!-- 全量统计行已删（2026-11-06 二次走查）：seg-right 插槽里的「学习 N 次 · 累计 N 分钟 ·
         累计 N 天」与日历卡内的「本月 N 分钟 · N 天 · N 次」同屏上下各一遍，数字当前又恰好
         相同，读成两遍统计。留下卡片内的「本月」口径（它是日历的注脚，位置就在格子上方）；
         全量口径在 /user/account 的个人概览里已有，本页不再复读。 -->
    <div class="history__body">
      <!-- 整月日历（原型 wf-week/wf-day 382-405 的整月版；月导航/7 列格/图例归本页，
           看板侧只留 month-summary 一行）：点选格子筛当天，再点取消 -->
      <section v-if="!loading && !loadError && sessions.length" class="card history__month" aria-label="整月学习日历">
        <div class="month__head">
          <strong class="month__title">整月节奏</strong>
          <div class="month__nav">
            <button type="button" class="month__arrow" aria-label="上一月" @click="shiftMonth(-1)">‹</button>
            <span class="month__label" :title="monthLabelIso">{{ monthLabel }}</span>
            <button
              type="button"
              class="month__arrow"
              :class="{ 'month__arrow--off': isCurrentMonth }"
              :disabled="isCurrentMonth"
              aria-label="下一月"
              @click="shiftMonth(1)"
            >›</button>
          </div>
          <button
            v-if="selectedDate"
            type="button"
            class="month__clear"
            @click="setDayFilter('')"
          >查看全部</button>
        </div>
        <!-- P2-33（设计评审）：三统计全部加「本月」限定——与顶部「累计」口径分家，不再同词不同值。
             2026-11-24：月份已在卡头「2026年11月」写明，后两项不再复读「本月」。 -->
        <p v-if="monthFailed" class="month__meta month__empty month__fail" role="alert">{{ monthScopeLabel }}学习节奏暂时无法读取。<button type="button" class="month__clear" @click="loadMonth">重新读取</button></p>
        <div v-if="!monthFailed" class="month__meta">
          <span>{{ monthScopeLabel }} <b>{{ monthTotalParts.value }}</b> {{ monthTotalParts.unit }}</span>
          <span><b>{{ monthTotals.days }}</b> 天有学习</span>
          <span><b>{{ monthTotals.sessions }}</b> 次会话</span>
          <span class="month__legend" role="group" aria-label="每日学习时长色阶">
            <span class="month__legend-title">每日时长</span>
            <span class="month__lg-item"><i class="lg lg--0" aria-hidden="true"></i>无</span>
            <span class="month__lg-item"><i class="lg lg--1" aria-hidden="true"></i>&lt;30</span>
            <span class="month__lg-item"><i class="lg lg--2" aria-hidden="true"></i>30–60</span>
            <span class="month__lg-item"><i class="lg lg--3" aria-hidden="true"></i>&gt;60</span>
            <span class="month__legend-unit">分钟</span>
          </span>
        </div>

        <!-- P2-33②：定位月无任何记录时给一句事实说明（上月条数按需查询，见 queryPrevMonthCount），
             月份导航 ‹ › 可回看上月 -->
        <p v-if="!monthTotals.sessions && !monthFailed" class="month__empty" role="status">
          {{ monthLabel }}暂无记录<template v-if="prevMonthCount !== null"> · 上月 {{ prevMonthCount }} 项</template>
        </p>

        <div v-if="!monthFailed" class="month__grid">
          <span v-for="w in weekdayLabels" :key="w" class="month__wd">{{ w }}</span>
          <button
            v-for="(c, i) in monthCells"
            :key="i"
            type="button"
            class="mday"
            :class="[
              { 'mday--outside': c.outside, 'mday--future': c.future, 'mday--today': c.isToday, 'mday--selected': selectedDate === c.date && !c.outside },
              !c.outside && !c.future ? `mday--h${c.level}` : ''
            ]"
            :disabled="c.outside || c.future"
            :title="c.outside || c.future ? undefined : `${c.date} · ${c.minutes ? `${c.minutes} 分钟` : '无学习记录'}`"
            @click="toggleDay(c)"
          >{{ c.dayNum }}</button>
        </div>
        <p v-if="selectedDate && !monthFailed" class="month__filter">只看 {{ dayDate(selectedDate) }} 的记录。</p>
      </section>

      <!-- 错误 -->
      <div v-if="loadError" class="errorbar" role="alert">
        {{ loadError }}
        <button type="button" class="errorbar__retry" @click="retryHistory">重新加载</button>
      </div>

      <!-- 加载 -->
      <div v-else-if="loading && !sessions.length" class="history__loading">
        <span class="spinner"></span>
        加载学习记录…
      </div>

      <!-- 空态（整页终态：统一结果组件）。2026-11-11 走查：此前只有一句
           「完成第一次学习后…」没有按钮，是全站唯一没有出口的空态——
           主行动去学习台，次级出口去规划目标，与路径页/知识图谱空态同构 -->
      <div v-else-if="!sessions.length" class="history__empty-wrap">
        <V2ResultState
          tone="empty"
          title="还没有学习记录"
          description="完成第一次学习后，这里会按时间记录你的每次会话。"
          action-text="去学习台"
          @action="goLearn"
        />
        <HistoryEmptyAlt />
      </div>

      <!-- 按日期分组的会话列表（2026-09-27 重排：按「日期 → 任务」聚合，
           同一天同一个任务的多条会话合并成一条，明细用「查看每次会话」展开） -->
      <div v-else class="history__list">
        <!-- 翻页失败：内联横幅 + 「重试本页」。已加载行与页码原样保留
             （页码由 sessions.length 推出，失败时没追加数据，重试天然落在同一页） -->
        <div v-if="pageError" class="errorbar" role="alert">
          {{ pageError }}
          <button type="button" class="errorbar__retry" @click="loadMore">重试本页</button>
        </div>
        <!-- 日筛选空态（state/iphone/8）：筛到无记录的日期此前只剩通用尾标「已加载全部记录」，
             语义误导（月视图有空态而日筛选没有）——明说该日无记录并给退路 -->
        <div v-if="selectedDate && !visibleGroups.length" class="history__emptyday" role="status">
          {{ dayDate(selectedDate) }} 没有学习记录。可以换一天，或
          <button type="button" class="history__emptyday-clear" @click="setDayFilter('')">取消筛选查看全部</button>
        </div>
        <section v-for="group in visibleGroups" :key="group.date" class="card history__day">
          <div class="history__day-head">
            <!-- 日期为主（原型 wf-hist__day-head 873-875：9月29日 周二），今昨为辅。
                 测试锁 `.history__day-head strong === ['今天']`，故日期走 <b>、今昨走 <strong> -->
            <b class="history__day-date" :title="group.date">{{ dayDate(group.date) }}</b>
            <strong v-if="dayRel(group.date)" class="history__day-rel">{{ dayRel(group.date) }}</strong>
            <span class="muted">
              {{ group.tasks.length }} 项<template v-if="group.minutes"> · {{ fmtMinutes(group.minutes) }}</template>
            </span>
          </div>
          <ul class="history__items">
            <li v-for="t in group.tasks" :key="t.key" class="history__item">
              <!-- 色点对读屏是冗余（状态文案在右侧徽章里），标记装饰；批19 aria 补课 -->
              <span class="history__dot" :class="`history__dot--${t.state}`" aria-hidden="true"></span>
              <div class="history__item-main">
                <!-- P2-34：完整标题挂 :title 作桌面悬停兜底（触屏无 hover，移动端出口是两行截断本身） -->
                <strong :title="t.title">{{ t.title }}</strong>
                <!-- 副行（原型 wf-hist__item-main span 882）：时长并入这一行，
                     聚合行多带一段「N 次会话」（类名被回归测试锁定） -->
                <span class="history__item-meta">{{ metaLine(t) }}</span>
                <span v-if="summaryOf(t)" class="history__item-sub" :title="summaryOf(t)">{{ summaryOf(t) }}</span>
                <!-- 明细：同日同任务的每次会话（时长/状态各自成行）。
                     动作只给「查看反馈」（每次会话各自的反馈页，目标不同）；
                     「继续/重新开始」由聚合行统一给（目标与明细相同的链接不重复渲染）。 -->
                <details v-if="t.sessions.length > 1" class="history__subs">
                  <summary>查看每次会话</summary>
                  <ul class="history__sublist">
                    <li v-for="s in t.sessions" :key="s.id">
                      <span class="history__sub-time" :title="sessionClockTitle(s)">{{ sessionClock(s) }}</span>
                      <span class="uc-badge" :class="stateBadgeCls(s)">{{ stateLabel(s) }}</span>
                      <span class="history__sub-min">{{ s.durationMinutes ? fmtMinutes(s.durationMinutes) : '—' }}</span>
                      <router-link
                        v-if="canViewFeedback(s)"
                        :to="feedbackLink(s)"
                        class="history__feedback"
                      >查看反馈 ›</router-link>
                    </li>
                  </ul>
                </details>
              </div>
              <!-- 右侧（原型 wf-hist__badge 883）：状态纯文字 + 动作文字链，同列右对齐 -->
              <div class="history__aside">
                <span class="uc-badge" :class="t.sessions.length > 1 ? stateBadgeClsForState(t.state) : stateBadgeCls(t.lead)">
                  {{ t.sessions.length > 1 ? stateLabelForState(t.state) : stateLabel(t.lead) }}
                </span>
                <!-- 动作与状态匹配（2026-09-27）：可继续 → 继续；中断未完成 → 重新开始；已完成且有小结 → 查看反馈。
                     2026-11-29：未命名任务（旧数据缺 taskTitle）不给「继续/重新开始」——
                     /learn/:id 会落在一个没有标题的空壳课上，不如只留反馈入口。 -->
                <router-link
                  v-if="t.state === 'resumable' && t.lead.taskId && !isUnnamed(t)"
                  :to="`/learn/${t.lead.taskId}`"
                  class="history__resume"
                >继续 ›</router-link>
                <router-link
                  v-else-if="t.state === 'ended' && t.lead.taskId && !isUnnamed(t)"
                  :to="`/learn/${t.lead.taskId}`"
                  class="history__restart"
                >重新开始 ›</router-link>
                <router-link
                  v-else-if="feedbackLinkFor(t)"
                  :to="feedbackLinkFor(t)"
                  class="history__feedback"
                >查看反馈 ›</router-link>
              </div>
            </li>
          </ul>
        </section>

        <!-- 加载更多 -->
        <div v-if="hasMore" class="history__more">
          <button type="button" class="btn-ghost" :disabled="loading" @click="loadMore">
            {{ loading ? '加载中…' : '加载更多' }}
          </button>
        </div>
        <p v-else-if="sessions.length" class="history__end">— 已加载全部记录 —</p>
      </div>
    </div>

  </CapabilityShell>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import request from '@/utils/api';
import CapabilityShell from '@/components/user/CapabilityShell.vue';
import V2ResultState from '@/components/ui/V2ResultState.vue';
import HistoryEmptyAlt from './HistoryEmptyAlt.vue';
import { localDateKey, localDateKeyFromIso } from '@/utils/date';
import { unwrap } from './unwrap';

interface SessionRecord {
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

const PAGE_SIZE = 30;
const router = useRouter();

/** 空态主行动：去学习台（/dashboard 的「继续/今日行动」是学习入口） */
function goLearn() {
  void router.push('/dashboard');
}

const sessions = ref<SessionRecord[]>([]);
const loading = ref(true);
/** 首屏失败：整页错误态（列表还没内容，只能整页重试） */
const loadError = ref('');
/** 翻页失败：内联横幅，已加载行保留 */
const pageError = ref('');
const hasMore = ref(true);

const doneStatuses = new Set(['completed', 'done', 'finished', 'closed']);

/** 会话三态：completed（已完成）/ resumable（可继续：active·paused）/ ended（已结束：timeout·discarded 等）。
    接口只过滤 superseded（stale 行被回收重开，无真实进展）。 */
type SessionState = 'completed' | 'resumable' | 'ended';

function sessionState(s: SessionRecord): SessionState {
  const status = String(s.status || '').toLowerCase();
  if (doneStatuses.has(status)) return 'completed';
  if (status === 'active' || status === 'paused' || status === 'in_progress') return 'resumable';
  return 'ended';
}

function stateLabel(s: SessionRecord): string {
  const status = String(s.status || '').toLowerCase();
  if (doneStatuses.has(status)) return '已完成';
  if (status === 'paused') return '上次停在这里';
  if (status === 'active' || status === 'in_progress') return '进行中';
  // 「已超时」是内部状态名，对学习者没有意义——它就是「中断了、没学完」（2026-09-27）
  if (status === 'timeout') return '中断未完成';
  // discarded = 用户点「重新开始」后旧会话被丢弃（duration 是真实有效时长，计入学习）
  if (status === 'discarded') return '已重开';
  if (status === 'superseded') return '已取代';
  return '已结束';
}

/** 聚合行的状态文案（多会话合并时用）：只说「能不能继续 / 完没完成」 */
function stateLabelForState(state: SessionState): string {
  if (state === 'completed') return '已完成';
  if (state === 'resumable') return '可继续';
  return '未完成';
}

function stateBadgeCls(s: SessionRecord): string {
  return stateBadgeClsForState(sessionState(s));
}

function stateBadgeClsForState(state: SessionState): string {
  if (state === 'completed') return 'uc-badge--ok';
  if (state === 'resumable') return 'uc-badge--warn';
  return 'uc-badge--muted';
}

/* 标题优先用任务名；任务行被删（路径下线/清理）时退回会话主题。
   注意 isUnnamed 仍只看 taskTitle：标题能显示不等于这节课还能继续学。 */
const taskTitle = (s: SessionRecord) => s.taskTitle || s.topic || '未命名任务';

/** 未命名任务（旧数据缺 taskTitle）：没有可识别的学习目标，右侧不给「继续/重新开始」 */
function isUnnamed(t: TaskGroup): boolean {
  return !t.sessions.some((s) => String(s.taskTitle ?? '').trim());
}

/** 有当堂小结的会话可查看反馈（评估页直接按 sessionId 取详情） */
function canViewFeedback(s: SessionRecord): boolean {
  return !!s.taskId && typeof s.wrapup === 'string' && s.wrapup.trim().length > 0;
}

function feedbackLink(s: SessionRecord): string {
  return `/learn/${s.taskId}/evaluation/${s.id}`;
}

/** 摘要兜底用消息原文时去掉行内 markdown 标记（主题小结本身是纯文本） */
function plainSnippet(text: string): string {
  return text
    .replace(/[*`~#>]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 摘要截断：60 字上限 + 省略号（2026-09-27：此前裸 slice 把句子切在半句上，
    看起来像数据坏了） */
function snippet(text: string, max = 60): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function sessionSummary(s: SessionRecord): string {
  try {
    const state = s.teachingState ? JSON.parse(s.teachingState) : null;
    const topic = state?.topicSummary || state?.summary?.topicSummary || state?.knowledgeSummary;
    if (typeof topic === 'string' && topic.trim()) return snippet(topic);
    const msg = s.messages ? JSON.parse(s.messages) : null;
    if (Array.isArray(msg) && msg.length) {
      const last = msg[msg.length - 1];
      const text = plainSnippet(String(last?.content || last?.text || ''));
      if (text) return snippet(text);
    }
  } catch {
    /* 忽略解析失败 */
  }
  return '';
}

interface DayGroup {
  date: string;
  minutes: number;
  items: SessionRecord[];
  /** 同日同任务聚合后的行（2026-09-27）：同一天同一个任务的多条会话合并成一条 */
  tasks: TaskGroup[];
}

interface TaskGroup {
  key: string;
  title: string;
  /** 按时间倒序 */
  sessions: SessionRecord[];
  minutes: number;
  state: SessionState;
  /** 代表性会话：可继续优先，其次最新（用于摘要与动作） */
  lead: SessionRecord;
}

/**
 * 会话归属的本地日期键。
 * 勿用 `String(iso).slice(0, 10)`：那是 UTC 切日，UTC+8 用户 00:00–08:00 学完的课
 * 会被归到「昨天」（2026-09-18 走查实测）。
 */
const dayKey = (iso?: string | null) => localDateKeyFromIso(iso);

/** 副标：今天/昨天（其余日期不给副标，日期本身已是主标签） */
const dayRel = (dateKey: string) => {
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, '0');
  const d = String(today.getDate()).padStart(2, '0');
  const yest = new Date(today.getTime() - 86400000);
  const ym = String(yest.getMonth() + 1).padStart(2, '0');
  const yd = String(yest.getDate()).padStart(2, '0');

  if (dateKey === `${y}-${m}-${d}`) return '今天';
  if (dateKey === `${yest.getFullYear()}-${ym}-${yd}`) return '昨天';
  return '';
};

/** 主标签（原型 wf-hist__day-head 874：「9月29日 周二」） */
const dayDate = (dateKey: string) => {
  const [yy, mm, dd] = dateKey.split('-').map(Number);
  const date = new Date(yy, (mm || 1) - 1, dd || 1);
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()] || '';
  return `${mm}月${dd}日 ${week}`;
};

/** 聚合行的状态：能继续 > 完成过 > 都没完成 */
function aggregateState(list: SessionRecord[]): SessionState {
  if (list.some((s) => sessionState(s) === 'resumable')) return 'resumable';
  if (list.some((s) => sessionState(s) === 'completed')) return 'completed';
  return 'ended';
}

/** 代表性会话：可继续的优先（给「继续」动作），否则取最新一条 */
function leadSession(list: SessionRecord[]): SessionRecord {
  return list.find((s) => sessionState(s) === 'resumable') || list[0];
}

/** 聚合行摘要：优先代表性会话，没有则找最近一条有摘要的 */
function summaryOf(t: TaskGroup): string {
  const lead = sessionSummary(t.lead);
  if (lead) return lead;
  const withSummary = t.sessions.find((s) => sessionSummary(s));
  return withSummary ? sessionSummary(withSummary) : '';
}

/** 聚合行的反馈入口（最近一条有当堂小结的会话的链接；没有则空串） */
function feedbackLinkFor(t: TaskGroup): string {
  const s = t.sessions.find((x) => canViewFeedback(x));
  return s ? feedbackLink(s) : '';
}

/** 明细行的时刻（本地 HH:mm） */
function sessionClock(s: SessionRecord): string {
  const d = new Date(String(s.startTime || s.endTime || ''));
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 明细时刻的绝对口径（title）：YYYY-MM-DD HH:mm，与页面可见的 M月D日 / HH:mm 互补 */
function sessionClockTitle(s: SessionRecord): string {
  const d = new Date(String(s.startTime || s.endTime || ''));
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd} ${sessionClock(s)}`;
}

/** 时长口径（2026-11-29 用户定稿）：与学习状态页一致，≥120 分钟切小时（一位小数），
    否则保留分钟整数——「本月 1107 分钟」「共 245 分钟」不该让读者自己心算。 */
function fmtMinutes(minutes: number): string {
  return minutes >= 120 ? `${(minutes / 60).toFixed(1)} 小时` : `${minutes} 分钟`;
}

/** 聚合行的副行文案：聚合行带「N 次会话 · 共 X 时/分」，单会话行直接给时长（原型副行） */
function metaLine(t: TaskGroup): string {
  const mins = t.minutes ? `共 ${fmtMinutes(t.minutes)}` : '';
  if (t.sessions.length > 1) {
    return `${t.sessions.length} 次会话${mins ? ` · ${mins}` : ''}`;
  }
  return t.minutes ? fmtMinutes(t.minutes) : '—';
}

/** 按本地日期把会话聚成「日 → 任务行」（列表与当日筛选共用） */
function groupSessions(list: SessionRecord[]): DayGroup[] {
  const map = new Map<string, DayGroup>();
  for (const s of list) {
    const key = dayKey(s.startTime || s.endTime);
    if (!key) continue;
    let group = map.get(key);
    if (!group) {
      group = { date: key, minutes: 0, items: [], tasks: [] };
      map.set(key, group);
    }
    group.items.push(s);
    group.minutes += s.durationMinutes || 0;
    // 聚合键：任务 id 优先，缺 id 退化为标题（旧数据）
    const taskKey = s.taskId || taskTitle(s);
    let task = group.tasks.find((t) => t.key === taskKey);
    if (!task) {
      task = { key: taskKey, title: taskTitle(s), sessions: [], minutes: 0, state: 'completed', lead: s };
      group.tasks.push(task);
    }
    task.sessions.push(s);
    task.minutes += s.durationMinutes || 0;
  }
  for (const group of map.values()) {
    for (const task of group.tasks) {
      task.sessions.sort((a, b) => String(b.startTime || '').localeCompare(String(a.startTime || '')));
      task.state = aggregateState(task.sessions);
      task.lead = leadSession(task.sessions);
    }
  }
  return [...map.values()];
}

const groupedSessions = computed<DayGroup[]>(() => groupSessions(sessions.value));

/** 日历点选的当天筛选：命中即只渲染这一天（数据取自整月请求，不受列表分页限制）。
 *  也接受学习台日历带过来的 `?date=YYYY-MM-DD`（明细只在这一页维护）。 */
const route = useRoute();
function dateFromQuery(): string {
  const raw = Array.isArray(route.query.date) ? route.query.date[0] : route.query.date;
  return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}
/** 月历游标的 URL 口径：`?date=` 优先（深链最具体），其次 `?month=YYYY-MM`。 */
function monthFromQuery(): { year: number; month: number } | null {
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
const visibleGroups = computed<DayGroup[]>(() => {
  if (!selectedDate.value) return groupedSessions.value;
  return groupSessions(monthSessions.value.filter((s) => dayKey(s.startTime || s.endTime) === selectedDate.value));
});

/* ---------- 整月日历（原型 wf-day 384-399 的整月版；月导航/7 列格/图例归本页） ----------
   数据独立于列表分页：/users/me/sessions 带 startDate/endDate + limit=500 拉整月。
   请求必须排在列表分页请求之后（回归测试锁 listCalls[0] = {page:1, limit:30}）。 */
const monthSessions = ref<SessionRecord[]>([]);
const initialMonth = monthFromQuery();
const monthCursor = ref(initialMonth ?? { year: new Date().getFullYear(), month: new Date().getMonth() });
const todayStr = localDateKey(new Date());
/* 月历请求失败标记：失败清空格子≠该月真无记录，空月提示句须避让（不误导） */
const monthFailed = ref(false);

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
    const nextMonth = monthFromQuery();
    if (nextMonth && (nextMonth.year !== monthCursor.value.year || nextMonth.month !== monthCursor.value.month)) {
      monthCursor.value = nextMonth;
      void loadMonth();
    }
  }
);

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

async function fetchMonthSessions(cursor: { year: number; month: number }) {
  const ym = `${cursor.year}-${String(cursor.month + 1).padStart(2, '0')}`;
  const lastDate = new Date(cursor.year, cursor.month + 1, 0).getDate();
  const res = await request.get('/users/me/sessions', {
    params: { startDate: `${ym}-01`, endDate: `${ym}-${String(lastDate).padStart(2, '0')}`, limit: 500 }
  });
  const data = unwrap<{ sessions?: SessionRecord[] }>(res);
  return Array.isArray(data) ? (data as unknown as SessionRecord[]) : data?.sessions || [];
}

async function loadMonth() {
  const seq = ++monthSeq;
  try {
    const list = await fetchMonthSessions(monthCursor.value);
    if (seq === monthSeq) {
      monthSessions.value = list;
      monthFailed.value = false;
      /* P2-33②：空月时按需查上月条数，供「N 月暂无记录 · 上月 N 项」提示句使用 */
      prevMonthCount.value = null;
      if (!list.length) void queryPrevMonthCount(monthCursor.value);
    }
  } catch {
    /* 月历失败不影响列表：清空即全部格子无色 */
    if (seq === monthSeq) {
      monthSessions.value = [];
      monthFailed.value = true;
    }
  }
}

/* P2-33②：空月提示的「上月 N 项」——轻量查询（limit=1 只取 total），按月缓存避免反复请求 */
const prevMonthCount = ref<number | null>(null);
const prevMonthCountCache = new Map<string, number>();
async function queryPrevMonthCount(cursor: { year: number; month: number }) {
  const d = new Date(cursor.year, cursor.month - 1, 1);
  const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const cached = prevMonthCountCache.get(ym);
  if (cached !== undefined) { prevMonthCount.value = cached; return; }
  try {
    const lastDate = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const res = await request.get('/users/me/sessions', {
      params: { startDate: `${ym}-01`, endDate: `${ym}-${String(lastDate).padStart(2, '0')}`, limit: 1 }
    });
    const total = (res as { total?: number })?.total;
    const n = typeof total === 'number' ? total : 0;
    prevMonthCountCache.set(ym, n);
    prevMonthCount.value = n;
  } catch {
    prevMonthCount.value = null;
  }
}

function monthKey(cursor: { year: number; month: number }): string {
  return `${cursor.year}-${String(cursor.month + 1).padStart(2, '0')}`;
}

/** 翻月/深链统一入口：游标、URL、月历请求三者一起走，避免“页面在 10 月、URL 还在 11 月”。 */
function setMonthCursor(cursor: { year: number; month: number }, syncQuery = true) {
  const changed = cursor.year !== monthCursor.value.year || cursor.month !== monthCursor.value.month;
  monthCursor.value = cursor;
  const nextMonth = monthKey(cursor);
  if (changed && selectedDate.value && !selectedDate.value.startsWith(nextMonth)) {
    selectedDate.value = '';
  }
  if (syncQuery) {
    const nextQuery: Record<string, string | null | (string | null)[] | undefined> = { ...route.query, month: nextMonth };
    if (changed || !selectedDate.value) delete nextQuery.date;
    void router.replace({ query: nextQuery });
  }
  if (changed) void loadMonth();
}

function shiftMonth(dir: number) {
  if (dir > 0 && isCurrentMonth.value) return;
  const d = new Date(monthCursor.value.year, monthCursor.value.month + dir, 1);
  setMonthCursor({ year: d.getFullYear(), month: d.getMonth() });
}

interface MonthCell {
  date: string;
  dayNum: number;
  minutes: number;
  outside: boolean;
  future: boolean;
  isToday: boolean;
  level: 0 | 1 | 2 | 3;
}

const minutesByDate = computed(() => {
  const map = new Map<string, number>();
  for (const s of monthSessions.value) {
    const key = dayKey(s.startTime || s.endTime);
    if (!key) continue;
    map.set(key, (map.get(key) ?? 0) + (s.durationMinutes || 0));
  }
  return map;
});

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

const monthTotals = computed(() => {
  let minutes = 0;
  let days = 0;
  for (const [, m] of minutesByDate.value) {
    if (m > 0) { minutes += m; days += 1; }
  }
  return { minutes, days, sessions: monthSessions.value.length };
});

/** 本月时长的数字与单位分开渲染（b 只包数字）；≥120 分钟与学习状态页同口径切小时 */
const monthTotalParts = computed(() => {
  const m = monthTotals.value.minutes;
  return m >= 120
    ? { value: (m / 60).toFixed(1), unit: '小时' }
    : { value: String(m), unit: '分钟' };
});

const weekdayLabels = ['一', '二', '三', '四', '五', '六', '日'];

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
    if (cursor.year !== monthCursor.value.year || cursor.month !== monthCursor.value.month) {
      monthCursor.value = cursor;
      void loadMonth();
    }
  }
  // 「查看全部」也要保留当前月份：只清日期，刷新后仍停在同一月的整月视图
  query.month = monthKey(monthCursor.value);
  void router.replace({ query });
}

async function load(reset = false) {
  // 首屏（sessions 空且 loading=true 初始）允许进入；后续加载中拦截（防并发翻页）
  if (loading.value && sessions.value.length > 0) return;
  loading.value = true;
  loadError.value = '';
  pageError.value = '';
  // 只有首屏失败才进整页错误态；翻页失败必须保住已加载的列表
  const isFirstScreen = reset || sessions.value.length === 0;
  try {
    const page = reset ? 1 : Math.floor(sessions.value.length / PAGE_SIZE) + 1;
    const res = await request.get('/users/me/sessions', {
      params: { page, limit: PAGE_SIZE }
    });
    // total 在响应顶层（与 data 平级，unwrap 只取 data）：首屏顺带回填「学习 N 次」统计，
    // 省掉原来单独的 limit=1 请求
    const data = unwrap<{ sessions?: SessionRecord[] }>(res);
    const items = Array.isArray(data) ? data as unknown as SessionRecord[] : data?.sessions || [];
    hasMore.value = items.length >= PAGE_SIZE;
    if (reset) {
      sessions.value = items;
    } else {
      const seen = new Set(sessions.value.map((s) => s.id));
      sessions.value = [...sessions.value, ...items.filter((s) => !seen.has(s.id))];
    }
  } catch {
    // 翻页失败不动 sessions：已加载行保留，页码由 length 推出、天然落在失败的那一页
    if (isFirstScreen) {
      loadError.value = '无法读取学习记录，请稍后重试。';
    } else {
      pageError.value = '本页加载失败，已加载的记录仍保留。';
    }
  } finally {
    loading.value = false;
  }
}

function loadMore() {
  void load(false);
}


/** P2-33②（设计评审）：日历默认定位最近有记录的月份——原默认渲染当前月，记录全在上月时
    首屏第一大卡是全灰空月，与下方「9月22日 N 项」脱节。取已加载会话的最新时间戳归月，
    无记录 / 时间戳不可解析时回落当前月 */
function syncMonthCursorToLatestRecord() {
  // URL 已指定日期/月份时，用户意图优先：不能因为“最近一条记录在 11 月”就把 10 月深链改回 11 月。
  if (initialMonth) return;
  let latest = '';
  for (const s of sessions.value) {
    const t = String(s.startTime || s.endTime || '');
    if (t > latest) latest = t;
  }
  if (!latest) return;
  const d = new Date(latest);
  if (Number.isNaN(d.getTime())) return;
  monthCursor.value = { year: d.getFullYear(), month: d.getMonth() };
}

/** 首屏加载与整页「重新加载」共用：先列表（回归锁 listCalls[0]），定月游标后再拉整月（重试也要重拉月卡）。 */
async function retryHistory() {
  await load(true);
  syncMonthCursorToLatestRecord();
  await loadMonth();
}
onMounted(() => { void retryHistory(); });
</script>

<style scoped>
/* 内容容器：宽度/内边距交给 CapabilityShell 的 .uc__main，这里只管卡间距 */
.history__body {
  display: grid;
  gap: var(--wf-space-4);
  align-content: start;
}
/* PC 双栏（2026-11-06 走查）：单列时日历被拉到 1100px 宽，日期格子成了 140px 宽的
   超扁长条，而且记录行标题与右端的动作链隔着近 900px。≥1024 改「左月历 38% +
   右记录列表 62%」：格子收敛成 ~42px 小方格，标题与动作的视线距离回到一屏内。 */
@media (min-width: 1024px) {
  .history__body {
    grid-template-columns: minmax(0, 38fr) minmax(0, 62fr);
    align-items: start;
  }
  .history__month {
    grid-column: 1;
    grid-row: 1;
    align-self: start;
  }
  .history__body > .history__list {
    grid-column: 2;
    grid-row: 1;
  }
  /* 错误横幅 / 加载态 / 全页空态：通栏，不塞半栏 */
  .history__body > .errorbar,
  .history__body > .history__loading {
    grid-column: 1 / -1;
    grid-row: 2;
  }
  /* 只剩一个孩子（整页空态/错误）时通栏，不留半栏空洞 */
  .history__body > :only-child {
    grid-column: 1 / -1;
    grid-row: 1;
  }
}

.history__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 0;
  color: var(--faint);
  font-size: calc(13px * var(--mk-fs-scale));
}

.history__list {
  display: grid;
  gap: 14px;
}

/* 整页空态 + 次级出口（2026-11-11）：主行动由 V2ResultState 给，规划目标作为第二路径。
   空态容器在双栏下按 :only-child 通栏（见顶部媒体查询）。 */
.history__empty-wrap { display: grid; justify-items: center; }
.history__empty-alt {
  margin: -10px 0 0;
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--faint);
}
.history__empty-goal {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 4px;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  text-decoration: none;
}
.history__empty-goal:hover { text-decoration: underline; }

.history__day {
  padding: 16px 18px;
}

.history__day-head {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  margin-bottom: 10px;
}

/* 主标签（原型 wf-hist__day-head strong 874）：「9月29日 周二」 */
.history__day-date {
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}
/* 副标：今天/昨天（原型没有，但列表里昨夜/前天的相对时间比年月日更好读） */
.history__day-rel {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
}
.history__day-head .muted { margin-left: auto; }

/* 日分组右侧的计数/时长是次级信息：12px + faint。
   原来这里只有 V2LearningState 有 `.muted`，本页照抄了同一份 markup 却没带样式，
   于是继承壳的 16px 基座——和左边的日期标题一样大，一眼看不出主次（2026-09-24 指出）。 */
.muted { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); font-weight: 600; }

/* 状态徽章改纯文字（原型 wf-hist__badge 883：11.5px 纯字重，无底无框）；
   uc-badge 类名被回归测试锁定（`.history__item .uc-badge` ×5），故保留类、清掉底/内边距。
   字号走 12px 下限（规则 16）。 */
.history__item .uc-badge {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  padding: 0;
  line-height: 1.5;
  background: none;
}
.history__item .uc-badge--warn { background: none; }

.history__items {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
}

/* 行内元素顶对齐（原型 wf-hist__item 876-877）：色点带 6px 上边距贴首行 */
.history__item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--line);
}

.history__dot {
  width: 8px;
  height: 8px;
  border-radius: var(--wf-radius-pill);
  background: var(--faint);
  flex: none;
  margin-top: 6px;
}

.history__dot--completed { background: var(--green); }
.history__dot--resumable { background: var(--blue); }
.history__dot--ended { background: var(--faint); }

.history__item-main {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
}

/* 行标题两行截断（P2-34：单行 nowrap 下实测 22/25 条截断且移动端无法看全文，
   两行让可读信息量翻倍；line-height 1.5→1.4 收敛两行占高。原单行截断
   nowrap/ellipsis/text-overflow 随之整体移除，不留死规则） */
.history__item-main strong {
  font-size: calc(14px * var(--mk-fs-scale));
  line-height: 1.4;
  color: var(--ink);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 聚合行/单行副行（原型 wf-hist__item-main span 882：12px muted）：
   聚合行带「N 次会话 · 共 X 分钟」，单会话行直接是时长（时长并入副行） */
.history__item-meta {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
}

/* 明细展开（同日同任务的每次会话） */
.history__subs { margin-top: 4px; }
/* 日筛选空态（state/iphone/8）：状态 + 退路一句话，弱化样式不抢列表 */
.history__emptyday {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 12px 14px;
  border: 1px dashed var(--line);
  border-radius: var(--wf-radius-lg);
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted);
}
.history__emptyday-clear {
  border: 0;
  background: transparent;
  padding: 4px 2px;
  min-height: 24px;
  font: inherit;
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  cursor: pointer;
  text-decoration: underline;
}
.history__subs > summary {
  cursor: pointer;
  width: fit-content;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--blue-deep);
  /* 热区（state/iphone/7）：默认 summary 实测仅 87×18，是逐次会话明细的唯一入口、
     低于 36px 触屏门禁——竖向 padding 扩命中高，负 margin 抵消占位不挤列表行距 */
  padding: 9px 6px;
  margin: -9px -6px;
  /* 系统三角退役：与全站 details 同用自绘 ▸（2026-10-27 收口） */
  list-style: none;
}
.history__subs > summary::-webkit-details-marker { display: none; }
.history__subs > summary::before { content: '▸'; display: inline-block; margin-right: 5px; transition: transform 0.12s ease; }
.history__subs[open] > summary::before { transform: rotate(90deg); }
.history__sublist {
  list-style: none;
  margin: 6px 0 0;
  padding: 0 0 0 10px;
  display: grid;
  gap: 6px;
  border-left: 2px solid var(--line);
}
@media (prefers-reduced-motion: no-preference) {
  .history__subs[open] > .history__sublist {
    animation: hist-sub-in 0.14s var(--wf-ease-out, ease) both;
  }
}
@keyframes hist-sub-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
.history__sublist li { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.history__sub-time { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); font-variant-numeric: tabular-nums; }
.history__sub-min { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); font-variant-numeric: tabular-nums; }

/* 摘要（原型没有，Vue 侧保留）：12px faint，两行封顶。
   原为单行 nowrap+ellipsis，但摘要实测 651–713px 挤在 210–236px 的栏里，
   触屏没有 hover、页面上也没有别的展开入口，剩下的内容用户全程看不到
   （2026-10-08 用户侧视觉检查）。两行封顶 + 模板上的 :title 悬停兜底，
   桌面与触屏各有一条出口。 */
.history__item-sub {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 右侧列：状态纯文字 + 动作文字链同行右对齐（2026-11-06 走查）：
   上下两列时「已完成」与「查看反馈 ›」隔着一行，单行并排扫读更快；窄屏原来也是这口径 */
.history__aside {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: var(--wf-space-2);
  flex: none;
  margin-left: auto;
}

/* 动作改文字链（原型无动作行，但「继续/查看反馈」是本页主要出口，保留）：
   13px/700 蓝链。触控高 36→44（P2-35：实测 60.7×36px、桌面档 38.9px 同低于 44 地板；
   基础样式抬齐而非只进移动媒体查询，字号不动、扩的是热区）。
   左右各外扩 6px 内边距（配等量负外边距，视觉与布局都不动）：像「继续」这种两字链接
   实测只有 35px 宽，只够高不够宽，横竖都得够才好点（2026-10-08 视觉检查）。
   2026-11-04：横向热区改只往左扩（12px 内边距 + -12px 左边距，右边归零）。原右向 6px 外扩
   越过卡片内容右缘、把 .history__aside 撑出 6px 横向溢出（scrollWidth 78 / clientWidth 72）；
   收掉右向即清溢出，文字位置、44px 高度热区与盒子宽度都保持不变。 */
.history__resume,
.history__feedback,
.history__restart {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 0 0 12px;
  margin: 0 0 0 -12px;
  border: 0;
  background: none;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  text-decoration: none;
  white-space: nowrap;
  transition: color 0.15s ease;
}
.history__resume:hover,
.history__feedback:hover,
.history__restart:hover {
  color: var(--blue);
  text-decoration: underline;
}

.history__more {
  display: flex;
  justify-content: center;
  padding: 8px 0;
}

.history__end {
  text-align: center;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint);
  padding: 4px 0;
}

/* ── 整月日历（原型 wf-week/wf-day 382-405 的整月版） ── */
.history__month {
  padding: 14px 18px;
  display: grid;
  gap: var(--wf-space-3);
}
.month__head {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
}
.month__title { font-size: calc(14px * var(--mk-fs-scale)); font-weight: 700; color: var(--ink); }
.month__nav {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  margin-left: auto;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
}
.month__arrow {
  /* 36×36 → 44×44（P2-35 触控地板）：min 尺寸扩的是热区，居中仍由 grid place-items 承担 */
  min-width: 44px;
  min-height: 44px;
  border-radius: var(--wf-radius-md);
  border: 1px solid var(--line);
  background: var(--surface);
  display: grid;
  place-items: center;
  cursor: pointer;
  color: var(--muted);
  font-size: calc(16px * var(--mk-fs-scale));
  line-height: 1;
  transition: border-color var(--wf-duration-fast, 120ms) ease, color var(--wf-duration-fast, 120ms) ease, background var(--wf-duration-fast, 120ms) ease;
}
.month__arrow:not(:disabled):hover {
  border-color: color-mix(in srgb, var(--blue) 35%, var(--line));
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
}
.month__arrow--off { opacity: 0.35; cursor: default; }
.month__clear {
  min-height: 36px;
  padding: 0 4px;
  border: 0;
  background: none;
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  cursor: pointer;
  transition: color var(--wf-duration-fast, 120ms) ease;
}
.month__clear:hover { color: var(--blue); text-decoration: underline; }
.month__meta {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
}
.month__meta b { color: var(--ink); font-weight: 800; }
/* P2-33②：空月事实说明（默认定位最近有记录月份后，手动翻到空月时出现），弱灰一行不抢格子 */
.month__empty {
  margin: 0;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint);
}
/* 图例（2026-11-11 走查 P1）：原四枚 12px 淡块在明暗两档都接近空白，色阶读不出。
   现在整组做成带描边的胶囊：14px 色块 + 每档自己的文字 + 末尾「分钟」单位；
   四档的色块各自加深（不与日期格共用同一档透明度——格子面积大，图例只有 14px）。 */
.month__legend {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-pill);
  background: var(--surface);
  color: var(--muted);
  font-weight: 600;
}
.month__legend-title { color: var(--faint); }
.month__lg-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.month__legend-unit { color: var(--faint); }
.lg {
  width: 14px;
  height: 14px;
  border-radius: var(--wf-radius-xs);
  display: inline-block;
  /* 所有档统一描边：浅档（无 / <30）在深色与浅色底上都能看出边界 */
  border: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
}
/* 热力四档（2026-10-09 修复顺序）：.mday 的 background:none 与 .mday--h* 特异性相同（scoped 后各带一个
   [data-v-*]），后写者胜。这些档位原先排在下面 .mday 之前，底色被整体清零——日历四档全无底色，
   浅色档 h3 的白字直接压在白卡上（对比 1:1，今天那个数字看不见），整张「整月节奏」在说假话。
   所以顺序固定为：.mday 基座 → 四档覆盖 → 外部/未来日重置（同为双类，靠后写生效）。 */
.mday {
  min-height: 36px;
  border-radius: var(--wf-radius-lg);
  border: 1px solid transparent;
  background: none;
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.mday:not(:disabled):not(.mday--selected):hover {
  border-color: color-mix(in srgb, var(--blue) 45%, var(--line));
}
/* 热力四档：只走 token 派生（h3 用 --mk-on-fill = 白字，明暗同值；它要求底是「饱和深底」，
   故 h3 底取 --mk-blue-fill(#2f6ae0，明暗同值的实心蓝) 而非 --blue：--blue 暗色档是
   #5b8def，白字压上去只有 3.2:1（2026-10-09 用户侧走查：暗色下 h3 被中和成中性灰底 + 近白字，
   与同行的灰日期文字撞色，>60 分档读不出；实测探针 .mday--h3 bg=rgb(107,107,107)）。
   --mk-blue-fill 明暗同值，白字 5.75:1，两档都不掉。 */
/* h0（当月无学习日）不再带底框（2026-11-06 二次走查）：ink 4% 浅底被读成「突兀的黑块」，
   而且与未来日（裸数字）两种长相并存像渲染缺了一半。现在当月 0 分钟日与未来日同一份干净底，
   只高亮有学习时长的日期（h1/h2/h3）；图例色块 .lg--0 保留浅底 + 描边，它是说明图例，需要可见 */
.lg--0 { background: color-mix(in srgb, var(--ink) 4%, transparent); border: 1px solid var(--line); color: var(--muted); }
.mday--h0 { background: none; color: var(--muted); }
.lg--1, .mday--h1 { background: color-mix(in srgb, var(--blue) 14%, transparent); color: var(--blue-deep); }
.lg--2, .mday--h2 { background: color-mix(in srgb, var(--blue) 32%, transparent); color: var(--blue-deep); }
.lg--3, .mday--h3 { background: var(--mk-blue-fill); color: var(--mk-on-fill); }
/* 图例色块单独加深（只作用于 14px 的 .lg，不改 .mday 日期格）：
   14px 的小色块用 14% 透明蓝在两种主题下都读成空白（2026-11-11 走查 P1）。
   与 --surface 实色混合而非 transparent，色块本体不透明、边界由统一描边给出。 */
.lg.lg--1 { background: color-mix(in srgb, var(--blue) 30%, var(--surface)); border-color: color-mix(in srgb, var(--blue) 55%, var(--line)); }
.lg.lg--2 { background: color-mix(in srgb, var(--blue) 58%, var(--surface)); border-color: color-mix(in srgb, var(--blue) 70%, var(--line)); }
.lg.lg--3 { border-color: color-mix(in srgb, var(--blue) 70%, var(--line)); }
/* 非当月日期（上月 26~31 / 下月 1~6）：压暗到 0.22（2026-11-06 走查）
   ——原来只是 --faint 灰、亮度与当月一样，一眼分不出哪天属于 11 月 */
.mday--outside, .mday--future {
  background: none;
  color: var(--faint);
  opacity: 0.22;
  font-weight: 500;
  cursor: default;
}

.month__grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}
.month__wd {
  text-align: center;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint);
}
.mday--today { border-color: var(--blue); }
.mday--selected { border-color: var(--blue-deep); box-shadow: inset 0 0 0 1px var(--blue-deep); }
.month__filter {
  margin: 0;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
}

@media (max-width: 1100px) {
  /* 断点从 640 一路提到 1100：学习者的「移动端模式」由底部 tab 条定义，而 tab 条
     在 ≤1100 就出现（V2Nav），密度此前卡在 900，901~1100 这一段是本页桌面刻度 +
     壳的移动刻度混着显示（实测 1000px：h1 28px、日分组卡 16×18）。现在与壳、与
     各页移动块统一到 1100，并配合 v2.css 里 .v2-page > main 的 720px 列宽。
     实测 390 下整页 2306px，其中三张统计卡竖排就占 309px（每张 95px，
     只装「学习次数 / 24 次」两行）。桌面本来就是三列，窄屏竖排是因为 26px 的数值
     在 100px 宽的列里放不下——把数值压到 19px、单位 11px、卡片内边距收到 10px 后
     三列重新放得下（320 下每列内容宽 72px，「271 分钟」实测 57px） */
  /* 加载态桌面 40px 上下留白，移动端收到 28（基线：加载/空态 ≤32） */
  .history__loading {
    padding: 28px 0;
  }

  .history__body {
    gap: var(--wf-space-3);
  }

  /* 统计卡与日分组再收一档（2026-09-24 反馈「内容都偏大」）。
     原来 .history__stat / .history__day 在这个块里各写了两遍（10px 与 10px 12px / 12px），
     同权重下后一条胜出、前一条是死规则——合并成一条。 */
  .history__day {
    padding: 12px;
  }

  .history__list {
    gap: 10px;
  }

  .history__day-head {
    gap: 6px;
  }

  .history__day-date {
    font-size: calc(14px * var(--mk-fs-scale));
  }

  /* 行内边距 10→9、间距 10→8：一行省 16px，24 条就是 380px；顺带把标题的可用宽度
     从 104px 提到 ~160px（比例问题：标题才是这一行里最该看清的东西） */
  .history__item {
    padding: 9px 0;
    gap: var(--wf-space-2);
  }

  .history__item-main strong {
    font-size: calc(13px * var(--mk-fs-scale));
  }

  .history__item-sub {
    font-size: calc(12px * var(--mk-fs-scale));
  }

  .history__month {
    padding: 12px;
  }

  .month__nav {
    margin-left: auto;
  }

  .month__legend {
    margin-left: 0;
    width: 100%;
    flex-wrap: wrap;
    row-gap: 6px;
  }

  .mday {
    /* 触控目标不低于 36（mobile:spec 的 lt36 门禁）：窄屏 7 列仍放得下 */
    min-height: 36px;
    font-size: calc(12.5px * var(--mk-fs-scale));
  }

  .history__end {
    padding: 2px 0;
    font-size: calc(12px * var(--mk-fs-scale));
  }
}
</style>
