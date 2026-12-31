<template>
  <figure ref="rootEl" class="teaching-figure" :class="{ 'teaching-figure--spec': !isPositionLine, 'teaching-figure--dark': isDark }" :style="cardStyle">
    <button
      v-if="isPositionLine"
      type="button"
      class="teaching-figure__canvas"
      :class="{ 'teaching-figure__canvas--static': noZoom }"
      :aria-label="noZoom ? undefined : '放大查看位置线图'"
      :disabled="noZoom"
      @click="zoomed = true"
    >
      <svg :viewBox="`0 0 ${W} ${height}`" :width="W" :height="height" role="img" :aria-label="ariaLabel" :style="tfVars">
        <!-- 单位（左上角，避免与参考线标签抢位） -->
        <text v-if="unit" class="tf-unit" x="10" :y="20">{{ `单位：${unit}` }}</text>

        <!-- 参考线（追及点/相遇点/分界）：虚线 + 顶部标签 -->
        <g v-for="(g, gi) in guideRows" :key="`g${gi}`">
          <line class="tf-guide" :x1="g.x" :y1="g.labelY + 10" :x2="g.x" :y2="axisY + spanBlock" />
          <text v-if="g.label" class="tf-guide-label" :x="g.x" :y="g.labelY" :text-anchor="g.anchor">{{ g.label }}</text>
        </g>

        <!-- 轴：位置线本体，右端箭头表示正方向 -->
        <line class="tf-axis" :x1="padX" :y1="axisY" :x2="W - padX" :y2="axisY" />
        <polygon
          class="tf-axis-head"
          :points="`${W - padX},${axisY} ${W - padX - 10},${axisY - 5} ${W - padX - 10},${axisY + 5}`"
        />

        <!-- 刻度 -->
        <g v-for="(t, ti) in tickRows" :key="`t${ti}`">
          <line class="tf-tick" :x1="t.x" :y1="axisY" :x2="t.x" :y2="axisY + 7" />
          <text v-if="t.label" class="tf-tick-label" :x="t.x" :y="t.y" text-anchor="middle">{{ t.label }}</text>
        </g>

        <!-- 对象（人物/物/点）：圆点 + 朝向箭头 + 标签 -->
        <g v-for="(m, mi) in markRows" :key="`m${mi}`">
          <circle class="tf-mark" :cx="m.x" :cy="axisY" r="5.5" />
          <g v-if="m.dir !== 'none'">
            <line
              class="tf-mark-arrow"
              :x1="m.x + (m.dir === 'right' ? 10 : -10)"
              :y1="axisY"
              :x2="m.x + (m.dir === 'right' ? 44 : -44)"
              :y2="axisY"
            />
            <polygon
              class="tf-mark-head"
              :points="
                m.dir === 'right'
                  ? `${m.x + 46},${axisY} ${m.x + 36},${axisY - 5} ${m.x + 36},${axisY + 5}`
                  : `${m.x - 46},${axisY} ${m.x - 36},${axisY - 5} ${m.x - 36},${axisY + 5}`
              "
            />
          </g>
          <text class="tf-mark-label" :x="m.labelX" :y="m.labelY" text-anchor="middle">{{ m.label }}</text>
        </g>

        <!-- 区间标注（距离/差）：端线 + 尺寸线 + 标签 -->
        <g v-for="(s, si) in spanRows" :key="`s${si}`">
          <line class="tf-span-end" :x1="s.x1" :y1="s.y - 7" :x2="s.x1" :y2="s.y + 7" />
          <line class="tf-span-end" :x1="s.x2" :y1="s.y - 7" :x2="s.x2" :y2="s.y + 7" />
          <line class="tf-span" :x1="s.x1" :y1="s.y" :x2="s.x2" :y2="s.y" />
          <text class="tf-span-label" :x="(s.x1 + s.x2) / 2" :y="s.y - 9" text-anchor="middle">{{ s.label }}</text>
        </g>
        <!-- 归类括号：这几个点是同一类，不是「从 A 到 B 的距离」 -->
        <g v-if="groupRow">
          <path class="tf-group-brace" :d="groupRow.d" />
          <text class="tf-group-label" :x="groupRow.mid" :y="groupRow.y + 30" text-anchor="middle">{{ groupRow.label }}</text>
        </g>
      </svg>
    </button>
    <!-- 生成式知识可视化画布（2026-12-10）：隔离沙箱 iframe 渲染，支持语义 SVG 与克制微交互。 -->
    <VisualCanvasSandbox
      v-else-if="isVisualCanvas && visualCanvasSpec"
      :html="visualCanvasSpec.html" :title="visualCanvasSpec.title"
      :interactive="visualCanvasSpec.interactive" :interactive-board="visualCanvasSpec.interactiveBoard"
      :dark="isDark" :show-expand="!noZoom" @expand="zoomed = true"
    />
    <!-- 二维图型（grid/matrix/compare/quadrant/bipartite/board）：确定性渲染器直接产出 SVG 字符串。
         所有文字都已转义、颜色/虚线都过白名单（后端 + 渲染器两道），可以安全内联。 -->
    <button
      v-else-if="specRendered"
      type="button"
      class="teaching-figure__canvas"
      :class="{ 'teaching-figure__canvas--static': noZoom }"
      :aria-label="noZoom ? undefined : '放大查看教学图'"
      :disabled="noZoom"
      @click="zoomed = true"
      v-html="specRendered.svg"
    />
    <figcaption v-if="caption">{{ caption }}</figcaption>
    <span v-if="!noZoom && !isVisualCanvas" class="teaching-figure__hint" aria-hidden="true">点击放大</span>
    <!-- 放大层：窄卡里位置线按比例缩小后标签会挤，点开满屏按 1:1 看。
         全站只有这一层是「板书/教图的放大镜」——宿主页不得再包一层自己的弹窗，
         否则会出现「弹窗里还写着点击放大」的套娃（2026-12-05 课堂走查）。 -->
    <Teleport to="body">
      <div v-if="zoomed" class="figure-zoom" :class="{ 'figure-zoom--dark': isDark }" role="dialog" aria-modal="true" aria-label="教学图放大" @click="zoomed = false">
        <div v-if="isVisualCanvas && visualCanvasSpec" class="figure-zoom__canvas figure-zoom__canvas--visual" @click.stop>
          <VisualCanvasSandbox
            :html="visualCanvasSpec.html" :title="visualCanvasSpec.title"
            :interactive="visualCanvasSpec.interactive" :interactive-board="visualCanvasSpec.interactiveBoard" :dark="isDark"
          />
        </div>
        <div v-else-if="!isPositionLine && zoomRendered" class="figure-zoom__canvas" @click.stop v-html="zoomRendered.svg" />
        <div v-else class="figure-zoom__canvas" @click.stop>
          <svg :viewBox="`0 0 ${W} ${height}`" :width="W" :height="height" role="img" :aria-label="ariaLabel" :style="tfVars">
            <text v-if="unit" class="tf-unit" x="10" :y="20">{{ `单位：${unit}` }}</text>
            <g v-for="(g, gi) in guideRows" :key="`zg${gi}`">
              <line class="tf-guide" :x1="g.x" :y1="g.labelY + 10" :x2="g.x" :y2="axisY + spanBlock" />
              <text v-if="g.label" class="tf-guide-label" :x="g.x" :y="18" :text-anchor="g.anchor">{{ g.label }}</text>
            </g>
            <line class="tf-axis" :x1="padX" :y1="axisY" :x2="W - padX" :y2="axisY" />
            <polygon class="tf-axis-head" :points="`${W - padX},${axisY} ${W - padX - 10},${axisY - 5} ${W - padX - 10},${axisY + 5}`" />
            <g v-for="(t, ti) in tickRows" :key="`zt${ti}`">
              <line class="tf-tick" :x1="t.x" :y1="axisY" :x2="t.x" :y2="axisY + 7" />
              <text v-if="t.label" class="tf-tick-label" :x="t.x" :y="t.y" text-anchor="middle">{{ t.label }}</text>
            </g>
            <g v-for="(m, mi) in markRows" :key="`zm${mi}`">
              <circle class="tf-mark" :cx="m.x" :cy="axisY" r="5.5" />
              <g v-if="m.dir !== 'none'">
                <line
                  class="tf-mark-arrow"
                  :x1="m.x + (m.dir === 'right' ? 10 : -10)"
                  :y1="axisY"
                  :x2="m.x + (m.dir === 'right' ? 44 : -44)"
                  :y2="axisY"
                />
                <polygon
                  class="tf-mark-head"
                  :points="
                    m.dir === 'right'
                      ? `${m.x + 46},${axisY} ${m.x + 36},${axisY - 5} ${m.x + 36},${axisY + 5}`
                      : `${m.x - 46},${axisY} ${m.x - 36},${axisY - 5} ${m.x - 36},${axisY + 5}`
                  "
                />
              </g>
              <text class="tf-mark-label" :x="m.labelX" :y="m.labelY" text-anchor="middle">{{ m.label }}</text>
            </g>
            <g v-for="(s, si) in spanRows" :key="`zs${si}`">
              <line class="tf-span-end" :x1="s.x1" :y1="s.y - 7" :x2="s.x1" :y2="s.y + 7" />
              <line class="tf-span-end" :x1="s.x2" :y1="s.y - 7" :x2="s.x2" :y2="s.y + 7" />
              <line class="tf-span" :x1="s.x1" :y1="s.y" :x2="s.x2" :y2="s.y" />
              <text class="tf-span-label" :x="(s.x1 + s.x2) / 2" :y="s.y - 9" text-anchor="middle">{{ s.label }}</text>
            </g>
            <!-- 归类括号：这几个点是同一类，不是「从 A 到 B 的距离」 -->
            <g v-if="groupRow">
              <path class="tf-group-brace" :d="groupRow.d" />
              <text class="tf-group-label" :x="groupRow.mid" :y="groupRow.y + 30" text-anchor="middle">{{ groupRow.label }}</text>
            </g>
          </svg>
        </div>
        <button type="button" class="figure-zoom__btn" @click="zoomed = false">关闭</button>
      </div>
    </Teleport>
  </figure>
