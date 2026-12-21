<template>
  <div class="km v2-page" :class="{ 'km--emergent': emergentCandidates.length > 0 }">
    <V2Nav />

    <main class="km__main">
      <!-- 顶部标题行恢复（2026-11-07 二次走查）：此前只有 visually-hidden 的 h1，
           理由是同页已有顶部导航高亮、再印一行是复读。但实测 5 个主 Tab 来回切时，
           只有本页顶部没有标题行（学习台/学习路径/学习状态都有 h1 + 副标题），
           卡片上边缘比其他页高出一行，切换时整屏重心跳动。
           现在按「学习状态」模板恢复同一结构：左对齐 h1 + 副标题，
           左右内边距与下方卡片同档，卡边与邻页严格同一条竖线。 -->
      <header class="km__head">
        <div>
          <h1>知识图谱</h1>
        </div>
        <!-- 2026-11-30 走查：右上角「概念较多，已先聚焦…」解释句删除。
             聚合/单路径的切换全部回到下方画布左上角的路径下拉（第一项即全部路径），
             页头只保留标题，和学习台一样清爽。 -->
      </header>

      <!-- 卡壳（border / radius / padding 10px 10px 4px）落在内部 .mk-ge__card 上：
           2026-11-06 起路径切换收进图卡内的统计栏（单个下拉，见 MkGraphExplorer），
           卡外不再有 wf-rail 式的独立控件行；本节点只当 :deep 锚点，不再自己套一层卡
           （否则会卡中卡） -->
      <section class="km__card">
        <MkGraphExplorer
          :nodes="nodes"
          :edges="edges"
          :paths="paths"
          :path-id="pathId"
          :total-concepts="allConceptCount"
          :theme="theme"
          :loading="loading"
          :error="error"
          height="100%"
          empty-hint="生成路径或完成一节课后，概念与关系会出现在这里。"
          :error-action-text="errorActionText"
          empty-action-text="开始学习"
          practice-action-text="去练习这个知识点"
          @update:path-id="onPathChange"
          @retry="onRetry"
          @empty-action="onEmptyAction"
          @practice="onPractice"
        />
      </section>

      <!-- 课堂涌现候选（只读线索层，A11）：先给一行「补充发现 · 待验证 · 不计入图谱节点与掌握度」摘要条，
           再按需展开/收起候选面板；无候选时摘要条与面板都不渲染，保持原「一屏图谱」。 -->
      <div v-if="emergentCandidates.length" class="km__emergent-bar">
        <p class="km__emergent-summary">
          <strong>补充发现</strong>
          <span class="km__emergent-pending">待验证</span>
          <span class="km__emergent-count">{{ emergentCandidates.length }} 条候选</span>
        </p>
        <p class="km__emergent-note">只读候选层，不计入图谱节点与掌握度</p>
        <button
          type="button"
          class="km__emergent-toggle"
          :aria-expanded="showEmergentCandidates"
          aria-controls="km-emergent-panel"
          @click="showEmergentCandidates = !showEmergentCandidates"
        >{{ showEmergentCandidates ? '收起候选' : '展开候选' }}</button>
      </div>
      <!-- 课堂涌现候选（只读线索层）：接在图卡下方；无候选/已收起时组件自身 v-if 不渲染 -->
      <EmergentCandidatesPanel
        v-if="showEmergentCandidates && emergentCandidates.length"
        id="km-emergent-panel"
        class="km__emergent"
        :candidates="emergentCandidates"
        audience="learner"
        :theme="theme"
      />
    </main>
  </div>
</template>

