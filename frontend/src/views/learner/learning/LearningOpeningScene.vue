<template>
  <!-- 开场景卡片：resumed / 接续 / 重学 / 复习 的结构化开场（取代模板双气泡的空转重复）。
       学员一旦开始互动/进入小测，大卡折叠成 40px 摘要条，把垂直空间还给对话流。 -->
  <!-- 续课（resume）压成一行轻提示（2026-12-05 课堂走查）：
       原来那张六行卡里有三处在复读或剧透——`继续上次` 与 `从上次离开的地方接着学` 同义；
       `本节要解决：…` 照抄顶部大标题；带括号举例的 criteria 既和「本节要点」重复，
       又把答案先说了。真正只有一条信息有用：上次停在哪。 -->
  <div v-if="openingScene && !openingSceneDone && openingScene.kind === 'resume'"
       class="resume-line">
    <span class="resume-line__where">
      <template v-if="resumeWhere">上次停在「{{ resumeWhere }}」</template>
      <template v-else>接着上次继续</template>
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
    <span class="oscene__compact-title">{{ openingScene.title || sceneDefaultTitle }}</span>
    <span v-if="sceneUnresolved.length" class="oscene__compact-note">上次待巩固：{{ sceneUnresolved.join('、') }}</span>
    <button type="button" class="oscene__expand" @click="emit('update:sceneCollapsed', false)">展开详情 ▾</button>
  </div>
  <div v-else-if="openingScene && !openingSceneDone"
       class="oscene" :class="`oscene--${openingScene.kind || 'first'}`">
      <div class="oscene__head">
        <div class="oscene__tag">{{ sceneTag }}</div>
        <h3 class="oscene__title">{{ openingScene.title || sceneDefaultTitle }}</h3>
      </div>
      <div v-if="lessonAnchor?.mainQuestion" class="oscene__anchor">
        <p class="oscene__anchor-q"><b>本节要解决：</b>{{ lessonAnchor.mainQuestion }}</p>
        <ul v-if="lessonAnchor.criteria?.length" class="oscene__anchor-list">
          <li v-for="c in lessonAnchor.criteria.slice(0, 3)" :key="c.id">{{ c.text }}</li>
        </ul>
      </div>
      <p v-if="sceneLead" class="oscene__lead">{{ sceneLead }}</p>
      <p v-if="sceneSummary" class="oscene__summary">{{ sceneSummary }}</p>
      <div v-if="sceneUnresolved.length" class="oscene__chips">
        <span class="oscene__chip-label">上次待巩固</span>
        <span v-for="(u, ui) in sceneUnresolved" :key="ui" class="oscene__chip">{{ u }}</span>
      </div>
      <div v-if="sceneMasteryWarn.length" class="oscene__warn">
        <span>前序基础提醒：</span>{{ sceneMasteryWarn }}
      </div>
      <!-- 主行动与弱出口同一行：破坏性的「重新开始」仍降级为文字链接，
           但不再孤零零掉到卡片左下角（2026-11-20 恢复卡走查）。 -->
      <div class="oscene__actions">
        <button type="button" class="btn-primary" :disabled="typing || actionBusy" @click="emit('start')">
          <span v-if="typing" class="spinner spinner--sm"></span>
          {{ scenePrimaryText }}
        </button>
        <button
          v-if="openingScene.kind === 'resume'"
          type="button"
          class="oscene__restart"
          :disabled="typing || actionBusy"
          @click="emit('restart')"
        >重新开始</button>
      </div>
  </div>
</template>

<script setup lang="ts">
type OpeningSceneShape = {
  kind?: string;
  title?: string;
};
type LessonAnchorShape = {
  mainQuestion?: string;
  criteria?: Array<{ id: string; text: string }>;
};

defineProps<{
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
</script>
