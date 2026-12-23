/**
 * 字段流转视图切换守卫（2026-12-13 用户「分组表 / 连线图来回切，页面一跳一跳」）。
 *
 * 三个约束：
 * 1. 视图名不再叫「分组表」——它其实是「按数据族分组的字段清单」，读者看不懂
 *    分组是谁分的；统一叫「字段表」，tooltip 里说明按数据族分组。
 * 2. 表格在面板内滚（.ft.is-filled），不把整页撑成滚动容器：否则切到连线图时
 *    .mk-page 的 scrollHeight 从 5000+ 掉回一屏，浏览器把 scrollTop 夹成 0，
 *    切回来又从第一行开始，来回各跳一次；页面出现/消失滚动条还会让内容横移 4px。
 * 3. 表格是 v-if 挂载，宿主在离开前记 scrollTop、回来写回，读者不会丢阅读位置。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = process.cwd()
const board = readFileSync(resolve(root, 'src/views/admin/StageFlowBoard.vue'), 'utf8')
const table = readFileSync(resolve(root, 'src/views/admin/StageFieldTable.vue'), 'utf8')

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === '__tests__' ? [] : walk(p)
    return /\.(css|vue|ts)$/.test(name) ? [p] : []
  })
}

describe('字段流转：字段表 / 连线图', () => {
  it('视图名统一为「字段表」，不再出现「分组表」', () => {
    expect(board).toContain("label: '字段表'")
    expect(board).toContain('按数据族分组')
    const offenders = walk(resolve(root, 'src')).filter((f) => readFileSync(f, 'utf8').includes('分组表'))
    expect(offenders.map((f) => f.replace(root, ''))).toEqual([])
  })

  it('有行时表格自己承担纵向滚动，页面不滚', () => {
    expect(table).toContain(':class="{ \'is-filled\': !!groups.length }"')
    expect(table).toContain('.ft.is-filled .ft__scroll { flex: 1 1 auto; min-height: 0; overflow: auto;')
    expect(table).toContain('scrollbar-gutter: stable')
    expect(table).toContain('grid-template-rows: minmax(0, 1fr)')
  })

  it('字段表筛选与全站同款胶囊筛选，且工具条高度不随宽屏字号层级被撑高', () => {
    // 2026-12-17 用户走查：字段表三枚表单语 MkSelect 在 4K 档长到 38px，
    // 把工具条（其余控件 30px）整体撑高；切到连线图又落回 30px，页面高度一跳一跳。
    // 统一走卡头同款 MkPillSelect，并把胶囊高度钉回工具条的 --sfb-ctl-h。
    expect(board).toContain("import MkPillSelect from '@/components/mk/MkPillSelect.vue'")
    expect(board).not.toMatch(/<MkSelect/)
    expect(board.match(/<MkPillSelect/g)?.length).toBe(3)
    expect(board).toMatch(/label="数据族"/)
    expect(board).toMatch(/label="角色"/)
    expect(board).toMatch(/label="产出方"/)
    expect(board).toMatch(/\.sfb__bar :deep\(\.sfb__select \.mk-pill\) \{ height: var\(--sfb-ctl-h\); \}/)
    // 激活筛选后右缘只报一次命中数（原 sfb__hit 与 sfb__count 同屏复读）
    expect(board).not.toContain('sfb__hit')
  })

  it('字段列 sticky 底色跟随表体画布 --mk-bg，不因更亮的卡面 --mk-surface 变成浅色块', () => {
    // 2026-12-17 用户走查：暗色下字段列是一整条 rgb(22,27,34)，其余列为透明露出的页面 rgb(13,17,23)。
    expect(table).toContain('.ft__row { --ft-row-bg: var(--mk-bg); }')
    expect(table).toContain('.ft__row:hover { --ft-row-bg: color-mix(in srgb, var(--mk-blue) 5%, var(--mk-bg)); }')
    expect(table).toContain('.ft__row.is-drift { --ft-row-bg: color-mix(in srgb, var(--mk-amber) 7%, var(--mk-bg)); }')
    expect(table).toContain('.ft__row.is-flash { --ft-row-bg: color-mix(in srgb, var(--mk-amber) 14%, var(--mk-bg)); }')
    expect(table).toContain('.ft__row:hover td { background: color-mix(in srgb, var(--mk-blue) 5%, var(--mk-bg)); }')
    expect(table).toContain('.ft__row.is-drift td { background: color-mix(in srgb, var(--mk-amber) 7%, var(--mk-bg)); }')
    expect(table).not.toContain('--ft-row-bg: var(--mk-surface)')
    expect(table).not.toContain('7%, var(--mk-surface)')
  })

  it('来回切视图保留表内阅读位置，定位跳转不被旧位置覆盖', () => {
    expect(table).toContain('defineExpose({ getScrollTop, setScrollTop })')
    expect(board).toContain('tableRef.value?.getScrollTop?.()')
    expect(board).toContain('keepScroll')
    expect(board).toContain("setView('table', { keepScroll: false })")
  })
})
