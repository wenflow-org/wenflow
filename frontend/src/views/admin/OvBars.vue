<template>
  <!-- 稀疏形态：只有一列有值时，一行读数代替 7 列满高（空列撑满卡高会读成「其余六天全崩」）。 -->
  <div
    v-if="sparseActive"
    class="ovbars ovbars--sparse"
    role="img"
    :aria-label="ariaLabel ?? colsSummary"
  >
    <div class="ovbars__sparse">
      <b class="ovbars__sparse-num">{{ sparseActive.num }}</b>
      <span class="ovbars__sparse-label">{{ sparseActive.label }}</span>
      <span class="ovbars__sparse-note">{{ sparseNote }}</span>
    </div>
  </div>
  <div
    v-else
    ref="rootRef"
    class="ovbars"
    :class="{ 'ovbars--nums': showNums, 'ovbars--yaxis': yTicks.length > 0 }"
    role="img"
    :aria-label="ariaLabel ?? colsSummary"
    :style="{ '--ovbars-cols': String(cols.length), '--ovbars-min': `${minBarsHeight}px` }"
  >
    <div
      v-for="(c, i) in cols"
      :key="c.key"
      class="ovbars__col"
      :class="{ 'ovbars__col--today': c.today }"
      :title="c.title"
      @mouseenter="hoverIndex = i"
      @mouseleave="hoverIndex = i === hoverIndex ? null : hoverIndex"
    >
      <div class="ovbars__bars">
        <!-- 满高轨道槽：即使某天为 0/1，也留下 7 道整齐刻度，不再是一颗孤零零的矮钉子。
             2026-12-02：细轨只在「多柱/窄柱」场景（24h 脉搏）保留；
             2026-12-03 用户走查：7 天档的底槽要 24–28px，与数据柱同宽才像刻度槽。 -->
        <span
          class="ovbars__track"
          :style="{ width: `${trackWidth}px` }"
          aria-hidden="true"
        ></span>
        <i
          v-for="(b, bi) in c.bars"
          :key="bi"
          class="ovbars__bar"
          :class="`ovbars__bar--${b.tone}`"
          :style="{ height: b.pct, width: `${barWidth}px`, maxWidth: barMaxWidth ? `${barMaxWidth}px` : undefined }"
        ></i>
        <!-- 数值层：贴柱顶（绝对定位于柱区内容框内，bottom 由柱高内联给）。
             零值渲染「·」而非「0」：大面积零日打一排 0 是视觉噪声。 -->
        <span v-if="showNums" class="ovbars__marker">
          <span
            class="ovbars__num"
            :class="{ 'ovbars__num--zero': !c.num || c.num === '0' }"
            :style="{ bottom: `calc(${c.bars[0]?.pct ?? '0%'} + 4px)` }"
          >{{ c.num && c.num !== '0' ? c.num : '·' }}</span>
        </span>
      </div>
      <span class="ovbars__label" :class="{ 'ovbars__label--today': c.today }">{{ labelShown(i) ? c.label : '\u00A0' }}</span>
    </div>
    <!-- 2026-11-09 走查：单柱图缺参考系——补 3~4 条浅灰水平虚线网格线 + Y 轴刻度感。
         gridlines>0 时渲染（默认 0 关，其它消费方不变）；覆盖在柱区之上、柱字之下，不挡交互。 -->
    <div v-if="gridlines > 0 || yTicks.length" class="ovbars__grid" aria-hidden="true">
      <template v-if="yTicks.length">
        <span v-for="t in yTicks" :key="`g-${t.label}-${t.pct}`" class="ovbars__gridline" :style="{ bottom: `${t.pct}%` }"></span>
        <span v-for="t in yTicks" :key="`t-${t.label}-${t.pct}`" class="ovbars__ytick" :style="{ bottom: `${t.pct}%` }">{{ t.label }}</span>
      </template>
      <template v-else>
        <span
          v-for="g in gridlines"
          :key="g"
          class="ovbars__gridline"
          :style="{ bottom: `${(g / (gridlines + 1)) * 100}%` }"
        ></span>
      </template>
    </div>
    <!-- 悬停 tooltip（2026-12-22 R18）：挂图表根节点、由 placeTip 夹在绘图区内。旧版挂在列内
         bottom:100%+4px，最高柱（12/18）的 tip 越出图表压住卡头 helper（1440 挡「单位：USD…」
         meta、390 挡「逐调用明细 →」）；现在横向距边 8px、纵向不出绘图区。 -->
    <div
      v-if="hoveredTip"
      ref="tipRef"
      class="ovbars__tip"
      :class="{ 'ovbars__tip--ready': tipStyle !== null }"
      :style="tipStyle ?? undefined"
      role="tooltip"
    >{{ hoveredTip }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

interface OvBarsCol {
  key: string;
  /** 底部标签（labelEvery 稀显时，隐藏位以不换行空格占位保持基线） */
  label: string;
  today?: boolean;
  title?: string;
  /** 柱顶数字（主序列值）；showNums=false 时不渲染 */
  num?: string;
  /** 每根柱：pct 为相对该组最大值的高度（含 %），tone 决定颜色 */
  bars: Array<{ pct: string; tone: 'blue' | 'green' | 'amber' | 'red' }>;
  /** 悬停/聚焦自定义 tooltip 文案（未传则只有原生 title） */
  tip?: string;
}

const props = withDefaults(defineProps<{
  cols: OvBarsCol[];
  /** 柱顶数字：7 列卡显示，24 列（脉搏）太密不显示 */
  showNums?: boolean;
  /** 底部标签稀显间隔：1 = 全显（7 天卡），4 = 每 4 列一个（24h 卡，末列恒显） */
  labelEvery?: number;
  /** 柱区最小高度（px）：等高卡片里保证柱子有可读高度 */
  minBarsHeight?: number;
  /** 单柱宽度（px）：默认 9（半宽卡）；全宽卡传更宽的值 */
  barWidth?: number;
  /** 柱宽上限（px，2026-12-04）：7 天趋势收进 62% 宽后，列宽可能远大于 barWidth，
      柱子会各自居中成一排细线；给上限把柱宽钉在 32–36px，读数与日期随之居中。 */
  barMaxWidth?: number;
  /** 可访问名：调用方给整图语义（如「近 7 天每日活跃人数」） */
  ariaLabel?: string;
  /** 稀疏形态：只有一列有值时改一行读数，不画满列空柱 */
  sparse?: boolean;
  /** 稀疏行末的口径说明（如「近 7 天仅此日有数据」） */
  sparseNote?: string;
  /** 水平参考网格线数量（默认 0 = 不画）。单柱图缺 Y 轴刻度感时传 3~4，
      仅覆盖在柱区之上、不挡柱与数值，不改其它消费方行为。 */
  gridlines?: number;
  /** 可选 Y 轴刻度：{pct:0~100,label:string}[]；传了就用这些位置画网格线与左侧刻度。
      2026-12-21 成本柱图补 Y 轴：旧仅有虚线无读数，高度全靠猜。 */
  yTicks?: Array<{ pct: number; label: string }>;
}>(), {
  showNums: true,
  labelEvery: 1,
  minBarsHeight: 64,
  barWidth: 9,
  barMaxWidth: 0,
  sparse: false,
  sparseNote: '',
  gridlines: 0,
  yTicks: () => []
});

/** 当前悬停列（自定义 tooltip 单例；鼠标离开列即清）。 */
const hoverIndex = ref<number | null>(null);
/** 悬停列的 tip 文案（tooltip 挂在图表根节点，不再随列溢出去盖卡头）。 */
const hoveredTip = computed(() => (hoverIndex.value == null ? '' : props.cols[hoverIndex.value]?.tip ?? ''));
const rootRef = ref<HTMLElement | null>(null);
const tipRef = ref<HTMLElement | null>(null);
const tipStyle = ref<{ left: string; top: string } | null>(null);

/** 把 tooltip 夹在绘图区内（2026-12-22 R18）：横向距边 8px；纵向优先悬在本列柱顶读数上方，
 *  读数贴顶（最高柱）时退到读数下方 6px——绝不越过图表顶沿去压卡头 helper 文案。 */
function placeTip() {
  const i = hoverIndex.value;
  const root = rootRef.value;
  const tip = tipRef.value;
  if (i == null || !root || !tip) { tipStyle.value = null; return; }
  const col = root.querySelectorAll<HTMLElement>('.ovbars__col')[i];
  if (!col) return;
  const rr = root.getBoundingClientRect();
  const cr = col.getBoundingClientRect();
  const tipW = tip.offsetWidth;
  const tipH = tip.offsetHeight;
  const PAD_X = 8;
  const PAD_Y = 4;
  const maxLeft = Math.max(PAD_X, rr.width - tipW - PAD_X);
  let left = Math.min(Math.max(cr.left - rr.left + cr.width / 2 - tipW / 2, PAD_X), maxLeft);
  const num = col.querySelector<HTMLElement>('.ovbars__num');
  const nr = num?.getBoundingClientRect();
  const maxTop = Math.max(PAD_Y, rr.height - tipH - PAD_Y);
  let top: number;
  if (nr && nr.height > 0) {
    const above = nr.top - rr.top - 6 - tipH;
    if (above >= PAD_Y) {
      top = above;
    } else {
      /* R21：最高柱上方没有空位时，旧实现退到读数下方 6px → 直接盖住柱体。
         改为优先贴本列左/右外侧（仍在绘图区内），不遮住正在悬停的柱。 */
      const gap = 8;
      const canRight = cr.right - rr.left + gap + tipW <= rr.width - PAD_X;
      const canLeft = cr.left - rr.left - gap - tipW >= PAD_X;
      if (canRight || canLeft) {
        const spaceRight = rr.width - (cr.right - rr.left);
        const spaceLeft = cr.left - rr.left;
        left = canRight && (!canLeft || spaceRight >= spaceLeft)
          ? cr.right - rr.left + gap
          : cr.left - rr.left - gap - tipW;
        top = PAD_Y;
      } else {
        top = nr.bottom - rr.top + 6;
      }
    }
  } else {
    const bar = col.querySelector<HTMLElement>('.ovbars__bar');
    top = (bar ? bar.getBoundingClientRect().top : cr.top) - rr.top - 6 - tipH;
  }
  top = Math.min(Math.max(top, PAD_Y), maxTop);
  tipStyle.value = { left: `${Math.round(Math.max(PAD_X, Math.min(left, maxLeft)))}px`, top: `${Math.round(top)}px` };
}

watch(hoverIndex, async () => {
  tipStyle.value = null;
  await nextTick();
  placeTip();
});
function onResize() { if (hoverIndex.value != null) void nextTick().then(placeTip); }
onMounted(() => window.addEventListener('resize', onResize));
onBeforeUnmount(() => window.removeEventListener('resize', onResize));

const labelShown = computed(() => (i: number) => i % props.labelEvery === 0 || i === props.cols.length - 1);

/* 轨道宽度：7 天全宽卡（barWidth 24–28）与数据柱同宽，零值日才是完整刻度槽；
   24h 脉搏等窄柱仍保留 2px 中轴线，避免一排列满高灰柱抢过数据。 */
const trackWidth = computed(() => (
  props.barWidth >= 24 ? props.barWidth : Math.max(2, Math.round(props.barWidth * 0.08))
));

/* 有值的列：num 非空且非零。sparse 开启且恰好一列有值时走一行读数形态。 */
const sparseActive = computed<OvBarsCol | null>(() => {
  if (!props.sparse) return null
  const active = props.cols.filter((c) => c.num != null && c.num !== '' && c.num !== '0')
  return active.length === 1 ? active[0]! : null
})

/* 可访问名兜底：根节点把一串纯数字列收成一句整图语义；ariaLabel 未传时由 cols 逐列拼
   「标签 数值」（稀显藏掉的标签此处仍读全），有今日列时补「截至现在」。 */
const colsSummary = computed(() => {
  const parts = props.cols.map((c) => `${c.label} ${c.num && c.num !== '' ? c.num : '0'}`);
  return `柱状图：${parts.join('、')}${props.cols.some((c) => c.today) ? '（今日为截至现在）' : ''}`;
});
</script>

<style scoped>
/* 每列结构：柱区（flex 撑满、底对齐）+ 标签行（锁高），任何一列文字折行都不会把柱子基线顶乱。 */
.ovbars {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(var(--ovbars-cols), minmax(0, 1fr));
  gap: var(--wf-space-2);
  align-items: stretch;
  /* 顶部数值带（只有 showNums 时生效）：24 ≥ 数值 18 + 与柱顶 4px 间隙 + 2px 余量 */
  --ovbars-num-band: 24px;
  /* 参考网格线覆盖层定位上下文（不参 grid，绝对定位于柱区范围） */
  position: relative;
}
/* 水平参考网格线：浅灰虚线、跨整图、压在柱区之上、数值与柱之下；pointer-events 透传点击。
   y 轴刻度感替代方案（单柱序列无真实 Y 轴）。top 让出数值带（showNums 时），
   bottom 让出标签行；线条由 gridlines 数量均分。 */
.ovbars__grid {
  position: absolute;
  left: 0;
  right: 0;
  top: var(--ovbars-num-band);
  bottom: 22px;
  pointer-events: none;
  z-index: 1;
}
.ovbars:not(.ovbars--nums) .ovbars__grid { top: 0; }
.ovbars__gridline {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px dashed color-mix(in srgb, var(--mk-line) 70%, transparent);
}
/* Y 轴刻度（2026-12-21 成本柱图）：左侧 56px 槽给刻度文字，网格线从柱区起点开始；
   刻度文字在网格层里，bottom 与网格线同一百分比，右侧对齐。 */
.ovbars--yaxis { padding-left: 56px; }
.ovbars--yaxis .ovbars__grid { left: 56px; }
.ovbars__ytick {
  position: absolute;
  left: -52px;
  width: 46px;
  text-align: right;
  transform: translateY(50%);
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* 自定义 tooltip（2026-12-22 R18）：由 placeTip 相对图表根节点定位并夹在绘图区内。
   旧版挂在列内向上 bottom:100%+4px，最高柱会越出图表压住卡头 helper。 */
.ovbars__tip {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 30;
  max-width: min(260px, calc(100% - 16px));
  width: max-content;
  visibility: hidden;
  padding: 6px 8px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-ink);
  color: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  /* R21：tip 文案自带两行（日期/成本、Token/调用/失败）；pre-line 保留换行，避免折行后第二行以孤立 · 开头。 */
  white-space: pre-line;
  text-align: left;
  pointer-events: none;
  box-shadow: var(--wf-shadow-raised);
}
.ovbars__tip--ready { visibility: visible; }
.ovbars__col {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wf-space-1);
  min-width: 0;
  border-radius: var(--wf-radius-sm);
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: inherit;
  /* 柱列在网格线覆盖层（z-index:1）之上渲染，避免虚线压住柱与数值 */
  position: relative;
  z-index: 2;
}
.ovbars__num,
.ovbars__label {
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
}
/* 数值：贴柱顶（绝对定位于数值层内，bottom 由模板按柱高内联给）。
   2026-12-03 走查 P3-2：2px 轨道线从「2.8K」中间穿过去——轨道是柱列的背景刻度，数值坐在同一
   列上，矮柱的读数正好落在轨道中段。给读数本身铺一层卡片底色（列宽内居中、只包住字形），
   把身后的轨道与虚线网格线遮掉；底色 = 卡片底色，视觉上仍是裸字。 */
