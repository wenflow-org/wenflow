<template>
  <!-- 2026-11-25 学生端减法：顶部常驻的 3 个知识点胶囊撤除。
       知识点入口保留在页头右侧「知识点 N/M」浮窗里，首屏只留开场白。 -->
  <!-- 课堂阶段条（课堂阶段协议，2026-11-26）：课走到哪一步 + 板书入口。
       板书只随版本变化重发（同一版不重复下发），往下聊几轮就滚出视野——这里给一个常驻入口。 -->
  <div v-if="phaseModeBadge || currentBoard || sessionMistakes.length || knowledgePoints.length" class="lessonbar">
    <!-- 2026-12-18 用户走查：课堂环节进度不再占顶部一行（≤520 时会被挤成整行「进入」，
         带板宽屏又和「要点」抢同一行）——收进「本节要点」浮层，复用阶段步样式。 -->
    <span
      v-if="phaseModeBadge"
      class="lessonbar__badge"
      :title="phaseModeBadge.title"
    >{{ phaseModeBadge.label }}</span>
    <button
      v-if="!completed && !isDialoguePhase && lessonPhase?.gapKcs?.length"
      type="button"
      class="lessonbar__gaps"
      :aria-expanded="gapsOpen"
      :aria-label="`待自测 ${lessonPhase.gapKcs.length} 个：${lessonPhase.gapKcs.join('、')}`"
      :title="lessonPhase.gapKcs.join('、')"
      @click="emit('update:gapsOpen', !gapsOpen); emit('update:kpOpen', false)"
    >待自测 {{ lessonPhase.gapKcs.length }} 个</button>
    <button
      v-if="sessionMistakes.length"
      type="button"
      class="lessonbar__mistakes"
      :aria-expanded="mistakesOpen"
      @click="emit('update:mistakesOpen', !mistakesOpen); emit('update:kpOpen', false)"
    >本课错题 ({{ sessionMistakes.length }})</button>
    <button
      v-if="knowledgePoints.length"
      :ref="registerKpBtn"
      type="button"
      class="learn__kpbtn lessonbar__kp"
      :aria-label="`本节要点 ${displayMasteredCount}/${knowledgePoints.length}${gapKcCount ? `，待自测 ${gapKcCount} 个` : ''}${kpProgressHint ? `，${kpProgressHint}` : ''}，${kpOpen ? '收起' : '打开'}要点面板`"
      :aria-expanded="kpOpen"
      aria-controls="learn-kp-panel"
      :title="gapKcCount ? lessonPhase?.gapKcs?.join('、') : '本节要点进度'"
      @click="toggleKp"
    ><span class="learn__kpbtn-text">要点</span><b>{{ displayMasteredCount }}/{{ knowledgePoints.length }}</b>
      <!-- 2026-12-23 用户走查：学生连答 6 轮、每个点都到 75–80%，右上角却一直「0/2」，
           读起来像「什么都没学会」。掌握数仍按 mastered 口径（不改判定），旁边补一个
           进行中的加权进度，让读数诚实反映「在推进，只是还没到掌握」。 -->
      <i v-if="kpProgressHint" class="lessonbar__kp-progress">{{ weightedProgressPct }}%</i>
    </button>
    <button
      v-if="currentBoard"
      type="button"
      class="lessonbar__board"
      :class="{ 'lessonbar__board--unread': boardUnread }"
      aria-haspopup="dialog"
      :aria-label="boardUnread ? '板书（有新内容）' : '板书'"
      @click="openBoard"
    >
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 5.5h16v11H4zM8 20h8M12 16.5V20"/></svg>
      <span class="lessonbar__board-text">板书</span>
      <i v-if="boardUnread" class="lessonbar__board-dot" aria-hidden="true"></i>
    </button>
    <!-- 知识点浮窗：2026-12-12 头部收口后，入口搬进阶段条，浮窗跟着搬进来——
         阶段条 position:sticky 本身就是定位框，浮窗吊在整条下方、右对齐；
         宽度按视口收敛，移动端也不会从左侧溢出屏幕。 -->
    <!-- 窄屏遮罩（2026-11-06 走查）：面板浮在聊天气泡上，边缘字压字；点遮罩即收起 -->
    <div v-if="kpOpen" class="kp-mask" aria-hidden="true" @click="toggleKp"></div>
    <aside v-if="knowledgePoints.length" id="learn-kp-panel" :ref="registerKpPanel" class="kp" :class="{ 'kp--open': kpOpen, 'kp--graph': kpView === 'graph' }" :style="kpLeft != null ? { left: `${kpLeft}px` } : undefined">
      <button type="button" class="kp__head" :aria-expanded="kpOpen" @click="toggleKp">
        <span class="kp__head-main">
          <!-- 标题左侧的空心圆环撤除（2026-11-06 走查）：它和下方每条知识点前的进度圈
               长得一模一样，标题因此读成「一个列表项」；进度秤已在下面那条进度条里 -->
          <strong>本节要点</strong>
        </span>
        <span class="kp__head-meta">
          <!-- 外面按钮已写「本节要点 0/2」；面板里只要纯文字读数，不要胶囊底与 ▾ 三角 -->
          <span
            class="kp__chip kp__chip--mastered"
            :class="{ 'kp__chip--empty': !displayMasteredCount, 'kp__chip--none': !knowledgePoints.length }"
          >{{ displayMasteredCount }}/{{ knowledgePoints.length }} 已掌握</span>
          <svg class="kp__head-close" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
        </span>
      </button>
      <div class="kp__body">
        <!-- 课堂环节进度（原顶部一行）：放进要点浮层，复用阶段步的圆点/当前态/点击回看。 -->
        <div v-if="phaseSteps.length" class="kp__phase" aria-label="课堂进度">
          <span class="kp__phase-label">课堂进度</span>
          <ol class="lessonbar__steps kp__phase-steps">
            <li
              v-for="step in phaseSteps"
              :key="step.phase"
              class="lessonbar__step kp__phase-step"
              :class="{ 'is-done': step.done, 'is-current': step.current, 'is-skipped': step.skipped, 'is-clickable': step.done || step.current }"
              :aria-current="step.current ? 'step' : undefined"
              :aria-label="step.skipped ? `${step.label}：未进行` : undefined"
              @click="jumpPhase(step)"
            >
              <span class="lessonbar__dot" aria-hidden="true"></span>
              <span class="lessonbar__name">{{ step.label }}</span>
              <span
                v-if="step.current && step.detail"
                class="lessonbar__detail"
                :title="currentSegmentTitle ? `当前段：${currentSegmentTitle}` : undefined"
              >{{ step.detail }}</span>
            </li>
          </ol>
        </div>
        <div v-if="lessonAnchor" class="kp__anchor">
          <span class="kp__anchor-label">本节聚焦</span>
          <p class="kp__anchor-q">{{ lessonAnchor.mainQuestion }}</p>
          <ul v-if="lessonAnchor.criteria.length" class="kp__anchor-list">
            <li v-for="c in lessonAnchor.criteria" :key="c.id">{{ c.text }}</li>
          </ul>
        </div>
        <div class="kp__bar"><i :style="{ width: weightedProgressPct + '%' }"></i></div>
        <!-- 视图切换：列表（默认）/ 图谱。图谱按需加载——只在切过去时才发请求 -->
        <div class="kp__views" role="tablist" aria-label="知识点视图" @keydown="onKpViewKeydown">
          <button
            type="button" role="tab" class="kp__view"
            :class="{ 'kp__view--on': kpView === 'list' }"
            :aria-selected="kpView === 'list'"
            :tabindex="kpView === 'list' ? 0 : -1"
            @click="emit('update:kpView', 'list')"
          >列表</button>
          <button
            type="button" role="tab" class="kp__view"
            :class="{ 'kp__view--on': kpView === 'graph' }"
            :aria-selected="kpView === 'graph'"
            :tabindex="kpView === 'graph' ? 0 : -1"
            @click="switchKpToGraph"
          >图谱</button>
        </div>
        <!-- 图谱视图（2026-12-14 用户反馈）：上一版把这里降级成「关系列表」，
             用户明确要的是图。面板在切到图谱时加宽到 540px 再画力导图——
             380px 里 5 个概念的长标签会压连线，540px 足够铺开；
             仍保留「查看完整图谱」作为大图出口。 -->
        <template v-if="kpView === 'graph'">
          <p v-if="graphError" class="kp__hint kp__hint--err">{{ graphError }}</p>
          <MkLoading v-else-if="graphLoading" inline />
          <p v-else-if="!graphNodes.length" class="kp__hint">暂无概念图，可先切回「列表」查看。</p>
          <MkGraph
            v-else
            :nodes="graphNodes"
            :edges="graphEdges"
            :theme="kpGraphTheme"
            :highlight-ids="kpHighlightIds"
            :selected-id="kpSelected?.id ?? null"
            height="360px"
            @select="emit('update:kpSelected', $event)"
          />
          <p v-if="kpSelected" class="kp__hint kp__hint--sel">
            {{ kpSelected.label }} ·
            {{ kpSelected.masteryScore === null || kpSelected.masteryScore === undefined ? '未评估' : Math.round(kpSelected.masteryScore * 100) + '%' }}
          </p>
          <p v-if="graphMeta" class="kp__hint">
            {{ graphMeta.nodeCount }} 个概念 · {{ graphMeta.edgeCount }} 条关系
            <router-link :to="pathId ? { path: '/knowledge-map', query: { pathId } } : '/knowledge-map'" class="kp__more">查看完整图谱 →</router-link>
          </p>
        </template>
        <ol v-else class="kp__list">
          <li v-for="(kp, i) in knowledgePoints" :key="kp.id || i" class="kp__item" :class="kpCls(kp)">
            <span class="kp__mark">
              <svg v-if="isMastered(kp)" viewBox="0 0 24 24" width="10" height="10"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
              <i v-else></i>
            </span>
            <div class="kp__name">
              <strong>{{ kp.name || kp.title }}</strong>
              <small>
                {{ kpStatusText(kp) }}
                <span
                  v-if="!isDialoguePhase && gapKcSet.has(String(kp.name || kp.title || '').trim())"
                  class="kp__need"
                >待自测</span>
              </small>
            </div>
          </li>
        </ol>
        <!-- 课堂补充发现（只读候选层，A11）：数据来自 concept-graph 的 emergentCandidates（父级传入优先，缺省时
             展开本节要点浮层后按当前 pathId 懒加载，失败/无数据 fail-open 不显示）。仅作线索、待验证、
             不计入本课目标与掌握度；无候选时组件自身不渲染，老调用方/老测试零影响。 -->
        <EmergentCandidatesPanel
          v-if="kpOpen && candidates.length"
          class="kp__emergent"
          :candidates="candidates"
          audience="teacher"
          variant="popover"
          :theme="kpGraphTheme"
        />
      </div>
    </aside>
  <MistakesDrawer
    v-if="mistakesOpen && sessionMistakes.length"
    :mistakes="sessionMistakes"
    @close="emit('update:mistakesOpen', false)"
  />
  <GapsDrawer
    v-if="gapsOpen && !completed && !isDialoguePhase && lessonPhase?.gapKcs?.length"
    :gap-kcs="lessonPhase.gapKcs"
    :phase="lessonPhase.phase"
    :scaffold-reclaimed="lessonPhase.scaffoldReclaimed"
    :disabled="typing || finalizing || checkpointPending"
    @close="emit('update:gapsOpen', false)"
    @send="emit('gaps-send', $event)"
  />

  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import MkLoading from '@/components/mk/MkLoading.vue';
