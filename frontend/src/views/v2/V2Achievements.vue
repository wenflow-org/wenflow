<template>
  <!-- 页头副文「查看你的学习里程碑，每一次小进步都算数。」已撤（2026-10-29 全站副文审计）：
       标题「成就」+ 概览行的 N/M 与成就卡本身就说明了这页是什么，副文只是再讲一遍 -->
  <CapabilityShell title="成就">
    <!-- 页头由 CapabilityShell 提供（个人中心 kicker + 标题） -->
    <div class="ach__body">
      <!-- 加载中 -->
      <div v-if="loading" class="ach__loading">
        <SkeletonLoader variant="cards" :count="6" />
      </div>

      <!-- 失败 -->
      <div v-else-if="loadError" class="errorbar">
        成就加载失败。<button type="button" class="errorbar__retry" @click="load">重试</button>
      </div>

      <template v-else>
        <!-- 概览（原型 wf-ovline 835-839 / 2072-2076）：三行——大数字 → 进度条 → 蓝色 XP 行 -->
        <section class="card ov-line" aria-label="成就概览">
          <div class="ov-line__top">
            <strong>{{ unlockedCount }} / {{ items.length }}</strong>
            <!-- P3-46（设计评审）：「4 / 14 个成就已解锁，还剩 10 个」同句复读——删「还剩 N 个」，
                 剩余量由左式 4 / 14 与进度条表达 -->
            <span>个成就已解锁</span>
          </div>
          <div class="ov-line__bar" role="img" :aria-label="`解锁进度 ${unlockPct}%`">
            <i :style="{ width: unlockPct + '%' }"></i>
          </div>
          <!-- P3-46：「1360 XP · 其中成就 260」归属含糊——改「成就贡献 260 XP · 总计 1360 XP」
               （两值相等时无需区分归属，回到单一 XP 数） -->
          <div class="ov-line__xp">
            <template v-if="totalXpAll !== totalXp">成就贡献 {{ totalXp }} XP · 总计 {{ totalXpAll }} XP</template>
            <template v-else>{{ totalXpAll }} XP</template>
          </div>
        </section>

        <!-- 筛选（原型 wf-filters 2078-2082）：状态 chip 与类型 chip 同走 .wf-filter 胶囊语言。
             两组各带一个小标签：它们是正交的两个维度、可叠加生效，一排同款胶囊不加标识会被
             读成同一组单选（2026-10-08 用户侧视觉检查在 390/1440 两档都确认）。 -->
        <div class="filters">
          <div class="filter-group" role="group" aria-label="按解锁状态筛选">
            <span class="filter-group__label" aria-hidden="true">状态</span>
            <button
              v-for="f in statusFilters"
              :key="f.key"
              type="button"
              class="filter"
              :class="{ 'filter--active': statusFilter === f.key }"
              :aria-pressed="statusFilter === f.key"
              @click="statusFilter = f.key"
            >{{ f.label }}</button>
          </div>
          <div v-if="typeFilters.length" class="filter-group" role="group" aria-label="按成就类型筛选">
            <span class="filter-group__label" aria-hidden="true">类型</span>
            <button
              v-for="t in typeFilters"
              :key="t.key"
              type="button"
              class="filter"
              :class="{ 'filter--active': typeFilter === t.key }"
              :aria-pressed="typeFilter === t.key"
              @click="typeFilter = typeFilter === t.key ? '' : t.key"
            >{{ t.label }}</button>
          </div>
          <!-- 清除筛选（2026-11-11 走查 P2）：两组筛选叠加生效后，回到「全部」需要逐个
               点掉两组（状态还要点「全部」）——给一条显式退路，不放进 role=group 里。 -->
          <button
            v-if="hasActiveFilter"
            type="button"
            class="filters__clear"
            @click="clearFilters"
          >清除筛选</button>
        </div>

        <!-- 成就网格（原型 wf-ach 2085-2129）：icon → 标题 → 描述 → 一行状态，四行无分隔线 -->
        <div v-if="visible.length" class="grid">
          <article
            v-for="a in visible"
            :key="a.id"
            class="card ach-card"
            :class="{ 'ach-card--locked': !a.unlocked, 'ach-card--unlocked': a.unlocked }"
          >
            <!-- 分享（原型无此入口，功能保留但降为卡角轻量图标钮，不占行也不抢状态行） -->
            <button
              v-if="a.unlocked"
              type="button"
              class="ach-share"
              title="分享成就"
              aria-label="分享成就"
              @click.stop="shareAchievement(a)"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 10.6l6.8-4M8.6 13.4l6.8 4"/></svg>
            </button>

            <!-- 水平紧凑布局（2026-11-06 走查）：原「图标/标题/描述/状态」四行竖排，
                 每张卡右半边 70% 全空、14 个成就滚一屏。现在左 40px 图标 + 右标题/描述并排，
                 未解锁卡底部一条细进度条（1/3 这类读数已在状态行里，条只补视觉比例） -->
            <div class="ach-card__main">
              <span class="ach-card__icon" :class="iconCls(a)" aria-hidden="true">
                <component :is="achIconOf(a)" />
                <!-- 未解锁角标（2026-11-11 走查 P2）：此前锁定态只靠 0.78 透明度和状态行灰字，
                     截图里与已解锁卡几乎同貌。色块右下角加一把小锁，形状本身说明状态。 -->
                <span v-if="!a.unlocked" class="ach-card__lock">
                  <svg viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/></svg>
                </span>
              </span>
              <div class="ach-card__text">
                <strong class="ach-card__name" :title="a.name">{{ a.name }}</strong>
                <p class="ach-card__desc" :title="a.description">{{ a.description }}</p>
              </div>
            </div>
            <span class="ach-card__state" :class="{ 'ach-card__state--on': a.unlocked }">
              {{ stateText(a) }}<span v-if="a.unlocked && formatDate(a.earnedAt)" class="ach-card__date" :title="formatDateTime(a.earnedAt)"> · {{ formatDate(a.earnedAt) }}</span>
            </span>
            <div v-if="!a.unlocked" class="ach-card__progress" role="img" :aria-label="`解锁进度 ${progressPct(a)}%`">
              <i :style="{ width: progressPct(a) + '%' }"></i>
            </div>
          </article>
        </div>
        <div v-else class="empty">
          <p>这个分类下还没有成就</p>
          <button type="button" class="btn-ghost" @click="statusFilter = 'all'; typeFilter = ''">查看全部</button>
        </div>
      </template>
    </div>

    <!-- Toast：必须留在 CapabilityShell 内——本组件模板多根会变成 Fragment 根节点，
         外层 <Transition mode="out-in"> 的 leave 收尾后 enter 永不挂载，
         离开本页后整个路由视图永久空白（用户实测：成就→账户 黑屏）。 -->
    <Transition name="toast">
      <div v-if="toastMsg" class="ach-toast">{{ toastMsg }}</div>
    </Transition>
  </CapabilityShell>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import request from '@/utils/api';
