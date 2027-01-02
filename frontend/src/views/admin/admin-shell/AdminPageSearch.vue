<!--
  管理端页面搜索（2027-01-01 从 Shell.vue 抽出）：
  - 顶栏实例（默认）：顶栏式输入框 + 悬浮结果弹层，`/` 快捷键聚焦；
  - 抽屉实例（variant="drawer"）：≤768 移动端抽屉顶部的搜索入口（SH-04），结果在流内展开。
  抽出的动因：Shell.vue 是冻结大文件（只许减行），且移动端需要与顶栏同源的搜索逻辑。
  搜索索引/关键词落页签/无命中转搜出口均与抽出前逐字一致，行为不变。-->
<template>
  <div ref="rootRef" class="mshell__search" :class="{ 'mshell__search--drawer': variant === 'drawer' }">
    <Search :size="15" :stroke-width="1.75" aria-hidden="true" class="mshell__search-icon" />
    <!-- combobox 语义 + 方向键导航（2026-10-06 审核 #192）：输入框与结果弹层之间
         有 combobox/aria-expanded/aria-controls/aria-activedescendant 关系。 -->
    <input
      ref="inputRef"
      v-model="searchQuery"
      :class="inputClass || 'mshell__search-input'"
      type="text"
      role="combobox"
      :aria-expanded="searchPopoverOpen ? 'true' : 'false'"
      :aria-controls="searchPopoverOpen ? 'mshell-search-list' : undefined"
      aria-autocomplete="list"
      aria-keyshortcuts="/"
      :aria-activedescendant="searchActiveId || undefined"
      placeholder="搜索页面"
      :aria-label="variant === 'drawer' ? '搜索页面' : '搜索页面，按 / 聚焦'"
      @focus="searchOpen = true"
      @input="onSearchInput"
      @keydown.enter.prevent="searchGoActive"
      @keydown.down.prevent="searchMove(1)"
      @keydown.up.prevent="searchMove(-1)"
      @keydown.escape.prevent="closeSearch"
    />
    <kbd v-if="variant !== 'drawer'" class="mshell__search-kbd" aria-hidden="true" title="按 / 快速聚焦搜索">/</kbd>
    <div v-if="searchPopoverOpen" id="mshell-search-list" class="mshell__search-pop" role="listbox" aria-label="页面搜索结果">
      <button
        v-for="(hit, i) in searchHits"
        :id="`mshell-search-opt-${hit.scene.id}`"
        :key="hit.scene.id"
        type="button"
        role="option"
        :aria-selected="i === searchActiveIndex"
        class="mshell__search-hit"
        :class="{ 'mshell__search-hit--active': i === searchActiveIndex }"
        @mousemove="searchActiveIndex = i"
        @click="searchGo(hit.scene, hit.keyword)"
      >
        <component :is="hit.scene.icon" :size="15" :stroke-width="1.75" aria-hidden="true" />
        <span class="mshell__search-hit-label">
          <template v-for="(part, pi) in hitParts(hit.scene.label)" :key="`l${pi}`">
            <mark v-if="part.hit" class="mshell__search-hit-mark">{{ part.text }}</mark>
            <template v-else>{{ part.text }}</template>
          </template>
        </span>
        <!-- 命中只在关键词上时说清是哪个词（页名/分组命中已在原地高亮，不再解释一遍） -->
        <span v-if="hit.keyword" class="mshell__search-hit-why">相关词「{{ hit.keyword }}」</span>
        <span class="mshell__search-hit-group">
          <template v-for="(part, pi) in hitParts(hit.scene.group)" :key="`g${pi}`">
            <mark v-if="part.hit" class="mshell__search-hit-mark">{{ part.text }}</mark>
            <template v-else>{{ part.text }}</template>
          </template>
        </span>
      </button>
      <div v-if="!searchHits.length" class="mshell__search-empty">
        <p class="mshell__search-empty-title">没有匹配的页面</p>
        <button
          v-for="f in searchFallbacks"
          :key="f.label"
          type="button"
          class="mshell__search-fallback"
          @click="searchTo(f)"
        >{{ f.label }}：搜「{{ searchQuery.trim() }}」</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Router } from 'vue-router'
import { Search } from 'lucide-vue-next'
import { ADMIN_SCENES, type AdminSceneDef } from '../manifest'
import { hasActiveEscapeLayer } from '../useEscape'

