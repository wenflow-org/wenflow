/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「故事池」页签的单实例交互状态——
 * - 视角筛选胶囊与命中谓词（与计数逐字同源）、单选运行目标、多选批量集合；
 * - 批量发起实验 / 自动运行启停 / 批量删除、单条删除、行内「运行此故事」；
 * - 故事编辑表单（回填与保存）、生成故事（样本/方向/数量，依次调用）、场景诊断弹窗状态；
 * - 故事行运行态合成（含自动运行停机的跨引用）与进行中会话的静默轮询。
 * 故事池「数据装载」仍在详情组合式函数里（loadDetail 同时映射故事接口）；此处只读它给出的 refs。
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { subPage } from '@/views/admin/store'
import { liveVirtuals, errMsg } from '@/views/admin/live'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { askConfirm, doneConfirm, failConfirm } from '@/views/admin/useConfirm'
import { useSafePolling } from '@/composables/useSafePolling'
import { toast } from '@/utils/toast'
import { storyKey, poolIndex } from '@/views/admin/virtual-profile/mapping'
import { batchStoryNames } from '@/views/admin/virtual-profile/format'
import type { Detail, GenForm, StoryEditForm, StoryItem } from '@/views/admin/virtual-profile/types'

export interface UseVirtualProfileStoriesDeps {
  d: ComputedRef<Detail | undefined>
  /** 故事池（由详情组合式函数装载） */
  stories: Ref<StoryItem[]>
  storiesLoadFailed: Ref<boolean>
  /** 单选运行目标（详情加载时会按池内容复位，故仍由详情组合式函数持有） */
  selectedStoryId: Ref<string | null>
  /** 自动运行已停机的会话 id 集（会话组合式函数派生） */
  pausedSessionIds: ComputedRef<Set<string>>
  loadDetail: (id?: string, quiet?: boolean) => Promise<void>
  retryStories: () => void
  /** 跨页：故事 → 真实教学对象（投影 token 由导航组合式函数签发） */
  openProjection: (url?: string | null) => Promise<void>
  openSessionCockpit: (sessionId: string) => void
  /** 打开列表页的启动抽屉（主 SFC 持有模板 ref） */
  openLaunchDrawer: (payload: { id: string; name: string; storyCount: number }, storyId?: string) => void
}

