// @vitest-environment node
/**
 * 连线层高度守卫（2026-12-13 用户：仿真与评测连线没连上）。
 *
 * .dfg-view 是 flex 滚动视口，.dfg-pipe 是内容层。默认 align-items:stretch 会把内容层
 * 拉到与视口等高（1920×1080 实测 768px），而卡片/汇总条可以到 1110px；连线 SVG 又是
 * inset:0 的绝对定位，于是只覆盖 768px，所有「回传编排层」的竖线在页底被裁断，
 * 汇总条上方留一段空白，读起来就是没接上。内容层必须贴顶、高度由内容决定。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = readFileSync(resolve(process.cwd(), 'src/views/admin-redesign/DataFlowGraph.vue'), 'utf8')

describe('连线层与内容层同高', () => {
  it('内容层不被视口拉伸（align-self: flex-start）', () => {
    const pipe = src.match(/\.dfg-pipe \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(pipe).toContain('align-self: flex-start')
    // 这条不能丢：flex-shrink 会把内容层压回视口高，放大时也压不出滚动条
    expect(pipe).toContain('flex: none')
  })

  it('viewBox 来自连线层实测盒，而不是卡片区或视口', () => {
    expect(src).toContain('pipeH.value = sr.height / z')
    expect(src).toContain(':viewBox="`0 0 ${Math.max(1, pipeW)} ${Math.max(1, pipeH)}`"')
  })
})
