<template>
  <Teleport to="body">
    <div class="toast-host" role="status" aria-live="polite">
      <TransitionGroup name="toast-slide">
        <div
          v-for="item in toast.toasts"
          :key="item.id"
          class="toast-item"
          :class="`toast-item--${item.type}`"
          :role="item.type === 'error' ? 'alert' : 'status'"
          :aria-live="item.type === 'error' ? 'assertive' : 'polite'"
          aria-atomic="true"
          @mouseenter="pauseToast(item)"
          @mouseleave="resumeToast(item)"
        >
          <span class="toast-icon" :class="`toast-icon--${item.type}`" aria-hidden="true">
            <Check v-if="item.type === 'success'" :size="12" :stroke-width="3" />
            <X v-else-if="item.type === 'error'" :size="12" :stroke-width="3" />
            <TriangleAlert v-else-if="item.type === 'warning'" :size="12" :stroke-width="2.4" />
            <Info v-else :size="12" :stroke-width="2.4" />
          </span>
          <p class="toast-message">{{ item.message }}</p>
          <button
            v-if="item.action"
            type="button"
            class="toast-action"
            @click="runAction(item)"
          >{{ item.action.label }}</button>
          <button
            type="button"
            class="toast-close"
            aria-label="关闭通知"
            @click="dismissToast(item)"
          ><X :size="13" :stroke-width="2" /></button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { Check, Info, TriangleAlert, X } from 'lucide-vue-next';
import { toast, type ToastItem } from '../../utils/toast';

const pauseToast = (item: ToastItem) => {
  toast.pause(item.id);
};

const resumeToast = (item: ToastItem) => {
  toast.resume(item.id);
};

const dismissToast = (item: ToastItem) => {
  toast.close(item.id);
};

const runAction = (item: ToastItem) => {
  item.action?.onClick();
  toast.close(item.id);
};
</script>

<style scoped>
/* 通知悬浮层：右上角浅底卡片 + 语义色圆底图标（2026-10-08 用户侧：「以前右上角彩色那版
   我更习惯」）。历史：25112eb6 按 newui/用户侧 原型 .wf-toasts 改成「底部居中深底胶囊」，
   本次按用户明确偏好改回右上角形态 —— 「彩色」的识别点就是这四枚圆底图标（绿/红/琥珀/蓝），
   所以底色回到 --mk-surface 卡片、图标加回 50% 圆底与语义色 tint。
   注意：本组件 Teleport 到 body，脱离 .v2-page 作用域，所以只引全局 --mk-* token
   （勿用 v2 的 --surface/--line/--ink 别名层：别名层一旦按需加载/移除，暗色下会白底 toast）；
   focus 环用全站唯一一圈 --mk-focus-ring。 */
.toast-host {
  position: fixed;
  /* + env(safe-area-inset-top)：刘海机动效区不吃掉卡片上沿；无名机型该值为 0 */
  /* + var(--wf-anb-h)：公告横幅吸顶占据顶部时，通知改从横幅下缘开始，
     否则注册成功这类强制 toast 会整条压在公告标题上（2026-12-23 用户走查）。
     变量由 AnnouncementBanner 量高后写入，无公告时为 0，行为与旧版一致。 */
  top: calc(20px + var(--wf-anb-h, 0px) + env(safe-area-inset-top, 0px));
  right: 20px;
  /* 层级走全站 token（2026-10-06 审核）：原为硬编码 9999，脱离 --mk-z-* 词汇表；
     toast 应压在所有业务覆盖层之上、critical 兜底层之下。 */
  z-index: var(--mk-z-toast, 450);
  display: flex;
  flex-direction: column;
  /* 贴右缘：多张卡片向左伸展，右边缘始终对齐 20px 锚点 */
  align-items: flex-end;
  gap: 10px;
  /* 不要加 overflow:hidden / max-height：子卡有 40px 的浮层阴影，矩形裁切会把
     圆角外的阴影切成一条直角边（2026-11-11 用户报「圆角外面还有个直角」）。
     同时最多只显示 3 张（utils/toast MAX_VISIBLE_TOASTS），高度远低于视口，无需滚动裁切。 */
  pointer-events: none;
}

/* 2026-12-19 REAL-B-WRITES-03：管理端顶栏固定 56px（≤560 折两行约 70px），原 top:20 会压住顶栏按钮
   （1440 还盖搜索框右段），连续两条时第二条盖住页面 H1。admin 路由（body.admin-route 由路由守卫挂）
   下把 toast 让到顶栏之下；窄屏 340 宽卡片放顶部仍会盖 H1，故改贴底部。用户侧 C 端保持原位。 */
body.admin-route .toast-host {
  top: calc(68px + env(safe-area-inset-top, 0px));
}
@media (max-width: 560px) {
  body.admin-route .toast-host {
    top: auto;
    bottom: calc(20px + env(safe-area-inset-bottom, 0px));
  }
}