import CapabilityShell from '@/components/user/CapabilityShell.vue';
import SkeletonLoader from '@/components/ui/SkeletonLoader.vue';
import { unwrapArray } from './unwrap';
import { achIconMeta } from '@/views/admin-redesign/achievementIcons';
import { useUserStore } from '@/stores/user';

interface Achievement {
  id: string;
  name: string;
  description: string;
  /** 后端历史字段（曾放 emoji）。**界面不再渲染它**——emoji 各系统渲染不一致，
      改按 type 给「色块 + 字标」，与管理端 AchIcon.vue 同一套做法。 */
  icon?: string;
  xpReward: number;
  type: string;
  unlocked: boolean;
  progress?: { current: number; total: number; percentage: number };
  earnedAt?: string | Date;
}

const items = ref<Achievement[]>([]);
const loading = ref(true);
const loadError = ref(false);

/** 成就图标：按类型给「色块 + 线性图标」，与管理端 AchIcon.vue 共用
    @/views/admin-redesign/achievementIcons 的同一份映射。
    这条路走过两轮：P3-48（设计评审）指出单字「里」无法解码、读作占位噪音，
    当时只把单字改成可解码双字（里程/连续/完成/掌握）；2026-10-08 用户反馈
    「logo 图没了，怎么成字体了」——字再可解码也仍是字，遂换真图标。
    色块由 .ach-card__icon--* 系列 token 色给底（未解锁同色相，标签转墨色，见 iconCls）。 */
