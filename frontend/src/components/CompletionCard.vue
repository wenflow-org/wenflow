<template>
  <div class="completion-card">
    <div class="completion-header">
      <span class="completion-icon completion-icon--header" aria-hidden="true"><CircleCheckFilled /></span>
      <h3 class="completion-title">本次学习已结束</h3>
    </div>

    <div class="completion-body">
      <div v-if="advisory?.shouldSuggest" class="completion-section advisory-section" :class="`advisory-section--${advisory.priority}`">
        <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><MagicStick /></span>{{ advisory.ui.title }}</h4>
        <p class="section-content">{{ advisoryBody }}</p>
        <!-- 安抚句顺着上一句流下去，不另起一段（2026-11-03 用户反馈「这句话还是换段了」）：
             宽屏下「主要原因…」「确认后会…」各自独立成行，一句一行的碎排版就是用户指的问题。 -->
        <p v-if="advisory.attribution?.reason" class="section-attribution">
          <span class="attribution-tag">主要原因</span>{{ advisory.attribution.reason }}
        </p>
        <div v-if="advisoryKept" class="section-hint">已保持原计划</div>
        <div v-else class="advisory-options" :class="{ 'advisory-options--pair': advisoryOptions.length === 2 }">
          <button
            v-for="option in advisoryOptions"
            :key="option.key"
            type="button"
            class="completion-btn completion-btn--small"
            :class="isAdjustmentAction(option.key) ? 'completion-btn--primary' : 'completion-btn--default'"
            :disabled="busy"
            @click="emit('advisory-action', option.key)"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <div class="completion-summary">
        <!-- 主题独占一行：任务标题是一整句话，和「31 分钟」这类短读数挤在同一行的等分格里
             只会把它压成多行、并把其余格子撑出大片空白（2026-11-03 排版优化）。 -->
        <div class="summary-item summary-item--topic"><span class="summary-label">主题</span><span class="summary-value">{{ topic }}</span></div>
        <div class="summary-item"><span class="summary-label">知识点</span><span class="summary-value">{{ knowledgeCountText }}</span></div>
        <div class="summary-item"><span class="summary-label">用时</span><span class="summary-value">{{ duration }}</span></div>
        <!-- 「学习消息 N 条」行已撤（2026-11-28 语义查重）：同一数字在下方案堂回看卡的
             统计 Pill（「N 条对话」）里出现，一页两处一义两措。消息数的归属地在回看卡。 -->
        <!-- 主题总结并入概览卡（2026-11-06 走查）：它原本是紧挨着概览卡的另一张满宽卡，只有两行字，
             却要再套一层边框 + 卡间距。现在作为概览卡的正文直接跟在读数下面，少一层套娃。 -->
        <div class="summary-topic summary-richtext" v-html="renderMd(summary.topicSummary)"></div>
      </div>

      <!-- 本节终版板书（2026-12-11；2026-12-21 纠正命名）：把课堂最后更新的板书置顶到总结卡首屏。它是板书，不是路径知识图谱，不能冒充图谱。 -->
      <div v-if="finalBoard" id="sec-board" class="completion-section completion-board">
        <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><Collection /></span>本节板书</h4>
        <div class="completion-board__canvas">
          <TeachingFigure :figure="finalBoard" />
        </div>
      </div>

      <!-- 关键收获 / 课后行动提前到首屏（2026-12-11）：先看「带走什么 & 下次练什么」，量化仪表盘退后折叠 -->
      <div class="completion-duo">
        <div v-if="keyTakeaways.length" id="sec-takeaways" class="completion-section">
          <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><Collection /></span>关键收获</h4>
          <ol class="ordered-list"><li v-for="(item, idx) in keyTakeaways" :key="`${idx}-${item}`"><span class="inline-md" v-html="renderMd(item)"></span></li></ol>
        </div>

        <div id="sec-next" class="completion-section">
          <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><Compass /></span>课后行动</h4>
          <ol v-if="actionPlan.length" class="ordered-list"><li v-for="(item, idx) in actionPlan" :key="`${idx}-${item}`"><MarkdownRenderer :content="item" /></li></ol>
          <div v-else class="section-content"><MarkdownRenderer :content="summary.practiceAdvice" /></div>
        </div>
      </div>

      <!-- 2026-12-23 用户走查：老师收尾时那句「还有哪处想接着追问？」过去被确定性写进
           课后行动第一条（「待验证：…」），读起来像一件布置下来的作业。它其实是
           「这一问还没答」的事实，单独一行说清；旧数据里的「待验证：」条目也从行动项里
           移到这个位置，actionPlan 只留真正可执行的下一步。 -->
      <div v-if="openQuestion" id="sec-open-question" class="completion-section completion-openq">
        <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><ChatDotRound /></span>老师最后问到、还没答的一处</h4>
        <p class="section-content summary-richtext" v-html="renderMd(openQuestion)"></p>
      </div>

      <div id="sec-knowledge" class="completion-section">
        <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><Collection /></span>知识点掌握</h4>
        <ul v-if="knowledgeItems.length" class="knowledge-list">
          <li v-for="item in knowledgeItems" :key="item.name" class="knowledge-item">
            <div class="knowledge-head">
              <span class="knowledge-name">{{ item.name }}</span>
              <span class="status-tag" :class="tagClass(getKnowledgeTagType(item.status))">{{ getKnowledgeStatusLabel(item.status) }}</span>
            </div>
            <div class="knowledge-evidence summary-richtext" v-html="renderMd(item.evidence)"></div>
          </li>
        </ul>
        <div v-else class="section-content summary-richtext" v-html="renderMd(summary.knowledgeSummary)"></div>
      </div>

      <div id="sec-evaluation" class="completion-section">
        <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><TrendCharts /></span>学习评价</h4>
        <div v-if="hasHighlights" class="evaluation-split">
          <div v-if="strengthsList.length" class="eval-pane eval-pane--good">
            <p class="eval-pane__head">亮点</p>
            <ul class="eval-pane__list">
              <li v-for="(s, si) in strengthsList" :key="`s-${si}`" class="summary-richtext" v-html="renderMd(s)"></li>
            </ul>
          </div>
          <div v-if="improvementsList.length" class="eval-pane eval-pane--warn">
            <p class="eval-pane__head">改进</p>
            <ul class="eval-pane__list">
              <li v-for="(im, ii) in improvementsList" :key="`i-${ii}`" class="summary-richtext" v-html="renderMd(im)"></li>
            </ul>
          </div>
        </div>
        <div v-else class="section-content summary-richtext" v-html="renderMd(summary.learningEvaluation)"></div>
      </div>

      <!-- 学习数据指标退后并支持按需展开（2026-12-11）：保留全部 3+4 指标卡与 ⓘ 说明，首屏不再被 7 个抽象数字截断阅读流 -->
      <details v-if="evaluation" class="metrics-fold" :open="metricsOpen" @toggle="onMetricsToggle">
        <summary class="metrics-fold__summary" :aria-expanded="metricsOpen ? 'true' : 'false'">
          <span class="metrics-fold__title"><span class="completion-icon" aria-hidden="true"><DataAnalysis /></span>学习数据指标</span>
          <span class="metrics-fold__pills">
            <span
              v-for="pill in metricHeadlinePills"
              :key="pill.label"
              class="metrics-fold__pill"
              :class="pill.tone ? `metrics-fold__pill--${pill.tone}` : undefined"
            >
              {{ pill.label }} <b>{{ pill.value }}</b><em>{{ pill.level }}</em>
            </span>
          </span>
          <span class="metrics-fold__hint">{{ metricsOpen ? '收起详情' : '展开详情' }}</span>
        </summary>
        <div class="metrics-fold__body">
          <div id="sec-perf" class="completion-section completion-section--nested">
            <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><DataAnalysis /></span>本节表现</h4>
            <p class="section-hint">{{ sessionInterpretation }}</p>
            <div class="metrics-grid metrics-grid--three">
              <div v-for="item in sessionMetricCards" :key="item.key" class="metric-card" :class="`metric-card--${item.tone}`">
                <span class="metric-label">{{ item.label }}</span>
                <span class="metric-value"><span class="metric-number">{{ item.missing ? item.value : (sessionCounters.display[item.key] ?? item.value) }}</span><span class="metric-badge">{{ item.level }}</span></span>
                <details class="metric-help">
                  <summary class="metric-help__btn" :aria-label="`${item.label}说明`" title="指标说明">ⓘ</summary>
                  <p class="metric-help__body">{{ item.desc }}</p>
                </details>
              </div>
            </div>
          </div>

          <div id="sec-longterm" class="completion-section completion-section--nested">
            <h4 class="section-title"><span class="completion-icon" aria-hidden="true"><TrendCharts /></span>长期学习状态</h4>
            <p class="section-hint">{{ longTermInterpretation }}</p>
            <div class="metrics-grid">
              <div v-for="item in longTermMetricCards" :key="item.key" class="metric-card" :class="`metric-card--${item.tone}`">
                <span class="metric-label">{{ item.label }}</span>
                <span class="metric-value"><span class="metric-number">{{ item.missing ? item.value : (longTermCounters.display[item.key] ?? item.value) }}</span><span class="metric-badge">{{ item.level }}</span></span>
                <details class="metric-help">
                  <summary class="metric-help__btn" :aria-label="`${item.label}说明`" title="指标说明">ⓘ</summary>
                  <p class="metric-help__body">{{ item.desc }}</p>
                </details>
              </div>
            </div>
          </div>
        </div>
      </details>
    </div>

    <!-- 卡尾动作区（提示 + 继续练习/完成任务）2026-11-06 整块撤除：
         ① 那条「本节任务已计入路径进度。」+ 分割线 + 孤立灰按钮，是卡片最底下 80px 的小尾巴；
         ② 「继续练习」「完成任务」现在都在页面顶部固定操作栏里（与「返回学习路径」并排），
            PC 与移动端吸底条共用同一套 handler，卡内不再重复一组。 -->
  </div>
