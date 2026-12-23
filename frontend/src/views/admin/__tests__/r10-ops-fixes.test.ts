/**
 * R10 · 运营/路由状态回归（2026-12-21）。
 * 1) 全局每页条数记忆不得把 ?size=100 写进别的列表路由，更不得随详情页继承；
 * 2) 从列表 / 用户详情下钻学习路径、单会话座舱时，size 不得留在详情 URL。
 */
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useListQueryState } from '../learner-profile'
import { bindSubPageRouter, openSubPage } from '../store'
import { markPageSizeRestore } from '@/utils/pageSizeMemory'

describe('R10 · ?size= 只属于列表所在路由', () => {
  it('全局记忆回填只改本页行数，不写进新列表 URL；用户在本页改档才写回', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/:page', component: { template: '<div />' } }] })
    await router.push('/admin/learning-paths')
    await router.isReady()
    const pill = ref('all')
    const keyword = ref('')
    const page = ref(1)
    const pageSize = ref(15)
    const Host = defineComponent({
      setup() {
        useListQueryState({ pill, keyword, page, pageSize })
        return () => null
      }
    })
    const w = mount(Host, { global: { plugins: [router] } })
    await nextTick()
    // 模拟 Pagination 从 wf_page_size 记忆回填 100（不是用户在本页选择）
    markPageSizeRestore()
    pageSize.value = 100
    await flushPromises()
    expect(pageSize.value).toBe(100)
    expect(router.currentRoute.value.query.size).toBeUndefined()
    // 用户在本页亲手改成 50：size 属于本列表路由，照常写回 URL
    pageSize.value = 50
    await flushPromises()
    expect(router.currentRoute.value.query.size).toBe('50')
    w.unmount()
  })

  it('用户列表(?size=100) → 用户详情：size 被剔除，其它列表筛选保留', () => {
    const push = vi.fn()
    const fakeRouter = {
      currentRoute: { value: { meta: { sceneId: 'people' }, query: { size: '100', q: 'abc', page: '2' } } },
      push,
      replace: vi.fn()
    }
    bindSubPageRouter(fakeRouter as never)
    try {
      openSubPage('user', 'u1')
      const target = push.mock.calls[0][0] as { path: string; query: Record<string, unknown> }
      expect(target.path).toBe('/admin/people/users/u1')
      expect(target.query.size).toBeUndefined()
      expect(target.query.q).toBe('abc')
      expect(target.query.page).toBe('2')
    } finally {
      bindSubPageRouter(null)
    }
  })

  it('用户详情 → 学习路径 / 单会话座舱：size 不继承，详情伴随参数保留', () => {
    for (const view of ['path', 'session-real'] as const) {
      const push = vi.fn()
      const fakeRouter = {
        currentRoute: {
          value: {
            meta: { sceneId: 'people', subPageView: 'user' },
            query: { size: '100', includeTest: 'true', tab: 'sessions' }
          }
        },
        push,
        replace: vi.fn()
      }
      bindSubPageRouter(fakeRouter as never)
      try {
        openSubPage(view, view === 'path' ? 'lp1' : 'sess1', { from: { view: 'user', id: 'u1' } })
        const target = push.mock.calls[0][0] as { path: string; query: Record<string, unknown> }
        expect(target.query.size).toBeUndefined()
        expect(target.query.tab).toBeUndefined()
        expect(target.query.fromView).toBe('user')
      } finally {
        bindSubPageRouter(null)
      }
    }
  })
})
