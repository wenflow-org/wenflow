/**
 * 学习者详情「画像」页签的派生数据（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 *
 * 职责：把详情快照（rawDetail.profile / pathContext / dynamicState / learningControlState）
 * 翻译成卡片可读的 KV 行、叙述分区与来源标注。
 *
 * 只做派生，不取数；profile / pathContext 的路径收窄口径与拆分前逐字一致。
 * 模板仍留在主 SFC（源码契约测试锁定了画像卡栅格顺序），这里只提供数据。
 */
import { computed, type Ref } from 'vue'
import {
  levelWordZh, tidyNarrativeText,
} from '@/views/admin/learner-profile'
import { profileFieldText, profileFieldHint, type ProfileSection } from '@/views/admin/learner-profile-fields'
import { formatTime } from '@/views/admin/cockpitFormat'
import {
  PRIOR_LEGEND, PRIOR_FIELD_TITLE, anyPrior, absTime, samePathId,
  type EvidenceItem, type ProfileKvRow,
} from './learnerDetailShared'

interface LdPathNarrativeSource {
  conversationId?: string
  goalTitle?: string
  completedAt?: string | null
  learningPathId?: string | null
}
interface LdPathNarrative {
  narrativeInsights?: Record<string, unknown> | null
  narrativeSource?: LdPathNarrativeSource | null
  personaCapturedAt?: string | null
}
interface LdPathHistory {
  totalSessions?: number
  totalMessages?: number
  avgSessionDuration?: number
  topicsExplored?: string[]
  conceptsStruggled?: string[]
}

