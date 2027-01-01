<template>
  <div class="uc v2-page">
    <V2Nav />

    <main class="uc__main">
      <!-- 页头分段器（原型 wf-seg 同构）。2026-11-06 走查：整宽四等分把 2 个字的 tab
           拉成 ~270px 宽的「巨型跑道」，改 fit-content 左对齐（36 高 / 8px 圆角）；
           2026-12-16 设计契约首批：外轨 12px、分段项 8px、高 36px；
           右侧插槽放页面级总计量（学习历史页的「累计 N 天 · N 次 · N 分钟」），
           同行排布不再单独占一行。 -->
      <div class="uc__segrow" :class="{ 'uc__segrow--narrow': narrowRail }">
        <nav class="uc__seg" aria-label="个人中心分区">
          <router-link
            v-for="t in tabs"
            :key="t.to"
            :to="t.to"
            class="uc__seg__btn"
            :class="{ 'uc__seg__btn--on': isActive(t) }"
            :aria-current="ariaCurrent(t)"
          >
            {{ t.label }}
          </router-link>
        </nav>
        <div v-if="$slots['seg-right']" class="uc__seg-right">
          <slot name="seg-right" />
        </div>
      </div>

      <!-- 分段器只覆盖四个能力页；深页（调用日志）保留可见标题与动作区。
           走查 2026-11-01 P20：深页不再点亮父段——此前的 owns 归属会让
           /user/agent-logs 高亮错停在「设置」上；激活判定改为与当前路由精确对应，
           深页的当前页由下面这个可见 h1 承担。 -->
      <div v-if="!onCapabilityTab" class="uc__deeptitle">
        <div class="uc__deeptitle-main">
          <h1>{{ title }}</h1>
          <p v-if="description">{{ description }}</p>
        </div>
        <div v-if="$slots.actions" class="uc__head-actions">
          <slot name="actions" />
        </div>
      </div>
      <h1 v-else class="uc__vh">{{ title }}</h1>

      <div class="uc__body">
        <slot />
      </div>
    </main>

    <V2Footer />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import V2Nav from '@/views/learner/V2Nav.vue'
import V2Footer from '@/views/learner/V2Footer.vue'

defineProps<{ title: string; description?: string }>()

const route = useRoute()

/* 2026-09-27 撤入口留能力：「API 接入」「调用日志」从学习者可见的 tab 栏撤下
   （面向开发者/排查的面板，全量库实测零使用；后端路由/网关分支/数据表全部保留，
   需要时直达 URL 仍可用）。未来做开发者/团队版再放出。 */
/* 激活判定与当前路由精确对应（走查 2026-11-01 P20）：此前是 startsWith 前缀匹配 +
   owns 归属（2026-10-08 #52 的口径），/user/agent-logs（调用日志）会点亮「设置」段
   ——高亮错停在上一站。现在每个 tab 只对准自己的路径段，深页（/user/agent-logs）
   四段全不选中，可见页名由 uc__deeptitle 的 h1 承担。 */
const tabs = [
  { to: '/user/account', label: '账户' },
  { to: '/user/achievements', label: '成就' },
  { to: '/user/learning-history', label: '学习历史' },
  { to: '/user/settings', label: '设置' }
]

function isActive(t: { to: string }) {
  return route.path === t.to
}

/* 当前页正好是该段自身路径 → 'page'；深页不点亮任何段 → 不出 aria-current */
function ariaCurrent(t: { to: string }): 'page' | undefined {
  return isActive(t) ? 'page' : undefined
}

const onCapabilityTab = computed(() => tabs.some((t) => route.path === t.to))

/* ACC-06（2560 版心错位）：账户 / 设置两页的正文是 760px 窄列居中（Profile / Settings），
   分段器若仍贴内容区最左缘（x=508）会与卡片左缘（x=900）错开近 400px。
   这两页给 segrow 同一 760 轨居中，分段器左缘 = 正文左缘；成就 / 学习历史保持整幅左对齐不变。 */
const narrowRail = computed(() => route.path === '/user/account' || route.path === '/user/settings')
</script>

