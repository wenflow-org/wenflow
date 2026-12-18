/**
 * scripts/audit-route-matrix.json 守门测试（2026-12-18 B-F2 路由矩阵刷新）。
 *
 * 背景：2026-12-18 全站封板验收发现矩阵仍登记已退役/已规范化的旧深链（orchestrator ?tab=routing|
 * governance、execution-logs ?tab=logs|trace、?tab=cost、skills?tab=run、system-settings?tab=addons、
 * ?view=&id= 详情），审计扫到的 URL 与最终落点对不上。这里守住：
 *  1) 管理端只登记现行 canonical 路由（含默认落点 / 页签 / 详情新路径 / 隐藏页），旧深链不再入场；
 *  2) 每个宿主只使用自己的合法页签（system-settings 五键含 tools；ops-hub 五键含 topic）；
 *  3) auditPages 的 tuple 契约、占位符替换与缺上下文跳过语义不变（不产生 /undefined）。
 */
import { describe, expect, it } from 'vitest'
import matrix from '../../../../scripts/audit-route-matrix.json'
import { AUDIT_ROUTE_MATRIX, auditPages } from '../../../../scripts/lib/audit-route-matrix.mjs'

type MatrixEntry = { name: string; url: string; tier?: boolean; frozen?: boolean }

const admin = matrix.admin as MatrixEntry[]
const user = matrix.user as MatrixEntry[]
const FULL_CONTEXT = {
  learnerId: 'user_abc/123',
  pathId: 'lp_abc/456',
  taskId: 'st_abc/789',
  sessionId: 'gc_abc/000',
}

/** 现行 canonical 管理端页面/页签/详情（40 条） */
const CANONICAL_ADMIN_URLS = [
  '/admin/overview',
  '/admin/glossary',
  '/admin/ops-hub',
  '/admin/ops-hub?tab=feedback',
  '/admin/ops-hub?tab=achievements',
  '/admin/ops-hub?tab=announce',
  '/admin/ops-hub?tab=inapp',
  '/admin/ops-hub?tab=topic',
  '/admin/system-settings',
  '/admin/system-settings?tab=api',
  '/admin/system-settings?tab=export',
  '/admin/system-settings?tab=security',
  '/admin/system-settings?tab=access',
  '/admin/system-settings?tab=tools',
  '/admin/people',
  '/admin/goal-conversations',
  '/admin/learning-paths',
  '/admin/teaching-sessions',
  '/admin/learner-state',
  '/admin/memory-review',
  '/admin/virtual-learners',
  '/admin/session-audit',
  '/admin/virtual-learner-cards',
  '/admin/orchestrator',
  '/admin/orchestrator?tab=journey&stage=teaching',
  '/admin/orchestrator?tab=journey&stage=goal',
  '/admin/orchestrator?tab=journey&stage=path',
  '/admin/orchestrator?tab=journey&stage=profile',
  '/admin/orchestrator?tab=journey&stage=simulation',
  '/admin/skills',
  '/admin/execution-logs',
  '/admin/audit-logs',
  '/admin/audit-logs?tab=login',
  '/admin/token-cost',
  '/admin/health-center',
  '/admin/skills/teaching-turn',
  '/admin/people/{{learnerId}}',
  '/admin/learning-paths/real-sessions/{{sessionId}}?stage=path',
  '/admin/learning-paths/{{pathId}}',
  '/admin/skill-workbench',
]

/** 各宿主允许的 ?tab= 值（缺省页签不占 query） */
const ALLOWED_TABS: Record<string, readonly string[]> = {
  '/admin/system-settings': ['api', 'export', 'security', 'access', 'tools'],
  '/admin/ops-hub': ['feedback', 'achievements', 'announce', 'inapp', 'topic'],
  '/admin/audit-logs': ['login'],
  '/admin/orchestrator': ['journey'],
}
const JOURNEY_STAGES = ['teaching', 'goal', 'path', 'profile', 'simulation']

