<template>
  <header class="mk-pagehead">
    <div class="mk-pagehead__text">
      <h1 class="mk-pagehead__title" :title="hint || undefined">{{ title }}</h1>
      <p v-if="sub" class="mk-pagehead__sub">{{ sub }}</p>
    </div>
    <div v-if="$slots.actions" class="mk-pagehead__actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<script setup lang="ts">
/**
 * 管理端页头（newui/admin 原型 pagehead 形态）：页标题（h1）+ 一行口径副文 + 右侧动作区。
 * 与顶栏面包屑的分工：面包屑负责「我在哪」（寻路），页头负责「这页是什么 + 主操作」。
 * 状态条（mk-status）继续承载系统/加载状态时，页头只放标题与口径，不重复状态文案。
 * sub 只放**事实口径**（数据截至 / 最近活动等由数据算出的行），不写功能说明或使用引导：
 * 页名下方禁止出现解释文案（2026-11-12 用户走查「下方不允许出现解释文案」）。
 * 固定说明若确有必要，交给页签名、卡头 meta 或空态承担。
 * hint：挂在页名上的悬停口径（长口径不宜直接当可见副文时用，如 MemoryReview 的 scope 说明）。
 */
defineProps<{ title: string; sub?: string; hint?: string }>();
</script>

<style scoped>
.mk-pagehead {
  display: flex;
  /* 顶部对齐（2026-12-05）：原 flex-end 是「文字块底部 / 动作区底部」对齐，
     于是带副文（+20px）的页把页名往上顶 3px，不带副文的页页名压在 85、带副文的压在 82，
     换页时页名上下跳。改为顶部对齐后页名在所有页面同一 y，动作区也贴在页名基线上方。 */
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 2px 2px 0;
}
/* 标题块最小高度 = 动作区控件高度（2026-12-05）：页名行盒 25px，比 28px 的按钮/下拉矮 3px，
   于是「有动作区」的页头 30px、「没动作区」的 27px，换页时下方所有内容跟着跳 3px。
   给下沿而不是给 .mk-pagehead 加 min-height：后者在带副文的页会和文字块抢高度。
   取与动作区同一个表达式，2K/4K 抬档时上下沿仍然同步。 */
.mk-pagehead__text { min-width: 0; min-height: calc(var(--mk-ctrl-h) - 4px); }
.mk-pagehead__title {
  margin: 0;
  /* 页名 20px / 600（2026-12-03 四档排版）：比 KPI 大数字小一档、比正文大一档。
     原 24px / 700 与卡片标题、KPI 抢层级；page token 在 1440/1920 保持 20，
     只在 2560 / 3400 两档抬，避免同一页在 1080p 与 2K 上两种字级。 */
  font-size: var(--mk-admin-fs-page);
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--mk-ink);
  line-height: 1.25;
}
.mk-pagehead__sub {
  margin: 4px 0 0;
  font-size: var(--mk-admin-fs-aux);
  color: var(--mk-muted);
  max-width: 66ch;
}
.mk-pagehead__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
/* ===== 页头动作区等高（2026-12-05 用户「右上角的头部，都统一了吧」）=====
   动作区是「用户能点的东西」的队列，一排控件必须同高——否则页头高度随各页控件组合跳变。
   页头是**紧凑档**：比工具条（--mk-ctrl-h）矮一档，读作「页级操作」而非「表格工具」。
   基准 28px（工具条 32 减 4），并随 --mk-ctrl-h 同比抬（2560 → 36、3400 → 42），
   否则字号抬到 16px 后，28px 的框会把粗体按钮文字裁掉（2026-12-06 走查实测）。
   覆盖范围：MkSelect / MkPillSelect / 分段器 / mk-btn / 执行日志的自定义时间输入框。
   用 :deep 是因为这些是子组件内部节点，scoped 样式本来够不到。
   字级同步降到 micro：小号框里塞正文会显得上下挤。 */
.mk-pagehead__actions :deep(.mk-select__trigger),
.mk-pagehead__actions :deep(.mk-pill),
.mk-pagehead__actions :deep(.mk-scope),
.mk-pagehead__actions :deep(.mk-filter__input) {
  height: calc(var(--mk-ctrl-h) - 4px);
}
.mk-pagehead__actions :deep(.mk-select__trigger),
.mk-pagehead__actions :deep(.mk-pill),
.mk-pagehead__actions :deep(.mk-scope__item),
.mk-pagehead__actions :deep(.mk-filter__input) {
  font-size: var(--mk-fs-micro);
}
.mk-pagehead__actions :deep(.mk-btn) {
  height: calc(var(--mk-ctrl-h) - 4px);
}
/* 自定义时间那组的两个标签（「开始时间 / 结束时间」）是纯文字：同样按 28px 基线居中，
   否则 label 在 flex 里拉伸后输入框看着偏下。 */
.mk-pagehead__actions :deep(.mk-cell-sub) {
  line-height: 1.2;
}
/* 动作区里偶有文字注记（如「更新于 刚刚」）：按 28px 基线居中，不再把整行撑高。
   新页面请优先把它放 sub / hint —— 动作区只放可点的东西。 */
.mk-pagehead__actions :deep(> span) {
  align-self: center;
  line-height: calc(var(--mk-ctrl-h) - 4px);
}
</style>