export function useVirtualProfileStories(deps: UseVirtualProfileStoriesDeps) {
  const {
    d,
    stories,
    storiesLoadFailed,
    selectedStoryId,
    pausedSessionIds,
    loadDetail,
    retryStories,
    openProjection,
    openSessionCockpit,
    openLaunchDrawer
  } = deps

  /* ===== 筛选 / 选择 ===== */
  const storyFilter = ref('')
  /** 「进行中」统一判据（计数与筛选共用）：created/queued/running 都算在跑，
   *  自动运行停机的算已暂停——与列表页 runPhaseOf 同语义（2026-12-01 走查）。 */
  function storyIsRunning(s: StoryItem): boolean {
    if (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId)) return false
    const st = String(s.latestRun?.status || '').toLowerCase()
    if (['running', 'created', 'queued'].includes(st)) return true
    return (s.runningCount || 0) > 0
  }
  const storyFilterOptions = computed(() => {
    const base = stories.value
    const count = (pred: (s: StoryItem) => boolean) => base.filter(pred).length
    const running = count(storyIsRunning)
    /* 2026-10-31 四轮评审 R1：已暂停计数与徽章同判据（autopilot 停机也算） */
    const paused = count((s) => (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId))
      || ['paused'].includes(String(s.latestRun?.status || '').toLowerCase()))
    const failed = count((s) => !!s.latestRun && ['failed', 'abandoned', 'timeout'].includes(String(s.latestRun.status || '').toLowerCase()))
    const completed = count((s) => !!s.latestRun && String(s.latestRun.status || '').toLowerCase() === 'completed')
    return [
      { key: '', label: '全部', count: base.length },
      { key: 'running', label: '进行中', count: running },
      { key: 'paused', label: '已暂停', count: paused },
      /* 与运行页签同序（已完成 → 需关注）：两个筛选条是同一控件，顺序不能一个页签一个样 */
      { key: 'completed', label: '已完成', count: completed },
      { key: 'failed', label: '需关注', count: failed },
    ]
  })
  const displayStories = computed<StoryItem[]>(() => {
    const list = stories.value
    const sf = storyFilter.value
    if (!sf) return list
    /* 谓词必须与 storyFilterOptions 的计数逐字同源（2026-12-01 走查）：
       之前「进行中」计数排除了暂停、列表却按 runningCount 原样收，
       会出现「胶囊写 0、点进去还有一条」的自相矛盾。 */
    if (sf === 'running') return list.filter(storyIsRunning)
    if (sf === 'paused') {
      return list.filter((s) => (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId))
        || ['paused'].includes(String(s.latestRun?.status || '').toLowerCase()))
    }
    if (sf === 'failed') return list.filter((s) => !!s.latestRun && ['failed', 'abandoned', 'timeout'].includes(String(s.latestRun.status || '').toLowerCase()))
    if (sf === 'completed') return list.filter((s) => !!s.latestRun && String(s.latestRun.status || '').toLowerCase() === 'completed')
    return list
  })

  const selectedStory = computed(() => {
    const list = displayStories.value
    if (!list.length) return null
    if (selectedStoryId.value) {
      return list.find((s, i) => (s.id || String(i)) === selectedStoryId.value) || null
    }
    return list.length === 1 ? list[0] : null
  })

  /** 故事多选（对齐一级页批量操作）：勾选多个故事后可批量运行/删除；与单选运行目标并存 */
  const selectedStoryKeys = ref<Set<string>>(new Set())
  function toggleStorySelect(s: StoryItem, i: number) {
    const k = storyKey(s, i)
    const next = new Set(selectedStoryKeys.value)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    selectedStoryKeys.value = next
  }
  const allStoriesSelected = computed(() =>
    displayStories.value.length > 0 && displayStories.value.every((s, i) => selectedStoryKeys.value.has(storyKey(s, i)))
  )
  function toggleAllStories() {
    const next = new Set<string>()
    if (!allStoriesSelected.value) {
      displayStories.value.forEach((s, i) => next.add(storyKey(s, i)))
    }
    selectedStoryKeys.value = next
  }

  /** 点击故事行：有会话 → 进入该故事最新会话座舱（核心控制在三级页）；无会话 → 仅选中为运行目标 */
  function selectStory(s: StoryItem, index: number) {
    const id = s.id || String(index)
    selectedStoryId.value = id
    if (s.latestRun?.sessionId) {
      openSessionCockpit(s.latestRun.sessionId)
    }
  }

  function storyPayload(s?: StoryItem | null, index?: number) {
    const target = s || selectedStory.value
    if (!target) return {}
    if (target.id) return { storyId: target.id }
    const idx = typeof index === 'number' ? index : target.index
    if (typeof idx === 'number') return { storyIndex: idx }
    return {}
  }

  const running = ref(false)
  const storyBusy = ref(false)

  /** 批量运行：为每个勾选的故事启动一个新会话（串行，逐个提示） */
  async function batchRunStories() {
    const list = displayStories.value
    const targets = list
      .map((s, i) => ({ s, i: poolIndex(s, i), k: storyKey(s, i) }))
      .filter(({ k }) => selectedStoryKeys.value.has(k))
    if (!targets.length) { toast.error('请先勾选要运行的故事'); return }
    const id = subPage.value?.id
    if (!id || running.value) return
    // 与批量自动运行/删除保持一致：批量会话会为每个故事各建一个真实 LLM 会话，
    // 属于高成本、难回滚的操作，先让用户确认数量与预算消耗，避免误点批量勾选
    const ok = await askConfirm({
      title: '批量发起实验',
      message: `将为勾选的 ${targets.length} 个故事各创建一个真实 LLM 运行并自动运行，将消耗 AI 调用预算。`,
      confirmText: '批量发起实验',
      danger: false
    })
    if (!ok) return
    running.value = true
    let okCount = 0
    for (const { s, i } of targets) {
      try {
        const payload = storyPayload(s, i)
        const res = await adminVirtualLearnersApi.startBlackboxVirtualSession(id, { ...payload, autopilot: 'final' })
        const session = res.data?.data ?? res.data ?? {}
        toast.success(`已按「${s.title || '故事'}」启动：${String(session.id || session.sessionId || '').slice(0, 14)}…`)
        okCount++
      } catch (e) {
        toast.error(`「${s.title || '故事'}」启动失败：${errMsg(e)}`)
      }
    }
    running.value = false
    if (okCount > 0) {
      selectedStoryKeys.value = new Set()
      await loadDetail(id, true)
    }
  }
  /** 批量启动/停止自动运行：对勾选故事的最新会话开启/停止 autopilot（不新建会话；已运行/已停止的自动跳过） */
  async function batchAutopilotStories(action: 'start' | 'stop') {
    const list = displayStories.value
    const targets = list
      .map((s, i) => ({ s, i, k: storyKey(s, i) }))
      .filter(({ k }) => selectedStoryKeys.value.has(k))
    if (!targets.length) { toast.error('请先勾选要操作的故事'); return }
    const id = subPage.value?.id
    if (!id || storyBusy.value) return

    const withSession = targets.filter((t) => t.s.latestRun?.sessionId)
    const noSession = targets.length - withSession.length
    if (!withSession.length) {
      toast.error(action === 'start' ? '勾选的故事都没有运行，请先「批量发起实验」创建运行' : '勾选的故事都没有运行，无需停止')
      return
    }
    const verb = action === 'start' ? '启动自动运行' : '停止自动运行'
    const ok = await askConfirm({
      title: `批量${verb}`,
      message: `将${action === 'start' ? '为' : '停止'}勾选的 ${withSession.length} 个故事的最新运行${action === 'start' ? '开启自动运行（自动完成路径全部任务），已运行的自动跳过' : '的自动运行，学习进度保留'}`,
      confirmText: verb,
      danger: false
    })
    if (!ok) return

    storyBusy.value = true
    let done = 0
    let skipped = 0
    let failed = 0
    for (const { s } of withSession) {
      const sid = String(s.latestRun?.sessionId || '')
      try {
        if (action === 'start') {
          await adminVirtualLearnersApi.autopilotStart(sid, { target: 'final' })
        } else {
          await adminVirtualLearnersApi.autopilotStop(sid)
        }
        done++
      } catch (e) {
        const msg = errMsg(e)
        if (msg.includes('已有全自动运行') || msg.includes('没有正在运行')) { skipped++; continue }
        failed++
        toast.error(`「${s.title || '故事'}」${verb}失败：${msg}`)
      }
    }
    storyBusy.value = false
    if (done > 0 || skipped > 0) {
      toast.success(`已${verb} ${done} 个${skipped ? `（跳过 ${skipped}）` : ''}${noSession ? `（${noSession} 个无运行跳过）` : ''}${failed ? `，失败 ${failed}` : ''}`)
      selectedStoryKeys.value = new Set()
      await loadDetail(id, true)
    }
  }
  /** 批量删除：确认后逐个删除勾选的故事 */
  async function batchRemoveStories() {
    const list = displayStories.value
    const targets = list
      .map((s, i) => ({ s, i: poolIndex(s, i), k: storyKey(s, i) }))
      .filter(({ k }) => selectedStoryKeys.value.has(k))
    if (!targets.length) { toast.error('请先勾选要删除的故事'); return }
    const id = subPage.value?.id
    if (!id || storyBusy.value) return
    const ok = await askConfirm({
      title: '批量删除故事',
      message: `确认删除勾选的 ${targets.length} 个故事${batchStoryNames(targets.map((t) => t.s.title))}？\n仅删除故事本身；仍被运行记录引用的会被拒绝（需先删除对应运行）。该操作不可撤销。`,
      confirmText: '批量删除',
      busy: true
    })
    if (!ok) return
    storyBusy.value = true
    let done = 0
    // 索引随删除变化：必须从后往前删，避免删第 0 个后第 1 个顶上来导致错位
    const indexes = targets.map(({ i }) => i).sort((a, b) => b - a)
    try {
      for (const i of indexes) {
        try {
          await adminVirtualLearnersApi.deleteStory(id, i)
          done++
        } catch (e) {
          toast.error(`删除第 ${i + 1} 个故事失败：${errMsg(e)}`)
        }
      }
      storyBusy.value = false
      if (done > 0) {
        selectedStoryKeys.value = new Set()
        await loadDetail(id, true)
        toast.success(`已删除 ${done} 个故事`)
      }
      doneConfirm()
    } catch (e) {
      storyBusy.value = false
      failConfirm()
      throw e
    }
  }

  async function removeStory(index: number, title = '') {
    const id = subPage.value?.id
    if (!id || storyBusy.value) return
    const ok = await askConfirm({
      title: '删除故事',
      message: `确认删除故事${title ? `「${title}」` : `（第 ${index + 1} 个）`}？\n仅删除故事本身；仍被运行记录引用的会被拒绝（需先删除对应运行）。该操作不可撤销。`,
      confirmText: '删除',
      busy: true
    })
    if (!ok) return
    storyBusy.value = true
    try {
      await adminVirtualLearnersApi.deleteStory(id, index)
      await loadDetail(id, true)
      toast.success('故事已删除')
      doneConfirm()
    } catch (e) {
      toast.error(`删除失败：${errMsg(e)}`)
      failConfirm()
    } finally {
      storyBusy.value = false
    }
  }

  /* 故事行「运行此故事」：不再直接建会话——打开启动抽屉并预选该故事，
     初始条件（模式 / 对抗度）与全人设入口保持一致（2026-12-05 入口收口）。 */
  function runStory(story?: StoryItem, index?: number) {
    const id = subPage.value?.id
    if (!id || running.value) return
    const target = story || selectedStory.value
    if (!target && displayStories.value.length !== 1) {
      toast.error('请先选择一个故事，每个故事对应一套学习任务')
      return
    }
    if (target) selectStory(target, typeof index === 'number' ? index : target.index ?? 0)
    const storyId = target?.id || ''
    openLaunchDrawer(
      { id, name: d.value?.name || '', storyCount: stories.value.length },
      storyId
    )
  }

  /* ===== 故事编辑（P2-2 前端化：复用 PUT /:id/stories/:storyIndex） ===== */
  const editStoryOpen = ref(false)
  const editStoryIndex = ref<number | null>(null)
  const storySaving = ref(false)
  /** 故事级预算字段错误（与角色级预算 budgetErrors 同口径；审核 2026-10-06 低 [94]） */
  const storyBudgetErrors = ref<{ maxRetriesPerStep?: string; maxRetriesTotal?: string }>({})
  const editStoryForm = ref<StoryEditForm>({
    title: '',
    storyOutline: '',
    storyTriggerEvent: '',
    visibleOpening: '',
    pressurePoints: '',
    problemKnowledge: {
      domainFamiliarity: 'low',
      knownConcepts: '',
      struggleConcepts: '',
      hiddenGaps: '',
      selfAssessment: ''
    },
    budget: {
      maxRetriesPerStep: '',
      maxRetriesTotal: ''
    }
  })

  /**
   * @param displayIdx displayStories 里的遍历下标（用于取回表单回填数据）
   * @param poolIdx    提交给后端的池内真实下标（storyFilter 生效时与 displayIdx 不同）
   */
  function openEditStory(displayIdx: number, poolIdx: number = displayIdx) {
    const s = displayStories.value[displayIdx]
    if (!s || storySaving.value) return
    const raw = s.raw || {}
    const pk = (raw.problemKnowledge && typeof raw.problemKnowledge === 'object'
      ? raw.problemKnowledge
      : {}) as Record<string, unknown>
    const b = (raw.budget && typeof raw.budget === 'object' ? raw.budget : {}) as Record<string, unknown>
    editStoryForm.value = {
      title: String(raw.title || s.title || ''),
      storyOutline: String(raw.storyOutline || raw.outline || s.outline || ''),
      storyTriggerEvent: String(raw.storyTriggerEvent || raw.triggerEvent || ''),
      visibleOpening: String(raw.visibleOpening || ''),
      pressurePoints: Array.isArray(raw.pressurePoints)
        ? (raw.pressurePoints as string[]).join('\n')
        : '',
      problemKnowledge: {
        domainFamiliarity: String(pk.domainFamiliarity || 'low'),
        knownConcepts: Array.isArray(pk.knownConcepts) ? (pk.knownConcepts as string[]).join('，') : '',
        struggleConcepts: Array.isArray(pk.struggleConcepts) ? (pk.struggleConcepts as string[]).join('，') : '',
        hiddenGaps: Array.isArray(pk.hiddenGaps) ? (pk.hiddenGaps as string[]).join('，') : '',
        selfAssessment: String(pk.selfAssessment || '')
      },
      budget: {
        maxRetriesPerStep: Number.isFinite(Number(b.maxRetriesPerStep)) ? String(b.maxRetriesPerStep) : '',
        maxRetriesTotal: Number.isFinite(Number(b.maxRetriesTotal)) ? String(b.maxRetriesTotal) : ''
      }
    }
    editStoryIndex.value = poolIdx
    storyBudgetErrors.value = {}
    editStoryOpen.value = true
  }

  async function saveStory() {
    const id = subPage.value?.id
    if (!id || editStoryIndex.value === null || storySaving.value) return
    const f = editStoryForm.value
    const splitList = (v: string) => v.split(/[\n,，;；]/).map((x) => x.trim()).filter(Boolean)
    const familiarities = ['low', 'medium', 'high']
    // 故事级预算：留空 = 按角色级取值；有值才提交。越界此前被静默 clamp 后保存，
    // 与角色级预算的报错口径不一致——改为报错并中止（审核 2026-10-06 低 [94]）
    const budget: Record<string, number> = {}
    const stepRaw = String(f.budget.maxRetriesPerStep ?? '').trim()
    const totalRaw = String(f.budget.maxRetriesTotal ?? '').trim()
    storyBudgetErrors.value = {}
    if (stepRaw) {
      const v = Math.round(Number(stepRaw))
      if (!Number.isFinite(v) || v < 1 || v > 20) {
        storyBudgetErrors.value.maxRetriesPerStep = '单步重试须为 1–20 的整数（或留空用默认运行预算）'
        return
      }
      budget.maxRetriesPerStep = v
    }
    if (totalRaw) {
      const v = Math.round(Number(totalRaw))
      if (!Number.isFinite(v) || v < 1 || v > 1000) {
        storyBudgetErrors.value.maxRetriesTotal = '运行调用上限须为 1–1000 的整数（或留空用默认运行预算）'
        return
      }
      budget.maxRetriesTotal = v
    }
    storySaving.value = true
    try {
      await adminVirtualLearnersApi.updateStory(id, editStoryIndex.value, {
        title: f.title.trim() || undefined,
        storyOutline: f.storyOutline.trim() || undefined,
        storyTriggerEvent: f.storyTriggerEvent.trim() || undefined,
        visibleOpening: f.visibleOpening.trim() || undefined,
        pressurePoints: splitList(f.pressurePoints),
        budget,
        problemKnowledge: {
          domainFamiliarity: (familiarities.includes(f.problemKnowledge.domainFamiliarity)
            ? f.problemKnowledge.domainFamiliarity
            : 'low') as 'low' | 'medium' | 'high',
          knownConcepts: splitList(f.problemKnowledge.knownConcepts),
          struggleConcepts: splitList(f.problemKnowledge.struggleConcepts),
          hiddenGaps: splitList(f.problemKnowledge.hiddenGaps),
          selfAssessment: f.problemKnowledge.selfAssessment.trim()
        }
      })
      editStoryOpen.value = false
      editStoryIndex.value = null
      await loadDetail(id, true)
      toast.success('故事已更新')
    } catch (e) {
      toast.error(`保存失败：${errMsg(e)}`)
    } finally {
      storySaving.value = false
    }
  }

  /* 场景诊断弹窗（原故事行内 <details> 迁出） */
  const diagStory = ref<StoryItem | null>(null)
  const diagStoryOpen = ref(false)
  function openStoryDiag(s: StoryItem) {
    diagStory.value = s
    diagStoryOpen.value = true
  }

  /* ===== 生成故事 =====
     数量用「依次调用」实现——后端一次只产 1 个故事；每次调用都会把已有故事池带给
     scenario-designer，后者据此避开重复，所以连续多次比一次生成多个更容易拉开差异。 */
  const genOpen = ref(false)
  const genBusy = ref(false)
  const genProgress = ref({ done: 0, total: 1 })
  const genForm = ref<GenForm>({ sampleType: 'general', count: 1, direction: '' })
  function openGenerate() {
    if (!subPage.value?.id || genBusy.value) return
    genOpen.value = true
  }
  function draftBody(form: GenForm): { sampleType?: string; direction?: string } | undefined {
    const body: { sampleType?: string; direction?: string } = {}
    if (form.sampleType === 'student') body.sampleType = 'student'
    const direction = form.direction.trim()
    if (direction) body.direction = direction
    return Object.keys(body).length ? body : undefined
  }
  /** 生成 1 个：画像缺字段（旧样本）时先 AI 补全再重试一次，与旧的单发逻辑同承诺 */
  async function draftOne(id: string, form: GenForm) {
    const body = draftBody(form)
    try {
      await adminVirtualLearnersApi.draftVirtualLearnerStories(id, body)
    } catch (e) {
      const msg = errMsg(e)
      if (!(msg.includes('personaSeed') || msg.includes('SCENARIO_OUTPUT_INVALID'))) throw e
      toast.info('画像不完整，正在 AI 补全后重试…')
      const base = liveVirtuals.value.find((v) => v.id === id)
      const g = await adminVirtualLearnersApi.generatePersona({
        ...(form.sampleType === 'student' ? { sampleType: 'student' } : {}),
        existingPersonaSeed: {
          name: base?.name,
          learningGoal: base?.goal,
          notes: base?.story
        }
      })
      const data = g.data?.data ?? g.data ?? {}
      const seed = (data.personaSeed || data) as Record<string, unknown>
      await adminVirtualLearnersApi.updateVirtualLearner(id, { profile: { ...seed } })
      await adminVirtualLearnersApi.draftVirtualLearnerStories(id, body)
    }
  }
  async function submitGenerate() {
    const id = subPage.value?.id
    if (!id || genBusy.value) return
    const total = genForm.value.count
    genBusy.value = true
    genProgress.value = { done: 0, total }
    let made = 0
    try {
      for (let i = 0; i < total; i++) {
        await draftOne(id, genForm.value)
        made += 1
        genProgress.value = { done: made, total }
      }
      await loadDetail(id, true)
      genOpen.value = false
      toast.success(total > 1 ? `已生成 ${made} 个故事` : '新故事已生成')
    } catch (e) {
      const msg = errMsg(e)
      if (made > 0) {
        await loadDetail(id, true)
        genOpen.value = false
        toast.error(`已生成 ${made} 个，第 ${made + 1} 个失败：${msg}`)
      } else {
        toast.error(`生成失败：${msg}`)
      }
    } finally {
      genBusy.value = false
    }
  }

  /** 故事最新会话的合成生命周期状态（轴 A，供 RunStateBadge / RunStageBar 使用）
   * 合成规则：会话终态优先；runningCount>0 且 latestRun running → running；
   * 其余按 latestRun.status 原样（含 paused/failed/completed/abandoned） */
  function storyRunState(s: StoryItem): string {
    const st = String(s.latestRun?.status || '').toLowerCase()
    /* 终态优先（2026-10-31 四轮评审：停机后被回收为已放弃的会话不得再标「已暂停」） */
    if (['completed', 'incomplete', 'failed', 'abandoned', 'paused', 'timeout', 'cancelled'].includes(st)) return st
    /* 2026-10-31 四轮评审 R1：会话未完结但自动运行已停机 = 已暂停——latestRun 自身不带
       stageResults，跨引用画像会话流水的停机 id 集（与列表页同判据） */
    if (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId)) return 'paused'
    if ((s.runningCount || 0) > 0 && st === 'running') return 'running'
    if (st === 'running') return 'running'
    return st || 'created'
  }

  /* ---- 进行中会话的静默轮询刷新（setTimeout 链 + 并发守卫 + 指数退避） ---- */
  const VLAB_POLL_MS = 30_000
  const { start: startPolling, stop: stopPolling } = useSafePolling(
    async () => {
      const runningTotal = displayStories.value.reduce((n, s) => n + (s.runningCount || 0), 0)
      if (runningTotal > 0 && subPage.value?.id) await quietReload(subPage.value.id)
    },
    {
      interval: VLAB_POLL_MS,
      maxBackoff: 120000,
      circuitBreakerThreshold: 5,
      skipWhenHidden: true,
    }
  )
  watch(
    () => subPage.value?.id,
    (id) => {
      if (!id) {
        stopPolling()
        return
      }
      startPolling()
    },
    { immediate: true }
  )

  /** 静默重拉：走 loadDetail 的 quiet 模式（不清空视图，轮询不闪屏） */
  async function quietReload(id: string) {
    await loadDetail(id, true)
  }

  return {
    stories,
    storiesLoadFailed,
    selectedStoryId,
    storyFilter,
    storyFilterOptions,
    displayStories,
    selectedStory,
    selectedStoryKeys,
    allStoriesSelected,
    toggleStorySelect,
    toggleAllStories,
    selectStory,
    storyPayload,
    storyIsRunning,
    running,
    storyBusy,
    batchRunStories,
    batchAutopilotStories,
    batchRemoveStories,
    removeStory,
    runStory,
    openSessionCockpit,
    editStoryOpen,
    editStoryIndex,
    storySaving,
    storyBudgetErrors,
    editStoryForm,
    openEditStory,
    saveStory,
    diagStory,
    diagStoryOpen,
    openStoryDiag,
    genOpen,
    genBusy,
    genProgress,
    genForm,
    openGenerate,
    submitGenerate,
    storyRunState,
    retryStories,
    openProjection
  }
}
