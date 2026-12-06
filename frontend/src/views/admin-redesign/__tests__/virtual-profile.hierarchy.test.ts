/**
 * 虚拟学习者层级收口（2026-10-24「做完整修复」，2026-12-06 收口到头卡）：
 *  1. 画像页头固定「发起实验」入口——从学习详情反跳进来也有下一步；
 *  2. 跨页动作（学习详情 / 查看来源卡）统一收进头卡右侧 ⋯，Tab 行右端 ⋯ 撤除；
 *     与 Tab 同名的「画像与偏好 / 记忆与复习」不再重复出现（记忆入口留在记忆页签卡头）；
 *  3. 派生实例的卡入口打开 derivedFrom 原卡（见 card-learner-cross-link.test.ts）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'

const stub = vi.hoisted(() => ({
  stories: [] as Record<string, unknown>[],
  userId: 'u1' as string,
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../live', async () => {
  const { ref } = await import('vue')
  return {
    liveRefreshSeq: ref(0),
    liveVirtuals: ref([]),
    liveGetVirtualDetail: vi.fn(async () => ({
      profile: {
        id: 'p1',
        nickname: '孙浩',
        occupation: '高三理科生',
        storyPool: stub.stories,
      },
      userId: stub.userId,
      sessions: [],
    })),
    timeAgo: () => '1 天前',
    errMsg: (e: unknown) => String(e),
    refreshLiveVirtuals: vi.fn(),
  }
})
vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: new Proxy({}, { get: () => vi.fn(async () => ({ data: {} })) }),
  adminLearnerModelsApi: { getDetail: vi.fn(async () => ({ data: { data: {} } })) },
}))

import VirtualProfile from '../VirtualProfile.vue'
import { subPage } from '../store'

const launchOpen = vi.fn()
/** 页签原语被 shallowMount 置空 → 给一个能真实切换的桩，才能进「记忆池」页签 */
const MkSubTabsStub = defineComponent({
  props: { tabs: { type: Array, default: () => [] }, modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  template: `<div class="tabs-stub">
    <button v-for="t in tabs" :key="t.key" type="button" @click="$emit('update:modelValue', t.key)">{{ t.label }}</button>
  </div>`,
})
/** 页头改用共享 MkDetailHero（与 LearnerDetail 同源）：浅挂时把两个具名插槽摊开，
    才能像真实页面一样点到 #actions 里的「运行」 */
const MkDetailHeroStub = defineComponent({
  props: {
    avatar: { type: String, default: '' },
    title: { type: String, default: '' },
    sub: { type: String, default: '' },
    tone: { type: String, default: '' },
  },
  template: `<header class="hero-stub">
    <h1>{{ title }}</h1><p>{{ sub }}</p>
    <slot name="pills" />
    <div class="mk-hero__actions"><slot name="actions" /></div>
  </header>`,
})
async function mountProfile() {
  const w = shallowMount(VirtualProfile, {
    global: {
      stubs: {
        // launch 组件自身有接口与 Teleport，这里只验证宿主把「运行」接到了 open()
        VirtualLearnerLaunch: { template: '<div class="launch-stub" />', methods: { open: launchOpen } },
        MkSubTabs: MkSubTabsStub,
        MkDetailHero: MkDetailHeroStub,
      },
    },
  })
  await flushPromises()
  await nextTick()
  await flushPromises()
  return w
}

function menuItem(w: ReturnType<typeof shallowMount>, text: string) {
  return w.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text().includes(text))
}

beforeEach(() => {
  launchOpen.mockClear()
  stub.userId = 'u1'
  stub.stories = [{ storyId: 's1', storyTitle: '永远做不完的理综', status: 'ready' }]
  subPage.value = { view: 'virtual', id: 'p1', label: '孙浩' }
})

describe('画像页 · 页面级发起实验', () => {
  it('页头有「发起实验」，点击把当前档案与故事数交给启动抽屉', async () => {
    const w = await mountProfile()
    const run = w.findAll('.mk-hero__actions button').find((b) => b.text() === '发起实验')
    expect(run, '页头缺发起实验主操作').toBeTruthy()
    expect(run!.attributes('disabled')).toBeUndefined()
    await run!.trigger('click')
    expect(launchOpen).toHaveBeenCalledWith({ id: 'p1', name: '孙浩', storyCount: 1 })
    w.unmount()
  })

  it('没有故事时「发起实验」禁用（先生成故事，不弹空选择器）', async () => {
    stub.stories = []
    const w = await mountProfile()
    const run = w.findAll('.mk-hero__actions button').find((b) => b.text() === '发起实验')
    expect(run!.attributes('disabled')).toBeDefined()
    w.unmount()
  })
})

describe('画像页 · 跨页入口（头卡 ⋯）', () => {
  it('Tab 行不再挂 ⋯；头卡 ⋯ 的「学习详情」走 openSubPage 并保留来源', async () => {
    const w = await mountProfile()
    expect(w.find('.vp-tabsrow__ops').exists()).toBe(false)
    await w.find('.vp-hero__more .mk-menu__btn').trigger('click')
    await nextTick()
    const item = menuItem(w, '学习详情')
    expect(item).toBeTruthy()
    await item!.trigger('click')
    expect(subPage.value).toEqual({
      view: 'learner',
      id: 'u1',
      includeTest: true,
      from: { view: 'virtual', id: 'p1', label: '画像' },
    })
    expect(w.emitted('click')).toBeUndefined()
    w.unmount()
  })

  it('头卡 ⋯ 不再重复 Tab 同名项（画像与偏好 / 记忆与复习）', async () => {
    const w = await mountProfile()
    await w.find('.vp-hero__more .mk-menu__btn').trigger('click')
    await nextTick()
    const labels = w.findAll('.mk-menu__pop .mk-menu__item').map((b) => b.text())
    expect(labels.some((t) => t.includes('画像与偏好'))).toBe(false)
    expect(labels.some((t) => t.includes('记忆与复习'))).toBe(false)
    // 编辑能力不丢：动作改名「编辑画像」，说明它是动作而不是 Tab
    expect(labels.some((t) => t.includes('编辑画像'))).toBe(true)
    w.unmount()
  })

  it('记忆与调度卡头有账号级入口（同一落点）', async () => {
    const w = await mountProfile()
    // 切到记忆与调度页签（2026-12-01 与真用户侧统一命名）
    const tab = w.findAll('button').find((b) => b.text().startsWith('记忆与调度'))
    await tab!.trigger('click')
    await nextTick()
    const link = w.find('.mk-card__head-right .mk-link')
    expect(link.exists()).toBe(true)
    expect(link.text()).toContain('账号级记忆与复习')
    w.unmount()
  })
})
