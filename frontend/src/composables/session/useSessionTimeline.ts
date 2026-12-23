/**
 * 会话时间线域（从 SessionCockpit.vue 拆出，职责边界）：
 * 目标对话（消息 / 理解摘要 / 确认方案 / 锚点）、课堂转录与检查点归并（learnTimeline / 阶段锚点）、
 * 回合记录表行、气泡时间格式。消费工作区实例（单一响应式来源），不自行创建会话状态。
 */
import { computed, ref } from 'vue'
import {
  asRecord, firstText, formatTime, mergeLearnTimeline, normalized,
  type CheckpointRecord, type LearnTimelineEntry
} from '@/views/admin/cockpitFormat'
import { normalizeGoalProposal } from '@/components/goal/goalProposal'
import { resolveGoalStageLabel, summarizeGoalUnderstanding } from '@/components/goal/goalUnderstanding'
import type { SessionWorkspace } from './useSessionWorkspace'

/** 检查点记录（题目/判分/理解度）。检查点是结构化通道，题目不进聊天逐字稿——
 *  真实模式经 /admin/session-console 的 teaching.checkpoints，虚拟模式在 state.checkpointHistory。
 *  字段定义单源在 cockpitFormat（时间轴合并也要读它）；attempts 由归并层附上。 */
export type CockpitCheckpoint = CheckpointRecord & { attempts?: number }