</template>

<script setup lang="ts">
/**
 * 位置线图（2026-09-27 双通道重构 Scope B）——空间位置关系的确定性渲染。
 *
 * 为什么单开一条通道：真实语料实证（小学追及题「把小明在前、小红在后摆成一条线」）
 * 的学习对象本身就是位置线，mermaid 的节点-边表达不了自由定位。这里只有一组最底层原语
 * （轴/刻度/对象/朝向箭头/区间标注/参考线），全部由数值域线性映射而来——
 * 渲染是纯函数：同一份 spec 永远画出同一张图，无生成、无联网、零乱码。
 *
 * 数值域由后端归一化保证覆盖所有取值（见 skill normalizeFigure），前端不裁剪、不改数。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { TeachingFigure } from '@/views/learner/learningChat';
import { useIsDark } from '@/composables/useIsDark';
import { renderSpecFigure } from './teaching-figure/render';
import { materialForPalette, resolveTheme } from './teaching-figure/style';
import VisualCanvasSandbox from './VisualCanvasSandbox.vue';

/**
 * 放大层宽度：宿主开灯箱时（`zoomWidth`）按它出图，让「卡内竖排」的对照表在放大后
 * 回到完整横表；不传则沿用卡内渲染。
 *
 * `noZoom`：宿主自己已经开了一层灯箱（板书放大层），这一份就只负责显示——
 * 不再可点、不再挂「点击放大」，否则弹窗里还写着「点击放大」会叠出第二层（2026-12-05 课堂走查）。
 */
