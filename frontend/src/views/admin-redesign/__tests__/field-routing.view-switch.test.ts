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
const board = readFileSync(resolve(root, 'src/views/admin-redesign/StageFlowBoard.vue'), 'utf8')
const table = readFileSync(resolve(root, 'src/views/admin-redesign/StageFieldTable.vue'), 'utf8')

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

  it('来回切视图保留表内阅读位置，定位跳转不被旧位置覆盖', () => {
    expect(table).toContain('defineExpose({ getScrollTop, setScrollTop })')
    expect(board).toContain('tableRef.value?.getScrollTop?.()')
    expect(board).toContain('keepScroll')
    expect(board).toContain("setView('table', { keepScroll: false })")
  })
})
