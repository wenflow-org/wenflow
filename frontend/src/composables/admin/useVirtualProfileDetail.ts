/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：虚拟学习者画像的「数据层」单实例——
 * - 详情接口加载与视图模型映射（含故事池装载、学习状态读数、会话流水窗口、兜底降级）；
 * - 加载序号（last-wins）与静默重载入口（时间线推进后回刷）；
 * - 绑定账号学习者模型的四读数拉取；
 * - 详情派生的展示文案（来源口径、人物背景清洗、知识水平档位、长期倾向归一化）。
 * 不持有页签/筛选/弹窗状态；id 只来自 store 派生的 subPage（不用 route.query）。
 */
import { computed, ref } from 'vue'
import { subPage, setSubPageLabel } from '@/views/admin/store'
import { liveGetVirtualDetail, liveVirtuals } from '@/views/admin/live'
import { adminVirtualLearnersApi, adminLearnerModelsApi } from '@/api/adminApi'
import { personaDisplayName, knowledgeLevelText, stripTemplateBackground } from '@/views/admin/cardDisplay'
import { RUNS_TAB_WINDOW } from '@/views/admin/vlab'
import { isRunPausedByAutopilot } from '@/views/admin/vlab-controls'
import { extractLearningState, isTriageStory, mapStoryItem, parseSessionStory } from '@/views/admin/virtual-profile/mapping'
import { runTimeText } from '@/views/admin/virtual-profile/format'
import type { Detail, RunItem, StoryItem } from '@/views/admin/virtual-profile/types'

