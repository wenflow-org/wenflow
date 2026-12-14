<template>
  <div class="learn__stage learn__stage--loading">
    <div class="stage-card stage-card--loading" role="status" aria-live="polite">
      <!-- 2026-12-14 加载态走查：此前只在卡里放一块板书占位，整屏读成「一张空卡」。
           骨架改为与正文同构：阶段条 + 对话气泡 + 板书栏 + 输入栏，等待期间就能看出
           「课正在搭起来」，而不是一块没有结构的占位。 -->
      <div class="stage-status">
        <span class="spinner"></span>
        <h2>正在准备本节内容…</h2>
        <p v-if="initStuck || initRetrying" class="stage-card__hint">
          {{ initStuck ? '加载时间超出预期' : '正在重试' }}
        </p>
        <!-- 返回常驻（移动端头部返回键被隐藏）；长时间无响应再亮出重试，页面不无出口 -->
        <div class="stage-card__actions">
          <button v-if="initStuck" type="button" class="btn-primary" @click="emit('retry')">重新尝试</button>
          <button type="button" class="btn-ghost" @click="emit('back')">‹ 返回路径详情</button>
        </div>
      </div>
      <div class="stage-skel" aria-hidden="true">
        <div class="stage-skel__lessonbar">
          <i></i><i></i><i></i><i></i><span></span>
        </div>
        <div class="stage-skel__main">
          <div class="stage-skel__chat">
            <div class="stage-skel__msg stage-skel__msg--ai"><i></i><i></i><i style="width: 56%"></i></div>
            <div class="stage-skel__msg stage-skel__msg--user"><i></i><i style="width: 68%"></i></div>
            <div class="stage-skel__msg stage-skel__msg--ai"><i></i><i></i><i style="width: 46%"></i></div>
          </div>
          <aside class="stage-board">
            <span class="stage-board__eyebrow"></span>
            <span class="stage-board__title"></span>
            <div class="stage-board__canvas">
              <i></i><i></i><i></i>
            </div>
            <div class="stage-board__rows"><i></i><i></i><i></i></div>
          </aside>
        </div>
        <div class="stage-skel__composer"><i></i><b></b></div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  initStuck: boolean;
  initRetrying: boolean;
}>();

const emit = defineEmits<{
  (e: 'retry'): void;
  (e: 'back'): void;
}>();
</script>
