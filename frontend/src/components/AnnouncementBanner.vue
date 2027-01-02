<template>
  <Transition name="anb">
    <div v-if="visible.length" ref="bannerEl" class="anb anb-stack" role="region" aria-label="平台公告">
      <!-- 2026-12-21 R11：生效中的公告要一次全部可见（此前只渲染第一条未关闭的，第二条必须关掉
           第一条才轮到，用户读成「后台 2 条、C 端只有 1 条」）。每行各自可关；外层 .anb 仍是
           唯一 sticky 容器，高度变量 / 各浮层 `.anb` 底边量法自然覆盖整叠。 -->
      <div
        v-for="(a, i) in shown"
        :key="a.id"
        class="anb__row"
        :class="`anb__row--${a.severity}`"
        role="alert"
      >
        <span class="anb__dot"></span>
        <div class="anb__main">
          <strong class="anb__title notice-title" :title="a.title">{{ a.title }}</strong>
          <span class="anb__body">{{ a.body }}</span>
        </div>
        <!-- 多条公告时首行给「展开/收起」与「全部关闭」：移动端默认只露第一条，
             吸顶高度不再被 3 条叠放吃掉 1/4 视口；桌面端默认全露（ACC-04）。
             ACC-04 二次优化：把「展开/全部关闭」从 × 所在操作组里拆出来单独成组——
             窄屏下这组操作换到正文下方整行，首行的标题/正文不再被挤窄（390 下标题原本
             在「23:00–…」处就截断、正文被挤成 4 行）。 -->
        <div v-if="i === 0 && visible.length > 1" class="anb__extras">
          <button
            type="button"
            class="anb__toggle"
            :aria-expanded="showAll"
            :aria-label="showAll ? '收起多余公告' : `展开全部 ${visible.length} 条公告`"
            @click="toggleAll"
          >{{ showAll ? '收起' : `展开 ${visible.length - 1} 条` }}</button>
          <button type="button" class="anb__dismiss-all" @click="dismissAll">全部关闭</button>
        </div>
        <div class="anb__actions">
          <button type="button" class="anb__close" :aria-label="`关闭公告：${a.title}`" @click="dismiss(a.id)">×</button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
/**
 * 平台公告横幅（用户端）
 * 位置：全站最顶部（导航栏上方）
 * 数据：GET /api/announcements/active（需登录）
 * 2026-12-21 R11：同时列出全部未关闭的生效公告（最多 3 条，由接口 limit 约束）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import api from '@/utils/api'
import { resolveVisualScale } from '@/utils/zoom'
import { useUserStore } from '@/stores/user'
import { usePageData } from '@/composables/usePageData'
import { localStorageSafe } from '@/utils/storage'

/* 吸顶叠层协调（2026-11-21 公告遮住导航修复）：
   本横幅与 V2Nav 顶栏都是 sticky top:0——横幅展示期两者同点吸顶，z-index 200 的横幅
   会盖住导航。横幅把实测高度写进 :root 的 --wf-anb-h，V2Nav 用它作吸顶 top 偏移，
   两层上下堆叠互不遮挡；横幅隐藏/关闭后变量清除，导航回到 top:0。 */
const ANB_HEIGHT_VAR = '--wf-anb-h'
const bannerEl = ref<HTMLElement | null>(null)
let heightObserver: ResizeObserver | null = null

function syncHeightVar() {
  const el = bannerEl.value
  if (el) {
    /* 横幅挂在 #app 下（在 .v2-page 之外，量到的是未缩放视觉高），消费方 V2Nav 在
       .v2-page 里，sticky top 会被 zoom 再放大——先折回 .v2-page 的逻辑 px 再写变量。 */
    const page = document.querySelector('.v2-page') as HTMLElement | null
    const pageZoom = (page && resolveVisualScale(page)) || 1
    document.documentElement.style.setProperty(
      ANB_HEIGHT_VAR,
      `${Math.round(el.getBoundingClientRect().height / pageZoom)}px`
    )
  } else {
    document.documentElement.style.removeProperty(ANB_HEIGHT_VAR)
  }
}

