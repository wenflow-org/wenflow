<template>
  <div
    class="ld-tabpage"
    :class="{ 'ld-tabpage--emergent': graphEmergentCandidates.length > 0 }"
    id="ld-panel-graph"
    role="tabpanel"
    aria-labelledby="ld-tab-graph"
  >
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">知识图谱</h3>
        <span v-if="graphMeta" class="mk-card__meta" :title="graphCountTitle">
          <template v-if="graphMeta.truncated">{{ GRAPH_TRUNCATED_NOTE }} {{ graphMeta.totalConcepts }} 个 · </template>
          {{ scopeNote.label }} · {{ graphEnteredCount }} 个已进入教学<template v-if="graphOnlyCount"> · 另 {{ graphOnlyCount }} 个未进入教学</template>
        </span>
      </div>
      <MkGraphExplorer
        :nodes="graphViewNodes"
        :edges="graphEdges"
        :paths="graphMeta?.paths ?? []"
        :path-id="scopePathId || null"
        :show-path-rail="false"
        :default-hide-isolated="false"
        :default-side-open="false"
        :theme="graphTheme"
        :loading="graphLoading"
        :error="graphError"
        height="100%"
        :concept-facts="conceptFacts"
        empty-hint="这位学习者还没有概念图数据，路径生成后会自动补齐前置依赖并生成图谱。"
      >
        <template #empty="{ hint }">
          <MkEmptyState title="图谱还是空的" :description="hint" />
        </template>
        <template #error="{ message }">
          <MkEmptyState tone="error" title="图谱加载失败" :description="message" />
        </template>
      </MkGraphExplorer>
    </section>

    <!-- 课堂涌现候选（只读线索层）：主图之外的候选节点，独立成卡接在图谱卡下方；
         无候选时组件自身 v-if 不渲染，页面保持原「一屏图谱」布局。 -->
    <EmergentCandidatesPanel
      v-if="graphEmergentCandidates.length"
      :candidates="graphEmergentCandidates"
      audience="admin"
      :theme="graphTheme"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * 学习者详情「图谱」页签（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 * 画布 / 缩放 / 标签行宽等读数口径全部留在 MkGraphExplorer 内部，本宿主只传数据与高度链。
 */
import MkGraphExplorer from '@/components/mk/MkGraphExplorer.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import EmergentCandidatesPanel from '@/components/mk/EmergentCandidatesPanel.vue'
import type { EmergentCandidate } from '@/components/mk/EmergentCandidatesPanel.vue'
import type { MkGraphConceptFacts, MkGraphEdge, MkGraphNode } from '@/components/mk/MkGraph.vue'
import { GRAPH_TRUNCATED_NOTE } from '@/composables/admin/learnerDetailShared'

withDefaults(defineProps<{
  graphMeta: { nodeCount: number; edgeCount: number; totalConcepts: number; truncated: boolean; paths: Array<{ id: string; title: string | null }> } | null
  graphCountTitle: string
  scopeNote: { label: string; title: string }
  graphEnteredCount: number
  graphOnlyCount: number
  graphViewNodes: MkGraphNode[]
  graphEdges: MkGraphEdge[]
  scopePathId: string
  graphTheme: 'light' | 'dark'
  graphLoading: boolean
  graphError: string
  conceptFacts: Record<string, MkGraphConceptFacts>
  /** 课堂涌现候选（data.emergentCandidates）：可选 prop，老宿主/存量测试不传时按空数组；
   *  候选存在时主图可能为空，但 panel 仍单独渲染在图谱卡下方。 */
  graphEmergentCandidates?: EmergentCandidate[]
}>(), {
  graphEmergentCandidates: () => [],
})
</script>

<style scoped>
/* 图谱画布高度（2026-10-11 走查：固定 560px 在 4K 下卡下方留大块空 → 视口锚定；
   zoom 档 ÷zoom 换算：壳内 100vh 会被 zoom 等比放大，且页头/hero/
   页签/卡头这些 chrome 同被放大，故常数随 zoom 抬升（4K 实测 420 档溢出 141px）；
   再统一留 ~29px 页底呼吸，与页侧边距同档。证据页两栏已不再锚定视口高（P2-5），
   仍吃这套换算的只剩本画布） */
/* 卡体 padding 由页面自管（mk-card 本体无 padding，mk-card__head 自带 12px 16px）：
   此前漏给 mk-ge 体补边距——统计行/底注/图例 1px 贴卡缘，与卡头 16px 缩进同卡错位
   （4K zoom 放大后尤其扎眼）。横向对齐卡头 16px；画布随体内缩，节点不再顶到卡框。
   下方三档高度常数含这笔 12+14 竖向 padding（466/546/616 = 贴边修正 440/520/590 +26） */
#ld-panel-graph .mk-ge { padding: 12px 16px 14px; }
#ld-panel-graph {
  /* 2026-11-29：大屏走 flex + height="100%"（与学习端同一套自适应链）；
     这个常数只给矮窗/窄屏兜底，避免 100% 在没有确定父高时塌成 0。 */
  --ld-graph-h: calc(100vh - 512px);
}
@media (max-width: 899px), (max-height: 639px) {
  #ld-panel-graph :deep(.mk-graph) { height: max(320px, var(--ld-graph-h)) !important; }
  #ld-panel-graph :deep(.mk-ge__skel-graph) { height: max(320px, var(--ld-graph-h)) !important; }
}
/* 2800/3600 两档 ÷zoom 覆写已删（2026-11-10）：一屏改由 flex 接管后，按固定高度走的分支
   只会落在「<900 宽或 <640 高」的矮窗上，而这两个断点必然同时满足 min-width:900 /
   min-height:640 —— 那两档永远不会生效，留着只会让人以为 4K 还靠常数。 */
/* 候选面板存在时，LearnerDetail 不再挂 ld--fit（一屏 flex），本页回到自然流：
   这里给没有确定父高的画布补回像素高度，页面滚动露出下方候选面板。
   无候选时（ld--fit 生效）本段不命中，原一屏布局零改动。 */
@media (min-width: 900px) and (min-height: 640px) {
  .ld-tabpage--emergent :deep(.mk-graph),
  .ld-tabpage--emergent :deep(.mk-ge__skel-graph) {
    height: max(340px, var(--ld-graph-h)) !important;
  }
}
</style>
