<template>
  <nav class="cp-learn-tree" :aria-label="label">
    <div v-for="group in groups" :key="group.milestone" class="cp-learn-tree__group">
      <div class="cp-learn-tree__ms">
        <span class="cp-learn-tree__ms-text" :title="group.milestone">{{ group.milestone }}</span>
        <span class="cp-learn-tree__ms-count">{{ group.doneCount }}/{{ group.lessons.length }}</span>
      </div>
      <button
        v-for="l in group.lessons"
        :key="l.taskId"
        type="button"
        class="cp-learn-tree__lesson"
        :class="{
          'cp-wrapup-lessons__item': variant === 'wrapup',
          'is-active': activeTaskId === l.taskId,
          [`is-${l.state}`]: true,
          'is-summary': variant === 'wrapup' && l.hasSummary,
          'is-unavailable': variant === 'wrapup' && !l.hasSummary,
        }"
        :disabled="isDisabled(l)"
        :aria-pressed="variant === 'wrapup' ? activeTaskId === l.taskId : undefined"
        :title="titleOf(l)"
        @click="emit('select', l.taskId)"
      >
        <!-- 学完 / 未学完都不再挂对勾：左列是等宽课次序号（01–10），与路径页 1.1 同一套语法；
             完成态只靠静默中性色，选中态只靠左侧 2px 蓝条 + 极淡蓝底。 -->
        <span class="cp-learn-tree__num" aria-hidden="true">{{ String(numberOf(l.taskId)).padStart(2, '0') }}</span>
        <span class="cp-learn-tree__title">{{ l.title }}</span>
        <!-- 建议标记（2026-12-05 归位）：这节课后产出过路径调整建议。
             外壳「教学会话」列表的 `有建议` 列看得见这件事，点进详情页左侧却毫无标记——
             读者看不出是哪一节产出的。这里补一枚极克制的小点 + `建议` 二字：
             用琥珀是因为它属于「你可以看一眼」而非「出事了」，与全站告警色不同档。
             悬停给完整类型与处理状态（不占宽度）。 -->
        <span
          v-if="l.hasAdvisory"
          class="cp-learn-tree__adv"
          :class="`cp-learn-tree__adv--${l.advisoryStatus}`"
          :title="advisoryTitleOf(l)"
          aria-label="本课后有路径调整建议"
        ><i class="cp-learn-tree__adv-dot" aria-hidden="true"></i>建议</span>
      </button>
    </div>
  </nav>
</template>

<script setup lang="ts">
/**
 * 座舱「学习 / 总结」两页共用的课次目录（2026-12-03 收口）。
 *
 * 两页此前各写一份同构导航，却一套绿字 + 对勾、一套灰字 + 对勾；现在共用本组件：
 * 序号等宽、完成态静默、选中态唯一的蓝色指示条。业务差异（可点条件 / title /
 * 是否总结变体）由父级函数注入，组件不判断业务状态。
 */
import type { LearnLesson } from './cockpitLessons'

defineProps<{
  groups: Array<{ milestone: string; doneCount: number; lessons: LearnLesson[] }>
  activeTaskId?: string | null
  label: string
  variant?: 'learn' | 'wrapup'
  numberOf: (taskId: string) => number
  isDisabled: (lesson: LearnLesson) => boolean
  titleOf: (lesson: LearnLesson) => string
}>()

const emit = defineEmits<{ select: [taskId: string] }>()

/** 建议标记的悬停说明（2026-12-05）：说清「什么时候给的」「现在什么状态」。
 *  文案与 SessionCockpit 的 ADVISORY_STATUS_TEXT 同源口径，但组件不引父页常量
 *  （本组件被学习/总结两页共用，不该反向依赖父页状态字典），这里只写最小可读集合。 */
const ADV_TITLE: Record<LearnLesson['advisoryStatus'], string> = {
  pending: '待确认',
  adopted: '已采纳并调整路径',
  adopt_pending: '已确认，待重排',
  dismissed: '学习者保持原计划',
}
function advisoryTitleOf(l: LearnLesson): string {
  const at = l.advisoryAt ? new Date(l.advisoryAt) : null
  const when = at && !Number.isNaN(at.getTime())
    ? `（${at.getMonth() + 1}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}）`
    : ''
  return `本课后评估产出路径调整建议${when} · ${ADV_TITLE[l.advisoryStatus] || '待确认'}`
}
</script>