function watchBannerHeight() {
  heightObserver?.disconnect()
  heightObserver = null
  const el = bannerEl.value
  if (!el || !visible.value.length) {
    syncHeightVar()
    return
  }
  heightObserver = new ResizeObserver(syncHeightVar)
  heightObserver.observe(el)
  syncHeightVar()
}

onBeforeUnmount(() => {
  heightObserver?.disconnect()
  heightObserver = null
  document.documentElement.style.removeProperty(ANB_HEIGHT_VAR)
})

interface ActiveAnnouncement {
  id: string
  title: string
  body: string
  severity: 'info' | 'warning' | 'critical'
}

const DISMISS_KEY = 'wenflow_announcement_dismissed'

const route = useRoute()
const userStore = useUserStore()
/**
 * 公告是辅助信息：加载失败不展示横幅（不渲染错误条），但失败不再伪装成「没有公告」——
 * 三态由 usePageData 记录，组件只消费成功结果。
 */
const {
  data: items,
  run: runAnnouncementLoad,
  reset: resetAnnouncements,
} = usePageData<ActiveAnnouncement[]>({ initial: [] })
const dismissedIds = ref<string[]>(loadDismissed())

/* 多条公告的折叠（ACC-04）：≤640px 默认只露第一条（其余可展开），桌面默认全部展开。
   用 matchMedia 判断窄屏，jsdom 无 matchMedia 时按桌面处理（既有测试行为不变）。 */
const narrow = ref(false)
let narrowMq: MediaQueryList | null = null
function syncNarrow() { narrow.value = !!narrowMq?.matches }
onMounted(() => {
  if (typeof window.matchMedia !== 'function') return
  narrowMq = window.matchMedia('(max-width: 640px)')
  syncNarrow()
  narrowMq.addEventListener?.('change', syncNarrow)
})
onBeforeUnmount(() => { narrowMq?.removeEventListener?.('change', syncNarrow) })
/** null = 跟随视口默认（窄屏折叠/桌面展开）；用户点过展开/收起后固定为用户选择 */
const expanded = ref<boolean | null>(null)
const showAll = computed(() => expanded.value ?? !narrow.value)
const shown = computed(() => (showAll.value ? visible.value : visible.value.slice(0, 1)))
function toggleAll() { expanded.value = !showAll.value }
function dismissAll() {
  if (!visible.value.length) return
  dismissedIds.value = [...new Set([...dismissedIds.value, ...visible.value.map((a) => a.id)])]
  localStorageSafe.setItem(DISMISS_KEY, JSON.stringify(dismissedIds.value))
  expanded.value = null
}

function loadDismissed(): string[] {
  try {
    const raw = JSON.parse(localStorageSafe.getItem(DISMISS_KEY) || '[]')
    return Array.isArray(raw) ? raw.map(String) : []
  } catch {
    return []
  }
}

/** 管理页 / 登录注册 / 营销落地页不展示 */
const isUserAppPage = computed(() => {
  const p = route.path
  if (p.startsWith('/admin')) return false
  if (p === '/login' || p === '/register' || p === '/' || p === '/vision') return false
  return true
})

/** 当前应展示的全部公告：生效中且未被用户逐条关闭（新→旧，保持接口顺序）。 */
const visible = computed(() => {
  if (!userStore.isLoggedIn || !isUserAppPage.value) return []
  const dismissed = new Set(dismissedIds.value)
  return items.value.filter((a) => !dismissed.has(a.id))
})

function dismiss(id: string) {
  if (!id) return
  const next = [...new Set([...dismissedIds.value, id])]
  dismissedIds.value = next
  localStorageSafe.setItem(DISMISS_KEY, JSON.stringify(next))
}

