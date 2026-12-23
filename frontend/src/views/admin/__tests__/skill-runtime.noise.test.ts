// @vitest-environment node
/**
 * 运行时页降噪守卫（2026-12-14 用户「看能不能降噪一下包括弹窗」）：
 *   1. 运行指标四张描边卡合成一条读数带（宽屏外框一圈 + 格间发丝线）；
 *   2. 配置弹窗去掉常驻英文键名与两条静态说明（改挂 title），数字项三列；
 *   3. 模型卡参数读数改同行流式，不再四个短值各占 1/4 行。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (p: string) => {
  const file = resolve(root, p)
  const base = readFileSync(file, 'utf8')
  if (!p.endsWith('.vue')) return base
  const css = file.replace(/\.vue$/, '.css')
  return existsSync(css) ? `${base}\n${readFileSync(css, 'utf8')}` : base
}

describe('运行时页降噪', () => {
  it('运行指标宽屏合成一条读数带', () => {
    const src = read('src/views/admin/SkillDetail.vue')
    expect(src).toMatch(/@media \(min-width: 900px\) \{\s*\.skd-metric-band \.mk-kpi-grid \{[\s\S]*?gap: 0;/)
    expect(src).toMatch(/\.skd-metric-band \.mk-kpi-grid :deep\(\.mk-kpi\) \{[\s\S]*?border: 0;/)
    expect(src).toContain('box-shadow: inset 1px 0 0 var(--mk-line);')
  })

  it('配置弹窗：英文键名退出可见行，静态说明改 title，数字项三列', () => {
    const src = read('src/views/admin/skill-design/runtime-tab.vue')
    expect(src).not.toContain('sdp-field__key')
    expect(src).toMatch(/sdp-form__grid sdp-form__grid--triple/g)
    expect(src).toContain('title="网络 / 调用失败时重发同一次请求"')
    expect(src).toContain('title="maxAttempts · 输出不合字段契约时重新生成"')
    expect(src).not.toMatch(/<em class="sdp-field__off">网络/)
    expect(src).not.toMatch(/<em class="sdp-field__off">输出/)
  })

  it('模型卡参数读数同行排布，供应商「平台」不再占位', () => {
    const src = read('src/views/admin/skill-design/runtime-tab.vue')
    expect(src).toMatch(/\.sdp-facts \{[\s\S]*?display: flex;[\s\S]*?flex-wrap: wrap;/)
    expect(src).toContain("opt.providerName !== '平台'")
  })

  it('最大输出上限跟随所选模型的 maxOutputTokens，不再写死 131072', () => {
    const src = read('src/views/admin/skill-design/runtime-tab.vue')
    expect(src).toContain(':max="maxOutputLimit"')
    expect(src).toContain('{{ MIN_OUTPUT_TOKENS }}–{{ maxOutputLimit }}')
    expect(src).not.toContain('min="256" max="131072"')
    const catalog = read('src/composables/useModelCatalog.ts')
    expect(catalog).toContain('maxOutputTokens?: number')
    expect(catalog).toContain('maxOutputTokens: m.maxOutputTokens')
  })
})