</template>

<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
/* element-plus 图标已移除（依赖整体下线）：改用内联 SVG，无依赖、随 currentColor 取色、随字号缩放。
   数据来自本地常量（静态可信标记，不经用户输入）。 */
const ICONS: Record<string, string> = {
  CircleCheckFilled: `<circle cx="10" cy="10" r="8.2" fill="currentColor"/><path d="M6.1 10.4l2.6 2.6 5.2-5.4" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`,
  Compass: `<circle cx="10" cy="10" r="7.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13.3 6.7l-1.9 4.7-4.7 1.9 1.9-4.7z" fill="currentColor"/>`,
  ChatDotRound: `<path d="M3 4h14v10H8.6L3 18V4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="7" cy="9" r="1.05" fill="currentColor"/><circle cx="10" cy="9" r="1.05" fill="currentColor"/><circle cx="13" cy="9" r="1.05" fill="currentColor"/>`,
  /* 三个「实心矩形」图标必须显式 fill="currentColor"：SVG 默认 fill 是纯黑，
     不写就从 currentColor 掉进 #000，在深色卡片上糊成一团黑影（2026-11-06 走查：
     知识点掌握 / 本节表现 / 关键收获 三个标题图标全黑）。 */
  Collection: `<g fill="currentColor"><rect x="3" y="4.4" width="3.2" height="11.2" rx="1"/><rect x="8.4" y="4.4" width="3.2" height="11.2" rx="1"/><rect x="13.8" y="4.4" width="3.2" height="11.2" rx="1"/></g>`,
  TrendCharts: `<path d="M3 15.6l4.2-4.7 3 2.7 6.4-7.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`,
  DataAnalysis: `<g fill="currentColor"><rect x="3.8" y="10" width="3.2" height="7" rx="1"/><rect x="8.4" y="6.3" width="3.2" height="10.7" rx="1"/><rect x="13" y="3.2" width="3.2" height="13.8" rx="1"/></g>`,
  MagicStick: `<path d="M3.8 16.4L14.4 5.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M15.4 3.1l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z" fill="currentColor"/>`,
};
const icon = (name: string) => () =>
  h('svg', { viewBox: '0 0 20 20', width: '1em', height: '1em', 'aria-hidden': 'true', innerHTML: ICONS[name] ?? '' });
const CircleCheckFilled = icon('CircleCheckFilled');
const MagicStick = icon('MagicStick');
const DataAnalysis = icon('DataAnalysis');
const TrendCharts = icon('TrendCharts');
const Collection = icon('Collection');
const Compass = icon('Compass');
const ChatDotRound = icon('ChatDotRound');
import MarkdownRenderer from './MarkdownRenderer.vue';
import TeachingFigure from './TeachingFigure.vue';
import { plainMessageHtml } from '@/utils/messageMarkdown';
import type { ReplanAdvisory, TeachingFigurePayload, WrapupArtifact } from '@/api/aiTeaching';
import { learnerMetric, longTermMetricLevelOf, longTermStateBandOf, sessionMetricBandText } from '@/utils/learnerMetrics';

