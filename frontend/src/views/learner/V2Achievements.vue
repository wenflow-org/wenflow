<template>
  <!-- 页头副文「查看你的学习里程碑，每一次小进步都算数。」已撤（2026-10-29 全站副文审计）：
       标题「成就」+ 概览行的 N/M 与成就卡本身就说明了这页是什么，副文只是再讲一遍 -->
  <CapabilityShell title="成就">
    <!-- 页头由 CapabilityShell 提供（个人中心 kicker + 标题） -->
    <div class="ach__body">
      <!-- 加载中：复用最终网格 .grid（列宽/断点完全一致），骨架不再先单列再跳四列 -->
      <div v-if="loading" class="grid ach__loading" role="status" aria-busy="true" aria-label="成就加载中">
        <span class="visually-hidden">成就加载中</span>
        <SkeletonLoader variant="cards" :count="8" aria-hidden="true" />
      </div>

      <!-- 失败 -->
      <div v-else-if="loadError" class="errorbar">
        成就加载失败。<button type="button" class="errorbar__retry" @click="load">重试</button>
      </div>

      <template v-else>
        <!-- 概览（原型 wf-ovline 835-839 / 2072-2076）：两行——大数字 → 进度条。
             2026-12-16 去游戏化：原蓝色奖励行已撤，概览只讲已解锁进度。 -->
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
            <!-- 整卡可点开详情：透明按钮铺满卡面，分享钮在上层（z-index 2）单独响应 -->
            <button
              type="button"
              class="ach-card__hit"
              :aria-label="`查看「${a.name}」详情`"
              @click="openDetail(a)"
            ></button>
            <!-- 分享（原型无此入口，功能保留但降为卡角轻量图标钮，不占行也不抢状态行） -->
            <button
              v-if="a.unlocked"
              type="button"
              class="ach-share"
              title="分享成就"
              aria-label="分享成就"
              @click.stop="openShare(a)"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 10.6l6.8-4M8.6 13.4l6.8 4"/></svg>
            </button>

            <!-- 水平紧凑布局（2026-11-06 走查）：原「图标/标题/描述/状态」四行竖排，
                 每张卡右半边 70% 全空、14 个成就滚一屏。现在左 40px 图标 + 右标题/描述并排，
                 未解锁卡底部一条细进度条（1/3 这类读数已在状态行里，条只补视觉比例） -->
            <div class="ach-card__main">
              <span class="ach-card__icon" :class="iconCls(a)" aria-hidden="true">
                <component :is="achIconOf(a.type)" />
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
        <AchievementEmptyState v-else :text="emptyText" :hint="emptyHint" />
      </template>
    </div>

    <!-- Toast：必须留在 CapabilityShell 内——本组件模板多根会变成 Fragment 根节点，
         外层 <Transition mode="out-in"> 的 leave 收尾后 enter 永不挂载，
         离开本页后整个路由视图永久空白（用户实测：成就→账户 黑屏）。 -->
    <Transition name="toast">
      <div v-if="toastMsg" class="ach-toast">{{ toastMsg }}</div>
    </Transition>

    <!-- 详情 / 分享预览：Teleport 到 body，但留在 CapabilityShell 内以保持单根模板 -->
    <AchievementDetailDialog
      :open="!!detailTarget"
      :achievement="detailTarget"
      @close="closeDetail"
      @share="shareFromDetail"
    />
    <AchievementShareDialog
      :open="!!shareTarget"
      :achievement="shareTarget"
      @close="closeShare"
      @copied="onShareCopied"
    />
  </CapabilityShell>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import request from '@/utils/api';
import CapabilityShell from '@/components/user/CapabilityShell.vue';
import SkeletonLoader from '@/components/ui/SkeletonLoader.vue';
import { unwrapArray } from './unwrap';
import { clientTimeZoneParams } from '@/utils/clientTimeZone';
import AchievementDetailDialog from './achievements/AchievementDetailDialog.vue';
import AchievementShareDialog from './achievements/AchievementShareDialog.vue';
import AchievementEmptyState from './achievements/AchievementEmptyState.vue';
import { useAchievementFilters } from './achievements/achievementFilters';
import {
  achievementIcon as achIconOf,
  achievementTone,
  achievementTypeLabel as typeLabel,
  achProgressOf as progressOf,
  achProgressPct as progressPct,
  fmtAchNum as fmtNum,
  formatAchDate as formatDate,
  formatAchDateTime as formatDateTime,
  type AchievementView as Achievement,
} from './achievements/achievementPresentation';

