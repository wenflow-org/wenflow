<template>
  <div ref="rootEl" class="wf-sandbox" :class="{ 'wf-sandbox--dark': dark }">
    <header v-if="title || showExpand" class="wf-sandbox__head">
      <div class="wf-sandbox__title-wrap">
        <span v-if="title" class="wf-sandbox__title">{{ title }}</span>
        <span v-if="interactive" class="wf-sandbox__badge">可交互</span>
      </div>
      <button
        v-if="showExpand"
        type="button"
        class="wf-sandbox__expand"
        aria-label="放大查看知识图示"
        @click="$emit('expand')"
      >
        放大
      </button>
    </header>
    <InteractiveBoardCanvas v-if="activeInteractiveBoard" :board="activeInteractiveBoard" :dark="dark" />
    <iframe
      v-else
      :key="frameKey"
      ref="frameEl"
      class="wf-sandbox__frame"
      sandbox="allow-scripts"
      :title="title || '知识可视化白板'"
      :srcdoc="srcdoc"
      :style="{ height: `${frameHeight}px` }"
      scrolling="no"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import InteractiveBoardCanvas from '@/components/interactive-board/InteractiveBoardCanvas.vue';
import { isInteractiveBoardV1, type InteractiveBoardV1 } from '@/utils/interactiveBoardMath';
import { recordBoardInteraction } from '@/utils/boardTelemetry';

const props = withDefaults(
  defineProps<{ html: string; title?: string; dark?: boolean; interactive?: boolean; interactiveBoard?: InteractiveBoardV1 | null; showExpand?: boolean }>(),
  { title: '', dark: false, interactive: false, interactiveBoard: null, showExpand: false },
);
const activeInteractiveBoard = computed(() => (isInteractiveBoardV1(props.interactiveBoard) ? props.interactiveBoard : null));

defineEmits<{
  (e: 'expand'): void;
}>();

const frameId = `wfvc_${Math.random().toString(36).slice(2, 10)}`;
const frameHeight = ref(320);
const rootEl = ref<HTMLElement | null>(null);
const frameEl = ref<HTMLIFrameElement | null>(null);
/**
 * 2026-12-11 学员端走查：板书在两处「没有在可见状态完成首次布局」时会永久空白——
 * ① 会话在后台标签页收到新板，Chrome 冻结了子框架的布局；② 常驻板书栏从小屏切回宽屏时，
 * iframe 已在零宽容器里挂载过。实测 iframe 元素有 410×320，但内容文档 body/root
 * getClientRects() 全为 0，重新挂载同 srcdoc 的 iframe 立即恢复。这里用高度回执当健康信号：
 * 1.5s 内没收到就重建 iframe（最多 2 次），并在标签页重新可见时对仍未回执的板再重建一次。
 */
const frameKey = ref(0);
const contentReported = ref(false);
let watchdog: ReturnType<typeof setTimeout> | null = null;
let frameRetries = 0;

function clearWatchdog() {
  if (watchdog) {
    clearTimeout(watchdog);
    watchdog = null;
  }
}

function armWatchdog() {
  clearWatchdog();
  if (!props.html) return;
  watchdog = setTimeout(() => {
    watchdog = null;
    if (contentReported.value) return;
    if (frameRetries >= 2) return;
    frameRetries += 1;
    frameKey.value += 1;
    armWatchdog();
  }, 1500);
}

function remountFrame() {
  if (contentReported.value) return;
  frameRetries = 0;
  frameKey.value += 1;
  armWatchdog();
}

const themeVars = computed(() =>
  props.dark
    ? `
      /* 2027-01-02 设计一致性：画布内文档用平台暗色 token 的值（iframe 取不到父页 CSS 变量）。 */
      --wf-bg: #161b22;
      --wf-surface: #1d2430;
      --wf-surface-2: #212834;
      --wf-border: #303846;
      --wf-ink: #f0f4f8;
      --wf-muted: #b4c0d0;
      --wf-accent: #5a94f8;
      --wf-accent-soft: rgba(90, 148, 248, 0.16);
      --wf-warm: #fbbf24;
      --wf-warm-soft: rgba(251, 191, 36, 0.16);
      --wf-ok: #4ade80;
    `
    : `
      /* 2027-01-02 设计一致性：画布内文档用平台亮色 token 的值。 */
      --wf-bg: #ffffff;
      --wf-surface: #f7f8fa;
      --wf-surface-2: #f1f4f9;
      --wf-border: #e6ebf4;
      --wf-ink: #1a2a44;
      --wf-muted: #5b6577;
      --wf-accent: #2f6ae0;
      --wf-accent-soft: rgba(47, 106, 224, 0.1);
      --wf-warm: #b45309;
      --wf-warm-soft: rgba(180, 83, 9, 0.12);
      --wf-ok: #15803d;
    `,
);

