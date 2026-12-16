<template>
  <!-- 完成浮层 -->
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
      <!-- 兜底保留（2026-12-09 复核）：正常路径必然有值，但它是浮层唯一的正文，
           一旦上游判空就会露出一个空段落——宁可留一句通用收尾。 -->
      <p>{{ wrapupText || '这次学习已经记录。' }}</p>
      <div v-if="finishStats.length" class="finish__stats">
        <span v-for="(s, i) in finishStats" :key="i"><b>{{ s.value }}</b>{{ s.label }}</span>
      </div>
      <!-- 课堂契约报告：主线覆盖/独立证据/停车区（2026-11-19）。
           2026-12-04 外部深测 P2-10：三个分母并列时各自标注含义，
           不再让人把「1 个新掌握 / 1/2 个重点 / 1/1 个独立证据」读成同一套计数。 -->
      <p v-if="lessonContract && contractCoreKcs.length" class="finish__contract">
        本课重点：独立完成 {{ contractCoveredCount }}/{{ contractCoreKcs.length }}
        <template v-if="lessonReport"> · 独立证据：{{ independentProgressLabel }}</template>
        <template v-if="lessonReport?.overloadDowngraded"> · 已按负荷保护放宽完成要求</template>
        <template v-if="contractParkingLot.length"> · 课后待探索 {{ contractParkingLot.length }} 个问题</template>
      </p>
      <!-- 结课卡点名待自测的要点（仅强考核/备考模式展示） -->
      <p v-if="!isDialoguePhase && lessonPhase?.gapKcs?.length" class="finish__gaps">
        待自测：{{ lessonPhase.gapKcs.join('、') }}
      </p>
      <div class="finish__actions">
        <span v-if="evaluationUrl" class="btn-primary" role="button" tabindex="0" @click="emit('go-evaluation')" @keydown.enter="emit('go-evaluation')" @keydown.space.prevent="emit('go-evaluation')">查看学习反馈</span>
        <span v-if="!isReviewMode && !extensionMode" class="btn-ghost" role="button" tabindex="0" @click="emit('start-extension')" @keydown.enter="emit('start-extension')" @keydown.space.prevent="emit('start-extension')">延伸学习</span>
        <span :class="evaluationUrl ? 'btn-ghost' : 'btn-primary'" role="button" tabindex="0" @click="emit('back')" @keydown.enter="emit('back')" @keydown.space.prevent="emit('back')">回到路径详情</span>
      </div>
      <!-- 手动结算成功后自动进入反馈（用户复测：结算完停在原地，误以为没反应）。
           保留倒计时与「留在此页」，延伸学习等出口不被自动跳转吃掉。 -->
      <p v-if="evaluationRedirectLeft > 0" class="finish__auto" role="status">
        {{ evaluationRedirectLeft }} 秒后自动进入学习反馈
        <button type="button" class="finish__stay" @click="emit('cancel-redirect')">留在此页</button>
      </p>
    </div>
  </div>
  </Transition>
</template>

<script setup lang="ts">
import type { LessonContract, LessonPhaseSummary, LessonReport } from '@/api/aiTeaching';

defineProps<{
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
</script>
