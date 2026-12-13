/**
 * 引擎编排 · Skill 在线试跑（2026-12-12 点击走查）。
 *
 * 实况：跑完一次后「运行结果」标题右侧写「成功」，下方绿色 badge 又写「成功」，
 * 同一块出现两个同义状态。状态只保留 badge，标题右侧只在未运行时给占位。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(resolve(process.cwd(), 'src/views/admin-redesign/skill-design/trial-tab.vue'), 'utf8')
const eng = readFileSync(resolve(process.cwd(), 'src/views/admin-redesign/skill-design/engineering-tab.vue'), 'utf8')

describe('试跑结果：状态只出现一次', () => {
  it('标题右侧仅在未运行时显示「尚未运行」', () => {
    expect(src).toMatch(/<span v-if="!trialResult" class="mk-card__meta">尚未运行<\/span>/)
  })

  it('成功/失败由 badge 承担，标题不再复述', () => {
    expect(src).not.toMatch(/mk-card__meta">\{\{ trialResult \? \(trialResult\.success \? '成功' : '失败'\)/)
  })
})

describe('版本与信息：同步状态标签', () => {
  it('标签写「同步状态」，不再用「不一致状态」配「已同步」', () => {
    expect(eng).toMatch(/>同步状态<\/span>/)
    expect(eng).not.toMatch(/>不一致状态<\/span>/)
  })
})