function achIconOf(a: Achievement) {
  return achIconMeta(a.type).icon;
}

/** 图标 42×42 的类型色块（原型 wf-ach__icon--streak/complete/mastery/milestone/social 858-862）；
    未解锁保留同一色相底色，「未解锁」由卡整体 opacity 表态，标签文字转墨色保证可读
    （见 .ach-card__icon--locked）。 */
const ACH_TYPE_TONE: Record<string, string> = {
  milestone: 'milestone',
  streak: 'streak',
  completion: 'complete',
  mastery: 'mastery',
  social: 'social',
};
function iconCls(a: Achievement): string {
  const tone = ACH_TYPE_TONE[a.type] || 'neutral';
  // 未解锁不再整块灰掉（2026-10-08 用户侧走查）：类型图标要能靠语义色区分，14 张未解锁卡
  // 全灰会让四种类型在锁定态不可分。改成保留同色相底色（色相承担类型区分），
  // 标签文字转墨色（可读性），「未解锁」由卡整体 opacity 与状态行文案表态。
  return a.unlocked ? `ach-card__icon--${tone}` : `ach-card__icon--${tone} ach-card__icon--locked`;
}
const statusFilter = ref<'all' | 'unlocked' | 'locked'>('all');
const typeFilter = ref('');
const toastMsg = ref('');

/** 是否有关闭不掉的筛选（决定「清除筛选」是否出现） */
const hasActiveFilter = computed(() => statusFilter.value !== 'all' || typeFilter.value !== '');
function clearFilters() {
  statusFilter.value = 'all';
  typeFilter.value = '';
}

const statusFilters = [
  { key: 'all' as const, label: '全部' },
  { key: 'unlocked' as const, label: '已解锁' },
  { key: 'locked' as const, label: '未解锁' }
];

const TYPE_LABELS: Record<string, string> = {
  milestone: '里程碑',
  streak: '连续学习',
  completion: '完成度',
  mastery: '知识掌握',
  social: '社交互动'
};

/** 类型标签：已知映射 → 未知类型兜底「其他」（不直出英文 key） */
function typeLabel(t: string): string {
  return TYPE_LABELS[t] ?? '其他';
}

const typeFilters = computed(() => {
  const types = [...new Set(items.value.map((a) => a.type))];
  return types.map((t) => ({ key: t, label: typeLabel(t) }));
});

const unlockedCount = computed(() => items.value.filter((a) => a.unlocked).length);
const totalXp = computed(() => items.value.filter((a) => a.unlocked).reduce((s, a) => s + (a.xpReward ?? 0), 0));

/* XP 口径：user.xp 是账号权威经验值（成就奖励 + 任务完成奖励，addXp 唯一写入口），
   账号页与等级都用它。本页概览条与账号页同源显示总数，成就贡献作子注——
   此前本页只累加成就奖励（如 10），与账号页的 60 对不上，像两个体系。 */
const userStore = useUserStore();
const totalXpAll = computed(() => userStore.user?.xp || 0);

/* 解锁进度（原型 wf-bar--lg 的 i 宽度） */
const unlockPct = computed(() =>
  items.value.length ? Math.round((unlockedCount.value / items.value.length) * 100) : 0
);

/* 卡片第四行：已解锁 → 「已解锁 · +10 XP」绿字；未解锁 → 「未解锁 · 6 / 10」faint
   （原型 wf-ach__state 865-867；状态药丸与虚线 foot 随卡头徽章一起撤掉） */
function stateText(a: Achievement): string {
  if (a.unlocked) return `已解锁 · +${a.xpReward} XP`;
  const p = progressOf(a);
  return `未解锁 · ${fmtNum(p.current)} / ${fmtNum(p.total)}`;
}

function progressOf(a: Achievement) {
  return a.progress ?? { current: 0, total: 1, percentage: 0 };
}

/* 进度数字格式化：整数不显示小数，小数最多 1 位 */
function fmtNum(n: number): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '0';
  return Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString();
}

