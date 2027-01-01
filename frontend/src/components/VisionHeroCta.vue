<template>
  <div class="vn-hero-cta">
    <router-link :to="primaryPath" class="vn-hero-cta__btn vn-hero-cta__btn--primary" @click.capture="onPrimaryClick">{{ primaryLabel }}</router-link>
    <router-link v-if="showSecondary" :to="secondaryPath" class="vn-hero-cta__btn vn-hero-cta__btn--ghost">{{ loggedIn ? '回到学习台' : '已有账号，登录' }}</router-link>
  </div>
</template>

<script setup lang="ts">
import { usePublicCta } from '@/composables/usePublicCta';

const props = defineProps<{ loggedIn: boolean }>();
const { primaryPath, primaryLabel, secondaryPath, showSecondary, onPrimaryClick } = usePublicCta(() => props.loggedIn);
</script>

<style scoped>
/* 仅 ≤600px 显示：此宽度下 MarketingNav 收起顶栏文字 CTA，愿景首屏需要可达入口（PUB-12）。 */
.vn-hero-cta { display: none; }
@media (max-width: 600px) {
  .vn-hero-cta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin-top: 4px;
  }
  .vn-hero-cta__btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0 18px;
    border-radius: var(--wf-radius-pill);
    font-size: calc(15px * var(--mk-fs-scale));
    font-weight: 800;
    text-decoration: none;
    border: 1px solid transparent;
    transition: transform 0.2s var(--wf-ease-out), background 0.2s var(--wf-ease-out);
  }
  .vn-hero-cta__btn:active { transform: scale(0.98); }
  .vn-hero-cta__btn--primary { color: var(--text-on-primary); background: var(--mk-blue); }
  .vn-hero-cta__btn--primary:hover { background: var(--mk-accent-deep); }
  .vn-hero-cta__btn--ghost { color: var(--mk-accent-deep); background: var(--mk-surface); border-color: var(--mk-line); }
  .vn-hero-cta__btn--ghost:hover { background: color-mix(in srgb, var(--mk-blue) 8%, var(--mk-surface)); }
}
</style>