const props = withDefaults(
  defineProps<{
    figure: TeachingFigure;
    focusSegment?: number | null;
    zoomWidth?: number;
    noZoom?: boolean;
  }>(),
  { focusSegment: null, zoomWidth: 0, noZoom: false },
);
const isDark = useIsDark();

/**
 * 当前段正在讲的板书行（课堂阶段协议 · 信号化）：阶段读数里的 segment 是 1 基段号，
 * 板上 rowSegments 给每行标了所属段；两者相交就是「这一轮讲到哪几行」。
 * 只影响渲染强调，不改图的内容；段号为 null（整合/收束/非协议课）时不亮。
 */
const emphasisRows = computed<number[]>(() => {
  const spec = props.figure?.spec as { rowSegments?: unknown } | undefined;
  const segment = Number(props.focusSegment);
  if (!Number.isInteger(segment) || segment < 1 || !Array.isArray(spec?.rowSegments)) return [];
  return (spec.rowSegments as unknown[])
    .map((value, index) => (Number(value) === segment ? index : -1))
    .filter((index) => index >= 0);
});
const renderSpec = computed<Record<string, unknown> | null | undefined>(() => {
  const spec = props.figure?.spec;
  if (!spec) return spec;
  return emphasisRows.value.length ? { ...spec, activeRows: emphasisRows.value } : spec;
});

