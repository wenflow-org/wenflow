/**
 * Skill 目录 · 失败入口的来源口径（2026-12-12 走查）。
 *
 * 实况：teaching-observer 卡片显示 16 次调用 / 62.5%，点「查看失败记录」进执行日志 0 条。
 * 统计在无执行行时会回落到 prompt_call_logs，而执行日志只读 agent_call_logs。
 * 现在统计带 source：只有提示词层时不再渲染会落空的链接，改为说明性文字。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')

describe('Skill 目录：提示词层失败不给空链接', () => {
  const src = read('src/views/admin-redesign/Skills.vue')
  it('执行层有行才给「查看失败记录」', () => {
    expect(src).toMatch(/v-if="s\.errors > 0 && !isPromptOnly\(s\)"/)
    expect(src).toMatch(/v-else-if="s\.errors > 0" class="sk-fail-note"/)
    expect(src).toMatch(/source === 'prompt_call_logs'/)
  })

  it('统计来源从接口透传到 SkillStat', () => {
    expect(read('src/views/admin-redesign/live.ts')).toMatch(/source: st\.source/)
    expect(read('src/views/admin-redesign/store.ts')).toMatch(/source\?: 'prompt_call_logs' \| 'agent_call_logs' \| 'none'/)
  })
})