withDefaults(defineProps<{ variant?: 'top' | 'drawer'; inputClass?: string }>(), {
  variant: 'top',
  inputClass: '',
})
const emit = defineEmits<{ (e: 'navigate', id: string, query?: Record<string, string>): void }>()

const rootRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const searchQuery = ref('')
const searchOpen = ref(false)
/* 结果弹层真实可见的条件：聚焦/打开 + 有关键词。aria-expanded / aria-controls 跟它走——
   此前 aria-expanded 还要求「有命中」，无命中时空态弹层明明显示着，读屏却报「已折叠」。 */
const searchPopoverOpen = computed(() => searchOpen.value && !!searchQuery.value.trim())
/* 转搜出口要 push 深链；无 Router 上下文（单测直接 mount 本组件）时整体降级为不发导航，
   不调 useRouter()（那会往控制台打注入告警）。 */
const router = getCurrentInstance()?.appContext.config.globalProperties.$router as Router | undefined

/** 页面搜索结果：额外带上「为什么命中」（2026-11-02 评审 R6）。 */
interface SearchHit { scene: AdminSceneDef; keyword: string }
const searchHits = computed<SearchHit[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return []
  const hits: SearchHit[] = []
  for (const s of ADMIN_SCENES) {
    const inLabel = s.label.toLowerCase().includes(q)
    const inGroup = s.group.toLowerCase().includes(q)
    const keyword = (s.keywords || []).find((k) => k.toLowerCase().includes(q)) || ''
    if (!inLabel && !inGroup && !keyword) continue
    hits.push({ scene: s, keyword: inLabel || inGroup ? '' : keyword })
    if (hits.length >= 8) break
  }
  return hits
})
/** 把命中片段切成「高亮/普通」两段文本（大小写不敏感，查询词只取原文一段） */
function hitParts(text: string): Array<{ text: string; hit: boolean }> {
  const q = searchQuery.value.trim().toLowerCase()
  const src = String(text || '')
  if (!q) return [{ text: src, hit: false }]
  const lower = src.toLowerCase()
  const parts: Array<{ text: string; hit: boolean }> = []
  let from = 0
  let at = lower.indexOf(q, from)
  while (at >= 0) {
    if (at > from) parts.push({ text: src.slice(from, at), hit: false })
    parts.push({ text: src.slice(at, at + q.length), hit: true })
    from = at + q.length
    at = lower.indexOf(q, from)
  }
  if (from < src.length) parts.push({ text: src.slice(from), hit: false })
  return parts
}
/* 结果项键盘导航（#192）：activeIndex 是列表内高亮位，-1 = 未选（Enter 回落到第一条）。 */
const searchActiveIndex = ref(-1)
const searchActiveId = computed(() => {
  const hit = searchHits.value[searchActiveIndex.value]
  return hit ? `mshell-search-opt-${hit.scene.id}` : ''
})
function onSearchInput() {
  searchOpen.value = true
  searchActiveIndex.value = -1
}
function searchMove(delta: number) {
  const n = searchHits.value.length
  if (!n) return
  if (!searchOpen.value) searchOpen.value = true
  // 环形移动：从 -1 向下到 0、向上到末条
  searchActiveIndex.value = (searchActiveIndex.value + delta + n) % n
}
/** 关键词落页签（2026-12-12 点击走查）：命中页签名时带 ?tab= 直接落到对应页签。 */
const SEARCH_TAB_TARGETS: Record<string, Array<{ keyword: string; tab: string }>> = {
  'ops-hub': [
    { keyword: '反馈', tab: 'feedback' },
    { keyword: '成就', tab: 'achievements' },
    { keyword: '公告', tab: 'announce' },
    { keyword: '站内通知', tab: 'inapp' },
    // 2026-12-16 合并后：运营中心新增「平台方向」页签，同一口径登记，搜到即直达 ?tab=topic。
    { keyword: '平台方向', tab: 'topic' },
    { keyword: '专题包', tab: 'topic' },
  ],
  // 2026-12-17：运维工具收进系统设置（?tab=tools），检索词挂在 system-settings 上。
  // 2026-12-22：答案暴露日志并入执行日志第二页签，搜到即直达 ?tab=answer-exposure
  'execution-logs': [
    { keyword: '答案暴露日志', tab: 'answer-exposure' },
    { keyword: '答案暴露', tab: 'answer-exposure' },
    { keyword: '暴露日志', tab: 'answer-exposure' },
  ],
  'system-settings': [
    { keyword: '运维工具', tab: 'tools' },
    { keyword: '后台任务', tab: 'tools' },
    { keyword: '任务队列', tab: 'tools' },
    { keyword: '队列', tab: 'tools' },
    { keyword: '重排', tab: 'tools' },
    { keyword: '重新排队', tab: 'tools' },
    { keyword: '取消任务', tab: 'tools' },
    { keyword: '结算', tab: 'tools' },
    { keyword: '重试', tab: 'tools' },
    { keyword: 'finalization', tab: 'tools' },
    { keyword: 'retry', tab: 'tools' },
  ],
}
function searchGo(scene: AdminSceneDef, keyword = '') {
  closeSearch()
  const hit = (SEARCH_TAB_TARGETS[scene.id] || []).find(
    (t) => keyword && (t.keyword.includes(keyword) || keyword.includes(t.keyword))
  )
  if (hit) {
    emit('navigate', scene.id, { tab: hit.tab })
    return
  }
  emit('navigate', scene.id)
}
/** 无页面命中时的转搜出口（2026-10-13 运营走查 O1）：给六条实体列表页的深链。 */
const searchFallbacks = [
  { label: '用户账号', path: (q: string) => `/admin/people?q=${encodeURIComponent(q)}` },
  { label: '学习路径', path: (q: string) => `/admin/learning-paths?q=${encodeURIComponent(q)}` },
  { label: '执行日志', path: (q: string) => `/admin/execution-logs?q=${encodeURIComponent(q)}` },
  { label: '教学会话', path: (q: string) => `/admin/teaching-sessions?q=${encodeURIComponent(q)}` },
  { label: '目标对话', path: (q: string) => `/admin/goal-conversations?q=${encodeURIComponent(q)}` },
  { label: 'Skill 目录', path: (q: string) => `/admin/skills?q=${encodeURIComponent(q)}` }
]
function searchTo(f: { label: string; path: (q: string) => string }) {
  const q = searchQuery.value.trim()
  if (!q) return
  closeSearch()
  if (router) void router.push(f.path(q))
}
/* Enter：落到当前高亮项；无高亮（未用方向键）时回落到第一条，保持既有手感 */
function searchGoActive() {
  const hit = searchHits.value[searchActiveIndex.value] ?? searchHits.value[0]
  if (hit) searchGo(hit.scene, hit.keyword)
}
function closeSearch() {
  searchOpen.value = false
  searchQuery.value = ''
  searchActiveIndex.value = -1
}
/** 焦点离开搜索框后按 Esc 仍能收起结果弹层（表单控件自身的 Esc 收不到） */
function onDocKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !searchPopoverOpen.value || hasActiveEscapeLayer()) return
  closeSearch()
}
function onDocDown(e: MouseEvent) {
  if (rootRef.value && !rootRef.value.contains(e.target as Node)) searchOpen.value = false
}
onMounted(() => {
  document.addEventListener('keydown', onDocKeydown)
  document.addEventListener('click', onDocDown)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocKeydown)
  document.removeEventListener('click', onDocDown)
})

