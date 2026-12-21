/**
 * 阶段推进步进 Tab 的三态 / 状态词 / 读数 / 悬停文案（SessionCockpit 步骤条）。
 *
 * 2026-12-21（R10 路径详情）：从 useSessionDerivations.ts 抽出——该文件已压在
 * filesize-baseline 的 783 行棘轮上，本轮新增的中断态判定不能再把它顶高。
 * 纯派生：消费工作区（阶段状态机）与少量呈现域输入，不持有状态、不发请求。
 *
 * 约定（与 cockpitStages 的 stageProgressParts / interruptedStage 同源）：
 * - 中断 / 暂停的那个阶段不得打勾（● + 中断），已完成的前序阶段保持 ✓ 且不挂异常前缀；
 * - 悬停 title 的前缀以 stageProgressParts 的 status 为准，避免「中断 · 中断」复读。
 */
import { computed, type ComputedRef } from 'vue'
import { stageFlow, type StageKey } from './cockpitStages'

export function useCockpitStepBar(deps: {
  isTerminal: ComputedRef<boolean>
  isPaused: ComputedRef<boolean>
  isBlackbox: ComputedRef<boolean>
  blackboxStatusWord: ComputedRef<string>
  stageDone: (st: StageKey) => boolean
  stageActive: (st: StageKey) => boolean
  effectiveStageIndex: ComputedRef<number>
  pathGenerationFailed: ComputedRef<boolean>
  wrapupProgressState: ComputedRef<'none' | 'partial' | 'done'>
  lessonContentPending: ComputedRef<boolean>
  interruptedStage: ComputedRef<StageKey | null>
  pausedStage: ComputedRef<StageKey | null>
  stageProgress: (st: string) => string
  stageProgressParts: (st: string) => { status: '' | '已暂停' | '中断' | '生成失败'; metric: string }
  stageLabel: (st: string) => string
  pathProgressText: ComputedRef<string>
}) {
  const {
    isTerminal, isPaused, isBlackbox, blackboxStatusWord,
    stageDone, stageActive, effectiveStageIndex, pathGenerationFailed,
    wrapupProgressState, lessonContentPending, interruptedStage, pausedStage,
    stageProgress, stageProgressParts, stageLabel, pathProgressText,
  } = deps

  /* 阶段推进 stepper 三态（done/active/idle 由真实阶段状态机推导）与 meta 文案 */
  /** 当前所处阶段（未终态时一律算「进行中」，即便 stageDone 已成立） */
  function isCurrentStage(st: StageKey): boolean {
    return !isTerminal.value && stageFlow.indexOf(st) === effectiveStageIndex.value
  }
  /* 「已推进」≠「已学完」：当前阶段原先只要 stageDone 成立就照打对勾，于是一整排四个绿色
     对勾与同排的「任务 1/13」「已开始 2/13 课」读成同一件事（2026-11-02 评审 R41/R59）。
     当前阶段永远用序号 + 描边表示，对勾只留给真的走过的阶段。 */
  function stepState(st: StageKey): 'done' | 'active' | 'idle' {
    /* 生成失败的 Path 格绝不能落进 done（绿勾）；用「进行中」的标记位 + stepStatusLabel
       「生成失败」文本表达异常，不新增第四个 CSS 态。 */
    if (st === 'path' && pathGenerationFailed.value) return 'active'
    /* 2026-12-21（R10 路径详情）：中断 / 暂停的那个阶段不得打勾——同一阶段不能
       ✓ 与「中断」同框。只有真正停下的阶段进 active；已完成的前序阶段保持 done。 */
    if (interruptedStage.value === st || pausedStage.value === st) return 'active'
    if (isCurrentStage(st)) return 'active'
    /* 总结格按「已出总结课次」推进：出了一部分就是进行中；全部出完才是已完成。 */
    if (st === 'wrapup' && wrapupProgressState.value === 'partial') return 'active'
    if (st === 'wrapup' && wrapupProgressState.value === 'done') return 'done'
    /* 2026-11-30 口径收紧：只有全部课程学完，学习 / 总结两格才打绿勾。
       课堂收尾、已出总结、0/N 课都只是阶段指针走完，内容轴没学完就保持进行态；
       已终态但未学完全部课程时由 stepStatusLabel 写成「中断」。 */
    const contentIncomplete = (st === 'learning' || st === 'wrapup') && lessonContentPending.value
    if (contentIncomplete && (stageDone(st) || stageActive(st))) return 'active'
    if (stageDone(st)) return 'done'
    if (stageActive(st)) return 'active'
    return 'idle'
  }
  /* 阶段 Tab 的前缀标记（2026-12-05 一体式步进 Tab；2026-12-14 改图形）：
     已完成 = Lucide Check、进行中 = 实心圆点、未进入 = 空心圆点。
     三种标记都读 stepState（与颜色同一判据），所以图形与下划线不会互相矛盾。 */
  /** 当前业务进度的文字徽标（2026-11-30）：与「正在查看的 Tab」分离，
      蓝色边框/底色只表达 activeTab，进度状态只在格内这枚小徽标里说。 */
  function stepStatusLabel(st: StageKey): string {
    if (st === 'path' && pathGenerationFailed.value) return '生成失败'
    /* 黑盒：阶段格与标题同词（2026-12-04）。运行中的阶段格沿用运行态词（启动中 / 自动运行中等），
       与标题/状态卡一致；2026-12-18 起黑盒也有阶段正文可看，但状态词仍按运行态读。 */
    if (isBlackbox.value) {
      if (stageDone(st)) return '已完成'
      if (stageActive(st) || isCurrentStage(st)) return blackboxStatusWord.value
      return '待进入'
    }
    if (pausedStage.value === st) return '已暂停'
    if (interruptedStage.value === st) return '中断'
    /* 目标对话入口的页面会话可能已是 completed，但课堂/路径仍在学：总结出了一部分就是进行中。
       「中断」只属于 interruptedStage（课堂中断时是学习格），不再让总结格跟着写「中断」。 */
    if (st === 'wrapup' && wrapupProgressState.value === 'partial') return '进行中'
    if (st === 'wrapup' && wrapupProgressState.value === 'done') return '已完成'
    const contentIncomplete = (st === 'learning' || st === 'wrapup') && lessonContentPending.value
    if (stageDone(st)) {
      if (contentIncomplete) return '进行中'
      return '已完成'
    }
    if (stageActive(st)) return isTerminal.value ? '中断' : isPaused.value ? '已暂停' : '进行中'
    return '待进入'
  }
  /* stepStatusTone 随一体式 Tab 重构退役（2026-12-05）：状态不再用彩色胶囊表达，
     改由 stepMark 的 ✓/●/○ 承担；颜色只需区分「已走过 / 正在走 / 没走」三档，
     那三档写死在 .cp-steptab--{done,active,idle} 的 CSS 里，不需要运行时算 tone。 */
  /** Tab 上的读数（每阶段一个不重影的数字，口径见 cockpitStages.ts#stageProgress）。 */
  function stepMeta(st: StageKey) {
    return stageProgress(st) || ''
  }
  /** 读数分两段渲染（2026-12-11）：异常前缀单独给语义色，数字保持弱化。 */
  function stepMetaParts(st: StageKey) {
    return stageProgressParts(st)
  }
  /** 阶段瓦片的悬停说明（2026-11-11）：1280 宽下阶段名/读数可能被省略号截断，
   *  瓦片本身必须能悬停读全；2026-12-18 起黑盒运行中也允许切页签，不再写「不可手动切换」。 */
  function stepTileTitle(st: StageKey) {
    /* 前缀状态以 stepMetaParts 的 status 为准（与界面可见标记同源），否则中断阶段
       的 title 会把「中断」念两遍（「学习 · 中断 · 中断 · 2/3 课」）。 */
    const parts = stepMetaParts(st)
    const status = parts.status || stepStatusLabel(st)
    const metric = parts.metric
    const body = `${stageLabel(st)} · ${status}${metric ? ` · ${metric}` : ''}`
    return `查看「${stageLabel(st)}」阶段 · ${body}。阶段完成＝全部课程学完（课堂已收尾或已出总结）`
  }
  /* 2026-11-04：页头「路径 任务 x/y」徽章与「阶段推进」Path 瓦片副标同源同串，
     同屏出现两次（评审「同屏重复」）。Path 瓦片已常驻该串时页头不再复述一遍。 */
  const pathProgressRepeatedInStepper = computed(() =>
    !!pathProgressText.value && stepMeta('path') === pathProgressText.value
  )

  return {
    isCurrentStage, stepState, stepStatusLabel, stepMeta, stepMetaParts, stepTileTitle,
    pathProgressRepeatedInStepper,
  }
}