<style scoped>
.uc {
  /* .v2-page 在宽屏有 zoom；100vh 会被一起放大，个人中心页凭空多出滚动。flex:1 已是兜底 */
  min-height: calc(100vh / var(--vp-zoom, 1));
  display: flex;
  flex-direction: column;
  background: var(--canvas);
  color: var(--ink);
}

.uc.v2-page > main.uc__main {
  flex: 1;
  /* 与全站标准看板同一档（2026-11-07 全站巡检 准则1 + DPI 缩放专项）：
     此前 1080 封顶、1680 才拓 1360，1536×864（1080p 开 125%）下只占 70%，
     1280 下 84%。改成连续档：笔记本用满 92vw，大屏封顶 --vp-container
     （1360 基准；≥2000 抬 1520、≥2800 抬 1680。定义在 v2.css，全局加载，
     本页不重复写数字——上限只改一处）。 */
  width: min(92vw, var(--vp-container));
  margin: 0 auto;
  /* 2026-11-24 全站对齐：与学习台/路径/图谱/状态同一条内容轨（28px 内衬）。
     此前只有宽度相同、没有内衬，个人中心四页的卡比其余页面宽 28px/侧。 */
  padding: 22px 28px 40px;
  display: grid;
  gap: var(--wf-space-4);
  align-content: start;
}

/* ===== 页头分段器：与内容区左缘对齐（2026-12-05 C 端走查改口径） =====
   两个口径都记录在这里，别再互相翻烧饼：
   - 2026-11-08：居中，理由是「顶部 5 个主导航水平居中，上下两条轴要重合」；
   - 2026-12-05：改左对齐。理由是跨页基准——学习台 / 知识图谱 / 学习状态三页的标题
     全部贴内容区左缘，只有个人中心这组 tab 飘在正中，切页时对齐基准跳一次；
     页内内容（卡片、表单）也都是左对齐，tab 跟着内容走更稳。
   seg-right 插槽存在时仍靠右（学习历史页的总计量），此时整行 space-between。 */
.uc__segrow {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--wf-space-4);
  flex-wrap: wrap;
}
.uc__segrow:has(.uc__seg-right) { justify-content: space-between; }
.uc__segrow--narrow {
  width: 100%;
  max-width: 760px;
  margin-inline: auto;
}
.uc__seg {
  display: inline-grid;
  grid-template-columns: repeat(4, minmax(0, auto));
  gap: 3px;
  padding: 3px;
  background: color-mix(in srgb, var(--line) 45%, transparent);
  /* 2026-12-16 设计契约首批：紧凑分段器外轨 12px（--wf-radius-lg），不再 8px */
  border-radius: var(--wf-radius-lg);
}

.uc__seg__btn {
  min-height: 36px;
  padding: 6px 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* 2026-12-16 设计契约首批：分段项 8px（--wf-radius-md）；padding/字号/36px 高保持不变 */
  border-radius: var(--wf-radius-md);
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted);
  text-decoration: none;
  transition: background 0.15s ease, color 0.15s ease;
}
.uc__seg-right {
  display: flex;
  align-items: baseline;
  gap: 14px;
  flex-wrap: wrap;
  margin-left: auto;
  min-width: 0;
}

.uc__seg__btn:hover { color: var(--ink); }
.uc__seg__btn--on {
  background: var(--surface);
  color: var(--blue-deep);
  box-shadow: var(--shadow-sm);
}
.uc__seg__btn:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }

/* 深页（设置/调用日志）标题行：分段器不覆盖时保留可见 h1 */
.uc__deeptitle {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--wf-space-3) var(--wf-space-4);
  flex-wrap: wrap;
}
.uc__deeptitle-main {
  min-width: 0;
}
.uc__deeptitle h1 {
  margin: 4px 0 0;
  font-size: calc(20px * var(--mk-fs-scale));
  letter-spacing: -0.01em;
  line-height: 1.2;
}
.uc__deeptitle p {
  margin: 4px 0 0;
  max-width: 48em;
  font-size: calc(14px * var(--mk-fs-scale));
  line-height: 1.7;
  color: var(--muted);
}
.uc__head-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: flex-end;
}

