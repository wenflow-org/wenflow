<template>
  <footer class="v2footer">
    <div class="v2footer__inner">
      <router-link to="/dashboard" class="v2footer__brand">
        <img :src="isDark ? '/favicon-dark.png' : '/favicon.png'" alt="问流" class="v2footer__logo" />
        <span class="v2footer__brand-text">
          <span class="v2footer__name">问流 WenFlow</span>
          <span class="v2footer__tag">从问题到学习路径</span>
        </span>
      </router-link>
      <nav class="v2footer__links" aria-label="footer">
        <router-link to="/vision" class="v2footer__link">愿景</router-link>
        <!-- 开发者链接按场景收放：认证页（compact）不露给终端用户，应用页保留 -->
        <template v-if="!compact">
          <router-link to="/docs" class="v2footer__link">开发者文档</router-link>
          <a href="https://github.com/wenflow-org/wenflow" target="_blank" rel="noreferrer" class="v2footer__link">GitHub</a>
        </template>
      </nav>
      <div class="v2footer__meta">
        <span>© {{ year }} 问流</span>
        <span class="v2footer__divider" aria-hidden="true">·</span>
        <span>v{{ version }}</span>
      </div>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { version as appVersion } from '../../../package.json';
import { useIsDark } from '@/composables/useIsDark';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const isDark = useIsDark();
const year = computed(() => new Date().getFullYear());
const version = appVersion;
</script>

<style scoped>
.v2footer {
  margin-top: auto;
  /* 顶部柔和渐变分隔线：白底向浅灰过渡 */
  border-top: 1px solid var(--line);
  background: linear-gradient(180deg, color-mix(in srgb, var(--surface) 50%, transparent), color-mix(in srgb, var(--surface) 75%, transparent));
}
.v2footer__inner {
  max-width: min(92vw, var(--vp-container, 1360px));
  margin: 0 auto;
  padding: 12px 28px 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 24px;
}
@media (max-width: 1100px) {
  .v2footer__inner { padding-left: 14px; padding-right: 14px; }
}
.v2footer__brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  /* 触控热区 ≥36px（2026-10-08 走查）：logo 30 + 文字两行实测仅 31px 高 */
  min-height: 36px;
  text-decoration: none;
}
.v2footer__logo {
  /* 与右侧两行品牌文字齐高：name 13×1.2 + tag 11×1.3 ≈ 30px */
  width: 30px; height: 30px; object-fit: contain;
  border-radius: 8px; flex-shrink: 0; /* 圆角阶梯：控件档 8 */
}
.v2footer__brand-text { display: grid; gap: 0; min-width: 0; }
.v2footer__name { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; color: var(--ink); line-height: 1.2; }
.v2footer__tag {
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
  line-height: 1.3;
}
.v2footer__links { display: inline-flex; align-items: center; gap: 12px; }
.v2footer__link {
  position: relative;
  /* 触控热区 ≥36×36（2026-10-08 走查）：原 padding 8px 3px 实测「愿景」31×35，
     低于仓库 36px 硬线；min-height 补高、min-width 把两字链接补到 36 宽。 */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  min-width: 36px;
  font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted);
  text-decoration: none;
  padding: 8px 3px;
  transition: color 0.15s ease;
}
.v2footer__link::after {
  content: ''; position: absolute; left: 0; right: 100%; bottom: 4px;
  height: 2px; border-radius: 4px; /* 圆角阶梯下限：内芯 4 */
  background: var(--blue-deep);
  transition: right 0.18s ease;
}
.v2footer__link:hover { color: var(--blue-deep); }
.v2footer__link:hover::after { right: 0; }
.v2footer__meta {
  display: inline-flex; align-items: center; gap: 8px;
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
  font-variant-numeric: tabular-nums;
}
/* 2026-10-10 暗色全页扫描：opacity 0.5 时暗色下「·」有效对比 2.43:1（--faint × 0.5
   再混暗底），肉眼近不可见。0.7 档实测 ≈3.7:1（装饰符按非文本 3:1 线）；顺带补
   aria-hidden——它是视觉分隔符，读屏不应念出来。 */
.v2footer__divider { opacity: 0.7; }
/* 移动端不放页脚：品牌块/链接/版权在 ≤900px 整体收起，导航职能交给底部 tab，
   省下的 ~30px 还给内容（滚动页底部少一层 chrome）。断点取 900 而非 720 的原因：
   底部导航 ≤1100px 就出现，但 901–1100 平板段顶部链接已折叠，愿景/开发者文档的
   唯一入口就是本页脚，该段保留。AI 生成声明是合规项、不在页脚内，不受影响。 */
@media (max-width: 900px) {
  .v2footer { display: none; }
}
</style>