.ovbars__num {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  align-items: flex-end;
  padding: 0 3px;
  border-radius: var(--wf-radius-xs);
  background: var(--mk-surface);
  color: var(--mk-muted);
  font-weight: 700;
}
.ovbars__num--zero { color: var(--mk-faint); font-weight: 600; }
.ovbars__label { color: var(--mk-faint); }
.ovbars__label--today { color: var(--mk-blue-text); font-weight: 800; }
.ovbars__bars {
  flex: 1;
  min-height: var(--ovbars-min);
  width: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 3px;
  position: relative;
  /* 柱区基线：每列一段底线，列间 gap 自然断开成刻度节奏，零值日也能读出「这里有一条轴」 */
  border-bottom: 1px solid var(--mk-line);
}
/* 顶部预留带：柱高百分比按柱区内容框解析，内容框顶 = 预留带下沿 */
.ovbars--nums .ovbars__bars {
  padding-top: var(--ovbars-num-band);
  min-height: calc(var(--ovbars-min) + var(--ovbars-num-band));
}
/* 数值定位层：精确覆盖柱区内容框（与柱高同一基），自身不参与 flex 排布 */
.ovbars__marker {
  position: absolute;
  inset: var(--ovbars-num-band) 0 0;
  pointer-events: none;
}
/* 轨道槽：7 天档与数据柱同宽（24–28px）、满高、顶部轻圆角；浅灰底让「矮柱」仍有完整刻度可读。
   窄柱场景（24h 脉搏）仍由 trackWidth 收成 2px 中轴线。 */
