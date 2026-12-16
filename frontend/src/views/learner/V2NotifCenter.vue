<template>
  <div class="nc" ref="rootRef">
    <!-- 合并触发按钮：通知 + AI 任务，无边框圆形铃铛 -->
    <button
      ref="bellRef"
      type="button"
      class="nc__bell"
      :class="{ 'nc__bell--open': open, 'nc__bell--busy': busyItems.length }"
      :aria-label="`通知${unread > 0 ? `（${unread} 条未读）` : ''}${busyItems.length ? `，${busyItems.length} 个 AI 任务进行中` : ''}`"
      aria-haspopup="dialog"
      :aria-expanded="open ? 'true' : 'false'"
      @click="toggle"
    >
      <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 2 9 2 9H4s2-2 2-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      <!-- AI 任务运行中：右下角小蓝点（原 44px 脉冲环在截图里会被冻结成一圈大描边） -->
      <span v-if="busyItems.length" class="nc__busy-dot" aria-hidden="true"></span>
      <!-- 通知未读：红点徽标（原型 wf-bell__dot 形态；具体条数在 aria-label 与面板 tab 里） -->
      <span v-if="unread > 0" class="nc__dot" aria-hidden="true"></span>
    </button>

    <!-- 合并下拉面板 -->
    <Transition name="nc-pop">
      <div v-if="open" ref="panelRef" class="nc__panel" role="dialog" aria-label="通知与 AI 任务" tabindex="-1">
        <!-- Tab 切换 -->
        <div class="nc__tabs" role="tablist" aria-label="通知与任务" @keydown="onTabKeydown">
          <button
            type="button"
            role="tab"
            class="nc__tab"
            :class="{ 'nc__tab--on': tab === 'notif' }"
            :aria-selected="tab === 'notif'"
            :tabindex="tab === 'notif' ? 0 : -1"
            @click="tab = 'notif'"
          >通知<template v-if="unread"> · {{ unread }} 未读</template></button>
          <button
            type="button"
            role="tab"
            class="nc__tab"
            :class="{ 'nc__tab--on': tab === 'tasks' }"
            :aria-selected="tab === 'tasks'"
            :tabindex="tab === 'tasks' ? 0 : -1"
            @click="tab = 'tasks'"
          >AI 任务<template v-if="busyItems.length"> · {{ busyItems.length }} 进行中</template></button>
        </div>

        <div class="nc__body">
          <!-- ============ 通知 Tab ============ -->
          <template v-if="tab === 'notif'">
            <div v-if="notifLoading" class="nc__empty"><span class="mk-spinner"></span> 加载中…</div>
            <template v-else-if="notifItems.length">
              <div
                v-for="n in notifItems"
                :key="n.id"
                class="nc__item"
                :class="{ 'nc__item--unread': !n.isRead, 'nc__item--link': !!n.link }"
                :title="n.body || ''"
                :role="n.link ? 'button' : undefined"
                :tabindex="n.link ? 0 : undefined"
                :aria-label="n.link ? n.title : undefined"
                @click="onNotifClick(n)"
                @keydown.enter.prevent="n.link && onNotifClick(n)"
              >
                <!-- 未读点在左（原型 wf-notif__dot 同位） -->
                <span class="nc__item-dot" :class="{ 'nc__item-dot--off': n.isRead }" aria-hidden="true"></span>
                <div class="nc__item-main">
                  <strong class="notice-title" :title="n.title">{{ n.title }}</strong>
                  <span v-if="n.body" class="nc__item-body">{{ n.body }}</span>
                  <span class="nc__item-time" :title="absoluteTime(n.createdAt)">{{ timeAgo(n.createdAt) }}</span>
                </div>
                <!-- 可跳转的行给一枚箭头（2026-11-11 走查）：没有它，整行可点只是隐藏行为。
                     无目标链接的通知不再渲染成按钮语义（避免键盘焦点落进死行）。 -->
                <span v-if="n.link" class="nc__item-go" aria-hidden="true">›</span>
              </div>
              <div class="nc__foot">
                <button v-if="notifTotal > notifItems.length" type="button" class="nc__more" @click="notifLoadMore">加载更多</button>
                <button v-if="unread > 0" type="button" class="nc__readall" @click="notifReadAll">全部已读</button>
              </div>
            </template>
            <!-- 加载失败：显示错误行（区别于空态） -->
            <div v-else-if="notifError" class="nc__empty nc__empty--error">
              <span>通知加载失败</span>
              <button type="button" class="nc__retry" @click="notifLoad(true)">重试</button>
            </div>
            <!-- 空态给出口径 + 下一步引导（其余空态均可操作/可去别处）：
                 说明通知何时产生，并给两个次级出口，避免只报「暂无」让人无处可去 -->
            <div v-else class="nc__empty">
              <span class="nc__empty-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22zm7-6v-5c0-3.07-1.64-5.64-4.5-6.32V4a2.5 2.5 0 0 0-5 0v.68C6.63 5.36 5 7.93 5 11v5l-2 2v1h18v-1l-2-2z" opacity=".85"/></svg>
              </span>
              <p>暂无通知</p>
              
              <span class="nc__empty-links">
                <router-link to="/dashboard">去学习台</router-link>
                <router-link to="/learning-paths">查看学习路径</router-link>
              </span>
            </div>
          </template>

          <!-- ============ AI 任务 Tab ============ -->
          <template v-else>
            <!-- 首屏/轮询为空时先给加载态，避免「正在取数」被读成「暂无任务」（原则 1） -->
            <div v-if="(refreshing || feedLoading) && !busyItems.length && !openSessions.length && !feed.length" class="nc__empty">
              <span class="mk-spinner"></span> 加载中…
            </div>
            <!-- 取数失败不能读成「暂无任务」（原则 1）：与空态分开，并给就地重试 -->
            <div
              v-if="!refreshing && !feedLoading && feedError && !busyItems.length && !openSessions.length && !feed.length"
              class="nc__empty nc__empty--error"
            >
              <span>AI 任务记录加载失败</span>
              <button type="button" class="nc__retry" @click="refresh">重试</button>
            </div>
            <!-- 有其他内容时错误只占一行，不抢整块；但仍要说出来（不静默） -->
            <div v-if="!refreshing && !feedLoading && feedError && (busyItems.length || openSessions.length)" class="nc__inline-error">
              <span>已完成记录加载失败</span>
              <button type="button" class="nc__retry" @click="refresh">重试</button>
            </div>
            <!-- 课堂两档（2026-11-03）：由服务端给的 lastActiveAt/activity 判定，与断线恢复窗口同源。
                 不叫「进行中/运行中」混排——那会和后台任务的「运行中」读成一回事，故两档都冠以「课堂」。 -->
            <div v-if="liveSessions.length" class="nc__section">
              <div class="nc__section-label">课堂进行中</div>
              <div v-for="s in liveSessions" :key="s.sessionId" class="nc__task">
                <div class="nc__task-content">
                  <div class="nc__task-row">
                    <strong>{{ s.topic || s.subject || '未命名课堂' }}</strong>
                  </div>
                  <span class="nc__task-detail">{{ openSessionDetail(s) }}</span>
                </div>
              </div>
            </div>
            <div v-if="idleSessions.length" class="nc__section" :class="{ 'nc__section--border': liveSessions.length }">
              <div class="nc__section-label">课堂空闲中</div>
              <div v-for="s in idleSessions" :key="s.sessionId" class="nc__task">
                <div class="nc__task-content">
                  <div class="nc__task-row">
                    <strong>{{ s.topic || s.subject || '未命名课堂' }}</strong>
                  </div>
                  <span class="nc__task-detail">{{ idleSessionDetail(s) }}</span>
                </div>
              </div>
            </div>

            <!-- 进行中任务（2026-11-06 走查 图5）：段标题「▶ 运行中」已删——tab 已写
                 「AI 任务 · N 进行中」，卡片标题再说「正在生成学习路径」就是第三、四遍同一句。
                 现在一条任务只说两层：标题=正在生成的路径方向名，副文=正在做什么。 -->
            <div v-if="busyItems.length" class="nc__section" :class="{ 'nc__section--border': liveSessions.length || idleSessions.length }">
              <div v-for="item in busyItems" :key="item.key" class="nc__task nc__task--running">
                <div class="nc__task-bar"></div>
                <div class="nc__task-content">
                  <div class="nc__task-row">
                    <strong>{{ item.title }}</strong>
                  </div>
                  <span v-if="item.detail" class="nc__task-detail">{{ item.detail }}</span>
                  <div class="nc__task-progress"><i></i></div>
                </div>
              </div>
            </div>

            <!-- AI 任务记录（2026-11-29 降噪）：先失败、后完成。
                 学习者只需要知道「哪个业务对象、成没成」，内部阶段调用次数与逐条流水不再上屏；
                 整行点击去业务对象（路径/课堂/目标对话），行尾只留移除。 -->
            <div v-if="feedGroups.length" class="nc__records">
              <div
                v-for="(group, gi) in feedGroups"
                :key="group.key"
                class="nc__section"
                :class="{ 'nc__section--border': gi > 0 || busyItems.length }"
              >
                <div class="nc__section-label">
                  <span
                    class="nc__section-label-icon"
                    :class="group.key === 'done' ? 'nc__section-label-icon--done' : 'nc__section-label-icon--err'"
                    aria-hidden="true"
                  >
                    <svg v-if="group.key === 'done'" viewBox="0 0 24 24" width="10" height="10"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
                    <svg v-else viewBox="0 0 24 24" width="10" height="10"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 4.5a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-2.4 0V7.7A1.2 1.2 0 0 1 12 6.5zm0 12.3a1.4 1.4 0 1 1 0-2.8 1.4 1.4 0 0 1 0 2.8z"/></svg>
                  </span>
                  {{ group.label }} · {{ group.items.length }} 条
                </div>
                <ul class="nc__feed">
                  <li
                    v-for="ev in group.items"
                    :key="ev.key"
                    class="nc__task nc__task--done"
                    :class="[`nc__task--${ev.tone}`, { 'nc__task--linkable': ev.link }]"
                  >
                    <div class="nc__task-bar nc__task-bar--done" :class="`nc__task-bar--${ev.tone}`"></div>
                    <component
                      :is="ev.link ? 'a' : 'div'"
                      :href="ev.link || undefined"
                      class="nc__task-content"
                      :class="{ 'nc__task-content--link': ev.link }"
                      @click="ev.link && openFeedLink(ev.link, $event)"
                    >
                      <div class="nc__task-row">
                        <span class="nc__task-label">{{ ev.label }}</span>
                        <span v-if="ev.subject" class="nc__task-subject">{{ ev.subject }}</span>
                        <span v-if="ev.tone === 'err'" class="nc__task-state">已中断</span>
                        <span class="nc__task-time" :title="absoluteTime(ev.rawTime)">{{ ev.time }}</span>
                      </div>
                    </component>
                    <button
                      type="button"
                      class="nc__task-dismiss"
                      title="移除"
                      aria-label="移除这条动态"
                      @click="feedDismiss(ev.key)"
                    >
                      <svg viewBox="0 0 24 24" width="11" height="11"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
                    </button>
                  </li>
                </ul>
              </div>
              <!-- 记录段末出口：查看更早（截断时）+ 全部调用日志（仅在开放调用日志入口时展示） -->
              <div v-if="feedTruncated || SHOW_USER_AGENT_LOGS" class="nc__feed-foot">
                <button v-if="feedTruncated" type="button" class="nc__more" @click="feedLoadMore">查看更早 ›</button>
                <router-link v-if="SHOW_USER_AGENT_LOGS" to="/user/agent-logs" class="nc__all-logs">查看全部调用日志 ›</router-link>
              </div>
            </div>

            <!-- 空态给出口（R6D）：照抄上方通知空态的出口结构（.nc__empty-links + 去学习台），
                 原句尾「可以先去学习台或路径页开始一次学习」的指路由按钮承担 -->
            <div v-if="!refreshing && !feedLoading && !feedError && !busyItems.length && !openSessions.length && !feed.length" class="nc__empty">
              <span class="nc__empty-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="28" height="28"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M9 7h6M9 12h6M9 17h3"/><rect x="3" y="3" width="18" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
              </span>
              <p>暂无 AI 任务</p>
              
              <span class="nc__empty-links">
                <router-link to="/dashboard">去学习台</router-link>
              </span>
            </div>
          </template>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
