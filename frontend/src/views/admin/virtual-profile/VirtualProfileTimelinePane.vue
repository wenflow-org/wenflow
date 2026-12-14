<template>
  <section class="mk-card">
    <div class="mk-card__head">
      <h3 class="mk-card__title">模拟日程</h3>
      <!-- 计数只在有会话时出：0 个会话时下面已有空态说明，徽章再报一次 0 是重复 -->
      <span v-if="vp.timelineSessionOptions.length" class="mk-badge mk-badge--muted">{{ vp.timelineSessionOptions.length }} 次运行</span>
      <!-- 2026-10-21：选运行从「整行 label + 全宽下拉」收进卡头右组（用户走查「标的地方重新做一下」）。
           只有一次运行时不出下拉，直接把那次的标签写成 meta（下拉里只有一个选项没有意义）。 -->
      <div v-if="vp.timelineSessionOptions.length" class="mk-card__head-right">
        <span v-if="vp.timelineSessionOptions.length > 1" class="vp-timeline__select">
          <MkSelect
            v-model="vp.timelineSessionId"
            :options="vp.timelineSelectOptions"
            aria-label="选择要看的运行"
            title="切换运行：日程按会话分别记录，换一条就是另一份日程"
            size="sm"
            block
          />
        </span>
        <span v-else class="mk-card__meta" :title="vp.timelineSessionOptions[0].label">{{ vp.timelineSessionOptions[0].shortLabel }}</span>
      </div>
    </div>
    <template v-if="!vp.timelineSessionOptions.length">
      <!-- 空态统一 + 补动作入口（2026-12-05 走查 P1）：原先这里只有一句贴左裸字
         「还没有运行记录」，缩成一条极扁横条。
         模拟日程的前提就是「有一次运行」，所以空态直接给出本页标准动作「发起实验」，
         整块 Tab 不再沦为没有出路的空白占位条。 -->
      <MkEmptyState
        title="还没有运行记录"
        description="模拟日程会按天展开一次运行的实验时钟与行为节律。先发起实验，跑起来后再回来看日程。"
      >
        <button
          type="button"
          class="mk-btn mk-btn--sm"
          @click="vp.openLaunch()"
        >发起实验</button>
      </MkEmptyState>
    </template>
    <template v-else>
      <!-- 2026-11-29 正文降噪：日程读数与调用消耗的说明改由各控件 title 承担，
           时间线前不再常驻一段读法。 -->
      <!-- 2026-11-09：取消 readonly——这里原来是全站唯一的使用点却传了只读，
           使后端已有的推进/推进并上课/自动推进/重置全部没有 UI 入口（跨日链路不可达）。
           @changed 用于推进后立刻重载详情，让画像/指标反映新的模拟日。 -->
      <DayTimeline
        v-if="vp.timelineSessionId"
        :session-id="vp.timelineSessionId"
        :from="0"
        :to="29"
        @changed="vp.onTimelineChanged()"
      />
    </template>
  </section>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「模拟日程」页签 pane——按会话切换运行、空态动作入口、日期模拟时间线宿主。
 * 会话下拉选项由 useVirtualProfileSessions 派生、推进后回刷由详情组合式函数负责，
 * 两者随控制器传入；DOM 结构与 class 与拆分前逐字一致（样式随区块一并迁入）。
 */
import { reactive, type ComputedRef, type Ref } from 'vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import DayTimeline from '../DayTimeline.vue'

export interface TimelinePaneController {
  timelineSessionId: Ref<string>
  timelineSessionOptions: ComputedRef<Array<{ sessionId: string; label: string; shortLabel: string }>>
  timelineSelectOptions: ComputedRef<Array<{ value: string; label: string }>>
  /** 页面级「发起实验」（主 SFC 持有启动抽屉的模板 ref） */
  openLaunch: () => void
  /** 日期模拟推进/重置后回刷详情 */
  onTimelineChanged: () => void
}

const props = defineProps<{ vp: TimelinePaneController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)
</script>

<style scoped>
/* 学习日程卡头的运行下拉：卡头右组里的紧凑选择器，不铺满整行 */
.vp-timeline__select { display: inline-flex; width: 300px; max-width: 100%; }
</style>
