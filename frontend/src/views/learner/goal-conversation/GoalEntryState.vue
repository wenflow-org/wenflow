<!--
  目标规划入口态（尚未开始对话）。

  2026-12-14 从 V2GoalConversation.vue 模板分区抽出：标题 → 输入大卡 → 灵感胶囊 →
  恢复卡 → 最近会话。结构与文案逐字保持不变；输入值、挂载资料与计数通过 v-model
  与父级共享（双视图互斥渲染，共用同一份草稿与挂载列表）。
-->
<template>
  <main ref="entryEl" class="entry">
    <div class="entry__hero">
      <div class="entry__hero-text">
        <h1>从一件真实的小事开始</h1>
        <p>说说你想解决什么，越具体越好。</p>
      </div>
    </div>

    <!-- GL-03（2027-01-01）：恢复失败不再只弹顶部 toast 并停留在坏 URL；入口内联错误条 + 重试，
         重试走原 cid 重新拉取，不会因地址栏已清理而丢失目标。 -->
    <div v-if="resumeFailure" class="errorbar errorbar--resume" role="alert">
      <span class="errorbar__text">{{ resumeFailure }}</span>
      <button type="button" class="errorbar__retry" @click="retryResume">重试</button>
    </div>

    <!-- stopped 与 failed 并行：主动停止不是「连接失败」，用独立文案（useGoalLive.stopped） -->
    <div v-if="live.failed === 'start' && !live.stopped" class="errorbar">
      {{ live.startFailureMessage }}<button type="button" class="errorbar__retry" @click="doRetry">重试</button>
    </div>
    <div v-else-if="live.stopped" class="errorbar" role="status">
      {{ stoppedWaitText }}<button type="button" class="errorbar__retry" :disabled="live.sending" @click="doRetry">{{ stoppedRetryLabel }}</button>
    </div>

    <!-- 入口态的独立生成胶囊已删（2026-11-06 走查 图4）：它悬在「最近会话」与
         「试试这些方向」中间，既不说清是哪条会话在生成，也和上方列表抢同一块留白。
         状态改由「最近会话」对应行的时间位承接（见 .recent__gen）。
         跨刷新常驻的跟踪本身不变（genTrack/轮询/setGoalGenTracking 照旧）。 -->

    <!-- 顺序重排（2026-11-07 用户走查）：原序「标题 → 示例方向 → 输入框」里，
         「试试这些方向」横在引导语与输入框之间——用户顺着标题往下找输入框，半路先撞上
         一排示例，视线被引走去读例子、再折回输入框。输入框是这一页唯一的主操作，
         必须紧贴标题（现代 AI 首页范式：居中标题 → 输入大卡 → 底部轻量胶囊）。
         示例方向随之下移成一行 32px 浅胶囊，与 110px 的输入大卡拉开 ~3:1 体量差。 -->
    <!-- 资料附件层：回形针内置输入框，已传资料以 chips 浮在输入框上方；输入框本身是拖放目标 -->
    <div
      class="composer composer--entry"
      @dragenter.prevent="onBoxDragEnter"
      @dragover.prevent="onBoxDragOver"
      @dragleave.prevent="onBoxDragLeave"
      @drop.prevent="onBoxDrop"
    >
      <MaterialUploadArea ref="uploadRef" v-model="attachedMaterials" @change="materialCount = $event" />
      <label class="visually-hidden" for="goal-entry-input">你想解决什么</label>
      <div class="composer__box" :class="{ 'composer__box--dropping': boxDropping }">
        <button
          type="button"
          class="composer__attach"
          aria-label="添加资料"
          :title="ATTACH_HINT"
          @click="uploadRef?.openPicker()"
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M16.5 6v11.5a4 4 0 0 1-8 0V6a2.5 2.5 0 0 1 5 0v10.5a1 1 0 0 1-2 0V6H10v10.5a2.5 2.5 0 0 0 5 0V6a4 4 0 0 0-8 0v11.5a5.5 5.5 0 0 0 11 0V6z"/></svg>
          <span class="composer__attach-label">资料</span>
          <span v-if="materialCount" class="composer__attach-count">{{ materialCount }}</span>
        </button>
        <textarea
          id="goal-entry-input"
          ref="entryInputEl"
          v-model="input"
          class="composer__textarea"
          aria-label="你想解决什么"
          rows="1"
          :maxlength="INPUT_MAX"
          :placeholder="entryPlaceholder"
          @keydown.enter.exact.prevent="doSend"
        ></textarea>
        <span v-if="boxDropping" class="composer__drop-hint">松开上传到资料</span>
        <button
          v-if="!live.sending"
          type="button"
          class="composer__send"
          :class="{ 'composer__send--off': !input.trim() }"
          :disabled="!input.trim()"
          aria-label="发送"
          @click="doSend"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M3 20v-6l8-2-8-2V4l19 8z"/></svg>
        </button>
        <button
          v-else
          type="button"
          class="composer__send composer__send--stop"
          aria-label="停止等待"
          :title="STOP_WAIT_HINT"
          @click="live.stop()"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
        </button>
      </div>
      <div v-if="!isNarrow" class="composer__hint">
        <span class="composer__hint-shortcut">{{ SEND_SHORTCUT_HINT }}</span>
        <!-- AI 声明并入输入框下方这一行（2026-11-07 用户走查 图2）：此前初始态另有一份
             沉在 .goal__foot（margin-top:auto 贴视口最底），1440p 高屏上离输入框几百像素，
             两句同义小字被拉成上下两团。这里与快捷键同行居中，全页只剩这一处声明。 -->
        <span class="composer__hint-sep" aria-hidden="true">·</span>
        <AiContentNote />
      </div>
    </div>

    <!-- 灵感胶囊：标签 + 3 条方向 + 换一批，同一行居中轻量排布（样式见 .entry__cards） -->
    <!-- R13-A：点灵感胶囊只把 seed 填入输入框并聚焦，不直接发请求；由用户确认后再发送。 -->
    <div class="entry__cards">
      <div class="entry__cards-head">
        <!-- R14（第一次来的非技术用户）：标签说清「点了会填进输入框、还能改」，不让例子被误读成
             必选模板/静态展示；人文类例子也在 title 里用大白话解释，保留多样性但不吓人。 -->
        <span class="entry__cards-title">试试这些</span>
        <button type="button" class="cards-nav__btn" title="换一批" aria-label="换一批" :disabled="live.sending" @click="shuffleScenes">
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
          <span class="cards-nav__label">换一批</span>
        </button>
      </div>
      <div class="entry__cards-list">
        <button v-for="c in displayScenes" :key="c.title" type="button" class="scene-card" :disabled="live.sending" :title="c.desc" :aria-label="`试试这个方向：${c.title}（只填入输入框，可继续修改）`" :style="{ '--sc-bg': c.bg }" @click="applySeed(c.seed)">
          <span class="scene-card__icon" aria-hidden="true" v-html="c.icon"></span>
          <span class="scene-card__body"><strong>{{ c.title }}</strong></span>
        </button>
      </div>
    </div>

    <button v-if="live.hasSession()" type="button" class="resume" @click="doResume">
      <span class="resume__dot" aria-hidden="true"></span>
      <span class="resume__tag">{{ live.failed === 'resume' ? '恢复失败' : '上次规划' }}</span>
      <span class="resume__title">{{ resumeTitle() }}</span>
      <span class="resume__go">继续规划 ›</span>
    </button>

    <!-- 最近会话（D14）：此前目标规划没有任何产品内回访入口——入口页无历史列表，
         其它页面只挂裸 /goal-conversation，深链 /goal-conversation/:id 可达但无处可点。
         本地记录最近几次会话的 id + 首句摘要，给出可点的深链回访入口。
         恢复卡正在显示的那条要从这里剔除：两块入口指向同一会话会让用户以为有两个规划。
         2026-11-07 用户走查：位置由输入框上方降为灵感胶囊下方的弱化单行条目——
         回访是次级动作，不该插在「标题 → 输入框」这条主动线中间。 -->
    <div v-if="visibleRecentGoals().length" class="recent">
      <div class="recent__head">
        <span class="recent__title">最近会话</span>
        <!-- GL-01 二次优化（2027-01-01 UX 复核）：原来那颗固定在 dock 上方的浮层胶囊
             在 390 会压住第 3 条最近会话中部、360 直接盖住第 1 条；改成标题行右侧的内联
             「还有 N 条 · 上滑查看 ↓」，不遮挡任何一行，数量按当前 dock 顶边实时数。 -->
        <button
          v-if="hiddenRecentCount > 0"
          type="button"
          class="recent__more"
          :aria-label="`还有 ${hiddenRecentCount} 条最近会话，点击下滑查看`"
          @click="scrollEntryDown"
        >还有 {{ hiddenRecentCount }} 条 · 上滑查看 <span aria-hidden="true">↓</span></button>
      </div>
      <ul class="recent__list">
        <li v-for="r in visibleRecentGoals()" :key="r.id" class="recent__row">
          <a
            :href="`/goal-conversation/${r.id}`"
            class="recent__item"
            @click.prevent="openRecentGoal(r.id)"
          >
            <span class="recent__preview">{{ r.preview }}</span>
            <!-- 正在生成的那条：把时间位换成蓝色状态字（2026-11-06 走查 图4）——
                 状态挂在「是哪条会话在生成」上，比一颗脱离上下文的孤立胶囊有信息量 -->
            <span v-if="isGeneratingRecent(r)" class="recent__gen">
              <i class="recent__gen-dot" aria-hidden="true"></i>生成路径中…
            </span>
            <span v-else class="recent__time">{{ recentTime(r.at) }}</span>
            <span class="recent__go" aria-hidden="true">›</span>
          </a>
          <!-- 手动移除入口（2026-11-17 用户反馈「没有清理删除之类的操作吗」）：
               本地列表此前只能靠新会话挤掉旧的、或打开失效会话时自动移除。
               只移除这条回访入口，不删除云端会话；hover/键盘聚焦时浮现，
               原位替换行尾的 ›。 -->
          <button
            type="button"
            class="recent__remove"
            :aria-label="`从最近会话移除：${r.preview}`"
            title="从最近会话移除"
            @click.prevent="removeRecentGoal(r)"
          ><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </li>
      </ul>
    </div>
    <!-- GL-01：窄屏入口由 .goal 自身滚动（壳层已为底部 dock 预留高度）。有最近会话被 dock
         挡住时提示已上移到标题行（.recent__more），不遮挡内容；仅在没有任何最近会话、
         页面仍溢出的边缘场景保留这颗兜底提示。 -->
    <button v-if="scrollHint && !visibleRecentGoals().length" type="button" class="entry__scroll-hint" @click="scrollEntryDown">
      还有内容，上滑查看 <span aria-hidden="true">↓</span>
    </button>
  </main>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AiContentNote from '@/components/AiContentNote.vue';