defineExpose({
  focusInput: () => inputRef.value?.focus(),
  closeIfOpen: () => { if (searchPopoverOpen.value) closeSearch() },
})
</script>

<style scoped>
/* 页面搜索：场景跳转（label/组名过滤，Enter 去第一个命中） */
.mshell__search { position: relative; flex: 0 1 280px; min-width: 200px; }
.mshell__search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--mk-faint);
  pointer-events: none;
}
.mshell__search-input,
.mshell__dsearch-input {
  width: 100%;
  height: 34px;
  padding: 0 34px 0 30px;
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface, #fff);
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-micro, 12px);
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.mshell__search-input::placeholder,
.mshell__dsearch-input::placeholder { color: var(--mk-faint); }
.mshell__search-input:focus,
.mshell__dsearch-input:focus {
  /* 输入族统一：蓝边 + ring 是唯一一圈，屏蔽全局 :focus-visible 的 2px outline */
  outline: none;
  border-color: color-mix(in srgb, var(--mk-blue, #2f6ae0) 45%, transparent);
  box-shadow: var(--mk-focus-ring);
}
.mshell__search-kbd {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  font-family: var(--mk-mono, monospace);
  font-size: var(--mk-fs-micro, 12px);
  color: var(--mk-faint);
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-xs);
  padding: 0 5px;
  background: var(--mk-surface-2, #eef2fa);
  pointer-events: none;
}
.mshell__search-pop {
  position: absolute;
  top: calc(100% + 6px);
  /* 弹层按内容撑宽、贴右缘向左长，落点仍在顶栏空白区，不遮面包屑。 */
  left: auto;
  right: 0;
  min-width: 100%;
  width: max-content;
  max-width: min(420px, calc(100vw - 32px));
  padding: 6px;
  border: 1px solid var(--mk-line, #e6ebf4);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface, #fff);
  box-shadow: var(--wf-shadow-overlay);
  display: grid;
  gap: 2px;
  z-index: 60;
  transform-origin: top center;
  animation: mshell-pop-in var(--wf-duration-fast) var(--wf-ease-out);
}
.mshell__search-hit {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro, 12px);
  font-weight: 600;
  color: var(--mk-ink);
  cursor: pointer;
  text-align: left;
  /* 页名 / 相关词 / 分组各占一行内一段，任何一段都不折行（弹层已按内容撑宽） */
  white-space: nowrap;
  transition: background var(--wf-duration-fast) var(--wf-ease-out);
}
.mshell__search-hit svg { color: var(--mk-muted); flex: none; }
.mshell__search-hit:hover { background: var(--mk-hover-surface); }
/* 键盘高亮项与 hover 同款（方向键导航时鼠标可能不在项上） */
.mshell__search-hit--active { background: var(--mk-hover-surface); }
/* 极端长页名（> 400px）在 max-width 内省略，分组仍贴右，不把行挤成两行 */
.mshell__search-hit-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.mshell__search-hit-group { margin-left: auto; color: var(--mk-faint); font-weight: 400; }
/* 命中高亮：只提亮字形，不铺底色——弹层本身就是浮层，再叠一层色块会把「这是一项可点的结果」读淡 */
.mshell__search-hit-mark { background: transparent; color: var(--mk-blue-text); font-weight: 800; }
.mshell__search-hit-why {
  padding: 1px 6px;
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-weight: 400;
  white-space: nowrap;
}
.mshell__search-empty { padding: 10px; font-size: var(--mk-fs-micro, 12px); color: var(--mk-faint); }
/* 无页面命中时的转搜出口（走查 O1）：实体列表页深链，关键词跟着走 */
.mshell__search-empty-title { margin: 0 0 8px; font-weight: 600; color: var(--mk-ink); }
.mshell__search-fallback {
  display: block; width: 100%; margin-top: 4px; padding: 6px 8px; text-align: left;
  border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm, 6px);
  background: var(--mk-surface); color: var(--mk-ink); font-size: var(--mk-fs-micro, 12px); cursor: pointer;
}
.mshell__search-fallback:hover { background: var(--mk-hover-surface); }
@keyframes mshell-pop-in {
  from { opacity: 0; transform: translateY(-6px) scale(0.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .mshell__search-pop { animation: none; }
}

/* 抽屉实例（SH-04）：宽度由抽屉给，结果在流内展开，不遮挡导航；小屏允许命中项折行。
   position: relative 不能省（2027-01-01 UX 复核）：搜索图标是 absolute 定位，根节点 static 时
   图标会逃出输入框、悬在抽屉中段（390 实测落在「虚拟学习者」行左侧）。图标压在输入框中线
   （top 17px = 34px 输入框的一半），结果展开后不随根节点高度漂移。 */
.mshell__search--drawer { position: relative; flex: none; width: 100%; min-width: 0; }
.mshell__search--drawer .mshell__search-icon { top: 17px; }
.mshell__search--drawer .mshell__search-input,
.mshell__search--drawer .mshell__dsearch-input { padding-right: 12px; }
.mshell__search--drawer .mshell__search-pop {
  position: static;
  width: auto;
  min-width: 0;
  max-width: none;
  margin-top: 6px;
  max-height: min(46vh, 360px);
  overflow-y: auto;
  box-shadow: none;
}
.mshell__search--drawer .mshell__search-hit { flex-wrap: wrap; white-space: normal; row-gap: 2px; }
.mshell__search--drawer .mshell__search-hit-group { margin-left: 0; }
</style>
