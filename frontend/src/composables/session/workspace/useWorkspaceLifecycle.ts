/**
 * 会话工作区 · 生命周期动作域（从 useSessionWorkspace 拆出）：
 * 暂停 / 恢复 / 终止 / 重试 / 删除，以及顶栏操作按钮从 vlab-controls 模型派生与统一确认入口。
 * 只执行动作，不持有会话状态；刷新与轮询由加载域注入。
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import { askConfirm } from '@/views/admin/useConfirm'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { errMsg } from '@/views/admin/live'
import { vlabControlsFor, type VsControlDef, type VsControlKey, type VsLifecycleState } from '@/views/admin/vlab-controls'
import type { AutopilotState } from './useWorkspaceBlackbox'

export function useWorkspaceLifecycle(deps: {
  session: Ref<Record<string, unknown> | null>
  sessionId: ComputedRef<string>
  busy: Ref<boolean>
  isRealMode: ComputedRef<boolean>
  isBlackbox: ComputedRef<boolean>
  isPaused: ComputedRef<boolean>
  isTerminal: ComputedRef<boolean>
  runLifecycleState: ComputedRef<VsLifecycleState>
  autopilot: ComputedRef<AutopilotState>
  refresh: () => Promise<void>
  pollingActive: Ref<boolean>
  startPolling: () => void
  goBack: () => void
}) {
  const {
    session, sessionId, busy, isRealMode, isBlackbox, isPaused, isTerminal,
    runLifecycleState, autopilot, refresh, pollingActive, startPolling, goBack
  } = deps

  /* 会话状态控制（单轨 blackbox-api）：暂停/继续/终止统一走 autopilot 与 terminate */
  async function pauseSession() {
    if (busy.value || !sessionId.value) return
    busy.value = true
    try {
      await adminVirtualLearnersApi.autopilotStop(sessionId.value)
      toast.success('已请求暂停：当前回合结束后生效')
      void refresh()
    } catch (e) {
      toast.error(`暂停失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }
  async function resumeSession() {
    if (busy.value || !sessionId.value) return
    busy.value = true
    try {
      await adminVirtualLearnersApi.autopilotStart(sessionId.value, { target: 'final' })
      toast.success('已恢复自动运行')
      if (!pollingActive.value && !isTerminal.value) startPolling()
      void refresh()
    } catch (e) {
      toast.error(`恢复失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }
  async function terminateSession() {
    if (busy.value || !sessionId.value) return
    /* 会话级终止（2026-12-10 启停走查）：此前调 stop-learning，那是「教学阶段紧急停止」，
       在 goal/path 阶段只写 manualStop、会话仍是 running；顶栏于是同时出现
       「重试/终止/删除」与「自动驾驶」。改用批量终止同一端点（dryRun=false 落地），
       标记 abandoned 并撤销租约，与确认文案「终止后不可恢复」一致。 */
    busy.value = true
    try {
      await adminVirtualLearnersApi.terminateVirtualSessions({
        sessionIds: [sessionId.value],
        dryRun: false
      })
      toast.success('已终止会话')
      void refresh()
    } catch (e) {
      toast.error(`终止失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }
  async function restartLearning() {
    if (busy.value || !sessionId.value) return
    busy.value = true
    try {
      await adminVirtualLearnersApi.autopilotStart(sessionId.value, { target: 'final' })
      toast.success('已继续自动运行')
      if (!pollingActive.value && !isTerminal.value) startPolling()
      void refresh()
    } catch (e) {
      toast.error(`继续运行失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }

  /* ===== 生命周期控制（统一模型 vlab-controls）：顶栏操作按钮由状态机派生 =====
     2026-10-19 运营走查：本计算原先自己写了一份（只看 status + isPaused），比下面
     runLifecycleState 少两个分支——紧急停止的会话顶栏仍给「暂停」，自动驾驶已停的会话顶栏
     仍给「停止自动驾驶」，与同屏状态徽章/运行状态卡打架。改为消费同一派生（vlab-controls 单源）。
     未加载时不给动作（原行为）：不猜状态。 */
  const lifeStateCockpit = computed<VsLifecycleState>(() => {
    if (!session.value) return 'idle'
    return runLifecycleState.value
  })
  const lifeHandlersCockpit: Partial<Record<VsControlKey, () => void>> = {
    pause: pauseSession,
    resume: resumeSession,
    stop: terminateSession,
    retry: restartLearning,
    delete: () => { void removeSession() }
  }
  const lifeControlsCockpit = computed(() =>
    vlabControlsFor(lifeStateCockpit.value, {
      stage: typeof session.value?.currentStage === 'string' ? session.value.currentStage : undefined
    }).filter((c) => lifeHandlersCockpit[c.key])
      /* 2026-12-04：黑盒会话的「终止」收口到操作栏（与暂停/继续同排），hero 不再重复给一颗
         红钮——此前同一屏两颗「终止」，且实验早已终态时两颗都还亮着。 */
      .filter((c) => !(isBlackbox.value && (c.key === 'stop' || c.key === 'pause' || c.key === 'resume')))
      /* 2026-10-31 五轮评审 P7：自动驾驶停机（会话未冻结）时，hero「继续」与操作栏主钮
         「自动驾驶」是同一件事的两个入口——只留操作栏那个；teaching 冻结暂停不受影响 */
      .filter((c) => !(c.key === 'resume' && (autopilot.value.status || '') === 'stopped' && !isPaused.value))
  )
  /** hero 动作分区：危险动作（删除/终止）单独成组，和只读出口之间加一条分隔线 */
  const lifeControlsNormal = computed(() => lifeControlsCockpit.value.filter((c) => c.tone !== 'danger'))
  const lifeControlsDanger = computed(() => lifeControlsCockpit.value.filter((c) => c.tone === 'danger'))

  /** 统一操作入口：需确认的操作（stop/retry）先过模型文案确认，再执行 */
  function runCockpitAction(c: VsControlDef) {
    const fn = lifeHandlersCockpit[c.key]
    if (!fn) return
    if (c.confirm) {
      void askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText }).then((ok) => {
        if (ok) fn()
      })
      return
    }
    fn()
  }

  async function removeSession() {
    if (isRealMode.value) return
    // 确认由统一模型执行（vlab-controls delete.confirm；删除仅终态可触发），此处只执行动作
    try {
      await adminVirtualLearnersApi.deleteVirtualSession(sessionId.value)
      goBack()
    } catch (e) {
      toast.error(`删除失败：${errMsg(e)}`)
    }
  }

  return {
    lifeStateCockpit, lifeControlsNormal, lifeControlsDanger, runCockpitAction,
    pauseSession, resumeSession, terminateSession, restartLearning, removeSession
  }
}

export type WorkspaceLifecycle = ReturnType<typeof useWorkspaceLifecycle>
