<template>
  <!-- 2026-12-18 用户走查「骨架结构很奇怪，和真实的有点对不上」：
       加载态改用正文同一套壳——.learn__body（≥1200 宽屏为「左板书 440 + 右对话」两栏）、
       .boardrail / .tutor / .composer 原样承接；状态条占据真实 lessonbar 的顶栏位，
       不再自制「窄单卡 + 聊天左 / 板书右」的第二套布局。 -->
  <div class="learn__stage learn__stage--loading">
    <div class="learn__body learn__body--with-board">
      <!-- 左栏：与真实 .boardrail 同宽同壳的板书骨架（<1200 时随真实布局隐藏） -->
      <aside class="boardrail stage-skel__rail" aria-hidden="true">
        <div class="stage-skel__railhead">
          <i class="stage-skel__rail-title"></i>
          <i class="stage-skel__rail-btn"></i>
        </div>
        <div class="stage-skel__board">
          <i class="stage-skel__board-head"></i>
          <div class="stage-skel__board-grid">
            <span class="stage-skel__board-card"><i></i><i></i><i></i></span>
            <span class="stage-skel__board-card"><i></i><i></i><i></i></span>
            <span class="stage-skel__board-card"><i></i><i></i><i></i></span>
            <span class="stage-skel__board-card"><i></i><i></i><i></i></span>
          </div>
        </div>
      </aside>
      <!-- 右栏：真实 tutor 卡（圆角 / 边框 / 全高），顶栏是加载状态，底部是输入区骨架 -->
      <div class="tutor stage-skel__tutor">
        <div class="stage-status" role="status" aria-live="polite">
          <span class="spinner"></span>
          <h2>正在准备本节内容…</h2>
          <!-- 2026-12-22 r15：开场 LLM 实测 4–46s（甚至更久），慢不等于失败。
               只报真实已等待秒数；20s 起温和说明仍在生成、会自动继续；90s 才亮「重新尝试」出口，
               且它只重新探测/接回在途生成，不再重置等待或制造「彻底挂了」的错觉。 -->
          <p v-if="initWaitSeconds > 0" class="stage-card__hint stage-card__hint--wait" role="timer">
            已等待 {{ initWaitSeconds }} 秒
          </p>
          <p v-if="initRetrying" class="stage-card__hint" role="status">
            正在接回本次生成，请稍等…
          </p>
          <p v-else-if="initStuck" class="stage-card__hint">
            已等待较久，可能仍在生成。可以继续等待，或重新尝试接回本次生成。
          </p>
          <p v-else-if="initSlow" class="stage-card__hint">
            首次准备可能需要 40–60 秒，还在生成，会自动继续…
          </p>
          <!-- 返回常驻（移动端头部返回键被隐藏）；长时间无响应再亮出重试，页面不无出口 -->
          <div class="stage-card__actions">
            <button v-if="initStuck" type="button" class="btn-primary" @click="emit('retry')">重新尝试</button>
            <button type="button" class="btn-ghost" @click="emit('back')">‹ 返回路径详情</button>
          </div>
        </div>
        <div class="tutor__scroll stage-skel__scroll" aria-hidden="true">
          <div class="stage-skel__chat">
            <div class="stage-skel__msg stage-skel__msg--ai"><i></i><i></i><i style="width: 56%"></i></div>
            <div class="stage-skel__msg stage-skel__msg--user"><i></i><i style="width: 68%"></i></div>
            <div class="stage-skel__msg stage-skel__msg--ai"><i></i><i></i><i style="width: 46%"></i></div>
          </div>
        </div>
        <div class="composer stage-skel__composer" aria-hidden="true">
          <div class="composer__box stage-skel__composer-box">
            <i class="stage-skel__composer-line"></i>
            <b class="stage-skel__composer-send"></b>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  initStuck: boolean;
  initSlow: boolean;
  initRetrying: boolean;
  initWaitSeconds: number;
}>();

const emit = defineEmits<{
  (e: 'retry'): void;
  (e: 'back'): void;
}>();
</script>