.toast-item {
  display: flex;
  align-items: center;
  gap: 10px;
  /* 右上角锚点：100vw-40px 保证 ≤360px 窄屏不被裁切（原固定 340 会溢出） */
  width: min(340px, calc(100vw - 40px));
  padding: 12px 14px;
  /* toast = 弹层 → 卡片·弹层档 16（§0.5 圆角阶梯） */
  border-radius: var(--wf-radius-xl);
  /* 浅底卡片：底色/描边/文字走 --mk-* 成对 token，暗色主题随 token 一起翻转
     （底部深底胶囊那版的 --mk-toast-bg/-fg 成对口径随之退役） */
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
  color: var(--mk-ink);
  font-size: calc(13.5px * var(--mk-fs-scale));
  line-height: 1.5;
  /* 阴影降到「浮层档」（2026-11-02 用户走查：右上角通知在亮/暗两色下都拖着一圈重影）。
     原引 --wf-shadow-modal 是给模态/抽屉那类大面积弹层准备的（亮 0 24 64/.22、暗 0 24 64/.7），
     挂在 340px 宽的小卡上，暗色里就是一团黑雾、多张还互相叠加。
     toast 是「浮在内容之上的小卡」，对应 §0.5 的浮层（pop）档。 */
  box-shadow: var(--wf-shadow-overlay);
  pointer-events: auto;
}

/* 错误档：浅底上只把描边点红（深红实底是底部胶囊那版的口径，浅底卡片上不成立） */
.toast-item--error {
  border-color: color-mix(in srgb, var(--mk-red) 34%, var(--mk-line));
}

/* 「友好而平」：hover 不抬升不加投影，悬停反馈只走背景/文字（§0.5 阴影） */

/* 语义色圆底图标：底=同色轻铺，字形=深色语义色（暗色档 token 自带提亮）。
   2026-12-14 用户「对和错的符号是什么体系，不喜欢手写体」：原先是 Unicode 字符
   ✓ U+2713 / ✗ U+2717 / ⚠ U+26A0 / ℹ U+2139，字形由系统字体（Windows 上常落成
   手写感极强的 Segoe UI Symbol）决定，与全站 Lucide 线性图标不是一套。
   现改为 lucide-vue-next 的 Check / X / TriangleAlert / Info，笔画粗细与其它图标一致。 */
.toast-icon {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
}

.toast-icon--success {
  color: var(--mk-green);
  background: color-mix(in srgb, var(--mk-green) 14%, transparent);
}

.toast-icon--error {
  color: var(--mk-red);
  background: color-mix(in srgb, var(--mk-red) 14%, transparent);
}

.toast-icon--warning {
  color: var(--mk-amber);
  background: color-mix(in srgb, var(--mk-amber) 16%, transparent);
}

.toast-icon--info {
  color: var(--mk-blue-text);
  background: color-mix(in srgb, var(--mk-blue) 14%, transparent);
}

.toast-message {
  flex: 1;
  margin: 0;
  font-size: calc(13.5px * var(--mk-fs-scale));
  font-weight: 500;
  line-height: 1.5;
  /* 继承卡片文字色（--mk-ink，暗色随 token 翻转） */
  color: inherit;
  word-break: break-word;
}

.toast-action {
  flex-shrink: 0;
  padding: 2px 7px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xs);
  background: var(--mk-surface-2);
  color: var(--mk-blue-text);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  cursor: pointer;
}
.toast-action:hover { border-color: color-mix(in srgb, var(--mk-blue) 32%, var(--mk-line)); }
.toast-action:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }

.toast-close {
  flex-shrink: 0;
  width: 24px;  /* 20→24：WCAG 2.5.8 目标尺寸下限 */
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--mk-faint);
  cursor: pointer;
  border-radius: var(--wf-radius-xs);
  transition: color 0.15s ease, background 0.15s ease;
}

.toast-close:hover {
  color: var(--mk-muted);
  background: color-mix(in srgb, var(--mk-ink) 6%, transparent);
}

.toast-close:focus-visible {
  outline: none;
  box-shadow: var(--mk-focus-ring);
}

/* 右上角浮层：入场上滑 + 自右，离场上滑淡出（.22s --wf-ease-out） */
.toast-slide-enter-active {
  transition: opacity 0.22s var(--wf-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    transform 0.22s var(--wf-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.toast-slide-leave-active {
  transition: opacity 0.2s var(--wf-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    transform 0.2s var(--wf-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.toast-slide-enter-from {
  opacity: 0;
  transform: translateY(-12px) translateX(8px);
}

.toast-slide-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

.toast-slide-move {
  transition: transform 0.2s var(--wf-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

@media (prefers-reduced-motion: reduce) {
  .toast-item,
  .toast-close,
  .toast-slide-enter-active,
  .toast-slide-leave-active,
  .toast-slide-move {
    transition: none;
  }

  .toast-slide-enter-from,
  .toast-slide-leave-to {
    opacity: 1;
    transform: none;
  }
}
</style>