/**
 * V2NotifCenter：通知 + AI 任务 合并中心（导航栏单铃铛入口）
 * - 铃铛：无边框圆形（初始风格），通知未读红点数字、AI 任务运行中脉冲环
 * - 面板：Tab 切换「通知」/「AI 任务」，默认落在有内容的一栏
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import api from '@/utils/api';
import { timeAgo } from '@/views/admin/live';
import { learningAPI } from '@/api/learning';
import { isDesignPollingActive } from './learningPathProgress';
import { aiTeachingAPI, type ActiveSessionInfo } from '@/api/aiTeaching';
import { getAgentLogs } from '@/api/userCustom';
import { agentLabelOf } from './agent-labels';
import { onTabRowKeydown } from '@/utils/rovingTablist';
import { SHOW_USER_AGENT_LOGS } from '@/views/user/settings-features';

const router = useRouter();

interface NotifItem {
  id: string; title: string; body: string | null; kind: string;
  link: string | null; isRead: boolean; createdAt: string;
}
interface BusyItem { key: string; title: string; detail?: string }
interface FeedEvent {
  key: string; label: string; subject?: string;
  time: string; tone: 'ok' | 'err' | 'muted'; rawTime: number;
  /** 有明确业务对象时给站内深链（路径/任务/目标对话）；没有就保持纯信息行，不做假可点 */
  link?: string;
  /** 路径行按 pathId 回填主题名（metadata 本身不带 subject） */
  pathId?: string;
}
interface FeedGroup { key: 'failed' | 'done'; label: string; items: FeedEvent[] }