const srcdoc = computed(() => {
  const safeHtml = String(props.html || '');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;" />
<style>
  :root { ${themeVars.value} }
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--wf-bg);
    color: var(--wf-ink);
    font-family: "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, -apple-system, sans-serif;
    line-height: 1.5;
    overflow: hidden;
  }
  #wf-root {
    padding: 12px 14px 14px;
    width: 100%;
  }
  svg {
    max-width: 100%;
    height: auto;
    display: block;
  }
  button {
    font: inherit;
    color: var(--wf-ink);
    background: var(--wf-surface-2);
    border: 1px solid var(--wf-border);
    border-radius: 8px;
    padding: 5px 11px;
    cursor: pointer;
    transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
  }
  button:hover {
    border-color: var(--wf-accent);
  }
  button[aria-pressed="true"], button.active {
    background: var(--wf-accent-soft);
    border-color: var(--wf-accent);
    color: var(--wf-accent);
  }
  input[type="range"] {
    accent-color: var(--wf-accent);
    cursor: pointer;
  }
  @media (max-width: 480px) {
    #wf-root { padding: 10px 10px 12px; }
    #wf-root table { width: 100%; }
    /* 720px 宽的流程 SVG 压到 280px 后 12.5px 字只剩 ~5px。宽扁流程图在手机档
       把字号抬到 20px（视口内 ~8px），再由 fitSvgText 按矩形收口。 */
    #wf-root svg[data-wf-wide-svg] text { font-size: 20px; }
  }
