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

  it('组内分页下线：字段路由改为紧凑表行（字段/角色/类型/流向/说明）', () => {
    const src = read('FieldRoutingTable.vue')
    expect(src).not.toContain('AGENT_PAGE_SIZE')
    expect(src).not.toContain('<Pagination')
    expect(src).toContain('frt__table')
    expect(src).toContain('<th scope="col">流向</th>')
  })

  it('编排弹窗：只读源码预览 + 复制路径/契约片段（不再有保存与维护动作）', () => {
    const src = read('FieldRoutingTable.vue')
    expect(src).toContain('<details class="note note--info frt__orch-quick">')
    expect(src).toContain('复制路径')
    expect(src).toContain('复制契约片段')
    expect(src).toContain('文件内容（只读）')
    expect(src).not.toContain('保存并编译文件')
    expect(src).not.toContain('维护操作')
    expect(src).not.toContain('frt__orch-textarea')
    expect(src).toContain('width: min(1100px, 96vw)')
    expect(src).toContain('height: min(90vh, 960px)')
  })

  /* 2026-12-05：Skill 详情「在字段流转中查看全部 N 项 →」带 ?routingSkill=skill:<id> 跳进来，
     落地要真的收窄到该 Skill。检索范围此前不含 agentId，按 Skill 搜必然 0 命中。 */
  it('字段路由表：按产出 Agent（skill:<id>）可收窄，且接受 ?routingSkill= 预填', () => {
    const src = read('FieldRoutingTable.vue')
    expect(src).toContain('focusSkill')
    expect(src).toContain('function applyFocusSkill()')
    // 命中判据覆盖 agentId
    const matchesBlock = src.slice(src.indexOf('function matches('), src.indexOf('function filteredOf('))
    expect(matchesBlock).toContain('r.agentId')
  })

  it('字段详情抽屉：只读检视 + 复制字段定位（不再有行级编辑表单）', () => {
    const src = read('DataFlowGraph.vue')
    expect(src).toContain('复制字段定位（供 AI 修改）')
    expect(src).toContain('@click="selected = null">关闭</button>')
    expect(src).not.toContain('保存即生效')
    expect(src).not.toContain('行级编辑')
    expect(src).not.toContain('保存修改')
  })
})
