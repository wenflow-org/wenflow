/**
 * DataFlowGraph 量测循环 / 布局看门狗 / watcher 生命周期。
 * 拆分自 DataFlowGraph.vue（行为不变）。
 */
import { nextTick, onBeforeUnmount, onMounted, watch, type ComputedRef, type Ref } from 'vue'
import type { FlowEdge, StageFlow } from '../dataFlow'
import { shouldDefaultShowSidecars } from './helpers'
import type { DisplayFlowStep } from './types'

export function useDfgLifecycle(options: {
  viewRef: Ref<HTMLElement | null>
  pipeRef: Ref<HTMLElement | null>
  dfgZoom: Ref<number>
  sampleDfgBaseW: () => void
  maybeFitWidth: () => void
  resetZoomForStage: () => void
  measure: () => void
  rerenderIfMeasured: () => void
  flow: ComputedRef<StageFlow | undefined>
  flowSteps: ComputedRef<DisplayFlowStep[]>
  edgeSet: ComputedRef<FlowEdge[]>
  onlyVisible: Ref<boolean>
  showSidecars: Ref<boolean>
  focusId: Ref<string>
  hoverFamily: Ref<string>
  hoverCard: Ref<string>
  hoverChip: Ref<string>
  familyFocus: Ref<string>
  edgeFaded: Ref<boolean>
}) {
  const {
    viewRef, pipeRef, dfgZoom, sampleDfgBaseW, maybeFitWidth, resetZoomForStage,
    measure, rerenderIfMeasured, flow, flowSteps, edgeSet,
    onlyVisible, showSidecars, focusId, hoverFamily, hoverCard, hoverChip, familyFocus, edgeFaded,
  } = options

  let measureRaf = 0
  let measureTimer = 0
  /** 一次待执行的重测（rAF 与兜底定时器竞争触发，先到者执行、另一个作废） */
  let measurePending = false
  function scheduleMeasure() {
    if (measurePending) return
    measurePending = true
    cancelAnimationFrame(measureRaf)
    window.clearTimeout(measureTimer)
    const run = async () => {
      if (!measurePending) return
      measurePending = false
      window.clearTimeout(measureTimer)
      await nextTick()
      /* 基准宽在每次重测入口兜一次：面板首次可见时 onMounted 早于布局（clientWidth 仍为 0），
         只有 RO 那一拍可能也量不到；放这里任何触发重测的事件都能把基准宽补上 */
      sampleDfgBaseW()
      /* 默认适配宽度：首帧量到内容宽就把长链缩到刚好放下。
         改了 zoom 就不再往下走——watch(dfgZoom) 会自己排一次重测，
         这一次量到的是「改 zoom 之前」的布局，留着只会白算一帧。 */
      const beforeFit = dfgZoom.value
      maybeFitWidth()
      if (dfgZoom.value !== beforeFit) return
      measure()
    }
    measureRaf = requestAnimationFrame(run)
    // rAF 在后台标签页 / 嵌入式浏览器视口会被饿死（连线几何停更不恢复），
    // 兜底定时器保证重测终会执行；两者竞争，先到先跑
    measureTimer = window.setTimeout(run, 120)
  }

  let resizeObserver: ResizeObserver | null = null
  /** 挂载后的兜底重测：外框高度 / 字体 / 宿主缩放都不一定能在第一帧就位，
      漏一次就会把连线留在旧坐标上（换分辨率/缩放时实测整层漂到卡片外）。 */
  const settleTimers: number[] = []
  function onVisibilityChange() {
    if (document.visibilityState === 'visible') scheduleMeasure()
  }

  /* 布局看门狗（2026-12-09）：RO 只在「盒子尺寸」变化时触发，而连线错位最常见的成因
     恰恰是**只位移**——宿主缩放、字体回填、工具栏换行都会把卡片整体挪走而不改尺寸。
     每 500ms 读一次「卡片组相对内容层」的位移（两者随滚动同步移动，读数稳定），
     变了才重测。一次 getBoundingClientRect / 半秒，成本可以忽略，换来换分辨率后不漂。 */
  let guardTimer = 0
  let guardSig = ''
  function guardTick() {
    const pipe = pipeRef.value
    const cols = pipe?.querySelector<HTMLElement>('.dfg-cols')
    if (!pipe || !cols) return
    const p = pipe.getBoundingClientRect()
    const c = cols.getBoundingClientRect()
    const sig = [
      Math.round(c.left - p.left), Math.round(c.top - p.top),
      Math.round(c.width), Math.round(c.height),
    ].join(',')
    if (guardSig && sig !== guardSig) scheduleMeasure()
    guardSig = sig
  }

  onMounted(() => {
    sampleDfgBaseW()
    scheduleMeasure()
    resizeObserver = new ResizeObserver(() => {
      sampleDfgBaseW()
      scheduleMeasure()
    })
    // 观察**视口**（缩放/宽度来源）、**内容层**（卡片增高/展开/折行后连线基准跟着变）
    // 与**外框**（工具栏换行会让画布整体下移而自身尺寸不变，只盯视口会漏掉）
    const frame = viewRef.value?.closest('.dfg-frame') as HTMLElement | null
    if (viewRef.value) resizeObserver.observe(viewRef.value)
    if (pipeRef.value) resizeObserver.observe(pipeRef.value)
    if (frame) resizeObserver.observe(frame)
    window.addEventListener('resize', scheduleMeasure)
    window.visualViewport?.addEventListener('resize', scheduleMeasure)
    // 后台标签页里的尺寸变化：RO/定时器可能被节流或丢弃，回到前台补一次
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', scheduleMeasure)
    // 字体晚到会改行高与换行，进而改卡片位置（RO 只在尺寸变化时触发，位置变化可能漏）
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => scheduleMeasure())
    }
    // 两次延迟兜底：首帧之后宿主页面的缩放/侧栏动画/数据回填都还可能改布局
    settleTimers.push(window.setTimeout(() => scheduleMeasure(), 350))
    settleTimers.push(window.setTimeout(() => scheduleMeasure(), 1100))
    guardTimer = window.setInterval(guardTick, 500)
  })
  onBeforeUnmount(() => {
    cancelAnimationFrame(measureRaf)
    window.clearTimeout(measureTimer)
    for (const t of settleTimers) window.clearTimeout(t)
    window.clearInterval(guardTimer)
    resizeObserver?.disconnect()
    window.removeEventListener('resize', scheduleMeasure)
    window.visualViewport?.removeEventListener('resize', scheduleMeasure)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', scheduleMeasure)
  })

  watch(flowSteps, scheduleMeasure, { deep: true })
  watch(edgeSet, scheduleMeasure)
  watch(onlyVisible, scheduleMeasure)
  watch(showSidecars, scheduleMeasure)
  watch(focusId, scheduleMeasure)
  watch(hoverFamily, rerenderIfMeasured)
  watch(hoverCard, rerenderIfMeasured)
  watch(() => flow.value?.stageId, () => {
    showSidecars.value = shouldDefaultShowSidecars(flow.value)
    /* 换阶段 = 换一条链：长度完全不同（1 步 vs 9 步），默认适配要重新算。
       用户在本阶段的缩放偏好不带过去。 */
    resetZoomForStage()
    scheduleMeasure()
  }, { immediate: true })
  /* 缩放变化：内容层宽度与整套坐标基准都变（measure 里有 ÷zoom），必须重测；
     先 sampleDfgBaseW 是兜底——视口滚动条随缩放出现/消失会改 clientWidth */
  watch(dfgZoom, () => {
    sampleDfgBaseW()
    scheduleMeasure()
  })
  // hover / 数据族聚焦只影响边的高亮态（无需重测 DOM），轻量重算几何
  watch(hoverChip, rerenderIfMeasured)
  watch(familyFocus, rerenderIfMeasured)
  watch(edgeFaded, rerenderIfMeasured)

  return { scheduleMeasure }
}
