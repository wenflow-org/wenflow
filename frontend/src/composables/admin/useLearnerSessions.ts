/**
 * 学习者详情「教学会话」派生视图（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 *
 * 职责：从 useLearnerDetail 持有的会话窗口行 / 目标对话行派生：
 *  - 概览「最近课堂」预览（前 5 条、排除废弃）与卡头读数；
 *  - 教学会话 pane 的视角（有效 / 已废弃 / 窗口全部）、阶段筛选与空态分流；
 *  - 概览「目标对话」小节（按页级路径作用域收窄）。
 *
 * 不取数、不持有独立数据源：行与筛选状态仍由 useLearnerDetail 单实例持有。
 */
import { computed, type Ref } from 'vue'
import {
  LD_GOAL_PREVIEW, LD_SESSION_WINDOW,
  type LdGoalRow, type LdSessionRow,
} from './learnerDetailShared'

export function useLearnerSessions(options: {
  rows: Ref<LdSessionRow[]>
  goalRows: Ref<LdGoalRow[]>
  view: Ref<'active' | 'discarded' | 'all'>
  stageFilter: Ref<string>
  scopePathId: Ref<string>
}) {
  const { rows, goalRows, view, stageFilter, scopePathId } = options

  /** 概览左栏「最近会话」卡只取前 5 条；教学会话 pane 用全量（同源） */
  /* 概览「最近会话」预览默认排除已废弃（2026-10-11 走查：仿真跑批的废弃会话把真实记录顶出
     预览，5 条里 4 条同名废弃）；教学会话页签仍看全量窗口。meta 如实标注隐藏了多少条。 */
  const activeSessionRows = computed(() => rows.value.filter((r) => r.status !== 'discarded'))
  const recentSessionRows = computed(() => activeSessionRows.value.slice(0, 5))
  const discardedHiddenCount = computed(() => rows.value.length - activeSessionRows.value.length)
  const sessionPreviewMeta = computed(() => {
    const shown = recentSessionRows.value.length
    if (discardedHiddenCount.value) return `最近 ${shown} 节有效 · 已隐藏废弃 ${discardedHiddenCount.value}`
    /* 「窗口 N」不是总数：预览只有最近 20 节的加载窗（LD_SESSION_WINDOW），写成「共」
       会被读成该账号课堂总量（2026-11-22 审计 P3） */
    return rows.value.length > shown ? `最近 ${shown} 节 · 窗口 ${rows.value.length}` : `最近 ${shown} 节`
  })

  /* ---------- 会话视角 ----------
     窗口里过半是「已废弃」会话（实测 20 条中 14 条），真教学事件被顶出视线。
     语义核准（后端）：discarded 的唯一写入点是 resetSession（POST /sessions/:id/reset），
     即**学习者点「重新开始」后作废的旧会话**；仍属学习记录（不是可丢的脏数据）。
     口径与概览「最近会话」预览一致（废弃 = discarded）；超时/失败仍算有效。 */
  const ldSessDiscardedRows = computed(() => rows.value.filter((r) => r.status === 'discarded'))
  const ldSessViews = computed(() => [
    { key: 'active' as const, label: '有效', count: activeSessionRows.value.length, title: '有教学内容的课堂，含超时与失败的信号记录，不含重置作废的旧课堂' },
    { key: 'discarded' as const, label: '已废弃', count: ldSessDiscardedRows.value.length, title: '学习者点「重新开始」后作废的旧课堂，时长按真实有效时长保留，仍属学习记录' },
    { key: 'all' as const, label: '窗口全部', count: rows.value.length, title: `最近 ${LD_SESSION_WINDOW} 节窗口内的全部课堂（含已废弃）` },
  ])
  const ldSessViewRows = computed(() =>
    view.value === 'active'
      ? activeSessionRows.value
      : view.value === 'discarded'
        ? ldSessDiscardedRows.value
        : rows.value,
  )
  /* 卡头读数已撤（见模板 2026-10-23 注）：计数由工具栏 pills 单点承载；title 仍是窗口口径，
     跨路径时补里程碑串档告警，单条路径下档位天然同源不再告警。 */
  const ldSessionMetaTitle = computed(() => {
    const base = `该学习者最近 ${LD_SESSION_WINDOW} 节课堂（窗口上限）`
    return scopePathId.value
      ? base
      : `${base}\n注意：「里程碑 N」档位按各会话自己的里程碑序号归并，跨路径时不同路径的同序号里程碑会合到同一档。`
  })

  /* ---------- 阶段切换器 ----------
     档位从会话行的 milestoneIndex 派生（后端 deriveTeachingSessionProgress 已归因，零新契约）；
     只在当前视角内有 >1 阶段时渲染（单档即全部，无筛选价值）。计数随视角走。 */
  const ldStageChips = computed(() => {
    const counts = new Map<number, number>()
    for (const r of ldSessViewRows.value) if (r.msIndex != null) counts.set(r.msIndex, (counts.get(r.msIndex) || 0) + 1)
    return [...counts.keys()].sort((a, b) => a - b).map((i) => ({ key: String(i), label: `里程碑 ${i}`, count: counts.get(i) as number }))
  })
  const ldSessionRowsFiltered = computed(() => {
    if (stageFilter.value === 'all') return ldSessViewRows.value
    const idx = Number(stageFilter.value)
    return ldSessViewRows.value.filter((r) => r.msIndex === idx)
  })
  /* 空态分流：窗口空 / 当前视角空（提示切视角） / 视角内阶段筛选空 */
  const ldSessEmptyTitle = computed(() => (rows.value.length ? '当前视角无课堂' : '暂无课堂'))
  const ldSessEmptyDesc = computed(() => {
    if (!rows.value.length) return '该学习者还没有教学会话，完成目标对话并开始上课后会出现在这里。'
    if (!ldSessViewRows.value.length) {
      return view.value === 'active'
        ? `窗口内 ${ldSessDiscardedRows.value.length} 节已重置，切「已废弃」或「窗口全部」查看。`
        : '当前视角内没有课堂，换个视角看看。'
    }
    return '当前阶段档位下没有课堂，切回「全部阶段」。'
  })

  /* ---------- 目标对话（对象轴：跟随页级路径作用域） ---------- */
  /* 目标对话上的 learningPathId 可能是路径创建时的临时前缀（真实 id 末尾还带 _xxxxx），
     故按「带 _ 边界的同源 id」匹配；严格相等会把本路径的目标全部过滤掉（实测：
     目标存 lp_1792431234902，路径实际是 lp_1792431234902_oyjo73i）。 */
  function goalInScope(g: LdGoalRow): boolean {
    const pid = scopePathId.value
    if (!pid) return true
    const gid = g.learningPathId
    if (!gid) return false
    return pid === gid || pid.startsWith(`${gid}_`) || gid.startsWith(`${pid}_`)
  }
  const activeGoalRows = computed(() => goalRows.value.filter(goalInScope))
  const recentGoalRows = computed(() => activeGoalRows.value.slice(0, LD_GOAL_PREVIEW))
  const goalPreviewMeta = computed(() => {
    const shown = recentGoalRows.value.length
    const scope = scopePathId.value ? ' · 当前路径' : ''
    return activeGoalRows.value.length > shown
      ? `最近 ${shown} 条 · 共 ${activeGoalRows.value.length}${scope}`
      : `最近 ${shown} 条${scope}`
  })

  return {
    activeSessionRows, recentSessionRows, discardedHiddenCount, sessionPreviewMeta,
    ldSessDiscardedRows, ldSessViews, ldSessViewRows, ldSessionMetaTitle,
    ldStageChips, ldSessionRowsFiltered, ldSessEmptyTitle, ldSessEmptyDesc,
    goalInScope, activeGoalRows, recentGoalRows, goalPreviewMeta,
  }
}
