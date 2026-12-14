<template>
  <!-- 检查点 -->
  <div :ref="registerCheckpointEl" class="checkpoint" :class="{ 'checkpoint--attention': checkpointAttention }">
    <div class="checkpoint__head">
      <!-- 头部一行：左「小测」签 + 右「跳过」（2026-11-06 走查：原来跳过在底部
           与提交并排另占一行，一张小测卡被上下两条动作行夹住，高度近 40%） -->
      <div class="checkpoint__head-top">
        <span class="checkpoint__badge">你的判断</span>
        <span
          v-if="checkpoint.allowSkip !== false && !checkpointPending && !checkpointSubmitting"
          class="checkpoint__skip"
          role="button"
          tabindex="0"
          @click="emit('skip')"
          @keydown.enter="emit('skip')"
          @keydown.space.prevent="emit('skip')"
        >跳过</span>
      </div>
      <strong v-html="formatMessage(checkpointHeading)"></strong>
      <!-- 服务端下发的 title 是「题干截 20 字 + 省略号」（teaching-turn-engine.ts），
           与紧随其后的完整题干重复；只在 title 不是题干前缀时才单独渲染（见 checkpointTitlePair）。
           否则用户第一眼看到的是「日志里秒数写成一位数时（如 14:23:…」这样断了半截的一句话。
           题干/选项与导师气泡同走 plainMessageHtml，避免 **不能** 这类行内标记原样漏出。 -->
      <p v-if="checkpointDetail" v-html="formatMessage(checkpointDetail)"></p>
      <!-- 空题干兜底（2026-12-04 外部深测 P0-2）：服务端已在下发前后两道拦截，
           这里只兜底存量/异常形状——不再渲染一张只有输入框、无法作答的卡。 -->
      <p v-if="checkpointUnavailable" class="checkpoint__voided" role="status">
        题面没有取到，已作废，可跳过。
      </p>
    </div>
    <template v-if="checkpointUnavailable"></template>
    <template v-else-if="checkpoint.options?.length">
      <label
        v-for="(opt, oi) in checkpoint.options"
        :key="opt.id"
        class="checkpoint__option"
        :class="{
          'checkpoint__option--on': selectedOptions.includes(opt.id),
          'checkpoint__option--ok': cpOptionMark(opt.id) === 'ok',
          'checkpoint__option--wrong': cpOptionMark(opt.id) === 'wrong',
          'checkpoint__option--lock': checkpointPending || checkpointSubmitting,
        }"
      >
        <input
          :type="checkpoint.type === 'multi_choice' ? 'checkbox' : 'radio'"
          :value="opt.id"
          :checked="selectedOptions.includes(opt.id)"
          :disabled="checkpointPending || checkpointSubmitting"
          @change="emit('toggle-option', opt.id)"
        />
        <span class="checkpoint__key" aria-hidden="true">{{ optionLetter(oi) }}</span>
        <span class="checkpoint__text" v-html="formatMessage(opt.text)"></span>
      </label>
    </template>
    <textarea v-else v-model="answerText" class="checkpoint__input" rows="3" :disabled="checkpointPending || checkpointSubmitting" placeholder="说说你的判断和依据…"></textarea>
    <div
      v-if="checkpointFeedback"
      class="checkpoint__feedback"
      :class="{ 'checkpoint__feedback--ok': checkpointPassed }"
      v-html="checkpointFeedbackHtml"
    ></div>
    <!-- 判分中：只报状态，不写解释文案 -->
    <p v-if="checkpointPending" class="checkpoint__pending" role="status">
      <span class="spinner spinner--sm" aria-hidden="true"></span>
      正在判分…
    </p>
    <div class="checkpoint__actions">
      <span
        v-if="!checkpointSubmitting && !checkpointUnavailable"
        class="btn-primary"
        :class="{ 'btn-primary--off': checkpointPending }"
        role="button"
        :tabindex="checkpointPending ? -1 : 0"
        @click="emit('submit')"
        @keydown.enter="emit('submit')"
        @keydown.space.prevent="emit('submit')"
      >{{ checkpointPending ? '看一下…' : '确认判断' }}</span>
      <span
        v-if="checkpointSubmitting && !checkpointStreaming"
        class="btn-ghost"
        role="button"
        tabindex="0"
        @click="emit('dismiss')"
        @keydown.enter="emit('dismiss')"
        @keydown.space.prevent="emit('dismiss')"
      >{{ checkpointPassed ? '继续 ›' : '明白了，继续' }}</span>
      <button
        v-if="!peerOpen"
        type="button"
        class="checkpoint__peer"
        @click="emit('open-peer')"
      >问伴学</button>
    </div>
    <!-- 越过小测的后果说明（2026-11-06）：出题闸门在后端是硬拦
         （teaching-checkpoint.ts「已有 pendingCheckpoint 就不再出题」），
         用户不答直接继续聊 → 本节后面一道新小测都不会再出，而界面原先零提示。
         触发取「有待答小测时用户又发了一条消息」这一确定信号，不引入计时器。 -->
  </div>
</template>

<script setup lang="ts">
type CheckpointOption = { id: string; text: string };
type CheckpointShape = {
  id?: string;
  allowSkip?: boolean;
  type?: string;
  options?: CheckpointOption[];
};

defineProps<{
  checkpoint: CheckpointShape;
  checkpointPending: boolean;
  checkpointSubmitting: boolean;
  checkpointStreaming: boolean;
  checkpointAttention: boolean;
  checkpointPassed: boolean;
  checkpointUnavailable: boolean;
  checkpointFeedback: string;
  checkpointFeedbackHtml: string;
  checkpointHeading: string;
  checkpointDetail: string;
  selectedOptions: string[];
  peerOpen: boolean;
  formatMessage: (text: string) => string;
  optionLetter: (index: number) => string;
  cpOptionMark: (id: string) => 'ok' | 'wrong' | '';
  registerCheckpointEl: (el: unknown) => void;
}>();

const answerText = defineModel<string>('answerText', { required: true });

const emit = defineEmits<{
  (e: 'skip'): void;
  (e: 'toggle-option', id: string): void;
  (e: 'submit'): void;
  (e: 'dismiss'): void;
  (e: 'open-peer'): void;
}>();
</script>
