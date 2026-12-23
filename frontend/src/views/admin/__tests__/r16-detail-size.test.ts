/**
 * R16 · 详情 URL 不带列表的 ?size=（2026-12-22）。
 *
 * openSubPage 已统一走 queryWithoutDetail（删 size），但旧深链 / 站外链接 / 某条列表透传仍可能把
 * ?size=100 带进详情地址；这里锁「详情落定后原地摘掉 size，其它筛选保留」。
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useSubPageRouteSync } from '../admin-shell/useSubPageRouteSync'
import { queryForSubPage, queryWithoutDetail } from '../subPageQuery'

const Host = defineComponent({ setup() { useSubPageRouteSync(); return () => null } })

async function mountAt(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/virtual-learner-cards', component: { template: '<div />' } },
      { path: '/admin/virtual-learner-cards/:id', component: { template: '<div />' }, meta: { sceneId: 'virtual-learner-cards', subPageView: 'card' } },
      { path: '/admin/people', component: { template: '<div />' } },
      { path: '/admin/people/users/:id', component: { template: '<div />' }, meta: { sceneId: 'people', subPageView: 'user' } },
      { path: '/admin/ops-hub/real-sessions/:id', component: { template: '<div />' }, meta: { sceneId: 'ops-hub', subPageView: 'session-real' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const w = mount(Host, { global: { plugins: [router] } })
  await flushPromises()
  await nextTick()
  await flushPromises()
  return { router, w }
}

describe('R16 · 详情 URL 的 ?size= 清理', () => {
  it('卡库详情深链带 size=100：详情落定后摘掉 size，tier/q 等其它筛选保留', async () => {
    const { router, w } = await mountAt('/admin/virtual-learner-cards/p1?size=100&tier=A&q=abc&page=2')
    expect(router.currentRoute.value.path).toBe('/admin/virtual-learner-cards/p1')
    expect(router.currentRoute.value.query.size).toBeUndefined()
    expect(router.currentRoute.value.query.tier).toBe('A')
    expect(router.currentRoute.value.query.q).toBe('abc')
    expect(router.currentRoute.value.query.page).toBe('2')
    w.unmount()
  })

  it('用户详情 / 会话详情同样不保留 size（其它 detail query 照常保留）', async () => {
    const a = await mountAt('/admin/people/users/u1?size=100&q=abc&tab=sessions')
    expect(a.router.currentRoute.value.query.size).toBeUndefined()
    expect(a.router.currentRoute.value.query.tab).toBe('sessions')
    expect(a.router.currentRoute.value.query.q).toBe('abc')
    a.w.unmount()
    const b = await mountAt('/admin/ops-hub/real-sessions/s1?size=100&tab=feedback&fromView=user&fromId=u1')
    expect(b.router.currentRoute.value.query.size).toBeUndefined()
    expect(b.router.currentRoute.value.query.tab).toBe('feedback')
    expect(b.router.currentRoute.value.query.fromView).toBe('user')
    expect(b.router.currentRoute.value.query.fromId).toBe('u1')
    b.w.unmount()
  })

  it('复用 subPageQuery 口径：queryWithoutDetail 去 size，queryForSubPage 不再带回', () => {
    const base = queryWithoutDetail(
      { size: '100', q: 'abc', page: '2', tier: 'A', tab: 'feedback', view: 'card', id: 'p1' } as never,
    )
    expect(base).toEqual({ q: 'abc', page: '2', tier: 'A', tab: 'feedback' })
    const built = queryForSubPage({ view: 'card', id: 'p1' }, base)
    expect(built.size).toBeUndefined()
    expect(built.q).toBe('abc')
    expect(built.tier).toBe('A')
  })
})