</style>
</head>
<body>
<div id="wf-root">${safeHtml}</div>
<script>
(function() {
  var id = ${JSON.stringify(frameId)};
  var root = document.getElementById('wf-root');
  var last = 0;
  function fitSvgText() {
    if (!root) return;
    var svgs = root.querySelectorAll('svg');
    for (var s = 0; s < svgs.length; s++) {
      var svg = svgs[s];
      var vb = svg.viewBox && svg.viewBox.baseVal;
      if (!vb || !vb.width || !vb.height) continue;
      var rects = [];
      var rectNodes = svg.querySelectorAll('rect');
      for (var r = 0; r < rectNodes.length; r++) {
        try {
          var rb = rectNodes[r].getBBox();
          if (rb.width > 20 && rb.height > 14 && rb.width < vb.width * 0.88) {
            rects.push({ el: rectNodes[r], box: rb });
          }
        } catch (e) {}
      }
      var texts = svg.querySelectorAll('text');
      for (var t = 0; t < texts.length; t++) {
        var el = texts[t];
        try {
          var tb = el.getBBox();
          if (!tb || tb.width <= 0) continue;
          var cx = tb.x + tb.width / 2;
          var cy = tb.y + tb.height / 2;
          // 1) If text sits inside a rect and overflows it, shrink font or apply textLength
          for (var k = 0; k < rects.length; k++) {
            var rbox = rects[k].box;
            if (cx >= rbox.x - 4 && cx <= rbox.x + rbox.width + 4 && cy >= rbox.y - 2 && cy <= rbox.y + rbox.height + 2) {
              var maxW = Math.max(24, rbox.width - 14);
              if (tb.width > maxW) {
                var ratio = maxW / tb.width;
                var cs = parseFloat(window.getComputedStyle(el).fontSize || '13');
                if (ratio >= 0.72 && cs > 10) {
                  el.style.fontSize = Math.max(10, Math.floor(cs * ratio * 10) / 10) + 'px';
                } else {
                  el.setAttribute('textLength', String(Math.floor(maxW)));
                  el.setAttribute('lengthAdjust', 'spacingAndGlyphs');
                }
                tb = el.getBBox();
              }
              break;
            }
          }
          // 2) Keep text inside viewBox horizontal bounds
          var pad = 8;
          if (tb.width > vb.width - pad * 2) {
            el.setAttribute('textLength', String(Math.floor(vb.width - pad * 2)));
            el.setAttribute('lengthAdjust', 'spacingAndGlyphs');
            tb = el.getBBox();
          }
          if (tb.x < vb.x + pad) {
            var dxL = (vb.x + pad) - tb.x;
            var curX = parseFloat(el.getAttribute('x'));
            if (!isNaN(curX)) el.setAttribute('x', String(Math.round((curX + dxL) * 10) / 10));
          } else if (tb.x + tb.width > vb.x + vb.width - pad) {
            var dxR = (tb.x + tb.width) - (vb.x + vb.width - pad);
            var curXR = parseFloat(el.getAttribute('x'));
            if (!isNaN(curXR)) el.setAttribute('x', String(Math.round((curXR - dxR) * 10) / 10));
          }
        } catch (e) {}
      }
    }
  }
  function report() {
    if (!root) return;
    var h = Math.ceil(root.getBoundingClientRect().height);
    if (h > 0 && Math.abs(h - last) >= 2) {
      last = h;
      try { window.parent.postMessage({ type: 'wf-canvas-height', id: id, height: h }, '*'); } catch (e) {}
    }
  }
  /**
   * 窄屏（≤480px）修正模型生成的固定多列网格。
   * 2026-12-11 课后总结实测：模型常写 grid-template-columns: 96px 1fr 108px
   * 这类三列，宿主把 720px 画布压到 280px 后，中间列只剩 30px，中文逐字竖排。
   * 这里把「三列及以上且某列被挤到 64px 以下」的网格改成两行：
   * 首列独占一行，后两列左右分布；宽屏恢复原样。
   */
  function normalizeNarrowGrids() {
    if (!root) return;
    var narrow = window.innerWidth <= 480;
    var svgs = root.querySelectorAll('svg');
    for (var s = 0; s < svgs.length; s++) {
      var vb = (svgs[s].getAttribute('viewBox') || '').split(/\\s+/).map(parseFloat);
      var wide = vb.length === 4 && vb[2] >= 600 && vb[3] > 0 && vb[3] <= 200;
      if (narrow && wide) svgs[s].setAttribute('data-wf-wide-svg', '1');
      else svgs[s].removeAttribute('data-wf-wide-svg');
    }
    var nodes = root.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (narrow) {
        if (el.getAttribute('data-wf-narrow')) continue;
        var cs = window.getComputedStyle(el);
        if (cs.display !== 'grid' && cs.display !== 'inline-grid') continue;
        var tracks = (cs.gridTemplateColumns || '').split(/\\s+/).filter(function (v) { return v && v !== 'none'; });
        var box = el.getBoundingClientRect();
        if (tracks.length === 2 && box.width < 360 && (el.textContent || '').trim().length >= 18) {
          // 两栏对照卡在 280px 下也会把副标题挤成竖排，直接上下堆叠
          el.setAttribute('data-wf-narrow', 'stack');
          el.style.setProperty('grid-template-columns', 'minmax(0, 1fr)', 'important');
          continue;
        }
        if (tracks.length < 3) continue;
        var minTrack = Infinity;
        for (var t = 0; t < tracks.length; t++) {
          var px = parseFloat(tracks[t]);
          if (isFinite(px)) minTrack = Math.min(minTrack, px);
        }
        if (box.width >= 340 && minTrack >= 64 && el.scrollWidth <= el.clientWidth + 1) continue;
        el.setAttribute('data-wf-narrow', '1');
        el.style.setProperty('grid-template-columns', 'minmax(0, 1fr) auto', 'important');
        el.style.setProperty('column-gap', '8px', 'important');
        el.style.setProperty('row-gap', '2px', 'important');
        if (el.firstElementChild) el.firstElementChild.style.setProperty('grid-column', '1 / -1', 'important');
      } else if (el.getAttribute('data-wf-narrow')) {
        el.removeAttribute('data-wf-narrow');
        el.style.removeProperty('grid-template-columns');
        el.style.removeProperty('column-gap');
        el.style.removeProperty('row-gap');
        if (el.firstElementChild) el.firstElementChild.style.removeProperty('grid-column');
      }
    }
  }
  function init() {
    try { normalizeNarrowGrids(); fitSvgText(); } catch (e) {}
    report();
  }
  window.addEventListener('resize', function () { normalizeNarrowGrids(); setTimeout(report, 40); });
  if (typeof ResizeObserver !== 'undefined' && root) new ResizeObserver(report).observe(root);
  var it = null;
  function emitInteraction(tag) {
    if (!root) return;
    if (it) clearTimeout(it);
    it = setTimeout(function () {
      var parts = tag ? [tag] : [], ctrls = root.querySelectorAll('input[type="range"]'), outs = root.querySelectorAll('[data-wf-metric]');
      for (var i = 0; i < ctrls.length && i < 3; i++) parts.push((ctrls[i].getAttribute('aria-label') || ctrls[i].getAttribute('data-wf-ctrl') || ('参数' + (i + 1))) + '=' + ctrls[i].value);
      var ab = root.querySelector('button[aria-pressed="true"],button.active');
      if (ab && ab.textContent) parts.push('情境=' + ab.textContent.trim().slice(0, 18));
      for (var j = 0; j < outs.length && j < 3; j++) { var ml = outs[j].getAttribute('data-wf-metric'); if (ml && outs[j].textContent) parts.push(ml + ':' + outs[j].textContent.trim().slice(0, 18)); }
      if (parts.length) { try { window.parent.postMessage({ type: 'wf-canvas-interaction', id: id, summary: parts.join('，').slice(0, 260) }, '*'); } catch (e) {} }
    }, 250);
  }
  if (root) {
    root.addEventListener('input', function () { emitInteraction('拖动'); });
    root.addEventListener('change', function () { emitInteraction('调整'); });
    root.addEventListener('click', function (e) { if (e.target && e.target.closest && e.target.closest('button')) emitInteraction('切换'); });
  }
  window.addEventListener('load', init);
  setTimeout(init, 40);
  setTimeout(report, 260);
})();
${'</'}script>
</body>
</html>`;
});

function onMessage(event: MessageEvent) {
  // 只接受本 iframe 的回执：srcdoc iframe 是不透明源，event.origin 固定为 'null'。
  // 仅校验 data.id（可被猜中/伪造）不足以阻止其它窗口/脚本伪造高度消息。
  if (event.source !== frameEl.value?.contentWindow) return;
  if (event.origin !== 'null') return;
  const data = event.data as { type?: unknown; id?: unknown; height?: unknown; summary?: unknown } | null;
  if (!data || data.id !== frameId) return;
  if (data.type === 'wf-canvas-interaction') {
    recordBoardInteraction(props.title, String(data.summary || ''));
    return;
  }
  if (data.type !== 'wf-canvas-height') return;
  contentReported.value = true;
  clearWatchdog();
  const h = Number(data.height);
  if (Number.isFinite(h) && h > 0) {
    // 上限从 920 抬到 2400：窄屏把多列网格折成两行后画布会明显变高，
    // 920 会直接裁掉「按方向归堆」等下半段内容（2026-12-11 课后总结走查）。
    frameHeight.value = Math.max(160, Math.min(2400, Math.ceil(h)));
  }
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') remountFrame();
}

watch(
  () => props.html,
  () => {
    contentReported.value = false;
    frameRetries = 0;
    frameHeight.value = 320;
    armWatchdog();
  },
);

let io: IntersectionObserver | null = null;
onMounted(() => {
  window.addEventListener('message', onMessage);
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (typeof IntersectionObserver !== 'undefined' && rootEl.value) {
    io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !contentReported.value) remountFrame(); });
    io.observe(rootEl.value);
  }
  armWatchdog();
});
onBeforeUnmount(() => {
  clearWatchdog();
  io?.disconnect(); io = null;
  window.removeEventListener('message', onMessage);
  document.removeEventListener('visibilitychange', onVisibilityChange);
});
</script>

<style scoped>
.wf-sandbox {
  width: 100%;
  /* 10px 不在圆角阶梯（4/6/8/12/16/999）上，对齐 md 档 */
  border-radius: var(--wf-radius-lg);
  overflow: hidden;
  /* 2027-01-02 设计一致性：画布外壳改用平台 token，浅/深由主题自动翻转。 */
  background: var(--surface);
}

.wf-sandbox__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  padding: var(--wf-space-2) var(--wf-space-3) var(--wf-space-1);
}

.wf-sandbox__title-wrap {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
}

.wf-sandbox__title {
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--ink);
  line-height: 1.35;
}

.wf-sandbox__badge {
  font-size: var(--mk-fs-micro);
  padding: 1px 7px;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue-deep);
  white-space: nowrap;
}

.wf-sandbox__expand {
  flex: 0 0 auto;
  min-height: 24px;
  font-size: var(--mk-fs-micro);
  padding: 2px 8px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  white-space: nowrap;
}

.wf-sandbox__expand:hover {
  border-color: var(--blue);
  color: var(--blue-deep);
}

.wf-sandbox__frame {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
  transition: height 140ms ease;
}

@media (max-width: 640px) {
  .wf-sandbox__head {
    padding: var(--wf-space-2) var(--wf-space-2) var(--wf-space-1);
  }

  /* 放大是画布唯一入口，手机档抬到 44px 触控下限 */
  .wf-sandbox__expand {
    min-height: 44px;
    padding: 8px 12px;
    font-size: var(--mk-fs-micro);
  }
}
</style>