/* R19：原生 details 展开态未反馈到界面；显式同步 open + aria-expanded + 提示「收起详情」。 */
const metricsOpen = ref(false);
function onMetricsToggle(event: Event) { metricsOpen.value = !!(event.target as HTMLDetailsElement | null)?.open; }
const props = defineProps<{
  topic: string;
  masteredCount: number;
  totalCount: number;
  duration: string;
  /** messageCount 已撤（2026-11-28 语义查重）：同一数字只在课堂回看卡统计 Pill 出现 */
  wrapup: WrapupArtifact;
  advisory?: ReplanAdvisory | null;
  busy?: boolean;
  taskId?: string;
  /** 结算门禁：末问/小测未完成时隐藏常规动作栏，只保留下方恢复卡 */
  blocked?: boolean;
  /** 与 masteredCount/totalCount 同源的课次知识点（含进行中进度）；只用于把「0/2 已学会」补成完整读数 */
  knowledgePoints?: Array<{ status?: string; progress?: number }>;
  /** 本节终版知识白板（有图时置顶在概览卡下方，帮助 1 秒回忆整课空间结构） */
  finalBoard?: TeachingFigurePayload | null;
}>();

const renderMd = (text?: string | null) => plainMessageHtml(text || '');

/* 「继续练习 / 返回 / 完成任务」的 action 事件随卡尾动作区一起撤除：
   推进与离开现在都在页面的固定操作栏（PC）与吸底条（≤640）里，共用同一套 handler。
   本卡只保留建议卡的选项事件。 */
const emit = defineEmits<{ 'advisory-action': [action: string] }>();

const summary = computed(() => props.wrapup.summary);
const evaluation = computed(() => props.wrapup.evaluation);
const stateUpdate = computed(() => props.wrapup.stateUpdate || null);
const advisory = computed(() => props.advisory || null);
/**
 * 建议正文（2026-11-03）：旧模板会在末尾拖一句与按钮上方提示同义的安抚句
 * （「该调整只会调整后续阶段的课程安排，不会覆盖/不影响你已完成的内容。」），
 * 已存库的建议仍带着它——渲染时剥掉，避免同义重复和孤行；模板侧已不再生成这句。
 */
const advisoryBody = computed(() => (advisory.value?.ui.body || '')
  .replace(/该调整只会调整后续阶段的课程安排，(?:不会覆盖|不影响)你已完成的内容。/g, '')
  .trim());
/* 「查看调整建议」弹窗读的就是 ui.body——和卡面正文同一段话，点开只是复读。
   只要卡面已经展示正文、且另有真正的调整动作（确认/压缩/补强等），就去掉它；
   正文为空或没有其它动作的旧建议保留，避免把唯一入口删掉。 */
const advisoryOptions = computed(() => {
  const options = advisory.value?.ui.options || [];
  const hasAdjustment = options.some((option) => ['confirm', 'accelerate', 'reinforce', 'resequence', 'slow_down'].includes(option.key));
  return advisoryBody.value && hasAdjustment
    ? options.filter((option) => option.key !== 'preview')
    : options;
});
/** 学习者已明确「保持原计划」：建议卡转已决策态，不再给可重复点击的按钮 */
const advisoryKept = computed(() => advisory.value?.learnerResponse?.action === 'keep');
const busy = computed(() => props.busy === true);
const isAdjustmentAction = (action: string) => ['confirm', 'reinforce', 'slow_down', 'resequence', 'accelerate'].includes(action);

/**
 * 评估指标的安全读数（2026-12-01 全链走查）：
 * wrapup.evaluation 历史上出现过 `{ tier, evidence }` 档位对象、null、空串等形态。
 * 旧实现直接 `Number(...)`，对象会变成 NaN 并原样渲染成字面量「NaN」。
 * 展示层只接受有限数字；缺失/非法一律给 `—`，既不把 NaN 交给用户，也不把未知值伪装成 0。
 */
const METRIC_MISSING = '—';
const readFiniteMetric = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};
const metricText = (value: number | null) => (value == null ? METRIC_MISSING : value.toFixed(1));
const getSimpleLevel = (v: number, h: number, m: number) => (v >= h ? { level: '高', tone: 'good' } : v >= m ? { level: '中', tone: 'normal' } : { level: '低', tone: 'warn' });
/** 缺失读数的统一卡片形态：值 —、档位 —、配色不表达倾向 */
const missingLevel = { level: METRIC_MISSING, tone: 'normal' } as const;

/* 数字计数动画：0 → 终值（rAF，reduced-motion 直接终值） */
const prefersReducedMotion = typeof window !== 'undefined'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function useCountUpMap(source: () => Record<string, number>, durationMs = 800): { display: Record<string, string> } {
  const display = reactive<Record<string, string>>({});
  let raf = 0;
  // 展示格式:整数计数(知识点 x/x、消息条数)保持整数,指标值统一一位小数;
  // 两条输出路径(reduced-motion 直出/动画帧)同口径,不再漏原始浮点
  const fmt = (v: number, asInt: boolean) => (asInt ? String(Math.round(v)) : Number(v).toFixed(1));
  const render = () => {
    const targets = source();
    if (prefersReducedMotion) {
      Object.assign(display, Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, fmt(v, Number.isInteger(v))])));
      return;
    }
    const start = performance.now();
    const fromMap = { ...display };
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(targets)) {
        const from = Number(fromMap[k]) || 0;
        next[k] = fmt(from + (v - from) * eased, Number.isInteger(v));
      }
      Object.assign(display, next);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(step);
  };
  onMounted(() => {
    render();
    if (!prefersReducedMotion) {
      watch(source, () => {
        if (document.visibilityState === 'visible') render();
      });
    }
  });
  onUnmounted(() => cancelAnimationFrame(raf));
  return { display };
}

const summaryCounters = useCountUpMap(() => ({
  mastered: props.masteredCount,
}));

/**
 * 知识点读数（2026-11-03 走查 S4-3）。
 *
 * 实测：学员当堂两次小测都答对、导师说「这个任务要练的动作你已经独立走完了」，
 * 页头却单摆一句「知识点 0/2 已学会」——数字本身没错（两条都还在 learning、进度 80/90），
 * 错在把它当结论单独呈现，读者只会得到"全没学会"的印象，与同屏的当堂反馈相反。
 * 修法：把同源知识点里的**进行中进度**一并说出来，让读数完整，不改判定阈值
 * （是否升为 mastered 属教学口径，不在展示层动）。
 */