/* ---------- 面板状态 ---------- */
const open = ref(false);
/** 通知 / AI 任务两枚页签：方向键在行内切换并移动焦点 */
function onTabKeydown(e: KeyboardEvent): void {
  onTabRowKeydown(e, (i) => { tab.value = i === 0 ? 'notif' : 'tasks' })
}

const tab = ref<'notif' | 'tasks'>('notif');
const rootRef = ref<HTMLElement | null>(null);
const bellRef = ref<HTMLButtonElement | null>(null);
const panelRef = ref<HTMLElement | null>(null);

/** 2026-11-04 修复：固定面板的 top 要让开吸顶公告横幅（.anb 实测高度，桌面 41px/移动端 107px 均不固定）。
 *  有横幅时写「横幅底边 + 顶栏高」；无横幅（或桌面，横幅在流内不与固定面板重叠）则清掉、回落 CSS 里的 64px 顶栏高。 */
function syncPanelTop() {
  const banner = document.querySelector('.anb');
  // 2026-11-04 修复：横幅底边只是顶栏顶边，面板还须再下让一条吸顶顶栏（否则边界对齐顶栏顶边，
  // 面板把整条顶栏连铃铛一起盖住）；按实测 .v2nav-bar 高补齐，与无横幅回落 64px（顶栏高）同参照。
  const navH = Math.round(document.querySelector('.v2nav-bar')?.getBoundingClientRect().height ?? 0);
  const top = banner ? Math.round(banner.getBoundingClientRect().bottom) + (navH || 64) : 0;
  if (top > 0) document.documentElement.style.setProperty('--nc-panel-top', `${top}px`);
  else document.documentElement.style.removeProperty('--nc-panel-top');
}

/* ---------- 通知 ---------- */
const notifItems = ref<NotifItem[]>([]);
const notifTotal = ref(0);
const notifPage = ref(1);
const notifLoading = ref(false);
const notifError = ref(false);

/* 未读数以后端列表接口自带的权威 unread 为准（服务端全量统计）：
   此前 computed 只数「已加载首页 ≤10 条」且轮询从不刷新通知——
   第 11 条未读开始角标就永远偏小、新通知不亮灯（2026-09-27 修复） */
const unreadCount = ref(0);
const unread = computed(() => unreadCount.value);

async function notifLoad(reset = true) {
  if (reset) { notifPage.value = 1; notifItems.value = []; }
  notifLoading.value = true;
  notifError.value = false;
  try {
    const res = await api.get('/notifications', { params: { page: notifPage.value, limit: 10 } });
    // 用户侧 api 画像 unwrapResponse:true（utils/api.ts:99）→ res 已是响应体
    // {success, data:{items, pagination, unread}}，再取一层 .data 会永远落到空对象
    //（铃铛不亮红点、列表恒空，2026-10-05 修复）。单跳取 res.data。
    const data = res.data ?? {};
    const list = data.items || [];
    if (reset) notifItems.value = list;
    else notifItems.value = [...notifItems.value, ...list];
    notifTotal.value = data.pagination?.total ?? notifItems.value.length;
    if (typeof data.unread === 'number') unreadCount.value = data.unread;
  } catch {
    notifError.value = true;
  } finally {
    notifLoading.value = false;
  }
}
/** 角标专用轻量刷新（limit=1 最小负载，只要 data.unread）：挂在既有轮询上顺带执行 */
async function refreshUnread() {
  try {
    const res = await api.get('/notifications', { params: { page: 1, limit: 1 } });
    const data = res.data ?? {};
    if (typeof data.unread === 'number') unreadCount.value = data.unread;
  } catch { /* 静默：角标失败不干扰 AI 任务轮询 */ }
}
function notifLoadMore() { notifPage.value += 1; void notifLoad(false); }
async function notifReadAll() {
  try {
    await api.post('/notifications/read-all');
    notifItems.value = notifItems.value.map((n) => ({ ...n, isRead: true }));
    unreadCount.value = 0;
  } catch { /* 静默 */ }
}
function onNotifClick(n: NotifItem) {
  if (!n.isRead) {
    void api.post(`/notifications/${encodeURIComponent(n.id)}/read`);
    n.isRead = true;
    unreadCount.value = Math.max(0, unreadCount.value - 1);
  }
  const link = n.link;
  if (!link) return;
  // 仅放行 http(s) 与站内相对路径；javascript:/data: 等危险 scheme 一律丢弃。
  // 站内路径此前走 window.location.href 整页刷新，改 router.push 走 SPA 导航
  if (/^https?:\/\//i.test(link)) {
    window.location.href = link;
  } else if (link.startsWith('/')) {
    open.value = false;
    void router.push(link);
  }
}

