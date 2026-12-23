<template>
  <div class="v2result" :class="`v2result--${tone}`" :role="tone === 'error' ? 'alert' : 'status'">
    <div class="v2result__art" aria-hidden="true">
      <slot name="icon">
        <CloudOff v-if="tone === 'error'" :size="30" :stroke-width="1.5" />
        <Inbox v-else :size="30" :stroke-width="1.5" />
      </slot>
    </div>
    <h3 class="v2result__title">{{ title }}</h3>
    <p v-if="description" class="v2result__desc">{{ description }}</p>
    <button v-if="actionText" type="button" class="v2result__action" :disabled="busy" @click="$emit('action')">
      {{ busy ? '处理中…' : actionText }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { Inbox, CloudOff } from 'lucide-vue-next';

/**
 * 用户侧整页级「空态 / 失败态」统一组件（newui/home 原型 wf-empty / wf-error 形态）：
 * 居中 66px 圆角图标盘 + 标题 + 说明 + 可选主动作。
 * 只用于「整页/整块」的终态；卡片内的局部提示（chart__empty 一族）保持页内轻量形态。
 * loading 态不走这里——骨架统一用 SkeletonLoader（形状按页选择 variant）。
 */
withDefaults(
  defineProps<{
    tone?: 'empty' | 'error';
    title: string;
    description?: string;
    actionText?: string;
    busy?: boolean;
  }>(),
  { tone: 'empty', description: '', actionText: '', busy: false },
);
defineEmits<{ (e: 'action'): void }>();
</script>

<style scoped>
.v2result {
  text-align: center;
  padding: 46px 20px;
}
.v2result__art {
  width: 66px;
  height: 66px;
  margin: 0 auto 14px;
  /* 空态图标底 → 卡片·弹层档 16（§0.5 圆角阶梯点名「空态图标底」） */
  border-radius: var(--wf-radius-xl);
  display: grid;
  place-items: center;
  background: var(--mk-surface-2);
  color: var(--blue);
}
.v2result--error .v2result__art {
  color: var(--red);
  background: color-mix(in srgb, var(--red) 10%, var(--surface));
}
.v2result__title {
  margin: 0 0 6px;
  font-size: calc(16px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink);
}
.v2result__desc {
  margin: 0 auto 16px;
  /* 2026-12-05：36ch 会把「完成第一次学习后，这里会按时间记录你的每次会话。」
     的「会话。」挤到第二行末尾孤零零；当时靠放宽到 44ch 绕过去了。
     2026-12-09 查清根因：ch 量的是数字「0」宽度，中文下只有汉字的 0.58 倍——
     44ch 实际只放 25 字。改 em（1em = 1 汉字）后，这一行宽才真的是 44 个字。 */
  max-width: 44em;
  font-size: calc(13.5px * var(--mk-fs-scale));
  line-height: 1.65;
  color: var(--muted);
}
.v2result__action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 18px;
  border: 0;
  /* 2026-12-05 走查：全站主按钮都是标准小圆角（8px），只有这张空态卡里的
     「去学习台」是全胶囊，与学习台/学习状态/设置页三处主按钮不一致。 */
  border-radius: var(--wf-radius-md);
  background: var(--blue);   /* 批次 D：135deg 渐变 → 纯色友好蓝（规范禁渐变） */
  color: var(--wf-text-on-primary);
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 800;
  cursor: pointer;
  /* 批次 D（2026-10-02）：蓝色外发光（静态 26% + hover 32%）已删。
     规范「禁止彩色光晕」；按钮不叠滚动内容，投影不表达层级。
     悬停反馈改为背景色变化（规范允许 hover 变背景，且这是规范钦定的
     hover 档 primary-dark），不再靠加深投影——那正是被判死的光晕递增。 */
  transition: transform 0.18s ease, background 0.18s ease, opacity 0.15s ease;
}
.v2result__action:hover:not(:disabled) {
  background: var(--blue-deep);
}
.v2result__action:active:not(:disabled) {
  transform: scale(0.98);
}
.v2result__action:disabled { opacity: 0.6; cursor: default; }
</style>
