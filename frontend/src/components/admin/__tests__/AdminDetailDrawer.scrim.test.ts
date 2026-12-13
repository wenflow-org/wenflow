/**
 * 抽屉遮罩层级（2026-12-12 用户走查）。
 *
 * 现象：点「YAML 配置」后整屏发灰，连抽屉面板自己也被压暗。
 * 根因：遮罩是 position:absolute，面板是 flex item（position:static）；
 * 同一层里「定位元素画在非定位元素之上」，于是 scrim 盖住了面板。
 * 面板必须显式 relative + z-index 高于遮罩。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const src = readFileSync(resolve(process.cwd(), 'src/components/admin/AdminDetailDrawer.vue'), 'utf8')

describe('AdminDetailDrawer：遮罩只压页面，不压面板', () => {
  it('面板显式建立层级并高于遮罩', () => {
    expect(src).toMatch(/\.admin-drawer__panel \{[\s\S]*?position: relative;[\s\S]*?z-index: 1;/)
  })

  it('遮罩仍铺满抽屉容器且可点关闭', () => {
    expect(src).toMatch(/\.admin-drawer__scrim \{[\s\S]*?position: absolute;[\s\S]*?inset: 0;/)
    expect(src).toContain('@click="emit(\'close\')"')
  })
})