const inProgressPoints = computed(() => (props.knowledgePoints || [])
  .filter((p) => String(p.status || '') === 'learning' && Number(p.progress) > 0));
const topProgress = computed(() => inProgressPoints.value
  .reduce((max, p) => Math.max(max, Number(p.progress) || 0), 0));
const knowledgeCountText = computed(() => {
  const mastered = summaryCounters.display.mastered ?? props.masteredCount;
  const base = `${mastered}/${props.totalCount} 已学会`;
  // 尾巴的去留用真值判定：数字在滚动动画里会经过 0，不能让「全部已学会」的课闪一帧「2 项在学」
  const allMastered = props.masteredCount >= props.totalCount;
  if (inProgressPoints.value.length === 0 || allMastered) return base;
  const tail = topProgress.value > 0
    ? `${inProgressPoints.value.length} 项在学，最高 ${topProgress.value}%`
    : `${inProgressPoints.value.length} 项在学`;
  return `${base} · ${tail}`;
});
const sessionCounters = useCountUpMap(() => {
  const out: Record<string, number> = {};
  for (const card of sessionMetricCards.value) {
    // 缺失读数不进计数动画：模板会回退到 item.value（—），不会闪出一个假的 0.0
    if (card.raw != null) out[card.key] = card.raw;
  }
  return out;
});
const longTermCounters = useCountUpMap(() => {
  const out: Record<string, number> = {};
  for (const card of longTermMetricCards.value) {
    if (card.raw != null) out[card.key] = card.raw;
  }
  return out;
});

const sessionMetricCards = computed(() => {
  if (!evaluation.value) return [];
  const k = readFiniteMetric(evaluation.value.sessionKtl ?? evaluation.value.ktl);
  const s = readFiniteMetric(evaluation.value.sessionLss ?? evaluation.value.lss);
  const f = readFiniteMetric(evaluation.value.sessionLf ?? evaluation.value.lf);
  // 会话级 KTL = 后端 evaluation.sessionKtl = **本节知识获得质量**（high = 学生能独立完成核心任务）。
  // 高=好在这里是对的，别照着下面「长期 KTL=学习负荷（高=坏）」把它一起反过来——
  // 两者同名不同义，判据见 prompts/core/teaching-wrapup.yaml 的「评分参考」。
  const kl = k == null ? missingLevel : getSimpleLevel(k, 7, 4);
  // 会话级 LSS/LF 是 0–10；乘 10 后与学习状态页共用 0–100 阈值（50/75、60/85）。
  // 之前用 40/70 自成一档，同一数值在两页被标成「低」和「适中」。
  const sl = s == null ? missingLevel : longTermMetricLevelOf('lss', s * 10);
  const fl = f == null ? missingLevel : longTermMetricLevelOf('lf', f * 10);
  /* R19：会话 LSS/LF 内部 0–10，展示也统一 ×10 到 0–100，避免与长期值差 10 倍。
     2026-12-24 走查：这三个会话读数来自分档裁决（low 1–4 / mid 5–7 / high 8–10），落库的 2.5 / 6 / 9 是区间中点，
     不是精确分数。旧实现把中点印成「9.0 / 25.0」——连上 6 节每节都读同一个数，学员读不出任何信息。
     改为按锚点显示档位区间（KTL '8–10'；LSS/LF 同刻度 ×10 '10–40'/'50–70'/'80–100'），不打印中点、不做小数动画。
     判定/聚合/落库数值一律不动；区间规则与后端 session-evaluation-scale.ts 同源。 */
  const kBand = sessionMetricBandText('k', k);
  const sBand = sessionMetricBandText('s', s);
  const fBand = sessionMetricBandText('f', f);
  return [
    { key: 'k', label: '本节掌握增量', value: kBand ?? metricText(k), raw: null as number | null, missing: k == null, level: kl.level, tone: kl.tone, desc: '即时学习产出，越高说明本节吸收越充分。按档位区间展示（8–10 / 5–7 / 1–4），不是精确分数。' },
    { key: 's', label: '本节学习压力', value: sBand ?? metricText(s), raw: null as number | null, missing: s == null, level: sl.level, tone: sl.tone, desc: '当前课程负荷强度，偏高时建议先复盘。按档位区间展示（0–100 刻度的 10–40 / 50–70 / 80–100），不是精确分数。' },
    { key: 'f', label: '本节疲劳累积', value: fBand ?? metricText(f), raw: null as number | null, missing: f == null, level: fl.level, tone: fl.tone, desc: '即时疲劳变化，偏高时适合切换轻任务。按档位区间展示（0–100 刻度的 10–40 / 50–70 / 80–100），不是精确分数。' },
  ];
});

const longTermMetricCards = computed(() => {
  if (!stateUpdate.value) return [];
  const { ktl, lsb, lf, lss, mature } = stateUpdate.value;
  // 长期态内部刻度为 0-10（PMC），展示统一到 0-100——与学习状态页的 KTL/LF/LSS/LSB 同刻度，
  // 避免同一用户在两页看到 10 倍差（2026-10-23 走查：反馈 0.1 vs 状态页 1.2）。
  /** PMC 内部刻度 0-10 → 展示 0-100；与 /state/current 一样封顶。
      PMC 的日负荷是各节 LSS 之和，重日可以让 ktl/lf 超过 10（实测 12.95）；
      不封顶就会在完课卡读出 129.5，而学习状态页显示的是 100——同一户两页两个数。 */
  const display = (v: unknown) => {
    const parsed = readFiniteMetric(v);
    if (parsed == null) return null;
    return Number(Math.min(100, Math.max(-100, parsed * 10)).toFixed(1));
  };
  const ktlD = display(ktl);
  const lsbD = display(lsb);
  const lfD = display(lf);
  const lssD = display(lss);
  // 长期态 KTL = 学习负荷（LearningStateMetrics.ktl，LSS 的慢 EWMA，高=负荷重）。
  // 与学习状态页共用 longTermMetricLevelOf 的阈值/文案：≥70 偏高 / ≤40 较低 / 其余适中。
  const kl = ktlD == null ? missingLevel : longTermMetricLevelOf('ktl', ktlD, { mature });
  // 整体状态 = 疲劳 ÷ 负荷的比值分档（不是 LSB 绝对差）：同一个 0 分在两页都显示「最优训练区」。
  // 冷启动（PMC 基座未成熟）显示「积累中」，不再按「失衡」警示。
  const bl = lsbD == null
    ? missingLevel
    : longTermStateBandOf(ktlD, lfD, mature);
  const fl = lfD == null ? missingLevel : longTermMetricLevelOf('lf', lfD);
  const sl = lssD == null ? missingLevel : longTermMetricLevelOf('lss', lssD);
  return [
    { key: 'ktl', label: learnerMetric('ktl').label, value: metricText(ktlD), raw: ktlD, missing: ktlD == null, level: kl.level, tone: kl.tone, desc: '长期累积的学习负荷，偏高说明学习压力在堆积，宜适时降强度。' },
    { key: 'lsb', label: '整体状态', value: metricText(lsbD), raw: lsbD, missing: lsbD == null, level: bl.level, tone: bl.tone, desc: '学习负荷减去疲劳后的余量，用于观察当前是否还有继续学习的空间。' },
    { key: 'lf', label: '学习疲劳', value: metricText(lfD), raw: lfD, missing: lfD == null, level: fl.level, tone: fl.tone, desc: '短期疲劳累计，偏高时建议降强度。' },
    { key: 'lss', label: '学习压力', value: metricText(lssD), raw: lssD, missing: lssD == null, level: sl.level, tone: sl.tone, desc: '整体学习压力水平，持续偏高需节奏调整。' },
  ];
});

