/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「概览」页签与学习状态读数的读数单源（纯派生，无接口调用）——
 * 运行次数/通过率（窗口口径）、覆盖场景、最近运行、下一步引导、教学闭环五环、
 * 四读数条（LSS/KTL/LF/LSB，含 0–10 / 0–100 刻度兼容）与出处口径、能力维度空态。
 * 红线不变：所有数字只来自本页已加载的真实数据，无字段的读数一律不显示或不硬造。
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import { loadCaliber } from '@/views/admin/opsShared'
import { RUNS_TAB_WINDOW } from '@/views/admin/vlab'
import {
  LEARNER_METRICS,
  LEARNER_METRIC_BAND_HUNDRED,
  toneOfHundred
} from '@/utils/learnerMetrics'
import type {
  AbilityDim,
  Detail,
  LoopStage,
  LsmRow,
  MemoryData,
  ProfileTab,
  RunItem,
  StoryItem
} from '@/views/admin/virtual-profile/types'

export interface UseVirtualProfileOverviewDeps {
  d: ComputedRef<Detail | undefined>
  /** 会话流水窗口（会话组合式函数派生） */
  allRuns: ComputedRef<RunItem[]>
  stories: Ref<StoryItem[]>
  memoryData: Ref<MemoryData | null>
  activeSessionId: ComputedRef<string | null>
  /** 进入座舱（会话组合式函数） */
  goCockpit: () => void
  /** 打开启动抽屉（主 SFC） */
  openLaunch: () => void
  /** 当前页签（「下一步」里的「去故事池」） */
  activeTab: Ref<ProfileTab>
  /** 四读数（单次会话快照）与取样时刻（详情组合式函数） */
  learnerMetrics: Ref<Record<string, number> | null>
  learnerMetricsAt: Ref<string | null>
}

