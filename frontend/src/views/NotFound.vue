<template>
  <!-- ACC-11：404 不再脱离应用壳层。
       已登录：挂 V2Nav + V2Footer（移动端有返回按钮与底部 dock），主按钮回学习台 /dashboard；
       未登录：保留独立页，但补品牌栏与返回首页出口，避免无品牌、无出口的裸卡片。 -->
  <div v-if="loggedIn" class="v2-page nf-app">
    <V2Nav />
    <main class="not-found-page not-found-page--app">
      <div class="not-found-card">
        <p class="not-found-code">404</p>
        <h1 class="not-found-title">页面不存在</h1>
        <p class="not-found-desc">你访问的页面可能已被移动、删除，或链接有误。</p>
        <div class="not-found-actions">
          <router-link to="/dashboard" class="nf-btn nf-btn--primary">返回学习台</router-link>
          <router-link to="/learning-paths" class="nf-btn nf-btn--ghost">查看学习路径</router-link>
          <router-link v-if="adminSession" to="/admin/overview" class="nf-btn nf-btn--ghost">前往管理控制台</router-link>
        </div>
      </div>
    </main>
    <V2Footer />
  </div>

  <div v-else class="not-found-page not-found-page--guest">
    <header class="nf-guest__bar">
      <router-link to="/" class="nf-guest__brand" aria-label="问流 WenFlow 首页">
        <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="" class="nf-guest__logo" />
      </router-link>
      <router-link to="/" class="nf-guest__home">返回首页</router-link>
    </header>
    <main class="not-found-card">
      <p class="not-found-code">404</p>
      <h1 class="not-found-title">页面不存在</h1>
      <p class="not-found-desc">你访问的页面可能已被移动、删除，或链接有误。</p>
      <div class="not-found-actions">
        <router-link to="/" class="nf-btn nf-btn--primary">返回首页</router-link>
        <router-link to="/login?redirect=/dashboard" class="nf-btn nf-btn--ghost">前往学习台</router-link>
        <!-- 管理员打错路径时不再只有学习者侧出口（/admin/<未知> 由 AdminConsole 吞掉并提示，
             走不到这里，所以本出口只兜「/admn/xxx」这类彻底写错的路径） -->
        <router-link v-if="adminSession" to="/admin/overview" class="nf-btn nf-btn--ghost">前往管理控制台</router-link>
      </div>
    </main>
    <footer class="nf-guest__foot">问流 WenFlow · 从问题到学习路径</footer>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { hasAdminSession } from '@/api/adminApi';
import { hasUserSession } from '@/utils/api';
import { useUserStore } from '@/stores/user';
import { useIsDark } from '@/composables/useIsDark';
import V2Nav from '@/views/learner/V2Nav.vue';
import V2Footer from '@/views/learner/V2Footer.vue';

const adminSession = hasAdminSession();
const userStore = useUserStore();
/** 登录态与公开首页同口径（ACC-11 二次优化）：先按本地会话标记同步渲染（已登录不闪游客页），
 *  标记缺失但 Cookie 仍有效时（新标签页/清过站点数据）自举一次档案恢复应用壳层；游客多一次预期 401。 */
const loggedIn = ref(hasUserSession());
function syncAuthState() { loggedIn.value = hasUserSession(); }
onMounted(() => {
  window.addEventListener('storage', syncAuthState);
  if (!loggedIn.value) void userStore.restoreFromCookie().then(syncAuthState, syncAuthState);
});
onUnmounted(() => { window.removeEventListener('storage', syncAuthState); });
const isDark = useIsDark();
</script>

<style scoped>
.not-found-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--canvas, var(--bg-body, #f5f7fa));
}
/* 应用壳内：吃满 nav 与 footer 之间的剩余高度，内容仍居中 */
.not-found-page--app {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
}
/* 404 是整屏居中的单卡片页：全站 `.v2-page > main[class]` 的版心上限（min(92vw, --vp-container)）
   会把 main 压成 1600/1574/1181 宽并贴左，卡片跟着左偏（2560 实测偏 480px、1920 偏 173px）。
   这里解除上限，让 main 吃满 .v2-page 宽度、卡片按视口居中。 */