import EmergentCandidatesPanel from '@/components/mk/EmergentCandidatesPanel.vue';
import type { EmergentCandidate } from '@/components/mk/EmergentCandidatesPanel.vue';
import type { MkGraphEdge, MkGraphNode } from '@/components/mk/MkGraph.vue';
import { learningAPI } from '@/api/learning';
import type { LessonPhaseName, LessonPhaseSummary } from '@/api/aiTeaching';
import type { TeachingFigure as TeachingFigurePayload } from '@/views/learner/learningChat';
import MistakesDrawer from './MistakesDrawer.vue';
import GapsDrawer from './GapsDrawer.vue';

type KnowledgePointShape = {
  id?: string;
  name?: string;
  title?: string;
  status?: string;
  progress?: number;
};
type LessonAnchorShape = {
  mainQuestion: string;
  criteria: Array<{ id: string; text: string }>;
};
type MistakeShape = {
  checkpointId: string;
  question?: string;
  title?: string;
  userAnswer: string;
  explanation?: string | null;
};

const MkGraph = defineAsyncComponent(() => import('@/components/mk/MkGraph.vue'));

const props = withDefaults(defineProps<{
  /** 课堂涌现候选（可选；父级已有 concept-graph 数据时可传入；缺省时展开要点浮层后按 pathId 懒加载）。 */
  emergentCandidates?: EmergentCandidate[];
  lessonPhase: LessonPhaseSummary | null;
  currentBoard: TeachingFigurePayload | null;
  sessionMistakes: MistakeShape[];
  knowledgePoints: KnowledgePointShape[];
  phaseSteps: Array<{ phase: LessonPhaseName; label: string; done: boolean; current: boolean; skipped: boolean; detail?: string }>;
  currentSegmentTitle: string;
  phaseModeBadge: { label: string; title: string } | null;
  completed: boolean;
  isDialoguePhase: boolean;
  gapsOpen: boolean;
  mistakesOpen: boolean;
  kpOpen: boolean;
  displayMasteredCount: number;
  gapKcCount: number;
  toggleKp: () => void;
  kpLeft: number | null;
  kpView: 'list' | 'graph';
  lessonAnchor: LessonAnchorShape | null;
  /** 加权进度（0-100，按各点 progress 均值）：掌握数还停在 0 时给读数一个「在推进」的说法 */
  weightedProgressPct: number;
  graphError: string;
  graphLoading: boolean;
  graphNodes: MkGraphNode[];
  graphEdges: MkGraphEdge[];
  kpGraphTheme: 'light' | 'dark';
  kpHighlightIds: string[];
  kpSelected: MkGraphNode | null;
  graphMeta: { nodeCount: number; edgeCount: number; totalConcepts: number; truncated: boolean } | null;
  pathId: string;
  kpCls: (kp: KnowledgePointShape) => Record<string, boolean>;
  isMastered: (kp: KnowledgePointShape) => boolean;
  kpStatusText: (kp: KnowledgePointShape) => string;
  gapKcSet: Set<string>;
  onKpViewKeydown: (event: KeyboardEvent) => void;
  switchKpToGraph: () => void;
  typing: boolean;
  finalizing: boolean;
  checkpointPending: boolean;
  registerKpBtn: (el: unknown) => void;
  registerKpPanel: (el: unknown) => void;
}>(), {
  emergentCandidates: () => [],
});

