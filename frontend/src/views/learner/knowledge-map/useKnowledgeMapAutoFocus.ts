/**
 * 知识图谱首屏聚焦策略（2027-01-01 C 端体验审查 HOME-01/06 抽取）。
 *
 * 背景：手机画布只有 ~340–440px 宽，聚合图（百余概念）挤成点线、不可读；桌面画布足够展开
 * 全景。故：
 *  - 桌面/平板：默认就是「全部路径」聚合图（页面原定口径），不再按节点数自动收窄到某条路径；
 *  - 窄屏（≤720px）：聚合图过大时先聚焦到一条**在学**路径（优先有未完成练习锚点、节点最多），
 *    并给出可读说明 + 「查看全部路径（N 个概念）」出口；归档路径已由后端从候选里剔除；
 *  - 窄屏用户主动切回「全部路径」时给出「全景仅显示分布」的说明，避免被当成空白/故障。
 * 收窄判据仍是画布实际会画出的节点数（有边 + 有掌握度读数的孤立点，与 MkGraph.visibleNodes 同口径）。
 */
import { computed, ref, type Ref } from 'vue'
import type { MkGraphEdge, MkGraphNode } from '@/components/mk/MkGraph.vue'
import { hasMasterySignal } from '@/utils/graphSemantics'

export const AUTO_NARROW_CONNECTED_NODES = 24

export interface AutoFocusNotice {
  total: number
}

export function connectedDrawnCount(ns: MkGraphNode[], es: MkGraphEdge[]): number {
  const used = new Set<string>()
  for (const e of es) { used.add(e.fromConceptId); used.add(e.toConceptId) }
  const drawn = ns.filter((n) => used.has(n.id) || hasMasterySignal(n))
  return (drawn.length > 0 ? drawn : ns).length
}

/** 窄屏自动聚焦目标：有未完成练习锚点的在学路径里节点最多者；否则节点最多者；再否则第一条。 */
export function pickFocusPathId(
  paths: Array<{ id: string; title: string | null }>,
  nodes: MkGraphNode[],
): string | null {
  if (!paths.length) return null
  const counts = new Map<string, number>()
  const practiceCounts = new Map<string, number>()
  for (const node of nodes) {
    if (node.practice?.pathId) {
      counts.set(node.practice.pathId, (counts.get(node.practice.pathId) ?? 0) + 1)
      if (node.practice.taskStatus !== 'completed') {
        practiceCounts.set(node.practice.pathId, (practiceCounts.get(node.practice.pathId) ?? 0) + 1)
      }
    }
  }
  const known = new Set(paths.map((p) => p.id))
  const rank = (usePractice: boolean) => [...paths]
    .sort((a, b) => {
      const ca = usePractice ? (practiceCounts.get(a.id) ?? 0) : (counts.get(a.id) ?? 0)
      const cb = usePractice ? (practiceCounts.get(b.id) ?? 0) : (counts.get(b.id) ?? 0)
      return cb - ca
    })
    .find((p) => (usePractice ? (practiceCounts.get(p.id) ?? 0) : (counts.get(p.id) ?? 0)) > 0)
  return rank(true)?.id ?? rank(false)?.id ?? (known.has(paths[0].id) ? paths[0].id : null)
}

/** matchMedia 窄屏判定（≤720px，与 MkGraph 窄屏档 / V2KnowledgeMap 画布档同断点）。 */
export function isNarrowViewport(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(max-width: 720px)').matches
}

export function useKnowledgeMapAutoFocus(options: {
  paths: Ref<Array<{ id: string; title: string | null }>>
  nodes: Ref<MkGraphNode[]>
  edges: Ref<MkGraphEdge[]>
  pathId: Ref<string | null>
  totalConcepts: Ref<number | null>
  applyPath: (id: string) => Promise<void>
  /** 窄屏判定（默认走 matchMedia；单测可注入） */
  narrow?: () => boolean
}) {
  const narrow = options.narrow ?? isNarrowViewport
  const notice = ref<AutoFocusNotice | null>(null)
  const narrowViewport = ref(false)
  function syncNarrowViewport() { narrowViewport.value = narrow() }
  function clearNotice() { notice.value = null }

  /** 窄屏 + 当前看「全部路径」+ 聚合图超过收窄阈值：提示全景只显示节点分布。 */
  const narrowDenseAll = computed(() => narrowViewport.value
    && options.pathId.value === null
    && connectedDrawnCount(options.nodes.value, options.edges.value) > AUTO_NARROW_CONNECTED_NODES)

  async function maybeAutoFocus() {
    syncNarrowViewport()
    if (!narrowViewport.value) return
    if (options.paths.value.length < 2) return
    if (connectedDrawnCount(options.nodes.value, options.edges.value) <= AUTO_NARROW_CONNECTED_NODES) return
    const focusId = pickFocusPathId(options.paths.value, options.nodes.value)
    if (!focusId) return
    const total = options.totalConcepts.value ?? options.nodes.value.length
    await options.applyPath(focusId)
    notice.value = { total }
  }

  return { notice, narrowViewport, narrowDenseAll, syncNarrowViewport, clearNotice, maybeAutoFocus }
}