const items = ref<Achievement[]>([]);
const loading = ref(true);
const loadError = ref(false);

/** 图标 42×42 的类型色块（原型 wf-ach__icon--streak/complete/mastery/milestone/social 858-862）；
    未解锁保留同一色相底色，「未解锁」由卡整体 opacity 表态，标签文字转墨色保证可读
    （见 .ach-card__icon--locked）。图标/色调/类型文案统一走 achievementPresentation。 */
function iconCls(a: Achievement): string {
  const tone = achievementTone(a.type);
  // 未解锁不再整块灰掉（2026-10-08 用户侧走查）：类型图标要能靠语义色区分，14 张未解锁卡
  // 全灰会让四种类型在锁定态不可分。改成保留同色相底色（色相承担类型区分），
  // 标签文字转墨色（可读性），「未解锁」由卡整体 opacity 与状态行文案表态。
  return a.unlocked ? `ach-card__icon--${tone}` : `ach-card__icon--${tone} ach-card__icon--locked`;
}
/* 状态/类型筛选与空态文案统一走 achievements/achievementFilters（含 URL 双向同步）。 */
const { statusFilter, typeFilter, hasActiveFilter, clearFilters, emptyText, emptyHint } = useAchievementFilters(items);
const toastMsg = ref('');

const statusFilters = [
  { key: 'all' as const, label: '全部' },
  { key: 'unlocked' as const, label: '已解锁' },
  { key: 'locked' as const, label: '未解锁' }
];

const typeFilters = computed(() => {
  const types = [...new Set(items.value.map((a) => a.type))];
  return types.map((t) => ({ key: t, label: typeLabel(t) }));
});

const unlockedCount = computed(() => items.value.filter((a) => a.unlocked).length);

/* 解锁进度（原型 wf-bar--lg 的 i 宽度） */
const unlockPct = computed(() =>
  items.value.length ? Math.round((unlockedCount.value / items.value.length) * 100) : 0
);

/* 卡片第四行：已解锁 → 「已解锁」绿字（2026-12-16 去游戏化：不再展示奖励值）；
   未解锁 → 「未解锁 · 6 / 10」faint
   （原型 wf-ach__state 865-867；状态药丸与虚线 foot 随卡头徽章一起撤掉） */
function stateText(a: Achievement): string {
  if (a.unlocked) return '已解锁';
  const p = progressOf(a);
  return `未解锁 · ${fmtNum(p.current)} / ${fmtNum(p.total)}`;
}

const visible = computed(() => {
  let list = items.value;
  if (statusFilter.value === 'unlocked') list = list.filter((a) => a.unlocked);
  if (statusFilter.value === 'locked') list = list.filter((a) => !a.unlocked);
  if (typeFilter.value) list = list.filter((a) => a.type === typeFilter.value);
  return [...list].sort((x, y) => Number(y.unlocked) - Number(x.unlocked) || progressPct(y) - progressPct(x));
});

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showToast(msg: string) {
  toastMsg.value = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2200);
}

/* 详情 / 分享预览弹窗：点卡片开详情，点分享先看预览再决定复制或系统分享。 */
const detailTarget = ref<Achievement | null>(null);
const shareTarget = ref<Achievement | null>(null);

function openDetail(a: Achievement) {
  detailTarget.value = a;
}
function closeDetail() {
  detailTarget.value = null;
}
function openShare(a: Achievement) {
  shareTarget.value = a;
}
function closeShare() {
  shareTarget.value = null;
}
/** 详情里的「分享成就」：保留详情在下层，分享关闭后焦点回到详情按钮。 */
function shareFromDetail() {
  if (detailTarget.value) shareTarget.value = detailTarget.value;
}
function onShareCopied() {
  showToast('已复制到剪贴板');
}