/** 已完成任务行的目标对象跳转（metadata 给了 pathId/taskId 才有链接）：
    用原生 <a> + router.push，保留中键/新窗口语义的同时留在 SPA 内。 */
function openFeedLink(link: string, e: MouseEvent) {
  e.preventDefault();
  open.value = false;
  void router.push(link);
}

/** 相对时间的绝对口径（title）：YYYY-MM-DD HH:mm；接受 ISO 字符串或毫秒数 */
function absoluteTime(t?: string | number | null): string {
  if (t === null || t === undefined || t === '' || t === 0) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

/* ---------- AI 任务（原 V2TaskCenter 逻辑） ---------- */
const busyItems = ref<BusyItem[]>([]);
/** 可继续的课堂（2026-11-03 口径修正）：不是后台任务，不进 busyItems/角标；按服务端 activity 分「进行中 / 空闲中」两档 */
const openSessions = ref<ActiveSessionInfo[]>([]);
const feed = ref<FeedEvent[]>([]);
const feedError = ref(false);
const feedLoading = ref(false);
const refreshing = ref(false);
const lastSync = ref<number | null>(null);
let busy = false;
let pollTimer = 0;
let manualCursor = 0;
let feedAll: FeedEvent[] = [];
const dismissed = new Set<string>();
/** pathId → 路径标题：路径行 metadata 只有 pathId，没有学习者可读的主题名 */
const pathTitleById = ref<Map<string, string>>(new Map());
const PAGE_SIZE = 8;
const SLOW_MS = 60_000;
const FAST_MS = 12_000;

const feedTruncated = computed(() => feedAll.length > feed.value.length);


interface AgentLog {
  id: string; agentId: string; success: boolean; durationMs?: number;
  calledAt: string; errorCode?: string | null; metadata?: string | null;
}
function unwrapLogs(payload: unknown): AgentLog[] {
  const body = payload as { data?: { logs?: AgentLog[] } } | null;
  return Array.isArray(body?.data?.logs) ? body!.data!.logs! : [];
}
function toFeed(logs: AgentLog[]): FeedEvent[] {
  return logs
    .filter((log) => !dismissed.has(log.id || `${log.calledAt}-${log.agentId}`))
    .map((log) => {
      const meta = (() => {
        try { return log.metadata ? JSON.parse(log.metadata) : {}; }
        catch { return {}; }
      })() as Record<string, unknown>;
      const label = agentLabelOf(log.agentId, (log as unknown as { phase?: string | null }).phase);
      const subject = (meta.subject || meta.taskTitle || meta.title) as string | undefined;
      /* 目标对象只从元数据里取（pathId 由 path-agent 行写入、taskId 由课堂/任务行写入、
         conversationId 由目标澄清行写入）；取不到就不造链接。 */
      const pathId = String(meta.pathId || '').trim();
      const taskId = String(meta.taskId || '').trim();
      const conversationId = String(meta.conversationId || meta.sessionId || '').trim();
      const link = pathId
        ? `/learning-path/${encodeURIComponent(pathId)}`
        : taskId
          ? `/learn/${encodeURIComponent(taskId)}`
          : log.agentId === 'skill:goal-conversation' && conversationId
            ? `/goal-conversation/${encodeURIComponent(conversationId)}`
            : '';
      return {
        key: log.id || `${log.calledAt}-${log.agentId}`,
        label,
        ...(subject ? { subject } : {}),
        ...(pathId ? { pathId } : {}),
        time: timeAgo(log.calledAt),
        tone: log.success ? 'ok' : 'err',
        rawTime: new Date(log.calledAt).getTime() || 0,
        ...(link ? { link } : {})
      };
    });
}

/** 路径行补主题名：metadata 只有 pathId，标题从 paths 列表回填；没有就保持原样 */
function withPathSubject(ev: FeedEvent): FeedEvent {
  if (ev.subject || !ev.pathId) return ev;
  const title = pathTitleById.value.get(ev.pathId);
  return title ? { ...ev, subject: title } : ev;
}

/** 记录分两档：未完成在上（需要处理），已完成在下；不再把失败行塞进「已完成」 */
const feedGroups = computed<FeedGroup[]>(() => {
  const failed = feed.value.filter((ev) => ev.tone === 'err');
  const done = feed.value.filter((ev) => ev.tone !== 'err');
  return [
    ...(failed.length ? [{ key: 'failed' as const, label: '未完成', items: failed }] : []),
    ...(done.length ? [{ key: 'done' as const, label: '已完成', items: done }] : [])
  ];
});
async function collectBusy(): Promise<void> {
  try {
    const paths = await learningAPI.getPathsOverview();
    // 同一笔请求顺带建 pathId→标题索引：记录行只有 pathId，标题不能凭空造
    const titles = new Map<string, string>();
    for (const path of paths) {
      if (path?.id) titles.set(String(path.id), String(path.title || ''));
    }
    pathTitleById.value = titles;
    // 并行刷新时 feed 可能先到，标题回填后重算一次窗口
    if (feedAll.length) feedApplyWindow();
    // 只把真正 queued/processing 的设计 run 当「AI 任务」；失败/暂停/就绪不占进行中位。
    const busyPath = paths.find((p) => !!p.generationLifecycle && isDesignPollingActive(p.generationLifecycle));
    if (busyPath) {
      const lc = busyPath.generationLifecycle as Record<string, any>;
      const designDone = lc.design?.completedStages ?? lc.completedStages ?? 0;
      const designTotal = lc.design?.totalStages ?? lc.totalStages ?? 0;
      const progress = designTotal ? `（已就绪 ${designDone}/${designTotal} 阶段）` : '';
      const stage = lc.canStartLearning === true
        ? `后续阶段正在准备${progress}，已就绪部分可继续学习`
        : `正在规划阶段与课时…${designTotal ? `（${designDone}/${designTotal}）` : ''}`;
      busyItems.value.push({
        key: `path-${busyPath.id}`,
        // 标题写「哪条路径」而不是「正在生成学习路径」：后者在 tab/段标题/进度条上已重复到第四遍
        title: busyPath.title || '学习路径',
        detail: stage
      });
    }
  } catch { /* 忽略 */ }
}

/**
 * 「可继续的课堂」——原先这些会话被塞进「运行中 / AI 任务进行中」，还挂着进度条动画：
 * 课堂**不是后台任务**，没有任何东西在跑；而 `sessions/active` 只给 startTime/messageCount、
 * **不给最近活跃时间**，所以「进行中」是面板验证不了的宣称。真人走查实锤：面板说「课堂进行中」
 * 而路径列表说「待开始」（那条会话是数据残留 + 2h 空闲回收窗口内的）。
 *
 * 现在：服务端补上 `lastActiveAt`（每会话最近一条消息时间）并按断线恢复窗口判出 `activity`，
 * 面板只做两件事——进行中的课说「始于几点 · 已几轮」，空闲中的课说「最近活跃多久前 · 已几轮」。
 * 阈值不在前端：档位口径与 RECOVERY_WINDOW_MS 同源（见后端 sessions/active 路由注释）。
 */
async function collectOpenSessions(): Promise<void> {
  try {
    const active = await aiTeachingAPI.getActiveSessions();
    openSessions.value = Array.isArray(active) ? active : [];
  // eslint-disable-next-line local/no-silent-empty-catch -- 活跃课堂为辅：主 feed 失败已由 feedError 呈现，这里不重复打扰
  } catch {
    openSessions.value = [];
  }
}

/** 会话条目副文：起始时刻 + 已进行轮次（都来自接口，不猜测状态） */
function openSessionDetail(s: ActiveSessionInfo): string {
  const parts: string[] = [];
  const started = s.startTime ? new Date(s.startTime) : null;
  if (started && !Number.isNaN(started.getTime())) {
    const hh = String(started.getHours()).padStart(2, '0');
    const mm = String(started.getMinutes()).padStart(2, '0');
    parts.push(`始于 ${hh}:${mm}`);
  }
  if (s.messageCount) parts.push(`已 ${s.messageCount} 轮`);
  return parts.join(' · ') || '尚未开始对话';
}

/**
 * 空闲档副文：说清"多久没动了"——这是空闲与进行中的唯一差别所在。
 * 服务端给的 lastActiveAt 是每会话最近一条消息时间；缺失时退回起始时刻口径。
 */
function idleSessionDetail(s: ActiveSessionInfo): string {
  const parts: string[] = [];
  if (s.lastActiveAt) {
    const t = new Date(s.lastActiveAt);
    if (!Number.isNaN(t.getTime())) parts.push(`最近活跃 ${timeAgo(s.lastActiveAt)}`);
  }
  if (!parts.length) parts.push(openSessionDetail(s));
  else if (s.messageCount) parts.push(`已 ${s.messageCount} 轮`);
  return parts.join(' · ');
}

/** 进行中：服务端判定的 activity（缺字段按 active，保持旧接口行为不变） */
const liveSessions = computed(() => openSessions.value.filter((s) => s.activity !== 'idle'));
/** 空闲中：最近活跃已超过断线恢复窗口，课还在、可以接着上 */
const idleSessions = computed(() => openSessions.value.filter((s) => s.activity === 'idle'));
async function refresh() {
  if (refreshing.value) return;
  refreshing.value = true;
  const prevBusy = busy;
  const prevCount = busyItems.value.length;
  busyItems.value = [];
  // 未读角标刷新挂在同一轮询上：轮询本来就在跑（忙 12s/闲 60s），不另起定时器。
  // 记录流只在面板打开时拉：agent-logs 实测 55KB / ~1.1s，此前每页挂载都拉一次，
  // 而铃铛闭合时它根本不可见（未读红点由 /notifications 单独驱动）。
  await Promise.allSettled([
    collectBusy(),
    collectOpenSessions(),
    refreshUnread(),
    ...(open.value ? [feedRefresh()] : [])
  ]);
  // busy 只认后台任务（路径生成）：课堂是"有东西可继续"，不是"有东西在跑"，
  // 更不该按 12s 快轮询去追它（会话状态不会秒级变化）
  busy = busyItems.value.length > 0;
  if (open.value && busy !== prevBusy && !busy && prevCount > 0) await feedRefresh();
  lastSync.value = Date.now();
  refreshing.value = false;
}
let feedLoadedAt = 0;
async function feedRefresh() {
  feedLoading.value = true;
  try {
    const res = await getAgentLogs({ limit: 30, includeSystem: false });
    feedAll = toFeed(unwrapLogs(res));
    feedLoadedAt = Date.now();
    feedApplyWindow();
    feedError.value = false;
  } catch {
    /* 失败要保持成失败：空列表会被读成「暂无任务」，所以单开一档错误态 */
    feedError.value = true;
  } finally {
    feedLoading.value = false;
  }
}
/** 面板打开时的懒加载：空列表或距上次成功超过 60s 才补拉，避免每次点开都打接口 */
function ensureFeed() {
  if (feedAll.length && Date.now() - feedLoadedAt < 60_000) return;
  void feedRefresh();
}
function feedApplyWindow() {
  feed.value = feedAll.slice(0, PAGE_SIZE + manualCursor).map(withPathSubject);
}
function feedLoadMore() {
  manualCursor += PAGE_SIZE;
  feedApplyWindow();
}
function feedDismiss(key: string) {
  dismissed.add(key);
  feedAll = feedAll.filter((f) => f.key !== key);
  feedApplyWindow();
}
function schedulePoll() {
  window.clearTimeout(pollTimer);
  pollTimer = window.setTimeout(pollOnce, busy ? FAST_MS : SLOW_MS);
}
async function pollOnce() {
  if (document.hidden) { schedulePoll(); return; }
  await refresh();
  schedulePoll();
}

/* ---------- 交互 ---------- */
/** 打开时移焦进面板（读屏按 dialog 播报、Esc 立即可达）；关闭/Esc 归还铃铛，
    不再把键盘用户留在被遮住或已卸载的节点上（2026-10-05 a11y 修复）。 */
function closePanel() {
  if (!open.value) return;
  open.value = false;
  void nextTick(() => bellRef.value?.focus({ preventScroll: true }));
}
function toggle() {
  if (open.value) { closePanel(); return; }
  syncPanelTop();
  open.value = true;
  /* 默认落哪一栏（2026-11-11 走查）：铃铛首先是通知入口。有未读通知就先看通知；
     没有未读时才让有内容的 AI 任务优先；两者都空则停在通知空态（给出学习入口）。 */
  const tasksHaveContent = busyItems.value.length > 0 || openSessions.value.length > 0 || feed.value.length > 0;
  tab.value = unread.value > 0 ? 'notif' : (tasksHaveContent ? 'tasks' : 'notif');
  if (!notifItems.value.length) void notifLoad();
  ensureFeed();
  void nextTick(() => panelRef.value?.focus({ preventScroll: true }));
}
function onDocClick(e: MouseEvent) {
  /* 通知「加载更多」点击后 notifLoading 会立刻清空旧列表，被点的 .nc__more 已从 DOM
     移除；此时 contains(e.target) 为 false，会把面板误判成点了外部而关闭（2026-12-16
     按钮级走查 P3）。事件派发时保存的 composedPath 仍含 .nc 根节点，用它判断来源。 */
  if (!open.value || !rootRef.value) return;
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  if (!path.includes(rootRef.value) && !rootRef.value.contains(e.target as Node)) closePanel();
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') closePanel();
}
onMounted(() => {
  void refresh();
  schedulePoll();
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
  // 视口宽度变化（桌面↔移动档）会改变横幅换行高度与面板定位基准，重算 top
  window.addEventListener('resize', syncPanelTop);
});
onBeforeUnmount(() => {
  window.clearTimeout(pollTimer);
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', syncPanelTop);
});
</script>

<style scoped>
.nc { position: relative; flex-shrink: 0; }

/* ================= 铃铛按钮（无边框圆形，原型 wf-iconbtn 44px） ================= */
.nc__bell {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.nc__bell:hover { background: var(--mk-surface-2); color: var(--ink); }
.nc__bell--open { background: var(--mk-surface-2); color: var(--ink); }
.nc__bell--busy { color: var(--blue); }

/* 通知未读徽标：原型红点形态（8px 圆 + 表面描边圈，钉在铃铛右上角） */
.nc__dot {
  position: absolute;
  top: 9px;
  right: 10px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--red);
  border: 2px solid var(--surface);
  pointer-events: none;
}

/* AI 任务运行中：蓝点钉回铃铛右上角（2026-11-06 走查 图3）。
   2026-11-04 曾把它挪到右下角来避让未读红点——但 44px 圆钮里右下角离铃铛字形太远，
   截图里读作「掉到按钮外面」的排版错位。改回右上角（贴字形右上角 7px），
   与未读红点并存时由下面那条规则把红点左移，两点横排不互叠。 */
.nc__busy-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--blue);
  box-shadow: 0 0 0 1.5px var(--surface);
  pointer-events: none;
}
/* 未读 + AI 任务进行中并存：蓝点占右上角，红点让到它左侧（横排两枚 7px 点） */
.nc__bell--busy .nc__dot {
  top: 6px;
  right: 16px;
  width: 7px;
  height: 7px;
}

