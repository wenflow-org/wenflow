// @vitest-environment node
/**
 * 2026-12-13 全量审计 Batch 3 守卫（4K@100% 字号补偿）：
 *   1. ≥3400 的 admin 两档并回角色档（body 20 / aux 17），不再留 14/16 档外字；
 *   2. 邮箱上限随字号放到 440，避免 4K 整列省略号；
 *   3. 连线图四类 10px 微标注与字段芯片在 4K 并入 micro 17，术语圆钮 32/17。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readDataFlowGraphSource } from '../../../test-utils/dataFlowGraphSource'
import { readCssBundle } from '../../../test-utils/cssBundle'

const root = process.cwd()
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')

describe('Batch 3 4K 字号', () => {
  it('3400+ 字号并回三角色档，admin body/aux 同源', () => {
    const css = readCssBundle(resolve(root, 'src/styles/main.css'))
    const block = css.match(/@media \(min-width: 3400px\) \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(block).toMatch(/--mk-fs-micro:\s*17px/)
    expect(block).toMatch(/--mk-fs-body:\s*20px/)
    expect(block).toMatch(/--mk-fs-emphasis:\s*22px/)
    expect(block).toMatch(/--mk-admin-fs-body:\s*20px/)
    expect(block).toMatch(/--mk-admin-fs-aux:\s*17px/)
    expect(block).not.toContain('--mk-fs-body: 18px')
  })

  it('4K 邮箱上限 440，连线图微标注并入 17', () => {
    const users = read('src/views/admin/Users.vue')
    expect(users).toMatch(/@media \(min-width: 3400px\) \{\s*\.ul-email \{ max-width: 440px; \}/)

    const dfg = readDataFlowGraphSource()
    expect(dfg).toMatch(/@media \(min-width: 3400px\) \{[\s\S]*?\.dfg-step__var \{ font-size: 17px; \}/)
    expect(dfg).toMatch(/@media \(min-width: 3400px\) \{[\s\S]*?\.dfg-pill__idx \{ width: 24px; height: 24px; font-size: 17px; \}/)

    const chips = read('src/views/admin/FlowChipGroups.vue')
    expect(chips).toMatch(/@media \(min-width: 3400px\) \{[\s\S]*?\.dfg-chip__flag \{ font-size: 17px; \}/)

    const board = read('src/views/admin/StageFlowBoard.vue')
    expect(board).toMatch(/@media \(min-width: 3400px\) \{\s*\.sfb__gloss-btn \{ width: 32px; height: 32px; font-size: 17px; \}/)
  })

  it('字段流转页头不挂副文', () => {
    const src = read('src/views/admin/Orchestrator.vue')
    expect(src).toContain('<MkPageHead title="字段流转">')
    expect(src).not.toContain(':sub=')
  })

  it('评审报告卡头无说明副文与页内刷新，改接顶栏刷新', () => {
    const src = read('src/views/admin/SessionAudit.vue')
    expect(src).not.toContain('<span class="mk-card__meta">已结束的虚拟学习者黑盒运行')
    expect(src).not.toMatch(/>\s*刷新\s*</)
    expect(src).toContain('watch(liveRefreshSeq')
  })
})