<style scoped>
.cp-learn-tree {
  border-right: 1px solid var(--mk-line);
  padding: 6px 0;
  /* 2026-12-05 走查：这里原先是「max-height: 68vh + overflow-y: auto + overscroll-behavior: contain」
     的内滚盒——课次栏在自己那 240px 里滚，滚到底也不把滚动链交给页面（contain）；而目录高度
     恰好等于内容高度时自身没有可滚区间，鼠标停在这里滚轮等于完全失效。
     改为吸顶 + 仅超出视口时自身滚动，并取消滚动隔离：滚到底自然带动整页。
     阈值与父页 sticky 规则同一条口径（top:16px / 100vh-96px）。 */
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}
.cp-learn-tree__group {
  padding: 0;
}
.cp-learn-tree__group + .cp-learn-tree__group {
  border-top: 1px solid var(--mk-line);
}
.cp-learn-tree__ms {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px 6px;
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--mk-ink);
  background: transparent;
  letter-spacing: 0.02em;
  /* L-07 二次优化（2027-01-01）：阶段组头与计数顶端对齐（组头可换行） */
  align-items: flex-start;
}
/* L-07 二次优化（2027-01-01）：阶段组头原先单行省略——1920/1440 下「逐项核对会议纪要与周报的
   行动项…」被截成半句，只修了课次标题。改为最多 3 行完整换行，层级（micro / 800 / 计数右上）不变。 */
.cp-learn-tree__ms-text {
  flex: 1;
  min-width: 0;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.45;
  margin-right: 6px;
}
.cp-learn-tree__ms-count {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--mk-surface);
  padding: 1px 6px;
  border-radius: var(--wf-radius-xs);
  line-height: 1.45;
}
.cp-learn-tree__lesson {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 7px 12px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  cursor: pointer;
  text-align: left;
  transition: background 0.1s ease, color 0.1s ease;
  border-left: 2px solid transparent;
}
.cp-learn-tree__lesson:hover:not(:disabled) { background: var(--mk-hover-surface); color: var(--mk-ink); }
/* 禁用课次仍要能读出课名：不压 opacity（.45 → 1.95:1），降到 faint（5.07:1）。 */
.cp-learn-tree__lesson:disabled { color: var(--mk-faint); cursor: default; }
.cp-learn-tree__lesson.is-active {
  background: var(--mk-blue-bg);
  color: var(--mk-blue-text);
  border-left-color: var(--mk-blue);
  font-weight: 600;
}
/* 完成态不抢色：统一中性灰，只由序号/标题本身表达「这一课存在」 */
.cp-learn-tree__lesson.is-done { color: var(--mk-muted); }
.cp-learn-tree__lesson.is-active.is-done { color: var(--mk-blue-text); }
.cp-learn-tree__num {
  flex: none;
  min-width: 20px;
  line-height: 1.45;
  font-family: var(--mk-mono);
  font-size: var(--mk-fs-micro);
  font-weight: 400;
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.cp-learn-tree__lesson.is-active .cp-learn-tree__num { color: var(--mk-blue-text); }
/* L-07（2027-01-01）：课次标题原先单行省略，1920 下 01/02/03 三条全截成残句、难以区分。
   改为最多 3 行换行（序号已在左，标题整句可读）；390/≤900 仍单列。 */
.cp-learn-tree__title { flex: 1 1 auto; min-width: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; white-space: normal; overflow-wrap: anywhere; line-height: 1.45; }
/* 建议标记（2026-12-05）：琥珀小点 + 弱字，贴在课名右缘。
   它必须比课名弱、比序号略强——读者扫一列找「哪节有建议」时能一眼命中，
   但读正文时不会反复拽走注意力。已处理（adopted/dismissed）的再压一档，只用灰点。 */
.cp-learn-tree__adv {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  margin-left: auto;
  padding-left: 6px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-amber);
  white-space: nowrap;
}
.cp-learn-tree__adv-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--mk-amber);
}
/* 已定论的建议（采纳 / 保持原计划）不再用琥珀催人看：退成灰点 + 灰字 */
.cp-learn-tree__adv--adopted,
.cp-learn-tree__adv--dismissed { color: var(--mk-faint); }
.cp-learn-tree__adv--adopted .cp-learn-tree__adv-dot,
.cp-learn-tree__adv--dismissed .cp-learn-tree__adv-dot { background: var(--mk-faint); }

/* 总结页变体：可选课与不可选课的差别只留字色档（faint），不再用 opacity 压暗课名 */
.cp-wrapup-tree .cp-learn-tree__lesson.is-unavailable { color: var(--mk-faint); cursor: default; }
.cp-wrapup-tree .cp-learn-tree__lesson.is-summary:not(.is-active) { color: var(--mk-muted); }

/* 座舱填充模式：目录吃掉列高，自己滚 */
:global(.cp.mk-page--fill) .cp-learn-tree { max-height: none; height: 100%; }

@media (max-width: 900px) {
  .cp-learn-tree {
    border-right: none;
    border-bottom: 1px solid var(--mk-line);
    max-height: 200px;
  }
  .cp-wrapup-tree { max-height: 240px; }
}
</style>
