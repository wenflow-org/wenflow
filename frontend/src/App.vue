<template>
  <div id="app">
    <a href="#app-main" class="skip-link">跳到主要内容</a>
    <OfflineBanner />
    <AnnouncementBanner />
    <div id="app-main" tabindex="-1">
      <!-- 2026-10-10 走查修复：去掉会卡死导航的 <transition mode="out-in">，路由组件立即挂载。
           2026-12-17 用户走查「切换路径屏幕会闪烁一下」：此后补的 .route-fade-in 会在每次路由
           变化时把整页从 opacity:0 / translateY(4px) 淡入 140ms（叠加详情页自己的 loading），
           切换学习路径时整屏先变暗再亮回——现已整段移除，路由切页直接以最终态出现。 -->
      <RouterView v-slot="{ Component }">
        <component :is="Component" />
      </RouterView>
    </div>
    <ToastHost />
    <AdminConfirm />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { useUserStore } from './stores/user';
import { USER_SESSION_KEY } from './utils/api';
import ToastHost from './components/ui/ToastHost.vue';
import OfflineBanner from './components/ui/OfflineBanner.vue';
import AnnouncementBanner from './components/AnnouncementBanner.vue';
import AdminConfirm from './views/admin/Confirm.vue';
import { readTheme, applyDocumentTheme } from './utils/theme';

const userStore = useUserStore();
// 同步恢复登录态，避免子组件 onMounted/watch 时 isLoggedIn 仍为 false
userStore.initFromStorage();

/* 跨标签页登录态同步（2026-12-10）：A 标签页停在登录门禁、B 标签页登录后，
   A 页正文不会自己醒过来（顶栏却已按 cookie 拉到通知）。storage 事件只在其他
   标签页触发，正好用来把本页 store 的 hasSession/user 拉到最新。 */
function syncUserSession(e: StorageEvent) {
  if (e.key === USER_SESSION_KEY || e.key === 'user' || e.key === null) {
    userStore.syncSessionFromStorage();
  }
}
/* 标签页被冻结 / 进入 bfcache 时 storage 事件可能漏收：回到前台或从往返缓存
   恢复时再对一次标记（只读 localStorage，不额外打接口）。 */
function syncUserSessionOnShow() {
  if (document.visibilityState === 'visible') userStore.syncSessionFromStorage();
}
onMounted(() => {
  window.addEventListener('storage', syncUserSession);
  window.addEventListener('pageshow', syncUserSessionOnShow);
  document.addEventListener('visibilitychange', syncUserSessionOnShow);
});
onBeforeUnmount(() => {
  window.removeEventListener('storage', syncUserSession);
  window.removeEventListener('pageshow', syncUserSessionOnShow);
  document.removeEventListener('visibilitychange', syncUserSessionOnShow);
});

// 主题初始化：从 localStorage 或系统偏好读取，防止首屏闪烁。
// 与 router beforeEach / ThemeToggle / index.html 首屏脚本同源（utils/theme.ts SSOT），
// 避免「路由切换时按旧 key 回退系统偏好 → 日间模式黑白闪烁」。
(function initTheme() {
  applyDocumentTheme(readTheme());
})();
</script>

<style scoped>
#app {
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--canvas);
  /* flex 布局：公告条占流后 app-main 用 flex:1 吃掉剩余空间，
     v2-page 的 footer 吸底不再依赖写死的 41px 公告条高度 */
  display: flex;
  flex-direction: column;
}
#app-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  background: var(--canvas);
}
/* 路由切换把焦点交给 #app-main，但页面容器不需要默认焦点环（移动端 1px 橙边尤其明显） */
#app-main:focus,
#app-main:focus-visible { outline: none; }

/* 无障碍：跳到主要内容（仅键盘聚焦时可见） */
.skip-link {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 9999;
  padding: 8px 14px;
  border-radius: 8px;
  background: var(--mk-blue-fill, #2f6ae0);
  color: #fff;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  text-decoration: none;
  transform: translateY(-200%);
  opacity: 0;
  visibility: hidden;
  transition: transform 0.2s ease, opacity 0.12s ease;
}

.skip-link:focus-visible {
  transform: translateY(0);
  opacity: 1;
  visibility: visible;
}
</style>