const emit = defineEmits<{
  (e: 'scroll-to-phase', phase: LessonPhaseName): void;
  (e: 'update:gapsOpen', value: boolean): void;
  (e: 'update:mistakesOpen', value: boolean): void;
  (e: 'update:kpOpen', value: boolean): void;
  (e: 'update:kpView', value: 'list' | 'graph'): void;
  (e: 'update:kpSelected', value: MkGraphNode | null): void;
  (e: 'open-board'): void;
  (e: 'gaps-send', text: string): void;
}>();

/* 移动端不再在对话里贴板书提醒：有新板书时给右上角「板书」入口点一个蓝点；
   点开灯箱即消；宽屏左栏常显板书时不重复提醒。
   2026-12-23 用户走查：旧实现 watch 的是 currentBoard **对象引用**——每轮 r.board
   重新下发都会换成新对象（spec 一个字没变），于是 Turn 2–7 每轮都亮蓝点，点开却是
   同一块板。现在只认 boardRevision：比「已读版本」大才亮，读哪块就记哪块。 */
/** 掌握数之外的第二读数：还没全部掌握、但已有实质进度时给百分比（全掌握则不重复说）。 */
const kpProgressHint = computed(() => {
  const total = props.knowledgePoints.length;
  if (!total) return '';
  if (props.displayMasteredCount >= total) return '';
  const pct = Math.round(Number(props.weightedProgressPct) || 0);
  return pct > 0 ? `${pct}%` : '';
});