import MaterialUploadArea from '@/components/learning/MaterialUploadArea.vue';
import type { UploadedMaterial } from '@/api/materials';
import type { RecentGoalEntry } from '@/utils/recentGoals';
import type { useGoalLive } from '@/views/learner/useGoalLive';
import { ATTACH_HINT, INPUT_MAX, SEND_SHORTCUT_HINT, STOP_WAIT_HINT } from './goalConversationConstants';
import { useBoxDrag, type BoxUploadHandle } from '@/composables/learning/goal-conversation/useGoalMaterials';
import type { GoalScene } from './useGoalScenes';

const input = defineModel<string>('input', { required: true });
const attachedMaterials = defineModel<UploadedMaterial[]>('attachedMaterials', { required: true });
const materialCount = defineModel<number>('materialCount', { required: true });

defineProps<{
  live: ReturnType<typeof useGoalLive>;
  resumeFailure: string;
  retryResume: () => void;
  stoppedWaitText: string;
  stoppedRetryLabel: string;
  entryPlaceholder: string;
  displayScenes: GoalScene[];
  isNarrow: boolean;
  doSend: (e?: unknown) => void;
  doRetry: () => void;
  doResume: () => void;
  applySeed: (seed: string) => void;
  shuffleScenes: () => void;
  visibleRecentGoals: () => RecentGoalEntry[];
  resumeTitle: () => string;
  isGeneratingRecent: (entry: RecentGoalEntry) => boolean;
  recentTime: (at: number) => string;
  openRecentGoal: (id: string) => void;
  removeRecentGoal: (entry: RecentGoalEntry) => void;
}>();