export function useLearnerProfileCards(options: {
  rawDetail: Ref<Record<string, unknown> | null>
  evidence: Ref<EvidenceItem[]>
  scopePathId: Ref<string>
}) {
  const { rawDetail, evidence, scopePathId } = options

  const profile = computed(() => (rawDetail.value?.profile || null) as Record<string, unknown> | null)
  const dynamicState = computed(() => (rawDetail.value?.dynamicState || null) as Record<string, unknown> | null)

  /** 路径作用域的画像补充（后端 2026-11-11）：叙述只取该路径自己的目标对话，
   *  history 只数该路径的课堂。后端旧版没有这个字段时回落到全局 profile（保持旧行为）。 */
  const pathContext = computed(() => {
    const raw = rawDetail.value?.pathContext as
      | { pathId?: string; narrative?: LdPathNarrative | null; history?: LdPathHistory | null }
      | null
      | undefined
    return raw || null
  })
  /** 后端返回的路径补充是否就是当前选中路径（正常恒真；切换中/旧响应时防串读） */
  const pathContextMatchesScope = computed(() => {
    const pc = pathContext.value
    if (!pc) return false
    if (!scopePathId.value) return true
    return !pc.pathId || samePathId(String(pc.pathId), scopePathId.value)
  })
  /** 当前路径的历史：路径上下文存在时只认它；取不到（null）就显示为空，
   *  不回落到最近 50 节跨路径的 profile.history（那正是串台来源）。 */
  const scopedHistory = computed<Record<string, unknown> | null>(() => {
    const pc = pathContext.value
    if (pc) return pathContextMatchesScope.value ? ((pc.history || null) as Record<string, unknown> | null) : null
    return (profile.value?.history || null) as Record<string, unknown> | null
  })
  /** 当前路径的叙述：路径上下文存在时只认它；该路径没有已完成目标对话 → null（显示说明）。 */
  const scopedNarrative = computed<LdPathNarrative | null>(() => {
    const pc = pathContext.value
    if (pc) return pathContextMatchesScope.value ? (pc.narrative || null) : null
    // 旧后端：保持原行为
    return profile.value
      ? {
          narrativeInsights: (profile.value.narrativeInsights || null) as Record<string, unknown> | null,
          narrativeSource: (profile.value.narrativeSource || null) as LdPathNarrativeSource | null,
          personaCapturedAt: (profile.value.personaCapturedAt || null) as string | null,
        }
      : null
  })

  /** 逐字段来源（后端 profileSources，2026-11-02 P1-8）：旧快照没有这个字段时为 null */
  const profileSources = computed<Record<string, string[]> | null>(() => {
    const s = rawDetail.value?.profileSources
    return s && typeof s === 'object' ? (s as Record<string, string[]>) : null
  })
  /** 这一格是「初始默认值」还是「有数据支撑」：后端逐字段下发后不再只看整页证据空不空。 */
  function isPriorProfileField(section: ProfileSection, key: string): boolean {
    const sources = profileSources.value
    // 旧后端没有逐字段来源：退回原来的全局判据（该账号没有任何学习证据）
    if (!sources) return !evidence.value.length
    return !(sources[section] || []).includes(key)
  }

  /** 是否有任何画像输入被观测过：用于「规则推导」类字段的兜底标注。 */
  const anyProfileSource = computed(() => {
    const sources = profileSources.value
    if (!sources) return evidence.value.length > 0
    return Object.values(sources).some((list) => Array.isArray(list) && list.length > 0)
  })

  /** 学习指标是否真的被观测：dynamicState 整段都由 metrics 派生，没有 metrics 时全是默认值 */
  const metricsObserved = computed(() => {
    const sources = profileSources.value
    if (!sources) return evidence.value.length > 0
    return (sources.learning || []).length > 0
  })

  /** 后端快照的英文枚举 → 中文（参照 LearnerCenter mapTrend/mapFatigue 模式） */
  const EN_ZH: Record<string, string> = {
    high: '高', medium: '中', low: '低',
    intuitive: '直觉型', logical: '逻辑型', visual: '视觉型', practical: '实践型', mixed: '混合型',
    'concept-confusion': '概念混淆', 'application-difficulty': '应用困难', 'principle-misunderstanding': '原理误解', none: '无',
    scattered: '零散', systematic: '系统', blank: '空白',
    overconfident: '偏高', accurate: '准确', underconfident: '偏低',
    video: '视频', reading: '阅读', practice: '实践',
    'theory-first': '理论优先', 'practice-first': '实践优先', balanced: '均衡',
    short: '短', long: '长',
    easy: '简单', hard: '挑战',
    interest: '兴趣驱动', 'problem-solving': '问题驱动', 'external-pressure': '外部压力', career: '职业目标',
    confident: '自信', moderate: '适中', anxious: '焦虑',
    improving: '上升', stable: '稳定', declining: '下降',
    rising: '上升', falling: '下降',
    strong: '良好', weak: '较弱',
    slow: '放缓', fast: '加快',
    immediate: '即时', delayed: '延迟', 'on-request': '按需',
    small: '小步', large: '大步',
    true: '是', false: '否',
    /* 用户详情 currentLevel（学习者画像 kv 卡层级）——等级词汇单点在 learner-profile.ts levelWordZh */
    beginner: levelWordZh('beginner'), intermediate: levelWordZh('intermediate'), advanced: levelWordZh('advanced'),
    unknown: levelWordZh('unknown'),
  }
  const zh = (v: unknown): string => {
    const s = String(v ?? '')
    return EN_ZH[s] ?? s
  }

  function kvRows(
    obj: Record<string, unknown> | null,
    labels: Record<string, string>,
    section?: ProfileSection,
    opts?: {
      priorAsDash?: boolean
      /** 这些键是规则推导产物：输入被观测时标「规则推导」而不是「实测」 */
      derivedKeys?: string[]
      /** 该键不在 sources 里、但页面其它输入有观测时，也按「规则推导」展示（如 suggestedApproach） */
      derivedFallback?: boolean
      /** 整段统一标注：值由已观测数据推导 */
      derivedOverride?: boolean
      /** 整段统一标注：没有可用输入，展示的是默认值 */
      priorOverride?: boolean
      /** 指定键的展示文案（覆盖通用词表，避免 mixed 被译成思维风格的「混合型」） */
      valueText?: Record<string, (v: unknown) => string>
    },
  ): ProfileKvRow[] {
    if (!obj) return []
    /* 后端原始浮点直出（23.06896551724138 / 0.9266399999999999）显示层收敛：
       小数 ≥5 位 → 四舍五入到 2 位（2026-10-11 走查） */
    const tidy = (v: unknown) => {
      const s = zh(v)
      const t = /^-?\d+\.\d{5,}$/.test(s) ? Number(s).toFixed(2) : s; return t.replace(/^采用平衡推进[：:]\s*$/, '采用平衡推进。')
    }
    return Object.entries(labels)
      .filter(([key]) => obj[key] != null && obj[key] !== '')
      .map(([key, label]) => {
        let prior = section ? isPriorProfileField(section, key) : (opts?.priorOverride ?? false)
        let derived = false
        if (opts?.derivedOverride) {
          prior = false
          derived = true
        } else if (opts?.derivedKeys?.includes(key)) {
          if (!prior) {
            derived = true
          } else if (opts?.derivedFallback) {
            prior = false
            derived = true
          }
        }
        const override = opts?.valueText?.[key]
        return {
          label,
          // 枚举/比率按画像口径翻译（moderate → 一般、0.5 → 50%），其余仍走原兜底；
          // priorAsDash 段（行为基线）在无观测时不渲染默认常量，避免被读成实测。
          value: opts?.priorAsDash && prior
            ? '—'
            : override
              ? override(obj[key])
              : profileFieldText(key, obj[key], tidy),
          hint: profileFieldHint(key),
          prior,
          derived,
        }
      })
  }

  const cognitiveRows = computed(() =>
    kvRows((profile.value?.cognitive || null) as Record<string, unknown> | null, {
      metacognitionLevel: '元认知水平',
      confusionPattern: '困惑模式',
      priorKnowledgeStructure: '先备知识结构',
      selfAssessmentAccuracy: '自评准确度',
    }, 'cognitive'),
  )

  const preferenceRows = computed(() => [
    ...kvRows((profile.value?.preferences || null) as Record<string, unknown> | null, {
      theoryVsPractice: '理论 vs 实践',
      sessionLength: '单次时长',
      preferredDifficulty: '难度偏好',
      prefersHints: '是否偏好提示',
    }, 'preferences'),
    ...kvRows((profile.value?.emotional || null) as Record<string, unknown> | null, {
      motivationTrigger: '动机触发',
      urgencyLevel: '紧迫感',
      confidenceLevel: '自信水平',
      frustrationTolerance: '挫败耐受',
      rewardSensitivity: '奖励敏感度',
    }, 'emotional'),
  ])

  /** 画像补充展示：学习行为基线（behavioral）——运营价值：判断「节奏是否适合当前干预」 */
  const behaviorRows = computed(() =>
    // 2026-11-09 运营字段真值核查：这五格的数据源（EMA 行为基线）已退役，
    // fetchBaselineData 恒返回 null → 永远回落 DEFAULT_BEHAVIORAL 常量。
    // 仍保留格子与「初始默认值」徽标（结构可扩展），但不再把死常量渲染成读数。
    kvRows((profile.value?.behavioral || null) as Record<string, unknown> | null, {
      avgResponseTime: '平均响应（秒）',
      avgMessageLength: '平均消息长度（字）',
      avgInteractionInterval: '互动间隔（分钟）',
      engagementLevel: '投入度',
      consistencyScore: '一致性',
    }, 'behavioral', { priorAsDash: true }),
  )

  /** 画像补充展示：互动历史（history）——运营价值：总盘子与主题分布，判断是否深耕单一主题。 */
  const historyRows = computed(() => {
    const h = scopedHistory.value
    if (!h) return [] as ProfileKvRow[]
    return kvRows(h, {
      // 2026-11-09 口径修正：totalSessions 现在是真 count；消息数/时长仍按最近 50 节聚合。
      totalSessions: '总课堂数',
      totalMessages: '近 50 节消息数',
      avgSessionDuration: '近 50 节平均时长（分钟）',
    }, 'history')
  })

  /** 叙述洞察追加段：互动历史里的两个长列表（探索主题 / 挣扎过概念）。 */
  const historyNarrativeSections = computed<{ label: string; items: string[] }[]>(() => {
    const h = scopedHistory.value
    if (!h) return []
    const arr = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((s) => s.trim()).slice(0, 8) : [])
    const sections: { label: string; items: string[] }[] = []
    const topics = arr(h.topicsExplored)
    if (topics.length) sections.push({ label: '探索主题', items: topics })
    const struggled = arr(h.conceptsStruggled)
    if (struggled.length) sections.push({ label: '挣扎过概念', items: struggled })
    return sections
  })

  /** 画像补充展示：当前生效调控（2026-11-23 控制面投影）。 */
  const LIVE_CONTROL_ZH: Record<string, string> = {
    recover: '降压恢复',
    steady: '按序推进',
    push: '放开推进',
  }
  const liveControlRows = computed(() => {
    const rows: ProfileKvRow[] = []
    const cs = (rawDetail.value?.learningControlState || null) as Record<string, unknown> | null
    if (cs) {
      const flags = (cs.controlFlags || null) as Record<string, unknown> | null
      const distressLocked = flags?.distressRecover === true
      const distressAt = typeof flags?.distressRecoverAt === 'string' ? formatTime(flags.distressRecoverAt) : ''
      if (distressLocked) {
        rows.push({
          label: '弃课恢复锁',
          value: distressAt ? `生效中（${distressAt} 触发，72h 内或完成下一节后解除）` : '生效中（72h 内或完成下一节后解除）',
          hint: '近 72h 有主动弃课/崩溃事件：强制 paceMode=recover、难度封顶 low。只影响控制态，不改写分数',
          prior: false,
          derived: true,
        })
      }
      if (typeof cs.paceMode === 'string') {
        const base = LIVE_CONTROL_ZH[cs.paceMode] || String(cs.paceMode)
        rows.push({ label: '节奏模式', value: distressLocked && cs.paceMode === 'recover' ? `${base} · 弃课锁` : base, hint: '课堂推进节奏：疲劳/高负荷时降压恢复，余力充足时放开推进', prior: false, derived: true })
      }
      if (typeof cs.challengeLevelCap === 'string') {
        const capZh: Record<string, string> = { low: '低', medium: '中', high: '高' }
        rows.push({ label: '挑战封顶', value: capZh[cs.challengeLevelCap] || String(cs.challengeLevelCap), hint: '本课挑战难度上限，高疲劳/压力/脆弱概念时封到低', prior: false, derived: true })
      }
      if (typeof cs.conceptLoad === 'string') {
        const clZh: Record<string, string> = { low: '低（少引入新概念，先巩固）', medium: '中', high: '高' }
        rows.push({ label: '概念密度', value: clZh[cs.conceptLoad] || String(cs.conceptLoad), hint: '本课新概念投放密度。low 不等于跳过契约必需 KC', prior: false, derived: true })
      }
      if (typeof cs.checkpointNeed === 'string') {
        const cpZh: Record<string, string> = { high: '高（趋势下滑/多点挣扎）', medium: '中', low: '低（恢复期减考测，契约闸门不受影响）' }
        rows.push({ label: '考测需求', value: cpZh[cs.checkpointNeed] || String(cs.checkpointNeed), hint: '是否主动加检查点。代码闸门的强制出题不受此字段影响', prior: false, derived: true })
      }
      if (typeof cs.reviewPriority === 'string') {
        const rpZh: Record<string, string> = { high: '高', medium: '中', low: '低' }
        rows.push({ label: '巩固优先级', value: rpZh[cs.reviewPriority] || String(cs.reviewPriority), hint: '前置缺口/严重挣扎/失衡时优先巩固，到期队列见「记忆与调度」页签', prior: false, derived: true })
      }
    }
    const avoid = (rawDetail.value?.teachingHints as { avoid?: unknown } | null | undefined)?.avoid
    if (Array.isArray(avoid) && avoid.length) {
      rows.push({ label: '排斥形式', value: avoid.map(String).slice(0, 5).join('、'), hint: '课堂提示词强规则：本轮 reply 必须避免这些教学形式', prior: false, derived: true })
    }
    return rows
  })

  /** 画像补充展示：课程控制（curriculumControls）——2026-11-23 三档退役，只留 progressionStrategyNote 一行。 */
  const curriculumRows = computed(() =>
    kvRows((profile.value?.curriculumControls || null) as Record<string, unknown> | null, {
      progressionStrategyNote: '推进策略',
    }, 'curriculumControls', {
      derivedKeys: ['progressionStrategyNote'],
    }),
  )

  /** 画像补充展示：派生洞察（derivedInsights）——运营价值：速度/最佳时长/建议方式直接落到干预动作 */
  const derivedRows = computed(() => {
    const dv = (profile.value?.derivedInsights || null) as Record<string, unknown> | null
    if (!dv) return [] as ProfileKvRow[]
    const rows = kvRows(dv, {
      learningVelocity: '学习速度',
      optimalSessionLength: '最佳单次时长（分钟）',
      recommendedDifficulty: '推荐难度',
      suggestedApproach: '建议方式',
    }, 'derivedInsights', {
      // suggestedApproach 是规则拼装的文本，不在 sources 里；但只要画像输入有观测，
      // 它就不是「初始默认值」，标「规则推导」才准确（2026-11-09 口径核查）。
      derivedKeys: ['suggestedApproach'],
      derivedFallback: anyProfileSource.value,
    })
    const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
    if (arr(dv.strengths).length) rows.push({ label: '路径内优势', value: arr(dv.strengths).slice(0, 5).join('、'), hint: '当前学习路径里积累的表现，不代表入学前的先备基础；与「先备知识结构」可以同时成立', prior: false })
    if (arr(dv.riskFactors).length) rows.push({ label: '风险因素', value: arr(dv.riskFactors).slice(0, 5).join('、'), hint: '', prior: false })
    return rows
  })

  /** 叙述洞察分区：后端 narrativeInsights 是带语义字段名的对象。
   *  数组形态（旧快照）回退为无标单组平铺。 */
  const NARRATIVE_GROUPS: { label: string; keys: string[] }[] = [
    { label: '目标与动机', keys: ['goalNarrative', 'motivationNarrative'] },
    { label: '背景与现状', keys: ['backgroundContextNote'] },
    { label: '时间与自述', keys: ['timeConstraintNote', 'selfAssessmentNote'] },
    { label: '学习偏好', keys: ['contentReceptionPattern', 'practicePreferenceNote'] },
    { label: '卡点与教学适配', keys: ['frictionPatternNote', 'effectiveTeachingPattern', 'supportStyleNote', 'taskGranularityNote'] },
  ]
  const narrativeSections = computed<{ label: string; items: string[] }[]>(() => {
    const sections: { label: string; items: string[] }[] = []
    // 2026-11-11：只用**当前路径**的叙述（后端 pathContext.narrative）。
    const n = scopedNarrative.value?.narrativeInsights
    if (n) {
      if (Array.isArray(n)) {
        // 叙述正文展示前过一遍兜底清洗（tidyNarrativeText）。
        const items = n.map((x) => tidyNarrativeText(String(x))).filter((s) => s.trim())
        if (items.length) sections.push({ label: '', items })
      } else {
        const o = n as Record<string, unknown>
        const val = (k: string) => tidyNarrativeText(o[k] == null ? '' : String(o[k]).trim())
        sections.push(...NARRATIVE_GROUPS.map((g) => ({ label: g.label, items: g.keys.map(val).filter((s) => s) })).filter((g) => g.items.length))
      }
    }
    return sections
  })

  /** 逐条列的分区（课堂主题 / 挣扎概念清单）与前 3 条常显阈值（2026-12-05 折叠历史主题）。 */
  const NARRATIVE_LIST_SECTIONS = new Set(['探索主题', '挣扎过概念'])
  const NARRATIVE_LIST_PREVIEW = 3
  const narrativeFlowSections = computed<Array<{ key: string; label: string; items: string[] }>>(() => {
    const out: Array<{ key: string; label: string; items: string[] }> = []
    const topics = historyNarrativeSections.value.find((g) => g.label === '探索主题')
    const struggled = historyNarrativeSections.value.find((g) => g.label === '挣扎过概念')
    const placed = new Set<string>()
    const push = (label: string, items?: string[]) => {
      if (!items || !items.length || placed.has(label)) return
      placed.add(label)
      out.push({ key: label, label, items })
    }
    for (const g of narrativeSections.value) {
      push(g.label, g.items)
      if (g.label === '时间与自述') push('探索主题', topics?.items)
      if (g.label === '学习偏好') push('挣扎过概念', struggled?.items)
    }
    // 没有对应锚点（旧快照 / 缺该组）时补在末尾，不静默丢数据
    push('探索主题', topics?.items)
    push('挣扎过概念', struggled?.items)
    return out
  })

  /** 该路径没有目标对话叙述时的说明：不再拿另一条路径的叙述顶上，也不静默显示空白。 */
  const narrativeScopeNotice = computed(() => {
    if (!pathContext.value) return ''
    if (scopedNarrative.value) return ''
    return '当前路径暂无目标对话叙述。叙述洞察只展示该路径自己的目标对话内容，不会混入其他路径的目标与背景。'
  })

  /** 叙述洞察的出处：这一卡取自**当前路径**的最近一次已完成目标对话，不是跨目标聚合。 */
  const narrativeSource = computed(() => {
    const s = (scopedNarrative.value?.narrativeSource || null) as {
      goalTitle?: string
      completedAt?: string | null
      learningPathId?: string | null
    } | null
    return s && s.goalTitle ? s : null
  })
  const narrativeSourceLabel = computed(() => {
    const s = narrativeSource.value
    if (!s) return '源自最近一次目标对话'
    const title = String(s.goalTitle || '').trim()
    const short = title.length > 16 ? `${title.slice(0, 16)}…` : title
    const stamp = absTime(s.completedAt).slice(0, 10)
    /* 路径范围与出处的可见关系：这一卡只取当前路径自己的目标对话（title 里写明）。 */
    const scope = pathContext.value ? '当前路径 · ' : ''
    return stamp ? `${scope}源自「${short}」· ${stamp}` : `${scope}源自「${short}」`
  })
  const narrativeSourceTitle = computed(() => {
    const s = narrativeSource.value
    if (!s) return ''
    const at = s.completedAt ? new Date(s.completedAt) : null
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = at && !Number.isNaN(at.getTime())
      ? `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
      : '完成时间未知'
    return `「${s.goalTitle}」· ${stamp} 完成\n本段只反映当前路径这次目标对话，不是该学习者的全部背景（同一学习者可有多个目标）。`
  })

  /** 人设字段（认知/偏好/情绪）的采集时点：只在目标对话阶段写入，教学表现不回写。 */
  const personaCapturedLabel = computed(() => {
    // 认知/偏好/情绪卡仍是用户级画像（跨路径），采集时点沿用全局 profile。
    const raw = profile.value?.personaCapturedAt as string | null | undefined
    if (!raw) return ''
    const at = new Date(raw)
    if (Number.isNaN(at.getTime())) return ''
    const pad = (n: number) => String(n).padStart(2, '0')
    // 可见行只留月-日（年份进 title）。
    return `采集于 ${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  })
  const personaCapturedTitle = computed(() => {
    const raw = profile.value?.personaCapturedAt as string | null | undefined
    if (!raw) return ''
    const at = new Date(raw)
    if (Number.isNaN(at.getTime())) return ''
    const pad = (n: number) => String(n).padStart(2, '0')
    const full = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
    return `这组字段在 ${full} 的目标对话阶段采集，之后的教学表现不会回写。界面据此标出采集时点，避免把旧快照读成当前状态。`
  })
  const cognitiveMeta = computed(() => {
    const parts: string[] = []
    if (anyPrior(cognitiveRows.value, preferenceRows.value)) parts.push(PRIOR_LEGEND)
    if (personaCapturedLabel.value) parts.push(personaCapturedLabel.value)
    return parts.join(' · ')
  })
  const cognitiveMetaTitle = computed(() => {
    const parts: string[] = []
    if (anyPrior(cognitiveRows.value, preferenceRows.value)) parts.push(PRIOR_FIELD_TITLE)
    if (personaCapturedTitle.value) parts.push(personaCapturedTitle.value)
    return parts.join('\n')
  })

  const dynamicRows = computed(() => {
    /* recommendedInteraction 是 {hintTiming, encouragement, challenge} 对象，拆三项展示 */
    const ri = dynamicState.value?.recommendedInteraction
    const riRows: ProfileKvRow[] = []
    if (ri != null) {
      const o = ri as Record<string, unknown>
      /* 互动建议由 personalization.generateInteraction 从画像字段规则推导；没有 metrics 时整段是默认值。 */
      const badge = { derived: metricsObserved.value, prior: !metricsObserved.value }
      if (typeof o === 'string') {
        riRows.push({ label: '建议互动', value: zh(o), hint: '', ...badge })
      } else {
        if (o.hintTiming != null && o.hintTiming !== '') riRows.push({ label: '提示时机', value: zh(o.hintTiming), hint: '', ...badge })
        if (o.encouragement != null && o.encouragement !== '') riRows.push({ label: '鼓励方式', value: zh(o.encouragement), hint: '', ...badge })
        if (o.challenge != null && o.challenge !== '') riRows.push({ label: '挑战设计', value: zh(o.challenge), hint: '', ...badge })
      }
    }
    return [
      ...kvRows(dynamicState.value, {
        recentTrend: '近期趋势',
        fatigueRisk: '疲劳风险',
        confidenceTrend: '置信趋势',
        recentSessionQuality: '近期会话质量',
      }, undefined, {
        derivedOverride: metricsObserved.value,
        priorOverride: !metricsObserved.value,
        // `mixed` 在通用词表里是「思维风格=混合型」；会话质量语义应为「一般」。
        valueText: { recentSessionQuality: (v) => ({ strong: '强', mixed: '一般', weak: '弱' } as Record<string, string>)[String(v)] ?? zh(v) },
      }),
      ...kvRows(dynamicState.value, {
        recommendedPacing: '建议节奏',
      }, undefined, {
        derivedOverride: metricsObserved.value,
        priorOverride: !metricsObserved.value,
      }),
      ...riRows,
    ]
  })

  return {
    profile, dynamicState, pathContext, scopedHistory, scopedNarrative,
    profileSources, anyProfileSource, metricsObserved,
    cognitiveRows, preferenceRows, behaviorRows, historyRows, historyNarrativeSections,
    liveControlRows, curriculumRows, derivedRows,
    narrativeSections, narrativeFlowSections, narrativeScopeNotice,
    narrativeSource, narrativeSourceLabel, narrativeSourceTitle,
    personaCapturedLabel, personaCapturedTitle, cognitiveMeta, cognitiveMetaTitle,
    dynamicRows,
    NARRATIVE_LIST_SECTIONS, NARRATIVE_LIST_PREVIEW,
  }
}