/* ================= 面板 ================= */
.nc__panel {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  width: min(calc(360px * var(--mk-fs-scale)), calc(100vw - 32px));
  /* 4K 档随字级一起放大（2026-12-03 多分辨率走查 P2-8）：原固定 360px 在 3840 宽画布上只占
     9%，面板里的字却按档位放大了——按 --mk-fs-scale 同倍率放宽；窄屏上限（100vw − 32）不变。 */
  /* 面板高度上限（2026-11-11 走查）：1280×720 / 短视口下不让面板探出屏幕底缘；
     tabs 固定、正文内滚、底栏 sticky（见 .nc__foot），最后一条与出口始终可达。 */
  max-height: calc((100dvh - var(--nc-panel-top, 64px) - 20px) / var(--vp-zoom, 1));
  display: flex;
  flex-direction: column;
  border-radius: var(--wf-radius-xl); /* 圆角阶梯：弹层 */
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--wf-shadow-overlay); /* 弹层档 */
  overflow: hidden;
  z-index: 60;
  transform-origin: top right;
}
.nc-pop-enter-active, .nc-pop-leave-active { transition: opacity var(--wf-duration-fast, 120ms) var(--wf-ease-out, ease), transform var(--wf-duration-fast, 120ms) var(--wf-ease-out, ease); }
.nc-pop-enter-from, .nc-pop-leave-to { opacity: 0; transform: translateY(-6px) scale(0.97); }

