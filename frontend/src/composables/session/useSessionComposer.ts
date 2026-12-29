/**
 * 会话编排域（从 SessionCockpit.vue 拆出）：会话仿真配置保存、统一动作入口 act()
 * （自动运行 / 终止 / 重跑）与动作后的落点跳转。消费工作区实例，保证状态与动作单实例。
 */
import { askConfirm } from '@/views/admin/useConfirm'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { errMsg } from '@/views/admin/live'
import { VS_CONTROL_DEFS } from '@/views/admin/vlab-controls'
import { openSubPage, subPage } from '@/views/admin/store'
import { FRICTION_LABEL, type SessionWorkspace } from './useSessionWorkspace'

export function useSessionComposer(ws: SessionWorkspace) {
  const {
    sessionId, busy, isBlackbox,
    autopilotRunning, autopilotQueued,
    blackboxTraceCount, refresh, selectStageTab, frictionBudget, frictionSaving,
    simModel, simModelSaving, learnAutoTurnCap, pollingActive, startPolling
  } = ws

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

  /* 控制动作：自动运行 / 终止 / 重跑等活跃动作统一入口 */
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
      /* 终止会话：确认文案统一来自 vlab-controls（stop），防语义漂移 */
      if (kind === 'stop') {
        const c = VS_CONTROL_DEFS.stop
        if (!c.confirm) return
        const ok = await askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText })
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
      switch (kind) {
        case 'autopilotStart': {
          const resp = await adminVirtualLearnersApi.autopilotStart(id, { maxTurns: clampLearnAutoTurnCap() })
          if (!pollingActive.value) startPolling()
          const payload = (resp as { data?: { data?: { queued?: boolean; position?: number } } })?.data?.data
          if (payload?.queued) {
            toast.info(`运行名额已满，已排队（第 ${payload.position ?? 1} 位），有空位会自动启动`)
          } else {
            toast.success('已开始运行：后台按 目标 → 路径 → 课堂 推进，可随时暂停或终止')
          }
          break
        }
        case 'autopilotStop':
          await adminVirtualLearnersApi.autopilotStop(id)
          toast.info('已请求暂停：当前回合一结束就停住，可随时继续')
          break
        case 'stop':
          await adminVirtualLearnersApi.terminateVirtualSessions({ sessionIds: [id], dryRun: false })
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
      // 操作闭环：终止会话成功后跳到学习分页（其余活跃动作不跳转）
      if (!isBlackbox.value && kind === 'stop') selectStageTab('learning')
    } catch (e) {
      const message = `执行失败：${errMsg(e)}`
      await refresh()
      toast.error(message)
    } finally {
      busy.value = false
    }
  }

  return {
    clampLearnAutoTurnCap, saveFriction, saveModel, act
  }
}

export type SessionComposer = ReturnType<typeof useSessionComposer>
