<template>
  <!-- 桌面常驻板书区（2026-11-26 空间邻近）：有板书的任务课在宽屏下左板右聊，
       讲解句与它指的行同屏；窄屏仍用阶段条里的「板书」弹层（不挤压对话）。 -->
  <aside v-if="hasSideRail" class="boardrail" aria-label="课堂辅助区">
    <!-- 左栏顶栏收成一行（2026-12-05 课堂走查）：原来是「板书与材料」+ 下一行「材料正文/展开材料」
         上下两行说同一件事，右边还挂一个「当前段：…」——同一句话在左栏标题、右栏阶段条、
         续课卡里各出现一遍。现在一行只放三件可操作的东西：看的是什么、材料开合、放大。
         「当前段」全屏只在阶段条保留一处，左栏不再挂它（板书看的是全课结构，不挂当前段）。 -->
    <div class="boardrail__head">
      <span class="boardrail__title">{{ currentBoard ? '板书' : (openingMaterial?.title || '本课材料') }}</span>
      <div class="boardrail__head-right">
        <button
          v-if="currentBoard && openingMaterial"
          type="button"
          class="boardrail__tab"
          :class="{ 'boardrail__tab--on': materialRailExpanded }"
          :aria-expanded="materialRailExpanded"
          title="查看本课材料"
          aria-label="查看本课材料"
          @click="emit('update:materialRailExpanded', !materialRailExpanded)"
        >看材料</button>
        <button
          v-if="currentBoard"
          type="button"
          class="boardrail__expand-btn"
          title="放大查看板书"
          @click="emit('open-board')"
        >放大</button>
      </div>
    </div>
    <!-- 材料：没有板书时它就是左栏主体（常显）；有板书时由顶栏「材料」开合，让位给板书 -->
    <div v-if="openingMaterial" class="boardrail__material" :class="{ 'boardrail__material--compact': !!currentBoard }">
      <div
        v-if="!currentBoard || materialRailExpanded"
        class="boardrail__material-scroll"
        :class="{ 'boardrail__material-scroll--cowork': !!currentBoard }"
        :tabindex="isLongOpeningMaterial ? 0 : undefined"
        :role="isLongOpeningMaterial ? 'region' : undefined"
        :aria-label="isLongOpeningMaterial ? `${openingMaterial.title || '本课材料'}正文，可滚动阅读` : undefined"
      >
        <div class="boardrail__material-body boardrail__material-doc">
          <template v-for="(block, bi) in materialBlocks" :key="bi">
            <h4 v-if="block.kind === 'heading'" class="boardrail__mat-heading">{{ block.text }}</h4>
            <div v-else-if="block.kind === 'item'" class="boardrail__mat-item">
              <span class="boardrail__mat-badge">{{ block.label }}</span>
              <span class="boardrail__mat-text">{{ block.text }}</span>
            </div>
            <p v-else class="boardrail__mat-para">{{ block.text }}</p>
          </template>
        </div>
      </div>
    </div>
    <!-- 下方：常驻白板（仅宽屏 ≥1200 挂载：窄屏下 .boardrail 是 display:none，
         仍挂载会白跑 VisualCanvasSandbox iframe，零宽 watchdog 反复重挂，手机板书加载被拖慢；
         窄屏统一走右上角「板书」灯箱，只渲染一份 iframe） -->
    <template v-if="currentBoard && boardWide">
      <div class="boardrail__body">
        <div v-if="!!checkpoint && !boardQuizExpanded" class="boardrail__quiz-pause">
          <p>作答中，板书已暂收</p>
          <button type="button" class="boardrail__quiz-btn" @click="emit('update:boardQuizExpanded', true)">展开对照</button>
        </div>
        <template v-else>
          <div v-if="!!checkpoint" class="boardrail__quiz-bar">
            <span>正在对照板书</span>
            <button type="button" class="boardrail__quiz-btn" @click="emit('update:boardQuizExpanded', false)">收起板书</button>
          </div>
          <TeachingFigure :figure="currentBoard" :focus-segment="boardFocusSegment" no-zoom />
        </template>
      </div>
      <!-- 「点条目追问」整块删掉（2026-12-05 课堂走查）：板书本来就是 4 张独立卡片，
           卡片标题就在板上，底下再照抄成 4 颗按钮既占一块版面、又让学生把同一句话读两遍。
           想追问，直接在输入框里说哪一张即可。 -->
    </template>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import TeachingFigure from '@/components/TeachingFigure.vue';
import type { TeachingFigure as TeachingFigurePayload } from '@/views/learner/learningChat';

const props = defineProps<{
  hasSideRail: boolean;
  boardWide: boolean;
  currentBoard: TeachingFigurePayload | null;
  openingMaterial: { title?: string; text: string } | null;
  materialRailExpanded: boolean;
  isLongOpeningMaterial: boolean;
  checkpoint: object | null;
  boardQuizExpanded: boolean;
  boardFocusSegment: number | null;
}>();

const emit = defineEmits<{
  (e: 'update:materialRailExpanded', value: boolean): void;
  (e: 'update:boardQuizExpanded', value: boolean): void;
  (e: 'open-board'): void;
}>();

type MaterialBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'item'; label: string; text: string }
  | { kind: 'paragraph'; text: string };

const materialBlocks = computed<MaterialBlock[]>(() => {
  const raw = String(props.openingMaterial?.text ?? '');
  if (!raw.trim()) return [];
  const blocks: MaterialBlock[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine
      .replace(/^【(?:示例单元|示例材料|练习材料)】\s*/g, '')
      .replace(/^练习材料[：:]\s*/g, '')
      .trim();
    if (!line) continue;
    if (line === '【当场练】') {
      blocks.push({ kind: 'heading', text: '延伸案例' });
      continue;
    }
    const labeled = line.match(/^((?:说法|方案|案例|情境|条目|示例|样本|观点)[一二三四五六七八九十\dA-Z]+)[：:]\s*(.+)$/);
    if (labeled) {
      blocks.push({ kind: 'item', label: labeled[1], text: labeled[2].trim() });
      continue;
    }
    const numbered = line.match(/^(\d{1,2})[.)、]\s*(.+)$/);
    if (numbered) {
      blocks.push({ kind: 'item', label: numbered[1], text: numbered[2].trim() });
      continue;
    }
    if (line.length <= 18 && /[：:]$/.test(line)) {
      blocks.push({ kind: 'heading', text: line.replace(/[：:]$/, '') });
      continue;
    }
    blocks.push({ kind: 'paragraph', text: line });
  }
  return blocks;
});
</script>