const sanitizeKnowledgeEvidence = (text: string) => text
  .replace(/newlyMastered/gi, '本节新收获')
  .replace(/unchangedMastered/gi, '已学会')
  .replace(/mastered/gi, '已学会')
  .replace(/avgUnderstanding/gi, '课堂理解度')
  /* 2026-11-23 真人测试实锤：裸 \bstatus\b 会把学员 SQL 证据里的列名一起翻译
     （"AND status = 'paid'" → "AND 当前表现 = 'paid'"，DB 原文是对的、页面被改写）。
     只翻「字段名姿态」的 status（后接冒号），SQL 比较/列引用保持原样。 */
  .replace(/\bstatus\b(?=\s*[:：])/gi, '当前表现')
  /* R19：学员可见证据里不出现审校态/内部字段；只做展示层替换，不改事实与评分。 */
  .replace(/truthCard(?:\s*Status)?/gi, '本课要点')
  .replace(/待审校/g, '待确认')
  .replace(/待证据/g, '待补充')
  .replace(/试教/g, '练习')
  .replace(/示例材料/g, '本课材料');

/* 平台已经记进「本节新收获」的点，是契约账本认过的独立证据；模型总结仍可能把它写成
   learning（2026-12-12 全程实录：三个检查点都首次答对，卡头 2/2，列表里却有一条「建议巩固」）。
   以平台进度为准，避免同一屏出现两套掌握口径。 */
const platformMastered = computed(() => new Set(
  [...(props.wrapup.progress?.newlyMastered || []), ...(props.wrapup.progress?.unchangedMastered || [])]
    .map((name) => String(name).trim()),
));
const knowledgeItems = computed(() => (summary.value?.knowledgeItems || []).map((item) => ({
  ...item,
  status: platformMastered.value.has(String(item.name || '').trim()) ? 'mastered' : item.status,
  evidence: sanitizeKnowledgeEvidence(item.evidence),
})));
const keyTakeaways = computed(() => summary.value?.keyTakeaways || []);
/** 2026-12-20 P1：展示层去掉后端口径前缀「待验证：」（审计/教师侧内部状态词，不是给学员的建议），
 *  问题正文原样保留；不改 wrapup.summary.actionPlan 的事实与后端审计数据。兼容 markdown 粗体前缀。 */
const stripPendingPrefix = (item: unknown) => String(item ?? '')
  .replace(/^\s*(?:\*\*)?待验证[:：](?:\*\*)?\s*/, '')
  .trim();
const actionPlan = computed(() => (summary.value?.actionPlan || [])
  // 「待验证：…」不是行动项（见 openQuestion）；旧数据也不能再混进课后行动
  .filter((item) => !/^\s*(?:\*\*)?待验证[:：]/.test(String(item ?? '')))
  .map(stripPendingPrefix)
  .filter(Boolean));
/**
 * 2026-12-23 用户走查：未答末问不再置顶进「课后行动」。新数据走 summary.openQuestion；
 * 旧数据里那条「待验证：…」（老师收尾的寒暄式追问）也在展示层挪到这个独立位置，
 * 让 actionPlan 只剩真正能执行的下一步。
 */
const openQuestion = computed(() => {
  const explicit = String(summary.value?.openQuestion || '').trim();
  if (explicit) return explicit;
  const legacy = (summary.value?.actionPlan || [])
    .map((item) => String(item ?? ''))
    .filter((item) => /^\s*(?:\*\*)?待验证[:：]/.test(item))
    .map(stripPendingPrefix)
    .filter(Boolean);
  return legacy[0] || '';
});
const evaluationHighlights = computed(() => summary.value?.evaluationHighlights || null);
const hasHighlights = computed(() => {
  const h = evaluationHighlights.value;
  return !!(h && ((h.strengths?.length || 0) > 0 || (h.improvements?.length || 0) > 0));
});
const sessionInterpretation = computed(() => summary.value?.metricInterpretation?.session || '本节表现反映本次课堂的即时投入和产出。');
const longTermInterpretation = computed(() => summary.value?.metricInterpretation?.longTerm || '长期状态来自历史累计，不等于单节课程成绩。');

/* 「本节进展」卡片 2026-11-06 撤销：它的三行（已学会 / 建议回看 / 继续练习）与紧随其后的
   「知识点掌握」逐条重复——同一批知识点、同一组标签，只是换了措辞和顺序，读者要在两屏之间
   对照才发现「说的是同一件事」。知识点掌握卡已上提到主题总结正下方，成为唯一的掌握度视图。 */

