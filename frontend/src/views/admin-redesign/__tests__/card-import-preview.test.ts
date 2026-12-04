import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import CardImportPage from '../CardImportPage.vue'

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: { cardsValidate: vi.fn(), cardsImport: vi.fn() },
}))
vi.mock('../store', () => ({ closeSubPage: vi.fn(), setSubPageLabel: vi.fn() }))
vi.mock('../live', () => ({ errMsg: (e: unknown) => String(e) }))
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))

const stubs = { MkDetailHero: { template: '<div><slot /><slot name="actions" /></div>' } }

const THREE_CARDS = `cards:
  - cardKey: demo-a19
    nickname: 想把 p 值讲清楚的运营
    story:
      title: 正确理解 p 值
      visibleOpening: 我每次汇报显著性都只敢说 p<0.05。
    tags: [A]
  - cardKey: demo-b10
    nickname: 事件循环卡了三年的后端
    story:
      title: 理解事件循环阻塞
      visibleOpening: 每次性能问题都靠猜，想真正搞懂事件循环。
    tags: [B]
  - cardKey: demo-f63
    nickname: 肿瘤科 CRC
    story:
      title: 临床试验入排标准核查
      visibleOpening: 初筛病历时总怕漏掉合并用药禁忌。
    tags: [F3]
`

describe('CardImportPage：导入前预览', () => {
  it('粘贴 YAML 后逐张显示名称/目标/开场白，并给出档位分布', async () => {
    const wrapper = mount(CardImportPage, { global: { stubs } })
    await wrapper.find('textarea.ci-text').setValue(THREE_CARDS)

    const rows = wrapper.findAll('.ci-pcard')
    expect(rows).toHaveLength(3)
    expect(rows[0].text()).toContain('想把 p 值讲清楚的运营')
    expect(rows[0].text()).toContain('正确理解 p 值')
    expect(rows[0].text()).toContain('p<0.05')
    expect(wrapper.text()).toContain('A 1 · B 1 · F3 1')
    expect(wrapper.text()).toContain('待校验')
  })

  it('解析失败时在预览区提示，不渲染半截卡片', async () => {
    const wrapper = mount(CardImportPage, { global: { stubs } })
    await wrapper.find('textarea.ci-text').setValue('cards: [\n  - cardKey: broken')

    expect(wrapper.findAll('.ci-pcard')).toHaveLength(0)
    expect(wrapper.text()).toContain('文档解析失败')
  })

  it('搜索与状态筛选作用在预览列表上', async () => {
    const wrapper = mount(CardImportPage, { global: { stubs } })
    await wrapper.find('textarea.ci-text').setValue(THREE_CARDS)
    await wrapper.find('.ci-preview__search').setValue('事件循环')

    const rows = wrapper.findAll('.ci-pcard')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('事件循环卡了三年的后端')
  })
})