.nf-app > main.not-found-page--app { max-width: none !important; }
.not-found-page--guest {
  min-height: 100vh;
  min-height: 100dvh;
}

.nf-guest__bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3);
  max-width: min(92vw, var(--vp-container, 1360px));
  margin: 0 auto;
  padding: 16px 28px;
}
.nf-guest__brand { display: inline-flex; align-items: center; }
.nf-guest__logo { height: 44px; width: auto; display: block; }
.nf-guest__home {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 10px;
  border-radius: var(--wf-radius-md);
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--muted, var(--text-secondary));
  text-decoration: none;
}
.nf-guest__home:hover { color: var(--blue-deep, var(--color-primary-dark)); }
.nf-guest__foot {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 16px;
  text-align: center;
  font-size: 12px;
  color: var(--faint, var(--muted));
}

.not-found-card {
  text-align: center;
  max-width: 420px;
}

.not-found-code {
  font-size: calc(72px * var(--mk-fs-scale));
  font-weight: 800;
  line-height: 1;
  margin: 0 0 12px;
  color: var(--color-primary, #2f6ae0);
  letter-spacing: 2px;
  font-variant-numeric: tabular-nums;
}

.not-found-title {
  font-size: calc(22px * var(--mk-fs-scale));
  font-weight: 600;
  margin: 0 0 8px;
  color: var(--ink, var(--text-primary));
}

.not-found-desc {
  font-size: calc(14px * var(--mk-fs-scale));
  color: var(--muted, var(--text-secondary));
  margin: 0 0 28px;
}

.not-found-actions {
  display: flex;
  gap: var(--wf-space-3);
  justify-content: center;
  flex-wrap: wrap;
}

.nf-btn {
  display: inline-flex;
  align-items: center;
  padding: 10px 22px;
  border-radius: var(--wf-radius-md);
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 500;
  text-decoration: none;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.15s ease;
}

.nf-btn:active {
  transform: scale(0.98);
}

.nf-btn--primary {
  background: var(--color-primary, #2f6ae0);
  color: var(--wf-text-on-primary);
}

.nf-btn--primary:hover {
  background: var(--blue-deep, var(--color-primary-dark));
}

.nf-btn--ghost {
  border: 1px solid var(--line, var(--border-color));
  color: var(--ink, var(--text-primary));
  background: transparent;
}

.nf-btn--ghost:hover {
  border-color: var(--blue, var(--color-primary));
  color: var(--blue-deep, var(--color-primary-dark));
  background: color-mix(in srgb, var(--blue, var(--color-primary)) 5%, var(--surface, transparent));
}

@media (prefers-reduced-motion: no-preference) {
  .not-found-card {
    animation: nf-card-in 0.36s var(--wf-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) both;
  }
}

@keyframes nf-card-in {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: none; }
}

[data-theme='dark'] .not-found-page {
  background: var(--canvas);
}
[data-theme='dark'] .not-found-title {
  color: var(--ink);
}
[data-theme='dark'] .not-found-desc {
  color: var(--muted);
}
[data-theme='dark'] .nf-btn--ghost {
  border-color: var(--line);
  color: var(--ink);
  background: var(--surface);
}
</style>

<style scoped>
/* ===== 移动端密度（2026-09-24）=====
   本页此前一个媒体查询都没有：实测 390 下 404 数字 72px（占屏宽近 1/5）、
   容器留白 24px、按钮左右内边距 22px（学习侧同款按钮的移动端是 17px）。 */
@media (max-width: 640px) {
  .not-found-page { padding: 16px; }
  .not-found-code { font-size: calc(56px * var(--mk-fs-scale)); }
  .not-found-desc { margin-bottom: 20px; }
  .nf-btn { padding: 9px 17px; font-size: calc(13.5px * var(--mk-fs-scale)); }
  .nf-guest__bar { padding: 12px 16px; }
  .nf-guest__logo { height: 38px; }
  .nf-guest__foot { padding: 12px; }
}
</style>