const normalizeHighlightItems = (items: string[] = []) => items.map((i) => i.replace(/[；;。]+$/g, '').trim()).filter(Boolean);
const strengthsList = computed(() => (evaluationHighlights.value ? normalizeHighlightItems(evaluationHighlights.value.strengths) : []));
const improvementsList = computed(() => (evaluationHighlights.value ? normalizeHighlightItems(evaluationHighlights.value.improvements) : []));
const metricHeadlinePills = computed(() => {
  const pills: Array<{ label: string; value: string; level: string; tone?: string }> = [];
  const kCard = sessionMetricCards.value.find((c) => c.key === 'k');
  if (kCard && !kCard.missing) pills.push({ label: '掌握增量', value: kCard.value, level: kCard.level, tone: kCard.tone });
  const sCard = sessionMetricCards.value.find((c) => c.key === 's');
  if (sCard && !sCard.missing) pills.push({ label: '本节压力', value: sCard.value, level: sCard.level, tone: sCard.tone });
  const lsbCard = longTermMetricCards.value.find((c) => c.key === 'lsb');
  if (lsbCard && !lsbCard.missing) pills.push({ label: '整体状态', value: lsbCard.value, level: lsbCard.level, tone: lsbCard.tone });
  return pills;
});

const getKnowledgeTagType = (s: string) => (s === 'mastered' ? 'success' : s === 'learning' ? 'warning' : s === 'review' ? 'danger' : 'info');
/* 课已结算且知识点全掌握时，AI 仍可能把某个点标成 learning（「会了但还不稳」）。
   此时列表若还写「继续练习」，会和同一张卡头的「4/4 已学会」正面打架；
   改口径为「建议巩固」：保留 AI 的提醒，但不否定已完成的掌握状态。 */
const getKnowledgeStatusLabel = (s: string) => {
  if (s === 'mastered') return '已学会';
  if (s === 'learning') return props.masteredCount >= props.totalCount && props.totalCount > 0 ? '建议巩固' : '继续练习';
  return s === 'review' ? '建议回看' : '尚未展开';
};

/* el-tag type → 学习组件 .status-tag 变体。色 token 与旧 EP 覆写一一对应：
   success=success-*、warning=efficient-*、danger=warning-*、info=pending-*。 */
const tagClass = (type: string) => ({
  'status-tag--completed': type === 'success',
  'status-tag--warning': type === 'danger',
  'status-tag--pending': type === 'info',
  'status-tag--efficient': type === 'warning',
});
</script>

<style scoped>
/* 完成卡：绿色极浅底（批次 D，2026-10-02）。
   原为 linear-gradient(135deg, green 10% → green 6%)——同一色相的两档混面，
   差异小到读不出来，却让「卡片默认平面」这条规则有了例外。改为单一平涂
   color-mix(green 8%)：保留「完成=绿」的语义编码，去掉无意义的渐变。
   描边的 30% 绿边是状态识别的主要载体，保留不动。 */