function progressPct(a: Achievement) {
  const p = progressOf(a);
  return p.percentage ?? (p.total ? Math.round((p.current / p.total) * 100) : 0);
}

const visible = computed(() => {
  let list = items.value;
  if (statusFilter.value === 'unlocked') list = list.filter((a) => a.unlocked);
  if (statusFilter.value === 'locked') list = list.filter((a) => !a.unlocked);
  if (typeFilter.value) list = list.filter((a) => a.type === typeFilter.value);
  return [...list].sort((x, y) => Number(y.unlocked) - Number(x.unlocked) || progressPct(y) - progressPct(x));
});

function formatDate(d?: string | Date) {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 日期的机器口径（title）：YYYY-MM-DD HH:mm。
    页面可见日期统一 M月D日（日历/列表口径），跨年歧义由悬停的绝对时间消除。 */
function formatDateTime(d?: string | Date) {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showToast(msg: string) {
  toastMsg.value = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2200);
}

function shareAchievement(a: Achievement) {
  const text = `我在问流解锁了成就「${a.name}」，+${a.xpReward} XP`
  if (navigator.share) {
    navigator.share({ title: a.name, text }).catch(() => {})
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(() => {
      showToast('已复制到剪贴板');
    }).catch(() => {
      showToast('复制失败');
    })
  } else {
    showToast('浏览器不支持分享');
  }
}

async function load() {
  loading.value = true;
  loadError.value = false;
  try {
    const response = await request.get('/achievements/all');
    items.value = unwrapArray<Achievement>(response);
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

/* XP 为账号权威值：SPA 内完成会话（+50）后 store 可能是登录时旧值，
   与账号页保持一致，挂载时刷新档案 */
onMounted(() => {
  load();
  userStore.fetchProfile().catch(() => {});
});
</script>

<style scoped>
/* AI 提示：页脚由 CapabilityShell 提供，这里只留一行居中说明 */
/* 内容容器：宽度/内边距交给 CapabilityShell 的 .uc__main，这里只管卡间距 */
.ach__body {
  display: grid; gap: 18px;
}

.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-modal);
  box-shadow: var(--shadow-sm);
}

/* 概览条（原型 wf-ovline 835-839 / 2072-2076）：三行——大数字 → 进度条 → 蓝色 XP 行 */
.ov-line { padding: 14px 18px; display: grid; gap: 10px; }
.ov-line__top { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }
.ov-line__top strong { font-size: calc(20px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.ov-line__xp { font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep); }
.ov-line__xp span { font-weight: 500; color: var(--faint); }
.ov-line__bar { height: 8px; border-radius: var(--mk-radius-pill); background: color-mix(in srgb, var(--line, #eef0f4) 60%, transparent); overflow: hidden; }
/* 原为纯紫 --accent（旧强调色语言）→ 原型 wf-bar 填充：蓝→青 */
.ov-line__bar i { display: block; height: 100%; border-radius: var(--mk-radius-pill); background: linear-gradient(90deg, var(--blue), var(--cyan)); transition: width 0.4s ease; }

/* 筛选（原型 wf-filters / wf-filter 840-846）：状态 chip 与类型 chip 同一套胶囊语言 */
.filters { display: flex; gap: var(--wf-space-2) var(--wf-space-4); align-items: center; flex-wrap: wrap; }
/* 两组筛选各成一体：组内 8px、组间 16px，配 12px 小标签（仓库字号下限）区分维度 */
.filter-group { display: flex; gap: var(--wf-space-2); align-items: center; flex-wrap: wrap; }
.filter-group__label { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); flex: none; }
.filter {
  /* P3-47（设计评审）：筛选 chips 是本页唯一筛选交互，36px 低于 44px 移动触控地板——
     抬到 44px 扩热区，视觉字号不动 */
  /* 44px 热区保留（P3-47 触控地板）；只把大胶囊圆角收敛成 sm 方角档（2026-11-06 走查） */
  min-height: 44px;
  padding: 7px 14px;
  border: 1px solid var(--line);
  background: var(--surface);
  border-radius: var(--mk-radius-sm);
  color: var(--muted);
  font: inherit; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600;
  /* 2026-11-24：320 实测整组只差 6px 时 flex 会把单个 chip 压窄，「里程碑」断成两行。
     chip 不收缩、整枚换行。 */
  flex: none;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.14s ease, background 0.14s ease, border-color 0.14s ease;
}
.filter:not(.filter--active):hover {
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  color: var(--blue-deep);
  border-color: color-mix(in srgb, var(--blue) 30%, var(--line));
}
.filter--active { border-color: transparent; background: color-mix(in srgb, var(--blue) 12%, transparent); color: var(--blue-deep); }
/* 清除筛选：文字按钮，不参与两枚 role=group（它是两组共用的退路，不属于任一维度） */
.filters__clear {
  min-height: 44px;
  padding: 0 6px;
  border: 0;
  background: none;
  font: inherit;
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
  transition: color var(--mk-dur-fast, 120ms) ease;
}
.filters__clear:hover { color: var(--blue); }

/* 网格（原型 wf-ach__grid 847 / 931）：2 列，≥1024 放 3 列。
   撤掉本页自造的 auto-fill minmax(230px,1fr)——1080 宽下会铺成 4 列。 */
.grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }

/* ── Achievement Card（2026-11-06 走查改水平紧凑）：左 40px 图标 + 右标题/描述并排，
   状态行与进度条贴底。原四行竖排右半边 70% 全空、一屏装不下 14 个。 ── */
.ach-card {
  position: relative;
  padding: 10px 12px;
  display: grid;
  gap: var(--wf-space-1);
  align-content: start;
  transition: none;
}
.ach-card__main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.ach-card__text {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
}
/* 只有已解锁卡有卡角分享钮，文本才需要让位（锁定卡别白丢 22px 标题宽度） */
.ach-card--unlocked .ach-card__text { padding-right: 22px; }
/* 未解锁卡底部极细进度条：1/3 的比例感由条补，数字仍在状态行 */
.ach-card__progress {
  height: 3px;
  border-radius: var(--mk-radius-pill);
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  overflow: hidden;
}
.ach-card__progress i {
  display: block;
  height: 100%;
  border-radius: var(--mk-radius-pill);
  background: var(--blue);
  transition: width var(--wf-duration-slow, 0.4s) var(--mk-ease-out, ease);
}

/* ── 42×42 类型色块（原型 wf-ach__icon 853-862）──
    P3-48：字标升双字（19px 单字 → 14px 双字），42px 块内两字 + 字距放得下 */
.ach-card__icon {
  position: relative;
  width: 40px; height: 40px;
  flex: none;
  border-radius: var(--mk-radius-lg);
  display: grid; place-items: center;
}
/* 图标尺寸：42px 块里放 20px 线稿（lucide 默认 24 偏满） */
.ach-card__icon svg { width: 20px; height: 20px; }
/* 图标墨色：换成线性图标后按非文本图形算（WCAG 1.4.11 只要 3:1），
   不再要求 4.5:1；中性档仍取 --muted（实测叠 .ach-card--locked 的 opacity .78 后 4.81:1）。
   墨色对比的是 15% 淡色块（几乎等于卡底），所以按卡底算即可。 */
.ach-card__icon--neutral { background: color-mix(in srgb, var(--line) 30%, transparent); color: var(--muted); }
.ach-card__icon--streak { background: color-mix(in srgb, var(--amber) 15%, transparent); color: var(--amber-ink); }
.ach-card__icon--complete { background: color-mix(in srgb, var(--green) 14%, transparent); color: var(--green-ink); }
.ach-card__icon--mastery { background: color-mix(in srgb, var(--blue) 13%, transparent); color: var(--blue-deep); }
.ach-card__icon--milestone { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.ach-card__icon--social { background: color-mix(in srgb, var(--cyan) 16%, transparent); color: var(--cyan-ink); }
/* 未解锁：色块底色保留类型色相（被 .ach-card--locked 的 0.78 整体压淡），
   标签文字改用墨色。此处不能再用带色相的 token、也不能再叠一层透明度：
   整卡 0.78 会把中明度彩色文字拉向浅画布，实测浅色档 --accent 2.39 / --purple-ink 2.98 /
   --green-ink 3.49，均达不到 4.5:1；墨色标签则与卡内标题同级（约 6.4:1 浅 / 7.6:1 深）。
   「类型」由色块底色区分，「可读性」由墨色文字承担（2026-10-08 用户侧走查）。 */
.ach-card__icon--locked { color: var(--ink); }
/* 未解锁角标：色块右下角的小锁（形状是状态的第二编码，不只靠绿/灰文字）。
   白底圆圈在明暗两档都把锁从类型色块上分出来；卡片整体 0.78 透明度仍生效。 */
.ach-card__lock {
  position: absolute;
  right: -5px;
  bottom: -5px;
  width: 16px; height: 16px;
  border-radius: 50%;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
  display: grid; place-items: center;
}

.ach-card__name {
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
  /* 长成就名一行封顶（2026-11-11 走查）：原无截断，超长名会把描述挤到卡外 */
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.ach-card__desc {
  margin: 0;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
/* 第四行状态：原型 wf-ach__state 11.5px，本仓字号下限 12px（规则 16） */
.ach-card__state { margin-top: 4px; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--faint); }
.ach-card__state--on { color: var(--green-ink); }
.ach-card__date { font-weight: 500; color: var(--faint); }
/* 锁定卡（2026-11-11 走查 P2）：原只降透明度，截图里与已解锁卡几乎同貌。
   现在三重编码——虚线边框（未完成/占位）+ 略暗卡底 + 图标角小锁；
   已解锁卡用绿色描边强调完成。颜色仍走 token，不新增硬编码色值。 */
.ach-card--locked {
  opacity: 0.78;
  border-style: dashed;
  background: color-mix(in srgb, var(--ink) 2%, var(--surface));
}
.ach-card--unlocked {
  border-color: color-mix(in srgb, var(--green) 32%, var(--line));
}

/* ── Unlock stagger animation ── */
@media (prefers-reduced-motion: no-preference) {
  .ach-card--unlocked {
    animation: ach-unlock 0.4s cubic-bezier(0.4, 0, 0.2, 1) both;
  }
  .ach-card--unlocked:nth-child(1) { animation-delay: 0ms; }
  .ach-card--unlocked:nth-child(2) { animation-delay: 60ms; }
  .ach-card--unlocked:nth-child(3) { animation-delay: 120ms; }
  .ach-card--unlocked:nth-child(4) { animation-delay: 180ms; }
  .ach-card--unlocked:nth-child(5) { animation-delay: 240ms; }
  .ach-card--unlocked:nth-child(6) { animation-delay: 300ms; }
  .ach-card--unlocked:nth-child(7) { animation-delay: 360ms; }
  .ach-card--unlocked:nth-child(8) { animation-delay: 420ms; }
}

@keyframes ach-unlock {
  from { opacity: 0; transform: scale(0.92) translateY(8px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}

/* ── Share button（原型无此入口，保留为卡角常显轻量图标钮） ── */
.ach-share {
  position: absolute; top: 8px; right: 8px;
  width: 32px; height: 32px;
  border-radius: var(--mk-radius-md); border: 0;
  /* 底色用 ink 派生：写死的 rgba(0,0,0,…) 在暗色下看不见 */
  background: color-mix(in srgb, var(--ink) 5%, transparent);
  color: var(--faint);
  display: grid; place-items: center;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.ach-share:hover { background: color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); }

@media (max-width: 1023.98px) {
  /* 32×32 → 44×44（2026-11-11 走查 P2：分享是卡角唯一手势目标，须过移动档 44px 地板） */
  .ach-share { width: 44px; height: 44px; top: 2px; right: 2px; }
  .ach-card--unlocked .ach-card__text { padding-right: 30px; }
}
@media (max-width: 1100px) {
  /* 收进个人中心后的移动端压缩（2026-09-24 反馈「内容都偏大」）：
     390 下 2 列统计卡的 KPI 数字原为 28px（卡宽仅 ~165px）、成就卡内边距 16px、卡片高 176px——
     一张"我是谁"式的概览要吃掉整屏。按学习侧 KPI 刻度压到 21px/12px 边距。 */
  .grid { grid-template-columns: 1fr 1fr; }
  /* 总览条原来横向 18px，和下面一整列 .ach-card 的 14px 差 4px——
     同宽卡堆在一列里，内容左缘落在 33/29 两条线上（2026-09-26 对齐走查）。 */
  .ov-line { padding-left: 14px; padding-right: 14px; }
  .ach-card { padding: 12px 14px; }
  /* 组内 6px、组间 12px：390 下两组合计仍会折行，窄档留出组间区分度 */
  .filters { gap: 6px 12px; }
  .filter-group { gap: 6px; }
  /* 筛选药丸 36 → 44（P3-47 触控地板；compact 档也须守住 44，内边距收窄补高度）：
     一行 7 颗在 390 下的总宽预算不变。 */
  .filter { padding: 6px 11px; min-height: 44px; font-size: calc(12.5px * var(--mk-fs-scale)); }
}
@media (max-width: 640px) {
  .grid { grid-template-columns: 1fr; }
}
/* ≥1024 放 4 列（2026-11-06 走查）：水平紧凑卡比竖排卡矮 ~35%，4 列让 14 个成就
   一屏装下。放在 max-width:1100 之后：1024–1100 两组同时命中，后声明者胜 → 4 列。 */
@media (min-width: 1024px) {
  .grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: var(--wf-space-3); }
}
</style>

<style scoped>
.ach__loading { display: grid; justify-items: center; gap: var(--wf-space-3); padding: 64px 0; color: var(--faint); font-size: calc(13px * var(--mk-fs-scale)); }
.errorbar {
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding: 12px 16px;
  border-radius: var(--mk-radius-xl);
  background: color-mix(in srgb, var(--red) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--red) 30%, transparent);
  color: var(--red-ink);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600;
}
.errorbar__retry { text-decoration: underline; cursor: pointer; font-weight: 800; }
/* 按钮基座单源：v2.css 的 .v2-page .btn-primary / .btn-ghost（32px 高 / 0 14px 内衬 /
   --mk-radius-md / 13px 字）。本页原有一份 10~11px 竖内衬 + 16px 圆角的旧副本
   （2026-11-06 UI 排查 §1），与全局同优先级 (0,2,0) 而后加载——实机上一直是这份旧值在赢。
   删除后由全局统一定档，本页只留自己的变体（如 .proposal__foot 的定宽比例）。 */
.empty { display: grid; justify-items: center; gap: var(--wf-space-3); padding: 48px 0; color: var(--faint); font-size: calc(13px * var(--mk-fs-scale)); }

/* ── Toast ── */
.ach-toast {
  position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
  background: var(--ink); color: var(--surface);
  padding: 10px 20px; border-radius: var(--mk-radius-xl);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600;
  box-shadow: var(--mk-shadow-modal); /* toast = 规范模态档 */
  z-index: 9999;
  pointer-events: none;
}
.toast-enter-active { transition: opacity 0.2s cubic-bezier(0.4, 0, 0.2, 1), transform 0.2s cubic-bezier(0.4, 0, 0.2, 1); }
.toast-leave-active { transition: opacity 0.2s ease-in, transform 0.2s ease-in; }
.toast-enter-from { opacity: 0; transform: translateX(-50%) translateY(12px) scale(0.95); }
.toast-leave-to { opacity: 0; transform: translateX(-50%) translateY(4px) scale(0.97); }
</style>

<style scoped>
/* ===== 移动端密度（2026-09-24）=====
   判据：卡片内边距 12–16px、空态/加载留白 ≤32px。
   实测 390 下：成就卡图标块原为 48×48（卡片两列、每列仅 ~165px 宽）、
   加载态 64px、空态 48px。
   放在文件末尾：同权重下后出现者胜（中间那个移动块在 .ach__loading/.empty 之前）。
   状态行/日期微标签桌面就是 12px 下限，移动端不再单方面放大（与密度目标相反）。 */
@media (max-width: 1100px) {
  .ach-card__icon { width: 38px; height: 38px; font-size: calc(17px * var(--mk-fs-scale)); }
  .ach__loading { padding: 32px 0; }
  .empty { padding: 32px 0; }
}
</style>