/**
 * 图型分派：`position-line` 走本文件的 Vue 模板（既有契约，标签避让更精细）；
 * 其余图型（grid/matrix/compare/quadrant/bipartite/board）走确定性渲染器产出的 SVG 字符串。
 * 旧消息没有 kind/spec → 一律按位置线处理（向后兼容）。
 */
const isPositionLine = computed(() => (props.figure?.kind || 'position-line') === 'position-line');
const isVisualCanvas = computed(() => props.figure?.kind === 'visual-canvas');
const visualCanvasSpec = computed(() => {
  if (!isVisualCanvas.value) return null;
  const spec = (props.figure?.spec ?? {}) as Record<string, unknown>;
  const html = typeof spec.html === 'string' ? spec.html : '';
  const ib = spec.interactiveBoard && typeof spec.interactiveBoard === 'object' ? (spec.interactiveBoard as never) : null;
  if (!html && !ib) return null;
  return { title: typeof spec.title === 'string' ? spec.title : '', html, interactive: spec.interactive === true || Boolean(ib), interactiveBoard: ib };
});
const specRendered = computed(() => {
  if (isPositionLine.value || isVisualCanvas.value) return null;
  return renderSpecFigure(props.figure?.kind || '', renderSpec.value, {
    palette: props.figure?.palette as never,
    // 宿主卡片实测宽度（2026-11-08 外评 #2）：写死 620 的看板在宽卡里右侧留白、
    // 左侧列宽不够 CJK 一行。实测前为 0 → 渲染器按自然宽出图，ResizeObserver 回来后重排。
    targetWidth: hostWidth.value || undefined,
    // 暗色课堂：画布/文字反白由渲染器生成，不靠 CSS filter 压白纸
    dark: isDark.value,
  });
});
/**
 * 放大层里的对照表（课堂阶段协议的整课板书）：窄卡里它是「每行一张卡」的竖排，点开放大后应当回到
 * 完整的横表——放大层本来就能滚动，这里按自然宽出图，不沿用卡内的窄版布局。其它图型沿用卡内渲染。
 *
 * 2026-12-05：灯箱由宿主提供时，`zoomWidth` 是灯箱可用宽——转由渲染器按它排版。
 * 不传时仍是「自然宽出图」，与旧行为一致。
 */