async function load() {
  loading.value = true;
  loadError.value = false;
  try {
    const response = await request.get('/achievements/all', { params: clientTimeZoneParams() });
    items.value = unwrapArray<Achievement>(response);
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  load();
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
  border-radius: var(--wf-radius-overlay);
  /* 1.2：成就页卡片是平面 + 1px 边；显式清零阴影，防任何全局卡片投影命中本页。 */
  box-shadow: none;
}

/* 概览条（原型 wf-ovline 835-839 / 2072-2076）：两行——大数字 → 进度条 */
.ov-line { padding: 14px 18px; display: grid; gap: 10px; }
.ov-line__top { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }
.ov-line__top strong { font-size: calc(20px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.ov-line__bar { height: 8px; border-radius: var(--wf-radius-pill); background: color-mix(in srgb, var(--line, #eef0f4) 60%, transparent); overflow: hidden; }
/* 原为纯紫 --accent（旧强调色语言）→ 原型 wf-bar 填充：蓝→青 */
.ov-line__bar i { display: block; height: 100%; border-radius: var(--wf-radius-pill); background: linear-gradient(90deg, var(--blue), var(--cyan)); transition: width 0.4s ease; }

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
  border-radius: var(--wf-radius-sm);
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
  transition: color var(--wf-duration-fast, 120ms) ease;
}
.filters__clear:hover { color: var(--blue); }

/* 网格（原型 wf-ach__grid 847 / 931）：2 列，≥1024 放 3 列。
   撤掉本页自造的 auto-fill minmax(230px,1fr)——1080 宽下会铺成 4 列。 */
.grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }

/* ── Achievement Card（2026-11-06 走查改水平紧凑）：左 40px 图标 + 右标题/描述并排，
   状态行与进度条贴底。原四行竖排右半边 70% 全空、一屏装不下 14 个。 ── */
.ach-card {
  position: relative;
  height: 100%;
  padding: 10px 12px;
  display: grid;
  gap: var(--wf-space-1);
  grid-template-rows: 1fr auto;
  align-content: start;
  transition: none;
}
/* 整卡点击热区：铺满卡面的透明按钮，分享钮 z-index 更高单独响应 */
.ach-card__hit {
  position: absolute; inset: 0; z-index: 1;
  padding: 0; border: 0; border-radius: inherit;
  background: transparent; cursor: pointer;
}
.ach-card__hit:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.ach-card:hover { border-color: color-mix(in srgb, var(--blue) 35%, var(--line)); }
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
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  overflow: hidden;
}
.ach-card__progress i {
  display: block;
  height: 100%;
  border-radius: var(--wf-radius-pill);
  background: var(--blue);
  transition: width var(--wf-duration-slow, 0.4s) var(--wf-ease-out, ease);
}

/* ── 42×42 类型色块（原型 wf-ach__icon 853-862）──
    P3-48：字标升双字（19px 单字 → 14px 双字），42px 块内两字 + 字距放得下 */
.ach-card__icon {
  position: relative;
  width: 40px; height: 40px;
  flex: none;
  border-radius: var(--wf-radius-lg);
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
.ach-card__icon--efficiency,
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
  text-wrap: pretty;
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
  border-style: dashed;
  /* 2026-12-21 R11：原 --ink 2% 混底在暗色下会反向提亮（ink 翻成浅色）→ 未解锁卡底比已解锁还亮。
     改用 canvas 混 surface：浅色/暗色都稳定比卡面略暗，方向不再随主题翻转。 */
  background: color-mix(in srgb, var(--canvas) 45%, var(--surface));
}
/* GL-11（2027-01-01）：去掉整卡 opacity 0.78（会把描述/状态对比度压到 3.3–3.65:1，低于 AA 4.5:1）。
   未解锁态继续由虚线边框、略暗卡底、图标角小锁、进度条与灰阶状态行共同表达；状态文字改用 --muted。 */
.ach-card--locked .ach-card__state { color: var(--muted); }
.ach-card--unlocked {
  border-color: color-mix(in srgb, var(--green) 32%, var(--line));
}
/* 2026-12-21 R11 暗色：已解锁卡必须明显更亮更可读，未解锁卡整体压暗一档。
    · 已解锁卡底抬亮（ink 5% 混 surface）+ 绿色描边加强；
    · 未解锁图标从纯白 --ink 降到 --muted（锁定卡不再因白图标显得比解锁卡亮）；
    · 里程碑图标在暗色下与 --ink 混合提亮（原 --accent #a78bfa 压淡紫底 ~5.1:1，提亮后 6.9:1）。 */
html[data-theme='dark'] .ach-card--unlocked {
  background: color-mix(in srgb, var(--ink) 5%, var(--surface));
  border-color: color-mix(in srgb, var(--green) 55%, var(--line));
}
html[data-theme='dark'] .ach-card__icon--locked { color: var(--muted); }
html[data-theme='dark'] .ach-card__icon--milestone { color: color-mix(in srgb, var(--accent) 55%, var(--ink)); }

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
  position: absolute; top: 8px; right: 8px; z-index: 2;
  width: 32px; height: 32px;
  border-radius: var(--wf-radius-md); border: 0;
  /* 底色用 ink 派生：写死的 rgba(0,0,0,…) 在暗色下看不见。
     2026-12-21 R11：原 --faint 字 + 5% 底在暗色下对比仅 ~6.3:1 且发灰，改用 --muted 字 + 8% 底；
     暗色再提亮为 --ink 字 + 10% 底（实测 10.3:1，图标按钮 3:1 与非文本要求之外仍过正文 4.5:1）。 */
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  color: var(--muted);
  display: grid; place-items: center;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.ach-share:hover { background: color-mix(in srgb, var(--ink) 16%, transparent); color: var(--ink); }
html[data-theme='dark'] .ach-share { background: color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); }
html[data-theme='dark'] .ach-share:hover { background: color-mix(in srgb, var(--ink) 18%, transparent); }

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
  .filter-group__label { flex-basis: 100%; }
}
/* ≥1024 放 4 列（2026-11-06 走查）：水平紧凑卡比竖排卡矮 ~35%，4 列让 14 个成就
   一屏装下。放在 max-width:1100 之后：1024–1100 两组同时命中，后声明者胜 → 4 列。 */
@media (min-width: 1024px) {
  .grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: var(--wf-space-3); }
}
</style>

