/**
 * 用户账号 · 批量删除的确认文案（2026-12-12 点击走查）。
 *
 * 实况：只勾 1 个用户时，确认框仍写「批量删除用户 / 删除 1 个用户」，
 * 读起来像后台批处理。单选用单数口径，多选才叫批量。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(resolve(process.cwd(), 'src/views/admin-redesign/Users.vue'), 'utf8')

describe('用户删除确认：单数与批量分开表述', () => {
  it('单选标题/按钮用「删除用户 / 删除该用户」', () => {
    expect(src).toMatch(/title: single \? '删除用户' : '批量删除用户'/)
    expect(src).toMatch(/confirmText: single \? '删除该用户' : `删除 \$\{ids\.length\} 个用户`/)
  })
})