const zoomRendered = computed(() => {
  if (isPositionLine.value || props.figure?.kind !== 'matrix') return specRendered.value;
  return renderSpecFigure('matrix', renderSpec.value, {
    palette: props.figure?.palette as never,
    dark: isDark.value,
    targetWidth: props.zoomWidth || undefined,
  });
});

/**
 * 看板自然宽随消息卡宽走（外评 #2）：渲染是纯函数，宽度作为参数传入而不是渲染器猜。
 * 只测不裁：上限钳制交给各渲染器自身（1040/460/520），这里只负责把卡内可用宽报上去。
 */
const rootEl = ref<HTMLElement | null>(null);
const hostWidth = ref(0);
let hostResizeObserver: ResizeObserver | null = null;
onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  if (rootEl.value && typeof ResizeObserver !== 'undefined') {
    hostResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = Math.max(0, Math.round(entry.contentRect.width) - 26);
        if (next !== hostWidth.value) hostWidth.value = next;
      }
    });
    hostResizeObserver.observe(rootEl.value);
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  hostResizeObserver?.disconnect();
  hostResizeObserver = null;
});

/**
 * 位置线通道也要吃学科配色（2026-10-19）：它是手写模板，不走 `renderSpecFigure`，
 * 不注入令牌就会出现「纸纹暖色的 bins + 冷灰的位置线」并排在一节课里。
 * 只换色，不动几何与字号。
 */
const theme = computed(() => resolveTheme(props.figure?.palette as never, undefined, isDark.value));
const tfVars = computed(() => {
  // 老消息没有 palette：不注入任何变量（CSS 的 var 回落值就是改动前的颜色，画面零变化）
  if (!props.figure?.palette) return {};
  return {
    '--tf-ink': theme.value.ink,
    '--tf-line': theme.value.line,
    '--tf-line-strong': theme.value.lineStrong,
    '--tf-muted': theme.value.muted,
    '--tf-faint': theme.value.faint,
    '--tf-accent': theme.value.accent,
    '--tf-accent-ink': theme.value.accentInk,
  };
});
const cardStyle = computed(() =>
  materialForPalette(props.figure?.palette as never) === 'paper' ? { background: theme.value.surface } : {},
);

/** 画布固定宽（自然尺寸出图，窄卡内横向滚动；放大层按 1:1 显示） */
const W = 760;
const padX = 46;
const axisY = 118;

const zoomed = ref(false);
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && zoomed.value) zoomed.value = false;
}

const domain = computed(() => {
  const min = props.figure?.axis?.min ?? 0;
  const max = props.figure?.axis?.max ?? 1;
  return max > min ? { min, max } : { min: 0, max: 1 };
});
const unit = computed(() => props.figure?.axis?.unit || null);
const caption = computed(() => props.figure?.caption || null);

const plotW = W - padX * 2;
function toX(at: number): number {
  const { min, max } = domain.value;
  const ratio = (at - min) / (max - min);
  return padX + Math.min(Math.max(ratio, 0), 1) * plotW;
}

const guides = computed(() => props.figure?.guides || []);
const spans = computed(() => props.figure?.spans || []);

/** 参考线占用的底部高度（区间标注逐行下移，避免与参考线交叠） */
/**
 * 刻度标签行：同一行的相邻标签估算宽度重叠时，后来的下移一行。
 * 真实课文实测：40% 与 45% 两个时刻各带一条六个字的中文标签，居中画会叠成一团黑字。
 */