<script setup lang="ts">
/**
 * 用户侧「知识图谱」聚合页
 *
 * 与学习页「本节知识点 → 图谱」的区别：那里只看**当前这节课所属路径**，本页默认看
 * **全部路径的聚合图**（`GET /api/learning/concept-graph` 不传 pathId 即用户级），
 * 并可按路径筛选。接口是 self-scoped：只读自己的数据，不接 userId 参数（防越权）。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import V2Nav from './V2Nav.vue'
import MkGraphExplorer from '@/components/mk/MkGraphExplorer.vue'
import type { MkGraphEdge, MkGraphNode } from '@/components/mk/MkGraph.vue'
import EmergentCandidatesPanel from '@/components/mk/EmergentCandidatesPanel.vue'
import type { EmergentCandidate } from '@/components/mk/EmergentCandidatesPanel.vue'
import { learningAPI } from '@/api/learning'
import { useIsDark } from '@/composables/useIsDark'
import { hasMasterySignal } from '@/utils/graphSemantics'

const route = useRoute()
const router = useRouter()
const isDark = useIsDark()
const theme = computed<'light' | 'dark'>(() => (isDark.value ? 'dark' : 'light'))

const nodes = ref<MkGraphNode[]>([])
const edges = ref<MkGraphEdge[]>([])
const emergentCandidates = ref<EmergentCandidate[]>([])
/** 候选面板展开态（默认展开；换路径重新 load 时复位为展开，见 load()）。 */
const showEmergentCandidates = ref(true)
const paths = ref<Array<{ id: string; title: string | null }>>([])
const pathId = ref<string | null>(null)
const loading = ref(false)
const error = ref('')
const errorNotFound = ref(false)
const errorActionText = computed(() => (errorNotFound.value ? '查看全部图谱' : '重试'))

/**
 * 「全部路径」的图超过这个规模就自动收窄到单条路径。
 *
 * 为什么是 24（2026-11-11 走查从 40 下调）：MkGraph 的力导向按节点数撑开、再由
 * fitGraphView 等比缩进画布；1280×720 的画布只有 ~335px 高，40 节点会被缩到 ~0.4 倍，
 * 而标签是屏幕像素尺寸（不随缩放变小），中心簇的概念名于是互相压住、整片不可读。
 * 24 以内单条路径的概念网在同等画布上的缩放倍率明显更高，标签碰撞随之减少；
 * 用户要看聚合图可从下拉切回「全部路径（N 个概念）」——第一项本身就是退回入口，
 * 页头不再写解释句。
 * 判据必须是「画布实际会画出的节点数」——孤立点并不是全都不画：有掌握度读数的孤立概念
 * 会保留（见 MkGraph.visibleNodes），只数有边的会把它漏在护栏外。
 */
const AUTO_NARROW_CONNECTED_NODES = 24
/** 「全部路径」图的概念总数：收进路径下拉第一项（不再在页头写解释句） */
const allConceptCount = ref<number | null>(null)

/** 画布实际会渲染的节点数（有边 + 有掌握度读数的孤立点；与 MkGraph.visibleNodes 同判据） */
function connectedCount(ns: MkGraphNode[], es: MkGraphEdge[]): number {
  const used = new Set<string>()
  for (const e of es) { used.add(e.fromConceptId); used.add(e.toConceptId) }
  const drawn = ns.filter((n) => used.has(n.id) || hasMasterySignal(n))
  return (drawn.length > 0 ? drawn : ns).length
}

function errorStatus(e: unknown): number | null {
  if (!e || typeof e !== 'object') return null
  const err = e as { status?: unknown; response?: { status?: unknown } }
  if (typeof err.status === 'number') return err.status
  return typeof err.response?.status === 'number' ? err.response.status : null
}

async function load(nextPathId: string | null = pathId.value, keepLoading = false) {
  loading.value = true
  error.value = ''
  errorNotFound.value = false
  emergentCandidates.value = []
  showEmergentCandidates.value = true
  try {
    const data = (await learningAPI.getConceptGraph(nextPathId ? { pathId: nextPathId } : undefined)) as {
      nodes?: MkGraphNode[]
      edges?: MkGraphEdge[]
      meta?: { paths?: Array<{ id: string; title: string | null }> }
      emergentCandidates?: EmergentCandidate[]
    } | null
    nodes.value = Array.isArray(data?.nodes) ? data!.nodes! : []
    edges.value = Array.isArray(data?.edges) ? data!.edges! : []
    paths.value = Array.isArray(data?.meta?.paths) ? data!.meta!.paths! : []
    emergentCandidates.value = Array.isArray(data?.emergentCandidates) ? data!.emergentCandidates! : []
    // 「全部路径」下拉项的概念数：只在未按路径筛选时记录，自动收窄后仍保留全量口径。
    if (nextPathId === null) allConceptCount.value = nodes.value.length
  } catch (e) {
    const notFound = errorStatus(e) === 404
    errorNotFound.value = notFound
    // 404 是确定性结果，不按可重试的“稍后重试”出口；其余错误仍保留原始控制台线索。
    if (notFound) console.warn('[knowledge-map] 路径图谱不存在', { pathId: nextPathId ?? null })
    else console.error('[knowledge-map] 概念图加载失败', e instanceof Error ? e.message : e)
    error.value = notFound ? '该路径的图谱不存在或已被删除' : '知识图谱加载失败，请稍后重试。'
    nodes.value = []
    edges.value = []
    paths.value = []
    emergentCandidates.value = []
  } finally {
    if (!keepLoading || error.value) loading.value = false
  }
}