/* Tab 切换 */
.nc__tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  border-bottom: 1px solid var(--line);
}
.nc__tab {
  border: 0;
  background: transparent;
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  padding: 11px 8px;
  cursor: pointer;
  position: relative;
  transition: color 0.15s ease;
}
.nc__tab:hover { color: var(--blue-deep); }
.nc__tab--on { color: var(--blue-deep); }
.nc__tab--on::after {
  content: '';
  position: absolute;
  left: 20%; right: 20%; bottom: 0;
  height: 2px;
  border-radius: var(--wf-radius-xs); /* 阶梯下限内芯 4 */
  background: var(--blue);
}
@media (prefers-reduced-motion: no-preference) {
  .nc__tab--on::after { animation: nc-tab-in 0.15s var(--wf-ease-out, ease) both; }
}
@keyframes nc-tab-in {
  from { transform: scaleX(0.4); opacity: 0; }
  to { transform: none; opacity: 1; }
}

.nc__body { flex: 1 1 auto; min-height: 0; max-height: min(420px, 60vh); overflow-y: auto; }

/* 平板与移动端：≤1023.98px 时面板改为 fixed；仅 ≤640px 铺满全宽，641~1023px 保持紧凑右对齐浮层 */
@media (max-width: 1023.98px) {
  .nc__panel {
    position: fixed;
    /* 2026-11-04 修复：吸顶公告横幅（.anb，z-index:200 > 面板 60）会盖住面板顶部「通知 / AI 任务」
       两枚页签，分栏切换不了——top 不能写死 64px，改由开面板/改视口时实测横幅底边写入
       --nc-panel-top（无横幅或桌面回落 64px 顶栏高；桌面横幅在流内不与面板重叠）。 */
    top: var(--nc-panel-top, 64px);
    left: auto;
    right: 12px;
    width: min(380px, calc(100vw - 24px));
    /* 上限随 top 一起收缩，保证面板底边不被推到底部 dock 之下 */
    max-height: calc((100dvh - var(--nc-panel-top, 64px) - 76px) / var(--vp-zoom, 1));
    display: flex;
    flex-direction: column;
  }
  .nc__body { flex: 1; min-height: 0; max-height: none; }
}
@media (max-width: 640px) {
  .nc__panel {
    left: 12px;
    right: 12px;
    width: auto;
  }
}