<style scoped>
/* 加载骨架：容器复用最终 .grid，列宽/断点完全一致；内层 SkeletonLoader 的 cards 网格
   改为 display: contents，让 .skel-card 直接成为 .grid 的网格项——不再先单列再跳四列。 */
.ach__loading { width: 100%; min-width: 0; min-height: 120px; }
.ach__loading :deep(.skeleton-loader--cards) { display: contents; }
.errorbar {
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding: 12px 16px;
  border-radius: var(--wf-radius-xl);
  background: color-mix(in srgb, var(--red) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--red) 30%, transparent);
  color: var(--red-ink);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600;
}
.errorbar__retry { text-decoration: underline; cursor: pointer; font-weight: 800; }
/* 按钮基座单源：v2.css 的 .v2-page .btn-primary / .btn-ghost（32px 高 / 0 14px 内衬 /
   --wf-radius-md / 13px 字）。本页原有一份 10~11px 竖内衬 + 16px 圆角的旧副本
   （2026-11-06 UI 排查 §1），与全局同优先级 (0,2,0) 而后加载——实机上一直是这份旧值在赢。
   删除后由全局统一定档，本页只留自己的变体（如 .proposal__foot 的定宽比例）。 */
.empty { display: grid; justify-items: center; gap: var(--wf-space-3); padding: 48px 0; color: var(--faint); font-size: calc(13px * var(--mk-fs-scale)); }

/* ── Toast ── */
.ach-toast {
  position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
  background: var(--ink); color: var(--surface);
  padding: 10px 20px; border-radius: var(--wf-radius-xl);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600;
  box-shadow: var(--wf-shadow-modal); /* toast = 规范模态档 */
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
  .empty { padding: 32px 0; }
}
</style>
