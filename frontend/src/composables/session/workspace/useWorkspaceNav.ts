/**
 * 会话工作区 · 页签与导航域（从 useSessionWorkspace 拆出）：
 * 阶段页签（activeTab / URL 落点 / 键盘契约）、排障抽屉、原始数据与资料全文弹层、
 * 执行日志与评审报告的跳转入口。消费工作区单实例状态，不自行建会话状态。
 */
import { computed, nextTick, reactive, ref, type ComputedRef, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { subPage, openSession, intent, asSubPageStage } from '@/views/admin/store'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { asRecord } from '@/views/admin/cockpitFormat'
import { stageFlow, type StageKey } from '@/views/admin/cockpitStages'

export function useWorkspaceNav(deps: {
  sessionId: ComputedRef<string>
  session: Ref<Record<string, unknown> | null>
  isRealMode: ComputedRef<boolean>
  isBlackbox: ComputedRef<boolean>
  isTerminal: ComputedRef<boolean>
  hasTraceFlows: ComputedRef<boolean>
  route: ReturnType<typeof useRoute>
  router: ReturnType<typeof useRouter>
}) {
  const { sessionId, session, isRealMode, isBlackbox, isTerminal, hasTraceFlows, route, router } = deps

  /** 执行日志（按 sessionId 归组）：真实会话在列表里只有只读座舱，异常排查面放在座舱里 */
  function goExecLogs() {
    if (!sessionId.value) return
    /* 按会话查时时间档取「全部」：会话可能跨月（这条路径 10-01 创建），而执行日志页
       默认「近 7 天」——深链过去必然一页空，看着像日志丢了。会话 ID 已把范围收窄，
       不需要再叠时间窗；同时也清掉上一次排查遗留的 today/近 7 天。 */
    intent.timeRange = 'all'
    openSession(sessionId.value)
  }

  /** 会话评审报告（2026-11-22 审计）：黑盒终态会话直达双评估报告页，自动生成。
   *  2026-12-10：把操控台的来源画像带成 fromProfile——否则从「画像 → 座舱 → 评审报告」
   *  进来后报告页没有「返回画像」入口；报告深链本身由 AdminConsole 按场景级目标处理，
   *  不再被 subPage.from 的「返回来源页」逻辑带回画像。 */
  function goSessionAudit() {
    if (!sessionId.value) return
    const from = subPage.value?.from
    const fromProfile = from?.view === 'virtual' ? from.id : ''
    void router.push({
      path: '/admin/session-audit',
      query: fromProfile
        ? { session: sessionId.value, fromProfile }
        : { session: sessionId.value }
    })
  }

  /* 排障抽屉（2026-11-30）：日志与诊断轨迹不再常驻右栏，默认收起。 */
  const sidebarOpen = reactive({ run: true, review: false })
  const logsDrawerOpen = ref(false)
  const logsDrawerTab = ref<'logs' | 'trace'>('logs')
  function openLogsDrawer(tab: 'logs' | 'trace' = 'logs'): void {
    logsDrawerTab.value = tab === 'trace' && hasTraceFlows.value ? 'trace' : 'logs'
    logsDrawerOpen.value = true
  }
  function closeLogsDrawer(): void {
    logsDrawerOpen.value = false
  }
  /** 抽屉两个视图的 roving tabindex：左右方向键切换并移动焦点。 */
  function onDrawerTabKeydown(e: KeyboardEvent): void {
    if (!hasTraceFlows.value) return
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    logsDrawerTab.value = logsDrawerTab.value === 'logs' ? 'trace' : 'logs'
    void nextTick(() => {
      const host = e.currentTarget as HTMLElement | null
      const target = host?.querySelector<HTMLButtonElement>(`[role="tab"][aria-selected="true"]`)
      target?.focus()
    })
  }
  /** 右栏只剩虚拟/黑盒的阶段卡；真实会话的日志与诊断已进抽屉，不再保留 340px 空栏。 */
  const showSidebar = computed(() => !isRealMode.value)

  /* 阶段分页：阶段条即 tab，默认跟随 currentStage；控制面板与日志常驻 */
  const activeTab = ref<StageKey>('goal')

  /** 阶段落点写进 URL（?stage=goal|path|learning|wrapup）。
   *  为什么不在 selectStageTab 里只改 activeTab：AdminConsole 只在 view/id/from 变化时 push，
   *  单改 stage 不会触发 URL 同步；刷新/分享「直接看总结」就会丢落点。这里直接 replace 当前历史项，
   *  与学习者详情的页签路由化（?tab=）同一口径；浏览器后退仍回上一页，前进/刷新保留当前阶段。 */
  function syncStageQuery(st: StageKey) {
    const cur = typeof route?.query?.stage === 'string' ? route.query.stage : ''
    if (cur === st) return
    if (router?.replace) {
      void router.replace({ query: { ...(route?.query || {}), stage: st } })
    }
  }
  function selectStageTab(st: StageKey) {
    /* 黑盒运行中锁页签：阶段正文不渲染，切了只会看到同一张盲盒卡；
       终态放开，读者要复盘目标对话 / 路径 / 课程时不再被锁死（2026-12-10）。 */
    if (isBlackbox.value && !isTerminal.value) return
    activeTab.value = st
    /* 同步内存落点：从座舱进学习者详情再返回时（subPage.from.stage）仍落同一阶段 */
    if (subPage.value && subPage.value.stage !== st) {
      subPage.value = { ...subPage.value, stage: st }
    }
    syncStageQuery(st)
  }

  /* URL 阶段 ↔ 页签（刷新/深链/前进后退）：stage 合法就落该阶段；显式传了非法值（?stage=xxx）
     回落到目标阶段，不让一个拼错的分享链接停在任意页。阶段缺席时保留初始化/自动跟随结果。 */
  function syncActiveTabFromQuery(raw: string | undefined, blackbox: boolean) {
    if (blackbox) return
    const st = asSubPageStage(raw)
    if (st) {
      if (activeTab.value !== st) activeTab.value = st
      return
    }
    if (raw) activeTab.value = 'goal'
  }
  function fallbackStageFromHint(rawHint: unknown, fallback: string): StageKey {
    const hint = asSubPageStage(rawHint)
    const stage = hint || (rawHint ? 'goal' : fallback)
    return (stageFlow as readonly string[]).includes(stage) ? stage as StageKey : 'goal'
  }

  /** stepper 键盘契约（2026-10-06 审核 #74）：role=tablist/tab 需 ←/→（+Home/End）切换
      与 roving tabindex（未选中项 tabindex=-1 已由模板承担），键盘用户不必 Tab 走过四页签。
      焦点随后移到新选中页签（tab 元素本身）。 */
  function onStepKeydown(e: KeyboardEvent) {
    if (isBlackbox.value) return
    const idx = stageFlow.indexOf(activeTab.value)
    if (idx < 0) return
    let next = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % stageFlow.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + stageFlow.length) % stageFlow.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = stageFlow.length - 1
    if (next < 0) return
    e.preventDefault()
    const target = stageFlow[next]
    selectStageTab(target)
    void nextTick(() => document.getElementById(`cp-tab-${target}`)?.focus())
  }

  /* ===== 会话数据包（2026-10-18 用户走查：原「原始会话数据」整包 JSON 直排偏源码开发） =====
     主列只回答「这包数据里有什么」：类型 + 消息数 + 路径规模 + 时间线/日志条数。整包 JSON 收进弹层。
     rawJsonFull 仍是惰性计算（session 每 5s 轮询全量更新，常驻 stringify 会每拍序列化一次大载荷），
     仅弹层打开时序列化；复制按需现取。 */
  const rawOpen = ref(false)
  function closeRaw() { rawOpen.value = false }
  const rawJsonFull = computed(() => (rawOpen.value ? JSON.stringify(session.value, null, 2) : '') || '')
  const rawJsonLength = computed(() => rawJsonFull.value.length)

  async function copyRawJson() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(session.value, null, 2))
      toast.success('完整会话数据已复制')
    } catch {
      // 非安全上下文或浏览器未授予剪贴板权限：不假装成功
      toast.error('复制失败，浏览器未授予剪贴板权限')
    }
  }

  /* ===== 资料全文弹层（2026-10-12 走查「只能看到简介吗」）：控制台列表载荷刻意不含正文
     （单份可达 10 万字），全文点开才取。last-wins 守卫：点开另一份后旧响应不回填。 ===== */
  const materialView = ref<{
    id: string
    name: string
    sizeText: string
    sectionTitle: string
    drawer: boolean
    loading: boolean
    error: string
    markdown: string
    truncated: boolean
  } | null>(null)
  function closeMaterialView() {
    materialView.value = null
  }
  async function openMaterialView(
    m: { id: string; name: string; sizeText?: string },
    opts: { drawer?: boolean; sectionTitle?: string | null } = {}
  ) {
    const sid = sessionId.value
    if (!sid) return
    materialView.value = {
      id: m.id,
      name: m.name,
      sizeText: m.sizeText || '',
      sectionTitle: opts.sectionTitle || '',
      drawer: opts.drawer === true,
      loading: true,
      error: '',
      markdown: '',
      truncated: false
    }
    try {
      const res = await adminVirtualLearnersApi.getRealSessionMaterial(sid, m.id)
      if (materialView.value?.id !== m.id) return
      const payload = asRecord((res.data as Record<string, unknown>)?.data)
      materialView.value.markdown = typeof payload.markdown === 'string' ? payload.markdown : ''
      materialView.value.truncated = payload.truncated === true
      materialView.value.loading = false
    } catch {
      if (materialView.value?.id !== m.id) return
      materialView.value.loading = false
      materialView.value.error = '资料全文读取失败'
    }
  }
  function retryMaterialView() {
    const view = materialView.value
    if (!view) return
    void openMaterialView(
      { id: view.id, name: view.name, sizeText: view.sizeText },
      { drawer: view.drawer, sectionTitle: view.sectionTitle }
    )
  }
  /** 路径页资料/引用 → 右侧抽屉预览；资料 id 交给既有全文接口，不再单独维护一份取数。 */
  function openPathMaterial(payload: { id: string; name: string; sectionTitle?: string | null }) {
    if (!payload.id) return
    void openMaterialView(
      { id: payload.id, name: payload.name, sizeText: '' },
      { drawer: true, sectionTitle: payload.sectionTitle || '' }
    )
  }

  return {
    goExecLogs, goSessionAudit,
    sidebarOpen, logsDrawerOpen, logsDrawerTab, openLogsDrawer, closeLogsDrawer,
    onDrawerTabKeydown, showSidebar,
    activeTab, syncStageQuery, selectStageTab, onStepKeydown,
    syncActiveTabFromQuery, fallbackStageFromHint,
    rawOpen, closeRaw, rawJsonFull, rawJsonLength, copyRawJson,
    materialView, closeMaterialView, openMaterialView, retryMaterialView, openPathMaterial
  }
}

export type WorkspaceNav = ReturnType<typeof useWorkspaceNav>
