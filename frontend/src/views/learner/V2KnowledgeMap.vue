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

<style scoped src="/src/views/learner/V2KnowledgeMap.css"></style>