export function useSessionTimeline(ws: SessionWorkspace) {
  const {
    session, isRealMode, realKind, teachingDetail,
    conversations, activeTab, learnConversationMessages, goalConversationMessages,
    goalConverged, hasPath, pathGenerationInProgress
  } = ws

  /* 目标理解摘要（2026-10-28 数据审计）：session-console 的 goal.understanding 新增视图——
     R8 时间模型 / R5 材料需求 / 成功标准与约束此前只在「查看原始数据」的整包 JSON 里。
     后端已做空裁剪（全空返回 null），这里再兜一次空对象。 */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 后端 understanding 视图形状内在动态，模板按可选字段逐个判空（对齐 ANY_FROZEN 同类载荷先例）
  const goalUnderstanding = computed<Record<string, any> | null>(() => {
    const u = asRecord(asRecord(session.value?.goal).understanding)
    return Object.keys(u).length ? u : null
  })
  /* 目标确认面板（2026-12-05）：后端 goal.proposal 透出 C 端同一份 collectedData.confirmedProposal，
     归一化走 @/components/goal/goalProposal 单源；管理台不再手写一套扁平字段。 */
  const goalProposalPayload = computed(() => asRecord(asRecord(session.value?.goal).proposal))
  const goalProposal = computed(() => normalizeGoalProposal(goalProposalPayload.value.proposal, goalUnderstanding.value))
  const goalConfirmation = computed(() => asRecord(goalProposalPayload.value.confirmation))
  const goalConfirmed = computed(() => goalConverged.value || !!firstText(goalConfirmation.value.at))
  /** 确认轮次 = 用户确认消息在原对话中的 1-based 序号（无确认消息时退回最后一条用户消息）。 */
  const goalConfirmRound = computed<number | null>(() => {
    const messages = goalConversationMessages.value
    if (!messages.length) return null
    const preview = firstText(goalConfirmation.value.replyPreview)
    let idx = -1
    if (preview) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role !== 'assistant' && messages[i].content.includes(preview.slice(0, 12))) { idx = i; break }
      }
    }
    if (idx < 0) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role !== 'assistant') { idx = i; break }
      }
    }
    return idx >= 0 ? idx + 1 : null
  })
  /** 面板首次/最后一次出现在对话中的位置：确认消息前最近的一条助手消息（未确认则最后一条）。 */
  const goalProposalAnchorIndex = computed(() => {
    if (!goalProposal.value) return -1
    const messages = goalConversationMessages.value
    const confirmIdx = goalConfirmRound.value ? goalConfirmRound.value - 1 : messages.length
    for (let i = Math.min(confirmIdx - 1, messages.length - 1); i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return i
    }
    return -1
  })
  const goalConfirmAnchorIndex = computed(() => (goalConfirmed.value && goalConfirmation.value.at ? (goalConfirmRound.value ? goalConfirmRound.value - 1 : -1) : -1))
  const goalPanelStateText = computed(() => {
    if (!goalConfirmed.value) return '预览中 · 待确认'
    return goalConfirmRound.value ? `已确认 · 第 ${goalConfirmRound.value} 轮确认` : '已确认'
  })
  /* C 端「已了解的情况」对照（2026-12-17）：管理台右栏除了目标确认方案，还要显示学习者当时看到的
     7 项学情画像（4/7、已确认 / 导师先按默认安排 / 当时未收集与阶段状态字）。后端 goal.learnerProfile
     透传 C 端同源的原始 understanding / collected / stage，这里复用 components/goal/goalUnderstanding
     的字段读取与三态判定（与 C 端左栏同一份口径），不另写第二套字段。 */
  const goalUnderstood = computed(() => {
    const profile = asRecord(asRecord(session.value?.goal).learnerProfile)
    if (!Object.keys(profile).length) return null
    const u = asRecord(profile.understanding)
    const c = asRecord(profile.collected)
    const stage = firstText(profile.stage, asRecord(session.value?.goal).stage)
    const summary = summarizeGoalUnderstanding(u, c, stage, { isCompleted: goalConverged.value })
    return {
      ...summary,
      stageLabel: resolveGoalStageLabel(summary, stage, {
        generating: pathGenerationInProgress.value,
        isCompleted: goalConverged.value,
        hasPath: hasPath.value
      })
    }
  })
  const learnerOnly = ref(false)

  const lessonCheckpoints = computed<CockpitCheckpoint[]>(() => {
    // 真实模式：session（/admin/session-console）随首帧加载、始终可用 → 优先；
    // 虚拟模式：teaching-detail 的 state.checkpointHistory 兜底。
    const fromSession = asRecord(asRecord(session.value).teaching).checkpoints
    if (Array.isArray(fromSession)) return fromSession as CockpitCheckpoint[]
    const direct = teachingDetail.value?.checkpoints
    if (Array.isArray(direct)) return direct as CockpitCheckpoint[]
    const hist = asRecord(teachingDetail.value?.state).checkpointHistory
    return Array.isArray(hist) ? (hist as CockpitCheckpoint[]) : []
  })
  /** 检查点按 checkpointId 归并（2026-10-22 用户「检查点又在下面了」）：
   *  答错重答会在 checkpointHistory 追加同 id 的新行（后端据此算重答次数），
   *  逐行渲染会让同一道题看起来出现了两次。保留最新一次裁决 + 尝试次数。 */
  const checkpointGroups = computed<Array<{ cp: CockpitCheckpoint; attempts: number }>>(() => {
    const map = new Map<string, { cp: CockpitCheckpoint; attempts: number }>()
    for (const cp of lessonCheckpoints.value) {
      const key = cp.checkpointId || `${cp.title || ''}|${cp.question || ''}|${cp.type || ''}`
      const hit = map.get(key)
      if (hit) {
        hit.cp = cp
        hit.attempts += 1
      } else {
        map.set(key, { cp, attempts: 1 })
      }
    }
    return [...map.values()]
  })
  /** 课堂时间轴：消息与检查点按发生时间交错（2026-10-19 用户走查「这检查点怎么在下方，
   *  不符合课堂阅读顺序」）。检查点先按 checkpointId 归并（2026-10-22：答错重答同 id 追加
   *  新行，逐行渲染同题重复；保留最新裁决 + 尝试次数），再按 submittedAt 插回发生的那一回合；
   *  合并规则与「同回合检查点在前」的判据见 cockpitFormat.ts#mergeLearnTimeline。 */
  const learnTimeline = computed<Array<Omit<LearnTimelineEntry, 'checkpoint'> & { checkpoint?: CockpitCheckpoint }>>(() =>
    mergeLearnTimeline(learnConversationMessages.value, checkpointGroups.value.map((g) => ({ ...g.cp, attempts: g.attempts })))
  )
  /** 课堂回看的阶段锚点（2026-11-24）：和总结页同一套「开场 / 白板出现 / 检查点 / 收束」，
      只在真实节点出现一次；座舱里长转录不再是一串无节奏的气泡。 */
  const learnStageByKey = computed(() => {
    const map = new Map<string, string>()
    const list = learnTimeline.value
    if (!list.length) return map
    map.set(list[0].key, '开场')
    const firstVisual = list.findIndex((entry) => !!entry.message
      && ((entry.message.figures?.length || 0) > 0 || (entry.message.diagrams?.length || 0) > 0))
    if (firstVisual > 0) map.set(list[firstVisual].key, '白板出现')
    const firstCheckpoint = list.findIndex((entry) => !!entry.checkpoint)
    if (firstCheckpoint > 0) map.set(list[firstCheckpoint].key, '检查点')
    const last = list.length - 1
    if (last > 0 && list[last].message) map.set(list[last].key, '完成')
    return map
  })
  const CHECKPOINT_TYPE_LABEL: Record<string, string> = {
    short_answer: '简答', single_choice: '单选', multiple_choice: '多选', choice: '选择', true_false: '判断'
  }
  const CHECKPOINT_JUDGE_LABEL: Record<string, string> = {
    code: '代码判定', 'model-rubric': '模型评分', 'model-reference': '模型参考'
  }
  function checkpointJudgedByLabel(t: string | null | undefined) {
    return (t && CHECKPOINT_JUDGE_LABEL[t]) || t || ''
  }
  /** 合并卡片里的作答原文：去掉提交接口写入的「我的答案：」前缀，避免与卡内标签重复。 */
  function checkpointAnswerText(text: string | null | undefined) {
    return String(text || '').replace(/^我的答案\s*[:：]\s*/, '').trim()
  }
  function checkpointTypeLabel(t: string | null | undefined) {
    return (t && CHECKPOINT_TYPE_LABEL[t]) || t || '检查点'
  }
  /** 学员选中的选项（多选也可能是多个）：选项行据此高亮，复核时不必再回读「我的答案」 */
  function isPickedOption(cp: CockpitCheckpoint, optionId: string | null | undefined): boolean {
    if (!optionId || !Array.isArray(cp.selectedOptionIds)) return false
    return cp.selectedOptionIds.map(String).includes(String(optionId))
  }

  /* 对话气泡头的时间（2026-11-11 用户「对话里看不到时间，只有内容」）：
     - `msgStamp`：完整 `YYYY-MM-DD HH:mm`，挂 title / datetime，供排障对日志；
     - `msgClock`：气泡上只显示 `MM-DD HH:mm`，跨天课堂也不会读成「11:33 之后又 10:02」
       （截掉年份而不是只留时分；同一天的课堂紧凑，跨天的课堂仍可辨）。
     入参兼容字符串（goal/learning 消息的原始时间）与毫秒数（mergeLearnTimeline 的 entry.at）。 */
  function msgStamp(at?: string | number | null): string {
    if (at == null || at === '') return ''
    const iso = typeof at === 'number' ? new Date(at).toISOString() : String(at)
    return formatTime(iso)
  }
  function msgClock(at?: string | number | null): string {
    const full = msgStamp(at)
    return full ? full.slice(5) : ''
  }

  /* 回合记录行：Goal → 课堂按序合并的真实消息（conversationMessages 只留 role/content，这里连带时间一起取） */
  interface TurnRow { key: string; index: number; type: string; tone: string; content: string; time: string }
  const turnRows = computed<TurnRow[]>(() => {
    const rows: TurnRow[] = []
    const read = (value: unknown): Array<Record<string, unknown>> =>
      Array.isArray(value)
        ? value.map(asRecord).filter((m) => firstText(m.content, m.text, m.message))
        : []
    const push = (list: Array<Record<string, unknown>>, phase: 'goal' | 'learn') => {
      list.forEach((m, i) => {
        const role = ['assistant', 'teacher', 'ai'].includes(normalized(m.role)) ? 'assistant' : 'user'
        const time = firstText(m.time, m.timestamp, m.createdAt)
        rows.push({
          key: `${phase}-${i}`,
          index: rows.length + 1,
          type: role === 'assistant' ? (phase === 'goal' ? '目标助手' : '教师') : (isRealMode.value ? '学习者' : '虚拟学习者'),
          tone: role === 'assistant' ? 'mk-badge--info' : 'mk-badge--muted',
          content: firstText(m.content, m.text, m.message),
          time: time ? formatTime(time) : '—'
        })
      })
    }
    // 通道选择（2026-10-11 走查）：真实会话页只放**本会话**的转录 —— kind=teaching 是课堂会话，
    // 它的 Goal 段是后端按 learningPathId 反查到的「该学习者最近一次目标对话」（另一个对象，
    // 同页 Goal 页签已在展示），拼进来会让课堂页上半屏讲这节课、下半屏复述几天前的目标对话。
    // 虚拟会话一个会话就是完整旅程（Goal→Path→Learn→Wrapup），保持 Goal + 课堂按序合并。
    if (!isRealMode.value || realKind.value === 'goal') push(read(asRecord(conversations.value.goal).messages), 'goal')
    if (!isRealMode.value || realKind.value === 'teaching') push(read(asRecord(conversations.value.learning).messages), 'learn')
    return rows
  })

  /* Goal 页签去重（2026-10-31 三轮评审 P1）：Goal 页签上方「目标对话」气泡卡已全文渲染
     目标段消息，回合记录表再逐字复读一遍且时间列全是「—」，页面高度膨胀一倍。
     此页签下本表只补课堂段（没有课堂行就整卡不渲染）；其余页签维持合并旅程表。
     （原 turnMeta/turnMetaTitle 卡头口径随本轮改版并入下方 meta 行，已删除） */
  const turnRowsShown = computed(() =>
    activeTab.value === 'goal' ? turnRows.value.filter((r) => r.key.startsWith('learn-')) : turnRows.value
  )
  const turnRowsHaveTime = computed(() => turnRowsShown.value.some((r) => r.time !== '—'))

  return {
    goalUnderstanding, goalProposal, goalConfirmed, goalConfirmRound,
    goalProposalAnchorIndex, goalConfirmAnchorIndex, goalPanelStateText, goalUnderstood, learnerOnly,
    lessonCheckpoints, checkpointGroups, learnTimeline, learnStageByKey,
    checkpointJudgedByLabel, checkpointAnswerText, checkpointTypeLabel, isPickedOption,
    msgStamp, msgClock, turnRows, turnRowsShown, turnRowsHaveTime
  }
}

export type SessionTimeline = ReturnType<typeof useSessionTimeline>
