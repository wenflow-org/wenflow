// @vitest-environment node
/**
 * 2026-12-13 全量审计 Batch 1 守卫：
 *   1. 4K@100% 顶栏与 2800 页宽同轴（此前面包屑 x≈326、H1 x≈693，错位 367px）；
 *   2. 字段流转加载中不误报「本阶段未声明字段路由」（此前 0.8s 空、2s 后 44 行）；
 *   3. 1920 会话安全 IP 列不折行；
 *   4. 复习积压 / 课堂放大 / 字段名的点击热区补到 24px。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')

describe('4K 页头与内容同轴', () => {
  it('≥3000 时顶栏内衬按 2800 页宽换算', () => {
    const src = read('src/views/admin-redesign/Shell.vue')
    const block = src.match(/@media \(min-width: 3000px\) \{[\s\S]*?\.mshell__top \{[\s\S]*?\n {2}\}/)?.[0] ?? ''
    expect(block).toContain('padding-inline: max(22px, calc((100% - 2800px) / 2 + 22px))')
  })
})

describe('字段流转加载态', () => {
  it('Orchestrator 有 loading 标志并在 finally 收口', () => {
    const src = read('src/views/admin-redesign/Orchestrator.vue')
    expect(src).toContain('const stageFlowsLoading = ref(true)')
    expect(src).toContain(':loading="stageFlowsLoading"')
    expect(src).toMatch(/finally \{\n {4}stageFlowsLoading\.value = false/)
  })

  it('StageFieldTable 加载中显示进行中，而不是「未声明」', () => {
    const src = read('src/views/admin-redesign/StageFieldTable.vue')
    expect(src).toContain(':aria-busy="loading || undefined"')
    expect(src).toContain('正在加载本阶段字段路由')
    expect(src).toContain('v-else-if="!groups.length"')
    const board = read('src/views/admin-redesign/StageFlowBoard.vue')
    expect(board).toContain(':loading="loading"')
    // 工具栏读数也不能在加载中先报「0 条字段路由」
    expect(board).toContain('正在加载字段路由…')
    expect(board).toContain('v-if="!loading && view === \'table\'"')
  })
})

describe('Batch 1 命中区与 1920 IP 列', () => {
  it('会话安全 IP 列在 1600+ 至少 150px', () => {
    const src = read('src/views/admin-redesign/SessionSecurity.vue')
    expect(src).toContain('.ss-col--ip { width: max(var(--mk-col-id), 150px); }')
  })

  it('复习积压的数字链与待确认徽章有 24px 热区', () => {
    const src = read('src/views/admin-redesign/MemoryReviewOverview.vue')
    const act = src.match(/\.mr__act \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(act).toContain('min-width: 24px')
    expect(act).toContain('min-height: 24px')
    const badge = src.match(/\.mr__act-badge \{[^}]*\}/)?.[0] ?? ''
    expect(badge).toContain('min-height: 24px')
  })

  it('课堂「放大」与字段名按钮不再低于 24px', () => {
    const sandbox = read('src/components/VisualCanvasSandbox.vue')
    const expand = sandbox.match(/\.wf-sandbox__expand \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(expand).toContain('min-height: 24px')
    const table = read('src/views/admin-redesign/StageFieldTable.vue')
    const link = table.match(/\.ft__name--link \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(link).toContain('min-height: 24px')
  })
})