/* 能力页 h1 仅供读屏/文档结构（视觉位置由分段器承担） */
.uc__vh {
  position: absolute;
  width: 1px; height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.uc__body {
  display: grid;
  gap: var(--wf-space-4);
  min-width: 0;
}

/* 统一实色卡：覆盖所有用户中心卡片类（含玻璃卡），对齐 v2 16px 实色语言 */
.uc__body :deep(.glass-card),
.uc__body :deep(.profile-card),
.uc__body :deep(.uc-card),
.uc__body :deep(.settings-card),
.uc__body :deep(.agent-model-panel),
.uc__body :deep(.__panel),
.uc__body :deep(.__intro),
.uc__body :deep(.agent-table-panel),
.uc__body :deep(.skills-table-panel),
.uc__body :deep(.logs-list) {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-overlay);
  /* 批次 D「卡片 0 阴影」+ 2026-12-16 1.2 一致性：用户中心面板统一平面 0 阴影 */
  box-shadow: none;
  backdrop-filter: none;
}

.uc__body :deep(.btn-primary) {
  border: 0 !important;
  /* 批次 D（2026-10-02）：12px 圆角（档外）→ --wf-radius-control(8px)；
     135deg 渐变底 + rgba(52,120,246,.22) 彩色光晕 → 纯色友好蓝、无投影。
     规范：「主操作为纯色友好蓝 #2f6ae0，不再使用渐变」「禁止彩色光晕」。
     这层用 :deep + !important 覆写外部 .btn-primary（来自 uc.css），
     两侧现在指向同一套规范值，不再各写一套。 */
  border-radius: var(--wf-radius-control) !important;
  background: var(--wf-color-primary) !important;
  font-weight: 700;
}

/* 扩展覆盖：design-system 的 .btn 系（999px）收敛到控件档 8px（2026-12-16 设计契约首批；原 12px） */
.uc__body :deep(.btn),
.uc__body :deep(.btn--primary),
.uc__body :deep(.btn--ghost) {
  border-radius: var(--wf-radius-md) !important;
}

@media (max-width: 1100px) {
  .uc.v2-page > main.uc__main {
    /* 2026-11-24 全站对齐：与路径/状态同一条轨——宽度吃满、14px 内衬。
       原「宽度减 28 + 无内衬」在 390 下同样落在 14px，但 901–1100 平板档
       比邻页宽 14px/侧（1024 实测 41 vs 55）。 */
    width: 100%;
    /* 底部留白 84→12：v2.css 的 .v2-page 已在根部预留 tabbar 高 + safe-area，
       这里再垫 84px 会叠出 ~156px 空白（2026-09-25 移动端框架审查） */
    padding: 14px 14px 12px;
    gap: var(--wf-space-3);
  }

  .uc__head-actions {
    width: 100%;
    justify-content: stretch;
    gap: var(--wf-space-2);
  }

  /* 页头动作（调用日志的「导出 JSON / 导出 CSV / 复制排查信息」）：390 下原本
     折成三行占 124px，收紧字号与内边距后 390/320 都能排成一行（38px）。
     用 flex: 0 0 auto 让它放不下时整体换行，而不是把按钮压扁 */
  .uc__head-actions .uc-btn {
    flex: 0 0 auto;
    padding: 8px 10px;
    font-size: calc(12px * var(--mk-fs-scale));
    white-space: nowrap;
  }

  /* 移动端页标题：22 → 20 → 18（2026-09-24 两轮反馈，与各页 hero 标题同步收） */
  .uc__deeptitle h1 {
    margin-bottom: 4px;
    font-size: calc(18px * var(--mk-fs-scale));
  }

  .uc__deeptitle p {
    font-size: calc(13px * var(--mk-fs-scale));
    line-height: 1.55;
  }

  /* 分段器窄屏：fit-content 本身就放得下 4 个 2 字 tab（~270px），内衬收一档即可 */
  .uc__seg__btn {
    min-height: 36px;
    padding: 0 14px;
    font-size: calc(12.5px * var(--mk-fs-scale));
  }

  .uc__seg-right {
    width: 100%;
    margin-left: 0;
  }
}
</style>
