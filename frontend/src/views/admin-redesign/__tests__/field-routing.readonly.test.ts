/**
 * 字段路由页收口（2026-11-29 用户走查）：
 * - 角色图例不再重复筛选下拉，也不再把正文撑宽；角色解释留在行内 badge 的 title。
 * - 编排文件弹窗以 YAML 为主体：宽高放大、值域速查默认折叠、只读部署直接说明原因。
 * - 字段详情抽屉底栏常态只留「取消 + 保存修改」；「放弃修改」只在有改动时出现。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (file: string) => readFileSync(resolve(__dirname, '..', file), 'utf8')

describe('字段路由 / 编排弹窗收口', () => {
  it('角色图例行退役，行内角色徽章仍带完整 title', () => {
    const src = read('FieldRoutingTable.vue')
    expect(src).not.toContain('frt__legend')
    expect(src).toContain(':title="`${roleMetaOf(row.fieldId)!.label}（${roleMetaOf(row.fieldId)!.id}） · ${roleMetaOf(row.fieldId)!.hint}`"')
  })

  it('可见性徽章不再被 flex 撑到行尾', () => {
    const src = read('FieldRoutingTable.vue')
    expect(src).not.toContain('frt__itemspacer')
  })

  it('编排弹窗：值域速查折叠 + 编辑区可只读 + 只读时禁保存', () => {
    const src = read('FieldRoutingTable.vue')
    expect(src).toContain('<details class="note note--info frt__orch-quick">')
    expect(src).toContain(':readonly="orchReadOnly"')
    expect(src).toContain('orchSaving || orchSyncing || orchPruning || orchReadOnly')
    expect(src).toContain('当前部署的编排文件目录是只读的')
    expect(src).toContain('width: min(1100px, 96vw)')
    expect(src).toContain('height: min(90vh, 960px)')
  })

  it('字段详情抽屉：取消 + 脏时才出现的放弃修改', () => {
    const src = read('DataFlowGraph.vue')
    expect(src).toContain('@click="selected = null">取消</button>')
    expect(src).toContain('v-if="dirty" type="button" class="mk-btn"')
    expect(src).toContain('!selected.locked && activeWritable')
    expect(src).toContain('当前部署的编排文件目录只读')
  })
})
