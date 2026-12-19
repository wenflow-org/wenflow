import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')
describe('HIGHRES-C-06 4K 公共页视觉优化（2026-12-19 用户：设计冲突以视觉优化为主）', () => {
  it('HomeNext ≥2400 shell 用 clamp 随视口放宽到 1960，4K 不再 41% 小岛', () => {
    expect(read('src/views/HomeNext.vue')).toContain('width: min(clamp(1560px, 52vw, 1960px), calc(100% - 96px));')
  })
  it('VisionNext shell/内容块同宽 clamp 1560→1960，nav 与内容块不再错位', () => {
    const v = read('src/views/VisionNext.vue')
    expect(v).toContain('width: min(clamp(1560px, 52vw, 1960px), calc(100% - 96px));')
    expect(v).toContain('max-width: clamp(1560px, 52vw, 1960px);')
    expect(v).not.toContain('max-width: 1180px;')
  })
  it('VisionNext 4K 左栏与正文阅读宽随版心放大（2560 仍 600 的正文上限不存在时回落 min 100%）', () => {
    const v = read('src/views/VisionNext.vue')
    expect(v).toContain('grid-template-columns: clamp(516px, 19vw, 760px) minmax(0, 1fr);')
    expect(v).toContain('.vn-cap__list p, .vn-status__body p { max-width: min(100%, clamp(600px, 30vw, 1000px)); }')
  })
})
