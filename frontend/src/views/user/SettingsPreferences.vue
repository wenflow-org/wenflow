<template>
  <!-- ACC-13：「设置」页补上偏好入口——外观主题（亮/暗，立即生效并持久化）+ 通知与 AI 任务入口。
       不改动账号安全两卡，也不假装存在语言/免打扰等未实现设置。 -->
  <h2 class="settings-sec__title">偏好设置</h2>
  <section class="uc-card pref-card" aria-label="偏好设置">
    <div class="pref-row">
      <div class="pref-row__main">
        <h3 class="pref-row__title" id="pref-theme-title">外观主题</h3>
        <p class="pref-row__desc">切换亮色或暗色外观，立即生效并记住到下次访问（与头像菜单里的主题开关同源）。</p>
      </div>
      <div class="pref-seg" role="group" aria-labelledby="pref-theme-title">
        <button
          type="button"
          class="pref-seg__btn"
          :class="{ 'pref-seg__btn--on': !isDark }"
          :aria-pressed="!isDark"
          @click="setTheme('light')"
        >亮色</button>
        <button
          type="button"
          class="pref-seg__btn"
          :class="{ 'pref-seg__btn--on': isDark }"
          :aria-pressed="isDark"
          @click="setTheme('dark')"
        >暗色</button>
      </div>
    </div>
    <div class="pref-row">
      <div class="pref-row__main">
        <h3 class="pref-row__title">通知与 AI 任务</h3>
        <p class="pref-row__desc">新消息、学习提醒与 AI 任务进度会汇总在顶栏铃铛里，可随时查看并标记已读。</p>
      </div>
      <button type="button" class="uc-btn pref-open" @click="openNotifCenter">打开通知中心</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useIsDark } from '@/composables/useIsDark';
import { applyDocumentTheme, writeTheme, type ThemeMode } from '@/utils/theme';

const isDark = useIsDark();

function setTheme(mode: ThemeMode) {
  applyDocumentTheme(mode);
  writeTheme(mode);
}

/** 通过 window 事件唤起顶栏的 V2NotifCenter（跨组件，不把通知状态上提成全局 store） */
function openNotifCenter() {
  window.dispatchEvent(new CustomEvent('wf:open-notif-center'));
}
</script>

<style scoped>
.settings-sec__title {
  margin: 4px 0 -4px;
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink, #172033);
}
.pref-card {
  display: grid;
  gap: 0;
  padding: 4px 20px;
}
.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3) var(--wf-space-4);
  flex-wrap: wrap;
  padding: 14px 0;
  border-top: 1px solid var(--line);
}
.pref-row:first-child { border-top: 0; }
.pref-row__main { min-width: 0; flex: 1 1 240px; }
.pref-row__title {
  margin: 0 0 4px;
  font-size: calc(13.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}
.pref-row__desc {
  margin: 0;
  max-width: 44em;
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.6;
  color: var(--muted);
}
.pref-seg {
  display: inline-grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--line) 45%, transparent);
  flex: none;
}
.pref-seg__btn {
  min-height: 36px;
  min-width: 64px;
  padding: 6px 16px;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.pref-seg__btn:hover { color: var(--ink); }
.pref-seg__btn--on {
  background: var(--surface);
  color: var(--blue-deep);
  box-shadow: var(--shadow-sm);
}
.pref-seg__btn:focus-visible,
.pref-open:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.pref-open { flex: none; }
@media (max-width: 640px) {
  .pref-card { padding: 4px 14px; }
  .pref-row { padding: 12px 0; }
  .pref-seg, .pref-open { width: 100%; }
  .pref-open { min-height: 44px; }
  .pref-seg__btn { min-height: 40px; }
}
</style>