const tickRows = computed(() => {
  const ticks = props.figure?.axis?.ticks || [];
  const marks = props.figure?.marks || [];
  const rows: Array<{ x: number; label: string | null; y: number }> = [];
  const rowRight = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  let maxRow = 0;
  for (const t of ticks) {
    const x = toX(t.at);
    const label = t.label || null;
    // 同一位置的对象标签已经写着同一句话时，刻度不再复述一遍——
    // 否则「最低那天」会在线上下各出现一次（2026-10-21 目检 #17）。
    const dup = label && marks.some((m) => Math.abs(toX(m.at) - x) < 1 && m.label === label);
    if (!label || dup) {
      rows.push({ x, label: dup ? null : label, y: axisY + 23 });
      continue;
    }
    const half = (label.length * 12.5) / 2;
    const fit = rowRight.findIndex((right) => x - half >= right + 4);
    const row = fit === -1 ? rowRight.length - 1 : fit;
    rowRight[row] = Math.max(rowRight[row], x + half);
    maxRow = Math.max(maxRow, row);
    rows.push({ x, label, y: axisY + 23 + row * 16 });
  }
  return rows;
});
/** 刻度标签多占的行高：下面的区间标注与画布高度都要跟着下移 */
const tickExtra = computed(() => Math.max(0, ...tickRows.value.map((t) => t.y - (axisY + 23))));

const spanBlock = computed(
  () => tickExtra.value + (spans.value.length ? spans.value.length * 36 + 30 : 0) + (props.figure?.group ? 46 : 0),
);
const height = computed(() => axisY + 34 + spanBlock.value + 16);

/**
 * 参考线只画有名字的那几条：没有标签的竖虚线在图上找不到指称对象，
 * 读者只能读成「凭空一条线」（2026-10-21 真实课文实测，模型给了 at:2500 / label:null）。
 * 标签靠边时改用内侧对齐：居中会把长标签顶出画布（同一批实测 #11「最后写视图…北京」）。
 */
/**
 * 单位标签占住左上角；左端的参考线标签必须下移一行，否则「单位：相对位置」与「起点」叠在一起
 * （2026-10-22 夜间跑批 #216：两行 bbox 重叠 26×13）。
 */
const unitRight = computed(() => (unit.value ? 10 + String(`单位：${unit.value}`).length * 12.5 : 0));
const guideRows = computed(() =>
  guides.value
    .filter((g) => !!g.label)
    .map((g) => {
      const x = toX(g.at);
      const half = (String(g.label).length * 12.5) / 2;
      const anchor = x - half < 8 ? 'start' : x + half > W - 8 ? 'end' : 'middle';
      // 标签左缘落在单位标签的横向范围内 → 让到单位下面一行
      const labelY = unit.value && x - half < unitRight.value + 6 ? 38 : 18;
      return { x, label: g.label, anchor, labelY };
    }),
);
/**
 * 对象标签行：贪心避让——同一行的相邻标签估算宽度重叠时，后来的上移一行。
 * （标签是教学信息，宁可分两行也不能叠在一起看不清。）
 */
const markRows = computed(() => {
  const marks = props.figure?.marks || [];
  const rows: Array<{ x: number; label: string; dir: 'right' | 'left' | 'none'; labelY: number; labelX: number }> = [];
  // 三行足够（marks ≤ 6，且后端已按 at 升序去重）；行内右边界用于判断重叠
  const rowRight = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const mark of marks) {
    const x = toX(mark.at);
    const halfWidth = (mark.label.length * 15 + 14) / 2;
    const rowIndex = rowRight.findIndex((right) => x - halfWidth >= right);
    const row = rowIndex === -1 ? rowRight.length - 1 : rowIndex;
    rowRight[row] = x + halfWidth;
    // 轴端点的标签居中后会探出画布（#202 左边被裁 4px）：把文字中心收回画布内，圆点仍钉在原位
    const labelX = Math.min(Math.max(x, 8 + halfWidth - 7), W - 8 - halfWidth + 7);
    rows.push({ x, label: mark.label, dir: mark.dir || 'none', labelY: axisY - 26 - row * 24, labelX });
  }
  return rows;
});

/**
 * 归类括号（group）：花括号的语义是「这几个归在一起」，与 spans（跨度/距离）刻意区分。
 * 2026-10-20 两轮外部视觉审校：用区间线说「同一性」会被读成跨度，用重复标签会被读成重复的题。
 */