.completion-card { margin-top: 16px; padding: 20px; background: color-mix(in srgb, var(--green) 8%, var(--surface)); border: 1px solid color-mix(in srgb, var(--green) 30%, var(--line)); border-radius: var(--wf-radius-xl); }
/* summary-only 降级档提示：琥珀色系 = 「降级但可用」，与卡内 attribution-tag 同一套 amber token 口径 */
.summary-only-notice { margin: 0 0 12px; padding: 8px 12px; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.6; color: var(--amber-deep, var(--mk-amber)); background: color-mix(in srgb, var(--amber, #d97706) 8%, var(--surface)); border: 1px solid color-mix(in srgb, var(--amber, #d97706) 30%, var(--line)); border-radius: var(--wf-radius-md); }
.completion-header { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.completion-title { margin: 0; font-size: calc(16px * var(--mk-fs-scale)); font-weight: 600; color: var(--green); }
.completion-summary { display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--wf-space-3); margin-bottom: 16px; padding: 12px; background-color: color-mix(in srgb, var(--surface) 82%, transparent); border-radius: var(--wf-radius-md); }
.summary-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
/* 主题独占整行：任务标题是一整句话，塞进与「31 分钟」同宽的格子里会被压成 3 行，
   同排其余格子又空出大片（2026-11-03 排版优化，评估页报告模式同样按这条走）。 */
.summary-item--topic { grid-column: 1 / -1; }
.summary-label { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.summary-value { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--green); }
/* 主题总结（原独立卡）作为概览卡正文：与读数之间一条细虚线分隔，不另起一张卡 */
.summary-topic {
  grid-column: 1 / -1;
  margin: 2px 0 0; padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--green) 18%, var(--line));
  font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.7; color: var(--ink);
}
.completion-section { margin-bottom: 16px; padding: 12px; background-color: color-mix(in srgb, var(--surface) 82%, transparent); border-radius: var(--wf-radius-md); }
/* 关键收获 / 课后行动 左右双栏（≥1024）：两张卡各只有 3 条短列表，单列满宽时右半边全空。
   两栏等高（stretch），语义上「收获 → 怎么练」正好对照。窄屏自动回落单列。 */
.completion-duo { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; }
.completion-duo > .completion-section { margin-bottom: 16px; }
@media (min-width: 1024px) {
  .completion-duo { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-4); }
  .completion-duo > .completion-section { margin-bottom: 16px; }
}
.advisory-section { border: 1px solid var(--line); }
.section-attribution { margin: 6px 0 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6; color: var(--ink-2, var(--wf-text-secondary)); }
.attribution-tag {
  margin-right: 6px;
  padding: 1px 7px;
  border-radius: var(--wf-radius-pill);
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--amber-deep, var(--mk-amber));
  background: rgba(217, 119, 6, 0.12);
  border: 1px solid rgba(217, 119, 6, 0.3);
}
.advisory-section--high { border-color: color-mix(in srgb, var(--red) 45%, var(--line)); background: color-mix(in srgb, var(--red) 8%, var(--surface)); }
.advisory-section--medium { border-color: color-mix(in srgb, var(--amber) 45%, var(--line)); background: color-mix(in srgb, var(--amber) 10%, var(--surface)); }
.advisory-section--low { border-color: color-mix(in srgb, var(--green) 40%, var(--line)); background: color-mix(in srgb, var(--green) 8%, var(--surface)); }
.section-title { margin: 0 0 10px; display: flex; align-items: center; gap: 6px; font-size: calc(14px * var(--mk-fs-scale)); font-weight: 600; color: var(--green); }
/* 图标容器：等价 el-icon（1em、居中、继承字色/字号），移除 EP 依赖 */
.completion-icon { display: inline-flex; align-items: center; justify-content: center; width: 1em; height: 1em; line-height: 1; font-size: inherit; flex: none; }
.completion-icon svg { width: 1em; height: 1em; }
.completion-icon--header { width: 24px; height: 24px; font-size: calc(24px * var(--mk-fs-scale)); color: var(--green); }
.section-title .completion-icon { color: var(--accent, var(--mk-blue)); }
.section-hint { margin: 0 0 10px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
/* 并进上一段时的行内形态：跟随正文的流，不再自带换行与下边距 */
.section-hint--inline { display: inline; margin: 0 0 0 4px; }
.section-content { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.7; color: var(--ink); }
.advisory-options { margin-top: 12px; display: flex; flex-wrap: wrap; gap: var(--wf-space-2); }
/* 指标网格（2026-11-06 屏效比）：
   本节表现 3 项 = 一行 3 列（任何宽度都不拆行）；长期状态 4 项 = PC 一行 4 列、窄屏 2×2。
   此前窄屏把 7 个指标排成 7 行单列，光数字就吃掉近 2 个手机屏（实测 850px）。 */
.metrics-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.metrics-grid--three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
/* text-align 必须显式写死（2026-11-06 走查）：全局 styles/learning-components.css 里同名
   .metric-card 带 text-align: center（那是学习状态页的 LSS/KTL 大卡），本组件的 scoped
   规则权重更高、但只覆盖自己声明过的属性——text-align 没人声明，于是继承到中心的文本对齐，
   于是出现「标题居中、下面那颗 flex 读数却在左下角」的错位。 */
.metric-card {
  position: relative; padding: 10px; text-align: left;
  border-radius: var(--wf-radius-md); border: 1px solid color-mix(in srgb, var(--green) 20%, var(--line));
  background: var(--surface);
}
/* 标签给 ⓘ 让出右上角；读数与档位同一基线（此前档位在标签行，读数是孤立大数字） */
.metric-label { display: block; padding-right: 18px; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.35; color: var(--muted); }
.metric-badge { flex: none; font-size: calc(12px * var(--mk-fs-scale)); padding: 2px 6px; border-radius: var(--wf-radius-xs); background: color-mix(in srgb, var(--green) 10%, var(--surface)); color: var(--green); }
.metric-value { margin-top: 6px; display: flex; align-items: flex-start; gap: 6px; font-size: calc(22px * var(--mk-fs-scale)); font-weight: 700; color: var(--green); }
/* 指标说明 ⓘ：按钮仍钉在卡片右上角（不占行高）；说明改为卡内文档流展开，
   不再绝对定位盖住相邻指标读数（C-STATES-05）。 */
.metric-help__btn {
  position: absolute; top: 4px; right: 4px;
  display: grid; place-items: center;
  width: 20px; height: 20px; border-radius: 50%;
  font-size: calc(13px * var(--mk-fs-scale)); line-height: 1; color: var(--faint);
  cursor: pointer; list-style: none;
}
.metric-help__btn::-webkit-details-marker { display: none; }
.metric-help__btn:hover, .metric-help[open] .metric-help__btn { color: var(--green); background: color-mix(in srgb, var(--green) 10%, transparent); }
.metric-help__body {
  margin: 8px 0 0; padding: 8px 10px;
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.55; color: var(--ink);
  background: color-mix(in srgb, var(--green) 5%, var(--surface)); border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
}
.metric-card--good { border-color: color-mix(in srgb, var(--green) 32%, var(--line)); }
.metric-card--good .metric-value { color: var(--green); }
.metric-card--good .metric-badge { background: color-mix(in srgb, var(--green) 12%, var(--surface)); color: var(--green); }

.metric-card--normal { border-color: var(--line); }
.metric-card--normal .metric-value { color: var(--ink); }
.metric-card--normal .metric-badge { background: color-mix(in srgb, var(--blue, #2563eb) 10%, var(--surface)); color: var(--blue-deep, #1d4ed8); }

.metric-card--warn {
  border-color: color-mix(in srgb, var(--amber, #d97706) 50%, var(--line));
  background: color-mix(in srgb, var(--amber, #d97706) 4%, var(--surface));
}
.metric-card--warn .metric-value { color: var(--amber, #b45309); }
.metric-card--warn .metric-badge { background: color-mix(in srgb, var(--red, #dc2626) 12%, var(--surface)); color: var(--red, #dc2626); }
.knowledge-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 10px; }
.knowledge-item { padding: 10px; border: 1px solid color-mix(in srgb, var(--green) 18%, var(--line)); border-radius: var(--wf-radius-md); background: var(--surface); }
.knowledge-head { display: flex; justify-content: space-between; align-items: center; gap: var(--wf-space-2); }
.knowledge-name { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--ink); }
.knowledge-evidence { margin: 6px 0 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--muted); }
/* 有序列表（关键收获 = 纯文本；课后行动 = MarkdownRenderer 包装）
   2026-11-06 修复字号穿帮：课后行动的正文走 markdown 渲染器，段落自带 17px/宽松行高，
   于是同一张卡里「关键收获」是 13px、紧邻的「课后行动」却是 17–18px 大白字——
   比它自己的标题（14px）还大。两条列表统一到 14px，并把渲染器内部段落强制继承字号/颜色/行高。 */
.ordered-list { margin: 0; padding-left: 0; list-style-position: inside; list-style-type: decimal; font-size: calc(14px * var(--mk-fs-scale)); line-height: 1.6; color: var(--ink); }
.ordered-list li { margin: 0 0 6px; overflow-wrap: anywhere; }
.ordered-list li :deep(.markdown-renderer) { display: inline; font-size: inherit; color: inherit; line-height: inherit; }
.ordered-list li :deep(.markdown-renderer > p) { display: inline; margin: 0; font-size: inherit; color: inherit; line-height: inherit; }
.ordered-list li :deep(.markdown-renderer p),
.ordered-list li :deep(.markdown-renderer li) { font-size: inherit; line-height: inherit; color: inherit; }
.ordered-list li:last-child { margin-bottom: 0; }
.evaluation-block { display: grid; gap: var(--wf-space-2); }
.evaluation-line { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.7; color: var(--ink); }

/* 2026-12-11 课后总结页阅读升级：终版知识图、富文本高亮、亮点/改进双栏微卡、指标折叠区 */
.completion-board__canvas {
  margin-top: 6px;
}
.summary-richtext :deep(p) { margin: 0 0 8px; }
.summary-richtext :deep(p:last-child) { margin-bottom: 0; }
.summary-richtext :deep(strong),
.summary-richtext :deep(b),
.inline-md :deep(strong),
.inline-md :deep(b) {
  font-weight: 600;
  color: var(--mk-ink);
  background: color-mix(in srgb, var(--blue, #3b82f6) 10%, transparent);
  padding: 0 4px;
  border-radius: 4px;
}
[data-theme='dark'] .summary-richtext :deep(strong),
[data-theme='dark'] .summary-richtext :deep(b),
[data-theme='dark'] .inline-md :deep(strong),
[data-theme='dark'] .inline-md :deep(b) {
  color: #f8fafc;
  background: rgba(96, 165, 250, 0.16);
}
.inline-md :deep(p) { display: inline; margin: 0; }

.evaluation-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
@media (min-width: 768px) {
  .evaluation-split { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.eval-pane {
  padding: 10px 12px;
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  border: 1px solid var(--line);
  border-left-width: 3px;
}
.eval-pane--good { border-left-color: var(--green); }
.eval-pane--warn { border-left-color: var(--amber, #d97706); }
.eval-pane__head {
  margin: 0 0 6px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
}
.eval-pane--good .eval-pane__head { color: var(--green); }
.eval-pane--warn .eval-pane__head { color: var(--amber-deep, var(--amber, #d97706)); }
.eval-pane__list {
  margin: 0;
  padding-left: 18px;
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.65;
  color: var(--ink);
}
.eval-pane__list li { margin: 0 0 5px; }
.eval-pane__list li:last-child { margin-bottom: 0; }

.metrics-fold {
  margin-top: 4px;
  border-radius: var(--wf-radius-md);
  border: 1px solid color-mix(in srgb, var(--green) 18%, var(--line));
  background: color-mix(in srgb, var(--surface) 78%, transparent);
}
.metrics-fold__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 10px 12px;
  cursor: pointer;
  list-style: none;
}
.metrics-fold__summary::-webkit-details-marker { display: none; }
.metrics-fold__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: calc(13.5px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--green);
}
.metrics-fold__pills {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1 1 auto;
}
.metrics-fold__pill {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-pill);
  padding: 2px 8px;
}
.metrics-fold__pill b { color: var(--ink); margin: 0 3px; }
.metrics-fold__pill em { font-style: normal; color: var(--green); }
.metrics-fold__pill--normal em { color: var(--blue-deep, #1d4ed8); }
.metrics-fold__pill--warn em { color: var(--red, #dc2626); }
.metrics-fold__hint {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
  margin-left: auto;
}
.metrics-fold[open] .metrics-fold__hint { opacity: 0.6; }
.metrics-fold__body {
  padding: 0 12px 12px;
}
.completion-section--nested {
  margin-bottom: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
}
.completion-section--nested:last-child { margin-bottom: 0; }

/* 状态标签：以 .status-tag 原语为基，尺寸对齐旧 el-tag small（色 token 不变）。
   flex/nowrap 是必需的：标签挂在 .knowledge-head（space-between）里，默认可收缩，
   窄屏下会被挤到 51px < 内容 62px，中文随即折成两行、溢出 20px 高的胶囊。 */
.completion-card .status-tag { flex: 0 0 auto; white-space: nowrap; justify-content: center; gap: 0; height: 20px; padding: 0 7px; line-height: 1; letter-spacing: normal; text-transform: none; }
.completion-card .knowledge-name { min-width: 0; }
.status-tag--efficient { background: var(--color-efficient-bg); color: var(--color-efficient-dark); border: 1px solid var(--color-efficient-border); }

/* 第一方按钮：视觉对齐原 el-button 及其全局 EP 覆写（tremor-theme / design-system） */
.completion-btn { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; white-space: nowrap; vertical-align: middle; cursor: pointer; font-family: inherit; line-height: 1; border: 1px solid transparent; border-radius: var(--wf-radius-md); transition: all 180ms ease; }
/* 2026-09-25 移动框架：这是「保持原计划/查看调整建议/确认调整」一类主决策钮，
   桌面 24→36、≤640 44（原 34 仍低于 HIG 触控下限） */
.completion-btn--small { height: 36px; padding: 5px 13px; font-size: calc(12px * var(--mk-fs-scale)); }
.completion-btn--default { background: var(--bg-surface); border-color: var(--border-default); color: var(--text-primary); font-weight: 600; }
/* 底部动作按钮此前走 el-button 默认型（灰色文字），非 --default 型；对齐其视觉 */
.completion-btn--default:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--mk-blue); color: var(--mk-blue-text); }
/* 平面化：主按钮保持实心 --mk-blue，去掉配套的蓝色发光投影 */
.completion-btn--primary { background: var(--mk-blue); border-color: var(--mk-blue); color: var(--text-on-primary); font-weight: var(--font-medium); }
.completion-btn--primary:hover:not(:disabled) { background: var(--mk-accent-deep); border-color: var(--mk-accent-deep); color: var(--text-on-primary); box-shadow: var(--wf-shadow-raised); }
.completion-btn--primary:active:not(:disabled) { transform: scale(0.98); }
.completion-btn:disabled { cursor: not-allowed; }
.completion-btn + .completion-btn { margin-left: 12px; }
/* 窄屏 4 项走 2×2（原先 1 列 = 4 行）；3 项保持一行 3 列 */
@media (max-width: 900px) {
  .metrics-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .completion-summary {
    grid-template-columns: 1fr;
  }

  /* 3 列窄卡：内边距与读数各收一档，6 字标签 + ⓘ 才不折成三行 */
  .metric-card { padding: 8px 8px 7px; }
  .metric-value { font-size: calc(18px * var(--mk-fs-scale)); gap: var(--wf-space-1); }
  .metric-label { padding-right: 14px; }

  /* 卡尾动作区已整块撤除（动作在页面顶部操作栏 / 窄屏吸底条）；
     这里只剩建议卡里的选项按钮要铺满整宽 */
  .advisory-options .completion-btn {
    width: 100%;
    margin-left: 0;
  }

  /* --small 只有 24px 高，而这里正是「保持原计划 / 查看调整建议 / 确认调整后续阶段」
     这类主决策按钮；窄屏已铺满整宽，触屏高度抬到 34px */
  .completion-btn--small { height: 44px; padding: 8px 12px; }
}
/* 触屏设备（含 641–1023 横屏手机 / 小平板，如 844×390）：此档此前只有 36px，
   低于 40 触控下限，而同页 375 竖屏已达 44——按指针类型统一抬到 44（LY11）。 */
@media (pointer: coarse) {
  .completion-btn--small { height: 44px; padding: 8px 12px; }
}
</style>
