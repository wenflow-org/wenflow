/**
 * OPS-04 / OPS-05 回归（2027-01-01 B 端审查）：
 * 1. 全量降级枚举本地化：MODEL_BOARD_REFERENCE_MISMATCH 不再直出英文原码；
 * 2. 同类别不同来源的两行不再同文（保留来源短名），且原始 source/category 仍可回查（原串不被改）；
 * 3. 未知枚举回落原码、非 `来源/类别 × 次数` 形态的说明行原样保留。
 */
import { describe, expect, it } from 'vitest'
import {
  DEGRADATION_FAULT_LABELS,
  degradationFaultLabel,
  degradationLines,
  degradationSourceLabel,
  localizeDegradationLine,
} from '../health/degradationLabels'

describe('健康中心 · 降级事件本地化（OPS-04/05）', () => {
  it('MODEL_BOARD_REFERENCE_MISMATCH 有中文标签，列表不再直出英文枚举', () => {
    expect(DEGRADATION_FAULT_LABELS.MODEL_BOARD_REFERENCE_MISMATCH).toContain('找不到对应内容')
    const out = localizeDegradationLine('ai-teaching/teaching-turn-engine/MODEL_BOARD_REFERENCE_MISMATCH × 3')
    expect(out).toContain('回复/板面指认找不到对应内容（仅留痕） × 3')
    expect(out).not.toContain('MODEL_BOARD_REFERENCE_MISMATCH')
  })

  it('同类别不同来源的两行输出不同（来源短名进列表），原始串不被改写', () => {
    const raw = [
      'skills/path-planning/PATH_SEMANTIC_GUARD_OBSERVED × 2',
      'learning/path-generation/PATH_SEMANTIC_GUARD_OBSERVED × 1',
    ]
    const lines = degradationLines(raw)
    expect(lines[0]).toBe('路径语义护栏命中观测（仅留痕，未触发重试） × 2（来源：学习路径规划）')
    expect(lines[1]).toBe('路径语义护栏命中观测（仅留痕，未触发重试） × 1（来源：学习路径生成）')
    expect(lines[0]).not.toBe(lines[1])
    // 原串保留（调用方另存给「查看原始来源」抽屉）
    expect(raw[0]).toBe('skills/path-planning/PATH_SEMANTIC_GUARD_OBSERVED × 2')
  })

  it('既有断言兼容：`返回的数据结构不符合约定 × 5` 仍是子串，且不含英文 source/category', () => {
    const out = localizeDegradationLine('goal/SCHEMA_VIOLATION × 5')
    expect(out).toContain('返回的数据结构不符合约定 × 5')
    expect(out).not.toContain('goal/schema')
    expect(out).not.toContain('SCHEMA_VIOLATION')
  })

  it('未知枚举回落原码；未知来源按前缀给中文短名，完全未知则原样保留', () => {
    expect(degradationFaultLabel('SOME_NEW_FAULT')).toBe('SOME_NEW_FAULT')
    expect(degradationFaultLabel('UNKNOWN')).toBe('未分类原因')
    expect(degradationSourceLabel('virtual-lab/blackbox-runner')).toBe('虚拟学习者黑盒执行')
    expect(degradationSourceLabel('virtual-lab/some-new-module')).toBe('虚拟实验室·some-new-module')
    expect(degradationSourceLabel('weird-module')).toBe('weird-module')
    expect(degradationSourceLabel('')).toBe('')
  })

  it('非「来源/类别 × 次数」形态的说明行原样返回（读取失败提示不被吞）', () => {
    const note = 'degradation_events 读取失败或表尚未创建；不能据此判定「没有降级」'
    expect(localizeDegradationLine(note)).toBe(note)
    expect(degradationLines([note])).toEqual([note])
  })
})