.ovbars__track {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  border-radius: var(--wf-radius-sm) var(--wf-radius-sm) 0 0;
  background: color-mix(in srgb, var(--mk-line) 42%, transparent);
}
/* 历史日 = 克制的浅灰蓝；今日 / 悬停列 = 主蓝。颜色走变量，避免整列染底 */
.ovbars__col--today { --ovbars-bar-bg: var(--mk-blue); }
/* 轨道只画柱区：顶部数值带留给读数，别让 2px 轴线从「2.8K」中间穿过去
   （2026-12-03 多分辨率走查 P3-2）。 */
.ovbars--nums .ovbars__track { top: var(--ovbars-num-band); }
.ovbars__col:hover { --ovbars-bar-bg: var(--mk-blue); }
.ovbars__col--today .ovbars__num { color: var(--mk-ink); }
.ovbars__bar {
  position: relative;
  z-index: 1;
  border-radius: var(--wf-radius-xs) var(--wf-radius-xs) 0 0;
  /* 历史日原 55% 蓝对白卡只有 2.41:1（2026-12-13 对比度复核），抬到 75%（3.30:1）；
     今日柱仍是 full 蓝 4.93:1，靠明度差继续突出。 */
  background: var(--ovbars-bar-bg, color-mix(in srgb, var(--mk-blue) 75%, var(--mk-surface-3)));
}
.ovbars__bar--green { background: linear-gradient(180deg, color-mix(in srgb, var(--mk-green) 72%, white), var(--mk-green)); opacity: 1; }
.ovbars__bar--amber { background: linear-gradient(180deg, color-mix(in srgb, var(--mk-amber) 72%, white), var(--mk-amber)); }
.ovbars__bar--red { background: linear-gradient(180deg, color-mix(in srgb, var(--mk-red) 72%, white), var(--mk-red)); opacity: 0.9; }

/* 稀疏形态：一行读数（数值 + 标签 + 口径），不撑满卡高 */
.ovbars--sparse { display: block; }
.ovbars__sparse {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 8px 0;
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
}
.ovbars__sparse-num {
  font-size: var(--mk-fs-emphasis);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--mk-ink);
}
.ovbars__sparse-label { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.ovbars__sparse-note { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
</style>
