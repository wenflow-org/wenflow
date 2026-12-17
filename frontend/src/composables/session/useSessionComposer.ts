/**
 * 会话编排域（从 SessionCockpit.vue 拆出，职责边界）：
 * 阶段操作可用性（disabled / title 文案单源）、会话仿真配置保存、统一动作入口 act()（按阶段路由到各端点）
 * 与动作后的落点跳转。消费工作区实例，保证状态与动作单实例。
 */
import { computed } from 'vue'
import { askConfirm } from '@/views/admin/useConfirm'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { errMsg } from '@/views/admin/live'
import { firstText } from '@/views/admin/cockpitFormat'
import { VS_CONTROL_DEFS } from '@/views/admin/vlab-controls'
import { openSubPage, subPage } from '@/views/admin/store'
import { stageFlow, type StageKey } from '@/views/admin/cockpitStages'
import {
  FRICTION_LABEL, BLACKBOX_CONTROL_BLOCK, TERMINAL_STEP_BLOCK, PATH_NOT_READY_TITLE,
  type SessionWorkspace
} from './useSessionWorkspace'

export function useSessionComposer(ws: SessionWorkspace) {
  const {
    session, sessionId, busy, isBlackbox, isTerminal, isFailedTerminal, currentStage,
    goalConverged, hasPath, learningActive, pathStartable, learningBlockedReason,
    hasRunnablePathTask, wrapupAvailable, wrapupTaskSettled, hasWrapup, hasLearnHistoryOrProgress,
    pathGeneratedOrReady, pathReviewAccepted, pathReviewStatus, pathReviewDecision, pathReview,
    pathGenerationFailed, pathGenerationInProgress, autopilotRunning, autopilotQueued,
    blackboxTraceCount, refresh, selectStageTab, frictionBudget, frictionSaving,
    simModel, simModelSaving, learnAutoTurnCap, pollingActive, startPolling
  } = ws

  const assistedControlBlockReason = computed(() => {
    if (!session.value) return '会话仍在加载'
    if (busy.value) return '操作执行中'
    if (isBlackbox.value) return BLACKBOX_CONTROL_BLOCK
    if (isFailedTerminal.value) return '会话已失败或终止，请保留现场记录'
    if (isTerminal.value) return '会话已完成'
    return ''
  })
  const stepDisabled = computed(() => !session.value || busy.value || isTerminal.value)
  const stepTitle = computed(() => {
    if (!session.value) return '会话仍在加载'
    if (busy.value) return '操作执行中'
    if (isTerminal.value) return TERMINAL_STEP_BLOCK
    return isBlackbox.value ? '执行一条黑盒实验轨迹' : '推进一步：当前阶段前进一轮（目标阶段对话一轮，教学阶段课堂对话一轮），结果即时可见'
  })
  const autoDisabled = computed(() => !session.value || busy.value || isTerminal.value || isBlackbox.value)
  const autoTitle = computed(() => {
    if (!session.value) return '会话仍在加载'
    if (busy.value) return '操作执行中'
    if (isBlackbox.value) return '黑盒模式仅支持单步推进'
    if (isTerminal.value) return TERMINAL_STEP_BLOCK
    return '自动推进当前阶段，直到完成或到达回合上限（目标阶段推进完自动转入路径，教学阶段跑完当前课）'
  })

  /* 分页内的阶段操作：除通用禁用外，还要求后端 currentStage 匹配，防止在错误阶段误推 */
  function stageMismatchTitle(stage: StageKey, action: string) {
    return currentStage.value !== stage
      ? `当前阶段是「${ws.stageLabel(currentStage.value)}」，请先进入对应分页再${action}`
      : ''
  }
  const goalStepDisabled = computed(() => stepDisabled.value || currentStage.value !== 'goal')
  const goalStepTitle = computed(() => stageMismatchTitle('goal', '推进目标') || stepTitle.value)
  const goalAutoDisabled = computed(() => autoDisabled.value || currentStage.value !== 'goal')
  const goalAutoTitle = computed(() => stageMismatchTitle('goal', '自动推进目标') || autoTitle.value)
  const learnStepDisabled = computed(() => stepDisabled.value || currentStage.value !== 'learning')
  const learnStepTitle = computed(() => stageMismatchTitle('learning', '推进教学') || stepTitle.value)
  const learnAutoDisabled = computed(() => autoDisabled.value || currentStage.value !== 'learning')
  const learnAutoTitle = computed(() => stageMismatchTitle('learning', '自动推进对话直至本课完成') || autoTitle.value)
  const advancePathDisabled = computed(() =>
    !!assistedControlBlockReason.value || !goalConverged.value || hasPath.value
  )
  const advancePathTitle = computed(() => {
    if (assistedControlBlockReason.value) return assistedControlBlockReason.value
    if (!goalConverged.value) return '目标对话尚未确认，不能生成路径'
    if (hasPath.value) return '已有路径，不能重复生成'
    return '根据已确认的目标生成路径'
  })
  /* 评审后的两个人工动作：接受（仅 decision=accept）或按意见重规划（decision=modify/reject） */
  const reviewMatchesCurrentPath = computed(() =>
    !!ws.pathId.value && firstText(pathReview.value.reviewedPathId) === ws.pathId.value
  )
  const reviewAwaitingDecision = computed(() => pathReviewStatus.value === 'pending' && reviewMatchesCurrentPath.value)
  const reviewPathDisabled = computed(() =>
    !!assistedControlBlockReason.value || !pathGeneratedOrReady.value || pathReviewAccepted.value || reviewAwaitingDecision.value
  )
  const reviewPathTitle = computed(() => {
    if (assistedControlBlockReason.value) return assistedControlBlockReason.value
    if (pathReviewAccepted.value) return '当前路径已通过评审'
    if (reviewAwaitingDecision.value) return '已有评审结论待处理：接受或按意见重规划'
    if (pathGenerationFailed.value) return '路径生成失败，请重新生成路径'
    if (pathGenerationInProgress.value) return '路径正在生成或补全课程'
    if (!pathGeneratedOrReady.value) return '请先生成并等待路径就绪'
    return '以虚拟学习者视角评审当前路径'
  })
  /* 评审是独立质量旁路，不得成为 Learn 闸门：
     decision=accept → 确认接受；decision=modify/reject → 仍提供「强制接受当前 Path」逃生口，
     避免评审把下一步学习堵死（也可点「按意见重规划」继续修正）。 */
  const acceptPathVisible = computed(() => reviewAwaitingDecision.value)
  const acceptPathDisabled = computed(() => !!assistedControlBlockReason.value)
  const acceptPathTitle = computed(() => {
    if (assistedControlBlockReason.value) return assistedControlBlockReason.value
    return pathReviewDecision.value === 'accept'
      ? '确认接受评审结论。之后仍需手动启动教学'
      : '强制接受当前路径（评审不通过也可启动教学）。之后仍需手动启动教学'
  })
  const replanPathVisible = computed(() =>
    reviewAwaitingDecision.value && ['modify', 'reject'].includes(pathReviewDecision.value)
  )
  const replanPathDisabled = computed(() => !!assistedControlBlockReason.value)
  const replanPathTitle = computed(() =>
    assistedControlBlockReason.value || '根据评审意见重新生成路径方案，完成后需再次评审'
  )
  const startLearningDisabled = computed(() =>
    !!assistedControlBlockReason.value || !pathStartable.value || learningActive.value
  )
  const startLearningTitle = computed(() => {
    if (assistedControlBlockReason.value) return assistedControlBlockReason.value
    if (learningActive.value) return '教学已在进行中'
    if (!pathStartable.value) return learningBlockedReason.value || PATH_NOT_READY_TITLE
    return '启动教学：从第一个可运行课程开始（评审不是前置条件，可直接启动）'
  })
  const wrapupDisabled = computed(() => {
    if (!session.value || busy.value || isBlackbox.value || isFailedTerminal.value) return true
    return !wrapupAvailable.value
  })
  const wrapupTitle = computed(() => {
    if (!session.value) return '会话仍在加载'
    if (busy.value) return '操作执行中'
    if (isBlackbox.value) return BLACKBOX_CONTROL_BLOCK
    if (isFailedTerminal.value) return '会话已失败或终止，不能生成学习总结'
    if (hasWrapup.value) return '学习总结已生成'
    if (!wrapupAvailable.value && !wrapupTaskSettled.value && learningActive.value) return '课堂总结在当前课程完成后才会生成'
    if (!wrapupAvailable.value) return '请先启动教学并产生消息或学习进度'
    return '根据当前教学记录生成总结'
  })
  const resetPathDisabled = computed(() =>
    !!assistedControlBlockReason.value || !hasPath.value || hasLearnHistoryOrProgress.value
  )
  const resetPathTitle = computed(() => {
    if (hasLearnHistoryOrProgress.value) return '已有教学历史或进度，为保留历史不能重建路径'
    if (assistedControlBlockReason.value) return assistedControlBlockReason.value
    if (!hasPath.value) return '尚无路径可重建'
    return '删除当前路径并重新生成'
  })
  const resetLearningBlockReason = computed(() => {
    if (!session.value) return '会话仍在加载'
    if (busy.value) return '操作执行中'
    if (isBlackbox.value) return BLACKBOX_CONTROL_BLOCK
    if (isTerminal.value && !isFailedTerminal.value) return '会话已结束，不能重启教学'
    return ''
  })
  const canRestartFromFailedLearn = computed(() => isFailedTerminal.value && hasRunnablePathTask.value)
  const resetLearningDisabled = computed(() =>
    !!resetLearningBlockReason.value
    || !(pathStartable.value || canRestartFromFailedLearn.value)
    || !hasRunnablePathTask.value
  )
  const resetLearningTitle = computed(() => {
    if (resetLearningBlockReason.value) return resetLearningBlockReason.value
    if (!pathStartable.value && !canRestartFromFailedLearn.value) return learningBlockedReason.value || PATH_NOT_READY_TITLE
    if (!hasRunnablePathTask.value) return '路径中没有可重启的学习任务'
    return isFailedTerminal.value ? '从当前可运行任务恢复失败的教学' : '从可运行的任务重新启动教学，无需等待评审'
  })

  function clampLearnAutoTurnCap(): number {
    const n = Math.round(Number(learnAutoTurnCap.value))
    if (!Number.isFinite(n)) return 40
    return Math.min(100, Math.max(1, n))
  }

  async function saveFriction() {
    if (!sessionId.value || isBlackbox.value || busy.value || frictionSaving.value) return
    frictionSaving.value = true
    const previous = frictionBudget.value
    try {
      await adminVirtualLearnersApi.updateSessionSimulationConfig(sessionId.value, {
        frictionBudget: frictionBudget.value
      })
      toast.success(`对抗度已更新：${FRICTION_LABEL[frictionBudget.value] || frictionBudget.value}`)
    } catch (e) {
      frictionBudget.value = previous
      toast.error(`更新失败：${errMsg(e)}`)
    } finally {
      frictionSaving.value = false
    }
  }

  async function saveModel() {
    if (!sessionId.value || isBlackbox.value || busy.value || simModelSaving.value) return
    simModelSaving.value = true
    const previous = simModel.value
    try {
      await adminVirtualLearnersApi.updateSessionSimulationConfig(sessionId.value, {
        model: simModel.value || null
      })
      toast.success(simModel.value ? `模型已更新：${simModel.value}` : '已恢复默认模型')
    } catch (e) {
      simModel.value = previous
      toast.error(`更新失败：${errMsg(e)}`)
    } finally {
      simModelSaving.value = false
    }
  }

  /* 控制动作：按阶段路由（learning 走 learning-step / auto-learning） */
  async function act(kind: string) {
    if (busy.value) return
    busy.value = true
    try {
      /* 终止黑盒实验：不可撤销，先二次确认（确认框弹出期间按钮保持禁用） */
      if (kind === 'abandon') {
        const ok = await askConfirm({
          title: '终止黑盒实验',
          message: '确认终止当前黑盒实验？\n实验将被标记为已终止，公开轨迹与评估保留，该操作不可撤销。',
          confirmText: '终止实验'
        })
        if (!ok) return
      }
      /* 按原输入重跑：会新建一个会话并重新消耗 AI 调用（2026-10-19 运营走查：全页唯一
         「重复创建 + 烧调用」却没有确认的破坏性动作，其余同类动作都有确认） */
      if (kind === 'rerun') {
        const ok = await askConfirm({
          title: '按原输入重跑',
          message: '将用原输入新建一个会话并重跑一遍，会消耗新的 AI 调用。\n当前会话与它的记录保留，不会被覆盖。',
          confirmText: '重跑'
        })
        if (!ok) return
      }
      /* 重开学习/结束学习：确认文案统一来自 vlab-controls（retry/stop），防语义漂移 */
      if (kind === 'resetLearn' || kind === 'stop') {
        const c = VS_CONTROL_DEFS[kind === 'resetLearn' ? 'retry' : 'stop']
        if (!c.confirm) return
        const ok = await askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText })
        if (!ok) return
      }
      /* 重建路径/按评审意见重规划：都会替换现有 Path 方案（覆盖型操作），必须确认 */
      if (kind === 'resetPath') {
        const ok = await askConfirm({
          title: '重建学习路径',
          message: '将删除当前路径方案并重新生成（目标上下文保留）。\n已有教学历史或进度时会拒绝执行。',
          confirmText: '重建路径',
          danger: false
        })
        if (!ok) return
      }
      if (kind === 'replanPath') {
        const ok = await askConfirm({
          title: '按评审意见重规划',
          message: '将按当前评审意见重新规划路径方案，替换现有方案（目标上下文保留）。',
          confirmText: '重新规划',
          danger: false
        })
        if (!ok) return
      }
      /* D9（2026-10-22 拍板 A）：自动运行会一直跑到路径完成或触发成本护栏，
         单会话可能持续消耗大量 AI 调用；启动前先把终点、回合上限与预算口径说清。 */
      if (kind === 'autopilotStart') {
        const ok = await askConfirm({
          title: '启动自动运行',
          message: `将以「路径全部完成」为终点持续运行，不会逐课停下等你确认。\n每课回合上限 ${clampLearnAutoTurnCap()}。会话配置了成本护栏时达到上限会自动停止，未配置则可能持续产生较多 AI 调用。\n运行期间可随时停止，学习进度与对话保留。`,
          confirmText: '启动自动运行',
          danger: false
        })
        if (!ok) return
      }
      const id = sessionId.value
      const stage = currentStage.value
      switch (kind) {
        case 'step':
          // 黑盒模式无 step 入口（仅 abandon/referee/rerun），此分支只服务辅助模式
          if (stage === 'learning') {
            await adminVirtualLearnersApi.virtualSessionLearningStep(id)
          } else {
            await adminVirtualLearnersApi.virtualSessionStep(id)
          }
          break
        case 'auto':
          if (stage === 'learning') {
            await adminVirtualLearnersApi.virtualSessionAutoLearning(id, { maxMilestones: 1, maxTurns: clampLearnAutoTurnCap() })
          } else {
            await adminVirtualLearnersApi.virtualSessionAuto(id, { maxRounds: 10 })
          }
          break
        case 'autopilotStart': {
          const resp = await adminVirtualLearnersApi.autopilotStart(id, { maxTurns: clampLearnAutoTurnCap() })
          // 从暂停/未运行拉起后，若轮询此前因终态或停止而停了，这里要重新拉起（座舱心跳靠它）
          if (!pollingActive.value) startPolling()
          const payload = (resp as { data?: { data?: { queued?: boolean; position?: number } } })?.data?.data
          if (payload?.queued) {
            toast.info(`运行名额已满，已排队（第 ${payload.position ?? 1} 位），有空位会自动启动`)
          } else if (isBlackbox.value) {
            toast.success('已开始运行：后台按 目标 → 路径 → 课堂 推进，可随时暂停或终止')
          } else {
            toast.info('全自动模式已启动：将以最终目标（路径全部完成）为终点持续运行，每课推进轮数按「每课回合上限」设置')
          }
          break
        }
        case 'autopilotStop':
          await adminVirtualLearnersApi.autopilotStop(id)
          toast.info(isBlackbox.value ? '已请求暂停：当前回合一结束就停住，可随时继续' : '已请求停止全自动')
          break
        case 'advancePath':
          await adminVirtualLearnersApi.virtualSessionAdvancePath(id)
          break
        case 'reviewPath':
          await adminVirtualLearnersApi.reviewVirtualSessionPath(id)
          break
        case 'acceptPath':
          await adminVirtualLearnersApi.acceptVirtualSessionPath(id, {
            force: pathReviewDecision.value !== 'accept',
          })
          break
        case 'replanPath':
          await adminVirtualLearnersApi.replanVirtualSessionPath(id)
          break
        case 'startLearning':
          await adminVirtualLearnersApi.startVirtualLearning(id)
          break
        case 'wrapup':
          await adminVirtualLearnersApi.virtualSessionWrapup(id)
          break
        case 'stop':
          await adminVirtualLearnersApi.stopVirtualLearning(id)
          break
        case 'resetPath':
          await adminVirtualLearnersApi.restartVirtualSessionPath(id)
          break
        case 'resetLearn':
          await adminVirtualLearnersApi.restartVirtualLearning(id)
          break
        case 'abandon':
          /* 2026-12-12 走查：自动运行单步 2–5 分钟，终止请求会排在当前步之后；
             途中轨迹继续前移，旧契约按 expectedTraceCount 直接 409，运营点了「终止实验」
             却什么都没发生。先请求暂停，让主循环在当前步结束时收口，再发终止。 */
          if (autopilotRunning.value || autopilotQueued.value) {
            try {
              await adminVirtualLearnersApi.autopilotStop(id)
            } catch {
              /* 暂停失败不阻塞终止：后端对 abandon 已放行轨迹前移 */
            }
          }
          await adminVirtualLearnersApi.executeBlackboxVirtualAction(
            id,
            { type: 'abandon', reason: 'operator_abandon' },
            blackboxTraceCount.value
          )
          break
        // 评审动作已随裁判独立面移除（2026-09-27）：/api/admin/session-audits
        case 'rerun': {
          const res = await adminVirtualLearnersApi.rerunBlackboxVirtualSession(id)
          const d = res.data?.data ?? res.data ?? {}
          const newId = String(d.id || d.sessionId || '')
          if (!newId) {
            toast.info('已按原输入重跑，但未返回新会话 ID。已刷新当前会话')
            await refresh()
            return
          }
          toast.info('已按原输入重跑，正在打开新会话')
          openSubPage('session', newId, subPage.value?.from ? { from: subPage.value.from } : undefined)
          return
        }
      }
      // autopilotStart/Stop 分支已弹过专属 toast（排队/启动/停止语义），
      // 再统一弹「指令已执行」会一次点击两条（rerun 走 early return 不经过这里）
      if (kind !== 'autopilotStart' && kind !== 'autopilotStop') toast.success('指令已执行')
      await refresh()
      // 操作闭环：成功后跳到结果所在分页；推进类操作跟随新的当前阶段
      if (!isBlackbox.value) {
        const tabAfterAction: Record<string, StageKey> = {
          advancePath: 'path',
          reviewPath: 'path',
          acceptPath: 'path',
          replanPath: 'path',
          resetPath: 'path',
          startLearning: 'learning',
          resetLearn: 'learning',
          stop: 'learning',
          wrapup: 'wrapup'
        }
        const target = tabAfterAction[kind]
        if (target) {
          selectStageTab(target)
        } else if (['step', 'auto'].includes(kind)) {
          const next = currentStage.value
          if ((stageFlow as readonly string[]).includes(next)) selectStageTab(next as StageKey)
        }
      }
    } catch (e) {
      const message = `执行失败：${errMsg(e)}`
      await refresh()
      toast.error(message)
    } finally {
      busy.value = false
    }
  }

  return {
    assistedControlBlockReason, stepDisabled, stepTitle, autoDisabled, autoTitle,
    goalStepDisabled, goalStepTitle, goalAutoDisabled, goalAutoTitle,
    learnStepDisabled, learnStepTitle, learnAutoDisabled, learnAutoTitle,
    advancePathDisabled, advancePathTitle,
    reviewPathDisabled, reviewPathTitle, acceptPathVisible, acceptPathDisabled, acceptPathTitle,
    replanPathVisible, replanPathDisabled, replanPathTitle,
    startLearningDisabled, startLearningTitle, wrapupDisabled, wrapupTitle,
    resetPathDisabled, resetPathTitle, resetLearningDisabled, resetLearningTitle,
    clampLearnAutoTurnCap, saveFriction, saveModel, act
  }
}

export type SessionComposer = ReturnType<typeof useSessionComposer>
