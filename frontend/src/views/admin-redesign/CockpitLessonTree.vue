<template>
  <nav class="cp-learn-tree" :aria-label="label">
    <div v-for="group in groups" :key="group.milestone" class="cp-learn-tree__group">
      <div class="cp-learn-tree__ms">
        <span class="cp-learn-tree__ms-text">{{ group.milestone }}</span>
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
}
.cp-learn-tree__ms-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  border-radius: var(--mk-radius-xs);
}
.cp-learn-tree__lesson {
  display: flex;
  align-items: center;
  gap: 8px;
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
.cp-learn-tree__lesson:disabled { opacity: 0.45; cursor: default; }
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
  font-family: var(--mk-mono);
  font-size: var(--mk-fs-micro);
  font-weight: 500;
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.cp-learn-tree__lesson.is-active .cp-learn-tree__num { color: var(--mk-blue-text); }
.cp-learn-tree__title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 总结页变体：可选课与不可选课的差别只留透明度，不再另起一套颜色 */
.cp-wrapup-tree .cp-learn-tree__lesson.is-unavailable { opacity: 0.42; cursor: default; }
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