function pathnameOf(url: string): string {
  return url.split(/[?#]/)[0]
}
function queryOf(url: string): URLSearchParams {
  const q = url.split('?')[1] || ''
  return new URLSearchParams(q.split('#')[0])
}

describe('audit-route-matrix.json：现行 canonical 管理端路由', () => {
  it('只登记 canonical 路由：旧 orchestrator 页签 / execution-logs 旧 tab / 旧详情 query / addons 不再出现', () => {
    const urls = admin.map((e) => e.url)
    for (const url of urls) {
      expect(url.startsWith('/admin/'), `${url} 应是管理端绝对路径`).toBe(true)
      // 旧详情形态 ?view=…&id=…（含旧 ?skill=）已全部路径化
      expect(url, '旧详情 query 不应再出现在矩阵').not.toMatch(/[?&](view|id|skill)=/)
    }
    expect(urls.filter((u) => /^\/admin\/orchestrator\?/.test(u)).every((u) => queryOf(u).get('tab') === 'journey')).toBe(true)
    expect(urls.filter((u) => u.startsWith('/admin/execution-logs')).every((u) => !u.includes('?'))).toBe(true)
    expect(urls.some((u) => /^\/admin\/skills\?/.test(u))).toBe(false)
    expect(urls.some((u) => queryOf(u).get('tab') === 'addons')).toBe(false)
    expect(urls.some((u) => u.startsWith('/admin/token-cost?'))).toBe(false)
    for (const retired of ['/admin/exec-trace', '/admin/token-cost?tab=cost', '/admin/system-settings?tab=addons']) {
      expect(urls, `${retired} 是旧深链，不应入场`).not.toContain(retired)
    }
  })

  it('覆盖全部现行管理场景 / 页签 / 详情 / 隐藏页（40 条，无遗漏无多余）', () => {
    expect(new Set(admin.map((e) => e.url))).toEqual(new Set(CANONICAL_ADMIN_URLS))
    expect(admin).toHaveLength(CANONICAL_ADMIN_URLS.length)
    expect(new Set(admin.map((e) => e.name)).size).toBe(admin.length)
    for (const e of admin) expect(e.name && e.url, '每条都要有 name/url').toBeTruthy()
    // 操作审计的登录页签（报告 §3.2 补充项）与 ops-hub 默认/topic 均已入表
    for (const required of ['ops-hub-default', 'ops-hub-topic', 'system-settings-tools', 'audit-logs-login', 'skill-workbench']) {
      expect(admin.map((e) => e.name)).toContain(required)
    }
  })

  it('各宿主 ?tab= 只用合法页签；journey 必须带合法 stage；其它页面不带 tab', () => {
    for (const entry of admin) {
      const path = pathnameOf(entry.url)
      const params = queryOf(entry.url)
      const tab = params.get('tab')
      const allowed = ALLOWED_TABS[path]
      if (allowed) {
        if (tab !== null) expect(allowed, `${entry.name}: ${entry.url} 使用了非法页签`).toContain(tab)
      } else {
        expect(tab, `${entry.name}: ${entry.url} 不应带页签`).toBeNull()
      }
      if (path === '/admin/orchestrator' && tab === 'journey') {
        expect(JOURNEY_STAGES, `${entry.name} stage 非法`).toContain(params.get('stage'))
      }
    }
  })

  it('用户侧矩阵保持 18 条且未被改动', () => {
    expect(user).toHaveLength(18)
    expect(user.map((e) => e.name)).toContain('evaluation')
    expect(user.find((e) => e.name === 'path-detail')?.url).toBe('/learning-path/{{pathId}}')
    expect(user.find((e) => e.name === 'evaluation')?.url).toBe('/learn/{{taskId}}/evaluation/{{sessionId}}')
  })
})

describe('scripts/lib/audit-route-matrix.mjs：auditPages 契约不变', () => {
  it('返回 [name, url, frozen, tier] 四元组，并与 JSON 同源', () => {
    expect(AUDIT_ROUTE_MATRIX.admin).toEqual(matrix.admin)
    const pages = auditPages('admin', FULL_CONTEXT)
    expect(pages).toHaveLength(admin.length)
    for (const tuple of pages) {
      expect(tuple).toHaveLength(4)
      expect(typeof tuple[0]).toBe('string')
      expect(typeof tuple[1]).toBe('string')
      expect(typeof tuple[2]).toBe('boolean')
      expect(typeof tuple[3]).toBe('boolean')
    }
    const byName = new Map(pages.map((p) => [p[0], p]))
    expect(byName.get('overview')?.slice(2)).toEqual([false, true])
    expect(byName.get('learner-state')?.slice(2)).toEqual([true, false])
    expect(byName.get('health-center')?.slice(2)).toEqual([true, false])
    expect(byName.get('execution-logs')?.slice(2)).toEqual([false, true])
  })

  it('注入 context 后占位符被 encodeURIComponent 替换：learnerId/pathId/sessionId 各归其位', () => {
    const pages = auditPages('admin', FULL_CONTEXT)
    const byName = new Map(pages.map((p) => [p[0], p[1]]))
    expect(byName.get('user-detail')).toBe('/admin/people/user_abc%2F123')
    expect(byName.get('path-detail-by-id')).toBe('/admin/learning-paths/lp_abc%2F456')
    expect(byName.get('path-detail')).toBe('/admin/learning-paths/real-sessions/gc_abc%2F000?stage=path')
    for (const [, url] of pages) {
      expect(url, '不应残留未替换占位符').not.toContain('{{')
      expect(url).not.toContain('undefined')
    }
    // 用户侧同一 context 仍可解析（teacher session UUID 与 admin 的 gc_ 占位符各侧分开）
    const userPages = auditPages('user', FULL_CONTEXT)
    expect(userPages).toHaveLength(user.length)
    expect(userPages.find((p) => p[0] === 'evaluation')?.[1]).toBe('/learn/st_abc%2F789/evaluation/gc_abc%2F000')
    expect(userPages.find((p) => p[0] === 'path-detail')?.[1]).toBe('/learning-path/lp_abc%2F456')
  })

  it('缺上下文时只跳过缺占位符的详情页，其余页面照常返回（不生成 /undefined）', () => {
    const noCtx = auditPages('admin', {}).map((p) => p[0])
    expect(noCtx).toHaveLength(admin.length - 3)
    expect(noCtx).not.toContain('user-detail')
    expect(noCtx).not.toContain('path-detail')
    expect(noCtx).not.toContain('path-detail-by-id')
    expect(noCtx).toContain('skill-detail')
    expect(noCtx).toContain('skill-workbench')

    const onlyLearner = auditPages('admin', { learnerId: 'u_1' }).map((p) => p[0])
    expect(onlyLearner).toContain('user-detail')
    expect(onlyLearner).not.toContain('path-detail')
    expect(onlyLearner).not.toContain('path-detail-by-id')

    const onlyPath = auditPages('admin', { pathId: 'lp_1' }).map((p) => p[0])
    expect(onlyPath).toContain('path-detail-by-id')
    expect(onlyPath).not.toContain('path-detail')
    expect(onlyPath).not.toContain('user-detail')
  })

  it('未知审计侧仍抛错（错误契约不变）', () => {
    // @ts-expect-error 未知审计侧是运行时错误契约，类型层只允许 admin|user
    expect(() => auditPages('nope', {})).toThrow(/未知审计侧/)
  })
})