async function fetchActive() {
  if (!userStore.isLoggedIn) {
    resetAnnouncements()
    return
  }
  const loaded = await runAnnouncementLoad(async () => {
    const res = await api.get('/announcements/active', { timeout: 10000 })
    const list = res.data?.data?.items || res.data?.items || []
    return Array.isArray(list)
      ? list.map((a: Record<string, unknown>) => ({
          id: String(a.id || ''),
          title: String(a.title || ''),
          body: String(a.body || ''),
          severity: (a.severity as ActiveAnnouncement['severity']) || 'info'
        })).filter((a) => a.id && a.title)
      : []
  })
  // 失败时清掉上一份成功数据：横幅不是缓存区，不能把旧公告继续挂在新会话上
  if (loaded === null) resetAnnouncements()
}

// 登录态恢复 / 路由进入学习应用后拉取（避免 onMounted 时 isLoggedIn 仍为 false）
watch(
  () => [userStore.isLoggedIn, isUserAppPage.value] as const,
  ([loggedIn, onApp]) => {
    if (loggedIn && onApp) void fetchActive()
    if (!loggedIn) resetAnnouncements()
  },
  { immediate: true }
)

// 公告出现/消失/切换 → 同步吸顶偏移变量（等 DOM 渲染后再量高度）。
// bannerEl 一并纳入：离场动画结束后 v-if 卸载元素、ref 置 null，此时也要把变量清掉，
// 否则导航会永久停在一个不存在的横幅高度下方。
watch([visible, bannerEl], () => void nextTick(watchBannerHeight), { immediate: true })
</script>

<style scoped>
.anb {
  position: sticky;
  top: 0;
  z-index: 200;
  display: flex;
  flex-direction: column;
  /* 吸顶横幅 → 悬浮阴影档（0 4px 14px 自写档退役） */
  box-shadow: var(--wf-shadow-raised);
}
/* 2026-12-21 R11：多条公告叠放时每条自带级别色与底边线；外层 .anb 只负责 sticky/阴影，
   高度由全部 .anb__row 撑开（--wf-anb-h 与 `.anb` 底边量法因此对多条同时生效）。 */
.anb__row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  /* 上 12 / 下 8：× 按钮 padding:12 + 负外边距后命中盒上沿正好落在 y=0（ACC-05），
     行高与旧 10/10 相同，不抬吸顶高度 */
  padding: 12px max(28px, calc((100% - min(92vw, var(--vp-container, 1360px)) + 56px) / 2)) 8px;
  font-size: calc(13px * var(--mk-fs-scale));
  border-bottom: 1px solid var(--mk-line);
}
@media (max-width: 1100px) {
  .anb__row { padding-inline: 14px; }
}
/* 2026-12-03 视觉走查：浅色档 --brand-soft(#eef5ff) 与页面底(#f7f9fc) 几乎同色，
   吸顶信息条读成一行悬空文字。与暗色档同法，用画布底混 10% 主蓝，保留「浅蓝条」语义。 */
.anb__row--info {
  background: color-mix(in srgb, var(--mk-blue) 10%, var(--canvas));
  border-color: color-mix(in srgb, var(--mk-blue) 25%, transparent);
  color: var(--wf-color-primary-dark);
}
.anb__row--warning {
  background: var(--mk-amber-bg);
  border-color: color-mix(in srgb, var(--mk-amber) 28%, transparent);
  color: #92610a;
}
.anb__row--critical {
  background: var(--mk-red-bg);
  border-color: color-mix(in srgb, var(--mk-red-fill) 28%, transparent);
  color: var(--mk-red-strong);
}
/* 暗色模式：公告语义条（在用户端学习应用顶部展示，随主题翻转）
   2026-12-02 视觉走查：横幅是吸顶层，暗色档原先把底色混到 transparent 上，
   页面内容滚到横幅下方时会透过横幅继续可见（学习状态页顶部统计卡最明显）。
   这里改用不透明画布底混色，保证吸顶区域完全遮盖滚动内容。 */