/* 通知列表：条目 = 蓝点（未读）+ 标题 + 摘要 + 时间（原型 wf-notif 同构） */
.nc__item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 14px;
  /* 无目标链接的通知是纯信息行：不给手型、不进 tab 序列（2026-11-11 走查） */
  cursor: default;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
  transition: background 0.13s ease;
}
.nc__item--link { cursor: pointer; }
.nc__item:hover { background: color-mix(in srgb, var(--blue) 5%, transparent); }
.nc__item--unread { background: color-mix(in srgb, var(--blue) 4%, transparent); }
/* 可跳转箭头：与标题同一行右端，说明「这一行有去处」 */
.nc__item-go { flex: none; margin-top: 1px; font-size: calc(15px * var(--mk-fs-scale)); line-height: 1.2; color: var(--faint); }
.nc__item-main { display: grid; gap: 2px; min-width: 0; flex: 1; }
.nc__item-main strong { font-size: calc(13.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--ink); }
.nc__item-body {
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.nc__item-time { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
/* 未读蓝点：已读时淡化为轨道色（保留行首对齐） */
.nc__item-dot {
  width: 7px; height: 7px; margin-top: 6px;
  border-radius: 50%;
  background: var(--blue);
  flex-shrink: 0;
}
.nc__item-dot--off { background: color-mix(in srgb, var(--line) 70%, transparent); }

/* 面板底部操作行：贴在滚动区底部，滚到最后一条时两个出口仍然可见 */
.nc__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 14px;
  position: sticky;
  bottom: 0;
  background: var(--surface);
  border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
}
.nc__more, .nc__readall {
  border: 0;
  background: transparent;
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  cursor: pointer;
  padding: 4px 6px;
  min-height: 36px;
  border-radius: var(--wf-radius-sm);
  transition: background var(--wf-duration-fast, 120ms) ease, color var(--wf-duration-fast, 120ms) ease;
}
.nc__more:hover, .nc__readall:hover { background: color-mix(in srgb, var(--blue) 8%, transparent); }

/* AI 任务 */
.nc__section { padding: 10px 8px; }
.nc__section--border { border-top: 1px solid var(--line); }
.nc__section-label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px 6px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: 0.04em;
  color: var(--faint);
}
.nc__section-label-icon { display: grid; place-items: center; }
/* .nc__section-label-icon--running 已随「运行中」段标题删除（2026-11-06 走查 图5） */
.nc__section-label-icon--done { color: var(--green-ink); }
.nc__section-label-icon--err { color: var(--red); }
.nc__task {
  display: flex;
  gap: 10px;
  padding: 9px 8px;
  border-radius: var(--wf-radius-lg);
  align-items: center;
}
.nc__task--running { background: color-mix(in srgb, var(--blue) 5%, transparent); }
.nc__task--done { background: transparent; }
.nc__task:hover { background: color-mix(in srgb, var(--ink) 5%, transparent); }
/* 已完成的调用记录没有整行目标：取消 hover 底（那是在暗示可点），
   行内唯一的交互是右侧「展开 / 移除」两枚按钮。 */
