// @vitest-environment node
/**
 * 2026-12-13 全量审计 Batch 2 守卫：
 *   1. Skill 详情的「最近调用」结果列不再独占 1fr（150% 下 4 个字空出 940–1124px）；
 *   2. 五阶段总览图在宽屏从固定 1380 放宽（只放宽、不 zoom，避免画布 scrollWidth 翻倍）；
 *   3. 站内通知的「通知」列在 1600+ 收到 55%，把余量还给元数据列。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')

describe('Batch 2 宽屏版面', () => {
  it('最近调用：结果列降权，5 条文本列分走余量', () => {
    const src = read('src/views/admin-redesign/SkillDetail.vue')
    const grid = src.match(/\.skd-call \{[\s\S]*?grid-template-columns:[\s\S]*?;/)?.[0] ?? ''
    expect(grid).toContain('minmax(0, 0.5fr)')
    expect(grid).toContain('minmax(104px, 0.8fr)')
    expect(grid).not.toContain('minmax(0, 1fr)')
  })

  it('五阶段总览图 2200+ 放宽到 1800，3000+ 2100，3400+ 2200', () => {
    const src = read('src/views/admin-redesign/Orchestrator.vue')
    expect(src).toContain('@media (min-width: 2200px) {\n  .orch-diagram { max-width: 1800px; }')
    expect(src).toContain('@media (min-width: 3000px) {\n  .orch-diagram { max-width: 2100px; }')
    expect(src).toContain('@media (min-width: 3400px) {\n  .orch-diagram { max-width: 2200px; }')
    expect(src).not.toContain('.orch-diagram { zoom:')
  })

  it('站内通知列 1600+ 收到 55%', () => {
    const src = read('src/views/admin-redesign/Notifications.vue')
    expect(src).toContain('class="nt-c-msg"')
    expect(src).toMatch(/@media \(min-width: 1600px\) \{\s*\.nt-c-msg \{ width: 55%; \}/)
  })
})
