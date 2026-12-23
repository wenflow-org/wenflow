/**
 * DataFlowGraph 画布缩放 / 平移（拆分自 DataFlowGraph.vue，行为不变）。
 */
import { computed, nextTick, ref, type Ref } from 'vue'
import { resolveVisualScale } from '@/utils/zoom'

export function useDfgZoom(viewRef: Ref<HTMLElement | null>, pipeRef: Ref<HTMLElement | null>) {
  /* ===== 画布缩放（2026-10-13 用户：字段旅程也要支持缩放）=====
     zoom 套在**内容层**（.dfg-pipe）而不是滚动视口上：zoom 参与布局，套在视口上会让视口可视宽
     跟着内容一起放大（实测 150% 时视口 1590 = 内容 1590），右侧溢出卡片且没有可平移余量。
     语义同总览画布（见 Orchestrator.vue）：**指定 px = 层自有宽，肉眼宽 = 自有宽 × zoom**，
     所以内容层的宽度必须由 JS 给「基准宽」的 px（width:auto / 100% 会被父级可视宽钉住，
     放大时卡片文字涨、卡片框不涨 → 文字溢框）。
     坐标换算（measure）：实测 rect 是**视口可视 px**，而 SVG 与列坐标都在层自有 px 里，
     所以整套量测除以 zoom；滚动量也在视口 px 里，同除。 */
  const DFG_ZOOM_MIN = 0.25
  const DFG_ZOOM_MAX = 3
  const DFG_ZOOM_WHEEL_K = 0.0015
  const dfgZoom = ref(1)
  /** 内容层基准宽（= 100% 时视口内容宽）；只在量得到宽度时更新 */
  const dfgBaseW = ref(0)
  const dfgZoomStyle = computed(() => ({
    zoom: String(dfgZoom.value),
    width: dfgBaseW.value ? `${dfgBaseW.value}px` : undefined,
  }))
  function sampleDfgBaseW() {
    const view = viewRef.value
    if (!view || !view.clientWidth) return
    const cs = getComputedStyle(view)
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
    dfgBaseW.value = Math.max(0, Math.round(view.clientWidth - pad))
  }
  /** 滚轮缩放：连续无档位，以指针为锚点（锚点用「视口滚动量 + 层自有坐标」换算，
      缩放前后让指针下的那一点停在原地） */
  async function onDfgWheelZoom(e: WheelEvent) {
    const view = viewRef.value
    if (!view) return
    const raw = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
    const before = dfgZoom.value
    dfgZoom.value = Math.min(DFG_ZOOM_MAX, Math.max(DFG_ZOOM_MIN, before * Math.exp(-raw * DFG_ZOOM_WHEEL_K)))
    const next = dfgZoom.value
    if (next === before) return
    /* 用户动过缩放 = 接管：此后不再自动 fit（否则窗口一 resize 就把用户的缩放拉回去） */
    dfgZoomUserSet = true
    /* clientX / getBoundingClientRect 是**视觉** px，scrollLeft 是**逻辑** px：
       `.ac` 在 2K/4K 有 zoom 1.15/1.3，不先除页面缩放就会把锚点算大 15%–30%。 */
    const pageZoom = resolveVisualScale(view) || 1
    const r0 = view.getBoundingClientRect()
    const px = ((e.clientX - r0.left) / pageZoom + view.scrollLeft) / before
    const py = ((e.clientY - r0.top) / pageZoom + view.scrollTop) / before
    await nextTick()
    const r1 = view.getBoundingClientRect()
    view.scrollLeft = px * next - (e.clientX - r1.left) / pageZoom
    view.scrollTop = py * next - (e.clientY - r1.top) / pageZoom
  }

  /* ===== 默认适配宽度（2026-12-09 用户：9 步长链不该一进来就横滚）=====
     03 课堂教学 9 步 / 仿真与评测 9 步，横排后内容宽 4000px+，视口只有 1300px 左右。
     默认 100% 意味着「打开就只看到前 3 张卡，剩下 6 张要横滚」，而这张图的用途本来就是
     「一眼看完整条链路」。所以在**首帧量到内容宽**后自动降到刚好放下，之后的滚轮缩放
     仍以用户为准（一旦手动缩放就不再自动适配，窗口 resize 也不夺回控制权）。

     下限 0.2：9 步链（11 张 300px 卡 + 走廊）在 1280 视口、左导航展开时，画布可用宽约
     987px，实测内容宽 4080px → 需要 24.2% 才能整行放下。0.3 的旧下限会把 03 课堂
     （正好 24.2%）卡在 30% 并留下约 190px 横向溢出——「默认看全貌」就名存实亡。
     再低就只剩色块没有信息量，所以停在 0.2。想看字就滚轮放大或点回 100%——两者都在工具栏上。
     宁可默认给全貌再让人放大，也不要默认只给前 3 张卡逼人横滚。 */
  const DFG_FIT_MIN = 0.2
  /** 用户是否手动改过缩放：改过就不再自动 fit（否则每帧都被拉回去，跟「不能用」没区别） */
  let dfgZoomUserSet = false
  /** 本次挂载 / 本阶段是否已做过默认适配（只在首次量到内容宽时做一次） */
  let dfgFitDone = false

  /** 内容层在「层自有 px」里的实际宽度。
      实测（2026-12-09）：`scrollWidth` 就是层自有 px——CSS `zoom` 从 1 拉到 1.57，
      它一直报 4116 不变，而 getBoundingClientRect().width 跟着涨到 6400。
      所以**不要**再除以 zoom（除以 zoom 会让 52% 时算出 0.17，一路撞到下限 0.3）。
      相比只读 `.dfg-cols` 的宽度，这里还多含了内容层左右各 24px 的内边距——
      漏掉那 48px，fit 出来的比例偏大，右侧会留下十几像素的横向滚动。 */
  function dfgContentWidth(): number {
    return pipeRef.value?.scrollWidth || 0
  }

  /** 按当前内容宽算「刚好放进视口」的缩放；不需要缩（内容本来就窄）时返回 1。 */
  function dfgFitZoom(): number {
    const view = viewRef.value
    if (!view || !view.clientWidth) return 1
    const content = dfgContentWidth()
    if (!content) return 1
    const cs = getComputedStyle(view)
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
    const avail = view.clientWidth - pad
    if (avail <= 0) return 1
    /* content 已归一化成层自有 px，avail 是视觉 px——两者在 zoom=1 时同尺度，
       所以比值就是目标 zoom。页面整体缩放由 .ac 承担，这里不用再除。
       取 floor 不取 round：四舍五入会把 0.3292 抬成 0.333，画布反而溢出几个像素。 */
    const ratio = avail / content
    /* 只缩不放（2026-12-13 审计复核）：内容层在 4K 被汇总条撑到视口宽（2755），
       zoom 放大到 149% 会把内容层一起放大到 4108，右侧卡片与汇总条被裁掉——
       「适配宽度」只做缩小，宽屏余量留给画布居中。 */
    if (ratio >= 0.995) return 1
    return Math.max(DFG_FIT_MIN, Math.floor(ratio * 1000) / 1000)
  }

  /** 首次量到内容宽时自动适配一次；用户手动缩放过就永久让位。 */
  function maybeFitWidth() {
    if (dfgFitDone || dfgZoomUserSet) return
    if (!viewRef.value?.clientWidth) return
    const content = dfgContentWidth()
    if (!content) return
    dfgFitDone = true
    const target = dfgFitZoom()
    if (Math.abs(target - dfgZoom.value) > 0.005) dfgZoom.value = target
  }

  /** 工具栏「适配宽度」：显式重算一次（用户主动点了，就重新接管）。 */
  function fitDfgWidth() {
    dfgZoomUserSet = false
    dfgFitDone = true
    dfgZoom.value = dfgFitZoom()
  }

  /** 工具栏百分比按钮：回 100% 并解除「适配」意图（下次 resize 不再自动缩小）。 */
  function resetDfgZoom() {
    dfgZoomUserSet = true
    dfgFitDone = true
    dfgZoom.value = 1
  }

  /** 换阶段：用户缩放偏好不带过去，重新允许自动适配 */
  function resetZoomForStage() {
    dfgFitDone = false
    dfgZoomUserSet = false
    dfgZoom.value = 1
  }

  /* 抓取式拖动平移：放大后视口两轴都有滚动范围（overflow: auto 由视口给） */
  const dfgPanning = ref(false)
  let dfgPanStart: { x: number; y: number; left: number; top: number; id: number; moved: boolean; zoom: number } | null = null
  /* 拖动后浏览器仍会补发一次 click（落点可能在某枚字段芯片上）→ 捕获阶段吞掉，避免误开字段抽屉 */
  let dfgSuppressClick = false
  function onDfgPointerDown(e: PointerEvent) {
    const view = viewRef.value
    if (!view || e.button !== 0 || e.pointerType === 'touch') return
    dfgPanStart = {
      x: e.clientX, y: e.clientY,
      left: view.scrollLeft, top: view.scrollTop,
      id: e.pointerId, moved: false,
      zoom: resolveVisualScale(view) || 1
    }
  }
  function onDfgPointerMove(e: PointerEvent) {
    const view = viewRef.value
    if (!view || !dfgPanStart || e.pointerId !== dfgPanStart.id) return
    const dx = (e.clientX - dfgPanStart.x) / dfgPanStart.zoom
    const dy = (e.clientY - dfgPanStart.y) / dfgPanStart.zoom
    if (!dfgPanStart.moved) {
      if (Math.abs(dx) + Math.abs(dy) < 4) return
      dfgPanStart.moved = true
      dfgPanning.value = true
      window.getSelection()?.removeAllRanges()
    }
    view.scrollLeft = dfgPanStart.left - dx
    view.scrollTop = dfgPanStart.top - dy
    e.preventDefault()
  }
  function onDfgPointerUp(e: PointerEvent) {
    if (!dfgPanStart || e.pointerId !== dfgPanStart.id) return
    const moved = dfgPanStart.moved
    dfgPanStart = null
    dfgPanning.value = false
    if (moved) {
      dfgSuppressClick = true
      window.setTimeout(() => { dfgSuppressClick = false }, 0)
    }
  }
  function onDfgClickCapture(e: MouseEvent) {
    if (!dfgSuppressClick) return
    dfgSuppressClick = false
    e.stopPropagation()
    e.preventDefault()
  }

  return {
    dfgZoom, dfgBaseW, dfgZoomStyle, sampleDfgBaseW,
    onDfgWheelZoom, maybeFitWidth, fitDfgWidth, resetDfgZoom, resetZoomForStage,
    dfgPanning, onDfgPointerDown, onDfgPointerMove, onDfgPointerUp, onDfgClickCapture,
  }
}