/* 有业务对象的行整行可点；没有目标的行不装可点（不给 hover 底） */
.nc__task--done:not(.nc__task--linkable):hover { background: transparent; }
.nc__task-content { position: relative; flex: 1; min-width: 0; display: grid; gap: 2px; }
.nc__task-content--link { color: inherit; text-decoration: none; cursor: pointer; border-radius: var(--wf-radius-sm); }
.nc__task-content--link:hover .nc__task-label { color: var(--blue-deep); text-decoration: underline; }
.nc__task-bar { width: 3px; align-self: stretch; border-radius: var(--wf-radius-xs); background: var(--blue); }
.nc__task-bar--done { background: color-mix(in srgb, var(--ink) 22%, transparent); }
.nc__task-bar--ok { background: var(--green); }
.nc__task-bar--err { background: var(--red); }
.nc__task-bar--muted { background: color-mix(in srgb, var(--ink) 22%, transparent); }
.nc__task-row { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.nc__task-row strong { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; color: var(--ink); }
.nc__task-label {
  flex: none;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
}
.nc__task-subject {
  min-width: 0;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 失败/中断只在异常态显形：红竖条之外必须有一句可读的结论 */
.nc__task-state {
  flex: none;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--red-ink);
}
.nc__task-time { margin-left: auto; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); flex-shrink: 0; }
@media (max-width: 640px) {
  /* 弹层在 390px 下：标题要和「共 N 次」、相对时间、展开/移除三组控件抢一行，
     「生成学习路径」被挤成「生成学习路 / 径」两行。窄屏让标题独占首行，
     计数与时间落到第二行；横向信息量不变，标题不再断在单字上（2026-11-20 移动端走查）。 */
  .nc__task-row { flex-wrap: wrap; row-gap: 2px; }
  .nc__task-label {
    flex: 1 0 100%;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .nc__task-time { margin-left: 0; }
}
.nc__task-detail { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.nc__task-progress {
  height: 3px;
  border-radius: var(--wf-radius-xs);
  background: color-mix(in srgb, var(--blue) 14%, transparent);
  overflow: hidden;
}
.nc__task-progress i {
  display: block; height: 100%; width: 38%;
  border-radius: var(--wf-radius-xs);
  /* 原「蓝→#8d6bff 紫」为旧强调色残余 → 收敛到全站进度条同款蓝→青 */
  background: linear-gradient(90deg, var(--blue), var(--cyan));
  animation: nc-slide 1.3s ease-in-out infinite;
}
@keyframes nc-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(320%); }
}
.nc__task-dismiss {
  border: 0;
  background: transparent;
  color: var(--faint);
  cursor: pointer;
  /* 2026-11-11 走查 P1：原 11px 图标 + 4px padding ≈ 19px 热区，手指点不中。
     视觉图标不放大，按钮盒撑到 32（移动档 44，见文末媒体查询）。 */
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: var(--wf-radius-sm);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  transition: background var(--wf-duration-fast, 120ms) ease, color var(--wf-duration-fast, 120ms) ease;
}
.nc__task-dismiss:hover { background: color-mix(in srgb, var(--red) 10%, transparent); color: var(--red-ink); }
.nc__feed { list-style: none; margin: 0; padding: 0; display: grid; gap: 1px; }

/* 已完成段末出口：查看更早（截断时）+ 全部调用日志（始终） */
.nc__feed-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  padding: 4px 6px 0;
}
.nc__all-logs {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 6px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  text-decoration: none;
}
.nc__all-logs:hover { text-decoration: underline; }

/* 空态 / 错误 */
.nc__empty {
  display: grid;
  justify-items: center;
  gap: var(--wf-space-2);
  padding: 34px 16px;
  color: var(--faint);
  font-size: calc(13px * var(--mk-fs-scale));
  text-align: center;
}
.nc__empty p { margin: 0; font-weight: 700; color: var(--muted); }
.nc__empty-icon { font-size: calc(22px * var(--mk-fs-scale)); }
/* 空态次级出口：纯文字链，热区用 padding 撑到触控带 */
.nc__empty-links { display: flex; gap: var(--wf-space-4); margin-top: 2px; }
.nc__empty-links a {
  display: inline-flex; align-items: center; min-height: 36px;
  padding: 0 2px;
  font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep); text-decoration: none;
}
.nc__empty-links a:hover { text-decoration: underline; }
/* LY17/EG20 触控地板：≤1100 抬到 40（与 V2Dashboard .link-muted 同口径） */
@media (max-width: 1100px) {
  .nc__empty-links a { min-height: 40px; }
}
.nc__empty--error { color: var(--muted); }
.nc__inline-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  padding: 8px 14px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted);
}
.nc__retry {
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--blue) 35%, transparent);
  /* 2026-12-16 设计契约：重试是操作按钮 → 8px；圆形铃铛图标钮 .nc__bell 保持 50%。 */
  border-radius: var(--wf-radius-md);
  min-height: 36px;
  padding: 5px 14px;
  cursor: pointer;
  transition: background var(--wf-duration-fast, 120ms) ease;
}
.nc__retry:hover { background: color-mix(in srgb, var(--blue) 14%, transparent); }

/* ================= 暗色模式 =================
   面板底/描边/阴影已直引 var(--surface)/var(--line)/var(--wf-shadow-overlay)，随主题自动翻转，
   原暗色 .nc__panel 覆写块（含 0 20px 48px rgba(0,0,0,…) 第四档阴影）整块退役。 */
[data-theme='dark'] .nc__bell:hover { background: color-mix(in srgb, var(--blue) 12%, transparent); }
[data-theme='dark'] .nc__bell--open { background: color-mix(in srgb, var(--blue) 16%, transparent); }
[data-theme='dark'] .nc__more:hover, [data-theme='dark'] .nc__readall:hover { background: color-mix(in srgb, var(--blue) 14%, transparent); }
[data-theme='dark'] .nc__retry { background: color-mix(in srgb, var(--blue) 12%, transparent); border-color: color-mix(in srgb, var(--blue) 40%, transparent); }
/* 暗色下 hover/未读底色用 ink 派生或更高的蓝配比（与亮档不同档，保留差异） */
[data-theme='dark'] .nc__item:hover { background: color-mix(in srgb, var(--ink) 5%, transparent); }
[data-theme='dark'] .nc__item--unread { background: color-mix(in srgb, var(--blue) 8%, transparent); }
[data-theme='dark'] .nc__task--running { background: color-mix(in srgb, var(--blue) 10%, transparent); }
[data-theme='dark'] .nc__task:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); }
</style>

<style scoped>
/* ===== 移动端密度（2026-09-24）=====
   判据：空态留白 ≤32px。实测 390 下通知面板空态上下 34px、图标 22px。
   放在文件末尾：同权重下后出现者胜（.nc__empty 的基础规则在中间那个移动块之后）。 */
@media (max-width: 1100px) {
  .nc__empty { padding: 24px 14px; }
  .nc__empty-icon { font-size: calc(18px * var(--mk-fs-scale)); }
  /* 触控地板（2026-11-11）：× 与展开按钮在移动档撑到 44×44，行高随之上来 */
  .nc__task-dismiss { width: 44px; height: 44px; }
  .nc__all-logs { min-height: 44px; }
  .nc__more, .nc__readall { min-height: 44px; }
}
</style>