const groupRow = computed(() => {
  const g = props.figure?.group;
  if (!g || typeof g.from !== 'number' || typeof g.to !== 'number' || !g.label) return null;
  const x1 = toX(Math.min(g.from, g.to));
  const x2 = toX(Math.max(g.from, g.to));
  const y = axisY + 40;
  const mid = (x1 + x2) / 2;
  return {
    x1, x2, mid, y,
    label: g.label,
    d: `M ${x1} ${y} L ${x1} ${y + 5} L ${mid - 8} ${y + 5} L ${mid} ${y + 13} L ${mid + 8} ${y + 5} L ${x2} ${y + 5} L ${x2} ${y}`,
  };
});
const spanRows = computed(() =>
  spans.value.map((s, i) => ({
    x1: toX(s.from),
    x2: toX(s.to),
    label: s.label,
    // 上移 18px：区间标注原来紧贴刻度标签（「第二道」与区间说明撞在同一行位置）
    y: axisY + 64 + tickExtra.value + i * 36,
  }))
);

/** 读屏描述：位置线图对无障碍用户必须能用一句话说清（图本身是给视觉的） */
const ariaLabel = computed(() => {
  const marks = (props.figure?.marks || [])
    .map((m) => `${m.label}在${m.at}${unit.value || ''}${m.dir === 'right' ? '向右' : m.dir === 'left' ? '向左' : ''}`)
    .join('，');
  const spansText = spans.value.map((s) => `${s.label}（${s.from}到${s.to}）`).join('，');
  return ['位置线图', marks, spansText].filter(Boolean).join('；');
});
</script>

<style scoped>
.teaching-figure {
  position: relative;
  margin: 10px 0 0;
  padding: 12px 12px 8px;
  /* 与结构图同一张"教具纸"：白底、细边、圆角（课堂暗色主题下也按纸呈现）。
     #ffffff 为有意的固定纸面（暗色下不翻转）——无对应令牌，保留登记。 */
  background: #ffffff;
  border: 1px solid var(--mk-line);
  /* 嵌入式图面 = 次级面板档 12 */
  border-radius: var(--wf-radius-lg);
  overflow-x: auto;
}
.teaching-figure__canvas {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
  cursor: zoom-in;
}
/* 宿主已开灯箱（noZoom）：这份只是显示，不再暗示可点——光标与聚焦态都收回 */
.teaching-figure__canvas--static { cursor: default; }
.teaching-figure__canvas--static:disabled { opacity: 1; }
/* 暗色课堂（2026-12-03）：白板不再压亮度，直接换深灰面板 + 1px 细灰框；
   SVG 的墨色/描边/底色由渲染器按 dark 主题生成（见 teaching-figure/style.ts）。 */