export function useVirtualProfileDetail() {
  const liveDetail = ref<Detail | null>(null)
  const stories = ref<StoryItem[]>([])
  /** 故事池接口失败（区别于「真的没有故事」）：此前静默兜底会显示「故事池为空」，误导为无故事 */
  const storiesLoadFailed = ref(false)
  const selectedStoryId = ref<string | null>(null)
  /** 详情加载失败（无列表兜底数据时）→ 明确错误态 + 重试 */
  const detailError = ref(false)
  /** 详情接口失败但有列表兜底 → 展示兜底数据 + 提示条（区别于 detailError 全失败态） */
  const fallbackNotice = ref(false)
  /** 四读数（单次会话快照）与取样时刻：画像详情接口不带宽表字段，按绑定 userId 另取 */
  const learnerMetrics = ref<Record<string, number> | null>(null)
  const learnerMetricsAt = ref<string | null>(null)

  const d = computed<Detail | undefined>(() => liveDetail.value || undefined)
  /** 详情 id 唯一来源：store 派生的 subPage（深链/列表点击均写这里） */
  const profileId = computed(() => subPage.value?.id)

  /** 画像头卡的来源短标（2026-12-05 P0）：与头卡 archetype 同源，
   *  派生实例 = 「由身份卡派生」，其余 = 「自定义样本」（头卡 archetype 的兜底值）。
   *  同一份来历在同一屏只允许一种说法。 */
  const heroSourceLabel = computed(() =>
    d.value?.sourceCard?.id ? '由身份卡派生' : '自定义样本'
  )
  /** 人物背景正文（剥掉合成卡的模板拼接前缀，与卡详情页同一口径）。 */
  const heroStoryText = computed(() => stripTemplateBackground(String(d.value?.story || '')))

  const levelLabel = computed(() => ({
    beginner: '零基础',
    elementary: '入门',
    intermediate: '中级',
    advanced: '进阶'
  }[d.value?.level || ''] || d.value?.level || ''))

  /* 长期倾向归一化：库里曾以字面量「未设置目标 / 未设置」落盘（无值占位），
     展示层一律按「未设置」处理，避免出现「长期倾向：未设置目标」这种同义反复 */
  const goalText = computed(() => {
    const g = String(d.value?.goal || '').trim()
    return !g || g === '未设置目标' || g === '未设置' ? '' : g
  })

  /** 加载序号：quiet 轮询与手动加载竞态时丢弃旧响应（last-wins） */
  let loadSeq = 0

  /** 故事池重试：只重跑详情加载（quiet 不清屏），失败态可反复点 */
  function retryStories() {
    const id = subPage.value?.id
    if (id) void loadDetail(id, true)
  }

  /** 日期模拟推进/重置后：静默重载详情。
   *  必要性（2026-11-09 跨日核查）：管理端详情的画像与指标读链已按实例模拟钟取数，
   *  推进后必须重拉才能看到新模拟日的四读数/概念状态；不重载会停留在推进前的画面。 */
  function onTimelineChanged() {
    const id = subPage.value?.id
    if (id) void loadDetail(id, true)
  }

  async function loadDetail(id?: string, quiet = false) {
    if (!id) return
    const seq = ++loadSeq
    if (!quiet) {
      liveDetail.value = null
      stories.value = []
      detailError.value = false
      fallbackNotice.value = false
      storiesLoadFailed.value = false
    }
    // 故事接口失败需要与「接口成功但真的没有故事」区分：后者由 storyPool 兜底，
    // 失败时 storiesRes 为 null 且 apiStories 也为 null，此前会被当成空池显示「故事池为空」
    let storiesRequestFailed = false
    try {
      const [raw, storiesRes] = await Promise.all([
        liveGetVirtualDetail(id) as Promise<Record<string, unknown>>,
        adminVirtualLearnersApi.getVirtualLearnerStories(id)
          .catch(() => { storiesRequestFailed = true; return null })
      ])
      if (seq !== loadSeq) return
      const p = (raw.profile as Record<string, unknown>) || {}
      const sessions = (raw.sessions || raw.virtual_sessions || []) as Record<string, unknown>[]
      // 学习状态读数：画像详情不带宽表字段，按绑定 userId 取学习者模型的单次会话快照
      const boundUserId = String(raw.userId || p.userId || '')
      learnerMetrics.value = null
      learnerMetricsAt.value = null
      if (boundUserId) {
        void adminLearnerModelsApi.getDetail(boundUserId, { includeTest: true })
          .then((res) => {
            if (seq !== loadSeq) return
            const body = (res?.data?.data ?? res?.data ?? {}) as Record<string, unknown>
            const ds = (body.dynamicState || {}) as Record<string, unknown>
            const m = (ds.lessonMetrics || ds.metrics || null) as Record<string, number> | null
            if (!m) return
            learnerMetrics.value = m
            const fresh = (body.freshness || {}) as Record<string, unknown>
            learnerMetricsAt.value = String(fresh.generatedAt || '') || null
          })
          .catch(() => { /* 读数取不到就保持空态，不阻断画像主体 */ })
      }
      const traitsRaw = (raw.personalityTraits || p.traits || {}) as Record<string, unknown>

      const storiesBody = storiesRes?.data?.data ?? storiesRes?.data ?? null
      const apiStories = Array.isArray(storiesBody?.stories) ? storiesBody.stories as Record<string, unknown>[] : null
      if (apiStories) {
        /* 分诊哨兵（expectPlan=false）只留给评测：普通画像页不列、不发起、不批量；
           否则点「开始运行」会得到一张永远不会生成路径的空座舱（2026-12-17 F99 实证）。 */
        stories.value = apiStories.map((s, i) => mapStoryItem(s, i)).filter((s) => !isTriageStory(s))
        storiesLoadFailed.value = false
      } else {
        const storyPool = (p.storyPool || raw.storyPool || raw.stories || []) as Record<string, unknown>[]
        stories.value = storyPool.map((s, i) => mapStoryItem(s, i)).filter((s) => !isTriageStory(s))
        // 仅「故事接口确实失败且故事池也空」才算失败态：详情接口给了 storyPool 时列表仍有内容
        storiesLoadFailed.value = storiesRequestFailed && stories.value.length === 0 && !storyPool.length
      }

      /* 2026-12-06：不再自动把唯一一条故事设为「当前运行目标」——它会让满卡唯一的
         卡片天生带蓝色选中轨，与左侧未勾选的复选框读成两种选态。selectedStory 在只有
         一条故事时本来就回落到 list[0]，发起抽屉无需预选也能取到它。 */
      if (selectedStoryId.value && !stories.value.some((s, i) => (s.id || String(i)) === selectedStoryId.value)) {
        selectedStoryId.value = null
      }

      /* 显示名链与「虚拟学习者列表」（live.ts 同一处口径）同源（2026-11-08 二次修正）：
         personaSeed.nickname → nickname → name → nameHint → userName → id，末层再过
         personaDisplayName——合成卡的 nickname 是诉求句（「想解决…」），要在**两处**都
         派生成同一个人名，否则从列表点进详情名字就变了。卡库面向卡池、标题读内容句
         （cardDisplayTitle），是另一批数据行，不在这条链上。 */
      const personaSeed = (p.personaSeed || {}) as Record<string, unknown>
      /* 人物背景的取值口径（2026-12-05 P0，与后端 getCardDetail 同一条链）：
         profile 根级 background（批量导入卡）→ personaSeed.background（卡库导入卡）。
         此前只读 `p.background`，而卡库导入卡的背景落在 personaSeed 里——根级永远为空，
         于是 `|| raw.notes` 把**派生时填的备注**（如「测试」）顶到了人物背景位，
         原卡的背景故事整段消失。备注是独立元信息，绝不能当背景兜底。 */
      const rootBackground = typeof p.background === 'string' ? p.background.trim() : ''
      const seedBackground = typeof personaSeed.background === 'string' ? personaSeed.background.trim() : ''
      liveDetail.value = {
        name: personaDisplayName(String(personaSeed.nickname || p.nickname || p.name || p.nameHint || raw.userName || id)),
        archetype: String(p.occupation || p.archetype || '自定义样本'),
        story: rootBackground || seedBackground || '（未填写故事）',
        goal: String(raw.learningGoal || ''),
        level: String(raw.knowledgeLevel || 'beginner'),
        notes: String(raw.notes || ''),
        // 绑定的真实账号（#74）：详情接口返回 ...profile（含 userId），此前未读取 → 无跨页入口
        userId: String(raw.userId || p.userId || ''),
        // 派生来源：克隆实例的 profile.derivedFrom 指向身份池里的原卡（2026-10-24 层级收口）
        sourceCard: (() => {
          const derived = (p.derivedFrom || null) as Record<string, unknown> | null
          const srcId = derived?.profileId ? String(derived.profileId) : ''
          return srcId ? { id: srcId, name: String(derived?.name || '身份卡') } : null
        })(),
        traits: Object.entries(traitsRaw).slice(0, 5).map(([k, v]) => `${k}: ${String(v)}`),
        // 原始会话条数（截断披露口径，[96]）：runs 只映射窗口内前 RUNS_TAB_WINDOW 条
        runsTotal: sessions.length,
        runs: sessions.slice(0, RUNS_TAB_WINDOW).map((s) => {
          const storyMeta = parseSessionStory(s)
          const sessionBindings = (s.bindings || {}) as Record<string, unknown>
          const pathId = sessionBindings.learningPathId ? String(sessionBindings.learningPathId) : s.learningPathId ? String(s.learningPathId) : null
          /* stageResults 只解析一次：paused/mode/durationMs 三处共用（2026-11-22 审计：mode
             供「评审报告」入口判黑盒——裁判硬性要求 experiment.mode==='blackbox-api'，
             默认 assisted 运行挂评审入口点了必 502，不如不渲染） */
          let sr: Record<string, unknown> | null = null
          try { sr = typeof s.stageResults === 'string' ? JSON.parse(s.stageResults || '{}') : (s.stageResults || null) } catch { sr = null }
          const srView = (sr || {}) as {
            autopilot?: { status?: string; heartbeatAt?: string | null; lastError?: string | null } | null
            teaching?: { paused?: boolean } | null
            experiment?: { mode?: string } | null
          }
          /* 旧接口/缓存摘要可能没有 roundCount；logs 里 phase=teaching-reply / virtual-reply
             才是「推进」的真实事件。缺失时按日志回算，不再把已完成运行读成 0 次推进。 */
          const roundCount = Number(s.roundCount ?? 0)
          const logs = Array.isArray(s.logs) ? s.logs as Array<Record<string, unknown>> : []
          const fallbackRounds = logs.filter((log) => {
            const phase = String(log?.phase || '')
            return phase === 'teaching-reply' || phase === 'virtual-reply'
          }).length
          return {
            time: runTimeText(String(s.createdAt || s.startedAt || '')),
            createdAt: String(s.createdAt || s.startedAt || ''),
            stage: String(s.currentStage || s.stage || s.phase || 'goal'),
            result: String(s.status || s.result || 'created'),
            tone: (s.status === 'error' || s.status === 'failed' || s.status === 'timeout'
              ? 'bad'
              : s.status === 'completed' || s.status === 'succeeded'
                ? 'ok'
                : 'warn') as RunItem['tone'],
            paused: (() => {
              /* 2026-10-31 四轮评审 R1：自动驾驶停机（进度保留）也算已暂停——与列表页
                 pausedSessionIds 同一判据（live.ts stageResults.autopilot.status==='stopped'），
                 否则列表灰点「已暂停」、详情满屏绿「进行中」两套状态打架 */
              /* VLAB-01：进程重启中断的会话（新对账 stopped + 进程重启已中断…；旧对账 idle + 进程重启…）
                 同样是「已暂停/可继续」，否则运行记录仍显示「进行中」，与座舱/列表打架。
                 判据收敛到 vlab-controls#isRunPausedByAutopilot，与座舱/列表同源。 */
              return isRunPausedByAutopilot(srView)
            })(),
            mode: srView.experiment?.mode ? String(srView.experiment.mode) : 'assisted',
            sessionId: String(s.id || s.sessionId || ''),
            storyId: storyMeta.storyId,
            storyTitle: storyMeta.title,
            pathId,
            taskDone: Number(s.completedTasks ?? 0),
            taskTotal: Number(s.totalTasks ?? 0),
            rounds: roundCount || fallbackRounds,
            durationMs: (() => {
              const from = Date.parse(String(s.createdAt || s.startedAt || ''))
              /* 2026-10-31 五轮评审 P2：挂机不计时——推进中/停机的会话以自动驾驶最后心跳为
                 活动终点（停机后心跳冻结，暂停 3 小时不再被算进运行时长）；终态会话以最后
                 一次落库写（updatedAt）收口（总结/收尾写入晚于最后一次心跳） */
              const ap = srView.autopilot || null
              const hb = Date.parse(String(ap?.heartbeatAt || ''))
              const upd = Date.parse(String(s.updatedAt || ''))
              const terminal = ['completed', 'failed', 'abandoned', 'timeout', 'cancelled', 'incomplete'].includes(String(s.status || '').toLowerCase())
              const to = terminal ? upd : Number.isFinite(hb) ? hb : upd
              return Number.isFinite(from) && Number.isFinite(to) && to >= from ? to - from : undefined
            })(),
            currentTask: s.currentTaskTitle ? String(s.currentTaskTitle) : null
          }
        }),
        aiProfile: [
          { label: '知识水平', value: knowledgeLevelText(String(raw.knowledgeLevel || '')) },
          { label: '性格基线', value: String(p.emotionalBaseline || p.corePersonality || '—') }
        ],
        simulationBudget: (() => {
          const b = (p.simulationBudget || {}) as Record<string, unknown>
          if (!b.maxRetriesPerStep && !b.maxRetriesTotal && b.costCeiling == null) return undefined
          /* costCeiling 双键透传（2026-10-31 三轮评审 P1 根因）：派生画像的成本护栏真值在
             costCeiling（如 1500），此前映射层丢弃该键并伪造 maxRetriesTotal 600，
             表单与座舱额度条（resolveSessionBudget 单源）当屏打架 */
          return {
            maxRetriesPerStep: Number(b.maxRetriesPerStep) || 8,
            maxRetriesTotal: Number(b.maxRetriesTotal) || 600,
            costCeiling: b.costCeiling == null ? null : Number(b.costCeiling),
            consumedRetries: Number(b.consumedRetries) || 0
          }
        })(),
        runtimePrefs: (() => {
          const rp = (p.runtimePrefs || {}) as Record<string, unknown>
          if (rp.turnCapPerLesson === undefined && rp.frictionBudget === undefined) return undefined
          return {
            turnCapPerLesson: Number(rp.turnCapPerLesson) || undefined,
            frictionBudget: rp.frictionBudget ? String(rp.frictionBudget) : undefined
          }
        })(),
        // 学习状态读数（概览/画像 pane 的 lsm 卡）：取最近一个含教学状态读数的会话
        ...(() => {
          const ex = extractLearningState(sessions)
          return ex ? { learningState: ex.state, learningStateAt: ex.at } : { learningState: undefined, learningStateAt: null }
        })()
      }
      // 深链/刷新进入时 subPage 只有 id（label 缺失 → 面包屑退化成裸 ID），加载出名字后回填。
      // id 守卫：seq 只防本页重入，防不住「响应回来时 subPage 已切到别的实体」的跨实体改名。
      if (subPage.value?.id === id) setSubPageLabel(liveDetail.value.name)
    } catch {
      if (seq !== loadSeq) return
      const base = liveVirtuals.value.find((v) => v.id === id)
      if (base) {
        fallbackNotice.value = true
        liveDetail.value = {
          name: base.name,
          archetype: '自定义样本',
          story: base.story || '（未填写故事）',
          goal: base.goal,
          level: base.level || 'beginner',
          notes: base.story,
          // 列表兜底数据无 userId（live 列表行不含该字段）→ 跨页入口（#74）在兜底态下隐藏
          userId: '',
          traits: [],
          runsTotal: 0,
          runs: [],
          aiProfile: [{ label: '知识水平', value: base.level || '—' }]
        }
        // 兜底回写同样守 id：响应慢时用户可能已离开本画像
        if (subPage.value?.id === id) setSubPageLabel(base.name)
      } else {
        detailError.value = true
      }
    }
  }

  return {
    liveDetail,
    d,
    profileId,
    stories,
    storiesLoadFailed,
    selectedStoryId,
    detailError,
    fallbackNotice,
    learnerMetrics,
    learnerMetricsAt,
    heroSourceLabel,
    heroStoryText,
    levelLabel,
    goalText,
    loadDetail,
    retryStories,
    onTimelineChanged
  }
}
