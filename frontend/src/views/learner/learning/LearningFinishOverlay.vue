<template>
  <!-- 完成浮层：2026-12-19 降噪重设计——先给结论与一个主操作；统计/契约并成一行次要事实，
       倒计时与「留在此页」收为页脚，避免同屏出现多段说明 + 三枚同权按钮。 -->
  <Transition name="finish-pop">
    <div v-if="completed" class="finish">
      <div class="finish__card">
        <span class="finish__ring">
          <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
        </span>
        <h2>{{ finishHeading }}</h2>
        <p v-if="finishAction === 'end_only'" class="finish__notcounted">
          本次不计入完成
        </p>
        <p class="finish__lede">{{ summaryText }}</p>
        <div v-if="hasFacts" class="finish__facts">
          <div v-if="durationStat" class="finish__stats">
            <span><b>{{ durationStat.value }}</b>{{ durationStat.label }}</span>
          </div>
          <!-- 课堂契约报告：保留「本课重点（覆盖）/独立证据」核心两项，其余长尾说明放学习反馈，减少浮层噪点。
               2026-12-20 P2：contractCoveredCount 是 coveredKcs 计数，只能叫「覆盖」，不得再冒充「独立完成」；
               独立证据另由 independentProgressLabel 按 independentCount/requiredIndependent 单列。 -->
          <p v-if="lessonContract && contractCoreKcs.length" class="finish__contract">
            本课重点：已覆盖 {{ contractCoveredCount }}/{{ contractCoreKcs.length }}
            <template v-if="lessonReport"> · 独立证据：{{ independentProgressLabel }}</template>
            <template v-if="lessonReport?.overloadDowngraded"> · 已按负荷保护放宽完成要求</template>
            <template v-if="contractParkingLot.length"> · 课后待探索 {{ contractParkingLot.length }} 个问题</template>
          </p>
        </div>
        <!-- 结课卡点名待自测的要点（仅强考核/备考模式展示） -->
        <p v-if="!isDialoguePhase && lessonPhase?.gapKcs?.length" class="finish__gaps">
          待自测：{{ lessonPhase.gapKcs.join('、') }}
        </p>
        <div class="finish__actions">
          <span v-if="evaluationUrl" class="btn-primary finish__primary" role="button" tabindex="0" @click="emit('go-evaluation')" @keydown.enter="emit('go-evaluation')" @keydown.space.prevent="emit('go-evaluation')">查看学习反馈</span>
          <span :class="evaluationUrl ? 'btn-ghost' : 'btn-primary'" role="button" tabindex="0" @click="emit('back')" @keydown.enter="emit('back')" @keydown.space.prevent="emit('back')">回到路径详情</span>
          <span v-if="!isReviewMode && !extensionMode" class="finish__link" role="button" tabindex="0" @click="emit('start-extension')" @keydown.enter="emit('start-extension')" @keydown.space.prevent="emit('start-extension')">延伸学习</span>
        </div>
        <!-- 手动结算成功后自动进入反馈；保留倒计时与「留在此页」，延伸学习等出口不被自动跳转吃掉。 -->
        <p v-if="evaluationRedirectLeft > 0" class="finish__auto" role="status">
          {{ evaluationRedirectLeft }} 秒后自动进入学习反馈
          <span class="finish__auto-sep" aria-hidden="true">·</span>
          <button type="button" class="finish__stay" @click="emit('cancel-redirect')">留在此页</button>
        </p>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { LessonContract, LessonPhaseSummary, LessonReport } from '@/api/aiTeaching';

const props = defineProps<{
  completed: boolean;
  finishHeading: string;
  finishAction: 'complete_task' | 'end_only' | 'complete_review' | null;
  wrapupText: string;
  finishStats: Array<{ label: string; value: string | number }>;
  lessonContract: LessonContract | null;
  contractCoreKcs: Array<{ id?: string; kcId?: string; name?: string }>;
  contractCoveredCount: number;
  lessonReport: LessonReport | null;
  independentProgressLabel: string;
  contractParkingLot: Array<{ at?: string; topic?: string }>;
  isDialoguePhase: boolean;
  lessonPhase: LessonPhaseSummary | null;
  evaluationUrl: string;
  isReviewMode: boolean;
  extensionMode: boolean;
  evaluationRedirectLeft: number;
}>();

const emit = defineEmits<{
  (e: 'go-evaluation'): void;
  (e: 'start-extension'): void;
  (e: 'back'): void;
  (e: 'cancel-redirect'): void;
}>();

/* 上游 wrapup 降级时 topicSummary 会是一句故障说明（「本次学习记录生成遇到问题…」）；
   浮层不把它当正文展示，改用一句轻量兜底，详情留给学习反馈。 */
const summaryText = computed(() => {
  const raw = String(props.wrapupText || '').trim();
  if (!raw || /^本次学习记录生成遇到问题/.test(raw)) return '这次学习已经记录，详细总结可在学习反馈中查看。';
  return raw;
});
/* 浮层只保留「用时」这一个数字；掌握数/对话数等放学习反馈，避免一行三组数字互相抢。 */
const durationStat = computed(() => props.finishStats.find((s) => s.label === '分钟') || null);
const hasFacts = computed(() => !!durationStat.value || !!(props.lessonContract && props.contractCoreKcs.length));
</script>
