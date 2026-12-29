/**
 * D1-P2-03 回归：assisted 时代已无消费者的实验旋钮与手动动作分支已清理。
 *
 * 单轨 blackbox-api 收口后，experimentArm/extensionProbe/advisoryResponse 在 blackbox runner 中
 * 没有任何读取点；保留前端保存入口只会让运营看到「已保存」却毫无效果。
 * reviewPath/acceptPath/replanPath 的后端端点已删除，前端只弹「已退役」toast 的按钮一并移除。
 * 注意：learnAutoTurnCap 仍用于 autopilotStart.maxTurns，不能误删。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '../../..') // frontend/src
const read = (rel: string) => readFileSync(resolve(SRC, rel), 'utf8')

describe('D1-P2-03：assisted 时代死旋钮/死分支已清理', () => {
  it('三个无消费者的 simulationConfig 旋钮不再出现在前端保存/展示/模型层', () => {
    for (const rel of [
      'composables/session/workspace/useWorkspaceLoad.ts',
      'composables/session/useSessionWorkspace.ts',
      'views/admin/SessionCockpit.vue',
      'views/admin/session-cockpit/SessionSidebar.vue',
      'views/admin/session-cockpit/RunStatusPanel.vue',
    ]) {
      expect(read(rel), rel).not.toMatch(/experimentArm|extensionProbe|advisoryResponse|saveSimFlags|simFlagsSaving/)
    }
  })

  it('评审/接受/按意见重规划的手动动作与按钮已移除', () => {
    const composer = read('composables/session/useSessionComposer.ts')
    expect(composer).not.toMatch(/reviewPath|acceptPath|replanPath/)
    const sidebar = read('views/admin/session-cockpit/SessionSidebar.vue')
    expect(sidebar).not.toMatch(/reviewPathDisabled|acceptPathVisible|replanPathVisible|act\('reviewPath'\)|act\('acceptPath'\)|act\('replanPath'\)/)
  })

  it('RunStatusPanel 不再暴露实验设置保存事件与选项', () => {
    const panel = read('views/admin/session-cockpit/RunStatusPanel.vue')
    expect(panel).not.toMatch(/saveFlags|ARM_OPTIONS|ADV_OPTIONS|实验臂|延伸探针|建议处置|保存实验设置/)
  })

  it('learnAutoTurnCap 保留并仍用于 autopilotStart.maxTurns', () => {
    const composer = read('composables/session/useSessionComposer.ts')
    expect(composer).toMatch(/clampLearnAutoTurnCap/)
    expect(composer).toMatch(/autopilotStart\(id, \{ maxTurns: clampLearnAutoTurnCap\(\) \}\)/)
    expect(read('composables/session/workspace/useWorkspaceLoad.ts')).toMatch(/learnAutoTurnCap/)
  })
})