function syncPathQuery(value: string | null) {
  const cur = typeof route.query.pathId === 'string' ? route.query.pathId : ''
  const nextVal = value || ''
  if (cur === nextVal) return
  const q = { ...route.query }
  if (nextVal) q.pathId = nextVal
  else delete q.pathId
  void router.replace({ query: q })
}

/** 程序化换路径 */
async function applyPath(value: string | null) {
  pathId.value = value
  await load(value)
}

/** 用户主动换路径：切回「全部路径」也走这里 */
function onPathChange(value: string | null) {
  syncPathQuery(value)
  void applyPath(value)
}

/* ---------- 三态主动作（原型 data-retry / data-new-goal） ----------
   错误与空态现在由 MkGraphExplorer 整屏渲染（见其 V2ResultState 用法），
   动作文案从这里传入、事件在这里落地，组件保持「宿主未接线就不渲染按钮」的只读能力。 */

/** 整屏错误态「重试」：原地重拉当前路径，不必整页刷新 */
function onRetry() {
  if (errorNotFound.value) {
    // 不存在的 pathId 重试必然再 404：回到「全部图谱」并清掉 URL 里的失效筛选。
    onPathChange(null)
    return
  }
  void load()
}

/** 整屏空态「开始学习」→ 原型 data-new-goal：去发起/继续目标对话 */
function onEmptyAction() {
  void router.push('/goal-conversation')
}

/** 节点详情「去练习这个知识点」→ 有锚点直达该概念所属里程碑的首个未完成任务；
 * 无锚点（里程碑未挂概念/全部完成）落主链路下一步动作页（原兜底行为保留） */
function onPractice(node?: MkGraphNode | null) {
  const taskId = node?.practice?.taskId
  if (taskId) {
    void router.push(`/learn/${taskId}`)
    return
  }
  void router.push('/dashboard')
}

onMounted(async () => {
  const initialPathId = typeof route.query.pathId === 'string' ? route.query.pathId.trim() : ''
  if (initialPathId) {
    pathId.value = initialPathId
    await load(initialPathId, true)
    loading.value = false
    return
  }
  await load(null, true)
  if (error.value) return
  // 首次进来若「全部路径」过大，先落到最近一条路径；用户可切回全部。
  const first = paths.value[0]
  if (pathId.value !== null || paths.value.length < 2 || !first) {
    loading.value = false
    return
  }
  const connected = connectedCount(nodes.value, edges.value)
  if (connected <= AUTO_NARROW_CONNECTED_NODES) {
    loading.value = false
    return
  }
  // 首次进来若「全部路径」过大，先落到最近一条路径；用户可从画布左上角下拉
  // 切回「全部路径（N 个概念）」，页头不再写解释句。
  await applyPath(first.id)
})
</script>

<style scoped>
/* 容器与「学习状态」严格同档（2026-11-07 三次走查，用户裁决
   「以学习状态为全站标准模板」）：上一版试过全幅工作台（width:100% 无帽）被判
   「满屏太难看」，随即退回「组件内 880 + ≥1680 拓 1360」的老阶梯——那套在
   1280/1536 下只有 54~89%，与邻页不齐。
   现在本页不再自钉任何宽度：≥1024 由共享 v2.css 的 min(92vw, 1360px) 统一给出，
   901~1023 走共享的 720 列，≤900 与其余页面一样满宽。 */
.km__main {
  width: 100%;
  margin: 0 auto;
  padding: 24px 28px 48px;
}

/* 顶部标题行（2026-11-07 走查恢复）：与 .state__head 同一解剖——22px/800 主标题 +
   13px 副标题，左对齐、贴卡片上沿 2px。
   h1 必须是文档里**可见**的一级标题（此前为 visually-hidden），否则 5 个主导航 Tab
   切换时本页顶部比其他页矮一行，重心跳动。 */
.km__head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding-bottom: 2px;
  margin-bottom: 14px;
}
.km__head h1 { margin: 0; font-size: calc(22px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); }

