<template>
  <!-- 板书灯箱：全页**唯一**的板书放大层（2026-12-05 走查）。
       此前左栏「放大」和板书右下角的「点击放大」各挂一套：
       点「放大」只弹出一张和侧栏差不多窄的竖卡（因为灯箱里又放了一个
       仍带「点击放大」的 TeachingFigure），再点它才在弹窗上叠出第二层
       宽表——两层遮罩套娃、顶层没有明确关闭键。
       现在：灯箱只负责开一层，里面的 TeachingFigure 用 noZoom 关掉它自己的
       放大入口与「点击放大」角标；zoomWidth 让对照表按灯箱可用宽排成完整横表
       （而不是沿用卡内的窄版竖排）。关闭有三条路：右上角按钮 / 遮罩 / Esc。 -->
  <Teleport to="body">
    <div v-if="boardOpen && currentBoard" class="boardmodal" role="dialog" aria-modal="true" aria-labelledby="boardmodal-title" @click.self="emit('close')">
      <div class="boardmodal__panel">
        <header class="boardmodal__head">
          <h2 id="boardmodal-title" class="boardmodal__title">本课板书</h2>
          <button type="button" class="boardmodal__close" aria-label="关闭板书" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
          </button>
        </header>
        <div class="boardmodal__body">
          <TeachingFigure :figure="currentBoard" :focus-segment="boardFocusSegment" :zoom-width="boardZoomWidth" no-zoom />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import TeachingFigure from '@/components/TeachingFigure.vue';
import type { TeachingFigure as TeachingFigurePayload } from '@/views/learner/learningChat';

defineProps<{
  boardOpen: boolean;
  currentBoard: TeachingFigurePayload | null;
  boardFocusSegment: number | null;
  boardZoomWidth: number;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();
</script>