export function useVirtualProfileOverview(deps: UseVirtualProfileOverviewDeps) {
  const {
    d,
    allRuns,
    stories,
    memoryData,
    activeSessionId,
    goCockpit,
    openLaunch,
    activeTab,
    learnerMetrics,
    learnerMetricsAt
  } = deps

  /* ===== 概览 pane / 状态条读数（原型 renderVLearnerDetail index.html:2403-2482）===== */

  /** 运行次数 / 通过率（原型 statstrip 2473-2478）：来源 Detail.runs（会话流水窗口，上限 RUNS_TAB_WINDOW）。
      通过率＝终态 completed（tone ok 或 result completed）/ 窗口内运行次数；无运行 → null（模板显示 —）。 */
  const runStats = computed(() => {
    const total = allRuns.value.length
    const done = allRuns.value.filter((r) => r.tone === 'ok' || r.result === 'completed').length
    return {
      total,
      done,
      passRate: total ? Math.round((done / total) * 100) : null,
      // 恰好达到窗口上限时可能仍被截断 → 保守标注「加载窗口」
      exact: (d.value?.runs || []).length < RUNS_TAB_WINDOW
    }
  })

  /** 通过率窗口口径（P1#21，2026-10-02 人类可读性）：卡面「（近 N 次）」小字 +
      title 写明窗口与截断——与主页 KPI「完成率」（全量口径）同名异义问题就地披露 */
  const passRateTitle = computed(() => {
    const s = runStats.value
    if (!s.total) return '暂无运行记录，无通过率'
    const win = s.exact
      ? `最近 ${s.total} 次运行`
      : `最近 ${RUNS_TAB_WINDOW} 次运行（加载窗口上限，非全量口径）`
    return `${win}内完成 ${s.done} 次（主页「完成率」为全量统计，范围不同）`
  })

  /** 覆盖场景：运行记录里出现过的去重故事（storyId/storyTitle），按出现次数降序。
      无故事关联的运行不计入（不是「场景」）；无运行 → []，模板显示 —。 */
  const sceneStats = computed(() => {
    const map = new Map<string, { name: string; count: number; done: number }>()
    for (const r of allRuns.value) {
      const key = r.storyId || r.storyTitle || ''
      if (!key) continue
      const row = map.get(key) || { name: r.storyTitle || r.storyId || '', count: 0, done: 0 }
      row.count += 1
      if (r.tone === 'ok' || r.result === 'completed') row.done += 1
      map.set(key, row)
    }
    return [...map.values()].sort((a, b) => b.count - a.count)
  })

  /** 主测场景：出现最频繁的运行场景（无场景 → 空串，模板用 topSceneEmpty 说明原因） */
  const topScene = computed(() => sceneStats.value[0]?.name || '')
  /** 无场景分两种：根本没跑过，或跑过但运行没关联故事场景（后者不能写成「还没有运行」） */
  const topSceneEmpty = computed(() => (allRuns.value.length ? '运行还没有关联故事场景' : '还没有运行，暂无主测场景'))

  /** 最近一次运行（按 createdAt 倒序，与运行页签同口径）：概览「最近运行」卡用。
      运行次数在页头状态条，本卡只回答「上次跑到哪、跑成什么样」。 */
  const latestRun = computed<RunItem | null>(() => {
    const runs = allRuns.value
    if (!runs.length) return null
    return runs.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null
  })

  /** 概览的「下一步」：把散在故事池 / 运行 / 座舱三个入口收敛成一张可执行卡 */
  const nextStep = computed(() => {
    const latest = latestRun.value
    if (activeSessionId.value) {
      return {
        state: latest?.tone === 'bad' ? '最近运行失败' : '有运行在进行',
        hint: '打开运行详情查看进度或排查；继续、暂停、终止都在那里。',
        label: '查看运行',
        action: () => goCockpit()
      }
    }
    if (!stories.value.length) {
      return {
        state: '还没有故事',
        hint: '先为这个画像生成一个故事；故事决定这一轮模拟的学习需求。',
        label: '去故事池',
        action: () => { activeTab.value = 'stories' }
      }
    }
    if (!latest) {
      return {
        state: '未运行',
        hint: '故事已就绪。选一个故事开始第一次运行，运行记录、模拟日程与记忆数据会开始积累。',
        label: '开始第一次运行',
        action: () => openLaunch()
      }
    }
    return {
      state: '最近一次已完成',
      hint: '可以换一个故事，或再发起一次对比两次表现。',
      label: '再发起一次',
      action: () => openLaunch()
    }
  })

  /** 概览「最近运行」脚注（2026-11-12，对齐 LearnerDetail 撤页级读数条）：
      通过率与覆盖场景下沉到运行上下文里读；运行次数由「运行记录」页签角标承担，
      记忆点由「记忆池」卡头承担，同一屏不再出现两份同义数字。 */
  const runSummary = computed(() => {
    if (!allRuns.value.length) return ''
    const rs = runStats.value
    const pass = rs.passRate == null ? '通过率 —' : `通过率 ${rs.passRate}%（近 ${rs.total} 次）`
    const cover = sceneStats.value.length ? `覆盖 ${sceneStats.value.length} 个场景` : '场景未关联'
    return `${pass} · ${cover}`
  })
  const runSummaryTitle = computed(() => {
    if (!allRuns.value.length) return undefined
    const cover = sceneStats.value.length
      ? `运行记录里出现过的不同场景（故事）数：${sceneStats.value.length}`
      : '运行记录尚未关联故事场景，覆盖数为 0'
    return `${passRateTitle.value}。${cover}。`
  })

  /** 教学闭环定位（原型 loopStrip index.html:1708-1722，五环）。
      原型读数是平台级「今日吞吐」；本页只有该画像的数据 → 用故事池 counts 与记忆池 counts 真实汇总，
      缺失源（记忆池未加载）显示 —，不套用原型数字。 */
  const loopStages = computed<LoopStage[]>(() => {
    const sum = (pick: (s: StoryItem) => number | undefined) => stories.value.reduce((n, s) => n + (pick(s) || 0), 0)
    const goalTotal = sum((s) => s.goalCount)
    const pathTotal = sum((s) => s.pathCount)
    const learnTotal = sum((s) => s.learnCount)
    const mem = memoryData.value
    const due = mem ? mem.counts.dueReview : null
    const completed = mem ? mem.counts.completed : null
    // 当前环：最近一次会话的 currentStage（RunItem.stage），关键词归类到五环
    const latest = allRuns.value
      .slice()
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0]
    const stage = String(latest?.stage || '').toLowerCase()
    const currentIdx = stage.includes('goal')
      ? 0
      : stage.includes('path')
        ? 1
        : stage.includes('learn') || stage.includes('teach')
          ? 2
          : stage.includes('wrap') || stage.includes('checkpoint') || stage.includes('evaluat')
            ? 3
            : stage.includes('memor') || stage.includes('review')
              ? 4
              : -1
    /* 路径从未生成时不得把「教学回合」高亮为当前环（2026-10-31 五轮评审 P1）：
       目标确认后状态机可能把 latest.stage 推到 teaching，但 pathTotal=0——钳回「路径规划」 */
    const currentIdx2 = currentIdx >= 2 && pathTotal === 0 ? 1 : currentIdx
    const toneOf = (i: number): LoopStage['tone'] => {
      if (i === 4 && (due ?? 0) > 0) return 'alert'
      /* 零运行：五环都还没走过，全部中性（2026-12-01 走查：此前把阶段 1 点亮成 active，
         0 运行画像第一眼被读成「已经卡在目标对话」）。真正进入某阶段后再亮蓝。 */
      if (!allRuns.value.length) return 'idle'
      /* 指针前 = done、指针 = active、指针后 = idle（2026-10-31 五轮评审 P1：
         原来指针之后也全落 done 绿边，0 教学会话/0 成果被画成已完成） */
      return i < currentIdx2 ? 'done' : i === currentIdx2 ? 'active' : 'idle'
    }
    return [
      { name: '目标对话', meta: '澄清目标与约束', val: `${goalTotal} 会话`, tone: toneOf(0), title: `来源：故事池目标会话合计 ${goalTotal}` },
      { name: '路径规划', meta: '生成阶段化路径', val: `${pathTotal} 路径`, tone: toneOf(1), title: `来源：故事池路径合计 ${pathTotal}` },
      { name: '教学回合', meta: '回合讲解与追问', val: `${learnTotal} 教学会话`, tone: toneOf(2), title: `来源：故事池教学会话合计 ${learnTotal}` },
      { name: '课后评估', meta: '产出与掌握评估', val: completed == null ? '—' : `${completed} 成果`, tone: toneOf(3), title: completed == null ? '记忆数据未加载，暂无完成事项读数' : `来源：最近完成事项（共 ${completed} 项）` },
      { name: '记忆复习', meta: '遗忘曲线复习', val: due == null ? '—' : `${due} 待办`, tone: toneOf(4), title: due == null ? '记忆数据未加载，暂无到期读数' : `来源：到期复习（共 ${due} 条）` }
    ]
  })

  /** 学习状态读数（原型 learningState index.html:1723-1737 / lsm）
      数据来源：绑定账号学习者模型的单次会话快照（0-10 真实量纲）。
      无读数 → []，模板渲染 MkEmptyState；条宽按 0-10 归一（对齐 LearnerDetail，非原型 ktl/320 自造量纲）。
      标签/参考带/色调阈值单点取自 learnerMetrics.ts——此前本页与 LearnerDetail 各写一套
      （参考带一边「参考 4–7」一边「0-10，越高越累」）。 */
  const lsmRows = computed<LsmRow[]>(() => {
    const m = learnerMetrics.value
    if (!m) return []
    // 全 0 = 该账号还没有学习活动，不是「压力 0 / 疲劳 0」。四条全 0 时按无读数处理，
    // 否则零运行画像会挂出四根 0.0 的条，读起来像真的取样过。
    const hasSignal = LEARNER_METRICS.some((def) => {
      const v = m[def.key]
      return typeof v === 'number' && Number.isFinite(v) && v !== 0
    })
    if (!hasSignal) return []
    /* 刻度兼容（2026-12-01）：同一条读数在不同响应里出现过 0–10（learning_metrics 内部）
       与 0–100（display 契约）两种刻度。>10 视为已经换算；否则按内部 0–10 放大。
       这样 2.59 显示 25.9、25.9 仍显示 25.9，不会把 25.9 再乘 10 画成满格。 */
    const hundredOf = (v: number): number => {
      const hundred = Math.abs(v) > 10 ? v : v * 10
      return Math.max(-100, Math.min(100, hundred))
    }
    const rows: LsmRow[] = []
    for (const def of LEARNER_METRICS) {
      const v = m[def.key]
      if (v == null || !Number.isFinite(v)) continue
      const hundred = hundredOf(v)
      const raw = toneOfHundred(def.key, hundred)
      const tone: LsmRow['tone'] = raw === '' || raw === 'warn' ? 'warn' : raw
      const band = LEARNER_METRIC_BAND_HUNDRED[def.key]
      rows.push({
        label: def.label,
        // LSB 是差值：条宽取绝对值，方向由色调与正负值表达；0 不画条。其余读数负值也不画负宽。
        pct: Math.max(0, Math.min(100, def.key === 'lsb' ? Math.abs(hundred) : hundred)),
        tone,
        value: def.key === 'lsb'
          ? `${hundred > 0 ? '+' : ''}${hundred.toFixed(1)}`
          : hundred.toFixed(1),
        ref: band.band,
        refTitle: band.bandTitle,
        refCls: `mk-badge--${raw || 'muted'}`
      })
    }
    return rows
  })

  /** 四读数出处（单次会话运行时快照）：与「学习者详情」页的学习者级聚合态不同源，数值天然不同 */
  const loadCaliberNote = computed(() => loadCaliber('session-snapshot', learnerMetricsAt.value))

  /** 能力维度评分（原型 portrait pane 的 ranklist/meterrow index.html:2416-2421；原型 VL_DIMENSIONS 为假数据）。
      画像接口只有身份/偏好枚举（知识水平、性格基线、personalityTraits），无数值化维度 → 恒为空数组渲染空态（红线）。 */
  const abilityDimensions = computed<AbilityDim[]>(() => [])

  return {
    runStats,
    passRateTitle,
    sceneStats,
    topScene,
    topSceneEmpty,
    latestRun,
    nextStep,
    runSummary,
    runSummaryTitle,
    loopStages,
    lsmRows,
    loadCaliberNote,
    abilityDimensions
  }
}