const entryInputEl = ref<HTMLTextAreaElement | null>(null);
const entryEl = ref<HTMLElement | null>(null);
/** GL-01：入口内容是否还有屏外部分（.goal 是窄屏滚动容器；桌面端 .goal 不滚动时为 false）。 */
const scrollHost = ref<HTMLElement | null>(null);
const scrollHint = ref(false);
/** GL-01 二次优化：当前被底部 dock 挡住、还没露出来的最近会话条数（0 = 全可见）。 */
const hiddenRecentCount = ref(0);
let resizeObserver: ResizeObserver | null = null;
let settleTimer: number | null = null;
function updateScrollHint() {
  const host = scrollHost.value;
  if (!host) return;
  scrollHint.value = host.scrollHeight - host.scrollTop - host.clientHeight > 8;
  const dock = host.querySelector<HTMLElement>('.v2nav__dock');
  const dockRect = dock?.getBoundingClientRect();
  // 桌面端 dock 仍在 DOM 里但 display:none（rect 全 0），不能用它的 top 当边界
  const limit = dockRect && dockRect.height > 0 ? dockRect.top : host.getBoundingClientRect().bottom;
  let hidden = 0;
  entryEl.value?.querySelectorAll<HTMLElement>('.recent__row').forEach((row) => {
    const rect = row.getBoundingClientRect();
    // 以行中心是否落在可见区外为准：只被 dock 压住 1px 的行不算「没露出来」
    if ((rect.top + rect.bottom) / 2 > limit) hidden += 1;
  });
  hiddenRecentCount.value = hidden;
}
function scrollEntryDown() {
  const host = scrollHost.value;
  if (host) host.scrollBy({ top: Math.max(180, Math.round(host.clientHeight * 0.65)), behavior: 'smooth' });
}
onMounted(() => {
  const host = entryEl.value?.closest('.goal') as HTMLElement | null;
  scrollHost.value = host;
  host?.addEventListener('scroll', updateScrollHint, { passive: true });
  window.addEventListener('resize', updateScrollHint);
  if (typeof ResizeObserver !== 'undefined' && entryEl.value) {
    resizeObserver = new ResizeObserver(updateScrollHint);
    resizeObserver.observe(entryEl.value);
  }
  void nextTick(updateScrollHint);
  // 首屏字体/压缩样式落定后行高会再变一次（ResizeObserver 未必触发），补两拍重算。
  requestAnimationFrame(() => updateScrollHint());
  document.fonts?.ready.then(() => updateScrollHint()).catch(() => {});
  settleTimer = window.setTimeout(updateScrollHint, 400);
});
onBeforeUnmount(() => {
  scrollHost.value?.removeEventListener('scroll', updateScrollHint);
  window.removeEventListener('resize', updateScrollHint);
  if (settleTimer !== null) window.clearTimeout(settleTimer);
  resizeObserver?.disconnect();
  resizeObserver = null;
});
function autogrow() {
  const el = entryInputEl.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}
watch(input, () => { void nextTick(autogrow); });

const uploadRef = ref<BoxUploadHandle | null>(null);
const { boxDropping, onBoxDragEnter, onBoxDragOver, onBoxDragLeave, onBoxDrop } = useBoxDrag(uploadRef);

function focusInput() {
  entryInputEl.value?.focus();
}
defineExpose({ focusInput });
</script>
