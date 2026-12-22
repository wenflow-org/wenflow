<template>
  <!-- 开场景卡片：resumed / 接续 / 重学 / 复习的结构化开场（取代模板双气泡的空转重复）。
       学员一旦开始互动/进入小测，大卡折叠成 40px 摘要条，把垂直空间还给对话流。 -->
  <!-- 续课（resume）压成一行轻提示（2026-12-05 课堂走查） -->
  <div v-if="openingScene && !openingSceneDone && openingScene.kind === 'resume'"
       class="resume-line">
    <span class="resume-line__where">
      <template v-if="resumeWhere">上次停在「{{ resumeWhere }}」</template>
      <template v-else>上次还没学完</template>
    </span>
    <button type="button" class="resume-line__go" :disabled="typing || actionBusy" @click="emit('start')">
      <span v-if="typing" class="spinner spinner--sm"></span>
      {{ scenePrimaryText }}
    </button>
    <button type="button" class="resume-line__restart" :disabled="typing || actionBusy" @click="emit('restart')">重新开始</button>
  </div>
  <div v-else-if="openingScene && !openingSceneDone && sceneCollapsed"
       class="oscene oscene--compact" :class="`oscene--${openingScene.kind || 'first'}`">
    <span class="oscene__tag">{{ sceneTag }}</span>
    <span class="oscene__compact-title" :title="sceneUnresolved.length ? `上次待巩固：${sceneUnresolved.join('、')}` : undefined">{{ openingScene.title || sceneDefaultTitle }}</span>
    <button type="button" class="oscene__expand" aria-expanded="false" @click="emit('update:sceneCollapsed', false)">展开详情 ▾</button>
  </div>
  <!-- 2026-12-19 头部降噪：标签+标题+主按钮并成一行；摘要最多两行；待巩固与基础提醒合成一块；
       去掉重复的 lead（有摘要时不再多说一句）与长 criteria 列表，把首屏还给老师正文。 -->
  <div v-else-if="openingScene && !openingSceneDone"
       class="oscene" :class="`oscene--${openingScene.kind || 'first'}`">
      <div class="oscene__head">
        <div class="oscene__heading">
          <div class="oscene__tag">{{ sceneTag }}</div>
          <h3 class="oscene__title">{{ displayTitle }}</h3>
        </div>
        <div class="oscene__actions">
          <button type="button" class="btn-primary" :disabled="typing || actionBusy" @click="emit('start')">
            <span v-if="typing" class="spinner spinner--sm"></span>
            {{ scenePrimaryText }}
          </button>
        </div>
      </div>
      <p v-if="sceneLead && !sceneSummary && openingScene.kind !== 'review'" class="oscene__lead">{{ sceneLead }}</p>
      <p v-if="sceneSummary" class="oscene__summary">{{ sceneSummary }}</p>
      <div v-if="sceneUnresolved.length || sceneMasteryWarn" class="oscene__chips">
        <span class="oscene__chip-label">待巩固</span>
        <span v-for="(u, ui) in sceneUnresolved" :key="ui" class="oscene__chip">{{ u }}</span>
        <span v-if="sceneMasteryWarn && !sceneUnresolved.length" class="oscene__warn"><span>基础提醒：</span>{{ sceneMasteryWarn }}</span>
      </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';

type OpeningSceneShape = {
  kind?: string;
  title?: string;
};
type LessonAnchorShape = {
  mainQuestion?: string;
  criteria?: Array<{ id: string; text: string }>;
};

const props = defineProps<{
  openingScene: OpeningSceneShape | null;
  openingSceneDone: boolean;
  sceneCollapsed: boolean;
  resumeWhere: string;
  scenePrimaryText: string;
  sceneTag: string;
  sceneDefaultTitle: string;
  sceneUnresolved: string[];
  lessonAnchor: LessonAnchorShape | null;
  sceneLead: string;
  sceneSummary: string;
  sceneMasteryWarn: string;
  typing: boolean;
  actionBusy: boolean;
}>();

const emit = defineEmits<{
  (e: 'start'): void;
  (e: 'restart'): void;
  (e: 'update:sceneCollapsed', value: boolean): void;
}>();

/* 今日复习：后端标题自带「今日复习 ·」前缀，与标签重复；展示层去掉，只留主题。 */
const displayTitle = computed(() => {
  const raw = String(props.openingScene?.title || props.sceneDefaultTitle || '').trim();
  if (props.openingScene?.kind === 'review') {
    return raw.replace(/^今日复习\s*[·・\-—:：]\s*/, '') || '回捞快忘的知识点';
  }
  return raw;
});
</script>