/* 图卡自适应（2026-11-10 用户裁决「改成自适应」）：
   整页「导航 + 主区」两段式弹性布局，图卡直接吃掉剩余高度，不再按 DPI 推固定像素
   （100dvh − 282 这类会在 4K 缩放下差几十像素）。
   链路：.km(flex column, height=视口/zoom) → .km__main(flex:1) → .km__card(flex:1)
   → .mk-ge(flex:1) → .mk-ge__card(flex:1) → .mk-ge__body(flex:1 + 单行 1fr 网格)
   → .mk-ge__canvas(网格项拉伸出确定高度) → .mk-graph(height:100%)。
   ⚠ 只在 ≥721px 生效：≤720px 的画布走组件自带的窄屏档（像素高度），
   手机上是「图 + 概览上下堆叠」的纵向流，不该被限制成一屏。 */
@media (min-width: 721px) {
  /* App.vue 的 #app / #app-main 是 flex 壳，本页默认被当成弹性项、高度由父级分配
     （height 被忽略、内容再多也不改变分配）。钉成 0 0 auto 才能让下面那条 height 生效。
     ⚠ 不要动 align-self：父级是纵向 flex，交叉轴是宽度——flex-start 会让整页缩成内容宽、
     不再居中。只作用于 ≥721：手机保持纵向流（画布固定像素高、页面可滚动）。 */
  .km {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    /* ⚠ 必须除以 --vp-zoom：v2.css 在 ≥1600 视口给 .v2-page 加 zoom（1.08 / 1.15 / 1.3），
       zoom 会把 100dvh 一起放大——直接写 100dvh 渲染出来是「1.08 个视口高」，卡片被顶出折线
       （用户 4K 缩放实测的「还是不行」）。口径与 V2LearningPage 的 .learn 一致。
       用 height 而非 min-height：只有确定高度，整条 flex 链才会按剩余空间分配。 */
    height: calc((100dvh - var(--wf-anb-h, 0px)) / var(--vp-zoom, 1));
    min-height: 0;
  }
  .km__main {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .km__card {
    min-width: 0;
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    /* 2026-11-10 用户走查「不喜欢完全贴底」：卡片与页脚留白之间再让出一档呼吸空间，
       由这条 margin 从剩余高度里扣（页面总高仍等于视口，不产生滚动）。 */
    margin-bottom: 28px;
  }
  .km__card :deep(.mk-ge) {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  /* 单行 1fr：行高由 .mk-ge__body 的定高决定，画布的 height:100% 才有参照物，
     不会退化成「按内容算 → 内容按父高算」的循环 */
  .km__card :deep(.mk-ge__body) {
    flex: 1 1 auto;
    min-height: 0;
    grid-template-rows: minmax(0, 1fr);
  }
  /* 画布盒是「画布 + 图例」的纵向流：写死 height:100% 会把图例挤到盒子外
     ——图例压到卡片下沿，滚轮放大后的节点直接画到图例底下（2026-11-10 用户截图）。 */
  .km__card :deep(.mk-ge__canvas) {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    /* 兜底裁剪：画布万一比盒子大（缩放/resize 竞态），多出来的部分被裁掉，
       而不是画到图例和卡片外面的页面上。 */
    overflow: hidden;
  }
  /* MkGraph 的根是 .mk-graph-wrap（内层才是 .mk-graph）。这一层跟内层都要能缩：
     用 flex-basis:0 定主尺寸，不再靠 height:100% 硬顶（那样图例与「未画出的概念」
     注脚会被顶出盒子）。 */
  .km__card :deep(.mk-graph-wrap) {
    flex: 1 1 0%;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  /* 画布定高后节点详情栏自己滚，别把内容推出卡片 */
  .km__card :deep(.mk-ge__side) {
    min-height: 0;
    overflow-y: auto;
  }
  .km__card :deep(.mk-graph) {
    flex: 1 1 0%;
    min-height: 0;
  }
  .km__card :deep(.mk-ge__card) {
    flex: 1 1 auto;
    min-height: 0;
  }
  /* 加载骨架没有真实画布可参照，给个下限，避免 100% 撑成 0 */
  .km__card :deep(.mk-ge__skel-graph) {
    min-height: 360px;
  }
}
/* ≤720px：画布回到组件窄屏档该有的像素高度——prop 是 100%，而手机上是纵向流，
   100% 没有参照物会塌成一条（实测 94px）。312 → 360（2026-12-03 多分辨率走查 P2-9）：
   窄画布标签放宽到四行（见 MkGraph labelLines），最下一行节点的四行标签 + 右下角
   44px 控件条在 312 高里会叠到一起。 */
@media (max-width: 720px) {
  .km__card :deep(.mk-graph) {
    height: 360px;
  }
}
/* 矮视口（高 ≤ 520px，如手机横屏 844×390；2026-12-03 多分辨率走查 P1-2）：宽度落在 ≥721 档，
   页高被钉成一屏，「标题 + 路径 + 筛选 + 摘要」就把一屏占满，画布分到 0 高——节点完全看不到，
   页面又不可滚动。高度不够一屏时退回纵向流（与 ≤720 档同一思路）：
   - 页根：≤1023.98 宽时由 v2.css 的 `html .v2-page:has(> .v2nav__dock)`（特异度更高）接管——
     `flex: 1 1 auto; height: auto; overflow-y: auto`，即「占满可用高、内部滚动」；更宽的矮窗口
     仍走本页的 `height: 100dvh`，这里放开成 auto 让窗口滚动。
   - 中间各层 flex 链原先 `flex: 1 1 auto; min-height: 0`，会在定高父级里一路缩到 0，内容永远
     撑不出滚动；这里逐层改回按内容定高，画布给保底像素高度。 */
@media (min-width: 721px) and (max-height: 520px) {
  .km { height: auto; }
  .km__main,
  .km__card,
  .km__card :deep(.mk-ge),
  .km__card :deep(.mk-ge__card),
  .km__card :deep(.mk-ge__body),
  .km__card :deep(.mk-ge__canvas),
  .km__card :deep(.mk-graph-wrap) {
    flex: 0 0 auto;
    min-height: auto;
  }
  .km__card :deep(.mk-ge__body) { grid-template-rows: auto; }
  .km__card :deep(.mk-graph) {
    flex: 0 0 auto;
    height: 320px;
  }
}
/* 图卡外壳落在组件的结构层 .mk-ge__card 上（原型 .wf-graph：surface 底 + 1px 线 +
   radius-modal + shadow-sm + padding 10px 10px 4px）。本节点只当 :deep 锚点：
   路径切换已收进图卡内的统计栏（单个下拉），卡外没有独立控件行，卡壳仍由组件结构层出，
   页面这边不再重复套一层。 */
.km__card :deep(.mk-ge__card) {
  padding: 10px 10px 4px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-overlay);
  box-shadow: none;
  background: var(--surface);
}
/* 「查看学习状态」通栏 ghost 已删（2026-10-09）：入口由顶导航/底部 dock 承担。
   画布高度走 `height="100%"` + 上面那条 flex 链（2026-11-10 用户裁决「改成自适应」）：
   卡片高度 = 视口 − 导航 − 标题行 − 页脚留白，由浏览器自己算，任何缩放/DPI 都不会差几个像素。
   移动端 ≤720px 档 MkGraph 仍按 0.6 倍收（媒体查询在组件里，对 100% 同样生效）。 */

/* ===== 画布控件热区（2026-11-11 走查 P2）=====
   缩放三颗是 32×32、侧栏开关 26×26，桌面档低于 36、移动档低于 44。
   只放大按钮盒（图标尺寸不变），让「+ / − / ⟲ / »」在小屏上也点得中。
   这些规则只在本页生效，不改变 MkGraphExplorer 在课堂浮窗/学习者详情里的用法。 */
.km__card :deep(.mk-ge__zoom-btn) {
  width: 40px;
  height: 40px;
}
.km__card :deep(.mk-ge__side-toggle) {
  width: 34px;
  height: 34px;
}
@media (max-width: 1100px) {
  .km__card :deep(.mk-ge__zoom-btn) {
    width: 44px;
    height: 44px;
  }
  .km__card :deep(.mk-ge__side-toggle) {
    width: 44px;
    height: 44px;
  }
}

/* ===== 移动端密度（2026-09-24 / 2026-09-30 对齐原型后复核）=====
   判据：整页上下留白 ≤40px。本页通篇用 --mk-space-* token，这里继续用 token。
   实测 390 下：.km__main 24/20/48（叠加 v2.css 给底部导航留的 72px 后，页尾合计 120px）。
   图卡内边距不再按断点改：卡壳已移到 .mk-ge__card，两端统一吃原型固定档 10px 10px 4px。 */
@media (max-width: 1100px) {
  .km__main {
    /* 2026-11-24 全站对齐：横向与学习台/路径/状态/资料库同一条 14px 轨
       （space-3=12 会让本页卡片比邻页宽 4px，切换页面时左右边线跳动）。 */
    padding: var(--mk-space-2) 14px var(--mk-space-4);
  }
}
/* 2026-12-19 C 端移动走查（C-MOBILE-02）：≤720 手机档把画布右下角缩放/图例工具条
   从 absolute（钉在画布底部，首屏落在底部 dock 后面：三颗 44px 缩放钮只露 20px 顶边、
   hit-test 命中 dock）改成随 .km 滚区吸底的 sticky 工具条：首屏完整悬在 dock 上方 10px，
   滚动中始终可点；画布为控件预留的底部 104px 取景内边距不变，不会压到节点标签。
   sticky 元素进入文档流后会在画布末尾占 44px，这是让吸底有可滚动范围的必要条件。 */
@media (max-width: 720px) {
  /* v2.css 给 .km 的 84px 底部呼吸位从滚动容器 padding 挪到 main 的 padding：
     sticky 的 bottom 以滚动容器内容盒下沿为基准，留在 .km 上会让工具条停在 dock 上方
     94px、压进画布里。挪到 main 后吸底位置正好是 dock 上沿上方 10px；滚到底时
     仍有同样的 84px 呼吸位。 */
  html .v2-page.km { padding-bottom: 0; }
  .km__main { padding-bottom: calc(84px + var(--mk-space-4)); }
  .km__card :deep(.mk-ge__canvas-tools) {
    position: sticky;
    right: auto;
    bottom: 10px;
    width: fit-content;
    margin-left: auto;
    margin-right: 10px;
    z-index: 12;
  }
}

/* ===== 课堂涌现候选（2026-12-20）：候选面板接在图卡下方 =====
   候选存在时本页不再把整页钉成一屏：图卡给确定高度，候选面板随文档流排在图卡下方、
   由页面自然滚动（与矮视口档同一思路）。无候选时这两段完全不生效，保持原「一屏图谱」。 */
@media (min-width: 721px) {
  .km--emergent { height: auto; }
  .km--emergent .km__main,
  .km--emergent .km__card,
  .km--emergent .km__card :deep(.mk-ge__card),
  .km--emergent .km__card :deep(.mk-ge__body),
  .km--emergent .km__card :deep(.mk-ge__canvas),
  .km--emergent .km__card :deep(.mk-graph-wrap) { flex: 0 0 auto; min-height: auto; }
  /* .km__card 是 row flex：.mk-ge 必须继续保持 flex:1 才吃满整卡宽（否则按内容缩成 640px） */
  .km--emergent .km__card :deep(.mk-ge) { flex: 1 1 auto; min-height: 0; }
  .km--emergent .km__card :deep(.mk-ge__body) { grid-template-rows: auto; }
  .km--emergent .km__card { margin-bottom: 0; }
  .km--emergent .km__card :deep(.mk-graph) { flex: 0 0 auto; height: min(560px, max(360px, calc(100dvh - 300px))); }
}
/* 候选层摘要条（A11）：标题 + 待验证徽章 + 条数 + 只读说明 + 展开/收起；虚线只表示未验证候选关系。 */
.km__emergent-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin-top: var(--mk-space-4);
  padding: 8px 12px;
  border: 1px dashed var(--line);
  border-radius: var(--wf-radius-lg);
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
.km__emergent-summary { display: inline-flex; align-items: center; gap: 6px; margin: 0; color: var(--ink); }
.km__emergent-summary strong { font-weight: 700; }
.km__emergent-pending { padding: 0 6px; border: 1px dashed var(--muted); border-radius: var(--wf-radius-xs); font-size: 11px; color: var(--muted); white-space: nowrap; }
.km__emergent-count { color: var(--muted); white-space: nowrap; }
.km__emergent-note { margin: 0; color: var(--muted); }
.km__emergent-toggle {
  margin-left: auto;
  padding: 2px 10px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-pill);
  background: var(--surface);
  color: var(--ink);
  font: inherit;
  cursor: pointer;
}
.km__emergent-toggle:focus-visible { outline: 2px solid var(--wf-border-focus, var(--line)); outline-offset: 2px; }
.km__emergent { margin-top: var(--mk-space-3); }
@media (max-width: 720px) {
  .km__emergent-bar { margin-top: var(--mk-space-3); padding: 8px 10px; }
  .km__emergent-toggle { margin-left: 0; }
  .km__emergent { margin-top: var(--mk-space-2); }
}
</style>