const boardUnread = ref(false);
/** 已读到的板版本（0 = 还没读过任何一版；null revision 的老数据按「首见即已读」处理） */
let seenBoardRevision = 0;
function isWideScreen(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(min-width: 1200px)').matches;
}
function syncBoardUnread(board: TeachingFigurePayload | null): void {
  if (!board) {
    boardUnread.value = false;
    return;
  }
  const revision = Number(board.boardRevision);
  // 宽屏左栏常显板书，右上角不再重复提醒
  if (isWideScreen()) {
    boardUnread.value = false;
    if (Number.isFinite(revision)) seenBoardRevision = Math.max(seenBoardRevision, revision);
    return;
  }
  // 没有 revision 的旧载荷（历史会话）：首见不闪灯，避免又回到「每轮都亮」
  if (!Number.isFinite(revision)) {
    boardUnread.value = false;
    return;
  }
  boardUnread.value = revision > seenBoardRevision;
}
watch(
  () => [props.currentBoard?.boardRevision, props.currentBoard?.kind] as const,
  () => syncBoardUnread(props.currentBoard),
  { immediate: true },
);
function openBoard() {
  const revision = Number(props.currentBoard?.boardRevision);
  if (Number.isFinite(revision)) seenBoardRevision = Math.max(seenBoardRevision, revision);
  boardUnread.value = false;
  emit('open-board');
}
function jumpPhase(step: { phase: LessonPhaseName; done: boolean; current: boolean }) {
  if (!step.done && !step.current) return;
  emit('scroll-to-phase', step.phase);
  if (props.kpOpen) props.toggleKp();
}