[data-theme='dark'] .anb__row--info {
  background: color-mix(in srgb, var(--mk-blue) 16%, var(--canvas));
  border-color: color-mix(in srgb, var(--mk-blue) 30%, transparent);
  color: var(--mk-ghost-fg);
}
[data-theme='dark'] .anb__row--warning {
  background: color-mix(in srgb, var(--mk-amber) 14%, var(--canvas));
  border-color: color-mix(in srgb, var(--mk-amber) 30%, transparent);
  color: #f6bb63;
}
[data-theme='dark'] .anb__row--critical {
  background: color-mix(in srgb, var(--mk-red) 14%, var(--canvas));
  border-color: color-mix(in srgb, var(--mk-red) 30%, transparent);
  color: #fca5a5;
}
.anb__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-top: 5px;
  flex-shrink: 0;
  background: currentColor;
}
.anb__main {
  flex: 1;
  display: flex;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  align-items: baseline;
  min-width: 0;
}
.anb__title { font-weight: 700; max-width: min(560px, 60vw); }
.anb__body { opacity: 0.92; line-height: 1.5; }
/* 展开/全部关闭：桌面与 × 同排；窄屏整行落到正文下方（见上） */
.anb__extras {
  display: flex;
  align-items: flex-start;
  gap: 2px;
  flex: none;
  /* 负外边距抵消 36px 触控高度；右 -8 抵消与 × 组之间的 10px row gap，保持 2px 间距 */
  margin: -12px -8px -12px 0;
}
.anb__actions {
  display: flex;
  align-items: flex-start;
  gap: 2px;
  flex: none;
  /* 负外边距抵消按钮 36px 触控高度，首行行高不被操作组撑高 */
  margin: -12px -6px -12px 0;
}
@media (max-width: 640px) {
  /* 窄屏：× 留在首行右上；「展开 N 条 / 全部关闭」整行落到正文下方，把宽度还给公告内容 */
  .anb__row { flex-wrap: wrap; row-gap: 2px; }
  .anb__dot { order: 0; }
  .anb__main { order: 1; }
  .anb__actions { order: 2; }
  .anb__extras {
    order: 3;
    flex: 1 0 100%;
    justify-content: flex-end;
    margin: 2px 0 0 0;
  }
  .anb__title { max-width: 68vw; }
}
.anb__toggle,
.anb__dismiss-all {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  cursor: pointer;
  min-height: 36px;
  padding: 0 6px;
  border-radius: var(--wf-radius-sm);
  white-space: nowrap;
  opacity: 0.9;
}
.anb__dismiss-all { text-decoration: underline; text-underline-offset: 2px; }
.anb__toggle:hover,
.anb__dismiss-all:hover {
  opacity: 1;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.anb__close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: calc(16px * var(--mk-fs-scale));
  cursor: pointer;
  /* 触屏热区（P1 审计）：16px 字形 + padding 12px 四周 → ≥36px 命中盒（本仓触屏门禁），
     actions 组已用负外边距抵消高度；按钮自身不再带负外边距，命中盒整块落在视口内（ACC-05） */
  padding: 12px;
  margin: 0;
  /* 对比度修复：opacity 0.7 时 warning 色在浅黄底上约 2.8:1，低于 3:1 控件阈值；提到 0.9 约 4.5:1 */
  opacity: 0.9;
  line-height: 1;
}
.anb__close:hover { opacity: 1; }
.anb__toggle:focus-visible,
.anb__dismiss-all:focus-visible,
.anb__close:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }

.anb-enter-active,
.anb-leave-active { transition: all 0.2s ease; }
.anb-enter-from,
.anb-leave-to { opacity: 0; transform: translateY(-6px); }
</style>

<!-- R14：弹窗/确认浮层（全站 .mk-modal 与目标页方案浮层）打开期间，顶部吸顶横幅必须
     落在遮罩之下一起被压暗——不打开时保持 z-index:200 与既有 sticky 吸顶逻辑不变。
     用 :has() 让横幅只在浮层实际挂载时让位，不用 JS 改横幅状态。 -->
<style>
body:has(.mk-modal) .anb,
body:has(.goal .overlay) .anb {
  z-index: 0;
}
/* R20：教学图放大层打开时，顶部公告横幅整条隐藏，关闭键不再与横幅 × 在同一角叠放。 */
body:has(.figure-zoom) .anb {
  visibility: hidden;
}
</style>