.teaching-figure--dark { background: #161b22; border-color: #30363d; }
.figure-zoom--dark .figure-zoom__canvas { background: #161b22; }
.teaching-figure__hint {
  position: absolute;
  top: 8px;
  right: 10px;
  padding: 1px 8px;
  border-radius: var(--wf-radius-pill);
  background: rgba(15, 23, 42, 0.06);
  color: #6b7280;
  font-size: var(--mk-fs-micro);
  pointer-events: none;
}
/* 二维图型：SVG 自带标题/页脚，绝对定位的角标会压住正文——改为图下方一行右对齐提示 */
.teaching-figure--spec .teaching-figure__hint {
  position: static;
  display: block;
  margin-top: 2px;
  padding: 0;
  background: none;
  text-align: right;
}
.teaching-figure figcaption {
  margin-top: 6px;
  font-size: var(--mk-fs-micro);
  color: var(--text-secondary);
  text-align: center;
}
/* v-html 注入的 SVG 不带组件 scope 属性，普通后代选择器匹配不到——
   原来写成 `.teaching-figure__canvas svg` 时规则整条失效，全局 `svg{max-width:100%}`
   在窄卡上把 620/949px 的图缩到 291px，12px 正文掉成 5px（2026-11-20 移动端课堂走查）。
   用 :deep 命中注入节点，保留自然尺寸，由卡片横向滚动承接。 */
.teaching-figure__canvas :deep(svg) {
  display: block;
  /* 自然尺寸出图：全局 svg{max-width:100%} 会把 760 宽的位置线缩到卡宽（标签跟着缩到看不清），
     这里显式放开，宽图由卡片横向滚动承接（与结构图通道同一口径） */
  max-width: none;
  height: auto;
}
/* 图元样式（SVG 内，纯视觉；文字一律 ≥12px 保证可读） */
.tf-axis {
  stroke: var(--tf-line-strong, #334155);
  stroke-width: 1.6;
}
.tf-axis-head {
  fill: var(--tf-line-strong, #334155);
}
.tf-tick {
  stroke: var(--tf-line, #94a3b8);
  stroke-width: 1.2;
}
.tf-tick-label {
  font-size: 13px;
  fill: var(--tf-muted, #64748b);
}
.tf-mark {
  fill: var(--tf-ink, #1e293b);
}
.tf-mark-arrow {
  stroke: var(--tf-ink, #1e293b);
  stroke-width: 1.6;
}
.tf-mark-head {
  fill: var(--tf-ink, #1e293b);
}
.tf-mark-label {
  font-size: 15px;
  font-weight: 600;
  fill: var(--tf-ink, #0f172a);
}

/* 归类括号（不是区间线）：花括号=「归在一起」，直连杆+端线=跨度 */
.tf-group-brace {
  fill: none;
  stroke: var(--tf-accent, #2f6ae0);
  stroke-width: 1.4;
  stroke-linecap: round;
}
.tf-group-label {
  font-size: 12.5px;
  font-weight: 600;
  fill: var(--tf-accent-ink, #1f57cc);
}
.tf-span,
.tf-span-end {
  stroke: var(--tf-accent, #2563eb);
  stroke-width: 1.3;
}
.tf-span-label {
  font-size: 13px;
  fill: var(--tf-accent-ink, #1d4ed8);
}
.tf-guide {
  stroke: var(--tf-line, #94a3b8);
  stroke-width: 1.2;
  stroke-dasharray: 5 4;
}
.tf-guide-label {
  font-size: 13px;
  fill: var(--tf-muted, #64748b);
}
.tf-unit {
  font-size: 13px;
  fill: var(--tf-faint, #94a3b8);
}
/* 放大层 */
.figure-zoom {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 23, 42, 0.94);
  cursor: zoom-out;
}
.figure-zoom__canvas {
  max-width: 96vw;
  max-height: 86vh;
  padding: 16px;
  overflow: auto;
  /* 放大层 = 模态弹层 → 卡片·弹层档 16；纸面 #ffffff 同上（教具纸，保留登记） */
  background: #ffffff;
  border-radius: var(--wf-radius-xl);
  cursor: default;
}
.figure-zoom__canvas--visual {
  width: min(920px, 92vw);
  padding: 0;
  background: transparent;
}
.figure-zoom__canvas svg {
  display: block;
  max-width: none;
}
.figure-zoom__btn {
  position: absolute;
  top: calc(16px + var(--wf-anb-h, 0px));
  right: 20px;
  padding: 6px 14px;
  border: 1px solid rgba(255, 255, 255, 0.4);
  border-radius: var(--wf-radius-pill);
  background: rgba(15, 23, 42, 0.6);
  color: #fff;
  /* 放大层按钮是 UI 文本（不在 SVG 坐标内），随用户侧字级倍率放大 */
  font-size: calc(13px * var(--mk-fs-scale));
  cursor: pointer;
}

@media (max-width: 640px) {
  /* 2026-12-11 课后走查：关闭键 31px 高，低于 44 触控下限 */
  .figure-zoom__btn {
    min-width: 44px;
    min-height: 44px;
    padding: 8px 14px;
  }
}
</style>
