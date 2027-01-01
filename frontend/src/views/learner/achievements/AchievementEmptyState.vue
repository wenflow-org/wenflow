<template>
  <!-- GL-12（2027-01-01）：筛选无结果不再只剩一句干文案。保留 .empty > p 的首句契约（测试/读屏），
       补一句下一步提示与「去学习路径」出口；清除筛选仍由筛选栏的「清除筛选」承担（唯一按钮出口）。 -->
  <div class="empty">
    <span class="empty__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.5 13.5 17 22l-5-3-5 3 1.5-8.5"/></svg>
    </span>
    <p class="empty__title">{{ text }}</p>
    <p class="empty__hint">{{ hint }}</p>
    <router-link to="/learning-paths" class="empty__go">去学习路径看看 <span aria-hidden="true">→</span></router-link>
  </div>
</template>

<script setup lang="ts">
defineProps<{ text: string; hint: string }>();
</script>

<style scoped>
.empty {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: var(--wf-space-2);
  min-height: 220px;
  padding: 36px 20px;
  border: 1px dashed var(--line);
  border-radius: var(--wf-radius-xl);
  background: color-mix(in srgb, var(--surface) 72%, transparent);
  text-align: center;
  color: var(--muted);
}
.empty__icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-bottom: 2px;
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--blue) 9%, transparent);
  color: var(--blue-deep);
}
.empty__title {
  margin: 0;
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink);
  line-height: 1.5;
}
.empty__hint {
  margin: 0;
  max-width: 32em;
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.65;
  color: var(--muted);
}
.empty__go {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  margin-top: 2px;
  padding: 0 14px;
  border-radius: var(--wf-radius-md);
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  text-decoration: none;
}
.empty__go:hover { background: color-mix(in srgb, var(--blue) 8%, transparent); text-decoration: underline; }
@media (max-width: 1100px) {
  .empty { min-height: 180px; padding: 28px 16px; }
}
</style>
