/**
 * R14：方案确认弹窗大纲阶段前缀（前缀 + 描述两档字重）。
 * 走查发现第 4 项没写冒号就丢了加粗前缀——所有常见前缀写法都要一致识别，
 * 完全无前缀时由 GoalProposalPanel 用「阶段 N：」序号兜底。
 */
import { describe, expect, it } from 'vitest'
import { stageHead, stageTail } from '../goalProposal'

describe('goalProposal 阶段前缀拆分（R14）', () => {
  it('冒号前缀（全角/半角）照旧：前缀含冒号，描述归 tail', () => {
    expect(stageHead('古希腊：从自然本原到苏格拉底的问题转向')).toBe('古希腊：')
    expect(stageTail('古希腊：从自然本原到苏格拉底的问题转向')).toBe('从自然本原到苏格拉底的问题转向')
    expect(stageHead('阶段1: 打基础')).toBe('阶段1:')
  })

  it('无冒号的常见前缀写法同样加粗（破折号 / 竖线 / 中点 / 枚举 / 第 N 阶段）', () => {
    expect(stageHead('19—20世纪 — 尼采与存在主义')).toBe('19—20世纪 — ')
    expect(stageTail('19—20世纪 — 尼采与存在主义')).toBe('尼采与存在主义')
    expect(stageHead('基础篇｜概念地图')).toBe('基础篇｜')
    expect(stageHead('打基础 · 概念地图')).toBe('打基础 · ')
    expect(stageHead('一、认识贝叶斯更新')).toBe('一、')
    expect(stageTail('一、认识贝叶斯更新')).toBe('认识贝叶斯更新')
    expect(stageHead('第4阶段 收尾与迁移')).toBe('第4阶段 ')
    expect(stageHead('Stage 4: 迁移')).toBe('Stage 4:')
  })

  it('第 4 项与前三项前缀形式不同也不掉队（引号内正文的冒号不抢先）', () => {
    const stages = ['一、认识问题', '二、拆解条件', '三、动手验证', '第4阶段 收尾与迁移']
    const heads = stages.map(stageHead)
    expect(heads.every((h) => h.length > 0)).toBe(true)
    expect(heads[3]).toBe('第4阶段 ')
  })

  it('完全没有前缀的句子：head 为空，由面板序号兜底；tail 保留整句', () => {
    const s = '用贝叶斯更新拆解基础比率忽视等直觉偏差并给出校正判断'
    expect(stageHead(s)).toBe('')
    expect(stageTail(s)).toBe(s)
  })
})
