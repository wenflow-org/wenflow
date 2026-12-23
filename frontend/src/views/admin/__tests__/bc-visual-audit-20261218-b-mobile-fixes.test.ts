// @vitest-environment node
/**
 * 2026-12-18 BC 视觉走查 · B 端移动/桌面细节回归（fix-b-mobile）。
 * B-MOBILE-01：LearnerDetail 概览双栏在 ≤1100 落单列（scoped 规则压过外部 CSS 的原单列规则 → 390 右栏仅 ~110px）；
 * B-MOBILE-02：VirtualProfile 教学闭环 ≤700 竖向整卡、箭头转 90°，与 Overview B-F3 同口径；
 * B-MOBILE-03：Skill 契约表 ≤760 改逐字段卡片（字段名/类型同行、说明整行全文），桌面三/四列表格不变；
 * B-DESKTOP-01：会话安全 IP 地址与「（本机）」拆两段各自不换行 + ≤1599 IP 列 106→150px（1440 不再折断末位）；
 * B-DESKTOP-02：运营中心宽屏空态顶部对齐 + 紧凑上内距（不再在 650px 高 fill 卡里垂直居中留 250–300px 空带）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')
const cssOnly = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '')
const mediaBlock = (css: string, query: string) => {
  const start = css.indexOf(query)
  if (start < 0) return ''
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(start, i + 1)
    }
  }
  return ''
}

describe('B-MOBILE-01 学习者详情概览单列', () => {
  const src = read('src/views/admin/LearnerDetail.vue')

  it('scoped 样式在 ≤1100 把 .ld-grid 收敛为单列（0 下限轨道）', () => {
    expect(src).toContain('@media (max-width: 1100px) { .ld-grid { grid-template-columns: minmax(0, 1fr); } }')
  })

  it('桌面双栏 2fr/1fr 与 ≥1101 吸顶保持不变，≤1100 不吸顶', () => {
    expect(src).toContain('grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);')
    expect(src).toContain('@media (min-width: 1101px) { .ld-col--sticky { position: sticky; top: 16px; align-self: start; } }')
    const sticky = mediaBlock(cssOnly(src), '@media (min-width: 1101px)')
    expect(sticky).toContain('.ld-col--sticky')
  })
})

describe('B-MOBILE-02 虚拟学习者闭环移动布局', () => {
  const css = cssOnly(read('src/views/admin/VirtualProfile.vue'))
  const block = mediaBlock(css, '@media (max-width: 700px)')

  it('≤700 竖向整卡、阶段卡回内容高度、箭头转 90°', () => {
    expect(block).toContain('.loop { flex-direction: column; overflow-x: visible; }')
    expect(block).toContain('.loop__step { flex: 0 0 auto; }')
    expect(block).toContain('.loop__arrow { width: 22px; height: 22px; align-self: center; transform: rotate(90deg); }')
  })

  it('宽屏 / 平板仍是 5 环横排可收缩（不走竖向）', () => {
    const outside = css.replace(block, '')
    expect(outside).toContain('.loop { display: flex; align-items: stretch; gap: 6px; overflow-x: auto; padding: 4px 0; min-width: 0; }')
    expect(outside).toContain('.loop__step { flex: 1 1 0;')
  })
})

describe('B-MOBILE-03 Skill 契约表移动卡片', () => {
  const src = read('src/views/admin/skill-design/protocol-tab.vue')
  const css = cssOnly(src)
  const block = mediaBlock(css, '@media (max-width: 760px)')

  it('字段行用 data-label 承载类型/来源/说明，移动卡片不丢列语义', () => {
    expect(src).toContain('data-label="类型"')
    expect(src).toContain('data-label="来源"')
    expect(src).toContain('data-label="说明"')
    expect(src.match(/data-label="类型"/g)?.length).toBe(2)
    expect(src.match(/data-label="说明"/g)?.length).toBe(2)
  })

  it('≤760 表格改 flex 逐字段卡片：隐藏表头列组、说明取消 2 行截断并整行展示', () => {
    expect(block).toContain('.sdp-tbl__scroll { overflow-x: visible; }')
    expect(block).toContain('.sdp-tbl colgroup, .sdp-tbl thead { display: none; }')
    expect(block).toContain('.sdp-tbl tbody tr { display: flex; flex-wrap: wrap;')
    expect(block).toContain('.sdp-tbl tbody td.sdp-tbl__name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }')
    expect(block).toContain('.sdp-tbl tbody td.sdp-tbl__desc { flex: 1 1 100%; display: block; -webkit-line-clamp: unset; overflow: visible; }')
    expect(block).toContain('.sdp-tbl tbody td[data-label]::before { content: attr(data-label);')
  })

  it('桌面三/四列表格与 2 行说明截断保持不变（移动规则只在 ≤760 内）', () => {
    const outside = css.replace(block, '')
    expect(outside).toMatch(/\.sdp-tbl \{[\s\S]*?table-layout: fixed;[\s\S]*?\}/)
    expect(outside).toMatch(/\.sdp-tbl__desc \{[\s\S]*?-webkit-line-clamp: 2;[\s\S]*?\}/)
    expect(outside).not.toContain('.sdp-tbl colgroup')
  })
})

describe('B-DESKTOP-01 会话安全 IP 不折行', () => {
  const src = read('src/views/admin/SessionSecurity.vue')
  const css = cssOnly(src)

  it('地址与「（本机）」拆成两段 inline-block 各自 nowrap（地址不被末位折断，标记整段可换行）', () => {
    expect(src).toContain('<span class="ss-ip__addr">{{ ipAddr(s.ip) }}</span><span v-if="isLocalIp(s.ip)" class="ss-ip__tag">（本机）</span>')
    expect(src).toContain("function ipAddr(ip?: string | null): string { return ipText(ip).replace('（本机）', '') }")
    expect(src).toContain("function isLocalIp(ip?: string | null): boolean { return ipText(ip).endsWith('（本机）') }")
    expect(css).toContain('.ss-ip__addr, .ss-ip__tag { display: inline-block; white-space: nowrap; }')
  })

  it('≤1599 IP 列 106→150px（1440 实际 ~165px 可容 127.0.0.1（本机）单行）；≥1600 的 150px 口径保留', () => {
    const narrow = mediaBlock(css, '@media (max-width: 1599px)')
    expect(narrow).toContain('.ss-col--ip { width: 150px; }')
    expect(narrow).not.toContain('.ss-col--ip { width: 106px; }')
    expect(css).toContain('.ss-col--ip { width: max(var(--mk-col-id), 150px); }')
  })
})

describe('B-DESKTOP-02 运营中心空态顶部对齐', () => {
  const src = read('src/views/admin/OpsHub.vue')
  const css = cssOnly(src)
  const block = mediaBlock(css, '@media (min-width: 901px)')

  it('≥901 仅对 fill 卡内 .mk-empty--min 顶部对齐并收紧上内距', () => {
    expect(block).toContain('.oh-host :deep(.mk-card--fill > .mk-empty--min)')
    expect(block).toContain('flex: 0 0 auto;')
    expect(block).toContain('place-content: start center;')
    expect(block).toContain('padding-top: 28px;')
  })

  it('规则只在 ≥901 生效，且不覆盖非空页签的表格/卡内布局', () => {
    const outside = css.replace(block, '')
    expect(outside).not.toContain('place-content: start center')
    expect(outside).not.toContain('.mk-table-scroll')
    expect(mediaBlock(css, '@media (min-width: 901px)')).toContain('.mk-empty--min')
  })
})