/* ---------- 课堂补充发现（A11，只读候选层） ----------
   数据源：concept-graph 的 data.emergentCandidates。父级若已持有并传入 emergentCandidates 则直接用；
   否则在「本节要点」浮层展开时按当前 pathId 懒加载一次（只读 GET，不写库、不改本课目标）。
   失败/超时/无字段 → fail-open 为空（候选层不显示），绝不影响要点/图谱本身的展示与交互；
   pathId 切换时丢弃过期响应，避免把上一路径的候选显示到当前课。 */
const loadedCandidates = ref<EmergentCandidate[]>([]);
const candidatesLoadedFor = ref('');
const candidates = computed<EmergentCandidate[]>(() => (
  Array.isArray(props.emergentCandidates) && props.emergentCandidates.length > 0
    ? props.emergentCandidates
    : loadedCandidates.value
));
async function loadEmergentCandidates(pathId: string): Promise<void> {
  if (!pathId || candidatesLoadedFor.value === pathId) return;
  candidatesLoadedFor.value = pathId;
  try {
    const data = (await learningAPI.getConceptGraph({ pathId })) as { emergentCandidates?: EmergentCandidate[] } | null;
    if (candidatesLoadedFor.value !== pathId) return;
    loadedCandidates.value = Array.isArray(data?.emergentCandidates) ? data!.emergentCandidates! : [];
  } catch {
    // 失败允许下次展开重试；不弹错、不写 console，不影响要点
    if (candidatesLoadedFor.value === pathId) candidatesLoadedFor.value = '';
  }
}
watch(
  () => [props.kpOpen, props.pathId] as const,
  ([open, pathId]) => {
    const pid = String(pathId || '');
    if (!open || !pid) return;
    // 父级已传入候选（非空）时以父级数据为准，不再重复请求
    if (Array.isArray(props.emergentCandidates) && props.emergentCandidates.length > 0) return;
    if (candidatesLoadedFor.value && candidatesLoadedFor.value !== pid) loadedCandidates.value = [];
    void loadEmergentCandidates(pid);
  },
  { immediate: true },
);
</script>
